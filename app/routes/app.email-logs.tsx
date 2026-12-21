import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, Link, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getShopMetadata } from "../services/merchant.server";
import { formatShopDateTime } from "../domain/shop-date-format.mjs";

const EMAIL_TYPES = ["CREDIT_ISSUED", "CREDIT_EXPIRING", "CREDIT_REVERSED"] as const;
const STATUS_FILTERS = [
  "QUEUED", "PROCESSING", "ACCEPTED", "SENT", "DELIVERED",
  "BOUNCED", "SUPPRESSED", "SKIPPED", "FAILED",
] as const;
const PAGE_SIZE = 50;

type EmailType = typeof EMAIL_TYPES[number];
type StatusFilter = typeof STATUS_FILTERS[number] | "ALL";
type TypeFilter = EmailType | "ALL";

const TYPE_LABELS: Record<EmailType, string> = {
  CREDIT_ISSUED: "Credit issued",
  CREDIT_EXPIRING: "Expiry reminder",
  CREDIT_REVERSED: "Refund adjustment",
};
const STATUS_LABELS: Record<StatusFilter, string> = {
  ALL: "All statuses",
  QUEUED: "Queued",
  PROCESSING: "Processing",
  ACCEPTED: "Sent",
  SENT: "Sent",
  DELIVERED: "Delivered",
  BOUNCED: "Bounced",
  SUPPRESSED: "Suppressed",
  SKIPPED: "Not sent",
  FAILED: "Failed",
};

function isStatusFilter(value: string | null): value is StatusFilter {
  return value === "ALL" || STATUS_FILTERS.some((status) => status === value);
}
function isTypeFilter(value: string | null): value is TypeFilter {
  return value === "ALL" || EMAIL_TYPES.some((type) => type === value);
}
function statusTone(status: string) {
  if (status === "DELIVERED" || status === "SENT") return "success";
  if (status === "ACCEPTED") return "sent";
  if (status === "BOUNCED" || status === "FAILED") return "warning";
  if (status === "QUEUED" || status === "PROCESSING") return "pending";
  return "muted";
}
function shortCustomerReference(value: string) {
  return value.split("/").pop()?.slice(-8) ?? value.slice(-8);
}

