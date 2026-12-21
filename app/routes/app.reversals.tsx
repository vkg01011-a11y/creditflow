import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { resolveRefundManually } from "../services/refund-reversal.server";
import { getShopMetadata } from "../services/merchant.server";
import { formatShopDateTime } from "../domain/shop-date-format.mjs";
import { isManuallyResolvableReviewCode, reviewCodeFromMessage } from "../domain/refund-review.mjs";

const STAGING_SERVICE_ID = "srv-dc2k6dd9fdbs73fuf0d0";
const TEST_SHOP = "creditflow-dev-vivek.myshopify.com";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const statusFilters = ["REVERSED", "NO_REVERSAL", "PROCESSING", "REVIEW_REQUIRED"] as const;
  const requestedStatus = new URL(request.url).searchParams.get("status");
  const selectedStatus = statusFilters.find((status) => status === requestedStatus) ?? null;
  const shopMetadata = await getShopMetadata(shop, () => admin.graphql("query PikmoraReversalsShop { shop { name currencyCode ianaTimezone } }"));
  const [items, counts, emailSettings] = await Promise.all([
    db.creditReversal.findMany({
      where: { shop, ...(selectedStatus ? { status: selectedStatus } : {}) },
      orderBy: { createdAt: "desc" }, take: 50,
      select: {
        id: true, refundGid: true, orderGid: true, creditGrantId: true,
        shopifyTransactionGid: true, refundedBaseAmount: true, amount: true,
        currencyCode: true, status: true, errorMessage: true, processedAt: true, createdAt: true,
        creditGrant: { select: { amount: true, reversedAmount: true, shopifyAccountGid: true } },
      },
    }),
    db.creditReversal.groupBy({ by: ["status"], where: { shop }, _count: { _all: true } }),
    db.emailNotificationSettings.findUnique({
      where: { shop },
      select: { emailNotificationsEnabled: true, issuedEmailMode: true, reversalEmailEnabled: true },
    }),
  ]);
  const ids = items.map((item) => item.id);
  const auditRows = ids.length ? await db.auditLog.findMany({
    where: { shop, entityType: "CREDIT_REVERSAL", entityId: { in: ids } },
    orderBy: { createdAt: "desc" }, take: 200,
    select: { entityId: true, action: true, actorType: true, actorId: true, reason: true, metadata: true, createdAt: true },
  }) : [];
  const auditById = new Map<string, typeof auditRows>();
  for (const row of auditRows) {
    if (row.entityId) auditById.set(row.entityId, [...(auditById.get(row.entityId) ?? []), row]);
  }
  return {
    timeZone: shopMetadata.timezone,
    selectedStatus,
    canNotifyManualReversal: Boolean(
      emailSettings?.emailNotificationsEnabled !== false &&
      emailSettings?.reversalEmailEnabled !== false &&
      emailSettings?.issuedEmailMode === "CREDITFLOW_CUSTOM" &&
      process.env.RESEND_API_KEY &&
      process.env.CREDITFLOW_EMAIL_FROM
    ),
    showRefundDiagnostics:
      process.env.RENDER_SERVICE_ID === STAGING_SERVICE_ID && shop === TEST_SHOP,
    items: items.map((item) => {
      const code = reviewCodeFromMessage(item.errorMessage);
      const remaining = Math.max(0, Number(item.creditGrant.amount) - Number(item.creditGrant.reversedAmount ?? 0));
      return {
        ...item,
        refundedBaseAmount: item.refundedBaseAmount.toString(),
        amount: item.amount.toString(),
        grantAmount: item.creditGrant.amount.toString(),
        grantReversedAmount: item.creditGrant.reversedAmount?.toString() ?? "0",
        remainingRewardAmount: remaining.toFixed(3),
        canManualResolve: item.status === "REVIEW_REQUIRED" && item.shopifyTransactionGid === null &&
          isManuallyResolvableReviewCode(code),
        reviewCode: code,
        auditHistory: (auditById.get(item.id) ?? []).map((row) => ({
          action: row.action, actorType: row.actorType, actorId: row.actorId,
          reason: row.reason, metadata: row.metadata, createdAt: row.createdAt.toISOString(),
        })),
        processedAt: item.processedAt?.toISOString() ?? null,
        createdAt: item.createdAt.toISOString(),
      };
    }),
    counts: Object.fromEntries(counts.map((item) => [item.status, item._count._all])),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  const result = await resolveRefundManually({
    db, admin, shop: session.shop, reversalId: field("reversalId"),
    resolutionType: field("resolutionType") as "NO_REVERSAL" | "MANUAL_REVERSAL",
    amount: field("amount"), reason: field("reason"),
    actorId: session.id,
    notifyCustomer: field("notifyCustomer") === "true",
  });
  return { status: result.status, message: result.message };
};

