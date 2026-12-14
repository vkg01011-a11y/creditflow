import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";
import { build } from "esbuild";

const runDatabaseIntegrationTests = process.env.CREDITFLOW_RUN_DB_TESTS === "1";
let serviceBundle;
let privacyWorkflows = {};
if (runDatabaseIntegrationTests) {
  const cacheDirectory = path.resolve("node_modules/.cache/creditflow-tests");
  await mkdir(cacheDirectory, { recursive: true });
  serviceBundle = path.join(cacheDirectory, `privacy-lifecycle-db-${process.pid}.mjs`);
  await build({
    entryPoints: [path.resolve("app/services/privacy.server.ts")],
    outfile: serviceBundle,
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
  });
  privacyWorkflows = await import(pathToFileURL(serviceBundle).href);
}
const {
  processCustomerDataRequest,
  processCustomerRedaction,
  processShopRedaction,
} = privacyWorkflows;

const originalShopifySecret = process.env.SHOPIFY_API_SECRET;

function ids() {
  const suffix = randomUUID().replaceAll("-", "");
  return {
    suffix,
    shop: `privacy-lifecycle-${suffix}.myshopify.com`,
    customerGid: `gid://shopify/Customer/${suffix}`,
    orderGid: `gid://shopify/Order/${suffix}`,
    refundGid: `gid://shopify/Refund/${suffix}`,
  };
}

async function createGrant(db, { shop, customerGid, orderGid, suffix }) {
  return db.creditGrant.create({
    data: {
      shop,
      eventKey: `privacy-grant:${suffix}`,
      customerGid,
      orderGid,
      ruleNameSnapshot: "Privacy lifecycle fixture",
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
      reversedAmount: "2.50",
      status: "PARTIALLY_REVERSED",
      shopifyAccountGid: `gid://shopify/StoreCreditAccount/${suffix}`,
      shopifyTransactionGid: `gid://shopify/StoreCreditAccountCreditTransaction/${suffix}`,
      issuedAt: new Date("2026-01-01T00:00:00.000Z"),
    },
  });
}

test("PostgreSQL customer data export includes linked refund reversals and refund webhook records", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const fixture = ids();
  const workerId = `privacy-export-worker:${fixture.suffix}`;

  try {
    await db.merchant.create({ data: { shop: fixture.shop } });
    const grant = await createGrant(db, fixture);
    const reversal = await db.creditReversal.create({
      data: {
        shop: fixture.shop,
        refundGid: fixture.refundGid,
        webhookId: `refund-webhook:${fixture.suffix}`,
        orderGid: fixture.orderGid,
        creditGrantId: grant.id,
        refundedBaseAmount: "25.00",
        amount: "2.50",
        currencyCode: "USD",
        status: "REVERSED",
        shopifyTransactionGid: `gid://shopify/StoreCreditAccountDebitTransaction/${fixture.suffix}`,
        processedAt: new Date("2026-01-02T00:00:00.000Z"),
      },
    });
    await db.webhookEvent.create({
      data: {
        shop: fixture.shop,
        webhookId: `refund-event:${fixture.suffix}`,
        topic: "REFUNDS_CREATE",
        status: "PROCESSED",
        payload: {
          refundGid: fixture.refundGid,
          orderGid: fixture.orderGid,
          lineItems: [{ productId: "101", subtotal: "25.00", currencyCode: "USD" }],
        },
      },
    });
    const request = await db.privacyRequest.create({
      data: {
        shop: fixture.shop,
        webhookId: `customer-export:${fixture.suffix}`,
        type: "CUSTOMERS_DATA_REQUEST",
        status: "PROCESSING",
        customerKey: fixture.customerGid,
        requestedOrderIds: [fixture.orderGid],
        payload: {
          customerGid: fixture.customerGid,
          requestedOrderIds: [fixture.orderGid],
        },
        lockedBy: workerId,
        lockedAt: new Date(),
      },
    });

    await processCustomerDataRequest({
      id: request.id,
      shop: fixture.shop,
      workerId,
      payload: {
        customerGid: fixture.customerGid,
        requestedOrderIds: [fixture.orderGid],
      },
    });

    const saved = await db.privacyRequest.findUnique({ where: { id: request.id } });
    const snapshot = saved.dataSnapshot;
    assert.equal(saved.status, "COMPLETED");
    assert.equal(snapshot.reversals.length, 1);
    assert.equal(snapshot.reversals[0].id, reversal.id);
    assert.equal(snapshot.reversals[0].refundGid, fixture.refundGid);
    assert.equal(snapshot.reversals[0].shopifyTransactionGid, reversal.shopifyTransactionGid);
    assert.ok(snapshot.webhookEvents.some((event) =>
      event.topic === "REFUNDS_CREATE" &&
      event.payload?.refundGid === fixture.refundGid &&
      event.payload?.orderGid === fixture.orderGid
    ));
  } finally {
    await db.privacyRequest.deleteMany({ where: { shop: fixture.shop } });
    await db.merchant.deleteMany({ where: { shop: fixture.shop } });
    await db.$disconnect();
  }
});

