import test, { after } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { hashEmailForShop } from "../app/domain/resend-webhook.mjs";

const cacheDirectory = path.resolve("node_modules/.cache/creditflow-tests");
await mkdir(cacheDirectory, { recursive: true });
const serviceBundle = path.join(cacheDirectory, `resend-webhook-service-${process.pid}.mjs`);
await build({
  entryPoints: [path.resolve("app/services/resend-webhook.server.ts")],
  outfile: serviceBundle,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
});
const { applyResendEmailEvent } = await import(pathToFileURL(serviceBundle).href);

function makeHarness() {
  const state = {
    notification: {
      id: "notification-1",
      shop: "resend-fixture.myshopify.com",
      customerGid: "gid://shopify/Customer/42",
      type: "CREDIT_ISSUED",
      status: "PROCESSING",
      provider: null,
      providerMessageId: null,
      providerStatusAt: null,
      sentAt: null,
      lastError: null,
    },
    events: [],
    suppressions: new Map(),
  };
  const notification = {
    findUnique: async ({ where }) => where.id === state.notification.id ? state.notification : null,
    findFirst: async ({ where }) => where.providerMessageId === state.notification.providerMessageId
      ? state.notification
      : null,
    update: async ({ data }) => Object.assign(state.notification, data),
  };
  const emailProviderEvent = {
    create: async ({ data }) => {
      if (state.events.some((event) => event.providerEventId === data.providerEventId)) {
        throw Object.assign(new Error("duplicate provider event"), { code: "P2002" });
      }
      state.events.push(data);
      return data;
    },
  };
  const emailSuppression = {
    upsert: async ({ where, create, update }) => {
      const unique = where.shop_customerGid_recipientHash;
      const key = unique.shop + ":" + unique.customerGid + ":" + unique.recipientHash;
      const value = { ...(state.suppressions.get(key) ?? create), ...update };
      state.suppressions.set(key, value);
      return value;
    },
  };
  const tx = {
    emailProviderEvent,
    notification: {
      findUnique: async ({ where }) => where.id === state.notification.id ? state.notification : null,
      update: async ({ data }) => Object.assign(state.notification, data),
    },
    emailSuppression,
  };
  const db = {
    notification,
    $transaction: async (callback) => callback(tx),
  };
  return { db, state };
}

function event(overrides = {}) {
  return {
    eventId: "evt-1",
    notificationId: "notification-1",
    providerMessageId: "resend-id-1",
    eventType: "email.sent",
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    recipients: [],
    ...overrides,
  };
}

test("provider events advance through accepted and delivered and duplicate webhook IDs are idempotent", async () => {
  const { db, state } = makeHarness();
  const accepted = await applyResendEmailEvent(db, event());
  assert.deepEqual(accepted, { received: true });
  assert.equal(state.notification.status, "ACCEPTED");
  assert.equal(state.notification.providerMessageId, "resend-id-1");

  const duplicate = await applyResendEmailEvent(db, event());
  assert.deepEqual(duplicate, { received: true, duplicate: true });
  assert.equal(state.events.length, 1);

  const delivered = await applyResendEmailEvent(db, event({
    eventId: "evt-2",
    eventType: "email.delivered",
    occurredAt: new Date("2026-01-01T00:01:00.000Z"),
  }));
  assert.deepEqual(delivered, { received: true });
  assert.equal(state.notification.status, "DELIVERED");

  await applyResendEmailEvent(db, event({
    eventId: "evt-3",
    occurredAt: new Date("2026-01-01T00:00:30.000Z"),
  }));
  assert.equal(state.notification.status, "DELIVERED");
  assert.equal(state.events.length, 3);
});

test("permanent bounce and complaint events suppress a hashed destination without retaining its email", async () => {
  const previous = process.env.SHOPIFY_API_SECRET;
  process.env.SHOPIFY_API_SECRET = "test-shopify-secret";
  try {
    const { db, state } = makeHarness();
    await applyResendEmailEvent(db, event({
      eventId: "bounce-1",
      eventType: "email.bounced",
      occurredAt: new Date("2026-01-01T00:02:00.000Z"),
      bounceType: "Permanent",
      recipients: ["customer@example.com"],
    }));
    assert.equal(state.notification.status, "SUPPRESSED");
    assert.equal(state.suppressions.size, 1);
    const expectedHash = hashEmailForShop("resend-fixture.myshopify.com", "customer@example.com", "test-shopify-secret");
    const suppression = [...state.suppressions.values()][0];
    assert.equal(suppression.recipientHash, expectedHash);
    assert.equal(suppression.reason, "PERMANENT_BOUNCE");
    assert.equal(JSON.stringify(suppression).includes("customer@example.com"), false);

    await applyResendEmailEvent(db, event({
      eventId: "complaint-1",
      eventType: "email.complained",
      occurredAt: new Date("2026-01-01T00:03:00.000Z"),
      recipients: ["customer@example.com"],
    }));
    assert.equal(state.notification.status, "SUPPRESSED");
    assert.equal(state.suppressions.size, 1);

    // A later delivery event must not undo a permanent-bounce suppression.
    await applyResendEmailEvent(db, event({
      eventId: "late-delivered-1",
      eventType: "email.delivered",
      occurredAt: new Date("2026-01-01T00:04:00.000Z"),
    }));
    assert.equal(state.notification.status, "SUPPRESSED");
    assert.equal(state.suppressions.size, 1);
  } finally {
    if (previous === undefined) delete process.env.SHOPIFY_API_SECRET;
    else process.env.SHOPIFY_API_SECRET = previous;
  }
});

test("transient bounce is recorded without suppressing, while unrelated provider events are ignored", async () => {
  const { db, state } = makeHarness();
  await applyResendEmailEvent(db, event({
    eventId: "bounce-transient",
    eventType: "email.bounced",
    bounceType: "Transient",
    recipients: ["customer@example.com"],
  }));
  assert.equal(state.notification.status, "BOUNCED");
  assert.equal(state.suppressions.size, 0);

  const ignored = await applyResendEmailEvent(db, event({
    eventId: "unrelated",
    notificationId: "other-notification",
    eventType: "email.delivered",
  }));
  assert.deepEqual(ignored, { received: true, ignored: true });
  assert.equal(state.events.length, 1);
});

after(async () => {
  await rm(serviceBundle, { force: true });
});
