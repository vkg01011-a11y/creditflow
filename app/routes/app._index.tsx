
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";

import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getShopMetadata } from "../services/merchant.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  const thirtyDaysAgo = new Date(
    Date.now() - 30 * 24 * 60 * 60 * 1000,
  );

  const [
    creditAdded,
    refundReversed,
    activeAutomations,
    recentRows,
    shopMetadata,
    ordersEvaluated,
    ordersRewarded,
    failedAutomationCount,
    webhookAttentionCount,
    grantReviewCount,
    reversalReviewCount,
    privacyAttentionCount,
    emailFailureCount,
    billingReviewCount,
  ] = await Promise.all([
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

    db.creditLedgerEntry.aggregate({
      where: {
        shop,
        direction: "DEBIT",
        transactionType: "REWARD_REVERSAL",
        createdAt: { gte: thirtyDaysAgo },
      },
      _sum: { amount: true },
      _count: { _all: true },
    }),

    db.automationRule.count({
      where: { shop, enabled: true, archivedAt: null },
    }),

    db.creditLedgerEntry.findMany({
      where: { shop },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: {
        id: true,
        customerGid: true,
        orderGid: true,
        transactionType: true,
        direction: true,
        amount: true,
        currencyCode: true,
        reason: true,
        createdAt: true,
      },
    }),

    getShopMetadata(shop, () =>
      admin.graphql(`#graphql
        query CreditFlowDashboardShop {
          shop {
            name
            currencyCode
            ianaTimezone
          }
        }
      `),
    ),
    db.automationExecution.count({
      where: { shop, evaluatedAt: { gte: thirtyDaysAgo } },
    }),
    db.automationExecution.count({
      where: { shop, evaluatedAt: { gte: thirtyDaysAgo }, status: "ISSUED" },
    }),
    db.automationExecution.count({
      where: { shop, status: { in: ["REVIEW_REQUIRED", "FAILED"] } },
    }),
    db.webhookEvent.count({
      where: { shop, status: { in: ["FAILED", "REVIEW_REQUIRED"] } },
    }),
    db.creditGrant.count({
      where: { shop, status: { in: ["FAILED", "REVIEW_REQUIRED"] } },
    }),
    db.creditReversal.count({
      where: { shop, status: "REVIEW_REQUIRED" },
    }),
    db.privacyRequest.count({
      where: { shop, status: { in: ["FAILED", "REVIEW_REQUIRED"] } },
    }),
    db.notification.count({
      where: { shop, status: "FAILED" },
    }),
    db.billingUsageEvent.count({
      where: { shop, status: "REVIEW_REQUIRED" },
    }),
  ]);

  const recordsNeedingAttention = failedAutomationCount + webhookAttentionCount +
    grantReviewCount + reversalReviewCount + privacyAttentionCount +
    emailFailureCount + billingReviewCount;

  return {
    storeName: shopMetadata.storeName,
    currencyCode: shopMetadata.currencyCode,

    creditAdded: creditAdded._sum.amount?.toString() ?? "0",
    creditAddedCount: creditAdded._count._all,

    refundReversed: refundReversed._sum.amount?.toString() ?? "0",
    refundReversedCount: refundReversed._count._all,
    ordersEvaluated,
    ordersRewarded,
    recordsNeedingAttention,

    activeAutomations,
    recentTransactions: recentRows.map((entry) => ({
      id: entry.id,
      customerGid: entry.customerGid,
      orderGid: entry.orderGid,
      transactionType: String(entry.transactionType),
      direction: String(entry.direction),
      amount: entry.amount.toString(),
      currencyCode: entry.currencyCode,
      reason: entry.reason,
      createdAt: entry.createdAt.toISOString(),
    })),
  };
};

