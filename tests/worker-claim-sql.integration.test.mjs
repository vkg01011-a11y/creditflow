import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import {
  buildNotificationJobClaimSql,
  buildPrivacyJobClaimSql,
} from "../app/domain/worker-claim-sql.mjs";

const runDatabaseIntegrationTests = process.env.CREDITFLOW_RUN_DB_TESTS === "1";

test("worker queue claim SQL matches the migrated PostgreSQL schema", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();

  try {
    // LIMIT 0 validates the complete UPDATE/RETURNING statements against the
    // real schema without claiming or mutating any queued merchant work.
    const privacyRows = await db.$queryRawUnsafe(
      buildPrivacyJobClaimSql(),
      0,
      "worker-claim-regression-test",
    );
    assert.deepEqual(privacyRows, []);

    const notificationRows = await db.$queryRawUnsafe(
      buildNotificationJobClaimSql(0),
      0,
      "worker-claim-regression-test",
    );
    assert.deepEqual(notificationRows, []);

    // Also validate parameter numbering when privacy work excludes shops from
    // customer-email delivery.
    const excludedShopRows = await db.$queryRawUnsafe(
      buildNotificationJobClaimSql(2),
      0,
      "worker-claim-regression-test",
      "first-excluded.myshopify.com",
      "second-excluded.myshopify.com",
    );
    assert.deepEqual(excludedShopRows, []);
  } finally {
    await db.$disconnect();
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { buildNotificationJobClaimSql } from "../app/domain/worker-claim-sql.mjs";

const runDatabaseIntegrationTests = process.env.CREDITFLOW_RUN_DB_TESTS === "1";

test("notification claim persists firstAttemptAt unchanged across a retry claim", {
  skip: !runDatabaseIntegrationTests,
}, async () => {
  const db = new PrismaClient();
  const shop = `notification-retry-${randomUUID().replaceAll("-", "")}.myshopify.com`;
  const notificationId = `notification-retry-${randomUUID()}`;

  try {
    await db.$transaction(async (tx) => {
      await tx.merchant.create({ data: { shop } });
      await tx.notification.create({
        data: {
          id: notificationId,
          shop,
          customerGid: "gid://shopify/Customer/987654321",
          dedupeKey: `notification-retry:${notificationId}`,
          type: "CREDIT_ISSUED",
          status: "QUEUED",
          templateKey: "CREDIT_ISSUED",
          metadata: { issuedEmailMode: "CREDITFLOW_CUSTOM" },
        },
      });

      const firstClaim = await tx.$queryRawUnsafe(
        buildNotificationJobClaimSql(0),
        1,
        "notification-retry-worker-first",
      );
      const first = firstClaim.find((item) => item.id === notificationId);
      assert.ok(first, "the queued notification must be claimed");
      assert.equal(first.attemptCount, 1);
      assert.ok(first.firstAttemptAt instanceof Date);
      const originalFirstAttemptAt = first.firstAttemptAt.getTime();

      await tx.notification.update({
        where: { id: notificationId },
        data: {
          status: "QUEUED",
          scheduledAt: new Date(Date.now() - 60_000),
          lockedAt: null,
          lockedBy: null,
          lastError: "Simulated transient provider timeout.",
        },
      });

      const secondClaim = await tx.$queryRawUnsafe(
        buildNotificationJobClaimSql(0),
        1,
        "notification-retry-worker-second",
      );
      const second = secondClaim.find((item) => item.id === notificationId);
      assert.ok(second, "the retry notification must be claimed again");
      assert.equal(second.attemptCount, 2);
      assert.ok(second.firstAttemptAt instanceof Date);
      assert.equal(second.firstAttemptAt.getTime(), originalFirstAttemptAt);
    });
  } finally {
    await db.merchant.deleteMany({ where: { shop } });
    await db.$disconnect();
  }
});