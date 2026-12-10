import { useEffect, useState } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, Link, useLoaderData } from "react-router";

import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  addDateOnlyDays,
  dateOnlyInTimeZone,
  dateRangeUtcBounds,
  isValidTimeZone,
  normalizeDateOnly,
} from "../domain/shop-time.mjs";
import { getScopeStatuses } from "../domain/onboarding.mjs";
import { aggregateStoreCreditTransactions } from "../domain/store-credit-analytics.mjs";
import {
  buildOverviewSetupStatuses,
  getOverviewActivityPresentation,
  getOverviewRedemptionTotal,
} from "../domain/overview-dashboard.mjs";
import { verifyOverviewOnboardingAccess } from "../services/onboarding.server.mjs";
import { loadNativeStoreCreditAnalytics } from "../services/native-store-credit-analytics.server";
import { getBillingStatus, hasDeveloperEmailTestAccess } from "../services/billing.server";
import "../styles/overview-dashboard.css";

const MAX_CUSTOM_RANGE_DAYS = 366;

type ProgramMetricRow = {
  ruleId: string;
  currencyCode: string;
  creditIssued: string;
  grantCount: bigint;
  ordersRewarded: bigint;
};

function resolveReportingRange(url: URL, timeZone: string, today: string) {
  const params = url.searchParams;
  const requested = params.get("range") ?? "last_30_days";
  let rangeKey = ["today", "last_7_days", "last_30_days", "last_90_days", "custom"].includes(requested)
    ? requested
    : "last_30_days";
  let from = today;
  let rangeError: string | null = null;

  if (rangeKey === "today") {
    from = today;
  } else if (rangeKey === "last_7_days") {
    from = addDateOnlyDays(today, -6);
  } else if (rangeKey === "last_90_days") {
    from = addDateOnlyDays(today, -89);
  } else if (rangeKey === "custom") {
    try {
      const customFrom = normalizeDateOnly(params.get("from"), "Start date");
      const customTo = normalizeDateOnly(params.get("to"), "End date");
      if (!customFrom || !customTo) throw new Error("Choose both a start date and an end date.");
      if (customFrom > customTo) throw new Error("Start date must be on or before end date.");
      if (customTo > today) throw new Error("End date cannot be in the future.");
      const days = (Date.parse(customTo + "T00:00:00Z") - Date.parse(customFrom + "T00:00:00Z")) / 86400000 + 1;
      if (days > MAX_CUSTOM_RANGE_DAYS) throw new Error("Custom reporting periods can be up to 366 days.");
      return {
        rangeKey,
        from: customFrom,
        to: customTo,
        bounds: dateRangeUtcBounds(customFrom, customTo, timeZone),
        rangeError,
      };
    } catch (error) {
      rangeError = error instanceof Error ? error.message : "Choose a valid date range.";
      const requestedFrom = normalizeDateOnly(params.get("from")) ?? today;
      const requestedTo = normalizeDateOnly(params.get("to")) ?? today;
      const safeFrom = requestedFrom <= requestedTo && requestedTo <= today ? requestedFrom : today;
      const safeTo = safeFrom === today ? today : requestedTo;
      return {
        rangeKey,
        from: safeFrom,
        to: safeTo,
        bounds: dateRangeUtcBounds(safeFrom, safeTo, timeZone),
        rangeError,
      };
    }
  } else {
    rangeKey = "last_30_days";
    from = addDateOnlyDays(today, -29);
  }

  return {
    rangeKey,
    from,
    to: today,
    bounds: dateRangeUtcBounds(from, today, timeZone),
    rangeError,
  };
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const requestUrl = new URL(request.url);

  const [access, merchant] = await Promise.all([
    verifyOverviewOnboardingAccess(admin, shop, db),
    db.merchant.findUnique({
      where: { shop },
      select: { shopName: true, primaryCurrencyCode: true, timezone: true },
    }),
  ]);

  const accessTimeZone = access.timeZone ?? "";
  const merchantTimeZone = merchant?.timezone ?? "";
  const timeZone = isValidTimeZone(accessTimeZone)
    ? accessTimeZone
    : isValidTimeZone(merchantTimeZone)
      ? merchantTimeZone
      : "UTC";
  const today = dateOnlyInTimeZone(new Date(), timeZone);
  const reportingRange = resolveReportingRange(requestUrl, timeZone, today);
  const from = reportingRange.from;
  const to = reportingRange.to;
  const bounds = reportingRange.bounds;
  const rangeLabel = reportingRange.rangeKey === "today"
    ? "Today"
    : reportingRange.rangeKey === "last_7_days"
      ? "Last 7 days"
      : reportingRange.rangeKey === "last_30_days"
        ? "Last 30 days"
        : reportingRange.rangeKey === "last_90_days"
          ? "Last 90 days"
          : "Custom date range";
  const currencyCode = access.currencyCode || merchant?.primaryCurrencyCode || null;
  const storeName = access.storeName || merchant?.shopName || shop;

  const [
    activeRewardCount,
    activeRewardPrograms,
    creditIssuedGroups,
    issuedGrantMetricsRows,
    programMetricRows,
    pendingRefundReviews,
    pendingPrivacyRequests,
    emailSettings,
    widgetRows,
    pendingWebhookIssues,
    pendingNotificationIssues,
    pendingBillingUsageReviews,
  ] = await Promise.all([
    db.automationRule.count({
      where: { shop, enabled: true, archivedAt: null },
    }),
    db.automationRule.findMany({
      where: { shop, enabled: true, archivedAt: null },
      orderBy: [{ priority: "asc" }, { createdAt: "desc" }],
      take: 5,
      select: {
        id: true,
        name: true,
        trigger: true,
        rewardType: true,
        percentage: true,
        fixedAmount: true,
      },
    }),
    db.creditGrant.groupBy({
      by: ["currencyCode"],
      where: {
        shop,
        status: "ISSUED",
        issuedAt: { gte: bounds.start, lt: bounds.endExclusive },
      },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    db.$queryRawUnsafe<Array<{ orderCount: bigint; customerCount: bigint }>>(
      'SELECT COUNT(DISTINCT "orderGid") AS "orderCount", ' +
      'COUNT(DISTINCT "customerGid") AS "customerCount" ' +
      'FROM "CreditGrant" WHERE "shop" = $1 AND "status" = \'ISSUED\' ' +
      'AND "issuedAt" >= $2 AND "issuedAt" < $3',
      shop, bounds.start, bounds.endExclusive
    ),
    db.$queryRawUnsafe<ProgramMetricRow[]>(
      'SELECT "ruleId", "currencyCode", COALESCE(SUM("amount"), 0)::text AS "creditIssued", ' +
      'COUNT(*) AS "grantCount", COUNT(DISTINCT "orderGid") AS "ordersRewarded" ' +
      'FROM "CreditGrant" WHERE "shop" = $1 AND "status" = \'ISSUED\' ' +
      'AND "ruleId" IS NOT NULL AND "issuedAt" >= $2 AND "issuedAt" < $3 ' +
      'GROUP BY "ruleId", "currencyCode"',
      shop, bounds.start, bounds.endExclusive
    ),
    db.creditReversal.count({
      where: { shop, status: "REVIEW_REQUIRED" },
    }),
    db.privacyRequest.count({
      where: {
        shop,
        type: "CUSTOMERS_DATA_REQUEST",
        status: { in: ["RECEIVED", "RETRY_PENDING", "FAILED", "REVIEW_REQUIRED"] },
      },
    }),
    db.emailNotificationSettings.findUnique({
      where: { shop },
      select: {
        emailNotificationsEnabled: true,
        issuedEmailMode: true,
        expiryReminderEnabled: true,
      },
    }),
    db.promotionalWidget.findMany({
      where: { shop },
      select: { enabled: true, placements: true },
    }),
    db.webhookEvent.count({
      where: { shop, status: { in: ["FAILED", "REVIEW_REQUIRED"] } },
    }),
    db.notification.count({
      where: { shop, status: { in: ["FAILED", "BOUNCED"] } },
    }),
    db.billingUsageEvent.count({
      where: { shop, status: "REVIEW_REQUIRED" },
    }),
  ]);

  const notificationsEnabled = emailSettings?.emailNotificationsEnabled !== false &&
    emailSettings?.issuedEmailMode !== "DISABLED";
  const storedEmailMode = notificationsEnabled
    ? emailSettings?.issuedEmailMode ?? "SHOPIFY_NATIVE"
    : "DISABLED";
  const needsPaidEmailEntitlement = notificationsEnabled && (
    storedEmailMode === "CREDITFLOW_CUSTOM" || Boolean(emailSettings?.expiryReminderEnabled)
  );
  let emailEntitled = false;
  if (needsPaidEmailEntitlement) {
    try {
      const [billing, developerAccess] = await Promise.all([
        getBillingStatus(admin, shop),
        hasDeveloperEmailTestAccess(admin, shop),
      ]);
      emailEntitled = Boolean(billing.emailEntitled || developerAccess);
    } catch (error) {
      console.warn("[Pikmora Perks] Overview could not verify customer email entitlements", {
        shop,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }
  const emailMode = storedEmailMode;
  const expiryReminderEnabled = emailEntitled && Boolean(emailSettings?.expiryReminderEnabled);
  const emailProviderConfigured = emailMode === "SHOPIFY_NATIVE" || Boolean(
    process.env.RESEND_API_KEY && process.env.CREDITFLOW_EMAIL_FROM && emailEntitled,
  );
  const scopeStatuses = getScopeStatuses({
    configuredScopes: process.env.SCOPES ?? "",
    grantedScopes: access.grantedScopes,
    scopesVerified: access.scopesVerified,
  });
  const setupItems = buildOverviewSetupStatuses({
    connectionVerified: access.connectionVerified,
    storeConfigVerified: access.storeConfigVerified,
    scopeStatuses,
    emailMode,
    emailNotificationsEnabled: notificationsEnabled,
    emailProviderConfigured,
    expiryReminderEnabled,
    widgets: widgetRows,
    activeRewardCount,
  });

  let nativeActivity: Awaited<ReturnType<typeof loadNativeStoreCreditAnalytics>> | null = null;
  let activityUnavailable = false;
  try {
    nativeActivity = await loadNativeStoreCreditAnalytics({
      db,
      admin,
      shop,
      start: bounds.start,
      endExclusive: bounds.endExclusive,
      includeBalances: false,
      includeRepeatPurchaseMetrics: false,
      maxAccounts: 100,
      maxTransactionPagesPerAccount: 1,
    });
  } catch (error) {
    activityUnavailable = true;
    console.error("[Pikmora Perks] Overview could not load Shopify Store Credit activity", {
      shop,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }

  const transactionSummary = aggregateStoreCreditTransactions(
    nativeActivity?.transactions ?? [],
    {
      start: bounds.start,
      endExclusive: bounds.endExclusive,
      creditFlowTransactionIds: nativeActivity?.creditFlowTransactionIds ?? new Set<string>(),
      refundReversalTransactionIds: nativeActivity?.refundReversalTransactionIds ?? new Set<string>(),
      pageSize: 5,
    },
  );
  const coverage = nativeActivity?.coverage ?? null;
  const activityCoverageIncomplete = Boolean(
    !coverage ||
    coverage.cappedAccountCount > 0 ||
    coverage.failedAccountCount > 0 ||
    coverage.transactionHistoryIncompleteCount > 0
  );
  const redemptionTotal = getOverviewRedemptionTotal(transactionSummary, currencyCode, {
    available: !activityUnavailable && !activityCoverageIncomplete,
  });

  const issuedCredit = currencyCode
    ? creditIssuedGroups.find((group) => group.currencyCode === currencyCode)
    : null;
  const programMetricMap = new Map(
    programMetricRows.map((row) => [
      row.ruleId + ":" + row.currencyCode,
      {
        creditIssued: row.creditIssued,
        ordersRewarded: Number(row.ordersRewarded ?? 0n),
      },
    ]),
  );

  const recentIds = transactionSummary.recent.map((item) => item.id).filter(Boolean);
  const grantOrderReferences = recentIds.length > 0
    ? await db.creditGrant.findMany({
        where: { shop, shopifyTransactionGid: { in: recentIds } },
        select: { shopifyTransactionGid: true, orderGid: true },
      })
    : [];
  const grantOrderByTransaction = new Map(
    grantOrderReferences
      .filter((row) => row.shopifyTransactionGid && row.orderGid)
      .map((row) => [row.shopifyTransactionGid as string, row.orderGid as string]),
  );
  const orderGids = [...new Set(grantOrderByTransaction.values())];
  const orderSnapshots = orderGids.length > 0
    ? await db.automationExecution.findMany({
        where: { shop, orderGid: { in: orderGids }, orderName: { not: null } },
        orderBy: [{ evaluatedAt: "desc" }],
        distinct: ["orderGid"],
        select: { orderGid: true, orderName: true },
      })
    : [];
  const orderNameByGid = new Map(
    orderSnapshots
      .filter((row) => row.orderGid && row.orderName)
      .map((row) => [row.orderGid, row.orderName as string]),
  );
  const nativeOrderByTransactionId = new Map(
    (nativeActivity?.transactions ?? [])
      .filter((transaction) => transaction.id)
      .map((transaction) => [String(transaction.id), transaction.origin?.order ?? null]),
  );

  const recentTransactions = transactionSummary.recent.map((transaction, index) => {
    const presentation = getOverviewActivityPresentation(transaction.category);
    const nativeOrder = nativeOrderByTransactionId.get(transaction.id);
    const orderGid = nativeOrder?.id ?? grantOrderByTransaction.get(transaction.id) ?? null;
    const orderName = nativeOrder?.name ??
      (orderGid ? orderNameByGid.get(orderGid) : null) ??
      null;
    const numericOrderId = orderGid?.match(/gid:\/\/shopify\/Order\/(\d+)$/)?.[1] ?? null;
    return {
      id: transaction.id || transaction.category + "-" + transaction.createdAt + "-" + index,
      description: presentation.description,
      detail: presentation.detail,
      kind: presentation.kind,
      kindLabel: presentation.label,
      amount: transaction.amount,
      currencyCode: transaction.currencyCode,
      createdAt: transaction.createdAt,
      orderReference: orderName || (numericOrderId ? "#" + numericOrderId : null),
      orderUrl: numericOrderId ? "https://" + shop + "/admin/orders/" + numericOrderId : null,
    };
  });

  const programRows = activeRewardPrograms.map((program) => {
    const metric = currencyCode ? programMetricMap.get(program.id + ":" + currencyCode) : null;
    return {
      id: program.id,
      name: program.name,
      trigger: program.trigger,
      rewardType: program.rewardType,
      percentage: program.percentage?.toString() ?? null,
      fixedAmount: program.fixedAmount?.toString() ?? null,
      creditIssued: metric?.creditIssued ?? (currencyCode ? "0" : null),
      ordersRewarded: metric?.ordersRewarded ?? 0,
    };
  });

  const needsAttentionItems: Array<{
    key: string;
    title: string;
    description: string;
    count: number | null;
    href: string;
    action: string;
  }> = [];
  if (pendingRefundReviews > 0) needsAttentionItems.push({
    key: "refunds",
    title: "Refunds to review",
    description: "Some refunds need your review before store credit can be adjusted.",
    count: pendingRefundReviews,
    href: "/app/reversals",
    action: "Review refunds",
  });
  if (pendingNotificationIssues > 0) needsAttentionItems.push({
    key: "emails",
    title: "Reward email delivery",
    description: "Some reward emails failed or were bounced by the email provider.",
    count: pendingNotificationIssues,
    href: "/app/operations",
    action: "Review delivery",
  });
  if (pendingWebhookIssues > 0) needsAttentionItems.push({
    key: "webhooks",
    title: "Shopify events need attention",
    description: "Some Shopify events failed or need review.",
    count: pendingWebhookIssues,
    href: "/app/operations",
    action: "Review events",
  });
  if (pendingPrivacyRequests > 0) needsAttentionItems.push({
    key: "privacy",
    title: "Customer data requests",
    description: "Some customer data requests need review or retry.",
    count: pendingPrivacyRequests,
    href: "/app/privacy-requests",
    action: "Review requests",
  });
  if (pendingBillingUsageReviews > 0) needsAttentionItems.push({
    key: "billing",
    title: "Billing usage needs review",
    description: "Some billing usage events could not be reconciled automatically.",
    count: pendingBillingUsageReviews,
    href: "/app/operations",
    action: "Review usage",
  });
  const widgetSetup = setupItems.find((item) => item.key === "widgets");
  if (widgetSetup && widgetSetup.status !== "CONFIGURED") needsAttentionItems.push({
    key: "widgets",
    title: "Storefront widgets",
    description: widgetSetup.description,
    count: null,
    href: widgetSetup.href,
    action: "Open widgets",
  });
  const emailSetup = setupItems.find((item) => item.key === "emails");
  if (emailSetup && (emailSetup.status === "NEEDS_ATTENTION" || emailSetup.status === "NOT_SET_UP")) {
    needsAttentionItems.push({
      key: "email-setup",
      title: "Reward emails",
      description: emailSetup.description,
      count: null,
      href: emailSetup.href,
      action: "Configure emails",
    });
  }
  const permissionSetup = setupItems.find((item) => item.key === "permissions");
  if (permissionSetup?.status === "NEEDS_ATTENTION") needsAttentionItems.push({
    key: "permissions",
    title: "Shopify permissions",
    description: permissionSetup.description,
    count: null,
    href: permissionSetup.href,
    action: "Review permissions",
  });
  const connectionSetup = setupItems.find((item) => item.key === "connection");
  if (connectionSetup?.status === "NEEDS_ATTENTION") needsAttentionItems.push({
    key: "connection",
    title: "Shopify connection",
    description: connectionSetup.description,
    count: null,
    href: connectionSetup.href,
    action: "Check connection",
  });

  const navigationContext = {
    shop: requestUrl.searchParams.get("shop") ?? shop,
    host: requestUrl.searchParams.get("host") ?? "",
    embedded: requestUrl.searchParams.get("embedded") ?? "",
    locale: requestUrl.searchParams.get("locale") ?? "",
  };

  return {
    storeName,
    currencyCode,
    timeZone,
    from,
    to,
    rangeKey: reportingRange.rangeKey,
    rangeError: reportingRange.rangeError,
    rangeLabel,
    navigationContext,
    creditIssued: issuedCredit?._sum.amount?.toString() ?? (currencyCode ? "0" : null),
    creditIssuedCount: issuedCredit?._count._all ?? 0,
    creditRedeemed: redemptionTotal.amount,
    creditRedeemedCount: redemptionTotal.count,
    redemptionAvailable: redemptionTotal.available,
    activeRewardCount,
    ordersRewarded: Number(issuedGrantMetricsRows[0]?.orderCount ?? 0n),
    customersRewarded: Number(issuedGrantMetricsRows[0]?.customerCount ?? 0n),
    needsAttentionItems,
    setupItems,
    setupCompletionCount: setupItems.filter((item) => item.status === "CONNECTED" || item.status === "CONFIGURED").length,
    activeRewardPrograms: programRows,
    recentTransactions,
    activityUnavailable,
    activityCoverageIncomplete,
    activityCoverage: coverage
      ? {
          knownAccountCount: coverage.knownAccountCount,
          queriedAccountCount: coverage.queriedAccountCount,
          cappedAccountCount: coverage.cappedAccountCount,
          failedAccountCount: coverage.failedAccountCount,
          incompleteHistoryCount: coverage.transactionHistoryIncompleteCount,
        }
      : null,
  };
};

function formatMoney(amount: string | number | null, currencyCode: string | null) {
  if (amount === null || amount === undefined || !currencyCode) return "—";
  const value = Number(amount);
  if (!Number.isFinite(value)) return "—";
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency: currencyCode }).format(value);
  } catch {
    return currencyCode + " " + value.toLocaleString("en-IN");
  }
}

function formatTimestamp(value: string, timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone,
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(value));
  } catch {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "UTC",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(value));
  }
}

function formatDateOnly(value: string, timeZone: string) {
  const date = new Date(value + "T12:00:00.000Z");
  return new Intl.DateTimeFormat("en-IN", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

function humanize(value: string) {
  return value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function statusLabel(status: string) {
  switch (status) {
    case "CONNECTED": return "Connected";
    case "CONFIGURED": return "Ready";
    case "NEEDS_ATTENTION": return "Setup required";
    case "NOT_SET_UP": return "Setup required";
    case "UNVERIFIED": return "Check display";
    default: return "Check setup";
  }
}

function statusClass(status: string) {
  if (status === "CONNECTED" || status === "CONFIGURED") return "pp-status pp-status--success";
  if (status === "NEEDS_ATTENTION" || status === "NOT_SET_UP" || status === "UNVERIFIED") return "pp-status pp-status--warning";
  return "pp-status pp-status--neutral";
}

function rewardDescription(program: {
  rewardType: string;
  percentage: string | null;
  fixedAmount: string | null;
}, currencyCode: string | null) {
  if (program.rewardType === "PERCENTAGE") return (program.percentage ?? "—") + "% cashback";
  return formatMoney(program.fixedAmount, currencyCode) + " store credit";
}

export default function Dashboard() {
  const data = useLoaderData<typeof loader>();
  const [selectedRange, setSelectedRange] = useState(data.rangeKey);
  useEffect(() => setSelectedRange(data.rangeKey), [data.rangeKey]);

  const reportRange = formatDateOnly(data.from, data.timeZone) + " – " + formatDateOnly(data.to, data.timeZone);
  const creditIssuedFormat = formatMoney(data.creditIssued, data.currencyCode);
  const creditRedeemedFormat = formatMoney(data.creditRedeemed, data.currencyCode);
  const context = data.navigationContext;

  return (
    <s-page heading="Overview" inlineSize="large">
      <main className="pp-overview">
        <header className="pp-overview-head">
          <div>
            <h1 className="pp-overview-title">Overview</h1>
            <p className="pp-overview-description">Your store credit rewards at a glance.</p>
          </div>
          <Form method="get" className="pp-overview-range-form">
            {context.shop ? <input type="hidden" name="shop" value={context.shop}/> : null}
            {context.host ? <input type="hidden" name="host" value={context.host}/> : null}
            {context.embedded ? <input type="hidden" name="embedded" value={context.embedded}/> : null}
            {context.locale ? <input type="hidden" name="locale" value={context.locale}/> : null}
            <select name="range" value={selectedRange} onChange={(event)=>setSelectedRange(event.currentTarget.value)} aria-label="Reporting period">
              <option value="today">Today</option>
              <option value="last_7_days">Last 7 days</option>
              <option value="last_30_days">Last 30 days</option>
              <option value="last_90_days">Last 90 days</option>
              <option value="custom">Custom date range</option>
            </select>
            {selectedRange==="custom"?(
              <div className="pp-overview-range-custom">
                <input type="date" name="from" aria-label="Start date" defaultValue={data.from} required/>
                <input type="date" name="to" aria-label="End date" defaultValue={data.to} required/>
              </div>
            ):null}
            <button type="submit">Apply</button>
            {data.rangeError?<p className="pp-overview-range-error" role="alert">{data.rangeError}</p>:null}
          </Form>
        </header>

        <section className="pp-overview-stats" aria-label={"Performance for "+data.rangeLabel}>
          <article className="pp-overview-stat">
            <span className="pp-overview-stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><ellipse cx="9" cy="6" rx="6" ry="3"/><path d="M3 6v4c0 1.7 2.7 3 6 3 1.1 0 2.1-.1 3-.4M3 10v4c0 1.7 2.7 3 6 3M15 9c3.3 0 6 1.3 6 3s-2.7 3-6 3-6-1.3-6-3 2.7-3 6-3Z"/><path d="M9 12v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/></svg></span>
            <span className="pp-overview-stat-label">Credit issued</span>
            <strong className="pp-overview-stat-value">{creditIssuedFormat}</strong>
            <span className="pp-overview-stat-note">{data.creditIssuedCount.toLocaleString("en-IN")} reward transactions</span>
          </article>
          <article className="pp-overview-stat">
            <span className="pp-overview-stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7h16l-1.5 12h-13L4 7Z"/><path d="M8 7a4 4 0 0 1 8 0M8 12h8M8 15h5"/></svg></span>
            <span className="pp-overview-stat-label">Credit redeemed</span>
            <strong className="pp-overview-stat-value">{creditRedeemedFormat}</strong>
            <span className="pp-overview-stat-note">{data.redemptionAvailable?data.creditRedeemedCount.toLocaleString("en-IN")+" redemption transactions":"Unavailable · incomplete Shopify history"}</span>
          </article>
          <article className="pp-overview-stat">
            <span className="pp-overview-stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 5h2l2.2 10.2a2 2 0 0 0 2 1.6h8.6a2 2 0 0 0 1.9-1.5L21 9H7"/><circle cx="10" cy="20" r="1.3"/><circle cx="18" cy="20" r="1.3"/></svg></span>
            <span className="pp-overview-stat-label">Orders rewarded</span>
            <strong className="pp-overview-stat-value">{data.ordersRewarded.toLocaleString("en-IN")}</strong>
            <span className="pp-overview-stat-note">Unique orders that earned credit</span>
          </article>
          <article className="pp-overview-stat">
            <span className="pp-overview-stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20v-1.5a6.5 6.5 0 0 1 13 0V20M16 5.5a3.5 3.5 0 0 1 0 6.8M18 14a4.5 4.5 0 0 1 3.5 4.4V20"/></svg></span>
            <span className="pp-overview-stat-label">Customers rewarded</span>
            <strong className="pp-overview-stat-value">{data.customersRewarded.toLocaleString("en-IN")}</strong>
            <span className="pp-overview-stat-note">Unique customers who earned credit</span>
          </article>
        </section>
        <p className="pp-overview-footnote">The selected period is {data.rangeLabel} ({reportRange}) in {data.timeZone}. Credit issued counts successfully issued reward grants; credit redeemed counts successful checkout redemption transactions only.</p>

        <div className="pp-overview-layout">
          <div className="pp-overview-main-column">
            <section className="pp-overview-card" aria-labelledby="pp-overview-attention-title">
              <div className="pp-overview-card-head">
                <div><h2 id="pp-overview-attention-title">Needs attention</h2><p>Items that need your review or setup.</p></div>
                {data.needsAttentionItems.length>0?<span className="pp-status pp-status--warning">{data.needsAttentionItems.length} items</span>:null}
              </div>
              {data.needsAttentionItems.length>0?(
                <div className="pp-overview-attention-list">
                  {data.needsAttentionItems.map(item=>(
                    <article className="pp-overview-attention-row" key={item.key}>
                      <span className="pp-overview-alert-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3 2.8 19h18.4L12 3Z"/><path d="M12 9v4M12 16.5h.01"/></svg></span>
                      <div className="pp-overview-copy">
                        <span className="pp-overview-row-title">{item.title}</span>
                        <span className="pp-overview-row-detail">{item.description}</span>
                      </div>
                      {item.count!==null?<span className="pp-overview-count">{item.count.toLocaleString("en-IN")}</span>:null}
                      <Link className="pp-overview-link" to={item.href}>{item.action} ›</Link>
                    </article>
                  ))}
                </div>
              ):(
                <div className="pp-overview-empty"><strong>Everything is looking good.</strong><span>No items currently need your attention.</span></div>
              )}
            </section>

            <section className="pp-overview-card" aria-labelledby="pp-overview-programs-title">
              <div className="pp-overview-card-head">
                <div><h2 id="pp-overview-programs-title">Reward programs</h2><p>{data.activeRewardCount.toLocaleString("en-IN")} active reward programs</p></div>
                <Link className="pp-overview-link" to="/app/automations">View all programs ›</Link>
              </div>
              {data.activeRewardPrograms.length>0?(
                <div className="pp-overview-program-list">
                  {data.activeRewardPrograms.map(program=>(
                    <article className="pp-overview-program-row" key={program.id}>
                      <div className="pp-overview-program-main">
                        <span className="pp-overview-program-name" title={program.name}>{program.name}</span>
                        <span className="pp-overview-program-meta">Trigger: {humanize(program.trigger)}</span>
                      </div>
                      <div className="pp-overview-program-side">
                        <span className="pp-overview-program-reward">{rewardDescription(program,data.currencyCode)}</span>
                        <span className="pp-status pp-status--success">Active</span>
                      </div>
                      <div className="pp-overview-program-performance">
                        <span>Credit issued: <strong>{formatMoney(program.creditIssued,data.currencyCode)}</strong></span>
                        <span>Orders rewarded: <strong>{program.ordersRewarded.toLocaleString("en-IN")}</strong></span>
                      </div>
                    </article>
                  ))}
                </div>
              ):(
                <div className="pp-overview-empty"><strong>No active reward programs yet.</strong><Link className="pp-overview-link" to="/app/automations">Create a reward ›</Link></div>
              )}
            </section>
          </div>

          <aside className="pp-overview-card pp-overview-setup-card" aria-labelledby="pp-overview-setup-title">
            <div className="pp-overview-card-head">
              <div><h2 id="pp-overview-setup-title">Store setup</h2><p>Get the most out of Pikmora Perks.</p></div>
              <div className="pp-overview-setup-progress">
                <strong>{data.setupCompletionCount} of 4 completed</strong>
                <span className="pp-overview-progress-track" aria-hidden="true"><span style={{width:(data.setupCompletionCount/4*100)+"%"}}/></span>
              </div>
            </div>
            <div className="pp-overview-setup-list">
              {data.setupItems.map(item=>(
                <article className="pp-overview-setup-row" key={item.key}>
                  <div className="pp-overview-copy">
                    <span className="pp-overview-row-title">{item.label}</span>
                    <span className="pp-overview-setup-detail">{item.description}</span>
                  </div>
                  <div className="pp-overview-setup-side">
                    <span className={statusClass(item.status)}>{statusLabel(item.status)}</span>
                    {item.status==="CONNECTED"||item.status==="CONFIGURED"?null:<Link className="pp-overview-link" to={item.href}>{item.action} ›</Link>}
                  </div>
                </article>
              ))}
            </div>
          </aside>
        </div>

        <section className="pp-overview-card pp-overview-activity" aria-labelledby="pp-overview-activity-title">
          <div className="pp-overview-card-head">
            <div><h2 id="pp-overview-activity-title">Recent activity</h2><p>The latest Store Credit transactions in your store.</p></div>
            <Link className="pp-overview-link" to="/app/analytics">View all transactions ›</Link>
          </div>
          {data.activityUnavailable?(
            <div className="pp-overview-empty"><span>Recent Store Credit activity is temporarily unavailable.</span><Link className="pp-overview-link" to="/app/analytics">Open transactions</Link></div>
          ):data.recentTransactions.length>0?(
            <div className="pp-overview-table-wrap">
              <table className="pp-overview-table">
                <thead><tr><th>Activity</th><th>Order / Reference</th><th>Date &amp; time</th><th>Amount</th></tr></thead>
                <tbody>
                  {data.recentTransactions.map(entry=>{
                    const amountClass=entry.kind==="CREDIT"?"pp-overview-credit":entry.kind==="DEBIT"?"pp-overview-debit":"pp-overview-unknown";
                    const sign=entry.kind==="CREDIT"?"+":entry.kind==="DEBIT"?"−":"";
                    return (
                      <tr key={entry.id}>
                        <td><div className="pp-overview-activity-main"><span className="pp-overview-activity-title">{entry.description}</span><span className="pp-overview-activity-detail">{entry.detail}</span></div></td>
                        <td>{entry.orderReference&&entry.orderUrl?<a className="pp-overview-order" href={entry.orderUrl} target="_top" rel="noreferrer">{entry.orderReference}</a>:<span className="pp-overview-order-muted">{entry.orderReference??"—"}</span>}</td>
                        <td className="pp-overview-date">{formatTimestamp(entry.createdAt,data.timeZone)}</td>
                        <td className={"pp-overview-amount "+amountClass}>{sign}{formatMoney(entry.amount,entry.currencyCode)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ):(
            <div className="pp-overview-empty"><strong>No Store Credit activity in this period.</strong><span>Transactions will appear here when store credit is issued, redeemed or adjusted.</span></div>
          )}
        </section>

        {data.activityCoverageIncomplete?(
          <p className="pp-overview-caveat" role="note">
            Some Shopify account histories could not be fully checked. The redemption KPI is therefore unavailable rather than estimated from a partial sample.
            {data.activityCoverage?.cappedAccountCount? " "+data.activityCoverage.cappedAccountCount+" older customer account(s) were not queried.":""}
            {data.activityCoverage?.failedAccountCount? " "+data.activityCoverage.failedAccountCount+" account history(ies) could not be loaded.":""}
            {data.activityCoverage?.incompleteHistoryCount? " "+data.activityCoverage.incompleteHistoryCount+" account history(ies) have more transactions to load.":""}
          </p>
        ):null}
      </main>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
