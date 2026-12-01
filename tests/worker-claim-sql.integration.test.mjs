import test from "node:test";
import assert from "node:assert/strict";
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
