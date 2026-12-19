
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getWorkerHeartbeatState } from "../domain/worker-health.mjs";
import { getShopMetadata } from "../services/merchant.server";
import { formatShopDateTime } from "../domain/shop-date-format.mjs";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  const [shopMetadata, webhookGroups, privacyGroups, webhookRows, privacyRows, workerRuns, notificationGroups, notificationRows, billingUsageGroups, billingUsageRows] =
    await Promise.all([
      getShopMetadata(shop, () => admin.graphql("query PikmoraOperationsShop { shop { name currencyCode ianaTimezone } }")),
      db.webhookEvent.groupBy({
        by: ["topic", "status"],
        where: { shop },
        _count: { _all: true },
      }),
      db.privacyRequest.groupBy({
        by: ["type", "status"],
        where: { shop },
        _count: { _all: true },
      }),
      db.webhookEvent.findMany({
        where: {
          shop,
          status: { in: ["RECEIVED", "PROCESSING", "FAILED", "REVIEW_REQUIRED"] },
        },
        orderBy: { receivedAt: "desc" },
        take: 30,
        select: {
          id: true,
          webhookId: true,
          topic: true,
          status: true,
          attemptCount: true,
          lastError: true,
          receivedAt: true,
          nextAttemptAt: true,
        },
      }),
      db.privacyRequest.findMany({
        where: {
          shop,
          status: { in: ["RECEIVED", "PROCESSING", "RETRY_PENDING", "FAILED", "REVIEW_REQUIRED"] },
        },
        orderBy: { receivedAt: "desc" },
        take: 20,
        select: {
          id: true,
          webhookId: true,
          type: true,
          status: true,
          attemptCount: true,
          lastError: true,
          receivedAt: true,
          nextAttemptAt: true,
        },
      }),
      db.workerRun.findMany({
        orderBy: { startedAt: "desc" },
        take: 10,
        select: {
          id: true,
          status: true,
          startedAt: true,
          completedAt: true,
        },
      }),
      db.notification.groupBy({
        by: ["type", "status"],
        where: { shop },
        _count: { _all: true },
      }),
      db.notification.findMany({
        where: {
          shop,
          status: { in: [
            "QUEUED", "PROCESSING", "ACCEPTED", "DELIVERED", "BOUNCED", "SUPPRESSED", "FAILED",
          ] },
        },
        orderBy: { createdAt: "desc" },
        take: 30,
        select: {
          id: true,
          type: true,
          status: true,
          attemptCount: true,
          lastError: true,
          createdAt: true,
          scheduledAt: true,
          sentAt: true,
          providerStatusAt: true,
          providerMessageId: true,
        },
      }),
      db.billingUsageEvent.groupBy({
        by: ["status"],
        where: { shop },
        _count: { _all: true },
      }),
      db.billingUsageEvent.findMany({
        where: {
          shop,
          status: { in: ["QUEUED", "PROCESSING", "REVIEW_REQUIRED"] },
        },
        orderBy: { occurredAt: "desc" },
        take: 30,
        select: {
          id: true,
          planAtOccurrence: true,
          status: true,
          attemptCount: true,
          lastError: true,
          occurredAt: true,
          nextAttemptAt: true,
        },
      }),
    ]);

  const actionRequiredWebhooks = webhookGroups
    .filter((item) => item.status === "FAILED" || item.status === "REVIEW_REQUIRED")
    .reduce((sum, item) => sum + item._count._all, 0);
  const actionRequiredPrivacy = privacyGroups
    .filter((item) => item.status === "FAILED" || item.status === "REVIEW_REQUIRED")
    .reduce((sum, item) => sum + item._count._all, 0);
  const actionRequiredNotifications = notificationGroups
    .filter((item) => item.status === "FAILED" || item.status === "BOUNCED")
    .reduce((sum, item) => sum + item._count._all, 0);
  const actionRequiredBillingUsage = billingUsageGroups
    .filter((item) => item.status === "REVIEW_REQUIRED")
    .reduce((sum, item) => sum + item._count._all, 0);


  const latestWorkerRun = workerRuns[0] ?? null;
  const workerHeartbeatState = getWorkerHeartbeatState(latestWorkerRun);

  return {
    timeZone: shopMetadata.timezone,
    webhookGroups: webhookGroups.map((item) => ({
      topic: item.topic,
      status: item.status,
      count: item._count._all,
    })),
    privacyGroups: privacyGroups.map((item) => ({
      type: item.type,
      status: item.status,
      count: item._count._all,
    })),
    notificationGroups: notificationGroups.map((item) => ({
      type: item.type,
      status: item.status,
      count: item._count._all,
    })),
    billingUsageGroups: billingUsageGroups.map((item) => ({
      status: item.status,
      count: item._count._all,
    })),
    billingUsageRows: billingUsageRows.map((item) => ({
      ...item,
      occurredAt: item.occurredAt.toISOString(),
      nextAttemptAt: item.nextAttemptAt?.toISOString() ?? null,
    })),
    notificationRows: notificationRows.map((item) => ({
      ...item,
      createdAt: item.createdAt.toISOString(),
      scheduledAt: item.scheduledAt?.toISOString() ?? null,
      sentAt: item.sentAt?.toISOString() ?? null,
      providerStatusAt: item.providerStatusAt?.toISOString() ?? null,
    })),
    webhookRows: webhookRows.map((item) => ({
      ...item,
      receivedAt: item.receivedAt.toISOString(),
      nextAttemptAt: item.nextAttemptAt?.toISOString() ?? null,
    })),
    privacyRows: privacyRows.map((item) => ({
      ...item,
      receivedAt: item.receivedAt.toISOString(),
      nextAttemptAt: item.nextAttemptAt?.toISOString() ?? null,
    })),
    totals: {
      webhookTotal: webhookGroups.reduce((sum, item) => sum + item._count._all, 0),
      privacyTotal: privacyGroups.reduce((sum, item) => sum + item._count._all, 0),
      notificationTotal: notificationGroups.reduce((sum, item) => sum + item._count._all, 0),
      webhookActionRequired: actionRequiredWebhooks,
      privacyActionRequired: actionRequiredPrivacy,
      notificationActionRequired: actionRequiredNotifications,
      billingUsageTotal: billingUsageGroups.reduce((sum, item) => sum + item._count._all, 0),
      billingUsageActionRequired: actionRequiredBillingUsage,
    },
    workerHeartbeatState,
    workerLastSeenAt: latestWorkerRun
      ? (latestWorkerRun.completedAt ?? latestWorkerRun.startedAt).toISOString()
      : null,
    workerRuns: workerRuns.map((item) => ({
      id: item.id,
      status: item.status,
      startedAt: item.startedAt.toISOString(),
      completedAt: item.completedAt?.toISOString() ?? null,
    })),
    workerSecretConfigured:
      Boolean(process.env.CREDITFLOW_WORKER_SECRET) &&
      (process.env.CREDITFLOW_WORKER_SECRET?.length ?? 0) >= 32,
  };
};

