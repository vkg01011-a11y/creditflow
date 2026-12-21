import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";
import { build } from "esbuild";

const runDatabaseIntegrationTests = process.env.CREDITFLOW_RUN_DB_TESTS === "1";
const cacheDirectory = path.resolve("node_modules/.cache/creditflow-tests");
await mkdir(cacheDirectory, { recursive: true });
const serviceBundle = path.join(cacheDirectory, `refund-reversal-db-${process.pid}.mjs`);
await build({
  entryPoints: [path.resolve("app/services/refund-reversal.server.ts")],
  outfile: serviceBundle,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
});
const { processRefund, resolveRefundManually } = await import(pathToFileURL(serviceBundle).href);

function fixtureAdmin() {
  const calls = [];
  return {
    calls,
    admin: {
      graphql: async (_query, options) => {
        calls.push(options.variables);
        await new Promise((resolve) => setTimeout(resolve, 25));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              storeCreditAccountDebit: {
                storeCreditAccountTransaction: {
                  id: `gid://shopify/StoreCreditAccountDebitTransaction/pg-${calls.length}`,
                },
                userErrors: [],
              },
            },
          }),
        };
      },
    },
  };
}

function refund(shopOrderGid, id, amount) {
  return {
    refundGid: `gid://shopify/Refund/${id}`,
    orderGid: shopOrderGid,
    lineItems: [{ productId: "101", subtotal: amount, currencyCode: "USD" }],
    detailsComplete: true,
    paymentRefundRecorded: true,
    nonMerchandiseRefundType: null,
  };
}

async function createGrant(db, { shop, orderGid, suffix }) {
  return db.creditGrant.create({
    data: {
      shop,
      eventKey: `refund-integration:${suffix}`,
      customerGid: `gid://shopify/Customer/${suffix}`,
      shopifyAccountGid: `gid://shopify/StoreCreditAccount/${suffix}`,
      orderGid,
      ruleNameSnapshot: "Refund integration snapshot",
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
      reversedAmount: "0.00",
      status: "ISSUED",
      shopifyTransactionGid: `gid://shopify/StoreCreditAccountCreditTransaction/${suffix}`,
      issuedAt: new Date(),
    },
  });
}

