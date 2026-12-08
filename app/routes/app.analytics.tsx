import { useState } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useNavigation } from "react-router";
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

function transactionDescription(category: string) {
  return ({
    CREDITFLOW_ISSUED: "Pikmora Perks reward issued",
    OTHER_CREDIT: "Customer Store Credit added",
    DEBIT_REVERT: "Previous Store Credit debit reversed",
    REDEMPTION: "Store Credit used at checkout",
    REFUND_REVERSAL: "Reward credit adjusted after refund",
    EXPIRATION: "Store Credit expired",
    OTHER_DEBIT: "Customer Store Credit deducted",
    UNCLASSIFIED: "Store Credit transaction",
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

function analyticsHref(input: {
  from: string;
  to: string;
  type?: string;
  query?: string;
  page?: number;
}) {
  const params = new URLSearchParams({ from: input.from, to: input.to });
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

  return {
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
    recentTransactions: transactionSummary.recent,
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
  const rangeLabel = data.from === data.to ? data.from : data.from + " – " + data.to;

  const dateFilters = { from: data.from, to: data.to, type: data.transactionFilter, query: data.referenceQuery };
  const todayHref = analyticsHref({ ...dateFilters, from: data.today, to: data.today, page: 1 });
  const last7Href = analyticsHref({ ...dateFilters, from: data.last7From, to: data.today, page: 1 });
  const last30Href = analyticsHref({ ...dateFilters, from: data.last30From, to: data.today, page: 1 });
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

  function renderTransactionDetailsButton(row: (typeof data.recentTransactions)[number]) {
    return (
      <button
        type="button"
        className="ppa-details-button"
        onClick={() => setSelectedTransaction(row)}
        aria-label={"View details for " + transactionDescription(row.category)}
      >
        Details
      </button>
    );
  }

  return (
    <s-page heading="Transactions">
      <main className="pp-analytics">
        <style>{`
          .pp-analytics {
            display: grid;
            width: 100%;
            max-width: none;
            gap: 13px;
            padding: 3px 0 18px;
            color: #202a23;
            font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          }
          .pp-analytics *, .pp-analytics *::before, .pp-analytics *::after { box-sizing: border-box; }
          .ppa-intro { margin: 0; color: #68736b; font-size: 12px; line-height: 1.5; }
          .ppa-toolbar {
            display: flex;
            align-items: end;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 10px 18px;
            padding: 10px 12px;
            border: 1px solid #e3e8e4;
            border-radius: 10px;
            background: #fff;
          }
          .ppa-date-presets { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
          .ppa-preset {
            display: inline-flex;
            min-height: 30px;
            align-items: center;
            justify-content: center;
            padding: 0 10px;
            border: 1px solid transparent;
            border-radius: 7px;
            color: #526057;
            font-size: 10px;
            font-weight: 620;
            text-decoration: none;
            white-space: nowrap;
          }
          .ppa-preset:hover { background: #f5f7f5; }
          .ppa-preset[aria-current="page"] {
            border-color: #dce5de;
            background: #f1f6f2;
            color: #28583a;
          }
          .ppa-date-fields { display: flex; align-items: end; flex-wrap: wrap; gap: 8px; }
          .ppa-field { display: grid; min-width: 145px; gap: 4px; }
          .ppa-field label { color: #68736b; font-size: 9px; font-weight: 650; }
          .ppa-field input, .ppa-search-input {
            width: 100%;
            min-height: 34px;
            border: 1px solid #cfd8d1;
            border-radius: 7px;
            background: #fff;
            color: #26332a;
            font: inherit;
            font-size: 11px;
            padding: 6px 9px;
          }
          .ppa-field input:focus, .ppa-search-input:focus {
            border-color: #548366;
            outline: 2px solid rgba(69, 126, 88, .16);
          }
          .ppa-button {
            display: inline-flex;
            min-height: 34px;
            align-items: center;
            justify-content: center;
            border: 1px solid #315e42;
            border-radius: 7px;
            background: #315e42;
            color: #fff;
            padding: 0 13px;
            font: inherit;
            font-size: 10px;
            font-weight: 680;
            cursor: pointer;
            white-space: nowrap;
          }
          .ppa-button:hover { background: #264d35; }
          .ppa-button:disabled { opacity: .65; cursor: wait; }
          .ppa-summary-grid {
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: 10px;
          }
          .ppa-summary-card {
            display: grid;
            align-content: start;
            gap: 8px;
            min-width: 0;
            min-height: 104px;
            padding: 12px 13px;
            border: 1px solid #e3e8e4;
            border-radius: 10px;
            background: #fff;
          }
          .ppa-summary-title { margin: 0; color: #68736b; font-size: 10px; font-weight: 620; }
          .ppa-metric-values { display: grid; gap: 6px; }
          .ppa-metric-value-row {
            display: flex;
            align-items: baseline;
            justify-content: space-between;
            gap: 8px;
            min-width: 0;
          }
          .ppa-metric-value-row strong {
            overflow-wrap: anywhere;
            color: #26372c;
            font-size: 19px;
            font-weight: 690;
            letter-spacing: -.045em;
            line-height: 1.1;
            font-variant-numeric: tabular-nums;
          }
          .ppa-metric-value-row span { flex: 0 0 auto; color: #879188; font-size: 9px; text-align: right; }
          .ppa-summary-foot { margin: 0; color: #8a948c; font-size: 9px; line-height: 1.4; }
          .ppa-metric-empty { margin: 0; color: #7c887f; font-size: 12px; font-weight: 650; }
          .ppa-note { color: #8b958d; font-size: 9px; line-height: 1.4; }
          .ppa-warning {
            border: 1px solid #eadfca;
            border-radius: 8px;
            background: #fffdf7;
            color: #745b2d;
            padding: 9px 11px;
            font-size: 10px;
            line-height: 1.5;
          }
          .ppa-details-panel {
            padding: 9px 11px;
            border: 1px solid #e3e8e4;
            border-radius: 8px;
            background: #fff;
            color: #637067;
            font-size: 10px;
          }
          .ppa-details-panel summary { cursor: pointer; color: #46564a; font-weight: 650; }
          .ppa-details-content { display: grid; gap: 5px; margin-top: 8px; line-height: 1.5; }
          .ppa-details-content p { margin: 0; overflow-wrap: anywhere; }
          .ppa-history {
            min-width: 0;
            overflow: hidden;
            border: 1px solid #e1e7e2;
            border-radius: 10px;
            background: #fff;
          }
          .ppa-history-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 9px;
            padding: 12px 14px 10px;
            border-bottom: 1px solid #e9eeea;
          }
          .ppa-history-heading { display: grid; gap: 3px; }
          .ppa-history-heading h2 { margin: 0; color: #27352b; font-size: 13px; font-weight: 690; }
          .ppa-history-heading p { margin: 0; color: #89938c; font-size: 9px; }
          .ppa-search-form { display: flex; align-items: center; gap: 6px; }
          .ppa-search-input { width: min(235px, 42vw); min-height: 32px; }
          .ppa-clear-search { color: #55725d; font-size: 10px; text-decoration: none; white-space: nowrap; }
          .ppa-filter-row {
            display: flex;
            align-items: center;
            gap: 3px;
            overflow-x: auto;
            padding: 8px 12px 7px;
            border-bottom: 1px solid #edf1ed;
          }
          .ppa-filter {
            display: inline-flex;
            min-height: 29px;
            align-items: center;
            justify-content: center;
            padding: 0 10px;
            border: 1px solid transparent;
            border-radius: 6px;
            color: #617067;
            font-size: 10px;
            font-weight: 620;
            text-decoration: none;
            white-space: nowrap;
          }
          .ppa-filter:hover { background: #f6f8f6; }
          .ppa-filter[aria-current="page"] {
            border-color: #d9e3dc;
            background: #eff5f0;
            color: #2c5b3d;
          }
          .ppa-table-wrap { width: 100%; overflow-x: auto; }
          .ppa-table { width: 100%; border-collapse: collapse; font-size: 10px; }
          .ppa-table th {
            padding: 9px 12px;
            border-bottom: 1px solid #e9eeea;
            background: #fafbfa;
            color: #78847b;
            font-size: 8px;
            font-weight: 700;
            letter-spacing: .055em;
            text-align: left;
            text-transform: uppercase;
            white-space: nowrap;
          }
          .ppa-table td {
            padding: 10px 12px;
            border-bottom: 1px solid #f0f3f0;
            color: #455249;
            vertical-align: middle;
          }
          .ppa-table tbody tr:last-child td { border-bottom: 0; }
          .ppa-table td:first-child { width: 190px; color: #657269; white-space: nowrap; }
          .ppa-table td:nth-child(3) { width: 125px; }
          .ppa-table td:last-child, .ppa-table th:last-child { text-align: right; white-space: nowrap; }
          .ppa-transaction-description { color: #303d34; font-size: 10px; font-weight: 620; }
          .ppa-type {
            display: inline-flex;
            min-height: 21px;
            align-items: center;
            padding: 2px 7px;
            border: 1px solid #e4e9e5;
            border-radius: 5px;
            background: #fafbfa;
            color: #647168;
            font-size: 9px;
            font-weight: 620;
          }
          .ppa-type--credit { border-color: #d8e9dc; background: #f1f8f2; color: #36734b; }
          .ppa-amount { font-size: 10px; font-weight: 700; font-variant-numeric: tabular-nums; }
          .ppa-amount--credit { color: #34764a; }
          .ppa-amount--debit { color: #4d5a51; }
          .ppa-details-button {
            border: 0;
            background: transparent;
            color: #476b52;
            padding: 4px 2px;
            font: inherit;
            font-size: 9px;
            font-weight: 650;
            cursor: pointer;
          }
          .ppa-details-button:hover { color: #244e31; text-decoration: underline; }
          .ppa-empty {
            display: grid;
            min-height: 125px;
            place-items: center;
            padding: 20px;
            color: #7e8a81;
            font-size: 11px;
            text-align: center;
          }
          .ppa-pagination {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            min-height: 43px;
            padding: 7px 12px;
            border-top: 1px solid #e9eeea;
            color: #77837a;
            font-size: 9px;
          }
          .ppa-pagination-actions { display: flex; align-items: center; gap: 6px; }
          .ppa-page-link {
            display: inline-flex;
            min-width: 62px;
            min-height: 28px;
            align-items: center;
            justify-content: center;
            padding: 0 8px;
            border: 1px solid #d8dfd9;
            border-radius: 6px;
            color: #42564a;
            font-size: 9px;
            font-weight: 620;
            text-decoration: none;
          }
          .ppa-page-link[aria-disabled="true"] { color: #a3aca5; background: #fafbfa; pointer-events: none; }
          .ppa-mobile-list { display: none; }
          .ppa-mobile-transaction { display: grid; gap: 7px; padding: 11px 12px; border-bottom: 1px solid #edf1ed; }
          .ppa-mobile-transaction:last-child { border-bottom: 0; }
          .ppa-mobile-top, .ppa-mobile-bottom { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
          .ppa-mobile-date { color: #87928a; font-size: 9px; }
          .ppa-mobile-bottom { color: #637067; font-size: 9px; }
          .ppa-dialog-backdrop {
            position: fixed;
            z-index: 1000;
            inset: 0;
            display: grid;
            place-items: center;
            padding: 18px;
            background: rgba(28, 35, 30, .35);
          }
          .ppa-dialog {
            width: min(100%, 440px);
            max-height: min(80vh, 620px);
            overflow: auto;
            border: 1px solid #dfe6e0;
            border-radius: 12px;
            background: #fff;
            box-shadow: 0 12px 36px rgba(25, 40, 29, .18);
          }
          .ppa-dialog-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 14px 16px;
            border-bottom: 1px solid #e9eeea;
          }
          .ppa-dialog-head h2 { margin: 0; color: #26352b; font-size: 14px; font-weight: 680; }
          .ppa-dialog-close {
            width: 28px;
            height: 28px;
            border: 1px solid #e0e6e1;
            border-radius: 6px;
            background: #fff;
            color: #536157;
            font: inherit;
            cursor: pointer;
          }
          .ppa-dialog-body { display: grid; gap: 11px; padding: 15px 16px 17px; }
          .ppa-dialog-amount { color: #26372c; font-size: 25px; font-weight: 720; letter-spacing: -.04em; }
          .ppa-dialog-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
          .ppa-dialog-field { display: grid; gap: 3px; min-width: 0; }
          .ppa-dialog-field--wide { grid-column: 1 / -1; }
          .ppa-dialog-field span { color: #879188; font-size: 9px; font-weight: 620; }
          .ppa-dialog-field strong, .ppa-dialog-field code { overflow-wrap: anywhere; color: #3d4c42; font-size: 10px; font-weight: 560; }
          @media(max-width: 900px) {
            .ppa-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            .ppa-toolbar { align-items: flex-start; }
          }
          @media(max-width: 620px) {
            .pp-analytics { gap: 10px; padding-top: 2px; }
            .ppa-toolbar { display: grid; gap: 9px; padding: 9px; }
            .ppa-date-presets { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); width: 100%; }
            .ppa-preset { padding: 0 5px; }
            .ppa-date-fields { display: grid; grid-template-columns: 1fr 1fr; align-items: end; }
            .ppa-field { min-width: 0; }
            .ppa-date-fields .ppa-button { grid-column: 1 / -1; width: 100%; }
            .ppa-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
            .ppa-summary-card { min-height: 96px; gap: 6px; padding: 10px; }
            .ppa-metric-value-row strong { font-size: 16px; }
            .ppa-metric-value-row span { font-size: 8px; }
            .ppa-history-head { align-items: flex-start; padding: 11px; }
            .ppa-history-head, .ppa-search-form { width: 100%; }
            .ppa-search-form { flex-wrap: wrap; }
            .ppa-search-input { width: 100%; flex: 1 1 160px; }
            .ppa-search-form .ppa-button { flex: 0 0 auto; }
            .ppa-table-wrap { display: none; }
            .ppa-mobile-list { display: block; }
            .ppa-pagination { padding: 8px 10px; }
            .ppa-pagination-actions { gap: 4px; }
            .ppa-page-link { min-width: 55px; }
          }
          @media(max-width: 360px) {
            .ppa-summary-grid { grid-template-columns: 1fr 1fr; }
            .ppa-summary-card { padding: 9px; }
            .ppa-metric-value-row { align-items: flex-start; flex-direction: column; gap: 2px; }
            .ppa-metric-value-row span { text-align: left; }
            .ppa-dialog-grid { grid-template-columns: 1fr; }
            .ppa-dialog-field--wide { grid-column: auto; }
          }
          @media(prefers-reduced-motion:reduce) {
            .pp-analytics * { scroll-behavior: auto !important; transition: none !important; }
          }
        `}</style>

        <header className="ppa-page-head">
          <p className="ppa-intro">Track customer store credit, rewards and transaction history.</p>
        </header>

        <form className="ppa-toolbar" method="get" aria-label="Transaction date range">
          <nav className="ppa-date-presets" aria-label="Date presets">
            <a className="ppa-preset" href={todayHref} aria-current={isToday ? "page" : undefined}>Today</a>
            <a className="ppa-preset" href={last7Href} aria-current={isLast7 ? "page" : undefined}>Last 7 days</a>
            <a className="ppa-preset" href={last30Href} aria-current={isLast30 ? "page" : undefined}>Last 30 days</a>
          </nav>
          <div className="ppa-date-fields">
            <div className="ppa-field">
              <label htmlFor="ppa-from">From · {data.timezone}</label>
              <input id="ppa-from" type="date" name="from" value={data.from} max={data.to} required />
            </div>
            <div className="ppa-field">
              <label htmlFor="ppa-to">To · {data.timezone}</label>
              <input id="ppa-to" type="date" name="to" value={data.to} min={data.from} max={data.today} required />
            </div>
            <input type="hidden" name="type" value={data.transactionFilter} />
            {data.referenceQuery ? <input type="hidden" name="q" value={data.referenceQuery} /> : null}
            <button className="ppa-button" type="submit" disabled={isPending}>{isPending ? "Updating…" : "Apply"}</button>
          </div>
        </form>

        {coverageIncomplete ? (
          <div className="ppa-warning" role="status">
            Some Shopify account or transaction history data could not be read. The figures shown include only the information currently available.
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
            Shopify could not read the Native Store Credit accounts. Confirm the app has read_store_credit_accounts and read_store_credit_account_transactions access, then reinstall or reauthorize it.
          </div>
        ) : null}

        <section className="ppa-summary-grid" aria-label="Store credit overview">
          <article className="ppa-summary-card">
            <h2 className="ppa-summary-title">Current customer balance</h2>
            {hasBalances
              ? renderMetricRows(Object.entries(data.balances).map(([currencyCode, amount]) => ({ currencyCode, amount })), "No outstanding balance")
              : balanceUnavailable
                ? <p className="ppa-metric-empty">Unavailable</p>
                : <p className="ppa-metric-empty">{formatMoney("0", data.currencyCode)}</p>}
            <p className="ppa-summary-foot">{balanceUnavailable ? "Shopify balance could not be confirmed" : "Current snapshot · not limited by date range"}</p>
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
              <p>{data.transactionCount.toLocaleString()} transactions · times shown in {data.timezone}</p>
            </div>
            <form className="ppa-search-form" method="get" role="search">
              <input type="hidden" name="from" value={data.from} />
              <input type="hidden" name="to" value={data.to} />
              <input type="hidden" name="type" value={data.transactionFilter} />
              <label className="ppa-note" htmlFor="ppa-reference-search">Search transaction reference</label>
              <input
                id="ppa-reference-search"
                className="ppa-search-input"
                type="search"
                name="q"
                value={data.referenceQuery}
                placeholder="Paste Shopify transaction ID"
                maxLength={120}
              />
              <button className="ppa-button" type="submit" disabled={isPending}>Search</button>
              {data.referenceQuery ? <a className="ppa-clear-search" href={analyticsHref({ from: data.from, to: data.to, type: data.transactionFilter })}>Clear</a> : null}
            </form>
          </div>

          <nav className="ppa-filter-row" aria-label="Transaction type filter">
            <a className="ppa-filter" href={analyticsHref({ from: data.from, to: data.to, type: "all", query: data.referenceQuery })} aria-current={data.transactionFilter === "all" ? "page" : undefined}>All</a>
            <a className="ppa-filter" href={analyticsHref({ from: data.from, to: data.to, type: "rewards", query: data.referenceQuery })} aria-current={data.transactionFilter === "rewards" ? "page" : undefined}>Rewards issued</a>
            <a className="ppa-filter" href={analyticsHref({ from: data.from, to: data.to, type: "credits", query: data.referenceQuery })} aria-current={data.transactionFilter === "credits" ? "page" : undefined}>Other credits</a>
            <a className="ppa-filter" href={analyticsHref({ from: data.from, to: data.to, type: "debits", query: data.referenceQuery })} aria-current={data.transactionFilter === "debits" ? "page" : undefined}>Other debits</a>
          </nav>

          {data.recentTransactions.length ? (
            <>
              <div className="ppa-table-wrap">
                <table className="ppa-table">
                  <thead>
                    <tr><th>Date and time</th><th>Transaction</th><th>Transaction type</th><th>Amount</th><th aria-label="Details"></th></tr>
                  </thead>
                  <tbody>
                    {data.recentTransactions.map((row, index) => {
                      const kind = transactionKind(row.category);
                      const isCredit = kind === "Credit";
                      const sign = isCredit ? "+" : kind === "Debit" ? "−" : "";
                      const key = row.id || row.createdAt + "-" + row.category + "-" + index;
                      return (
                        <tr key={key}>
                          <td>{formatTimestamp(row.createdAt, data.timezone)}</td>
                          <td><span className="ppa-transaction-description">{transactionDescription(row.category)}</span></td>
                          <td><span className={isCredit ? "ppa-type ppa-type--credit" : "ppa-type"}>{kind}</span></td>
                          <td><span className={isCredit ? "ppa-amount ppa-amount--credit" : "ppa-amount ppa-amount--debit"}>{sign}{formatMoney(row.amount, row.currencyCode)}</span></td>
                          <td>{renderTransactionDetailsButton(row)}</td>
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
                        <span className="ppa-transaction-description">{transactionDescription(row.category)}</span>
                        <span className={isCredit ? "ppa-amount ppa-amount--credit" : "ppa-amount ppa-amount--debit"}>{sign}{formatMoney(row.amount, row.currencyCode)}</span>
                      </div>
                      <div className="ppa-mobile-bottom">
                        <span>{kind} · {formatTimestamp(row.createdAt, data.timezone)}</span>
                        {renderTransactionDetailsButton(row)}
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
              <span>Page {data.transactionPage} of {data.transactionPageCount}</span>
              <div className="ppa-pagination-actions">
                <a
                  className="ppa-page-link"
                  href={analyticsHref({ ...dateFilters, page: data.transactionPage - 1 })}
                  aria-disabled={data.transactionPage <= 1 ? "true" : undefined}
                  tabIndex={data.transactionPage <= 1 ? -1 : 0}
                >Previous</a>
                <a
                  className="ppa-page-link"
                  href={analyticsHref({ ...dateFilters, page: data.transactionPage + 1 })}
                  aria-disabled={data.transactionPage >= data.transactionPageCount ? "true" : undefined}
                  tabIndex={data.transactionPage >= data.transactionPageCount ? -1 : 0}
                >Next</a>
              </div>
            </footer>
          ) : null}
        </section>

        {selectedTransaction ? (
          <div
            className="ppa-dialog-backdrop"
            role="presentation"
            onClick={(event) => {
              if (event.target === event.currentTarget) setSelectedTransaction(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") setSelectedTransaction(null);
            }}
          >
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
                    <span>Transaction</span>
                    <strong>{transactionDescription(selectedTransaction.category)}</strong>
                  </div>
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
              </div>
            </section>
          </div>
        ) : null}
      </main>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
