import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";
import { build } from "esbuild";
import { hashEmailForShop } from "../app/domain/resend-webhook.mjs";

const runDatabaseIntegrationTests = process.env.CREDITFLOW_RUN_DB_TESTS === "1";
const cacheDirectory = path.resolve("node_modules/.cache/creditflow-tests");
await mkdir(cacheDirectory, { recursive: true });
const serviceBundle = path.join(cacheDirectory, `email-delivery-db-${process.pid}.mjs`);
await build({
  entryPoints: [path.resolve("app/services/resend-webhook.server.ts")],
  outfile: serviceBundle,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
});
const { applyResendEmailEvent } = await import(pathToFileURL(serviceBundle).href);

test("PostgreSQL persists idempotent Resend delivery events, reversal links and privacy-preserving suppressions", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `email-delivery-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;
  const refundGid = `gid://shopify/Refund/${suffix}`;
  const originalSecret = process.env.SHOPIFY_API_SECRET;
  process.env.SHOPIFY_API_SECRET = "integration-shopify-secret";

  try {
    await db.merchant.create({ data: { shop } });
    const grant = await db.creditGrant.create({
      data: {
        shop,
        eventKey: `email-grant:${suffix}`,
        customerGid: `gid://shopify/Customer/${suffix}`,
        orderGid,
        ruleSnapshot: {
          version: 2,
          rewardBase: "ORDER_SUBTOTAL",
          productMode: "ALL",
          productIds: "[]",
          notifyCustomer: true,
        },
        amount: "10.00",
        currencyCode: "USD",
        rewardBaseAmount: "100.00",
        status: "ISSUED",
        shopifyTransactionGid: `gid://shopify/StoreCreditAccountCreditTransaction/${suffix}`,
        issuedAt: new Date(),
      },
    });
    const reversal = await db.creditReversal.create({
      data: {
        shop,
        refundGid,
        webhookId: `refund-webhook:${suffix}`,
        orderGid,
        creditGrantId: grant.id,
        refundedBaseAmount: "25.00",
        amount: "2.50",
        currencyCode: "USD",
        status: "REVERSED",
        shopifyTransactionGid: `gid://shopify/StoreCreditAccountDebitTransaction/${suffix}`,
        processedAt: new Date(),
      },
    });
    const notification = await db.notification.create({
      data: {
        shop,
        customerGid: grant.customerGid,
        dedupeKey: `credit-reversed:${shop}:${reversal.id}`,
        type: "CREDIT_REVERSED",
        status: "PROCESSING",
        templateKey: "CREDIT_REVERSED",
        creditReversalId: reversal.id,
        refundGid,
        metadata: { creditReversalId: reversal.id, refundGid, amount: "2.50", currencyCode: "USD" },
      },
    });

    const baseEvent = {
      notificationId: notification.id,
      providerMessageId: `resend-email:${suffix}`,
      occurredAt: new Date("2026-01-01T00:00:00.000Z"),
      recipients: ["customer@example.com"],
    };
    assert.deepEqual(await applyResendEmailEvent(db, {
      ...baseEvent, eventId: `resend-event:${suffix}:sent`, eventType: "email.sent",
    }), { received: true });
    assert.deepEqual(await applyResendEmailEvent(db, {
      ...baseEvent, eventId: `resend-event:${suffix}:sent`, eventType: "email.sent",
    }), { received: true, duplicate: true });
    assert.deepEqual(await applyResendEmailEvent(db, {
      ...baseEvent,
      eventId: `resend-event:${suffix}:delivered`,
      eventType: "email.delivered",
      occurredAt: new Date("2026-01-01T00:01:00.000Z"),
    }), { received: true });

    const [savedNotification, events, suppression] = await Promise.all([
      db.notification.findUnique({ where: { id: notification.id } }),
      db.emailProviderEvent.findMany({ where: { notificationId: notification.id } }),
      db.emailSuppression.findFirst({ where: {
        shop,
        recipientHash: hashEmailForShop(shop, "customer@example.com", "integration-shopify-secret"),
      } }),
    ]);
    assert.equal(savedNotification.status, "DELIVERED");
    assert.equal(savedNotification.creditReversalId, reversal.id);
    assert.equal(savedNotification.refundGid, refundGid);
    assert.equal(events.length, 2);
    assert.equal(suppression, null);

    const bounce = await applyResendEmailEvent(db, {
      ...baseEvent,
      eventId: `resend-event:${suffix}:bounce`,
      eventType: "email.bounced",
      bounceType: "Permanent",
      occurredAt: new Date("2026-01-01T00:02:00.000Z"),
    });
    assert.deepEqual(bounce, { received: true });
    const persistedSuppression = await db.emailSuppression.findFirst({ where: { shop } });
    assert.equal(persistedSuppression.reason, "PERMANENT_BOUNCE");
    assert.equal(persistedSuppression.recipientHash.length, 64);
    assert.equal(persistedSuppression.customerGid, grant.customerGid);

    await assert.rejects(db.notification.create({
      data: {
        shop,
        customerGid: grant.customerGid,
        dedupeKey: notification.dedupeKey,
        type: "CREDIT_REVERSED",
        templateKey: "CREDIT_REVERSED",
        refundGid,
      },
    }), (error) => error.code === "P2002");
  } finally {
    if (originalSecret === undefined) delete process.env.SHOPIFY_API_SECRET;
    else process.env.SHOPIFY_API_SECRET = originalSecret;
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test.after(async () => {
  await rm(serviceBundle, { force: true });
});