test("PostgreSQL serializes concurrent duplicate refund reservations and prevents a second debit", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `refund-concurrency-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;

  try {
    await db.merchant.create({ data: { shop } });
    const grant = await createGrant(db, { shop, orderGid, suffix });
    const { admin, calls } = fixtureAdmin();
    const payload = refund(orderGid, suffix, "25.00");

    const results = await Promise.all([
      processRefund({ db, admin, shop, webhookId: `refund-webhook-${suffix}`, refund: payload }),
      processRefund({ db, admin, shop, webhookId: `refund-webhook-${suffix}`, refund: payload }),
    ]);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].id, `gid://shopify/StoreCreditAccount/${suffix}`);
    assert.ok(results.some((result) => result.status === "PROCESSED"));
    assert.ok(results.every((result) => result.status === "PROCESSED" || result.status === "RETRY"));

    const [reversal, ledger, updatedGrant] = await Promise.all([
      db.creditReversal.findUnique({ where: { shop_refundGid_creditGrantId: {
        shop, refundGid: payload.refundGid, creditGrantId: grant.id,
      } } }),
      db.creditLedgerEntry.findMany({ where: { shop, creditGrantId: grant.id } }),
      db.creditGrant.findUnique({ where: { id: grant.id } }),
    ]);
    assert.equal(reversal.status, "REVERSED");
    assert.equal(reversal.amount.toString(), "2.5");
    assert.equal(reversal.shopifyTransactionGid, "gid://shopify/StoreCreditAccountDebitTransaction/pg-1");
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].shopifyTransactionGid, reversal.shopifyTransactionGid);
    assert.equal(updatedGrant.reversedAmount.toString(), "2.5");

    const replay = await processRefund({ db, admin, shop, webhookId: `refund-webhook-${suffix}`, refund: payload });
    assert.equal(replay.status, "PROCESSED");
    assert.equal(calls.length, 1);
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test("PostgreSQL preserves incremental reversal totals through partial and full refunds", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `refund-partials-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;

  try {
    await db.merchant.create({ data: { shop } });
    const grant = await createGrant(db, { shop, orderGid, suffix });
    const { admin, calls } = fixtureAdmin();
    for (const [refundId, amount] of [[`${suffix}-a`, "25.00"], [`${suffix}-b`, "25.00"], [`${suffix}-c`, "80.00"]]) {
      const result = await processRefund({
        db,
        admin,
        shop,
        webhookId: `webhook-${refundId}`,
        refund: refund(orderGid, refundId, amount),
      });
      assert.equal(result.status, "PROCESSED");
    }

    const [reversals, ledger, updatedGrant] = await Promise.all([
      db.creditReversal.findMany({ where: { shop, creditGrantId: grant.id }, orderBy: { createdAt: "asc" } }),
      db.creditLedgerEntry.findMany({ where: { shop, creditGrantId: grant.id } }),
      db.creditGrant.findUnique({ where: { id: grant.id } }),
    ]);
    assert.deepEqual(reversals.map((row) => row.amount.toString()), ["2.5", "2.5", "5"]);
    assert.equal(ledger.length, 3);
    assert.equal(ledger.reduce((sum, row) => sum + Number(row.amount), 0), 10);
    assert.equal(updatedGrant.status, "REVERSED");
    assert.equal(updatedGrant.reversedAmount.toString(), "10");
    assert.equal(calls.length, 3);
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test("refund-before-fulfillment stays retryable until a grant exists", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `refund-before-fulfill-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;

  try {
    await db.merchant.create({ data: { shop } });
    const { admin, calls } = fixtureAdmin();
    const payload = refund(orderGid, suffix, "25.00");
    const pending = await processRefund({ db, admin, shop, webhookId: `webhook-${suffix}`, refund: payload });
    assert.equal(pending.status, "RETRY");
    assert.equal(calls.length, 0);

    await createGrant(db, { shop, orderGid, suffix });
    const recovered = await processRefund({ db, admin, shop, webhookId: `webhook-${suffix}`, refund: payload });
    assert.equal(recovered.status, "PROCESSED");
    assert.equal(calls.length, 1);
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test("a worker interruption after reservation becomes review-only and never replays an ambiguous debit", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `refund-interruption-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;
  const refundPayload = refund(orderGid, suffix, "25.00");

  try {
    await db.merchant.create({ data: { shop } });
    const grant = await createGrant(db, { shop, orderGid, suffix });
    const reservation = await db.creditReversal.create({
      data: {
        shop,
        refundGid: refundPayload.refundGid,
        webhookId: `refund-webhook:${suffix}`,
        orderGid,
        creditGrantId: grant.id,
        refundedBaseAmount: "25.00",
        amount: "2.50",
        currencyCode: "USD",
        status: "PROCESSING",
      },
    });
    await db.$executeRaw`UPDATE "CreditReversal" SET "updatedAt" = NOW() - INTERVAL '16 minutes' WHERE "id" = ${reservation.id}`;

    const { admin, calls } = fixtureAdmin();
    const first = await processRefund({ db, admin, shop, webhookId: `refund-webhook:${suffix}`, refund: refundPayload });
    const retry = await processRefund({ db, admin, shop, webhookId: `refund-webhook:${suffix}`, refund: refundPayload });
    const saved = await db.creditReversal.findUnique({ where: { id: reservation.id } });

    assert.equal(first.status, "REVIEW_REQUIRED");
    assert.equal(retry.status, "REVIEW_REQUIRED");
    assert.equal(saved.status, "REVIEW_REQUIRED");
    assert.equal(calls.length, 0);
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test.after(async () => {
  await rm(serviceBundle, { force: true });
});


async function createReviewReversal(db, { shop, grant, suffix, code = "PAYMENT_ONLY_REFUND_NO_LINE_ITEMS" }) {
  return db.creditReversal.create({ data: {
    shop, refundGid: `gid://shopify/Refund/${suffix}`,
    webhookId: `manual-review-webhook-${suffix}`, orderGid: grant.orderGid,
    creditGrantId: grant.id, refundedBaseAmount: "0", amount: "0",
    currencyCode: grant.currencyCode, status: "REVIEW_REQUIRED",
    errorMessage: code + ": Shopify refund has no merchandise refund line items.",
  } });
}
function manualAdmin({ balance = "10.00", currencyCode = "USD", debitDelayMs = 15 } = {}) {
  const calls = [];
  const admin = { graphql: async (query, options = {}) => {
    calls.push({ query, variables: options.variables });
    if (query.includes("CreditFlowManualStoreCreditBalance")) {
      return { ok: true, status: 200, json: async () => ({ data: { storeCreditAccount: {
        id: options.variables.id, balance: { amount: balance, currencyCode },
      } } }) };
    }
    await new Promise((resolve) => setTimeout(resolve, debitDelayMs));
    return { ok: true, status: 200, json: async () => ({ data: { storeCreditAccountDebit: {
      storeCreditAccountTransaction: { id: "gid://shopify/StoreCreditAccountDebitTransaction/manual-test" },
      userErrors: [],
    } } }) };
  } };
  return { admin, calls };
}

