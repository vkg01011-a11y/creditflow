import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";

import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  addDateOnlyDays,
  dateOnlyInTimeZone,
  dateRangeUtcBounds,
  isValidTimeZone,
} from "../domain/shop-time.mjs";
import { getScopeStatuses } from "../domain/onboarding.mjs";
import { aggregateStoreCreditTransactions } from "../domain/store-credit-analytics.mjs";
import {
  buildOverviewSetupStatuses,
  getOverviewActivityPresentation,
} from "../domain/overview-dashboard.mjs";
import { verifyOverviewOnboardingAccess } from "../services/onboarding.server.mjs";
import { loadNativeStoreCreditAnalytics } from "../services/native-store-credit-analytics.server";
import { getBillingStatus } from "../services/billing.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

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
  const from = addDateOnlyDays(today, -29);
  const bounds = dateRangeUtcBounds(from, today, timeZone);
  const currencyCode = access.currencyCode || merchant?.primaryCurrencyCode || null;
  const storeName = access.storeName || merchant?.shopName || shop;

  const [
    activeRewardCount,
    activeRewardPrograms,
    creditIssuedGroups,
    issuedGrantMetricsRows,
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
      take: 3,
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
    db.$queryRaw<Array<{ orderCount: bigint; customerCount: bigint }>>`
      SELECT COUNT(DISTINCT "orderGid") AS "orderCount",
             COUNT(DISTINCT "customerGid") AS "customerCount"
      FROM "CreditGrant"
      WHERE "shop" = ${shop}
        AND "status" = 'ISSUED'
        AND "issuedAt" >= ${bounds.start}
        AND "issuedAt" < ${bounds.endExclusive}
    `,
    db.creditReversal.count({
      where: { shop, status: { in: ["REVIEW_REQUIRED", "PROCESSING"] } },
    }),
    db.privacyRequest.count({
      where: {
        shop,
        type: "CUSTOMERS_DATA_REQUEST",
        status: { not: "COMPLETED" },
      },
    }),
    db.emailNotificationSettings.findUnique({
      where: { shop },
      select: {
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

  const storedEmailMode = emailSettings?.issuedEmailMode ?? "SHOPIFY_NATIVE";
  const needsPaidEmailEntitlement = storedEmailMode === "CREDITFLOW_CUSTOM" ||
    Boolean(emailSettings?.expiryReminderEnabled);
  let emailEntitled = false;
  if (needsPaidEmailEntitlement) {
    try {
      const billing = await getBillingStatus(admin, shop);
      emailEntitled = Boolean(billing.emailEntitled);
    } catch (error) {
      console.warn("[Pikmora Perks] Overview could not verify customer email entitlements", {
        shop,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }
  const emailMode = !emailEntitled && storedEmailMode === "CREDITFLOW_CUSTOM"
    ? "SHOPIFY_NATIVE"
    : storedEmailMode;
  const expiryReminderEnabled = emailEntitled && Boolean(emailSettings?.expiryReminderEnabled);
  const emailProviderConfigured = Boolean(
    process.env.RESEND_API_KEY && process.env.CREDITFLOW_EMAIL_FROM,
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
    emailProviderConfigured,
    expiryReminderEnabled,
    widgets: widgetRows,
    activeRewardCount,
  });

  // Shopify Native Store Credit is the source of truth for recent activity.
  // Overview reads one newest transaction page per known account and does not
  // fetch customer balances or the repeat-purchase analytics query.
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

  const issuedCredit = currencyCode
    ? creditIssuedGroups.find((group) => group.currencyCode === currencyCode)
    : null;
  const coverage = nativeActivity?.coverage ?? null;
  const activityCoverageIncomplete = Boolean(
    coverage &&
    (coverage.cappedAccountCount > 0 ||
      coverage.failedAccountCount > 0 ||
      coverage.transactionHistoryIncompleteCount > 0),
  );

  return {
    storeName,
    currencyCode,
    timeZone,
    from,
    to: today,
    creditIssued: issuedCredit?._sum.amount?.toString() ?? "0",
    creditIssuedCount: issuedCredit?._count._all ?? 0,
    activeRewardCount,
    ordersRewarded: Number(issuedGrantMetricsRows[0]?.orderCount ?? 0n),
    customersRewarded: Number(issuedGrantMetricsRows[0]?.customerCount ?? 0n),
    pendingRefundReviews,
    pendingPrivacyRequests,
    pendingWebhookIssues,
    pendingNotificationIssues,
    pendingBillingUsageReviews,
    setupItems,
    activeRewardPrograms: activeRewardPrograms.map((program) => ({
      id: program.id,
      name: program.name,
      trigger: program.trigger,
      rewardType: program.rewardType,
      percentage: program.percentage?.toString() ?? null,
      fixedAmount: program.fixedAmount?.toString() ?? null,
    })),
    recentTransactions: transactionSummary.recent.map((transaction, index) => {
      const presentation = getOverviewActivityPresentation(transaction.category);
      return {
        id: transaction.id || `${transaction.category}-${transaction.createdAt}-${index}`,
        description: presentation.description,
        kind: presentation.kind,
        kindLabel: presentation.label,
        amount: transaction.amount,
        currencyCode: transaction.currencyCode,
        createdAt: transaction.createdAt,
      };
    }),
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

function formatMoney(amount: string | number, currencyCode: string | null) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return "—";
  if (!currencyCode) return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(value);
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: currencyCode,
    }).format(value);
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
      timeZoneName: "short",
    }).format(new Date(value));
  } catch {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "UTC",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(new Date(value));
  }
}

function formatDateOnly(value: string) {
  const date = new Date(value + "T12:00:00.000Z");
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
  }).format(date);
}