test("PostgreSQL customer redaction pseudonymizes financial references and removes customer-linked data", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const fixture = ids();
  process.env.SHOPIFY_API_SECRET = "privacy-lifecycle-integration-secret";

  try {
    await db.merchant.create({ data: { shop: fixture.shop } });
    const grant = await createGrant(db, fixture);
    const reversal = await db.creditReversal.create({
      data: {
        shop: fixture.shop,
        refundGid: fixture.refundGid,
        webhookId: `refund-webhook:${fixture.suffix}`,
        orderGid: fixture.orderGid,
        creditGrantId: grant.id,
        refundedBaseAmount: "25.00",
        amount: "2.50",
        currencyCode: "USD",
        status: "REVERSED",
        shopifyTransactionGid: `gid://shopify/StoreCreditAccountDebitTransaction/${fixture.suffix}`,
        processedAt: new Date(),
      },
    });
    await db.creditLedgerEntry.create({
      data: {
        shop: fixture.shop,
        eventKey: `privacy-ledger:${fixture.suffix}`,
        customerGid: fixture.customerGid,
        orderGid: fixture.orderGid,
        creditGrantId: grant.id,
        transactionType: "REWARD_REVERSAL",
        direction: "DEBIT",
        amount: "2.50",
        currencyCode: "USD",
        reason: "Refund reversal",
        shopifyTransactionGid: reversal.shopifyTransactionGid,
        actorId: fixture.customerGid,
        metadata: { customerGid: fixture.customerGid },
      },
    });
    await db.notification.create({
      data: {
        shop: fixture.shop,
        customerGid: fixture.customerGid,
        dedupeKey: `privacy-notification:${fixture.suffix}`,
        type: "CREDIT_REVERSED",
        status: "ACCEPTED",
        templateKey: "CREDIT_REVERSED",
        creditReversalId: reversal.id,
        refundGid: fixture.refundGid,
      },
    });
    await db.emailSuppression.create({
      data: {
        shop: fixture.shop,
        customerGid: fixture.customerGid,
        recipientHash: "a".repeat(64),
        reason: "PERMANENT_BOUNCE",
      },
    });
    await db.auditLog.create({
      data: {
        shop: fixture.shop,
        actorType: "CUSTOMER",
        actorId: fixture.customerGid,
        action: "TEST_PRIVACY_AUDIT",
        entityType: "ORDER",
        entityId: fixture.orderGid,
        metadata: { orderGid: fixture.orderGid },
      },
    });
    await db.webhookEvent.create({
      data: {
        shop: fixture.shop,
        webhookId: `refund-event:${fixture.suffix}`,
        topic: "REFUNDS_CREATE",
        status: "PROCESSED",
        payload: { refundGid: fixture.refundGid, orderGid: fixture.orderGid },
      },
    });
    const redaction = await db.privacyRequest.create({
      data: {
        shop: fixture.shop,
        webhookId: `customer-redaction:${fixture.suffix}`,
        type: "CUSTOMERS_REDACT",
        status: "RECEIVED",
        customerKey: fixture.customerGid,
        requestedOrderIds: [fixture.orderGid],
        payload: { customerGid: fixture.customerGid },
      },
    });
    await db.privacyRequest.create({
      data: {
        shop: fixture.shop,
        webhookId: `old-customer-export:${fixture.suffix}`,
        type: "CUSTOMERS_DATA_REQUEST",
        status: "COMPLETED",
        customerKey: fixture.customerGid,
        requestedOrderIds: [fixture.orderGid],
        payload: { customerGid: fixture.customerGid },
        dataSnapshot: { customerGid: fixture.customerGid },
      },
    });

    await processCustomerRedaction({
      shop: fixture.shop,
      webhookId: redaction.webhookId,
      payload: {
        customer: { id: fixture.customerGid },
        orders_to_redact: [fixture.orderGid],
      },
    });

    const [savedGrant, savedReversal, ledger, notifications, suppressions, audit, webhooks, privacyRows] = await Promise.all([
      db.creditGrant.findUnique({ where: { id: grant.id } }),
      db.creditReversal.findUnique({ where: { id: reversal.id } }),
      db.creditLedgerEntry.findMany({ where: { shop: fixture.shop } }),
      db.notification.findMany({ where: { shop: fixture.shop } }),
      db.emailSuppression.findMany({ where: { shop: fixture.shop } }),
      db.auditLog.findMany({ where: { shop: fixture.shop } }),
      db.webhookEvent.findMany({ where: { shop: fixture.shop } }),
      db.privacyRequest.findMany({ where: { shop: fixture.shop } }),
    ]);

    assert.match(savedGrant.customerGid, /^redacted:[a-f0-9]{64}$/);
    assert.match(savedGrant.orderGid, /^redacted:[a-f0-9]{64}$/);
    assert.equal(savedGrant.shopifyAccountGid, null);
    assert.equal(savedGrant.shopifyTransactionGid, null);
    assert.match(savedReversal.refundGid, /^redacted:[a-f0-9]{64}$/);
    assert.equal(savedReversal.shopifyTransactionGid, null);
    assert.equal(ledger.length, 1);
    assert.match(ledger[0].customerGid, /^redacted:[a-f0-9]{64}$/);
    assert.equal(ledger[0].shopifyTransactionGid, null);
    assert.equal(ledger[0].metadata, null);
    assert.equal(notifications.length, 0);
    assert.equal(suppressions.length, 0);
    assert.equal(webhooks.length, 0);
    assert.equal(audit[0].actorId, null);
    assert.equal(audit[0].entityId, null);
    assert.equal(privacyRows.length, 1);
    assert.equal(privacyRows[0].id, redaction.id);
    assert.equal(privacyRows[0].status, "COMPLETED");
    assert.equal(privacyRows[0].payload, null);
    assert.equal(privacyRows[0].dataSnapshot, null);
    assert.equal(JSON.stringify({ savedGrant, savedReversal, ledger, notifications, suppressions, audit, webhooks, privacyRows }).includes(fixture.customerGid), false);
  } finally {
    if (originalShopifySecret === undefined) delete process.env.SHOPIFY_API_SECRET;
    else process.env.SHOPIFY_API_SECRET = originalShopifySecret;
    await db.privacyRequest.deleteMany({ where: { shop: fixture.shop } });
    await db.merchant.deleteMany({ where: { shop: fixture.shop } });
    await db.$disconnect();
  }
});