test("manual zero resolution records merchant reason and does not call Shopify debit", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `refund-manual-zero-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;
  try {
    await db.merchant.create({ data: { shop } });
    const grant = await createGrant(db, { shop, orderGid, suffix });
    const reversal = await createReviewReversal(db, { shop, grant, suffix });
    const { admin, calls } = manualAdmin();
    const result = await resolveRefundManually({
      db, admin, shop, reversalId: reversal.id, resolutionType: "NO_REVERSAL",
      reason: "Reviewed payment-only refund; no merchandise reward basis was refunded.",
      actorId: "test-merchant-100",
    });
    const [saved, audit, updatedGrant] = await Promise.all([
      db.creditReversal.findUnique({ where: { id: reversal.id } }),
      db.auditLog.findMany({ where: { shop, entityId: reversal.id }, orderBy: { createdAt: "asc" } }),
      db.creditGrant.findUnique({ where: { id: grant.id } }),
    ]);
    assert.equal(result.status, "RESOLVED");
    assert.equal(saved.status, "NO_REVERSAL");
    assert.equal(saved.amount.toString(), "0");
    assert.equal(saved.shopifyTransactionGid, null);
    assert.equal(calls.length, 0);
    assert.equal(updatedGrant.reversedAmount.toString(), "0");
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, "MANUAL_REFUND_RESOLUTION_ZERO");
    assert.equal(audit[0].reason, "Reviewed payment-only refund; no merchandise reward basis was refunded.");
    assert.equal(audit[0].actorId, "test-merchant-100");
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test("manual amount above remaining grant is rejected before Shopify access", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `refund-manual-cap-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;
  try {
    await db.merchant.create({ data: { shop } });
    const grant = await createGrant(db, { shop, orderGid, suffix });
    await db.creditGrant.update({ where: { id: grant.id }, data: { reversedAmount: "8.00", status: "PARTIALLY_REVERSED" } });
    await db.creditReversal.create({ data: {
      shop, refundGid: `gid://shopify/Refund/prior-${suffix}`,
      webhookId: `prior-webhook-${suffix}`, orderGid, creditGrantId: grant.id,
      refundedBaseAmount: "80", amount: "8", currencyCode: "USD", status: "REVERSED",
      shopifyTransactionGid: `gid://shopify/StoreCreditAccountDebitTransaction/prior-${suffix}`, processedAt: new Date(),
    } });
    const review = await createReviewReversal(db, { shop, grant, suffix });
    const { admin, calls } = manualAdmin();
    const result = await resolveRefundManually({
      db, admin, shop, reversalId: review.id, resolutionType: "MANUAL_REVERSAL",
      amount: "3.00", reason: "Reviewed refund lines and determined the exact remaining amount.",
      actorId: "test-merchant-101",
    });
    const saved = await db.creditReversal.findUnique({ where: { id: review.id } });
    assert.equal(result.status, "REJECTED");
    assert.match(result.message, /remaining unreversed reward of 2\.00 USD/);
    assert.equal(saved.status, "REVIEW_REQUIRED");
    assert.equal(calls.length, 0);
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test("manual reversal leaves insufficient available Store Credit in review", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `refund-manual-insufficient-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;
  try {
    await db.merchant.create({ data: { shop } });
    const grant = await createGrant(db, { shop, orderGid, suffix });
    const review = await createReviewReversal(db, { shop, grant, suffix });
    const { admin, calls } = manualAdmin({ balance: "1.00" });
    const result = await resolveRefundManually({
      db, admin, shop, reversalId: review.id, resolutionType: "MANUAL_REVERSAL",
      amount: "2.00", reason: "Order review confirms the manually selected reversal amount.",
      actorId: "test-merchant-102",
    });
    const [saved, updatedGrant] = await Promise.all([
      db.creditReversal.findUnique({ where: { id: review.id } }),
      db.creditGrant.findUnique({ where: { id: grant.id } }),
    ]);
    assert.equal(result.status, "REVIEW_REQUIRED");
    assert.match(result.message, /below the requested reversal amount/);
    assert.equal(saved.status, "REVIEW_REQUIRED");
    assert.match(saved.errorMessage, /^MANUAL_RESOLUTION_INSUFFICIENT_STORE_CREDIT:/);
    assert.equal(calls.filter((item) => item.query.includes("CreditFlowManualStoreCreditBalance")).length, 1);
    assert.equal(calls.filter((item) => item.query.includes("CreditFlowManualStoreCreditDebit")).length, 0);
    assert.equal(updatedGrant.reversedAmount.toString(), "0");
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test("concurrent duplicate manual resolutions issue exactly one Shopify debit and keep full audit trail", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `refund-manual-concurrent-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;
  try {
    await db.merchant.create({ data: { shop } });
    const grant = await createGrant(db, { shop, orderGid, suffix });
    const review = await createReviewReversal(db, { shop, grant, suffix });
    const { admin, calls } = manualAdmin({ debitDelayMs: 50 });
    const input = {
      db, admin, shop, reversalId: review.id, resolutionType: "MANUAL_REVERSAL",
      amount: "4.00",
      reason: "Reviewed the order and refund lines; exact eligible reward reversal is four dollars.",
      actorId: "test-merchant-103",
    };
    const [first, duplicate] = await Promise.all([
      resolveRefundManually(input), resolveRefundManually(input),
    ]);
    const [saved, updatedGrant, ledger, audit] = await Promise.all([
      db.creditReversal.findUnique({ where: { id: review.id } }),
      db.creditGrant.findUnique({ where: { id: grant.id } }),
      db.creditLedgerEntry.findMany({ where: { shop, creditGrantId: grant.id } }),
      db.auditLog.findMany({ where: { shop, entityId: review.id }, orderBy: { createdAt: "asc" } }),
    ]);
    assert.deepEqual([first.status, duplicate.status].sort(), ["CONFLICT", "RESOLVED"]);
    assert.equal(calls.filter((item) => item.query.includes("CreditFlowManualStoreCreditBalance")).length, 1);
    assert.equal(calls.filter((item) => item.query.includes("CreditFlowManualStoreCreditDebit")).length, 1);
    assert.equal(calls.find((item) => item.query.includes("CreditFlowManualStoreCreditDebit")).variables.id, grant.shopifyAccountGid);
    assert.equal(saved.status, "REVERSED");
    assert.equal(saved.amount.toString(), "4");
    assert.equal(saved.shopifyTransactionGid, "gid://shopify/StoreCreditAccountDebitTransaction/manual-test");
    assert.equal(updatedGrant.reversedAmount.toString(), "4");
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].direction, "DEBIT");
    assert.equal(ledger[0].shopifyTransactionGid, saved.shopifyTransactionGid);
    assert.equal(ledger[0].actorId, "test-merchant-103");
    assert.deepEqual(audit.map((row) => row.action), [
      "MANUAL_REFUND_RESOLUTION_STARTED", "MANUAL_REFUND_RESOLUTION_COMPLETED",
    ]);
    assert.equal(audit[1].reason, input.reason);
    assert.equal(audit[1].actorId, "test-merchant-103");
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});


