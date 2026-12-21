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
  buildOverviewPerformanceSeries,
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
  const performanceSeries = !activityUnavailable && !activityCoverageIncomplete
    ? buildOverviewPerformanceSeries(nativeActivity?.transactions ?? [], {
        currencyCode,
        start: bounds.start,
        endExclusive: bounds.endExclusive,
        timeZone,
        creditFlowTransactionIds: nativeActivity?.creditFlowTransactionIds ?? new Set<string>(),
        refundReversalTransactionIds: nativeActivity?.refundReversalTransactionIds ?? new Set<string>(),
      })
    : null;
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
    performanceSeries,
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
  if (status === "CONNECTED" || status === "CONFIGURED") return "pp-ovr-status pp-ovr-status--success";
  if (status === "NEEDS_ATTENTION" || status === "NOT_SET_UP" || status === "UNVERIFIED") return "pp-ovr-status pp-ovr-status--warning";
  return "pp-ovr-status pp-ovr-status--neutral";
}

function rewardDescription(program: {
  rewardType: string;
  percentage: string | null;
  fixedAmount: string | null;
}, currencyCode: string | null) {
  if (program.rewardType === "PERCENTAGE") return (program.percentage ?? "—") + "% cashback";
  return formatMoney(program.fixedAmount, currencyCode) + " store credit";
}


function OverviewIcon({ name }: { name: string }) {
  const content = (() => {
    switch (name) {
      case "emails":
      case "email-setup":
        return <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></>;
      case "billing":
        return <><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h4"/></>;
      case "refunds":
        return <><path d="M4 7v5h5"/><path d="M5.5 12a7 7 0 1 0 2-5L4 10"/></>;
      case "webhooks":
        return <><path d="M8 7 4 12l4 5M16 7l4 5-4 5M14 5l-4 14"/></>;
      case "privacy":
      case "permissions":
      case "connection":
        return <><path d="M12 3 20 6v5c0 5-3.4 8.3-8 10-4.6-1.7-8-5-8-10V6l8-3Z"/><path d="m8.5 12 2.2 2.2 4.8-5"/></>;
      case "widgets":
        return <><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></>;
      case "cart":
        return <><path d="M3 4h2l2.2 10.2a2 2 0 0 0 2 1.6h8.6a2 2 0 0 0 1.9-1.5L21 8H7"/><circle cx="10" cy="20" r="1.2"/><circle cx="18" cy="20" r="1.2"/></>;
      case "customers":
        return <><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20v-1.5a6.5 6.5 0 0 1 13 0V20M16 5.5a3.5 3.5 0 0 1 0 6.8M18 14a4.5 4.5 0 0 1 3.5 4.4V20"/></>;
      case "program-fixed":
        return <><path d="M4 10h16v10H4zM3 7h18v3H3z"/><path d="M12 7v13M12 7H8.5a2.5 2.5 0 1 1 2.5-2.5V7ZM12 7h3.5A2.5 2.5 0 1 0 13 4.5V7Z"/></>;
      case "program-percent":
        return <><circle cx="12" cy="12" r="9"/><path d="m8 16 8-8M8.5 8.5h.01M15.5 15.5h.01"/></>;
      case "program-star":
        return <path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z"/>;
      case "store":
        return <><path d="M4 10h16v10H4zM3 10l2-6h14l2 6"/><path d="M8 20v-6h8v6M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/></>;
      case "credit":
        return <><ellipse cx="9" cy="6" rx="6" ry="3"/><path d="M3 6v4c0 1.7 2.7 3 6 3M3 10v4c0 1.7 2.7 3 6 3M15 9c3.3 0 6 1.3 6 3s-2.7 3-6 3-6-1.3-6-3 2.7-3 6-3Z"/><path d="M9 12v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/></>;
      case "debit":
        return <><circle cx="12" cy="12" r="9"/><path d="M12 7v10M8 13l4 4 4-4"/></>;
      default:
        return <><path d="M12 3 2.8 19h18.4L12 3Z"/><path d="M12 9v4M12 16.5h.01"/></>;
    }
  })();

  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{content}</svg>;
}