function humanize(value: string) {
  return value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatDate(value: string, timeZone: string) {
  return formatShopDateTime(value, timeZone);
}
function shortId(value: string) {
  return value.length > 18 ? value.slice(0, 8) + "…" + value.slice(-6) : value;
}

function statusClass(status: string) {
  if (["FAILED", "REVIEW_REQUIRED", "STALE", "NOT_SEEN"].includes(status)) return "cfo-status cfo-status--warning";
  if (["PROCESSED", "COMPLETED", "ONLINE", "SENT", "SKIPPED"].includes(status)) return "cfo-status cfo-status--success";
  return "cfo-status";
}

export default function OperationsPage() {
  const data = useLoaderData<typeof loader>();

  return (
    <s-page heading="Store health">
      <div className="cfo-page">
        <style>{".cfo-page{display:grid;gap:18px;padding:8px 0 36px;color:#202a26}.cfo-intro{color:#68736c;font-size:13px;line-height:1.6;margin:0;max-width:850px}.cfo-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}.cfo-card{background:#fff;border:1px solid #e3e8e5;border-radius:12px;padding:15px;min-width:0}.cfo-label{color:#78827b;font-size:11px}.cfo-value{font-size:25px;font-weight:700;margin-top:7px;font-variant-numeric:tabular-nums}.cfo-panel{background:#fff;border:1px solid #e3e8e5;border-radius:12px;overflow:hidden}.cfo-panel-head{padding:15px 17px;border-bottom:1px solid #edf0ed}.cfo-panel-title{font-size:14px;font-weight:700}.cfo-panel-sub{color:#78827b;font-size:11px;margin-top:4px}.cfo-pills{display:flex;flex-wrap:wrap;gap:8px;padding:13px 16px}.cfo-pill{border:1px solid #e5e9e6;border-radius:9px;padding:8px 10px;font-size:11px;background:#fafbfa}.cfo-pill strong{font-size:13px;margin-left:6px}.cfo-scroll{overflow-x:auto}.cfo-table{width:100%;min-width:760px;border-collapse:collapse;font-size:12px}.cfo-table th{text-align:left;background:#fafbfa;color:#78827b;text-transform:uppercase;letter-spacing:.05em;font-size:10px;padding:11px 14px}.cfo-table td{padding:12px 14px;border-top:1px solid #edf0ed;vertical-align:top}.cfo-status{display:inline-flex;border-radius:20px;padding:5px 8px;background:#eef2ef;color:#4d5e53;font-size:10px;font-weight:650;white-space:nowrap}.cfo-status--warning{background:#fff2d9;color:#7b5315}.cfo-status--success{background:#e8f3ec;color:#276342}.cfo-muted{color:#78827b;font-size:11px;margin-top:4px;line-height:1.5}.cfo-error{color:#8a4e32;font-size:11px;line-height:1.5;max-width:390px}.cfo-empty{padding:24px;text-align:center;color:#78827b;font-size:12px}.cfo-notice{border:1px solid #ecdcb8;background:#fffaf0;color:#674f20;border-radius:11px;padding:13px 15px;font-size:12px;line-height:1.6}.cfo-config{border:1px solid #e3e8e5;border-radius:11px;background:#fff;padding:14px 16px;font-size:12px;line-height:1.6}.cfo-link{color:#32513e;font-weight:650}@media(max-width:850px){.cfo-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}"}
        </style>
        <p className="cfo-intro">
          Monitor durable webhook and privacy queues for this Shopify store.
          Failed or ambiguous financial operations are intentionally surfaced
          for reconciliation rather than repeated automatically.
        </p>

        <section className="cfo-grid">
          <article className="cfo-card">
            <div className="cfo-label">Webhook events</div>
            <div className="cfo-value">{data.totals.webhookTotal}</div>
          </article>
          <article className="cfo-card">
            <div className="cfo-label">Webhook action required</div>
            <div className="cfo-value">{data.totals.webhookActionRequired}</div>
          </article>
          <article className="cfo-card">
            <div className="cfo-label">Privacy requests</div>
            <div className="cfo-value">{data.totals.privacyTotal}</div>
          </article>
          <article className="cfo-card">
            <div className="cfo-label">Privacy action required</div>
            <div className="cfo-value">{data.totals.privacyActionRequired}</div>
          </article>
          <article className="cfo-card">
            <div className="cfo-label">Customer emails</div>
            <div className="cfo-value">{data.totals.notificationTotal}</div>
          </article>
          <article className="cfo-card">
            <div className="cfo-label">Email delivery failed</div>
            <div className="cfo-value">{data.totals.notificationActionRequired}</div>
          </article>
          <article className="cfo-card">
            <div className="cfo-label">Billing usage events</div>
            <div className="cfo-value">{data.totals.billingUsageTotal}</div>
          </article>
          <article className="cfo-card">
            <div className="cfo-label">Billing review required</div>
            <div className="cfo-value">{data.totals.billingUsageActionRequired}</div>
          </article>
        </section>

        <section className="cfo-config">
          <strong>Worker secret:</strong>{" "}
          <span className={statusClass(data.workerSecretConfigured ? "COMPLETED" : "REVIEW_REQUIRED")}>
            {data.workerSecretConfigured ? "Configured" : "Missing or too short"}
          </span>
          <div className="cfo-muted">
            The secret is checked server-side and is never displayed here.
          </div>
        </section>

        <section className="cfo-config">
          <strong>Worker heartbeat:</strong>{" "}
          <span className={statusClass(data.workerHeartbeatState)}>
            {humanize(data.workerHeartbeatState)}
          </span>
          <div className="cfo-muted">
            {data.workerLastSeenAt
              ? `Last authenticated worker activity: ${formatDate(data.workerLastSeenAt, data.timeZone)}`
              : "No authenticated worker invocation has been recorded yet."}
            {" "}The heartbeat becomes stale after three minutes without a new run.
          </div>
        </section>

        <section className="cfo-panel">
          <div className="cfo-panel-head">
            <div className="cfo-panel-title">Shopify usage billing</div>
            <div className="cfo-panel-sub">Per-order events sent to Shopify App Pricing · <a className="cfo-link" href="/app/billing">View plan and usage</a></div>
          </div>
          {data.totals.billingUsageActionRequired > 0 ? (
            <div className="cfo-notice">
              Review these events in Shopify Dev Dashboard → App Billing Events before taking action. Pikmora Perks does not automatically resend an event that needs review.
            </div>
          ) : null}
          {data.billingUsageGroups.length === 0 ? (
            <div className="cfo-empty">No usage events recorded for this store.</div>
          ) : (
            <div className="cfo-pills">
              {data.billingUsageGroups.map((item) => (
                <div className="cfo-pill" key={item.status}>
                  {humanize(item.status)}<strong>{item.count}</strong>
                </div>
              ))}
            </div>
          )}
          {data.billingUsageRows.length === 0 ? (
            <div className="cfo-empty">No usage events are waiting or need review.</div>
          ) : (
            <div className="cfo-scroll">
              <table className="cfo-table">
                <thead><tr><th>Plan at evaluation</th><th>Status</th><th>Attempts</th><th>Order evaluated</th><th>Next attempt / Detail</th></tr></thead>
                <tbody>
                  {data.billingUsageRows.map((item) => (
                    <tr key={item.id}>
                      <td>{humanize(item.planAtOccurrence)}</td>
                      <td><span className={statusClass(item.status)}>{humanize(item.status)}</span></td>
                      <td>{item.attemptCount}</td>
                      <td>{formatDate(item.occurredAt, data.timeZone)}</td>
                      <td>
                        {item.nextAttemptAt ? <div>{formatDate(item.nextAttemptAt, data.timeZone)}</div> : null}
                        {item.lastError ? <div className="cfo-error">{item.lastError}</div> : null}
                        {!item.nextAttemptAt && !item.lastError ? "—" : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="cfo-muted" style={{ padding: "0 16px 14px" }}>
            Order and customer identifiers are intentionally hidden. An accepted App Event still needs confirmation in Shopify billing logs.
          </div>
        </section>

        <section className="cfo-panel">
          <div className="cfo-panel-head">
            <div className="cfo-panel-title">Recent worker invocations</div>
            <div className="cfo-panel-sub">Platform-level scheduler heartbeat; no merchant payloads are shown</div>
          </div>
          {data.workerRuns.length === 0 ? (
            <div className="cfo-empty">No worker runs recorded yet.</div>
          ) : (
            <div className="cfo-scroll">
              <table className="cfo-table">
                <thead><tr><th>Started</th><th>Completed</th><th>Result</th></tr></thead>
                <tbody>
                  {data.workerRuns.map((item) => (
                    <tr key={item.id}>
                      <td>{formatDate(item.startedAt, data.timeZone)}</td>
                      <td>{item.completedAt ? formatDate(item.completedAt, data.timeZone) : "Still running"}</td>
                      <td><span className={statusClass(item.status)}>{humanize(item.status)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="cfo-panel">
          <div className="cfo-panel-head">
            <div className="cfo-panel-title">Customer email queue</div>
            <div className="cfo-panel-sub">Transactional issue, expiry and confirmed reversal messages</div>
          </div>
          {data.notificationGroups.length === 0 ? (
            <div className="cfo-empty">No customer email notifications recorded yet.</div>
          ) : (
            <div className="cfo-pills">
              {data.notificationGroups.map((item) => (
                <div className="cfo-pill" key={item.type + item.status}>
                  {humanize(item.type)} · {humanize(item.status)}
                  <strong>{item.count}</strong>
                </div>
              ))}
            </div>
          )}
          {data.notificationRows.length === 0 ? (
            <div className="cfo-empty">No customer email events recorded.</div>
          ) : (
            <div className="cfo-scroll">
              <table className="cfo-table">
                <thead><tr><th>Type</th><th>Status</th><th>Attempts</th><th>Created</th><th>Provider update</th><th>Next attempt / Error</th></tr></thead>
                <tbody>
                  {data.notificationRows.map((item) => (
                    <tr key={item.id}>
                      <td>{humanize(item.type)}</td>
                      <td><span className={statusClass(item.status)}>{humanize(item.status)}</span></td>
                      <td>{item.attemptCount}</td>
                      <td>{formatDate(item.createdAt, data.timeZone)}</td>
                      <td>{item.providerStatusAt ? formatDate(item.providerStatusAt, data.timeZone) : item.sentAt ? formatDate(item.sentAt, data.timeZone) : "—"}</td>
                      <td>
                        {item.scheduledAt ? <div>{formatDate(item.scheduledAt, data.timeZone)}</div> : null}
                        {item.lastError ? <div className="cfo-error">{item.lastError}</div> : null}
                        {!item.scheduledAt && !item.lastError ? "—" : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="cfo-panel">
          <div className="cfo-panel-head">
            <div className="cfo-panel-title">Webhook queue by topic and status</div>
            <div className="cfo-panel-sub">Counts for this store only</div>
          </div>
          {data.webhookGroups.length === 0 ? (
            <div className="cfo-empty">No webhook events recorded yet.</div>
          ) : (
            <div className="cfo-pills">
              {data.webhookGroups.map((item) => (
                <div className="cfo-pill" key={item.topic + item.status}>
                  {humanize(item.topic)} · {humanize(item.status)}
                  <strong>{item.count}</strong>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="cfo-panel">
          <div className="cfo-panel-head">
            <div className="cfo-panel-title">Webhook events requiring attention or waiting</div>
            <div className="cfo-panel-sub">Most recent 30 non-completed events</div>
          </div>
          {data.webhookRows.length === 0 ? (
            <div className="cfo-empty">No pending or failed webhook events.</div>
          ) : (
            <div className="cfo-scroll">
              <table className="cfo-table">
                <thead><tr><th>Topic</th><th>Webhook</th><th>Status</th><th>Attempts</th><th>Received</th><th>Next attempt / Error</th></tr></thead>
                <tbody>
                  {data.webhookRows.map((item) => (
                    <tr key={item.id}>
                      <td>{humanize(item.topic)}</td>
                      <td>{shortId(item.webhookId)}</td>
                      <td><span className={statusClass(item.status)}>{humanize(item.status)}</span></td>
                      <td>{item.attemptCount}</td>
                      <td>{formatDate(item.receivedAt, data.timeZone)}</td>
                      <td>
                        {item.nextAttemptAt ? <div>{formatDate(item.nextAttemptAt, data.timeZone)}</div> : null}
                        {item.lastError ? <div className="cfo-error">{item.lastError}</div> : null}
                        {!item.nextAttemptAt && !item.lastError ? "—" : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="cfo-panel">
          <div className="cfo-panel-head">
            <div className="cfo-panel-title">Privacy queue by type and status</div>
            <div className="cfo-panel-sub">Counts for this store only</div>
          </div>
          {data.privacyGroups.length === 0 ? (
            <div className="cfo-empty">No privacy requests recorded yet.</div>
          ) : (
            <div className="cfo-pills">
              {data.privacyGroups.map((item) => (
                <div className="cfo-pill" key={item.type + item.status}>
                  {humanize(item.type)} · {humanize(item.status)}
                  <strong>{item.count}</strong>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="cfo-panel">
          <div className="cfo-panel-head">
            <div className="cfo-panel-title">Privacy requests requiring attention</div>
            <div className="cfo-panel-sub">Customer identifiers are intentionally omitted here</div>
          </div>
          {data.privacyRows.length === 0 ? (
            <div className="cfo-empty">No pending or failed privacy requests.</div>
          ) : (
            <div className="cfo-scroll">
              <table className="cfo-table">
                <thead><tr><th>Type</th><th>Request</th><th>Status</th><th>Attempts</th><th>Received</th><th>Next attempt / Error</th></tr></thead>
                <tbody>
                  {data.privacyRows.map((item) => (
                    <tr key={item.id}>
                      <td>{humanize(item.type)}</td>
                      <td>{shortId(item.webhookId)}</td>
                      <td><span className={statusClass(item.status)}>{humanize(item.status)}</span></td>
                      <td>{item.attemptCount}</td>
                      <td>{formatDate(item.receivedAt, data.timeZone)}</td>
                      <td>
                        {item.nextAttemptAt ? <div>{formatDate(item.nextAttemptAt, data.timeZone)}</div> : null}
                        {item.lastError ? <div className="cfo-error">{item.lastError}</div> : null}
                        {!item.nextAttemptAt && !item.lastError ? "—" : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
