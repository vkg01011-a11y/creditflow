import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { addDateOnlyDays, dateOnlyInTimeZone, dateRangeUtcBounds, normalizeDateOnly } from "../domain/shop-time.mjs";
import { aggregateNativeStoreCreditBalances, aggregateStoreCreditTransactions } from "../domain/store-credit-analytics.mjs";
import { getShopMetadata } from "../services/merchant.server";
import { loadNativeStoreCreditAnalytics } from "../services/native-store-credit-analytics.server";

const MAX_RANGE_DAYS = 366;

function formatMoney(value: string, currencyCode: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currencyCode, maximumFractionDigits: 2 }).format(Number(value));
  } catch {
    return `${currencyCode} ${value}`;
  }
}

function formatTimestamp(value: string) {
  return `${new Date(value).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function categoryLabel(value: string) {
  return ({
    CREDITFLOW_ISSUED: "Pikmora Perks rewards issued",
    OTHER_CREDIT: "Other Shopify credits",
    REDEMPTION: "Used at checkout",
    REFUND_REVERSAL: "Refund reversals",
    EXPIRATION: "Expired credit",
    DEBIT_REVERT: "Shopify debit reversals",
    OTHER_DEBIT: "Other Shopify debits",
    UNCLASSIFIED: "Unclassified transactions",
  } as Record<string, string>)[value] ?? value;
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
  const rangeStart = new Date(`${from}T00:00:00Z`);
  const rangeEnd = new Date(`${to}T00:00:00Z`);
  const inclusiveDays = Math.floor((rangeEnd.getTime() - rangeStart.getTime()) / 86400000) + 1;
  if (inclusiveDays > MAX_RANGE_DAYS) throw new Response(`Choose a range of ${MAX_RANGE_DAYS} days or fewer.`, { status: 400 });
  const bounds = dateRangeUtcBounds(from, to, timezone);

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
  });

  return {
    from,
    to,
    timezone,
    balanceAsOf: new Date().toISOString(),
    balances: aggregateNativeStoreCreditBalances(analytics.accounts),
    transactionsByCurrency: transactionSummary.byCurrency,
    recentTransactions: transactionSummary.recent,
    coverage: analytics.coverage,
  };
};

export default function StoreCreditAnalyticsPage() {
  const data = useLoaderData<typeof loader>();
  const currencies = [...new Set([
    ...Object.keys(data.balances),
    ...Object.keys(data.transactionsByCurrency),
  ])].sort();
  const accountReadDiagnostics = data.coverage.accountReadDiagnostics ?? [];
  const transactionReadDiagnostics = data.coverage.transactionReadDiagnostics ?? [];
  const coverageIncomplete = data.coverage.cappedAccountCount > 0 ||
    data.coverage.failedAccountCount > 0 ||
    data.coverage.transactionHistoryIncompleteCount > 0;

  return (
    <s-page heading="Store Credit analytics">
      <div className="pp-analytics">
        <style>{`
          .pp-analytics{display:grid;gap:18px;padding:8px 0 36px;color:#262132;font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
          .pp-analytics *{box-sizing:border-box}.ppa-card{background:#fff;border:1px solid #ece6f2;border-radius:14px;padding:18px;box-shadow:0 4px 18px #3a1e5208}
          .ppa-intro{margin:0;color:#696376;font-size:13px;line-height:1.6;max-width:850px}.ppa-filters{display:flex;align-items:end;gap:12px;flex-wrap:wrap}
          .ppa-field{display:grid;gap:5px}.ppa-field label{font-size:11px;font-weight:650;color:#554f61}.ppa-field input{height:38px;border:1px solid #ddd5e8;border-radius:8px;padding:7px 10px;font:inherit;color:#262132}
          .ppa-button{height:38px;border:0;border-radius:8px;background:#5633a2;color:white;padding:0 15px;font-weight:700;cursor:pointer}.ppa-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
          .ppa-card h2{font-size:15px;margin:0 0 5px}.ppa-help{color:#777183;font-size:11px;line-height:1.5;margin:0 0 14px}.ppa-currency-list{display:grid;gap:9px}
          .ppa-currency{display:flex;justify-content:space-between;gap:12px;align-items:center;border:1px solid #f0ebf4;border-radius:9px;padding:11px}.ppa-currency span{font-size:11px;color:#625b6d}.ppa-currency strong{font-size:14px}
          .ppa-warning{border:1px solid #f2d7b5;background:#fff9f0;color:#76501f;border-radius:9px;padding:12px;font-size:12px;line-height:1.55}
          .ppa-table-wrap{overflow-x:auto} .ppa-table{width:100%;border-collapse:collapse;font-size:11px}.ppa-table th,.ppa-table td{text-align:left;border-bottom:1px solid #f0edf3;padding:9px 8px;white-space:nowrap}.ppa-table th{color:#6e6679;font-weight:650}.ppa-table td:last-child,.ppa-table th:last-child{text-align:right}
          @media(max-width:700px){.ppa-grid{grid-template-columns:1fr}.ppa-card{padding:14px}}
        `}</style>

        <p className="ppa-intro">Balances and transaction activity are read from Shopify Native Store Credit. Pikmora Perks stores transaction references and reporting metadata, but does not calculate or maintain a separate customer balance.</p>

        <form className="ppa-card ppa-filters" method="get">
          <div className="ppa-field"><label htmlFor="ppa-from">From ({data.timezone})</label><input id="ppa-from" type="date" name="from" value={data.from} /></div>
          <div className="ppa-field"><label htmlFor="ppa-to">Through ({data.timezone})</label><input id="ppa-to" type="date" name="to" value={data.to} /></div>
          <button className="ppa-button" type="submit">Apply dates</button>
        </form>

        {coverageIncomplete ? (
          <div className="ppa-warning" role="status">
            Data coverage is partial. {data.coverage.accountDataCount} of {data.coverage.knownAccountCount} known Native Store Credit accounts were read; {data.coverage.failedAccountCount} balance reads failed, {data.coverage.cappedAccountCount} accounts were beyond the per-load limit, and {data.coverage.transactionHistoryIncompleteCount} transaction histories are incomplete. The figures below include only data Shopify returned.
          </div>
        ) : null}
        {accountReadDiagnostics.length ? (
          <p className="ppa-help" role="note">
            Shopify balance-read diagnostics: {accountReadDiagnostics.map((item) => [
              item.failureKind,
              item.httpStatus ? `HTTP ${item.httpStatus}` : null,
              item.graphqlErrorCodes.length ? `codes ${item.graphqlErrorCodes.join(", ")}` : null,
              item.graphqlErrorPaths.length ? `fields ${item.graphqlErrorPaths.join(", ")}` : null,
            ].filter(Boolean).join(" · ")).join("; ")}
          </p>
        ) : null}
        {transactionReadDiagnostics.length ? (
          <p className="ppa-help" role="note">
            Shopify transaction-history diagnostics: {transactionReadDiagnostics.map((item) => [
              item.failureKind,
              item.httpStatus ? `HTTP ${item.httpStatus}` : null,
              item.graphqlErrorCodes.length ? `codes ${item.graphqlErrorCodes.join(", ")}` : null,
              item.graphqlErrorPaths.length ? `fields ${item.graphqlErrorPaths.join(", ")}` : null,
            ].filter(Boolean).join(" · ")).join("; ")}
          </p>
        ) : null}

        {data.coverage.knownAccountCount > 0 && data.coverage.failedAccountCount === data.coverage.knownAccountCount ? (
          <div className="ppa-warning" role="alert">Shopify could not read the Native Store Credit accounts. Confirm the installation has `read_store_credit_accounts` and `read_store_credit_account_transactions` access, then reinstall or reauthorize the app.</div>
        ) : null}

        <div className="ppa-grid">
          <section className="ppa-card">
            <h2>Current Native Store Credit balances</h2>
            <p className="ppa-help">Live balances as of {formatTimestamp(data.balanceAsOf)}. Includes queried currency accounts belonging to customers with issued Pikmora Perks rewards; balances are independent of the selected activity dates.</p>
            {currencies.length ? <div className="ppa-currency-list">{currencies.filter((currency) => data.balances[currency] !== undefined).map((currency) => <div className="ppa-currency" key={currency}><span>{currency}</span><strong>{formatMoney(data.balances[currency], currency)}</strong></div>)}</div> : <p className="ppa-help">No linked Store Credit accounts with issued rewards were found.</p>}
            <p className="ppa-help" style={{ marginTop: 12, marginBottom: 0 }}>Accounts successfully read: {data.coverage.accountDataCount} / {data.coverage.knownAccountCount}.</p>
          </section>

          <section className="ppa-card">
            <h2>Activity during this period</h2>
            <p className="ppa-help">Shopify Native Store Credit transactions, grouped by currency. Debit reversals are not counted as customer redemptions.</p>
            {currencies.length ? currencies.filter((currency) => data.transactionsByCurrency[currency]).map((currency) => {
              const categories = data.transactionsByCurrency[currency];
              const metrics = ["CREDITFLOW_ISSUED", "REDEMPTION", "EXPIRATION", "REFUND_REVERSAL", "OTHER_CREDIT", "OTHER_DEBIT", "DEBIT_REVERT", "UNCLASSIFIED"];
              return <div key={currency} style={{ marginBottom: 13 }}><strong style={{ fontSize: 12 }}>{currency}</strong><div className="ppa-currency-list" style={{ marginTop: 7 }}>{metrics.filter((key) => categories[key]?.count).map((key) => <div className="ppa-currency" key={key}><span>{categoryLabel(key)} · {categories[key].count}</span><strong>{formatMoney(categories[key].amount, currency)}</strong></div>)}</div></div>;
            }) : <p className="ppa-help">No Native Store Credit transactions were returned for this period.</p>}
          </section>

          <section className="ppa-card">
            <h2>Observed repeat purchases</h2>
            <p className="ppa-help">For customers with rewards issued during this date range, later processed “order fulfilled” events found in the app’s minimized webhook records.</p>
            <div className="ppa-currency"><span>Subsequent fulfilled orders observed</span><strong>{data.coverage.repeatOrderCount.toString()}</strong></div>
            <div className="ppa-currency" style={{ marginTop: 8 }}><span>Customers with a later fulfilled order</span><strong>{data.coverage.repeatCustomerCount.toString()}</strong></div>
            <p className="ppa-help" style={{ marginTop: 10, marginBottom: 0 }}>This is observed timing, not evidence that store credit caused the purchase.</p>
          </section>

          <section className="ppa-card">
            <h2>Recent Native Store Credit transactions</h2>
            <p className="ppa-help">Transaction amounts use Shopify’s returned records. Customer and order identifiers are intentionally omitted.</p>
            {data.recentTransactions.length ? <div className="ppa-table-wrap"><table className="ppa-table"><thead><tr><th>Date (UTC)</th><th>Activity</th><th>Shopify event</th><th>Amount</th></tr></thead><tbody>{data.recentTransactions.map((row) => <tr key={`${row.id}-${row.createdAt}`}><td>{formatTimestamp(row.createdAt)}</td><td>{categoryLabel(row.category)}</td><td>{row.event.replaceAll("_", " ")}</td><td>{formatMoney(row.amount, row.currencyCode)}</td></tr>)}</tbody></table></div> : <p className="ppa-help">No transactions to display.</p>}
          </section>
        </div>
      </div>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
