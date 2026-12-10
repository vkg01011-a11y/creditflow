import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNotificationJobClaimSql,
  buildPrivacyJobClaimSql,
} from "../app/domain/worker-claim-sql.mjs";

test("privacy claim SQL only updates columns present on PrivacyRequest", () => {
  const sql = buildPrivacyJobClaimSql();
  assert.match(sql, /UPDATE "PrivacyRequest" AS item/);
  assert.match(sql, /"attemptCount" = item\."attemptCount" \+ 1/);
  assert.match(sql, /"lockedAt" = NOW\(\)/);
  assert.doesNotMatch(sql, /"firstAttemptAt"/);
});

test("notification claim SQL initializes firstAttemptAt without overwriting it on retries", () => {
  const sql = buildNotificationJobClaimSql();
  assert.match(sql, /"firstAttemptAt" = COALESCE\(item\."firstAttemptAt", NOW\(\)\)/);
  assert.match(sql, /RETURNING[\s\S]*"firstAttemptAt"/);
});

test("notification claim SQL keeps excluded-shop parameter numbering aligned", () => {
  const sql = buildNotificationJobClaimSql(2);
  assert.match(sql, /NOT \("shop" IN \(\$3, \$4\)\)/);
});
