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
const { processRefund } = await import(pathToFileURL(serviceBundle).href);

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
