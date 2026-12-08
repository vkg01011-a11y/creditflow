import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";

import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getShopMetadata } from "../services/merchant.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const [creditAdded, activeAutomations, ordersRewarded, recentRows, shopMetadata] = await Promise.all([
    db.creditLedgerEntry.aggregate({
      where: {
        shop,
        direction: "CREDIT",
        transactionType: "CASHBACK_CREDIT",
        createdAt: { gte: thirtyDaysAgo },
      },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    db.automationRule.count({
      where: { shop, enabled: true, archivedAt: null },
    }),
    db.automationExecution.count({
      where: { shop, evaluatedAt: { gte: thirtyDaysAgo }, status: "ISSUED" },
    }),
    db.creditLedgerEntry.findMany({
      where: { shop },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true,
        transactionType: true,
        direction: true,
        amount: true,
        currencyCode: true,
        createdAt: true,
      },
    }),
    getShopMetadata(shop, () =>
      admin.graphql(\`#graphql
        query CreditFlowDashboardShop {
          shop { name currencyCode }
        }
      \`),
    ),
  ]);

  return {
    storeName: shopMetadata.storeName,
    currencyCode: shopMetadata.currencyCode,
    creditAdded: creditAdded._sum.amount?.toString() ?? "0",
    creditAddedCount: creditAdded._count._all,
    activeAutomations,
    ordersRewarded,
    recentTransactions: recentRows.map((entry) => ({
      id: entry.id,
      transactionType: String(entry.transactionType),
      direction: String(entry.direction),
      amount: entry.amount.toString(),
      currencyCode: entry.currencyCode,
      createdAt: entry.createdAt.toISOString(),
    })),
  };
};

function formatMoney(amount: string | number, currencyCode: string | null) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return "—";
  if (!currencyCode) return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currencyCode }).format(value);
  } catch {
    return \`\${currencyCode} \${value.toLocaleString()}\`;
  }
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function humanize(value: string) {
  return value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export default function Dashboard() {
  const data = useLoaderData<typeof loader>();

  return (
    <s-page heading="Overview">
      <main className="pp-overview">
        <style>{\`
          .pp-overview {
            display: grid;
            width: 100%;
            max-width: none;
            gap: 13px;
            margin: 0;
            padding: 4px 0 14px;
            color: #26342b;
            font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          }
          .pp-overview * { box-sizing: border-box; }
          .pp-overview-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            min-height: 45px;
            padding: 0 1px 10px;
            border-bottom: 1px solid #e8ede9;
          }
          .pp-overview-heading { min-width: 0; }
          .pp-overview-eyebrow {
            margin: 0 0 2px;
            color: #87928a;
            font-size: 9px;
            font-weight: 700;
            letter-spacing: .11em;
            text-transform: uppercase;
          }
          .pp-overview-title {
            margin: 0;
            color: #26352b;
            font-size: 19px;
            font-weight: 680;
            letter-spacing: -.035em;
            line-height: 1.2;
          }
          .pp-overview-store {
            overflow: hidden;
            max-width: 38%;
            color: #87928a;
            font-size: 10px;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .pp-overview-stats {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 10px;
          }
          .pp-overview-stat {
            display: grid;
            min-width: 0;
            gap: 5px;
            padding: 12px 14px;
            border: 1px solid #e5ebe6;
            border-radius: 10px;
            background: #fff;
            box-shadow: 0 1px 3px rgba(26, 48, 33, .025);
          }
          .pp-overview-stat-label {
            color: #7c887f;
            font-size: 10px;
            font-weight: 580;
          }
          .pp-overview-stat-value {
            overflow-wrap: anywhere;
            color: #26372c;
            font-size: clamp(19px, 2vw, 25px);
            font-weight: 720;
            letter-spacing: -.045em;
            line-height: 1.1;
            font-variant-numeric: tabular-nums;
          }
          .pp-overview-stat-note {
            color: #939c95;
            font-size: 9px;
            line-height: 1.35;
          }
          .pp-overview-activity {
            overflow: hidden;
            min-width: 0;
            border: 1px solid #e5ebe6;
            border-radius: 10px;
            background: #fff;
            box-shadow: 0 1px 3px rgba(26, 48, 33, .025);
          }
          .pp-overview-activity-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            min-height: 42px;
            padding: 10px 14px;
            border-bottom: 1px solid #edf1ed;
          }
          .pp-overview-activity-title {
            margin: 0;
            color: #35443a;
            font-size: 12px;
            font-weight: 680;
          }
          .pp-overview-activity-meta {
            color: #909a92;
            font-size: 9px;
            white-space: nowrap;
          }
          .pp-overview-table-wrap { width: 100%; overflow-x: auto; }
          .pp-overview-table {
            width: 100%;
            border-collapse: collapse;
            font-size: 10px;
          }
          .pp-overview-table th,
          .pp-overview-table td {
            padding: 9px 14px;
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
          .pp-overview-table td:last-child { text-align: right; font-weight: 680; }
          .pp-overview-credit { color: #347451 !important; }
          .pp-overview-debit { color: #7e6d67 !important; }
          .pp-overview-empty {
            display: grid;
            min-height: 112px;
            place-items: center;
            padding: 20px;
            color: #87928a;
            font-size: 10px;
            line-height: 1.5;
            text-align: center;
          }
          .pp-overview-footnote {
            margin: 0;
            color: #969f98;
            font-size: 9px;
            line-height: 1.45;
          }
          @media (max-width: 680px) {
            .pp-overview { gap: 10px; padding-top: 2px; }
            .pp-overview-head { align-items: flex-start; }
            .pp-overview-title { font-size: 17px; }
            .pp-overview-store { max-width: 48%; padding-top: 4px; text-align: right; }
            .pp-overview-stats { gap: 7px; }
            .pp-overview-stat { gap: 4px; padding: 10px; border-radius: 9px; }
            .pp-overview-stat-value { font-size: clamp(16px, 4vw, 21px); }
            .pp-overview-stat-label { font-size: 9px; }
            .pp-overview-stat-note { font-size: 8px; }
            .pp-overview-table th, .pp-overview-table td { padding: 9px 10px; }
          }
          @media (max-width: 420px) {
            .pp-overview-stats { grid-template-columns: 1fr; }
            .pp-overview-stat { grid-template-columns: minmax(0, 1fr) auto; align-items: center; }
            .pp-overview-stat-value { grid-row: span 2; grid-column: 2; }
            .pp-overview-stat-note { grid-column: 1; }
          }
          @media (prefers-reduced-motion: reduce) {
            .pp-overview * { scroll-behavior: auto !important; transition: none !important; }
          }
        \`}</style>

        <header className="pp-overview-head">
          <div className="pp-overview-heading">
            <p className="pp-overview-eyebrow">Store overview</p>
            <h1 className="pp-overview-title">Overview</h1>
          </div>
          <span className="pp-overview-store" title={data.storeName}>{data.storeName}</span>
        </header>

        <section className="pp-overview-stats" aria-label="Store performance for the last 30 days">
          <article className="pp-overview-stat">
            <span className="pp-overview-stat-label">Credit issued</span>
            <strong className="pp-overview-stat-value">{formatMoney(data.creditAdded, data.currencyCode)}</strong>
            <span className="pp-overview-stat-note">{data.creditAddedCount.toLocaleString()} reward grants · last 30 days</span>
          </article>
          <article className="pp-overview-stat">
            <span className="pp-overview-stat-label">Active rewards</span>
            <strong className="pp-overview-stat-value">{data.activeAutomations.toLocaleString()}</strong>
            <span className="pp-overview-stat-note">Currently running in your store</span>
          </article>
          <article className="pp-overview-stat">
            <span className="pp-overview-stat-label">Orders rewarded</span>
            <strong className="pp-overview-stat-value">{data.ordersRewarded.toLocaleString()}</strong>
            <span className="pp-overview-stat-note">Last 30 days</span>
          </article>
        </section>

        <section className="pp-overview-activity" aria-labelledby="pp-overview-activity-title">
          <div className="pp-overview-activity-head">
            <h2 className="pp-overview-activity-title" id="pp-overview-activity-title">Recent activity</h2>
            <span className="pp-overview-activity-meta">Latest 5 transactions</span>
          </div>
          {data.recentTransactions.length ? (
            <div className="pp-overview-table-wrap">
              <table className="pp-overview-table">
                <thead>
                  <tr><th>Activity</th><th>Date</th><th>Amount</th></tr>
                </thead>
                <tbody>
                  {data.recentTransactions.map((entry) => {
                    const isCredit = entry.direction === "CREDIT";
                    return (
                      <tr key={entry.id}>
                        <td>{humanize(entry.transactionType)}</td>
                        <td>{formatDate(entry.createdAt)}</td>
                        <td className={isCredit ? "pp-overview-credit" : "pp-overview-debit"}>
                          {isCredit ? "+" : "−"}{formatMoney(entry.amount, entry.currencyCode)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="pp-overview-empty">
              Store Credit activity will appear here after your first eligible order.
            </div>
          )}
        </section>

        <p className="pp-overview-footnote">
          Balances are held by Shopify Native Store Credit. This is an activity total, not the available balance held by each customer.
        </p>
      </main>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