function OverviewPerformanceChart({ series }: {
  series: Array<{ label: string; issued: number; redeemed: number }> | null;
}) {
  if (!series) {
    return (
      <div className="pp-ovr-chart-empty">
        <strong>Performance chart unavailable</strong>
        <span>Shopify transaction history for this period is incomplete. The chart is hidden rather than showing partial figures.</span>
      </div>
    );
  }

  const hasActivity = series.some((point) => point.issued > 0 || point.redeemed > 0);
  if (!hasActivity) {
    return (
      <div className="pp-ovr-chart-empty">
        <strong>No reward activity in this period</strong>
        <span>Credits issued and redeemed will appear here when Shopify has matching transactions.</span>
      </div>
    );
  }

  const maximum = Math.max(1, ...series.flatMap((point) => [point.issued, point.redeemed]));
  const chartMaximum = Math.max(4, Math.ceil(maximum / 4) * 4);
  const xStart = 48;
  const xEnd = 598;
  const yTop = 14;
  const yBottom = 142;
  const positions = series.map((point, index) => {
    const x = series.length === 1 ? (xStart + xEnd) / 2 : xStart + ((xEnd - xStart) * index) / (series.length - 1);
    const issuedY = yBottom - (point.issued / chartMaximum) * (yBottom - yTop);
    const redeemedY = yBottom - (point.redeemed / chartMaximum) * (yBottom - yTop);
    return { ...point, x, issuedY, redeemedY };
  });
  const issuedPoints = positions.map((point) => point.x + "," + point.issuedY).join(" ");
  const redeemedPoints = positions.map((point) => point.x + "," + point.redeemedY).join(" ");
  const numberFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

  return (
    <svg className="pp-ovr-chart" viewBox="0 0 620 186" role="img" aria-label="Actual store credit issued and redeemed from Shopify transaction history">
      {[0, 1, 2, 3, 4].map((tick) => {
        const y = yTop + ((yBottom - yTop) * tick) / 4;
        const value = chartMaximum * (1 - tick / 4);
        return (
          <g key={tick}>
            <line x1={xStart} x2={xEnd} y1={y} y2={y} className="pp-ovr-chart-gridline"/>
            <text x="38" y={y + 4} textAnchor="end" className="pp-ovr-chart-axis">{numberFormat.format(value)}</text>
          </g>
        );
      })}
      <polyline points={issuedPoints} className="pp-ovr-chart-line pp-ovr-chart-line--issued"/>
      <polyline points={redeemedPoints} className="pp-ovr-chart-line pp-ovr-chart-line--redeemed"/>
      {positions.map((point, index) => (
        <g key={index}>
          <circle cx={point.x} cy={point.issuedY} r="3" className="pp-ovr-chart-dot pp-ovr-chart-dot--issued"/>
          <circle cx={point.x} cy={point.redeemedY} r="3" className="pp-ovr-chart-dot pp-ovr-chart-dot--redeemed"/>
          <text x={point.x} y="169" textAnchor="middle" className="pp-ovr-chart-axis">{point.label}</text>
        </g>
      ))}
    </svg>
  );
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
      <main className="pp-ovr-shell">
        <header className="pp-ovr-header">
          <div>
            <h1 className="pp-ovr-title">Overview</h1>
            <p className="pp-ovr-description">Your store credit rewards at a glance.</p>
          </div>
          <Form method="get" className="pp-ovr-range-form">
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
            {selectedRange === "custom" ? (
              <div className="pp-ovr-range-custom">
                <label><span>From</span><input type="date" name="from" aria-label="Start date" defaultValue={data.from} required/></label>
                <label><span>To</span><input type="date" name="to" aria-label="End date" defaultValue={data.to} required/></label>
              </div>
            ) : null}
            <button type="submit">Apply</button>
            {data.rangeError ? <p className="pp-ovr-range-error" role="alert">{data.rangeError}</p> : null}
          </Form>
        </header>

        <section className="pp-ovr-kpis" aria-label={"Performance for " + data.rangeLabel}>
          <article className="pp-ovr-kpi">
            <span className="pp-ovr-kpi-icon"><OverviewIcon name="credit"/></span>
            <div className="pp-ovr-kpi-copy">
              <span className="pp-ovr-kpi-label">Credit issued</span>
              <strong className="pp-ovr-kpi-value">{creditIssuedFormat}</strong>
              <span className="pp-ovr-kpi-note">{data.creditIssuedCount.toLocaleString("en-IN")} reward transactions</span>
            </div>
          </article>
          <article className="pp-ovr-kpi">
            <span className="pp-ovr-kpi-icon"><OverviewIcon name="program-fixed"/></span>
            <div className="pp-ovr-kpi-copy">
              <span className="pp-ovr-kpi-label">Credit redeemed</span>
              <strong className="pp-ovr-kpi-value">{creditRedeemedFormat}</strong>
              <span className="pp-ovr-kpi-note">{data.redemptionAvailable ? data.creditRedeemedCount.toLocaleString("en-IN") + " redemption transactions" : "Unavailable · incomplete Shopify history"}</span>
            </div>
          </article>
          <article className="pp-ovr-kpi">
            <span className="pp-ovr-kpi-icon"><OverviewIcon name="cart"/></span>
            <div className="pp-ovr-kpi-copy">
              <span className="pp-ovr-kpi-label">Orders rewarded</span>
              <strong className="pp-ovr-kpi-value">{data.ordersRewarded.toLocaleString("en-IN")}</strong>
              <span className="pp-ovr-kpi-note">Unique orders that earned credit</span>
            </div>
          </article>
          <article className="pp-ovr-kpi">
            <span className="pp-ovr-kpi-icon"><OverviewIcon name="customers"/></span>
            <div className="pp-ovr-kpi-copy">
              <span className="pp-ovr-kpi-label">Customers rewarded</span>
              <strong className="pp-ovr-kpi-value">{data.customersRewarded.toLocaleString("en-IN")}</strong>
              <span className="pp-ovr-kpi-note">Unique customers who earned credit</span>
            </div>
          </article>
        </section>

        <p className="pp-ovr-footnote">The selected period is {data.rangeLabel} ({reportRange}) in {data.timeZone}. Issued credit reflects successfully issued reward grants; redeemed credit reflects successful checkout redemptions only.</p>

        <div className="pp-ovr-primary-grid">
          <section className="pp-ovr-panel" aria-labelledby="pp-ovr-attention-title">
            <div className="pp-ovr-panel-head">
              <div className="pp-ovr-panel-heading">
                <span className="pp-ovr-heading-icon pp-ovr-heading-icon--warning"><OverviewIcon name="attention"/></span>
                <div><h2 id="pp-ovr-attention-title">Needs attention</h2><p>Items that need your review or setup.</p></div>
              </div>
              <span className="pp-ovr-count-total">{data.needsAttentionItems.length > 0 ? data.needsAttentionItems.length + " items" : "All clear"}</span>
            </div>
            {data.needsAttentionItems.length > 0 ? (
              <div className="pp-ovr-attention-list">
                {data.needsAttentionItems.map((item) => (
                  <article className="pp-ovr-attention-row" key={item.key}>
                    <span className="pp-ovr-row-icon"><OverviewIcon name={item.key}/></span>
                    <div className="pp-ovr-row-copy">
                      <strong>{item.title}</strong>
                      <span>{item.description}</span>
                    </div>
                    {item.count !== null ? <span className="pp-ovr-count">{item.count.toLocaleString("en-IN")}</span> : <span/>}
                    <Link className="pp-ovr-row-arrow" to={item.href} aria-label={item.action} title={item.action}>›</Link>
                  </article>
                ))}
              </div>
            ) : (
              <div className="pp-ovr-empty"><strong>Everything is looking good.</strong><span>No items currently need your attention.</span></div>
            )}
            <Link className="pp-ovr-review-refunds" to="/app/reversals">
              <span className="pp-ovr-row-icon"><OverviewIcon name="refunds"/></span>
              <span>Review refunds</span>
              <span aria-hidden="true">›</span>
            </Link>
          </section>

          <section className="pp-ovr-panel" aria-labelledby="pp-ovr-programs-title">
            <div className="pp-ovr-panel-head">
              <div className="pp-ovr-panel-heading">
                <span className="pp-ovr-heading-icon"><OverviewIcon name="program-star"/></span>
                <div><h2 id="pp-ovr-programs-title">Reward programs</h2><p>{data.activeRewardCount.toLocaleString("en-IN")} active reward programs</p></div>
              </div>
              <Link className="pp-ovr-panel-link" to="/app/automations">View all programs <span aria-hidden="true">›</span></Link>
            </div>
            {data.activeRewardPrograms.length > 0 ? (
              <div className="pp-ovr-program-list">
                {data.activeRewardPrograms.map((program) => (
                  <article className="pp-ovr-program-row" key={program.id}>
                    <span className="pp-ovr-program-icon"><OverviewIcon name={program.rewardType === "PERCENTAGE" ? "program-percent" : "program-fixed"}/></span>
                    <div className="pp-ovr-program-main">
                      <strong title={program.name}>{program.name}</strong>
                      <span>Trigger: {humanize(program.trigger)}</span>
                    </div>
                    <div className="pp-ovr-program-performance">
                      <span>Credit issued <strong>{formatMoney(program.creditIssued, data.currencyCode)}</strong></span>
                      <span>Orders rewarded <strong>{program.ordersRewarded.toLocaleString("en-IN")}</strong></span>
                    </div>
                    <div className="pp-ovr-program-side">
                      <strong>{rewardDescription(program, data.currencyCode)}</strong>
                      <span className="pp-ovr-status pp-ovr-status--success">Active</span>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="pp-ovr-empty"><strong>No active reward programs yet.</strong><Link className="pp-ovr-panel-link" to="/app/automations">Create a reward ›</Link></div>
            )}
          </section>
        </div>

        <div className="pp-ovr-bottom-grid">
          <section className="pp-ovr-panel pp-ovr-setup-panel" aria-labelledby="pp-ovr-setup-title">
            <div className="pp-ovr-panel-head">
              <div className="pp-ovr-panel-heading">
                <span className="pp-ovr-heading-icon"><OverviewIcon name="store"/></span>
                <div><h2 id="pp-ovr-setup-title">Store setup</h2><p>Get the most out of Pikmora Perks.</p></div>
              </div>
              <div className="pp-ovr-setup-progress">
                <strong>{data.setupCompletionCount} of 4 completed</strong>
                <span className="pp-ovr-progress-track"><span style={{width: (data.setupCompletionCount / 4 * 100) + "%"}}/></span>
              </div>
            </div>
            <div className="pp-ovr-setup-list">
              {data.setupItems.map((item) => {
                const complete = item.status === "CONNECTED" || item.status === "CONFIGURED";
                return (
                  <article className="pp-ovr-setup-row" key={item.key}>
                    <span className={"pp-ovr-setup-check" + (complete ? " is-complete" : "")}>{complete ? "✓" : "○"}</span>
                    <div className="pp-ovr-setup-copy">
                      <strong>{item.label}</strong>
                      <span>{item.description}</span>
                    </div>
                    <div className="pp-ovr-setup-side">
                      <span className={statusClass(item.status)}>{statusLabel(item.status)}</span>
                      {item.key === "widgets" || (!complete && item.key !== "widgets") ? <Link className="pp-ovr-panel-link" to={item.href}>{item.action} ›</Link> : null}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="pp-ovr-panel pp-ovr-performance-panel" aria-labelledby="pp-ovr-performance-title">
            <div className="pp-ovr-panel-head">
              <div className="pp-ovr-panel-heading">
                <span className="pp-ovr-heading-icon"><OverviewIcon name="program-percent"/></span>
                <div><h2 id="pp-ovr-performance-title">Reward performance</h2><p>Credits issued vs. redeemed</p></div>
              </div>
              <div className="pp-ovr-legend">
                <span><i className="pp-ovr-legend-dot pp-ovr-legend-dot--issued"/>Issued</span>
                <span><i className="pp-ovr-legend-dot pp-ovr-legend-dot--redeemed"/>Redeemed</span>
              </div>
            </div>
            <div className="pp-ovr-chart-wrap"><OverviewPerformanceChart series={data.performanceSeries}/></div>
          </section>

          <section className="pp-ovr-panel pp-ovr-recent-panel" aria-labelledby="pp-ovr-recent-title">
            <div className="pp-ovr-panel-head">
              <div className="pp-ovr-panel-heading">
                <span className="pp-ovr-heading-icon"><OverviewIcon name="credit"/></span>
                <div><h2 id="pp-ovr-recent-title">Recent activity</h2><p>Latest Store Credit transactions.</p></div>
              </div>
              <Link className="pp-ovr-panel-link" to="/app/analytics">View all transactions <span aria-hidden="true">›</span></Link>
            </div>
            {data.activityUnavailable ? (
              <div className="pp-ovr-empty"><strong>Activity temporarily unavailable</strong><span>Open Transactions to review the latest records.</span><Link className="pp-ovr-panel-link" to="/app/analytics">Open transactions ›</Link></div>
            ) : data.recentTransactions.length > 0 ? (
              <div className="pp-ovr-recent-list">
                {data.recentTransactions.map((entry) => {
                  const amountClass = entry.kind === "CREDIT" ? "pp-ovr-amount--credit" : entry.kind === "DEBIT" ? "pp-ovr-amount--debit" : "pp-ovr-amount--unknown";
                  const sign = entry.kind === "CREDIT" ? "+" : entry.kind === "DEBIT" ? "−" : "";
                  return (
                    <article className="pp-ovr-recent-row" key={entry.id}>
                      <span className={"pp-ovr-recent-icon " + amountClass}><OverviewIcon name={entry.kind === "CREDIT" ? "credit" : entry.kind === "DEBIT" ? "debit" : "attention"}/></span>
                      <div className="pp-ovr-recent-copy">
                        <strong>{entry.description}</strong>
                        <span>{entry.orderReference && entry.orderUrl ? <a className="pp-ovr-recent-order" href={entry.orderUrl} target="_top" rel="noreferrer">{entry.orderReference}</a> : (entry.orderReference ?? "No order reference")} · {formatTimestamp(entry.createdAt, data.timeZone)}</span>
                      </div>
                      <strong className={"pp-ovr-recent-amount " + amountClass}>{sign}{formatMoney(entry.amount, entry.currencyCode)}</strong>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="pp-ovr-empty"><strong>No Store Credit activity in this period.</strong><span>Transactions will appear here when store credit is issued, redeemed or adjusted.</span></div>
            )}
          </section>
        </div>

        {data.activityCoverageIncomplete ? (
          <p className="pp-ovr-caveat" role="note">
            Some Shopify account histories could not be fully checked. Redemption and performance history are therefore not presented as complete.
            {data.activityCoverage?.cappedAccountCount ? " " + data.activityCoverage.cappedAccountCount + " older customer account(s) were not queried." : ""}
            {data.activityCoverage?.failedAccountCount ? " " + data.activityCoverage.failedAccountCount + " account history(ies) could not be loaded." : ""}
            {data.activityCoverage?.incompleteHistoryCount ? " " + data.activityCoverage.incompleteHistoryCount + " account history(ies) have more transactions to load." : ""}
          </p>
        ) : null}
      </main>
    </s-page>
  );
}


export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
