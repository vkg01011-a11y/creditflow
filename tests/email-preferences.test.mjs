import test from "node:test";
import assert from "node:assert/strict";
import { isEmailTypeEnabled, shouldQueueManualReversalEmail } from "../app/domain/email-preferences.mjs";

test("credit-issued preference defaults on and can be disabled independently", () => {
  assert.equal(isEmailTypeEnabled({ emailNotificationsEnabled: true }, "CREDIT_ISSUED"), true);
  assert.equal(isEmailTypeEnabled({ emailNotificationsEnabled: true, issuedEmailEnabled: false }, "CREDIT_ISSUED"), false);
});

test("expiry reminders require their own enabled switch and do not depend on the issue-email switch", () => {
  assert.equal(isEmailTypeEnabled({ emailNotificationsEnabled: true, issuedEmailEnabled: false, expiryReminderEnabled: false }, "CREDIT_EXPIRING"), false);
  assert.equal(isEmailTypeEnabled({ emailNotificationsEnabled: true, issuedEmailEnabled: false, expiryReminderEnabled: true }, "CREDIT_EXPIRING"), true);
});

test("refund adjustment preference can be disabled independently", () => {
  assert.equal(isEmailTypeEnabled({ emailNotificationsEnabled: true }, "CREDIT_REVERSED"), true);
  assert.equal(isEmailTypeEnabled({ emailNotificationsEnabled: true, reversalEmailEnabled: false }, "CREDIT_REVERSED"), false);
  assert.equal(isEmailTypeEnabled({ emailNotificationsEnabled: false, reversalEmailEnabled: true }, "CREDIT_REVERSED"), false);
});

test("manual reversal email needs explicit opt-in, active refund preference and custom mode", () => {
  const enabled = { emailNotificationsEnabled: true, reversalEmailEnabled: true, issuedEmailMode: "CREDITFLOW_CUSTOM" };
  assert.equal(shouldQueueManualReversalEmail(enabled, true), true);
  assert.equal(shouldQueueManualReversalEmail(enabled, false), false);
  assert.equal(shouldQueueManualReversalEmail({ ...enabled, reversalEmailEnabled: false }, true), false);
  assert.equal(shouldQueueManualReversalEmail({ ...enabled, emailNotificationsEnabled: false }, true), false);
  assert.equal(shouldQueueManualReversalEmail({ ...enabled, issuedEmailMode: "SHOPIFY_NATIVE" }, true), false);
});