type ShopifyCustomerLookup = {
  data?: {
    nodes?: Array<{
      id?: string;
      email?: string | null;
      firstName?: string | null;
      lastName?: string | null;
    } | null>;
  };
  errors?: Array<{ message?: string }>;
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);
  const rawStatus = url.searchParams.get("status");
  const rawType = url.searchParams.get("type");
  const selectedStatus: StatusFilter = isStatusFilter(rawStatus) ? rawStatus : "ALL";
  const selectedType: TypeFilter = isTypeFilter(rawType) ? rawType : "ALL";
  const requestedCursor = url.searchParams.get("cursor");

  const [shopMetadata, cursorRecord] = await Promise.all([
    getShopMetadata(shop, () => admin.graphql(
      "query PikmoraEmailLogsShop { shop { name currencyCode ianaTimezone } }",
    )),
    requestedCursor
      ? db.notification.findFirst({
          where: {
            id: requestedCursor,
            shop,
            type: { in: selectedType === "ALL" ? [...EMAIL_TYPES] : [selectedType] },
            ...(selectedStatus !== "ALL" ? { status: selectedStatus } : {}),
          },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);

  const where = {
    shop,
    type: { in: selectedType === "ALL" ? [...EMAIL_TYPES] : [selectedType] },
    ...(selectedStatus !== "ALL" ? { status: selectedStatus } : {}),
  };
  const rows = await db.notification.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PAGE_SIZE + 1,
    ...(cursorRecord ? { cursor: { id: cursorRecord.id }, skip: 1 } : {}),
    select: {
      id: true,
      customerGid: true,
      type: true,
      status: true,
      templateKey: true,
      subject: true,
      provider: true,
      providerMessageId: true,
      providerStatusAt: true,
      attemptCount: true,
      lastError: true,
      sentAt: true,
      createdAt: true,
      providerEvents: {
        orderBy: { occurredAt: "desc" },
        take: 5,
        select: { eventType: true, occurredAt: true },
      },
    },
  });
  const hasMore = rows.length > PAGE_SIZE;
  const pageRows = rows.slice(0, PAGE_SIZE);
  const customerIds = [...new Set(pageRows.map((row) => row.customerGid))];
  const recipientByCustomer = new Map<string, {
    email: string | null;
    name: string | null;
  }>();

  if (customerIds.length > 0) {
    try {
      const response = await admin.graphql(
        `#graphql
          query PikmoraRewardEmailLogRecipients($ids: [ID!]!) {
            nodes(ids: $ids) {
              ... on Customer {
                id
                email
                firstName
                lastName
              }
            }
          }
        `,
        { variables: { ids: customerIds } },
      );
      const body = await response.json() as ShopifyCustomerLookup;
      if (!response.ok || (body.errors?.length ?? 0) > 0) {
        throw new Error(body.errors?.map((error) => error.message).filter(Boolean).join("; ") ||
          "Shopify customer details could not be loaded.");
      }
      for (const customer of body.data?.nodes ?? []) {
        if (!customer?.id) continue;
        const name = [customer.firstName, customer.lastName].filter(Boolean).join(" ").trim();
        recipientByCustomer.set(customer.id, {
          email: customer.email ?? null,
          name: name || null,
        });
      }
    } catch (error) {
      console.warn("[CreditFlow] Reward email log recipient lookup failed", {
        shop,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  const items = pageRows.map((row) => {
    const recipient = recipientByCustomer.get(row.customerGid);
    return {
      ...row,
      type: row.type as EmailType,
      status: row.status as StatusFilter,
      recipientEmail: recipient?.email ?? null,
      recipientName: recipient?.name ?? null,
      createdAt: row.createdAt.toISOString(),
      sentAt: row.sentAt?.toISOString() ?? null,
      providerStatusAt: row.providerStatusAt?.toISOString() ?? null,
      providerEvents: row.providerEvents.map((event) => ({
        eventType: event.eventType,
        occurredAt: event.occurredAt.toISOString(),
      })),
    };
  });

  let nextPageUrl: string | null = null;
  if (hasMore && pageRows.length > 0) {
    const params = new URLSearchParams();
    if (selectedStatus !== "ALL") params.set("status", selectedStatus);
    if (selectedType !== "ALL") params.set("type", selectedType);
    params.set("cursor", pageRows[pageRows.length - 1].id);
    nextPageUrl = "/app/email-logs?" + params.toString();
  }

  return {
    items,
    selectedStatus,
    selectedType,
    nextPageUrl,
    timeZone: shopMetadata.timezone,
  };
};

export default function RewardEmailLogsPage() {
  const { items, selectedStatus, selectedType, nextPageUrl, timeZone } =
    useLoaderData<typeof loader>();

  return (
    <s-page heading="Reward Email Logs" inlineSize="large">
      <main className="rel-page">
        <style>{`
          .rel-intro{margin:0;color:#68736c;font-size:13px;line-height:1.6;max-width:900px}
          .rel-nav{display:flex;gap:8px;margin:14px 0 18px;border-bottom:1px solid #e8ece9}
          .rel-nav a{display:inline-flex;padding:10px 12px;color:#69746d;text-decoration:none;font-size:12px;font-weight:650;border-bottom:2px solid transparent}
          .rel-nav a[aria-current=page]{color:#5b35a6;border-color:#5b35a6}
          .rel-note{padding:11px 13px;border:1px solid #e4dcef;background:#fbf9ff;border-radius:9px;color:#61546f;font-size:11px;line-height:1.55;margin:14px 0}
          .rel-filters{display:flex;align-items:end;gap:10px;flex-wrap:wrap;margin:16px 0}
          .rel-filter{display:grid;gap:5px;color:#68736c;font-size:11px;font-weight:650}
          .rel-filter select{min-width:170px;padding:9px 10px;border:1px solid #d8e0da;border-radius:8px;background:#fff;color:#27352d;font:inherit;font-weight:500}
          .rel-filter button{border:0;border-radius:8px;background:#5b35a6;color:#fff;padding:10px 14px;font:inherit;font-size:11px;font-weight:700;cursor:pointer}
          .rel-table-wrap{overflow-x:auto;border:1px solid #e3e8e5;border-radius:12px;background:#fff}
          .rel-table{width:100%;min-width:900px;border-collapse:collapse;font-size:12px}
          .rel-table th{text-align:left;color:#78827b;font-size:10px;text-transform:uppercase;letter-spacing:.05em;background:#fafbfa;padding:12px 14px}
          .rel-table td{border-top:1px solid #edf0ed;padding:13px 14px;vertical-align:top}
          .rel-primary{font-weight:650;color:#27352d}
          .rel-muted{color:#78827b;margin-top:4px;font-size:10px;line-height:1.45;overflow-wrap:anywhere}
          .rel-pill{display:inline-flex;padding:5px 8px;border-radius:20px;font-size:10px;font-weight:700;white-space:nowrap;background:#f0f3f0;color:#5c665f}
          .rel-pill--success{background:#e8f4ec;color:#24633f}
          .rel-pill--sent{background:#eee9fa;color:#5b35a6}
          .rel-pill--warning{background:#fff1d7;color:#805515}
          .rel-pill--pending{background:#eef2f5;color:#526477}
          .rel-events{margin-top:6px}
          .rel-events summary{color:#5b35a6;font-size:10px;font-weight:650;cursor:pointer}
          .rel-event{margin-top:4px;color:#78827b;font-size:10px}
          .rel-error{max-width:280px;color:#805515;font-size:10px;line-height:1.45;overflow-wrap:anywhere}
          .rel-empty{padding:34px 18px;text-align:center;border:1px dashed #d9e0db;border-radius:12px;background:#fff;color:#78827b;font-size:13px}
          .rel-pager{display:flex;justify-content:flex-end;margin-top:14px}
          .rel-pager a{padding:9px 13px;border:1px solid #dcd4eb;border-radius:8px;color:#5b35a6;background:#fff;text-decoration:none;font-size:11px;font-weight:700}
          @media(max-width:700px){.rel-filters{align-items:stretch}.rel-filter,.rel-filter select{width:100%}}
        `}</style>
        <p className="rel-intro">
          Review customer reward emails sent by Pikmora Perks, including their delivery status, send time and provider events.
        </p>
        <nav className="rel-nav" aria-label="Reward email pages">
          <Link to="/app/notifications">Email settings</Link>
          <Link to="/app/email-logs" aria-current="page">Reward Email Logs</Link>
        </nav>
        <div className="rel-note">
          This log tracks custom reward emails sent through Pikmora Perks. Shopify&apos;s native store-credit emails are sent and tracked by Shopify, so their delivery details are not available in this app log. Recipient email addresses are looked up from Shopify when this page loads and are not stored separately by the log.
        </div>
        <Form method="get" className="rel-filters">
          <label className="rel-filter">
            Email type
            <select name="type" defaultValue={selectedType}>
              <option value="ALL">All email types</option>
              <option value="CREDIT_ISSUED">Credit issued</option>
              <option value="CREDIT_EXPIRING">Expiry reminder</option>
              <option value="CREDIT_REVERSED">Refund adjustment</option>
            </select>
          </label>
          <label className="rel-filter">
            Delivery status
            <select name="status" defaultValue={selectedStatus}>
              <option value="ALL">All statuses</option>
              {STATUS_FILTERS.map((status) => (
                <option key={status} value={status}>{STATUS_LABELS[status]}</option>
              ))}
            </select>
          </label>
          <button type="submit">Apply filters</button>
        </Form>
        {items.length === 0 ? (
          <div className="rel-empty">No reward email records match these filters.</div>
        ) : (
          <div className="rel-table-wrap">
            <table className="rel-table">
              <thead>
                <tr>
                  <th>Sent / updated</th>
                  <th>Customer</th>
                  <th>Email type</th>
                  <th>Subject</th>
                  <th>Delivery status</th>
                  <th>Provider</th>
                  <th>Attempts</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const displayDate = item.sentAt ?? item.createdAt;
                  const events = item.providerEvents;
                  const tone = statusTone(item.status);
                  const fallbackSubject = item.type === "CREDIT_ISSUED"
                    ? "Your store credit is ready"
                    : item.type === "CREDIT_EXPIRING"
                      ? "Your store credit is about to expire"
                      : "Your store credit was adjusted";
                  return (
                    <tr key={item.id}>
                      <td>
                        <div className="rel-primary">{formatShopDateTime(displayDate, timeZone)}</div>
                        {item.providerStatusAt ? <div className="rel-muted">Last provider update: {formatShopDateTime(item.providerStatusAt, timeZone)}</div> : null}
                      </td>
                      <td>
                        <div className="rel-primary">{item.recipientName ?? "Customer"}</div>
                        <div className="rel-muted">{item.recipientEmail ?? "Email address unavailable"} · …{shortCustomerReference(item.customerGid)}</div>
                      </td>
                      <td><div className="rel-primary">{TYPE_LABELS[item.type]}</div></td>
                      <td>
                        <div className="rel-primary">{item.subject ?? fallbackSubject}</div>
                        <div className="rel-muted">Template: {item.templateKey}</div>
                      </td>
                      <td>
                        <span className={"rel-pill rel-pill--" + tone}>{STATUS_LABELS[item.status] ?? item.status}</span>
                        {events.length > 0 ? (
                          <details className="rel-events">
                            <summary>Delivery events ({events.length})</summary>
                            {events.map((event, index) => (
                              <div className="rel-event" key={event.eventType + event.occurredAt + index}>
                                {event.eventType.replaceAll("_", " ")} · {formatShopDateTime(event.occurredAt, timeZone)}
                              </div>
                            ))}
                          </details>
                        ) : null}
                        {item.lastError ? <div className="rel-error">{item.lastError}</div> : null}
                      </td>
                      <td>
                        <div className="rel-primary">{item.provider ? item.provider.toUpperCase() : "—"}</div>
                        {item.providerMessageId ? <div className="rel-muted" title={item.providerMessageId}>ID …{item.providerMessageId.slice(-10)}</div> : null}
                      </td>
                      <td>{item.attemptCount}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {nextPageUrl ? <div className="rel-pager"><Link to={nextPageUrl}>Load older emails →</Link></div> : null}
      </main>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