test("automatic refund reversals queue the refund-adjustment email when merchant preference and reward notification are enabled", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `refund-auto-email-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;
  try {
    await db.merchant.create({ data: { shop } });
    await db.emailNotificationSettings.create({ data: { shop, issuedEmailMode: "CREDITFLOW_CUSTOM", reversalEmailEnabled: true, emailNotificationsEnabled: true } });
    const grant = await createGrant(db, { shop, orderGid, suffix });
    const { admin } = fixtureAdmin();
    const payload = refund(orderGid, suffix, "25.00");
    const result = await processRefund({ db, admin, shop, webhookId: `refund-email-webhook-${suffix}`, refund: payload });
    const notifications = await db.notification.findMany({ where: { shop, type: "CREDIT_REVERSED" } });
    assert.equal(result.status, "PROCESSED");
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].creditReversalId, (await db.creditReversal.findFirst({ where: { shop, creditGrantId: grant.id } })).id);
    assert.equal(notifications[0].status, "QUEUED");
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test("manual reversal queues an adjustment email only after explicit merchant opt-in", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `refund-manual-email-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;
  try {
    await db.merchant.create({ data: { shop } });
    await db.emailNotificationSettings.create({ data: { shop, issuedEmailMode: "CREDITFLOW_CUSTOM", reversalEmailEnabled: true, emailNotificationsEnabled: true } });
    const grant = await createGrant(db, { shop, orderGid, suffix });
    const review = await createReviewReversal(db, { shop, grant, suffix });
    const { admin } = manualAdmin();
    const result = await resolveRefundManually({
      db, admin, shop, reversalId: review.id, resolutionType: "MANUAL_REVERSAL",
      amount: "4.00", reason: "Reviewed refund lines and confirmed the exact manual reward debit.",
      actorId: "test-merchant-email-opt-in", notifyCustomer: true,
    });
    const notification = await db.notification.findUnique({ where: { creditReversalId: review.id } });
    assert.equal(result.status, "RESOLVED");
    assert.match(result.message, /email has been queued/);
    assert.equal(notification.type, "CREDIT_REVERSED");
    assert.equal(notification.status, "QUEUED");
    assert.equal(notification.metadata.manualResolution, true);
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test("manual reversal does not queue a customer email without opt-in, even if automatic refund emails are enabled", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "");
  const shop = `refund-manual-no-email-${suffix}.myshopify.com`;
  const orderGid = `gid://shopify/Order/${suffix}`;
  try {
    await db.merchant.create({ data: { shop } });
    await db.emailNotificationSettings.create({ data: { shop, issuedEmailMode: "CREDITFLOW_CUSTOM", reversalEmailEnabled: true, emailNotificationsEnabled: true } });
    const grant = await createGrant(db, { shop, orderGid, suffix });
    const review = await createReviewReversal(db, { shop, grant, suffix });
    const { admin } = manualAdmin();
    const result = await resolveRefundManually({
      db, admin, shop, reversalId: review.id, resolutionType: "MANUAL_REVERSAL",
      amount: "4.00", reason: "Reviewed refund lines and confirmed the exact manual reward debit.",
      actorId: "test-merchant-email-opt-out", notifyCustomer: false,
    });
    const notification = await db.notification.findUnique({ where: { creditReversalId: review.id } });
    assert.equal(result.status, "RESOLVED");
    assert.equal(notification, null);
    assert.match(result.message, /No customer email was sent/);
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
