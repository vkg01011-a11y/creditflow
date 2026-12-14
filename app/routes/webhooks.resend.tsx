import type { ActionFunctionArgs } from "react-router";

import db from "../db.server";
import { getResendNotificationTag, mapResendEventStatus, verifyResendWebhookSignature } from "../domain/resend-webhook.mjs";
import { applyResendEmailEvent } from "../services/resend-webhook.server";

type ResendEvent = {
  type?: unknown;
  created_at?: unknown;
  data?: unknown;
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > 128_000) {
    return Response.json({ error: "Webhook payload is too large." }, { status: 413 });
  }

  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) {
    return Response.json({ error: "Email provider webhook is not configured." }, { status: 503 });
  }

  const rawBody = await request.text();
  if (rawBody.length > 128_000) {
    return Response.json({ error: "Webhook payload is too large." }, { status: 413 });
  }
  const eventId = request.headers.get("svix-id") ?? "";
  const timestamp = request.headers.get("svix-timestamp") ?? "";
  const signature = request.headers.get("svix-signature") ?? "";
  if (!verifyResendWebhookSignature({
    payload: rawBody,
    id: eventId,
    timestamp,
    signature,
    secret,
  })) {
    return Response.json({ error: "Invalid webhook signature." }, { status: 400 });
  }

  let event: ResendEvent;
  try {
    event = JSON.parse(rawBody) as ResendEvent;
  } catch {
    return Response.json({ error: "Invalid webhook payload." }, { status: 400 });
  }

  if (typeof event.type !== "string" || event.type.length > 40) {
    return Response.json({ error: "Invalid webhook event type." }, { status: 400 });
  }
  const eventType = event.type;
  if (!mapResendEventStatus(eventType)) return Response.json({ received: true, ignored: true });

  const data = asRecord(event.data);
  const providerMessageId = typeof data.email_id === "string"
    ? data.email_id.trim()
    : "";
  if (!providerMessageId || providerMessageId.length > 200) {
    return Response.json({ error: "Webhook event is missing its email ID." }, { status: 400 });
  }

  const notificationId = getResendNotificationTag(data.tags);
  const eventDateRaw = typeof event.created_at === "string"
    ? event.created_at
    : typeof data.created_at === "string" ? data.created_at : "";
  const occurredAt = new Date(eventDateRaw);
  if (!eventDateRaw || !Number.isFinite(occurredAt.getTime())) {
    return Response.json({ error: "Webhook event timestamp is invalid." }, { status: 400 });
  }

  try {
    const recipients = Array.isArray(data.to)
      ? data.to.filter((value): value is string => typeof value === "string")
      : typeof data.to === "string" ? [data.to] : [];
    const result = await applyResendEmailEvent(db, {
      eventId,
      notificationId,
      providerMessageId,
      eventType,
      occurredAt,
      recipients,
      bounceType: typeof asRecord(data.bounce).type === "string"
        ? asRecord(data.bounce).type as string
        : null,
    });
    return Response.json(result);
  } catch (error) {
    console.error("[Pikmora Perks] Resend webhook processing failed", {
      eventId,
      eventType,
      notificationId: notificationId ?? null,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return Response.json({ error: "Unable to process email provider event." }, { status: 500 });
  }

};
