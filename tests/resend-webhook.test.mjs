import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

import {
  getResendNotificationTag,
  hashEmailForShop,
  isPermanentEmailSuppression,
  mapResendEventStatus,
  shouldApplyProviderStatus,
  verifyResendWebhookSignature,
} from "../app/domain/resend-webhook.mjs";

const secret = "whsec_" + Buffer.from("test-webhook-signing-secret").toString("base64");

function signedRequest(payload, now = Date.now()) {
  const id = "evt_123";
  const timestamp = String(Math.floor(now / 1000));
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const signature = createHmac("sha256", key)
    .update(id + "." + timestamp + "." + payload)
    .digest("base64");
  return { id, timestamp, signature: "v1," + signature };
}

test("verifies the raw Svix signature and rejects changed bodies or stale timestamps", () => {
  const now = 1_800_000_000_000;
  const payload = '{"type":"email.delivered"}';
  const headers = signedRequest(payload, now);
  assert.equal(verifyResendWebhookSignature({ payload, ...headers, secret, now }), true);
  assert.equal(verifyResendWebhookSignature({ payload: payload + " ", ...headers, secret, now }), false);
  assert.equal(verifyResendWebhookSignature({ payload, ...headers, secret, now: now + 301_000 }), false);
  assert.equal(verifyResendWebhookSignature({ payload, ...headers, secret: "wrong", now }), false);
});

test("maps only provider-evidenced statuses and treats delivery delay as accepted", () => {
  assert.equal(mapResendEventStatus("email.sent"), "ACCEPTED");
  assert.equal(mapResendEventStatus("email.delivery_delayed"), "ACCEPTED");
  assert.equal(mapResendEventStatus("email.delivered"), "DELIVERED");
  assert.equal(mapResendEventStatus("email.bounced"), "BOUNCED");
  assert.equal(mapResendEventStatus("email.failed"), "FAILED");
  assert.equal(mapResendEventStatus("email.suppressed"), "SUPPRESSED");
  assert.equal(mapResendEventStatus("email.opened"), null);
});

test("provider status ordering does not regress delivered evidence and allows recovery from a temporary bounce", () => {
  const deliveredAt = new Date("2026-01-01T00:00:20.000Z");
  const bouncedAt = new Date("2026-01-01T00:00:10.000Z");
  assert.equal(shouldApplyProviderStatus({
    currentStatus: "DELIVERED", currentAt: deliveredAt,
    nextStatus: "ACCEPTED", nextAt: new Date("2026-01-01T00:00:30.000Z"),
  }), false);
  assert.equal(shouldApplyProviderStatus({
    currentStatus: "BOUNCED", currentAt: bouncedAt,
    nextStatus: "DELIVERED", nextAt: deliveredAt,
  }), true);
  assert.equal(shouldApplyProviderStatus({
    currentStatus: "SUPPRESSED", currentAt: deliveredAt,
    nextStatus: "DELIVERED", nextAt: new Date("2026-01-01T00:00:30.000Z"),
  }), false);
  assert.equal(shouldApplyProviderStatus({
    currentStatus: "ACCEPTED", currentAt: deliveredAt,
    nextStatus: "BOUNCED", nextAt: bouncedAt,
  }), false);
});

test("reads the notification tag from Resend's webhook tag object or send tag array", () => {
  assert.equal(getResendNotificationTag({ pikmora_notification_id: "notification-1" }), "notification-1");
  assert.equal(getResendNotificationTag([
    { name: "category", value: "rewards" },
    { name: "pikmora_notification_id", value: "notification-2" },
  ]), "notification-2");
  assert.equal(getResendNotificationTag({ category: "rewards" }), null);
});

test("hashes recipient addresses per shop without preserving the address", () => {
  const first = hashEmailForShop("shop-a.myshopify.com", " Customer@example.com ", "api-secret");
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, hashEmailForShop("shop-a.myshopify.com", "customer@example.com", "api-secret"));
  assert.notEqual(first, hashEmailForShop("shop-b.myshopify.com", "customer@example.com", "api-secret"));
  assert.equal(hashEmailForShop("shop-a.myshopify.com", "bad address", "api-secret"), null);
});

test("suppresses only explicit permanent bounce, provider suppression and complaints", () => {
  assert.equal(isPermanentEmailSuppression("email.bounced", { bounce: { type: "Permanent" } }), true);
  assert.equal(isPermanentEmailSuppression("email.bounced", { bounce: { type: "Transient" } }), false);
  assert.equal(isPermanentEmailSuppression("email.suppressed", {}), true);
  assert.equal(isPermanentEmailSuppression("email.complained", {}), true);
  assert.equal(isPermanentEmailSuppression("email.delivered", {}), false);
});