function shortReference(value: string) { return value.split("/").pop()?.slice(-8) ?? value.slice(-8); }
function formatMoney(value: string, currencyCode: string) {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency: currencyCode, maximumFractionDigits: 3 }).format(Number(value)); }
  catch { return currencyCode + " " + Number(value).toLocaleString(); }
}
function formatDate(value: string, timeZone: string) {
  return formatShopDateTime(value, timeZone);
}
function paymentOnlyMessage() {
  return "Shopify has recorded a payment refund but has not provided merchandise refund line items. The payment amount cannot be used to calculate a reward reversal. No Store Credit was automatically debited. Review the order and refund details before choosing a resolution.";
}

export default function ReversalsPage() {
  const { items, counts, timeZone, selectedStatus, canNotifyManualReversal, showRefundDiagnostics } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const submitting = useNavigation().state !== "idle";
  const needsReview = (counts.REVIEW_REQUIRED ?? 0) + (counts.PROCESSING ?? 0);
  const statusCards = [
    { status: "REVERSED", label: "Reversed", count: counts.REVERSED ?? 0 },
    { status: "NO_REVERSAL", label: "No reversal", count: counts.NO_REVERSAL ?? 0 },
    { status: "PROCESSING", label: "In progress", count: counts.PROCESSING ?? 0 },
    { status: "REVIEW_REQUIRED", label: "Needs review", count: counts.REVIEW_REQUIRED ?? 0 },
  ] as const;
  return (
    <s-page heading="Refunds" inlineSize="large">
      <div className="cfr-page">
        <style>{".cfr-intro{color:#68736c;font-size:13px;line-height:1.6;max-width:920px;margin:0}.cfr-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}.cfr-stat{border:1px solid #e3e8e5;border-radius:12px;background:#fff;padding:15px}.cfr-label{color:#78827b;font-size:11px}.cfr-value{font-size:24px;font-weight:700;margin-top:7px;font-variant-numeric:tabular-nums}.cfr-alert{border:1px solid #ecd9b0;background:#fffaf0;border-radius:11px;padding:13px 15px;color:#654d1c;font-size:12px;line-height:1.55}.cfr-action-result{border:1px solid #d5e6da;background:#f4faf5;border-radius:10px;padding:12px 14px;color:#245d39;font-size:13px}.cfr-table-wrap{overflow-x:auto;border:1px solid #e3e8e5;border-radius:12px;background:#fff}.cfr-table{width:100%;min-width:1080px;border-collapse:collapse;font-size:12px}.cfr-table th{text-align:left;color:#78827b;font-size:10px;text-transform:uppercase;letter-spacing:.05em;background:#fafbfa;padding:12px 14px}.cfr-table td{border-top:1px solid #edf0ed;padding:13px 14px;vertical-align:top}.cfr-id{font-weight:650;color:#27352d}.cfr-muted{color:#78827b;margin-top:4px;font-size:11px}.cfr-status{display:inline-flex;padding:5px 8px;border-radius:20px;background:#f0f3f0;font-size:10px;font-weight:650;white-space:nowrap}.cfr-review{background:#fff1d7;color:#805515}.cfr-reversed{background:#e9f4ed;color:#256343}.cfr-empty{border:1px dashed #d9e0db;border-radius:12px;padding:30px;text-align:center;color:#78827b;background:#fff;font-size:13px}.cfr-review-copy{max-width:360px;white-space:normal;line-height:1.55;margin-top:7px;color:#654d1c}.cfr-review-form{display:grid;gap:8px;min-width:250px;max-width:340px;margin-top:10px}.cfr-review-form label{display:grid;gap:4px;color:#465149;font-size:11px;font-weight:600}.cfr-review-form input,.cfr-review-form textarea{width:100%;padding:8px 9px;border:1px solid #cfd8d1;border-radius:7px;font:inherit;font-size:12px}.cfr-review-form textarea{min-height:62px;resize:vertical}.cfr-review-form button{justify-self:start;border:0;border-radius:7px;background:#5b35a6;color:#fff;padding:8px 12px;font:inherit;font-size:12px;font-weight:650;cursor:pointer}.cfr-review-form button:disabled{opacity:.55;cursor:wait}.cfr-audit{margin-top:8px;border-top:1px solid #edf0ed;padding-top:7px;color:#78827b;font-size:10px;line-height:1.5}.cfr-tools{display:flex;justify-content:flex-end;min-height:28px;margin-top:10px}.cfr-diagnostics-link{display:inline-flex;align-items:center;border:1px solid #ded8eb;border-radius:7px;padding:6px 10px;color:#5b35a6;background:#fff;font-size:11px;font-weight:650;text-decoration:none}.cfr-diagnostics-link:hover{background:#fbfaff;border-color:#c8b6e8}.cfr-notify-option{display:flex!important;align-items:flex-start;gap:8px;padding:9px 10px;border:1px solid #e7e2f0;border-radius:8px;background:#fbfaff}.cfr-notify-option input{width:auto!important;margin-top:2px;accent-color:#5b35a6}.cfr-notify-option span{display:grid;gap:3px}.cfr-notify-option strong{color:#3b3150;font-size:11px}.cfr-notify-option small{color:#77717f;font-size:10px;line-height:1.4}.cfr-stat-link{display:block;min-width:0;border:1px solid #e3e8e5;border-radius:12px;background:#fff;padding:15px;color:inherit;text-decoration:none;transition:border-color .15s ease,background .15s ease,box-shadow .15s ease}.cfr-stat-link:hover{border-color:#b9a8da;background:#fcfbff}.cfr-stat-link:focus-visible{outline:3px solid #bba8e3;outline-offset:2px}.cfr-stat-link[aria-current=page]{border-color:#7952b8;background:#fbf9ff;box-shadow:0 0 0 1px #7952b8 inset}.cfr-stat-link .cfr-value{color:#5b35a6}.cfr-review-heading{font-size:12px;font-weight:700;color:#3b3150}.cfr-review-guidance{font-size:10px;line-height:1.45;color:#6e6877}.cfr-clear-filter{color:#5b35a6;font-weight:650;text-decoration:none;margin-left:8px}.cfr-clear-filter:hover{text-decoration:underline}@media(max-width:850px){.cfr-stats{grid-template-columns:repeat(2,minmax(0,1fr))}}"}
        </style>
        <div className="cfr-tools">
          {showRefundDiagnostics ? <a className="cfr-diagnostics-link" href="/app/refund-reconciliation-diagnostics">Refund diagnostics</a> : null}
        </div>
        <p className="cfr-intro">
          Refund reversals track cashback debits against Shopify&apos;s native Store Credit account. Eligible merchandise refunds use the immutable reward settings saved when the credit was issued. Payment-only, shipping-only and incomplete refunds are held for review instead of automatically reducing Store Credit.
        </p>
        <section className="cfr-stats" aria-label="Filter refunds by status">
          {statusCards.map((card) => (
            <Link
              key={card.status}
              className="cfr-stat-link"
              to={selectedStatus === card.status ? "/app/reversals" : `/app/reversals?status=${card.status}`}
              aria-current={selectedStatus === card.status ? "page" : undefined}
            >
              <div className="cfr-label">{card.label}</div>
              <div className="cfr-value">{card.count}</div>
            </Link>
          ))}
        </section>
        {selectedStatus ? <div className="cfr-muted">Showing {selectedStatus.replaceAll("_", " ").toLowerCase()} refunds<Link className="cfr-clear-filter" to="/app/reversals">Show all</Link></div> : null}
        {needsReview > 0 ? <div className="cfr-alert"><strong>{needsReview} refund reversal(s) need review.</strong>{" "}Pikmora Perks does not automatically retry an uncertain debit. Review Shopify Store Credit history before any manual resolution.</div> : null}
        {actionData ? <div className="cfr-action-result" role="status">{actionData.message}</div> : null}
        {items.length === 0 ? <div className="cfr-empty">{selectedStatus ? `No refunds with status ${selectedStatus.replaceAll("_", " ").toLowerCase()}.` : "No refund reversals have been recorded yet."}{selectedStatus ? <Link className="cfr-clear-filter" to="/app/reversals">Show all refunds</Link> : null}</div> : (
          <div className="cfr-table-wrap"><table className="cfr-table">
            <thead><tr>
              <th>Refund</th><th>Order</th><th>Reward reference</th><th>Shopify debit transaction</th>
              <th>Refunded reward basis</th><th>Credit debit</th><th>Status and review details</th><th>Merchant resolution</th><th>Created</th>
            </tr></thead>
            <tbody>{items.map((item) => <tr key={item.id}>
              <td><span className="cfr-id">…{shortReference(item.refundGid)}</span></td>
              <td><span className="cfr-id" title={item.orderGid}>…{shortReference(item.orderGid)}</span></td>
              <td><span className="cfr-id" title={item.creditGrantId}>…{shortReference(item.creditGrantId)}</span><div className="cfr-muted">Original reward {formatMoney(item.grantAmount, item.currencyCode)}</div></td>
              <td>{item.shopifyTransactionGid ? <span className="cfr-id" title={item.shopifyTransactionGid}>…{shortReference(item.shopifyTransactionGid)}</span> : <span className="cfr-muted">Not recorded</span>}</td>
              <td>{formatMoney(item.refundedBaseAmount, item.currencyCode)}</td><td>{formatMoney(item.amount, item.currencyCode)}</td>
              <td>
                <span className={"cfr-status " + (item.status === "REVIEW_REQUIRED" || item.status === "PROCESSING" ? "cfr-review" : item.status === "REVERSED" ? "cfr-reversed" : "")}>{item.status.replaceAll("_", " ")}</span>
                {item.reviewCode === "PAYMENT_ONLY_REFUND_NO_LINE_ITEMS" ? <div className="cfr-review-copy">{paymentOnlyMessage()}</div> : item.errorMessage ? <div className="cfr-muted">{item.errorMessage}</div> : null}
                {item.auditHistory.length > 0 ? <div className="cfr-audit">{item.auditHistory.map((entry, index) => <div key={entry.action + entry.createdAt + index}><strong>{entry.action.replaceAll("_", " ")}</strong>{entry.reason ? ": " + entry.reason : ""}{" · "}{formatDate(entry.createdAt, timeZone)}{entry.actorId ? " · " + entry.actorId : ""}</div>)}</div> : null}
              </td>
              <td>{item.canManualResolve ? <div>
                <div className="cfr-review-heading">Review and resolve this refund</div>
                <div className="cfr-review-guidance">Check the refund in Shopify first. Choose no reversal only when no cashback debit is due; use manual reversal only when you have verified the exact reward amount to debit.</div>
                <div className="cfr-muted">Remaining unreversed reward: {formatMoney(item.remainingRewardAmount, item.currencyCode)}</div>
                <Form method="post" className="cfr-review-form">
                  <input type="hidden" name="reversalId" value={item.id}/><input type="hidden" name="resolutionType" value="NO_REVERSAL"/>
                  <label>Reason for no reversal<textarea name="reason" minLength={8} required placeholder="Explain why no reward credit should be reversed."/></label>
                  <button type="submit" disabled={submitting}>Confirm no reversal</button>
                </Form>
                <Form method="post" className="cfr-review-form">
                  <input type="hidden" name="reversalId" value={item.id}/><input type="hidden" name="resolutionType" value="MANUAL_REVERSAL"/>
                  <label>Exact reversal amount ({item.currencyCode})<input name="amount" type="number" min="0" step="any" max={item.remainingRewardAmount} required placeholder="Enter exact amount"/></label>
                  <label>Merchant reason<textarea name="reason" minLength={8} required placeholder="Explain the reviewed merchandise/refund basis."/></label>
                  <div className="cfr-notify-option">
                    <input
                      id={"notify-customer-" + item.id}
                      type="checkbox"
                      name="notifyCustomer"
                      value="true"
                      aria-labelledby={"notify-customer-label-" + item.id}
                      aria-describedby={"notify-customer-help-" + item.id}
                      disabled={!canNotifyManualReversal}
                    />
                    <span>
                      <strong id={"notify-customer-label-" + item.id}>Notify customer</strong>
                      <small id={"notify-customer-help-" + item.id}>Send a refund-adjustment email after Shopify confirms this manual reversal.</small>
                    </span>
                  </div>
                  {!canNotifyManualReversal ? <div className="cfr-muted">To enable this option, turn on Refund adjustment in Reward Emails and select Custom email mode.</div> : null}
                  <button type="submit" disabled={submitting}>Apply manual reversal</button>
                </Form>
              </div> : item.status === "REVIEW_REQUIRED" ? <span className="cfr-muted">No manual action is available until this record is independently classified and safe to resolve.</span> : <span className="cfr-muted">—</span>}</td>
              <td>{formatDate(item.createdAt, timeZone)}</td>
            </tr>)}</tbody>
          </table></div>
        )}
      </div>
    </s-page>
  );
}
export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
