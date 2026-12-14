import test from "node:test";
import assert from "node:assert/strict";

import {
  classifyD28RefundWebhookDelivery,
  D28_TEST_FIRST_DELIVERY_MARKER,
  getWebhookRetryDelayMs,
  MAX_WEBHOOK_ATTEMPTS,
} from "../app/domain/webhook-retry.mjs";

const d28Input = {
  shop: "creditflow-dev-vivek.myshopify.com",
  targetShop: "creditflow-dev-vivek.myshopify.com",
  orderGid: "gid://shopify/Order/19122105155618",
  targetOrderGid: "gid://shopify/Order/19122105155618",
  topic: "REFUNDS_CREATE",
  payloadHash: "same-normalized-payload-hash",
};

test("uses exponential retry delays starting at 30 seconds", () => {
  assert.equal(getWebhookRetryDelayMs(1), 30_000);
  assert.equal(getWebhookRetryDelayMs(2), 60_000);
  assert.equal(getWebhookRetryDelayMs(3), 120_000);
});

test("caps retry delays at one hour", () => {
  assert.equal(getWebhookRetryDelayMs(8), 3_600_000);
  assert.equal(getWebhookRetryDelayMs(20), 3_600_000);
});

test("rejects invalid attempt counts", () => {
  assert.throws(() => getWebhookRetryDelayMs(0), RangeError);
  assert.throws(() => getWebhookRetryDelayMs(-1), RangeError);
  assert.throws(() => getWebhookRetryDelayMs(1.5), RangeError);
});

test("defines a bounded maximum number of attempts", () => {
  assert.equal(MAX_WEBHOOK_ATTEMPTS, 8);
});

test("D28 rejects only the first delivery for the explicitly configured staging order", () => {
  assert.equal(
    classifyD28RefundWebhookDelivery({
      ...d28Input,
      targetOrderGid: null,
      existingEvent: null,
    }),
    "NORMAL",
  );
  assert.equal(
    classifyD28RefundWebhookDelivery({
      ...d28Input,
      shop: "another-store.myshopify.com",
      existingEvent: null,
    }),
    "NORMAL",
  );
  assert.equal(
    classifyD28RefundWebhookDelivery({
      ...d28Input,
      orderGid: "gid://shopify/Order/19122104074274",
      existingEvent: null,
    }),
    "NORMAL",
  );
  assert.equal(
    classifyD28RefundWebhookDelivery({
      ...d28Input,
      existingEvent: null,
    }),
    "REJECT_FIRST_DELIVERY",
  );
});

test("D28 acknowledges only a redelivery with the same event payload and first-failure marker", () => {
  const existingEvent = {
    topic: "REFUNDS_CREATE",
    payloadHash: d28Input.payloadHash,
    lastError: D28_TEST_FIRST_DELIVERY_MARKER,
  };

  assert.equal(
    classifyD28RefundWebhookDelivery({
      ...d28Input,
      existingEvent,
    }),
    "ACKNOWLEDGE_REDELIVERY",
  );
  assert.equal(
    classifyD28RefundWebhookDelivery({
      ...d28Input,
      payloadHash: "different-payload",
      existingEvent,
    }),
    "NORMAL",
  );
  assert.equal(
    classifyD28RefundWebhookDelivery({
      ...d28Input,
      existingEvent: { ...existingEvent, lastError: null },
    }),
    "NORMAL",
  );
  assert.equal(
    classifyD28RefundWebhookDelivery({
      ...d28Input,
      existingEvent: { ...existingEvent, topic: "ORDERS_FULFILLED" },
    }),
    "NORMAL",
  );
});
