import { useState } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, Link, useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { addDateOnlyDays, dateOnlyInTimeZone, dateRangeUtcBounds, normalizeDateOnly } from "../domain/shop-time.mjs";
import { fromMinorUnits, toMinorUnits } from "../domain/money.mjs";
import { aggregateNativeStoreCreditBalances, aggregateStoreCreditTransactions } from "../domain/store-credit-analytics.mjs";
import { getShopMetadata } from "../services/merchant.server";
import { loadNativeStoreCreditAnalytics } from "../services/native-store-credit-analytics.server";

const MAX_RANGE_DAYS = 366;
const TRANSACTION_PAGE_SIZE = 10;
const CREDIT_CATEGORIES = new Set(["CREDITFLOW_ISSUED", "OTHER_CREDIT", "DEBIT_REVERT"]);
const DEBIT_CATEGORIES = new Set(["REDEMPTION", "REFUND_REVERSAL", "EXPIRATION", "OTHER_DEBIT"]);

function formatMoney(value: string, currencyCode: string) {
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency: currencyCode }).format(Number(value));
  } catch {
    return currencyCode + " " + value;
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
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
      timeZoneName: "short",
    }).format(new Date(value));
  }
}


function formatTransactionTimestamp(value: string, timeZone: string) {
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
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
    }).format(new Date(value));
  }
}

function formatDateOnly(value: string) {
  const date = new Date(value + "T12:00:00.000Z");
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
}

function transactionDescription(category: string) {
  return ({
    CREDITFLOW_ISSUED: "Reward issued",
    OTHER_CREDIT: "Customer credit added",
    DEBIT_REVERT: "Credit reversal",
    REDEMPTION: "Checkout redemption",
    REFUND_REVERSAL: "Refund adjustment",
    EXPIRATION: "Credit expired",
    OTHER_DEBIT: "Customer credit deducted",
    UNCLASSIFIED: "Store credit activity",
  } as Record<string, string>)[category] ?? "Store Credit transaction";
}

function transactionKind(category: string) {
  if (CREDIT_CATEGORIES.has(category)) return "Credit";
  if (DEBIT_CATEGORIES.has(category)) return "Debit";
  return "Unclassified";
}