test("PostgreSQL shop redaction removes shop-owned merchant, sessions and privacy inbox data", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const fixture = ids();

  try {
    await db.merchant.create({ data: { shop: fixture.shop } });
    await db.creditGrant.create({
      data: {
        shop: fixture.shop,
        eventKey: `shop-redaction-grant:${fixture.suffix}`,
        customerGid: fixture.customerGid,
        orderGid: fixture.orderGid,
        ruleSnapshot: { version: 2, rewardBase: "ORDER_SUBTOTAL", productMode: "ALL" },
        amount: "1.00",
        currencyCode: "USD",
        rewardBaseAmount: "10.00",
        status: "ISSUED",
      },
    });
    await db.privacyRequest.create({
      data: {
        shop: fixture.shop,
        webhookId: `shop-redaction:${fixture.suffix}`,
        type: "SHOP_REDACT",
        status: "PROCESSING",
      },
    });

    await processShopRedaction(fixture.shop);

    const [merchant, grants, sessions, privacyRows] = await Promise.all([
      db.merchant.findUnique({ where: { shop: fixture.shop } }),
      db.creditGrant.findMany({ where: { shop: fixture.shop } }),
      db.session.findMany({ where: { shop: fixture.shop } }),
      db.privacyRequest.findMany({ where: { shop: fixture.shop } }),
    ]);
    assert.equal(merchant, null);
    assert.equal(grants.length, 0);
    assert.equal(sessions.length, 0);
    assert.equal(privacyRows.length, 0);
  } finally {
    await db.privacyRequest.deleteMany({ where: { shop: fixture.shop } });
    await db.session.deleteMany({ where: { shop: fixture.shop } });
    await db.merchant.deleteMany({ where: { shop: fixture.shop } });
    await db.$disconnect();
  }
});

test.after(async () => {
  if (originalShopifySecret === undefined) delete process.env.SHOPIFY_API_SECRET;
  else process.env.SHOPIFY_API_SECRET = originalShopifySecret;
  if (serviceBundle) await rm(serviceBundle, { force: true });
});
