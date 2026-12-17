import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { buildWebhookJobClaimSql } from "../app/domain/webhook-claim-sql.mjs";

const runDatabaseIntegrationTests = process.env.CREDITFLOW_RUN_DB_TESTS === "1";

function uniqueShop(label) {
  return `day2-${label}-${randomUUID().replaceAll("-", "")}.myshopify.com`;
}

test("fulfillment webhook IDs deduplicate per shop while identical IDs remain isolated across shops", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const shopA = uniqueShop("dedupe-a");
  const shopB = uniqueShop("dedupe-b");
  const webhookId = `day2-shared-${randomUUID()}`;
  const originalTriggeredAt = new Date("2026-12-17T08:00:00.000Z");
  const originalPayload = {
    name: "#D2-A",
    admin_graphql_api_id: "gid://shopify/Order/820001",
  };

  try {
    await db.merchant.createMany({ data: [{ shop: shopA }, { shop: shopB }] });

    const upsert = (shop, payload, triggeredAt, payloadHash) => db.webhookEvent.upsert({
      where: { shop_webhookId: { shop, webhookId } },
      create: {
        shop,
        webhookId,
        topic: "ORDERS_FULFILLED",
        apiVersion: "2026-10",
        status: "PROCESSED",
        payload,
        payloadHash,
        triggeredAt,
      },
      update: {},
    });

    await upsert(shopA, originalPayload, originalTriggeredAt, "payload-a-original");
    await upsert(
      shopA,
      { name: "#D2-A-REPLAY", admin_graphql_api_id: "gid://shopify/Order/820099" },
      new Date("2026-12-17T09:00:00.000Z"),
      "payload-a-replay",
    );
    await upsert(
      shopB,
      { name: "#D2-B", admin_graphql_api_id: "gid://shopify/Order/820002" },
      new Date("2026-12-17T10:00:00.000Z"),
      "payload-b",
    );

    const rows = await db.webhookEvent.findMany({
      where: { webhookId },
      orderBy: { shop: "asc" },
    });

    assert.equal(rows.length, 2, "one event per (shop, webhookId) must exist");
    const rowA = rows.find((row) => row.shop === shopA);
    const rowB = rows.find((row) => row.shop === shopB);
    assert.ok(rowA);
    assert.ok(rowB);
    assert.deepEqual(rowA.payload, originalPayload, "duplicate delivery must not overwrite the first payload");
    assert.equal(rowA.triggeredAt.getTime(), originalTriggeredAt.getTime());
    assert.deepEqual(rowB.payload, {
      name: "#D2-B",
      admin_graphql_api_id: "gid://shopify/Order/820002",
    });
    assert.notEqual(rowA.id, rowB.id);
  } finally {
    await db.webhookEvent.deleteMany({ where: { shop: { in: [shopA, shopB] } } });
    await db.merchant.deleteMany({ where: { shop: { in: [shopA, shopB] } } });
    await db.$disconnect();
  }
});

test("fulfillment queue preserves original event times and recovers stale worker leases and due retries", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const shop = uniqueShop("queue");
  const now = Date.now();
  const workerOne = `day2-worker-one-${randomUUID()}`;
  const workerTwo = `day2-worker-two-${randomUUID()}`;

  const ids = {
    stale: `day2-stale-${randomUUID()}`,
    fresh: `day2-fresh-${randomUUID()}`,
    future: `day2-future-${randomUUID()}`,
    receivedLaterEvent: `day2-received-later-${randomUUID()}`,
    receivedFirstEvent: `day2-received-first-${randomUUID()}`,
  };

  const createEvent = (webhookId, overrides = {}) => db.webhookEvent.create({
    data: {
      shop,
      webhookId,
      topic: "ORDERS_FULFILLED",
      apiVersion: "2026-10",
      status: "RECEIVED",
      payload: { admin_graphql_api_id: `gid://shopify/Order/${randomUUID()}` },
      receivedAt: new Date(now - 8 * 60_000),
      ...overrides,
    },
  });

  try {
    await db.merchant.create({ data: { shop } });

    const stale = await createEvent(ids.stale, {
      status: "PROCESSING",
      attemptCount: 1,
      lockedAt: new Date(now - 20 * 60_000),
      lockedBy: "crashed-worker",
      receivedAt: new Date(now - 12 * 60_000),
      triggeredAt: new Date(now - 25 * 60_000),
    });
    const fresh = await createEvent(ids.fresh, {
      status: "PROCESSING",
      attemptCount: 1,
      lockedAt: new Date(now - 2 * 60_000),
      lockedBy: "active-worker",
      receivedAt: new Date(now - 11 * 60_000),
    });
    const future = await createEvent(ids.future, {
      status: "RECEIVED",
      nextAttemptAt: new Date(now + 5 * 60_000),
      receivedAt: new Date(now - 10 * 60_000),
    });

    // A later occurrence was received first; an earlier occurrence arrived second.
    const laterOccurrence = await createEvent(ids.receivedFirstEvent, {
      triggeredAt: new Date(now - 3 * 60_000),
      receivedAt: new Date(now - 9 * 60_000),
    });
    const earlierOccurrence = await createEvent(ids.receivedLaterEvent, {
      triggeredAt: new Date(now - 30 * 60_000),
      receivedAt: new Date(now - 8 * 60_000),
    });

    const firstClaim = await db.$queryRawUnsafe(
      buildWebhookJobClaimSql(),
      10,
      workerOne,
    );

    const claimedIds = firstClaim.map((item) => item.id);
    assert.deepEqual(claimedIds, [stale.id, laterOccurrence.id, earlierOccurrence.id]);
    assert.ok(!claimedIds.includes(fresh.id), "a fresh worker lease must not be stolen");
    assert.ok(!claimedIds.includes(future.id), "a retry scheduled in the future must not be claimed");

    const claimedLater = firstClaim.find((item) => item.id === laterOccurrence.id);
    const claimedEarlier = firstClaim.find((item) => item.id === earlierOccurrence.id);
    assert.ok(claimedLater.triggeredAt > claimedEarlier.triggeredAt);
    assert.ok(claimedLater.receivedAt < claimedEarlier.receivedAt);
    for (const item of firstClaim) {
      assert.equal(item.attemptCount, item.id === stale.id ? 2 : 1);
    }

    // Simulate a transient worker failure and make its retry eligible.
    await db.webhookEvent.update({
      where: { id: stale.id },
      data: {
        status: "RECEIVED",
        nextAttemptAt: new Date(Date.now() - 1_000),
        lockedAt: null,
        lockedBy: null,
        lastError: "Simulated transient worker failure",
      },
    });

    const retryClaim = await db.$queryRawUnsafe(
      buildWebhookJobClaimSql(),
      10,
      workerTwo,
    );
    assert.equal(retryClaim.length, 1);
    assert.equal(retryClaim[0].id, stale.id);
    assert.equal(retryClaim[0].attemptCount, 3);

    // lockedBy is not selected into the worker payload; verify lease ownership
    // from the persisted queue row after the second worker's claim.
    const reclaimedRow = await db.webhookEvent.findUnique({
      where: { shop_webhookId: { shop, webhookId: ids.stale } },
      select: { status: true, lockedBy: true, lockedAt: true, attemptCount: true },
    });
    assert.ok(reclaimedRow);
    assert.equal(reclaimedRow.status, "PROCESSING");
    assert.equal(reclaimedRow.lockedBy, workerTwo);
    assert.ok(reclaimedRow.lockedAt instanceof Date);
    assert.equal(reclaimedRow.attemptCount, 3);
  } finally {
    await db.webhookEvent.deleteMany({ where: { shop } });
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});