function humanizeEvent(value: string) {
  return value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function grantStatusLabel(value: string | null) {
  return ({
    ISSUED: "Issued",
    PARTIALLY_REVERSED: "Partially reversed",
    REVERSED: "Reversed",
    REVIEW_REQUIRED: "Review required",
    FAILED: "Failed",
    PROCESSING: "Processing",
  } as Record<string, string>)[value ?? ""] ?? (value ? humanizeEvent(value) : "Unknown");
}

function grantStatusTone(value: string | null) {
  if (value === "ISSUED") return "success";
  if (value === "REVERSED" || value === "PARTIALLY_REVERSED") return "warning";
  if (value === "FAILED" || value === "REVIEW_REQUIRED") return "critical";
  return "pending";
}

function notificationStatusLabel(value: string | null) {
  return ({
    QUEUED: "Queued",
    PROCESSING: "Processing",
    ACCEPTED: "Accepted",
    SENT: "Sent",
    DELIVERED: "Delivered",
    BOUNCED: "Bounced",
    SUPPRESSED: "Suppressed",
    SKIPPED: "Skipped",
    FAILED: "Failed",
  } as Record<string, string>)[value ?? ""] ?? (value ? humanizeEvent(value) : "Not tracked");
}

function notificationStatusTone(value: string | null) {
  if (value === "DELIVERED") return "success";
  if (value === "BOUNCED" || value === "FAILED") return "critical";
  if (value === "SUPPRESSED" || value === "SKIPPED" || !value) return "muted";
  if (value === "QUEUED" || value === "PROCESSING") return "pending";
  return "neutral";
}

function totalsForCategories(
  byCurrency: Record<string, Record<string, { amount: string; count: number }>>,
  categories: string[],
) {
  return Object.entries(byCurrency).map(([currencyCode, values]) => {
    let amountMinorUnits = 0n;
    let count = 0;
    for (const category of categories) {
      const value = values[category];
      if (!value) continue;
      amountMinorUnits += toMinorUnits(value.amount, currencyCode);
      count += value.count;
    }
    return {
      currencyCode,
      amount: fromMinorUnits(amountMinorUnits, currencyCode),
      count,
    };
  });
}

type ShopifyNavigationContext = {
  shop: string;
  host: string | null;
  embedded: string | null;
  locale: string | null;
};

function analyticsHref(input: {
  from: string;
  to: string;
  type?: string;
  query?: string;
  page?: number;
}, context: ShopifyNavigationContext) {
  // Keep Shopify's embedded-admin context on every filter and pagination URL.
  // Without shop/host, a full navigation can be treated as an unauthenticated
  // embedded request and Shopify may return a plain "200" page.
  const params = new URLSearchParams();
  params.set("shop", context.shop);
  if (context.host) params.set("host", context.host);
  if (context.embedded) params.set("embedded", context.embedded);
  if (context.locale) params.set("locale", context.locale);
  params.set("from", input.from);
  params.set("to", input.to);
  if (input.type && input.type !== "all") params.set("type", input.type);
  if (input.query) params.set("q", input.query);
  if (input.page && input.page > 1) params.set("page", String(input.page));
  return "?" + params.toString();
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const metadata = await getShopMetadata(session.shop, () => admin.graphql(`#graphql
    query PikmoraAnalyticsShop { shop { name currencyCode ianaTimezone } }
  `));
  const timezone = metadata.timezone || "UTC";
  const today = dateOnlyInTimeZone(new Date(), timezone);
  const url = new URL(request.url);
  const from = normalizeDateOnly(url.searchParams.get("from"), "From date") ?? addDateOnlyDays(today, -29);
  const to = normalizeDateOnly(url.searchParams.get("to"), "To date") ?? today;
  if (from > to) throw new Response("The start date must be on or before the end date.", { status: 400 });
  const rangeStart = new Date(from + "T00:00:00Z");
  const rangeEnd = new Date(to + "T00:00:00Z");
  const inclusiveDays = Math.floor((rangeEnd.getTime() - rangeStart.getTime()) / 86400000) + 1;
  if (inclusiveDays > MAX_RANGE_DAYS) throw new Response("Choose a range of " + MAX_RANGE_DAYS + " days or fewer.", { status: 400 });
  const bounds = dateRangeUtcBounds(from, to, timezone);

  const rawType = url.searchParams.get("type") ?? "all";
  const transactionFilter = ["all", "rewards", "credits", "debits"].includes(rawType) ? rawType : "all";
  const referenceQuery = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
  const requestedPage = Math.max(1, Math.min(100000, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1));

  const analytics = await loadNativeStoreCreditAnalytics({
    db,
    admin,
    shop: session.shop,
    start: bounds.start,
    endExclusive: bounds.endExclusive,
  });
  const transactionSummary = aggregateStoreCreditTransactions(analytics.transactions, {
    start: bounds.start,
    endExclusive: bounds.endExclusive,
    creditFlowTransactionIds: analytics.creditFlowTransactionIds,
    refundReversalTransactionIds: analytics.refundReversalTransactionIds,
    categoryFilter: transactionFilter,
    referenceQuery,
    page: requestedPage,
    pageSize: TRANSACTION_PAGE_SIZE,
  });

  const transactionIds = transactionSummary.recent.map((row) => row.id).filter(Boolean);
  const rewardGrants = transactionIds.length
    ? await db.creditGrant.findMany({
        where: { shop: session.shop, shopifyTransactionGid: { in: transactionIds } },
        select: {
          id: true,
          shopifyTransactionGid: true,
          customerGid: true,
          ruleNameSnapshot: true,
          status: true,
          expiresAt: true,
        },
      })
    : [];
  const grantIds = rewardGrants.map((grant) => grant.id);
  const notificationKeys = rewardGrants.map((grant) => `credit-issued:${session.shop}:${grant.id}`);
  const [notificationRows, executionRows] = grantIds.length
    ? await Promise.all([
        db.notification.findMany({
          where: { shop: session.shop, dedupeKey: { in: notificationKeys } },
          select: { dedupeKey: true, status: true, provider: true, providerStatusAt: true, sentAt: true, updatedAt: true },
        }),
        db.automationExecution.findMany({
          where: { shop: session.shop, creditGrantId: { in: grantIds } },
          select: { creditGrantId: true, orderName: true },
        }),
      ])
    : [[], []];

  const customerNames = new Map<string, string>();
  const customerGids = [...new Set(rewardGrants.map((grant) => grant.customerGid).filter(Boolean))];
  if (customerGids.length) {
    try {
      const customerResponse = await admin.graphql(`#graphql
        query PikmoraTransactionCustomers($ids: [ID!]!) {
          nodes(ids: $ids) {
            ... on Customer { id displayName }
          }
        }
      `, { variables: { ids: customerGids } });
      const customerBody = await customerResponse.json() as {
        errors?: Array<{ message?: string }>;
        data?: { nodes?: Array<{ id?: string; displayName?: string | null } | null> };
      };
      if (customerResponse.ok && !customerBody.errors?.length) {
        for (const customer of customerBody.data?.nodes ?? []) {
          if (customer?.id && customer.displayName && customer.displayName !== "•••") {
            customerNames.set(customer.id, customer.displayName);
          }
        }
      }
    } catch {
      // Customer names are supplementary; a customer lookup must not hide ledger activity.
    }
  }

  const grantsByTransaction = new Map(
    rewardGrants
      .filter((grant) => grant.shopifyTransactionGid)
      .map((grant) => [grant.shopifyTransactionGid as string, grant]),
  );
  const notificationsByKey = new Map(notificationRows.map((notification) => [notification.dedupeKey, notification]));
  const orderNamesByGrant = new Map(executionRows.map((execution) => [execution.creditGrantId, execution.orderName]));
  const recentTransactions = transactionSummary.recent.map((row) => {
    const grant = grantsByTransaction.get(row.id);
    const notification = grant ? notificationsByKey.get(`credit-issued:${session.shop}:${grant.id}`) : undefined;
    return {
      ...row,
      rewardName: grant?.ruleNameSnapshot ?? null,
      customerName: grant ? customerNames.get(grant.customerGid) ?? null : null,
      orderName: row.orderName || (grant ? orderNamesByGrant.get(grant.id) : null) || null,
      grantStatus: grant?.status ?? null,
      expiresAt: grant?.expiresAt?.toISOString() ?? null,
      emailStatus: notification?.status ?? null,
      emailProvider: notification?.provider ?? null,
    };
  });

  return {
    shop: session.shop,
    host: url.searchParams.get("host"),
    embedded: url.searchParams.get("embedded"),
    locale: url.searchParams.get("locale"),
    from,
    to,
    today,
    last7From: addDateOnlyDays(today, -6),
    last30From: addDateOnlyDays(today, -29),
    timezone,
    currencyCode: metadata.currencyCode || "INR",
    balanceAsOf: new Date().toISOString(),
    balances: aggregateNativeStoreCreditBalances(analytics.accounts),
    transactionsByCurrency: transactionSummary.byCurrency,
    recentTransactions,
    transactionCount: transactionSummary.recentCount,
    transactionPage: transactionSummary.recentPage,
    transactionPageCount: transactionSummary.recentPageCount,
    transactionFilter,
    referenceQuery,
    coverage: analytics.coverage,
  };
};

export default function StoreCreditAnalyticsPage() {
  const data = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const isPending = navigation.state !== "idle";
  const [selectedTransaction, setSelectedTransaction] = useState<(typeof data.recentTransactions)[number] | null>(null);
  const accountReadDiagnostics = data.coverage.accountReadDiagnostics ?? [];
  const transactionReadDiagnostics = data.coverage.transactionReadDiagnostics ?? [];
  const coverageIncomplete = data.coverage.cappedAccountCount > 0 ||
    data.coverage.failedAccountCount > 0 ||
    data.coverage.transactionHistoryIncompleteCount > 0;

  const rewardsIssued = totalsForCategories(data.transactionsByCurrency, ["CREDITFLOW_ISSUED"]);
  const otherCredits = totalsForCategories(data.transactionsByCurrency, ["OTHER_CREDIT", "DEBIT_REVERT"]);
  const otherDebits = totalsForCategories(data.transactionsByCurrency, ["REDEMPTION", "REFUND_REVERSAL", "EXPIRATION", "OTHER_DEBIT"]);
  const hasBalances = Object.keys(data.balances).length > 0;
  const balanceUnavailable = !hasBalances && data.coverage.knownAccountCount > 0 && data.coverage.failedAccountCount > 0;
  const rangeLabel = data.from === data.to
    ? formatDateOnly(data.from)
    : formatDateOnly(data.from) + " – " + formatDateOnly(data.to);

  const dateFilters = { from: data.from, to: data.to, type: data.transactionFilter, query: data.referenceQuery };
  const navigationContext = {
    shop: data.shop,
    host: data.host,
    embedded: data.embedded,
    locale: data.locale,
  };
  const todayHref = analyticsHref({ ...dateFilters, from: data.today, to: data.today, page: 1 }, navigationContext);
  const last7Href = analyticsHref({ ...dateFilters, from: data.last7From, to: data.today, page: 1 }, navigationContext);
  const last30Href = analyticsHref({ ...dateFilters, from: data.last30From, to: data.today, page: 1 }, navigationContext);
  const isToday = data.from === data.today && data.to === data.today;
  const isLast7 = data.from === data.last7From && data.to === data.today;
  const isLast30 = data.from === data.last30From && data.to === data.today;

  function renderMetricRows(rows: Array<{ currencyCode: string; amount: string; count?: number }>, emptyLabel: string) {
    if (!rows.length) {
      return <p className="ppa-metric-empty">{emptyLabel}</p>;
    }
    return (
      <div className="ppa-metric-values">
        {rows.map((row) => (
          <div className="ppa-metric-value-row" key={row.currencyCode}>
            <strong>{formatMoney(row.amount, row.currencyCode)}</strong>
            {typeof row.count === "number" ? <span>{row.count.toLocaleString()} transactions</span> : <span>{row.currencyCode}</span>}
          </div>
        ))}
      </div>
    );
  }

  function renderTransactionActivityButton(row: (typeof data.recentTransactions)[number]) {
    const activity = row.rewardName || transactionDescription(row.category);
    const subtitle = row.rewardName ? "Pikmora reward" : humanizeEvent(row.event);
    return (
      <button
        type="button"
        className="ppa-activity-trigger"
        onClick={() => setSelectedTransaction(row)}
        aria-label={"View transaction details for " + activity}
        title="View transaction details"
      >
        <span className="ppa-activity-primary">
          <strong className="ppa-transaction-description">{activity}</strong>
          <span className="ppa-activity-subtitle">{subtitle}</span>
        </span>
        <span className="ppa-inline-details">Details</span>
      </button>
    );
  }

  return (
    <s-page heading="Transactions" inlineSize="large">
      <main className="pp-analytics">
        <style>{`

          .pp-analytics {
            --ppa-ink: #202a23;
            --ppa-muted: #6b766e;
            --ppa-subtle: #89948c;
            --ppa-border: #e4e9e5;
            --ppa-surface: #ffffff;
            --ppa-surface-soft: #fafbfa;
            --ppa-purple: #5b35a6;
            --ppa-purple-dark: #452080;
            display: grid;
            width: 100%;
            max-width: none;
            gap: 16px;
            padding: 8px 0 32px;
            color: var(--ppa-ink);
            font-size: 13px;
          }
          .pp-analytics *, .pp-analytics *::before, .pp-analytics *::after { box-sizing: border-box; }

          .ppa-page-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            min-width: 0;
            padding: 1px 0 2px;
          }
          .ppa-intro { margin: 0; color: var(--ppa-muted); font-size: 13px; line-height: 1.55; }

          .ppa-toolbar {
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            align-items: end;
            gap: 14px 20px;
            padding: 14px 16px;
            border: 1px solid var(--ppa-border);
            border-radius: 12px;
            background: var(--ppa-surface);
            box-shadow: 0 1px 2px rgba(28, 39, 31, .035);
          }
          .ppa-date-presets { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
          .ppa-preset {
            display: inline-flex;
            min-height: 34px;
            align-items: center;
            justify-content: center;
            padding: 0 12px;
            border: 1px solid transparent;
            border-radius: 8px;
            color: #5d6961;
            font-size: 12px;
            font-weight: 620;
            text-decoration: none;
            white-space: nowrap;
            transition: background-color .15s ease, border-color .15s ease, color .15s ease;
          }
          .ppa-preset:hover { background: #f5f3fa; color: var(--ppa-purple-dark); }
          .ppa-preset[aria-current="page"] {
            border-color: #e0d6f1;
            background: #f5f0fc;
            color: var(--ppa-purple-dark);
          }
          .ppa-date-fields { display: flex; align-items: end; flex-wrap: wrap; gap: 9px; }
          .ppa-field { display: grid; min-width: 148px; gap: 5px; }
          .ppa-field label { color: #59665e; font-size: 11px; font-weight: 650; }
          .ppa-field input, .ppa-search-input {
            width: 100%;
            min-height: 38px;
            border: 1px solid #cfd8d1;
            border-radius: 8px;
            background: #fff;
            color: #26332a;
            font: inherit;
            font-size: 12px;
            padding: 7px 10px;
            transition: border-color .15s ease, box-shadow .15s ease;
          }
          .ppa-field input:focus, .ppa-search-input:focus {
            border-color: #8060c1;
            outline: 0;
            box-shadow: 0 0 0 3px rgba(105, 70, 168, .13);
          }
          .ppa-button {
            display: inline-flex;
            min-height: 38px;
            align-items: center;
            justify-content: center;
            gap: 7px;
            border: 1px solid var(--ppa-purple);
            border-radius: 8px;
            background: var(--ppa-purple);
            color: #fff;
            padding: 0 15px;
            font: inherit;
            font-size: 12px;
            font-weight: 680;
            cursor: pointer;
            white-space: nowrap;
            transition: background-color .15s ease, border-color .15s ease, transform .15s ease;
          }
          .ppa-button:hover { border-color: var(--ppa-purple-dark); background: var(--ppa-purple-dark); }
          .ppa-button:active { transform: translateY(1px); }
          .ppa-button:disabled { opacity: .65; cursor: wait; transform: none; }

          .ppa-summary-grid {
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: 12px;
          }
          .ppa-summary-card {
            position: relative;
            display: grid;
            align-content: start;
            gap: 10px;
            min-width: 0;
            min-height: 132px;
            padding: 16px 17px 14px;
            overflow: hidden;
            border: 1px solid var(--ppa-border);
            border-radius: 12px;
            background: var(--ppa-surface);
            box-shadow: 0 1px 2px rgba(28, 39, 31, .035);
          }
          .ppa-summary-card::before {
            position: absolute;
            inset: 0 0 auto;
            height: 3px;
            background: #ddd3ef;
            content: "";
          }
          .ppa-summary-card:nth-child(1)::before { background: #9b83cb; }
          .ppa-summary-card:nth-child(2)::before { background: #4a9a6a; }
          .ppa-summary-card:nth-child(3)::before { background: #7c9fca; }
          .ppa-summary-card:nth-child(4)::before { background: #c69a70; }
          .ppa-summary-title { margin: 0; color: #637067; font-size: 12px; font-weight: 640; line-height: 1.4; }
          .ppa-metric-values { display: grid; gap: 7px; min-width: 0; }
          .ppa-metric-value-row {
            display: flex;
            align-items: baseline;
            justify-content: space-between;
            gap: 9px;
            min-width: 0;
          }
          .ppa-metric-value-row strong {
            overflow-wrap: anywhere;
            color: #26372c;
            font-size: clamp(20px, 2vw, 25px);
            font-weight: 720;
            letter-spacing: -.045em;
            line-height: 1.12;
            font-variant-numeric: tabular-nums;
          }
          .ppa-metric-value-row span { flex: 0 0 auto; color: var(--ppa-subtle); font-size: 10px; text-align: right; }
          .ppa-summary-foot { margin: auto 0 0; color: #78847c; font-size: 11px; line-height: 1.4; }
          .ppa-metric-empty { margin: 0; color: #66736a; font-size: 17px; font-weight: 680; letter-spacing: -.02em; }
          .ppa-note { color: #87928a; font-size: 10px; line-height: 1.45; }

          .ppa-warning {
            display: flex;
            align-items: flex-start;
            gap: 9px;
            border: 1px solid #efdfbc;
            border-radius: 9px;
            background: #fffbf2;
            color: #765a27;
            padding: 11px 13px;
            font-size: 12px;
            line-height: 1.55;
          }
          .ppa-warning::before {
            width: 7px;
            height: 7px;
            flex: 0 0 auto;
            margin-top: 5px;
            border-radius: 50%;
            background: #c48b2e;
            content: "";
          }
          .ppa-details-panel {
            padding: 11px 13px;
            border: 1px solid var(--ppa-border);
            border-radius: 9px;
            background: #fff;
            color: #637067;
            font-size: 11px;
          }
          .ppa-details-panel summary { cursor: pointer; color: #4a5a50; font-size: 12px; font-weight: 650; }
          .ppa-details-content { display: grid; gap: 6px; margin-top: 10px; line-height: 1.55; }
          .ppa-details-content p { margin: 0; overflow-wrap: anywhere; }

          .ppa-history {
            min-width: 0;
            overflow: hidden;
            border: 1px solid var(--ppa-border);
            border-radius: 12px;
            background: #fff;
            box-shadow: 0 1px 2px rgba(28, 39, 31, .035);
          }
          .ppa-history[aria-busy="true"] { opacity: .72; }
          .ppa-history-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 14px 18px;
            padding: 17px 18px 14px;
            border-bottom: 1px solid #edf0ed;
          }
          .ppa-history-heading { display: grid; gap: 4px; min-width: 0; }
          .ppa-history-heading h2 { margin: 0; color: #26352b; font-size: 16px; font-weight: 700; letter-spacing: -.025em; }
          .ppa-history-heading p { margin: 0; color: #87928a; font-size: 11px; line-height: 1.45; }
          .ppa-search-form { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
          .ppa-search-form label { color: #69756d; font-size: 11px; font-weight: 600; }
          .ppa-search-input { width: min(270px, 34vw); min-height: 36px; }
          .ppa-clear-search { color: var(--ppa-purple); font-size: 11px; font-weight: 620; text-decoration: none; white-space: nowrap; }
          .ppa-clear-search:hover { color: var(--ppa-purple-dark); text-decoration: underline; }
          .ppa-filter-row {
            display: flex;
            align-items: center;
            gap: 5px;
            overflow-x: auto;
            padding: 10px 16px;
            border-bottom: 1px solid #edf0ed;
            background: #fdfdfd;
            scrollbar-width: thin;
          }
          .ppa-filter {
            display: inline-flex;
            min-height: 32px;
            align-items: center;
            justify-content: center;
            padding: 0 12px;
            border: 1px solid transparent;
            border-radius: 7px;
            color: #647168;
            font-size: 11px;
            font-weight: 640;
            text-decoration: none;
            white-space: nowrap;
            transition: background-color .15s ease, border-color .15s ease, color .15s ease;
          }
          .ppa-filter:hover { background: #f4f1f9; color: var(--ppa-purple-dark); }
          .ppa-filter[aria-current="page"] {
            border-color: #dfd5ef;
            background: #f3eff9;
            color: #52318e;
          }
          .ppa-table-wrap { width: 100%; overflow-x: auto; }
          .ppa-table { width: 100%; min-width: 760px; border-collapse: collapse; font-size: 12px; }
          .ppa-table th {
            padding: 11px 16px;
            border-bottom: 1px solid #e9eeea;
            background: #fafbfa;
            color: #738078;
            font-size: 10px;
            font-weight: 720;
            letter-spacing: .055em;
            text-align: left;
            text-transform: uppercase;
            white-space: nowrap;
          }
          .ppa-table td {
            padding: 14px 16px;
            border-bottom: 1px solid #f0f3f0;
            color: #455249;
            vertical-align: middle;
          }
          .ppa-table tbody tr { transition: background-color .12s ease; }
          .ppa-table tbody tr:hover { background: #fcfbfe; }
          .ppa-table tbody tr:last-child td { border-bottom: 0; }
          .ppa-table td:first-child { width: 190px; color: #66736a; white-space: nowrap; font-size: 11px; }
          .ppa-table td:nth-child(3) { width: 135px; }
          .ppa-table td:last-child, .ppa-table th:last-child { width: 72px; text-align: right; white-space: nowrap; }
          .ppa-transaction-description { color: #2c3a31; font-size: 12px; font-weight: 640; line-height: 1.4; }
          .ppa-type {
            display: inline-flex;
            min-height: 24px;
            align-items: center;
            padding: 3px 9px;
            border: 1px solid #e4e9e5;
            border-radius: 999px;
            background: #fafbfa;
            color: #647168;
            font-size: 10px;
            font-weight: 650;
          }
          .ppa-type--credit { border-color: #d6eadc; background: #eff8f2; color: #286b42; }
          .ppa-amount { font-size: 12px; font-weight: 720; font-variant-numeric: tabular-nums; }
          .ppa-amount--credit { color: #267447; }
          .ppa-amount--debit { color: #4d5a51; }
          .ppa-details-button {
            border: 0;
            border-radius: 6px;
            background: transparent;
            color: var(--ppa-purple);
            padding: 6px 7px;
            font: inherit;
            font-size: 11px;
            font-weight: 660;
            cursor: pointer;
          }
          .ppa-details-button:hover { background: #f5f1fb; color: var(--ppa-purple-dark); }
          .ppa-details-button:focus-visible, .ppa-dialog-close:focus-visible {
            outline: 3px solid rgba(105, 70, 168, .22);
            outline-offset: 2px;
          }
          .ppa-empty {
            display: grid;
            min-height: 172px;
            place-items: center;
            padding: 26px;
            color: #738078;
            font-size: 12px;
            line-height: 1.55;
            text-align: center;
          }
          .ppa-pagination {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            min-height: 54px;
            padding: 9px 16px;
            border-top: 1px solid #e9eeea;
            color: #738078;
            font-size: 11px;
          }
          .ppa-pagination-actions { display: flex; align-items: center; gap: 7px; }
          .ppa-page-link {
            display: inline-flex;
            min-width: 74px;
            min-height: 33px;
            align-items: center;
            justify-content: center;
            padding: 0 10px;
            border: 1px solid #d8dfd9;
            border-radius: 7px;
            background: #fff;
            color: #48584d;
            font-size: 11px;
            font-weight: 640;
            text-decoration: none;
            transition: background-color .15s ease, border-color .15s ease;
          }
          .ppa-page-link:hover:not([aria-disabled="true"]) { border-color: #cfc1e5; background: #f7f3fc; }
          .ppa-page-link[aria-disabled="true"] { background: #fafbfa; color: #a3aca5; pointer-events: none; }

          .ppa-mobile-list { display: none; }
          .ppa-mobile-transaction { display: grid; gap: 9px; padding: 13px 14px; border-bottom: 1px solid #edf1ed; }
          .ppa-mobile-transaction:last-child { border-bottom: 0; }
          .ppa-mobile-top, .ppa-mobile-bottom { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
          .ppa-mobile-date { color: #87928a; font-size: 10px; }
          .ppa-mobile-bottom { color: #69756d; font-size: 10px; }

          .ppa-dialog-backdrop {
            position: fixed;
            z-index: 1000;
            inset: 0;
            display: grid;
            place-items: center;
            padding: 20px;
            background: rgba(25, 31, 27, .42);
            backdrop-filter: blur(3px);
          }
          .ppa-dialog {
            width: min(100%, 480px);
            max-height: min(82vh, 660px);
            overflow: auto;
            border: 1px solid #e2e7e3;
            border-radius: 14px;
            background: #fff;
            box-shadow: 0 18px 55px rgba(25, 40, 29, .2);
          }
          .ppa-dialog-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 17px 19px;
            border-bottom: 1px solid #edf0ed;
          }
          .ppa-dialog-head h2 { margin: 0; color: #26352b; font-size: 16px; font-weight: 700; }
          .ppa-dialog-close {
            display: inline-grid;
            width: 34px;
            height: 34px;
            place-items: center;
            border: 1px solid #e0e6e1;
            border-radius: 8px;
            background: #fff;
            color: #536157;
            font-size: 19px;
            cursor: pointer;
          }
          .ppa-dialog-close:hover { background: #f7f5fa; color: #493082; }
          .ppa-dialog-body { display: grid; gap: 15px; padding: 18px 19px 20px; }
          .ppa-dialog-amount { margin-bottom: 8px; color: #26372c; font-size: 29px; font-weight: 740; letter-spacing: -.045em; font-variant-numeric: tabular-nums; }
          .ppa-dialog-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 13px 15px; padding-top: 14px; border-top: 1px solid #edf0ed; }
          .ppa-dialog-field { display: grid; gap: 5px; min-width: 0; }
          .ppa-dialog-field--wide { grid-column: 1 / -1; }
          .ppa-dialog-field span { color: #869189; font-size: 10px; font-weight: 650; }
          .ppa-dialog-field strong, .ppa-dialog-field code { overflow-wrap: anywhere; color: #3d4c42; font-size: 12px; font-weight: 570; line-height: 1.5; }
          .ppa-dialog-field code { padding: 7px 8px; border: 1px solid #edf0ed; border-radius: 6px; background: #fafbfa; font-size: 10px; }

          @media (max-width: 1050px) {
            .ppa-toolbar { grid-template-columns: 1fr; }
            .ppa-date-fields { justify-content: flex-start; }
            .ppa-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          }
          @media (max-width: 680px) {
            .pp-analytics { gap: 12px; padding: 4px 0 24px; }
            .ppa-page-head { align-items: flex-start; flex-direction: column; gap: 9px; }
            .ppa-toolbar { gap: 11px; padding: 11px; }
            .ppa-date-presets { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); width: 100%; }
            .ppa-preset { min-height: 33px; padding: 0 5px; font-size: 11px; }
            .ppa-date-fields { display: grid; grid-template-columns: 1fr 1fr; align-items: end; gap: 8px; }
            .ppa-field { min-width: 0; }
            .ppa-date-fields .ppa-button { grid-column: 1 / -1; width: 100%; }
            .ppa-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
            .ppa-summary-card { min-height: 118px; gap: 8px; padding: 13px 12px 11px; }
            .ppa-summary-title { font-size: 11px; }
            .ppa-metric-value-row { align-items: flex-start; flex-direction: column; gap: 3px; }
            .ppa-metric-value-row strong { font-size: clamp(17px, 5vw, 21px); }
            .ppa-metric-value-row span { text-align: left; font-size: 9px; }
            .ppa-summary-foot { font-size: 10px; }
            .ppa-warning { padding: 10px 11px; font-size: 11px; }
            .ppa-history-head { align-items: flex-start; padding: 14px 13px 12px; }
            .ppa-history-head, .ppa-search-form { width: 100%; }
            .ppa-search-form { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
            .ppa-search-form label { grid-column: 1 / -1; }
            .ppa-search-input { width: 100%; min-width: 0; }
            .ppa-search-form .ppa-button { min-width: 76px; }
            .ppa-table-wrap { display: none; }
            .ppa-mobile-list { display: block; }
            .ppa-mobile-transaction { padding: 13px; }
            .ppa-mobile-top { align-items: flex-start; }
            .ppa-mobile-top .ppa-transaction-description { max-width: 65%; }
            .ppa-pagination { padding: 9px 11px; }
            .ppa-pagination-actions { gap: 5px; }
            .ppa-page-link { min-width: 62px; }
          }
          @media (max-width: 390px) {
            .ppa-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
            .ppa-summary-card { min-height: 116px; gap: 7px; padding: 10px 9px; }
            .ppa-summary-title { font-size: 10px; }
            .ppa-summary-card .ppa-metric-values { grid-column: auto; grid-row: auto; }
            .ppa-metric-value-row { align-items: flex-start; flex-direction: column; gap: 3px; }
            .ppa-metric-value-row strong { font-size: clamp(14px, 4.3vw, 18px); }
            .ppa-metric-value-row span { text-align: left; font-size: 8px; }
            .ppa-summary-foot { grid-column: auto; font-size: 9px; }
            .ppa-dialog-grid { grid-template-columns: 1fr; }
            .ppa-dialog-field--wide { grid-column: auto; }
          }
          @media (prefers-reduced-motion: reduce) {
            .pp-analytics *, .pp-analytics *::before, .pp-analytics *::after {
              scroll-behavior: auto !important;
              animation-duration: .01ms !important;
              animation-iteration-count: 1 !important;
              transition-duration: .01ms !important;
            }
          }


          .ppa-summary-grid { gap: 9px; }
          .ppa-summary-card { min-height: 108px; padding: 12px 14px; gap: 7px; }
          .ppa-summary-title { font-size: 12px; }
          .ppa-summary-foot, .ppa-note { font-size: 11px; }
          .ppa-toolbar { padding: 11px 14px; }
          .ppa-history-head { padding: 14px 16px 12px; }
          .ppa-table-wrap { overflow-x: auto; }
          .ppa-table { min-width: 860px; }
          .ppa-table th, .ppa-table td { padding: 12px 13px; vertical-align: middle; }
          .ppa-table tbody tr:hover td { background: #fcfbfe; }
          .ppa-date-cell { display: block; color: #59655d; white-space: normal; line-height: 1.45; }
          .ppa-activity-content { display: flex; align-items: center; justify-content: space-between; gap: 9px; min-width: 0; }
          .ppa-activity-primary { display: grid; gap: 4px; min-width: 0; }
          .ppa-activity-primary .ppa-transaction-description { overflow-wrap: anywhere; }
          .ppa-activity-subtitle { color: #818b84; font-size: 11px; line-height: 1.35; }
          .ppa-reference-cell { display: grid; gap: 4px; min-width: 0; }
          .ppa-reference-cell strong { color: #364239; font-size: 12px; font-weight: 620; overflow-wrap: anywhere; }
          .ppa-reference-cell span { color: #7b857e; font-size: 11px; line-height: 1.35; overflow-wrap: anywhere; }
          .ppa-status-stack { display: grid; justify-items: start; gap: 5px; }
          .ppa-status-chip { display: inline-flex; align-items: center; min-height: 21px; max-width: 100%; padding: 2px 8px; border: 1px solid #e5e7eb; border-radius: 999px; background: #f8faf9; color: #536057; font-size: 10px; font-weight: 650; line-height: 1.25; white-space: nowrap; }
          .ppa-status-chip--success { border-color: #d7e9dc; background: #f0f8f2; color: #27633e; }
          .ppa-status-chip--warning { border-color: #eadfca; background: #fff9ed; color: #825d24; }
          .ppa-status-chip--critical { border-color: #f0d8d8; background: #fff4f3; color: #a23d38; }
          .ppa-status-chip--pending { border-color: #e0d8ee; background: #f7f3fc; color: #5c4285; }
          .ppa-status-chip--muted { border-color: #e5e7eb; background: #f8f9fa; color: #68736c; }
          .ppa-status-chip--neutral { border-color: #e5e7eb; background: #f8faf9; color: #536057; }
          .ppa-amount-cell { text-align: right; white-space: nowrap; }
          .ppa-mobile-activity { display: grid; gap: 4px; min-width: 0; }
          .ppa-mobile-activity strong { overflow-wrap: anywhere; }
          .ppa-mobile-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; color: #6b756e; font-size: 11px; }
          .ppa-mobile-meta > span:first-child { margin-right: auto; }
          .ppa-mobile-bottom { font-size: 11px; }
          .ppa-dialog-note { margin: 0; color: #7b857e; font-size: 11px; line-height: 1.5; }
          @media (max-width: 680px) {
            .ppa-summary-card { min-height: 108px; }
            .ppa-mobile-transaction { gap: 9px; }
            .ppa-mobile-top { align-items: flex-start; }
            .ppa-mobile-meta { gap: 6px; }
          }

          /* Dense spreadsheet-style transaction ledger. */
          .pp-analytics .ppa-table-wrap { overflow-x: auto; }
          .pp-analytics .ppa-table {
            width: 100% !important;
            min-width: 980px !important;
            table-layout: fixed !important;
            border-collapse: collapse !important;
          }
          .pp-analytics .ppa-table th,
          .pp-analytics .ppa-table td {
            padding: 9px 12px !important;
            vertical-align: middle !important;
            border-bottom: 1px solid #edf0ed !important;
          }
          .pp-analytics .ppa-table th {
            height: 40px;
            background: #f7f8f7 !important;
            color: #667169 !important;
            font-size: 11px !important;
            font-weight: 650 !important;
            white-space: nowrap !important;
          }
          .pp-analytics .ppa-table th:nth-child(1),
          .pp-analytics .ppa-table td:nth-child(1) { width: 15% !important; text-align: left !important; }
          .pp-analytics .ppa-table th:nth-child(2),
          .pp-analytics .ppa-table td:nth-child(2) { width: 30% !important; text-align: left !important; }
          .pp-analytics .ppa-table th:nth-child(3),
          .pp-analytics .ppa-table td:nth-child(3) { width: 25% !important; text-align: left !important; }
          .pp-analytics .ppa-table th:nth-child(4),
          .pp-analytics .ppa-table td:nth-child(4) { width: 18% !important; text-align: left !important; }
          .pp-analytics .ppa-table th:nth-child(5),
          .pp-analytics .ppa-table td:nth-child(5) { width: 12% !important; text-align: right !important; white-space: nowrap !important; }
          .pp-analytics .ppa-table td.ppa-activity-cell { display: table-cell !important; }
          .pp-analytics .ppa-date-cell { white-space: nowrap !important; color: #69756d !important; font-size: 11px !important; }
          .pp-analytics .ppa-activity-trigger {
            display: flex !important;
            align-items: center !important;
            justify-content: space-between !important;
            gap: 12px !important;
            width: 100% !important;
            min-width: 0 !important;
            margin: 0 !important;
            padding: 0 !important;
            border: 0 !important;
            background: transparent !important;
            color: inherit !important;
            text-align: left !important;
            cursor: pointer !important;
            box-shadow: none !important;
          }
          .pp-analytics .ppa-activity-primary {
            display: grid !important;
            flex: 1 1 auto !important;
            gap: 3px !important;
            min-width: 0 !important;
          }
          .pp-analytics .ppa-transaction-description {
            display: -webkit-box !important;
            overflow: hidden !important;
            -webkit-box-orient: vertical !important;
            -webkit-line-clamp: 2 !important;
            color: #252d28 !important;
            font-size: 12px !important;
            font-weight: 620 !important;
            line-height: 1.3 !important;
            overflow-wrap: anywhere !important;
          }
          .pp-analytics .ppa-activity-subtitle {
            display: block !important;
            overflow: hidden !important;
            color: #818b84 !important;
            font-size: 10px !important;
            line-height: 1.25 !important;
            text-overflow: ellipsis !important;
            white-space: nowrap !important;
          }
          .pp-analytics .ppa-inline-details {
            flex: 0 0 auto !important;
            color: #6746a5 !important;
            font-size: 10px !important;
            font-weight: 620 !important;
            line-height: 1.3 !important;
            white-space: nowrap !important;
          }
          .pp-analytics .ppa-activity-trigger:hover .ppa-inline-details {
            text-decoration: underline !important;
          }
          .pp-analytics .ppa-reference-cell { display: grid !important; gap: 3px !important; min-width: 0 !important; }
          .pp-analytics .ppa-reference-cell strong { color: #39443d !important; font-size: 11px !important; font-weight: 620 !important; line-height: 1.3 !important; }
          .pp-analytics .ppa-reference-cell span { color: #818b84 !important; font-size: 10px !important; line-height: 1.25 !important; }
          .pp-analytics .ppa-status-stack {
            display: flex !important;
            align-items: center !important;
            justify-items: start !important;
            flex-wrap: wrap !important;
            gap: 4px !important;
          }
          .pp-analytics .ppa-status-chip {
            min-height: 19px !important;
            padding: 2px 7px !important;
            font-size: 9px !important;
            line-height: 1.2 !important;
          }
          .pp-analytics .ppa-amount-cell { text-align: right !important; white-space: nowrap !important; }
          .pp-analytics .ppa-amount { font-size: 12px !important; font-weight: 650 !important; }
          .pp-analytics .ppa-table tbody tr:hover td { background: #fbfcfb !important; }
          .pp-analytics .ppa-table tbody tr:last-child td { border-bottom: 0 !important; }
          .pp-analytics .ppa-mobile-top { align-items: flex-start !important; }
          .pp-analytics .ppa-mobile-top .ppa-activity-trigger { flex: 1 1 auto !important; width: auto !important; }
          .pp-analytics .ppa-mobile-top > .ppa-amount { flex: 0 0 auto !important; }
          @media (max-width: 680px) {
            .pp-analytics .ppa-table-wrap { display: none !important; }
            .pp-analytics .ppa-mobile-list { display: block !important; }
            .pp-analytics .ppa-mobile-transaction { gap: 8px !important; padding: 11px 12px !important; }
            .pp-analytics .ppa-mobile-activity { min-width: 0 !important; }
            .pp-analytics .ppa-mobile-top .ppa-activity-trigger { min-width: 0 !important; }
            .pp-analytics .ppa-mobile-bottom { color: #818b84 !important; font-size: 10px !important; }
          }

        `}</style>

        <header className="ppa-page-head">
          <div className="ppa-page-heading">
            <p className="ppa-intro">Review and search your store credit activity.</p>
          </div>
        </header>

        <Form className="ppa-toolbar" method="get" aria-label="Transaction date range">
          <input type="hidden" name="shop" value={data.shop} />
          {data.host ? <input type="hidden" name="host" value={data.host} /> : null}
          {data.embedded ? <input type="hidden" name="embedded" value={data.embedded} /> : null}
          {data.locale ? <input type="hidden" name="locale" value={data.locale} /> : null}
          <div className="ppa-toolbar-heading">
            <h2>Date range</h2>
            <span>Choose a preset or set a custom period</span>
          </div>
          <nav className="ppa-date-presets" aria-label="Date presets">
            <Link className="ppa-preset" to={todayHref} aria-current={isToday ? "page" : undefined}>Today</Link>
            <Link className="ppa-preset" to={last7Href} aria-current={isLast7 ? "page" : undefined}>Last 7 days</Link>
            <Link className="ppa-preset" to={last30Href} aria-current={isLast30 ? "page" : undefined}>Last 30 days</Link>
          </nav>
          <div className="ppa-date-fields" role="group" aria-label="Custom date range">
            <div className="ppa-field">
              <label htmlFor="ppa-from">From</label>
              <input id="ppa-from" type="date" name="from" defaultValue={data.from} max={data.to} required />
            </div>
            <div className="ppa-field">
              <label htmlFor="ppa-to">To</label>
              <input id="ppa-to" type="date" name="to" defaultValue={data.to} min={data.from} max={data.today} required />
            </div>
            <input type="hidden" name="type" value={data.transactionFilter} />
            {data.referenceQuery ? <input type="hidden" name="q" value={data.referenceQuery} /> : null}
            <button className="ppa-button" type="submit" disabled={isPending}>{isPending ? "Updating…" : "Apply"}</button>
          </div>
          <p className="ppa-timezone-note">Times shown in your store timezone ({data.timezone}).</p>
        </Form>

        {coverageIncomplete ? (
          <div className="ppa-warning" role="status">
            Some Store Credit data could not be checked. The figures below include only the information currently available.
          </div>
        ) : null}

        {(accountReadDiagnostics.length > 0 || transactionReadDiagnostics.length > 0 || coverageIncomplete) ? (
          <details className="ppa-details-panel">
            <summary>Data coverage details</summary>
            <div className="ppa-details-content">
              <p>Accounts read: {data.coverage.accountDataCount} / {data.coverage.knownAccountCount}. Failed balance reads: {data.coverage.failedAccountCount}. Accounts beyond the scan limit: {data.coverage.cappedAccountCount}. Incomplete transaction histories: {data.coverage.transactionHistoryIncompleteCount}.</p>
              {accountReadDiagnostics.length ? <p>Balance reads: {accountReadDiagnostics.map((item) => [item.failureKind, item.httpStatus ? "HTTP " + item.httpStatus : null, item.graphqlErrorCodes.length ? item.graphqlErrorCodes.join(", ") : null, item.graphqlErrorPaths.length ? item.graphqlErrorPaths.join(", ") : null].filter(Boolean).join(" · ")).join("; ")}</p> : null}
              {transactionReadDiagnostics.length ? <p>Transaction reads: {transactionReadDiagnostics.map((item) => [item.failureKind, item.httpStatus ? "HTTP " + item.httpStatus : null, item.graphqlErrorCodes.length ? item.graphqlErrorCodes.join(", ") : null, item.graphqlErrorPaths.length ? item.graphqlErrorPaths.join(", ") : null].filter(Boolean).join(" · ")).join("; ")}</p> : null}
            </div>
          </details>
        ) : null}

        {data.coverage.knownAccountCount > 0 && data.coverage.failedAccountCount === data.coverage.knownAccountCount ? (
          <div className="ppa-warning" role="alert">
            We could not confirm customer Store Credit balances. Review Shopify access in Store setup, then try again.
          </div>
        ) : null}

        <section className="ppa-summary-grid" aria-label="Store credit overview">
          <article className="ppa-summary-card">
            <h2 className="ppa-summary-title">Reward-linked balance</h2>
            {hasBalances
              ? renderMetricRows(Object.entries(data.balances).map(([currencyCode, amount]) => ({ currencyCode, amount: String(amount) })), "No outstanding balance")
              : balanceUnavailable
                ? <p className="ppa-metric-empty">Unavailable</p>
                : <p className="ppa-metric-empty">{formatMoney("0", data.currencyCode)}</p>}
            <details className="ppa-balance-help">
              <summary>Who is included?</summary>
              <p>{balanceUnavailable ? "Shopify could not confirm this balance. It covers reward-linked accounts only, not all customer credit in the store." : "Includes reward-linked customer accounts only. Up to 100 accounts are checked per load; this is not the full store-wide Shopify credit balance."}</p>
            </details>
            <span className="ppa-note">As of {formatTimestamp(data.balanceAsOf, data.timezone)}</span>
          </article>

          <article className="ppa-summary-card">
            <h2 className="ppa-summary-title">Rewards issued</h2>
            {renderMetricRows(rewardsIssued, "No rewards in this period")}
            <p className="ppa-summary-foot">Pikmora Perks reward credits · {rangeLabel}</p>
          </article>

          <article className="ppa-summary-card">
            <h2 className="ppa-summary-title">Other credits</h2>
            {renderMetricRows(otherCredits, "No other credits in this period")}
            <p className="ppa-summary-foot">Includes Shopify credits and debit reversals</p>
          </article>

          <article className="ppa-summary-card">
            <h2 className="ppa-summary-title">Other debits</h2>
            {renderMetricRows(otherDebits, "No other debits in this period")}
            <p className="ppa-summary-foot">Includes checkout use, expiry and other deductions</p>
          </article>
        </section>

        <section className="ppa-history" aria-labelledby="ppa-history-title" aria-busy={isPending}>
          <div className="ppa-history-head">
            <div className="ppa-history-heading">
              <h2 id="ppa-history-title">Transaction history</h2>
              <p>{data.transactionCount.toLocaleString()} transactions</p>
            </div>
            <Form className="ppa-search-form" method="get" role="search">
              <input type="hidden" name="shop" value={data.shop} />
              {data.host ? <input type="hidden" name="host" value={data.host} /> : null}
              {data.embedded ? <input type="hidden" name="embedded" value={data.embedded} /> : null}
              {data.locale ? <input type="hidden" name="locale" value={data.locale} /> : null}
              <input type="hidden" name="from" value={data.from} />
              <input type="hidden" name="to" value={data.to} />
              <input type="hidden" name="type" value={data.transactionFilter} />
              <div className="ppa-search-copy">
                <label htmlFor="ppa-reference-search">Search by ID, order or activity</label>
              </div>
              <input
                id="ppa-reference-search"
                className="ppa-search-input"
                type="search"
                name="q"
                defaultValue={data.referenceQuery}
                placeholder="Transaction ID, order number or activity"
                maxLength={120}
              />
              <button className="ppa-button" type="submit" disabled={isPending}>Search</button>
              {data.referenceQuery ? <Link className="ppa-clear-search" to={analyticsHref({ from: data.from, to: data.to, type: data.transactionFilter }, navigationContext)}>Clear</Link> : null}
            </Form>
          </div>

          <nav className="ppa-filter-row" aria-label="Transaction type filter">
            <Link className="ppa-filter" to={analyticsHref({ from: data.from, to: data.to, type: "all", query: data.referenceQuery }, navigationContext)} aria-current={data.transactionFilter === "all" ? "page" : undefined}>All</Link>
            <Link className="ppa-filter" to={analyticsHref({ from: data.from, to: data.to, type: "rewards", query: data.referenceQuery }, navigationContext)} aria-current={data.transactionFilter === "rewards" ? "page" : undefined}>Rewards issued</Link>
            <Link className="ppa-filter" to={analyticsHref({ from: data.from, to: data.to, type: "credits", query: data.referenceQuery }, navigationContext)} aria-current={data.transactionFilter === "credits" ? "page" : undefined}>Other credits</Link>
            <Link className="ppa-filter" to={analyticsHref({ from: data.from, to: data.to, type: "debits", query: data.referenceQuery }, navigationContext)} aria-current={data.transactionFilter === "debits" ? "page" : undefined}>Other debits</Link>
          </nav>

          {data.recentTransactions.length ? (
            <>
              <div className="ppa-table-wrap">
                <table className="ppa-table">
                  <thead>
                    <tr>
                      <th style={{ width: "16%" }}>Date &amp; time</th>
                      <th style={{ width: "25%" }}>Activity</th>
                      <th style={{ width: "22%" }}>Customer / order</th>
                      <th style={{ width: "21%" }}>Status</th>
                      <th style={{ width: "16%", textAlign: "right" }}>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recentTransactions.map((row, index) => {
                      const kind = transactionKind(row.category);
                      const isCredit = kind === "Credit";
                      const sign = isCredit ? "+" : kind === "Debit" ? "−" : "";
                      const key = row.id || row.createdAt + "-" + row.category + "-" + index;
                      return (
                        <tr key={key}>
                          <td><span className="ppa-date-cell">{formatTransactionTimestamp(row.createdAt, data.timezone)}</span></td>
                          <td className="ppa-activity-cell">
                            {renderTransactionActivityButton(row)}
                          </td>
                          <td>
                            <div className="ppa-reference-cell">
                              <strong>{row.customerName || (row.grantStatus ? "Customer details unavailable" : "—")}</strong>
                              <span>{row.orderName ? "Order " + row.orderName : "No order reference"}</span>
                            </div>
                          </td>
                          <td>
                            {row.grantStatus ? (
                              <div className="ppa-status-stack">
                                <span className={"ppa-status-chip ppa-status-chip--" + grantStatusTone(row.grantStatus)}>{grantStatusLabel(row.grantStatus)}</span>
                                <span
                                  className={"ppa-status-chip ppa-status-chip--" + notificationStatusTone(row.emailStatus)}
                                  title={row.emailStatus ? "Pikmora email notification status" : "No app-side email record. Shopify-native email delivery is not tracked here."}
                                >
                                  {row.emailStatus ? "Email " + notificationStatusLabel(row.emailStatus) : "Email not tracked"}
                                </span>
                              </div>
                            ) : (
                              <span className={isCredit ? "ppa-type ppa-type--credit" : "ppa-type"}>{kind}</span>
                            )}
                          </td>
                          <td className="ppa-amount-cell"><span className={isCredit ? "ppa-amount ppa-amount--credit" : "ppa-amount ppa-amount--debit"}>{sign}{formatMoney(row.amount, row.currencyCode)}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="ppa-mobile-list">
                {data.recentTransactions.map((row, index) => {
                  const kind = transactionKind(row.category);
                  const isCredit = kind === "Credit";
                  const sign = isCredit ? "+" : kind === "Debit" ? "−" : "";
                  const key = row.id || row.createdAt + "-" + row.category + "-" + index;
                  return (
                    <article className="ppa-mobile-transaction" key={key}>
                      <div className="ppa-mobile-top">
                        {renderTransactionActivityButton(row)}
                        <span className={isCredit ? "ppa-amount ppa-amount--credit" : "ppa-amount ppa-amount--debit"}>{sign}{formatMoney(row.amount, row.currencyCode)}</span>
                      </div>
                      <div className="ppa-mobile-meta">
                        <span>{row.customerName || (row.grantStatus ? "Customer details unavailable" : "Customer —")}</span>
                        {row.grantStatus ? (
                          <>
                            <span className={"ppa-status-chip ppa-status-chip--" + grantStatusTone(row.grantStatus)}>{grantStatusLabel(row.grantStatus)}</span>
                            <span className={"ppa-status-chip ppa-status-chip--" + notificationStatusTone(row.emailStatus)}>{row.emailStatus ? "Email " + notificationStatusLabel(row.emailStatus) : "Email not tracked"}</span>
                          </>
                        ) : (
                          <span className="ppa-type">{kind}</span>
                        )}
                      </div>
                      <div className="ppa-mobile-bottom">
                        <span>{formatTransactionTimestamp(row.createdAt, data.timezone)}</span>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="ppa-empty">
              {data.referenceQuery
                ? "No transaction references match your search in this date range."
                : data.transactionFilter === "all"
                  ? "No Store Credit transactions were found for this date range."
                  : "No transactions match this type for the selected date range."}
            </div>
          )}

          {data.transactionCount > 0 ? (
            <footer className="ppa-pagination">
              <span>Showing {((data.transactionPage - 1) * TRANSACTION_PAGE_SIZE + 1).toLocaleString("en-IN")}–{Math.min(data.transactionPage * TRANSACTION_PAGE_SIZE, data.transactionCount).toLocaleString("en-IN")} of {data.transactionCount.toLocaleString("en-IN")}</span>
              <div className="ppa-pagination-actions">
                <Link
                  className="ppa-page-link"
                  to={analyticsHref({ ...dateFilters, page: data.transactionPage - 1 }, navigationContext)}
                  aria-disabled={data.transactionPage <= 1 ? "true" : undefined}
                  tabIndex={data.transactionPage <= 1 ? -1 : 0}
                >Previous</Link>
                <Link
                  className="ppa-page-link"
                  to={analyticsHref({ ...dateFilters, page: data.transactionPage + 1 }, navigationContext)}
                  aria-disabled={data.transactionPage >= data.transactionPageCount ? "true" : undefined}
                  tabIndex={data.transactionPage >= data.transactionPageCount ? -1 : 0}
                >Next</Link>
              </div>
            </footer>
          ) : null}
        </section>

        {selectedTransaction ? (
          <div className="ppa-dialog-backdrop" role="presentation">
            <section className="ppa-dialog" role="dialog" aria-modal="true" aria-labelledby="ppa-dialog-title">
              <header className="ppa-dialog-head">
                <h2 id="ppa-dialog-title">Transaction details</h2>
                <button className="ppa-dialog-close" type="button" onClick={() => setSelectedTransaction(null)} aria-label="Close details">×</button>
              </header>
              <div className="ppa-dialog-body">
                <div>
                  <div className="ppa-dialog-amount">
                    {(transactionKind(selectedTransaction.category) === "Credit" ? "+" : transactionKind(selectedTransaction.category) === "Debit" ? "−" : "")}
                    {formatMoney(selectedTransaction.amount, selectedTransaction.currencyCode)}
                  </div>
                  <span className={transactionKind(selectedTransaction.category) === "Credit" ? "ppa-type ppa-type--credit" : "ppa-type"}>{transactionKind(selectedTransaction.category)}</span>
                </div>
                <div className="ppa-dialog-grid">
                  <div className="ppa-dialog-field ppa-dialog-field--wide">
                    <span>Activity</span>
                    <strong>{selectedTransaction.rewardName || transactionDescription(selectedTransaction.category)}</strong>
                  </div>
                  {selectedTransaction.rewardName ? (
                    <div className="ppa-dialog-field">
                      <span>Reward rule</span>
                      <strong>{selectedTransaction.rewardName}</strong>
                    </div>
                  ) : null}
                  {selectedTransaction.customerName ? (
                    <div className="ppa-dialog-field">
                      <span>Customer</span>
                      <strong>{selectedTransaction.customerName}</strong>
                    </div>
                  ) : null}
                  <div className="ppa-dialog-field">
                    <span>Order reference</span>
                    <strong>{selectedTransaction.orderName || "Not available"}</strong>
                  </div>
                  {selectedTransaction.grantStatus ? (
                    <>
                      <div className="ppa-dialog-field">
                        <span>Issue status</span>
                        <strong>{grantStatusLabel(selectedTransaction.grantStatus)}</strong>
                      </div>
                      <div className="ppa-dialog-field">
                        <span>Email status</span>
                        <strong>{selectedTransaction.emailStatus ? notificationStatusLabel(selectedTransaction.emailStatus) : "Not tracked"}</strong>
                      </div>
                      {selectedTransaction.emailProvider ? (
                        <div className="ppa-dialog-field">
                          <span>Email provider</span>
                          <strong>{selectedTransaction.emailProvider}</strong>
                        </div>
                      ) : null}
                      <div className="ppa-dialog-field">
                        <span>Credit expiry</span>
                        <strong>{selectedTransaction.expiresAt ? formatTimestamp(selectedTransaction.expiresAt, data.timezone) : "No expiry recorded"}</strong>
                      </div>
                    </>
                  ) : null}
                  <div className="ppa-dialog-field">
                    <span>Date and time</span>
                    <strong>{formatTimestamp(selectedTransaction.createdAt, data.timezone)}</strong>
                  </div>
                  <div className="ppa-dialog-field">
                    <span>Currency</span>
                    <strong>{selectedTransaction.currencyCode}</strong>
                  </div>
                  <div className="ppa-dialog-field ppa-dialog-field--wide">
                    <span>Shopify event</span>
                    <strong>{humanizeEvent(selectedTransaction.event)}</strong>
                  </div>
                  <div className="ppa-dialog-field ppa-dialog-field--wide">
                    <span>Shopify transaction reference</span>
                    {selectedTransaction.id
                      ? <code>{selectedTransaction.id}</code>
                      : <strong>Not provided for this transaction by Shopify</strong>}
                  </div>
                </div>
                {selectedTransaction.grantStatus && !selectedTransaction.emailStatus ? (
                  <p className="ppa-dialog-note">Email delivery is shown only when Pikmora Perks has a delivery record. Shopify-native email delivery is not tracked on this page.</p>
                ) : null}
              </div>
            </section>
          </div>
        ) : null}
      </main>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