function formatMoney(amount: string | number, currencyCode: string | null) {
  const value = Number(amount);

  if (!Number.isFinite(value)) return "—";

  if (!currencyCode) {
    return new Intl.NumberFormat(undefined, {
      maximumFractionDigits: 2,
    }).format(value);
  }

  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currencyCode,
    }).format(value);
  } catch {
    return `${currencyCode} ${value.toLocaleString()}`;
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
  return value
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function shortReference(value: string | null) {
  if (!value) return "—";
  const lastPart = value.split("/").pop() ?? value;
  return `…${lastPart.slice(-6)}`;
}

export default function Dashboard() {
  const data = useLoaderData<typeof loader>();

  return (
    <s-page heading="Overview">
      <main className="pp-dashboard-simple">
        <style>{`
          .pp-dashboard-simple{display:grid;gap:18px;padding:8px 0 40px;color:#252b27;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
          .pp-dashboard-simple *{box-sizing:border-box}
          .ppd-welcome{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap}
          .ppd-kicker{margin:0 0 7px;color:#748078;font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase}
          .ppd-welcome h1{margin:0;color:#252d28;font-size:clamp(24px,3vw,32px);font-weight:680;letter-spacing:-.05em;line-height:1.12}
          .ppd-welcome p{margin:7px 0 0;color:#778179;font-size:12px;line-height:1.55}
          .ppd-actions{display:flex;gap:8px;flex-wrap:wrap}
          .ppd-button{display:inline-flex;align-items:center;justify-content:center;min-height:37px;padding:0 13px;border:1px solid #dce4de;border-radius:8px;background:#fff;color:#3b5142;text-decoration:none;font-size:11px;font-weight:650}
          .ppd-button--primary{border-color:#315b45;background:#315b45;color:#fff}
          .ppd-button:hover{filter:brightness(.97)}
          .ppd-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
          .ppd-stat,.ppd-panel{min-width:0;border:1px solid #e5ebe6;border-radius:12px;background:#fff;box-shadow:0 2px 8px rgba(34,51,40,.035)}
          .ppd-stat{padding:16px 17px}
          .ppd-label{color:#748078;font-size:11px;font-weight:560}
          .ppd-value{margin-top:10px;color:#25352b;font-size:clamp(22px,2.4vw,28px);font-weight:690;letter-spacing:-.05em;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
          .ppd-note{margin-top:6px;color:#89938c;font-size:10px;line-height:1.45}
          .ppd-lower{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(240px,.65fr);gap:12px;align-items:start}
          .ppd-panel{overflow:hidden}
          .ppd-panel-head{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:15px 17px;border-bottom:1px solid #edf1ed}
          .ppd-panel-head h2{margin:0;color:#2d3931;font-size:13px;font-weight:670}
          .ppd-panel-head a{color:#426b50;font-size:10px;font-weight:650;text-decoration:none}
          .ppd-table-wrap{overflow-x:auto}
          .ppd-table{width:100%;border-collapse:collapse;font-size:11px}
          .ppd-table th,.ppd-table td{padding:11px 14px;border-bottom:1px solid #f0f3f0;text-align:left;white-space:nowrap}
          .ppd-table th{background:#fbfcfb;color:#89938c;font-size:9px;font-weight:680;letter-spacing:.06em;text-transform:uppercase}
          .ppd-table td{color:#5b675f}
          .ppd-table tr:last-child td{border-bottom:0}
          .ppd-table td:last-child{text-align:right;font-weight:680}
          .ppd-credit{color:#447453!important}.ppd-debit{color:#747e77!important}
          .ppd-empty{padding:30px 18px;color:#859087;font-size:11px;line-height:1.6;text-align:center}
          .ppd-shortcuts{display:grid;gap:0}
          .ppd-shortcut{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 16px;border-bottom:1px solid #eff2ef;color:#34463a;text-decoration:none;font-size:11px;font-weight:640}
          .ppd-shortcut:last-child{border-bottom:0}
          .ppd-shortcut span:last-child{color:#789080;font-size:16px}
          .ppd-shortcut:hover{background:#fafcfa}
          .ppd-footnote{margin:0;color:#8a948c;font-size:10px;line-height:1.55}
          @media(max-width:760px){.ppd-lower{grid-template-columns:1fr}}
          @media(max-width:560px){.pp-dashboard-simple{gap:13px}.ppd-stats{grid-template-columns:1fr 1fr;gap:8px}.ppd-stat{padding:13px}.ppd-actions{width:100%}.ppd-button{flex:1}}
          @media(prefers-reduced-motion:reduce){.pp-dashboard-simple *{scroll-behavior:auto!important;transition:none!important}}
        `}</style>

        <header className="ppd-welcome">
          <div>
            <p className="ppd-kicker">Store overview</p>
            <h1>{data.storeName}</h1>
            <p>Your rewards and store credit activity, all in one place.</p>
          </div>
          <div className="ppd-actions">
            <Link className="ppd-button ppd-button--primary" to="/app/automations">Create reward</Link>
            <Link className="ppd-button" to="/app/promotional-widgets">Set up widgets</Link>
          </div>
        </header>

        <section className="ppd-stats" aria-label="Store overview">
          <article className="ppd-stat">
            <div className="ppd-label">Credit issued</div>
            <div className="ppd-value">{formatMoney(data.creditAdded, data.currencyCode)}</div>
            <div className="ppd-note">{data.creditAddedCount.toLocaleString()} reward grants · last 30 days</div>
          </article>
          <article className="ppd-stat">
            <div className="ppd-label">Active rewards</div>
            <div className="ppd-value">{data.activeAutomations.toLocaleString()}</div>
            <div className="ppd-note">Currently running in your store</div>
          </article>
          <article className="ppd-stat">
            <div className="ppd-label">Orders rewarded</div>
            <div className="ppd-value">{data.ordersRewarded.toLocaleString()}</div>
            <div className="ppd-note">Last 30 days</div>
          </article>
        </section>

        <section className="ppd-lower">
          <article className="ppd-panel">
            <div className="ppd-panel-head">
              <h2>Recent activity</h2>
              <Link to="/app/analytics">View all transactions</Link>
            </div>
            {data.recentTransactions.length ? (
              <div className="ppd-table-wrap">
                <table className="ppd-table">
                  <thead><tr><th>Activity</th><th>Date</th><th>Amount</th></tr></thead>
                  <tbody>
                    {data.recentTransactions.slice(0, 6).map((entry) => {
                      const isCredit = entry.direction === "CREDIT";
                      return (
                        <tr key={entry.id}>
                          <td>{humanize(entry.transactionType)}</td>
                          <td>{formatDate(entry.createdAt)}</td>
                          <td className={isCredit ? "ppd-credit" : "ppd-debit"}>
                            {isCredit ? "+" : "−"}{formatMoney(entry.amount, entry.currencyCode)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="ppd-empty">Your store credit activity will appear here after the first eligible order.</div>
            )}
          </article>

          <aside className="ppd-panel">
            <div className="ppd-panel-head"><h2>Quick links</h2></div>
            <div className="ppd-shortcuts">
              <Link className="ppd-shortcut" to="/app/automations"><span>Manage rewards</span><span>›</span></Link>
              <Link className="ppd-shortcut" to="/app/promotional-widgets"><span>Customer-facing widgets</span><span>›</span></Link>
              <Link className="ppd-shortcut" to="/app/analytics"><span>Store credit transactions</span><span>›</span></Link>
              <Link className="ppd-shortcut" to="/app/settings"><span>App settings</span><span>›</span></Link>
            </div>
          </aside>
        </section>

        <p className="ppd-footnote">Customer balances are held and calculated by Shopify Native Store Credit. Credit issued here is an activity total, not a customer’s available balance.</p>
      </main>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
