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
const serviceBundle = path.join(cacheDirectory, `expiry-scan-db-${process.pid}.mjs`);
await build({
  entryPoints: [path.resolve("app/services/email-notifications.server.ts")],
  outfile: serviceBundle,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
});
const { queueExpiringCreditNotifications } = await import(pathToFileURL(serviceBundle).href);

const DAY_MS = 24 * 60 * 60 * 1000;

function makeShop() {
  return `expiry-scan-${randomUUID().replaceAll("-", "")}.myshopify.com`;
}

async function createExpiryFixture(db, shop, count, now, { expiresInDays = 5, reminderDays = [7, 1] } = {}) {
  await db.merchant.create({ data: { shop } });
  await db.emailNotificationSettings.create({
    data: {
      shop,
      issuedEmailMode: "CREDITFLOW_CUSTOM",
      expiryReminderEnabled: true,
      expiryReminderDays: reminderDays,
    },
  });

  const suffix = randomUUID().replaceAll("-", "");
  const expiresAt = new Date(now.getTime() + expiresInDays * DAY_MS);
  const grants = Array.from({ length: count }, (_value, index) => ({
    shop,
    eventKey: `expiry-scan:${suffix}:${index}`,
    customerGid: `gid://shopify/Customer/${suffix}${index}`,
    orderGid: `gid://shopify/Order/${suffix}${index}`,
    amount: "10.00",
    currencyCode: "USD",
    status: "ISSUED",
    shopifyAccountGid: `gid://shopify/StoreCreditAccount/${suffix}${index}`,
    shopifyTransactionGid: `gid://shopify/StoreCreditAccountCreditTransaction/${suffix}${index}`,
    rewardBaseAmount: "100.00",
    issuedAt: now,
    expiresAt,
    ruleSnapshot: { version: 2, notifyCustomer: true },
  }));
  await db.creditGrant.createMany({ data: grants });
}

test("one-day expiry reminders are rescanned on the five-minute worker cadence", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const shop = makeShop();
  const firstRunAt = new Date("2026-12-02T08:00:00.000Z");
  const tooSoonAt = new Date(firstRunAt.getTime() + 60_000);
  const nextWorkerRunAt = new Date(firstRunAt.getTime() + 5 * 60_000);

  try {
    await createExpiryFixture(db, shop, 1, firstRunAt, {
      expiresInDays: 1,
      reminderDays: [1],
    });

    const first = await queueExpiringCreditNotifications(db, firstRunAt);
    assert.equal(first.queued, 1);

    const tooSoon = await queueExpiringCreditNotifications(db, tooSoonAt);
    assert.equal(tooSoon.queued, 0);
    const afterTooSoon = await db.emailNotificationSettings.findUnique({ where: { shop } });
    assert.equal(afterTooSoon.lastExpiryScanAt.getTime(), firstRunAt.getTime());

    const nextRun = await queueExpiringCreditNotifications(db, nextWorkerRunAt);
    assert.equal(nextRun.queued, 0);
    const afterNextRun = await db.emailNotificationSettings.findUnique({ where: { shop } });
    assert.equal(afterNextRun.lastExpiryScanAt.getTime(), nextWorkerRunAt.getTime());

    const notifications = await db.notification.findMany({
      where: { shop, type: "CREDIT_EXPIRING" },
      select: { dedupeKey: true, metadata: true },
    });
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].metadata.reminderDays, 1);
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test("expiry reminder scan persists its cursor and completes the next bounded page without duplicates", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const shop = makeShop();
  const firstRunAt = new Date("2026-12-01T08:00:00.000Z");
  const secondRunAt = new Date(firstRunAt.getTime() + 60_000);

  try {
    await createExpiryFixture(db, shop, 1_100, firstRunAt);

    const first = await queueExpiringCreditNotifications(db, firstRunAt);
    assert.equal(first.queued, 1_000);

    const afterFirst = await db.emailNotificationSettings.findUnique({ where: { shop } });
    assert.ok(afterFirst.expiryScanCursor);
    assert.equal(afterFirst.expiryScanInProgress, false);
    assert.equal(afterFirst.lastExpiryScanAt.getTime(), firstRunAt.getTime());

    const second = await queueExpiringCreditNotifications(db, secondRunAt);
    assert.equal(second.queued, 100);

    const [afterSecond, notificationCount, distinctDedupeKeys] = await Promise.all([
      db.emailNotificationSettings.findUnique({ where: { shop } }),
      db.notification.count({ where: { shop, type: "CREDIT_EXPIRING" } }),
      db.notification.findMany({
        where: { shop, type: "CREDIT_EXPIRING" },
        select: { dedupeKey: true },
        distinct: ["dedupeKey"],
      }),
    ]);
    assert.equal(notificationCount, 1_100);
    assert.equal(distinctDedupeKeys.length, 1_100);
    assert.equal(afterSecond.expiryScanCursor, null);
    assert.equal(afterSecond.expiryScanInProgress, false);
    assert.equal(afterSecond.lastExpiryScanAt.getTime(), secondRunAt.getTime());
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test("expiry reminder scan resumes from the persisted cursor after a simulated mid-scan failure", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const shop = makeShop();
  const firstRunAt = new Date("2026-12-01T09:00:00.000Z");
  const retryAt = new Date(firstRunAt.getTime() + 60_000);

  try {
    await createExpiryFixture(db, shop, 600, firstRunAt);

    const originalGrantDelegate = db.creditGrant;
    const originalFindMany = originalGrantDelegate.findMany.bind(originalGrantDelegate);
    let findManyCalls = 0;
    const faultInjectingDelegate = new Proxy(originalGrantDelegate, {
      get(target, property, receiver) {
        if (property === "findMany") {
          return async (...args) => {
            findManyCalls += 1;
            if (findManyCalls === 2) {
              throw new Error("Simulated worker interruption after the first persisted page.");
            }
            return originalFindMany(...args);
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const scanDb = {
      emailNotificationSettings: db.emailNotificationSettings,
      creditGrant: faultInjectingDelegate,
      notification: db.notification,
    };

    const interrupted = await queueExpiringCreditNotifications(scanDb, firstRunAt);
    assert.equal(interrupted.queued, 500);

    const afterInterruption = await db.emailNotificationSettings.findUnique({ where: { shop } });
    assert.ok(afterInterruption.expiryScanCursor);
    assert.equal(afterInterruption.expiryScanInProgress, false);
    assert.equal(afterInterruption.lastExpiryScanAt, null);

    const resumed = await queueExpiringCreditNotifications(db, retryAt);
    assert.equal(resumed.queued, 100);

    const [finalSettings, notificationCount, distinctDedupeKeys] = await Promise.all([
      db.emailNotificationSettings.findUnique({ where: { shop } }),
      db.notification.count({ where: { shop, type: "CREDIT_EXPIRING" } }),
      db.notification.findMany({
        where: { shop, type: "CREDIT_EXPIRING" },
        select: { dedupeKey: true },
        distinct: ["dedupeKey"],
      }),
    ]);
    assert.equal(notificationCount, 600);
    assert.equal(distinctDedupeKeys.length, 600);
    assert.equal(finalSettings.expiryScanCursor, null);
    assert.equal(finalSettings.expiryScanInProgress, false);
    assert.equal(finalSettings.lastExpiryScanAt.getTime(), retryAt.getTime());
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});

test.after(async () => {
  await rm(serviceBundle, { force: true });
});
