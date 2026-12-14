import { createHmac, timingSafeEqual } from "node:crypto";

const STATUS_RANK = {
  QUEUED: 0,
  PROCESSING: 0,
  SKIPPED: 0,
  ACCEPTED: 1,
  SENT: 1,
  FAILED: 2,
  DELIVERED: 3,
  BOUNCED: 3,
  SUPPRESSED: 4,
};

export function verifyResendWebhookSignature({
  payload,
  id,
  timestamp,
  signature,
  secret,
  now = Date.now(),
  toleranceSeconds = 300,
}) {
  if (typeof payload !== "string" || !id || !timestamp || !signature) return false;
  if (typeof secret !== "string" || !secret.startsWith("whsec_")) return false;
  if (!/^\d+$/.test(timestamp)) return false;

  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds) ||
      Math.abs(Math.floor(now / 1000) - timestampSeconds) > toleranceSeconds) {
    return false;
  }

  let key;
  try {
    key = Buffer.from(secret.slice("whsec_".length), "base64");
  } catch {
    return false;
  }
  if (key.length === 0) return false;

  const expected = createHmac("sha256", key)
    .update(id + "." + timestamp + "." + payload)
    .digest("base64");

  return signature.split(/\s+/).some((versionedSignature) => {
    const [version, value] = versionedSignature.split(",", 2);
    if (version !== "v1" || !value) return false;
    const actualBytes = Buffer.from(value, "base64");
    const expectedBytes = Buffer.from(expected, "base64");
    return actualBytes.length === expectedBytes.length &&
      timingSafeEqual(actualBytes, expectedBytes);
  });
}

export function mapResendEventStatus(eventType) {
  switch (eventType) {
    case "email.sent": return "ACCEPTED";
    case "email.delivery_delayed": return "ACCEPTED";
    case "email.delivered": return "DELIVERED";
    case "email.bounced": return "BOUNCED";
    case "email.failed": return "FAILED";
    case "email.suppressed":
    case "email.complained": return "SUPPRESSED";
    default: return null;
  }
}

export function shouldApplyProviderStatus({ currentStatus, currentAt, nextStatus, nextAt }) {
  if (!nextStatus || !(nextStatus in STATUS_RANK)) return false;
  if (!currentStatus || currentStatus === "QUEUED" || currentStatus === "PROCESSING") return true;

  const currentTime = currentAt ? new Date(currentAt).getTime() : null;
  const nextTime = new Date(nextAt).getTime();
  if (currentTime !== null && Number.isFinite(currentTime)) {
    if (nextTime < currentTime) return false;
    if (nextTime === currentTime) {
      return STATUS_RANK[nextStatus] > (STATUS_RANK[currentStatus] ?? 0);
    }
  }

  const currentTerminal = ["DELIVERED", "SUPPRESSED"].includes(currentStatus);
  if (currentTerminal && currentStatus !== nextStatus) return false;
  return true;
}

export function getResendNotificationTag(tags) {
  if (Array.isArray(tags)) {
    const item = tags.find((tag) => tag && tag.name === "pikmora_notification_id");
    return typeof item?.value === "string" ? item.value : null;
  }
  if (tags && typeof tags === "object" && !Array.isArray(tags)) {
    const value = tags.pikmora_notification_id;
    return typeof value === "string" ? value : null;
  }
  return null;
}

export function hashEmailForShop(shop, email, secret) {
  if (typeof shop !== "string" || typeof email !== "string" ||
      typeof secret !== "string" || !secret) return null;
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(normalized)) return null;
  return createHmac("sha256", secret).update(shop + "\n" + normalized).digest("hex");
}

export function isPermanentEmailSuppression(eventType, data) {
  if (eventType === "email.suppressed" || eventType === "email.complained") return true;
  if (eventType !== "email.bounced") return false;
  const bounceType = data?.bounce?.type;
  return typeof bounceType === "string" && bounceType.toLowerCase() === "permanent";
}