function humanize(value: string) {
  return value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function statusLabel(status: string) {
  switch (status) {
    case "CONNECTED": return "Connected";
    case "CONFIGURED": return "Configured";
    case "NEEDS_ATTENTION": return "Needs attention";
    case "NOT_SET_UP": return "Not set up";
    default: return "Unverified";
  }
}

function statusClass(status: string) {
  if (status === "CONNECTED" || status === "CONFIGURED") return "pp-status pp-status--success";
  if (status === "NEEDS_ATTENTION") return "pp-status pp-status--warning";
  return "pp-status pp-status--neutral";
}

function rewardDescription(program: {
  rewardType: string;
  percentage: string | null;
  fixedAmount: string | null;
}, currencyCode: string | null) {
  if (program.rewardType === "PERCENTAGE") {
    return (program.percentage ?? "—") + "% cashback";
  }
  return formatMoney(program.fixedAmount ?? "0", currencyCode) + " store credit";
}

export default function Dashboard() {
  const data = useLoaderData<typeof loader>();
  const hasPendingActions = data.pendingRefundReviews > 0 ||
    data.pendingPrivacyRequests > 0 ||
    data.pendingWebhookIssues > 0 ||
    data.pendingNotificationIssues > 0 ||
    data.pendingBillingUsageReviews > 0;
  const reportRange = formatDateOnly(data.from) + " – " + formatDateOnly(data.to);
  const creditFormat = data.currencyCode ? formatMoney(data.creditIssued, data.currencyCode) : "—";

  return (
    <s-page heading="Overview" inlineSize="large">
      <main className="pp-overview">
        <style>{`
          .pp-overview {
            display: grid;
            width: 100%;
            max-width: none;
            gap: 15px;
            padding: 4px 0 24px;
            color: #27352d;
            font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          }
          .pp-overview * { box-sizing: border-box; }
          .pp-overview-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            padding: 2px 1px 12px;
            border-bottom: 1px solid #e7ece8;
          }
          .pp-overview-heading { min-width: 0; }
          .pp-overview-eyebrow {
            margin: 0 0 3px;
            color: #89948c;
            font-size: 9px;
            font-weight: 720;
            letter-spacing: .11em;
            text-transform: uppercase;
          }
          .pp-overview-title {
            margin: 0;
            color: #26372c;
            font-size: 21px;
            font-weight: 700;
            letter-spacing: -.045em;
            line-height: 1.2;
          }
          .pp-overview-description { margin: 5px 0 0; color: #77837a; font-size: 11px; line-height: 1.5; }
          .pp-overview-store { color: #87928a; font-size: 10px; overflow-wrap: anywhere; }
          .pp-overview-head-side { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 10px; }
          .pp-overview-action {
            display: inline-flex;
            flex: 0 0 auto;
            align-items: center;
            justify-content: center;
            min-height: 34px;
            padding: 0 12px;
            border: 1px solid #d9d1ed;
            border-radius: 8px;
            background: #f8f6fc;
            color: #593bb3;
            font-size: 10px;
            font-weight: 680;
            text-decoration: none;
          }
          .pp-overview-action:hover { border-color: #aa9bd5; background: #f2eefb; }
          .pp-overview-period { margin: -5px 1px -4px; color: #8a958d; font-size: 9px; line-height: 1.4; }
          .pp-overview-stats {
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: 10px;
          }
          .pp-overview-stat {
            display: grid;
            min-width: 0;
            min-height: 103px;
            gap: 6px;
            padding: 13px 14px;
            border: 1px solid #e5e9e6;
            border-radius: 10px;
            background: #fff;
            box-shadow: 0 1px 3px rgba(26, 48, 33, .025);
          }
          .pp-overview-stat-label { color: #78847c; font-size: 10px; font-weight: 590; }
          .pp-overview-stat-value {
            overflow-wrap: anywhere;
            color: #26372c;
            font-size: clamp(19px, 2vw, 25px);
            font-weight: 730;
            letter-spacing: -.045em;
            line-height: 1.1;
            font-variant-numeric: tabular-nums;
          }
          .pp-overview-stat-note { color: #929c94; font-size: 9px; line-height: 1.4; }
          .pp-overview-section {
            min-width: 0;
            border: 1px solid #e4e9e5;
            border-radius: 11px;
            background: #fff;
            box-shadow: 0 1px 3px rgba(26, 48, 33, .025);
          }
          .pp-overview-section-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            min-height: 44px;
            padding: 10px 14px;
            border-bottom: 1px solid #edf0ed;
          }
          .pp-overview-section-title { margin: 0; color: #35443a; font-size: 12px; font-weight: 690; }
          .pp-overview-section-note { color: #929b94; font-size: 9px; }
          .pp-overview-link { color: #5e43b1; font-size: 10px; font-weight: 660; text-decoration: none; white-space: nowrap; }
          .pp-overview-link:hover { color: #422a90; text-decoration: underline; }
          .pp-overview-attention { display: grid; gap: 0; }
          .pp-overview-attention-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 12px 14px;
          }
          .pp-overview-attention-row + .pp-overview-attention-row { border-top: 1px solid #f0f2f0; }
          .pp-overview-attention-copy { display: grid; min-width: 0; gap: 3px; }
          .pp-overview-attention-title { color: #344238; font-size: 11px; font-weight: 650; }
          .pp-overview-attention-note { color: #89938c; font-size: 9px; line-height: 1.4; }
          .pp-overview-count {
            display: inline-grid;
            min-width: 27px;
            height: 27px;
            flex: 0 0 auto;
            place-items: center;
            border: 1px solid #f0d9af;
            border-radius: 50%;
            background: #fff8eb;
            color: #875b16;
            font-size: 11px;
            font-weight: 700;
            font-variant-numeric: tabular-nums;
          }
          .pp-overview-middle {
            display: grid;
            grid-template-columns: minmax(0, 1.05fr) minmax(0, .95fr);
            align-items: start;
            gap: 12px;
          }
          .pp-overview-programs, .pp-overview-setup { display: grid; gap: 0; }
          .pp-overview-program {
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            align-items: center;
            gap: 9px 14px;
            padding: 12px 14px;
          }
          .pp-overview-program + .pp-overview-program { border-top: 1px solid #f0f2f0; }
          .pp-overview-program-main { display: grid; min-width: 0; gap: 4px; }
          .pp-overview-program-name { overflow: hidden; color: #344238; font-size: 11px; font-weight: 670; text-overflow: ellipsis; white-space: nowrap; }
          .pp-overview-program-meta { color: #8b958e; font-size: 9px; line-height: 1.4; }
          .pp-overview-program-side { display: grid; justify-items: end; gap: 5px; }
          .pp-overview-reward { color: #33463a; font-size: 10px; font-weight: 680; }
          .pp-status {
            display: inline-flex;
            align-items: center;
            width: fit-content;
            gap: 5px;
            padding: 4px 7px;
            border: 1px solid transparent;
            border-radius: 20px;
            font-size: 8px;
            font-weight: 680;
            line-height: 1.2;
            white-space: nowrap;
          }
          .pp-status--success { border-color: #d5e8db; background: #f0f7f2; color: #32704b; }
          .pp-status--warning { border-color: #f0dfbf; background: #fff8ed; color: #8a5b17; }
          .pp-status--neutral { border-color: #e4e8e5; background: #f7f8f7; color: #748078; }
          .pp-overview-setup-item {
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            align-items: center;
            gap: 8px 12px;
            padding: 10px 14px;
          }
          .pp-overview-setup-item + .pp-overview-setup-item { border-top: 1px solid #f0f2f0; }
          .pp-overview-setup-main { display: grid; min-width: 0; gap: 4px; }
          .pp-overview-setup-label { color: #35443a; font-size: 10px; font-weight: 650; }
          .pp-overview-setup-detail { color: #89938c; font-size: 9px; line-height: 1.4; }
          .pp-overview-setup-side { display: grid; justify-items: end; gap: 5px; }
          .pp-overview-empty {
            display: grid;
            min-height: 95px;
            align-content: center;
            justify-items: center;
            gap: 8px;
            padding: 18px;
            color: #87928a;
            font-size: 10px;
            line-height: 1.5;
            text-align: center;
          }
          .pp-overview-activity { min-width: 0; }
          .pp-overview-table-wrap { width: 100%; overflow-x: auto; }
          .pp-overview-table { width: 100%; border-collapse: collapse; font-size: 10px; }
          .pp-overview-table th, .pp-overview-table td {
            padding: 10px 14px;
            border-bottom: 1px solid #f0f3f0;
            text-align: left;
            white-space: nowrap;
          }
          .pp-overview-table th {
            background: #fbfcfb;
            color: #929b94;
            font-size: 8px;
            font-weight: 700;
            letter-spacing: .075em;
            text-transform: uppercase;
          }
          .pp-overview-table td { color: #657168; }
          .pp-overview-table tbody tr:last-child td { border-bottom: 0; }
          .pp-overview-table td:last-child { text-align: right; font-weight: 680; font-variant-numeric: tabular-nums; }
          .pp-overview-kind { color: #77847b; font-size: 9px; }
          .pp-overview-credit { color: #32704b !important; }
          .pp-overview-debit { color: #9a5c4c !important; }
          .pp-overview-unknown { color: #7a8580 !important; }
          .pp-overview-footnote {
            margin: 0;
            color: #929c94;
            font-size: 9px;
            line-height: 1.5;
          }
          .pp-overview-caveat {
            margin: 0;
            padding: 9px 12px;
            border: 1px solid #eee0c6;
            border-radius: 8px;
            background: #fffaf2;
            color: #80602e;
            font-size: 9px;
            line-height: 1.5;
          }
          @media (max-width: 1020px) {
            .pp-overview-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            .pp-overview-middle { grid-template-columns: minmax(0, 1fr); }
          }
          @media (max-width: 680px) {
            .pp-overview { gap: 10px; padding-top: 2px; }
            .pp-overview-head { align-items: flex-start; flex-wrap: wrap; }
            .pp-overview-head-side { width: 100%; justify-content: space-between; }
            .pp-overview-title { font-size: 18px; }
            .pp-overview-description { max-width: 50ch; }
            .pp-overview-action { min-height: 32px; }
            .pp-overview-stats { gap: 7px; }
            .pp-overview-stat { min-height: 92px; gap: 4px; padding: 10px; border-radius: 9px; }
            .pp-overview-stat-value { font-size: clamp(17px, 4vw, 21px); }
            .pp-overview-stat-label { font-size: 9px; }
            .pp-overview-stat-note { font-size: 8px; }
            .pp-overview-section-head { padding: 9px 11px; }
            .pp-overview-attention-row, .pp-overview-program { padding: 10px 11px; }
            .pp-overview-setup-item { padding: 10px 11px; }
            .pp-overview-table, .pp-overview-table tbody, .pp-overview-table tr, .pp-overview-table td { display: block; width: 100%; }
            .pp-overview-table thead { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
            .pp-overview-table tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 5px 12px; padding: 10px 11px; }
            .pp-overview-table td { padding: 0; border: 0; white-space: normal; }
            .pp-overview-table td:first-child { grid-column: 1; font-size: 10px; font-weight: 650; }
            .pp-overview-table td:nth-child(2) { grid-column: 1; color: #909a92; font-size: 8px; }
            .pp-overview-table td:nth-child(3) { grid-column: 2; grid-row: 1; text-align: right; }
            .pp-overview-table td:last-child { grid-column: 2; grid-row: 2; text-align: right; font-size: 9px; }
          }
          @media (max-width: 420px) {
            .pp-overview-stats { grid-template-columns: 1fr; }
            .pp-overview-stat { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; }
            .pp-overview-stat-value { grid-row: span 2; grid-column: 2; }
            .pp-overview-stat-note { grid-column: 1; }
            .pp-overview-program { grid-template-columns: minmax(0, 1fr); }
            .pp-overview-program-side { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; justify-items: start; }
            .pp-overview-setup-item { grid-template-columns: minmax(0, 1fr); }
            .pp-overview-setup-side { display: flex; align-items: center; justify-content: space-between; justify-items: start; }
          }
          @media (prefers-reduced-motion: reduce) {
            .pp-overview * { scroll-behavior: auto !important; transition: none !important; }
          }
        `}</style>

        <header className="pp-overview-head">
          <div className="pp-overview-heading">
            <p className="pp-overview-eyebrow">Store overview</p>
            <h1 className="pp-overview-title">Overview</h1>
            <p className="pp-overview-description">A quick view of reward performance, store setup and recent Store Credit activity.</p>
          </div>
          <div className="pp-overview-head-side">
            <span className="pp-overview-store" title={data.storeName}>{data.storeName}</span>
            <Link className="pp-overview-action" to="/app/automations">Manage rewards</Link>
          </div>
        </header>

        <p className="pp-overview-period">Reporting period · Last 30 days · {reportRange} · {data.timeZone}</p>

        <section className="pp-overview-stats" aria-label={"Reward performance for the last 30 days, " + reportRange}>
          <article className="pp-overview-stat">
            <span className="pp-overview-stat-label">Credit issued</span>
            <strong className="pp-overview-stat-value">{creditFormat}</strong>
            <span className="pp-overview-stat-note">
              {data.creditIssuedCount.toLocaleString("en-IN")} reward credits · Last 30 days
            </span>
          </article>
          <article className="pp-overview-stat">
            <span className="pp-overview-stat-label">Active rewards</span>
            <strong className="pp-overview-stat-value">{data.activeRewardCount.toLocaleString("en-IN")}</strong>
            <span className="pp-overview-stat-note">Currently enabled reward programs</span>
          </article>
          <article className="pp-overview-stat">
            <span className="pp-overview-stat-label">Orders rewarded</span>
            <strong className="pp-overview-stat-value">{data.ordersRewarded.toLocaleString("en-IN")}</strong>
            <span className="pp-overview-stat-note">Unique orders with an issued reward · Last 30 days</span>
          </article>
          <article className="pp-overview-stat">
            <span className="pp-overview-stat-label">Customers rewarded</span>
            <strong className="pp-overview-stat-value">{data.customersRewarded.toLocaleString("en-IN")}</strong>
            <span className="pp-overview-stat-note">Unique customers with an issued reward · Last 30 days</span>
          </article>
        </section>

        {hasPendingActions ? (
          <section className="pp-overview-section" aria-labelledby="pp-overview-attention-title">
            <div className="pp-overview-section-head">
              <h2 className="pp-overview-section-title" id="pp-overview-attention-title">Needs attention</h2>
              <span className="pp-overview-section-note">Items awaiting review or processing</span>
            </div>
            <div className="pp-overview-attention">
              {data.pendingRefundReviews > 0 ? (
                <div className="pp-overview-attention-row">
                  <div className="pp-overview-attention-copy">
                    <span className="pp-overview-attention-title">Refund reviews</span>
                    <span className="pp-overview-attention-note">Refund reversals that are processing or require reconciliation.</span>
                  </div>
                  <span className="pp-overview-count" aria-label={data.pendingRefundReviews + " refund reviews"}>{data.pendingRefundReviews}</span>
                  <Link className="pp-overview-link" to="/app/reversals">Review refunds</Link>
                </div>
              ) : null}
              {data.pendingPrivacyRequests > 0 ? (
                <div className="pp-overview-attention-row">
                  <div className="pp-overview-attention-copy">
                    <span className="pp-overview-attention-title">Privacy requests</span>
                    <span className="pp-overview-attention-note">Customer data requests that have not been completed.</span>
                  </div>
                  <span className="pp-overview-count" aria-label={data.pendingPrivacyRequests + " pending privacy requests"}>{data.pendingPrivacyRequests}</span>
                  <Link className="pp-overview-link" to="/app/privacy-requests">Review requests</Link>
                </div>
              ) : null}
              {data.pendingWebhookIssues > 0 ? (
                <div className="pp-overview-attention-row">
                  <div className="pp-overview-attention-copy">
                    <span className="pp-overview-attention-title">Webhook issues</span>
                    <span className="pp-overview-attention-note">Failed or review-required Shopify events need investigation.</span>
                  </div>
                  <span className="pp-overview-count" aria-label={data.pendingWebhookIssues + " webhook issues"}>{data.pendingWebhookIssues}</span>
                  <Link className="pp-overview-link" to="/app/operations">Open operations</Link>
                </div>
              ) : null}
              {data.pendingNotificationIssues > 0 ? (
                <div className="pp-overview-attention-row">
                  <div className="pp-overview-attention-copy">
                    <span className="pp-overview-attention-title">Customer email delivery</span>
                    <span className="pp-overview-attention-note">Failed or bounced customer notifications need review.</span>
                  </div>
                  <span className="pp-overview-count" aria-label={data.pendingNotificationIssues + " customer email issues"}>{data.pendingNotificationIssues}</span>
                  <Link className="pp-overview-link" to="/app/operations">Open operations</Link>
                </div>
              ) : null}
              {data.pendingBillingUsageReviews > 0 ? (
                <div className="pp-overview-attention-row">
                  <div className="pp-overview-attention-copy">
                    <span className="pp-overview-attention-title">Billing usage reviews</span>
                    <span className="pp-overview-attention-note">Usage events need reconciliation before they can be submitted.</span>
                  </div>
                  <span className="pp-overview-count" aria-label={data.pendingBillingUsageReviews + " billing usage reviews"}>{data.pendingBillingUsageReviews}</span>
                  <Link className="pp-overview-link" to="/app/operations">Open operations</Link>
                </div>
              ) : null}
            </div>
          </section>
        ) : null}

        <div className="pp-overview-middle">
          <section className="pp-overview-section" aria-labelledby="pp-overview-programs-title">
            <div className="pp-overview-section-head">
              <h2 className="pp-overview-section-title" id="pp-overview-programs-title">Active reward programs</h2>
              <Link className="pp-overview-link" to="/app/automations">View all</Link>
            </div>
            {data.activeRewardPrograms.length > 0 ? (
              <div className="pp-overview-programs">
                {data.activeRewardPrograms.map((program) => (
                  <article className="pp-overview-program" key={program.id}>
                    <div className="pp-overview-program-main">
                      <span className="pp-overview-program-name" title={program.name}>{program.name}</span>
                      <span className="pp-overview-program-meta">Trigger: {humanize(program.trigger)}</span>
                    </div>
                    <div className="pp-overview-program-side">
                      <span className="pp-overview-reward">{rewardDescription(program, data.currencyCode)}</span>
                      <span className="pp-status pp-status--success">Active</span>
                      <Link className="pp-overview-link" to="/app/automations">Manage</Link>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="pp-overview-empty">
                <span>No active reward programs yet.</span>
                <Link className="pp-overview-link" to="/app/automations">Create a reward</Link>
              </div>
            )}
          </section>

          <section className="pp-overview-section" aria-labelledby="pp-overview-setup-title">
            <div className="pp-overview-section-head">
              <h2 className="pp-overview-section-title" id="pp-overview-setup-title">Store setup</h2>
              <Link className="pp-overview-link" to="/app/setup">Open setup</Link>
            </div>
            <div className="pp-overview-setup">
              {data.setupItems.map((item) => (
                <article className="pp-overview-setup-item" key={item.key}>
                  <div className="pp-overview-setup-main">
                    <span className="pp-overview-setup-label">{item.label}</span>
                    <span className="pp-overview-setup-detail">{item.description}</span>
                  </div>
                  <div className="pp-overview-setup-side">
                    <span className={statusClass(item.status)}>{statusLabel(item.status)}</span>
                    <Link className="pp-overview-link" to={item.href}>{item.action}</Link>
                  </div>
                </article>
              ))}
            </div>
          </section>
        </div>

        <section className="pp-overview-section pp-overview-activity" aria-labelledby="pp-overview-activity-title">
          <div className="pp-overview-section-head">
            <h2 className="pp-overview-section-title" id="pp-overview-activity-title">Recent activity</h2>
            <Link className="pp-overview-link" to="/app/analytics">View all transactions</Link>
          </div>
          {data.activityUnavailable ? (
            <div className="pp-overview-empty">
              <span>Shopify Store Credit activity could not be loaded right now.</span>
              <Link className="pp-overview-link" to="/app/analytics">Open Transactions</Link>
            </div>
          ) : data.recentTransactions.length > 0 ? (
            <div className="pp-overview-table-wrap">
              <table className="pp-overview-table">
                <thead>
                  <tr><th>Activity</th><th>Type</th><th>Date and time</th><th>Amount</th></tr>
                </thead>
                <tbody>
                  {data.recentTransactions.map((entry) => {
                    const amountClass = entry.kind === "CREDIT"
                      ? "pp-overview-credit"
                      : entry.kind === "DEBIT"
                        ? "pp-overview-debit"
                        : "pp-overview-unknown";
                    const sign = entry.kind === "CREDIT" ? "+" : entry.kind === "DEBIT" ? "−" : "";
                    return (
                      <tr key={entry.id}>
                        <td>{entry.description}</td>
                        <td><span className="pp-overview-kind">{entry.kindLabel}</span></td>
                        <td>{formatTimestamp(entry.createdAt, data.timeZone)}</td>
                        <td className={amountClass}>{sign}{formatMoney(entry.amount, entry.currencyCode)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="pp-overview-empty">
              <span>No Shopify Store Credit transactions were found in the last 30 days.</span>
            </div>
          )}
        </section>

        <p className="pp-overview-footnote">
          Credit issued shows reward credits confirmed as issued to Shopify Store Credit during the last 30 days. It is activity, not the current available balance held by each customer.
        </p>
        {data.activityCoverageIncomplete ? (
          <p className="pp-overview-caveat" role="note">
            Recent activity coverage is partial. {data.activityCoverage?.cappedAccountCount
              ? data.activityCoverage.cappedAccountCount + " older Store Credit account(s) were not queried. "
              : ""}
            {data.activityCoverage?.failedAccountCount
              ? data.activityCoverage.failedAccountCount + " account history read(s) failed. "
              : ""}
            {data.activityCoverage?.incompleteHistoryCount
              ? data.activityCoverage.incompleteHistoryCount + " account history read(s) reached the dashboard's one-page limit. "
              : ""}
            Open Transactions for detailed coverage diagnostics.
          </p>
        ) : null}
      </main>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
