import test from "node:test";
import assert from "node:assert/strict";
import {
  expiryScanResetFields,
  hasExpiryReminderScheduleChanged,
  normalizeExpiryReminderDays,
} from "../app/domain/email-reminder-schedule.mjs";

test("expiry reminder days normalize supported values without changing their canonical order", () => {
  assert.deepEqual(normalizeExpiryReminderDays([1, 7, 3, 7, 99, "3"]), [7, 3, 1]);
  assert.deepEqual(normalizeExpiryReminderDays([]), []);
  assert.deepEqual(normalizeExpiryReminderDays(null), [7, 1]);
});

test("unchanged expiry settings preserve the active scan cursor and lease", () => {
  const previous = {
    issuedEmailMode: "CREDITFLOW_CUSTOM",
    expiryReminderEnabled: true,
    expiryReminderDays: [7, 1],
  };
  const next = {
    issuedEmailMode: "CREDITFLOW_CUSTOM",
    expiryReminderEnabled: true,
    expiryReminderDays: [1, 7, 7],
  };

  assert.equal(hasExpiryReminderScheduleChanged(previous, next), false);
  assert.deepEqual(expiryScanResetFields(false), {});
});

test("changing email mode, reminder enablement or reminder days resets the scan cursor and lease", () => {
  const previous = {
    issuedEmailMode: "CREDITFLOW_CUSTOM",
    expiryReminderEnabled: true,
    expiryReminderDays: [7, 1],
  };
  const changes = [
    { ...previous, issuedEmailMode: "SHOPIFY_NATIVE" },
    { ...previous, expiryReminderEnabled: false },
    { ...previous, expiryReminderDays: [3, 1] },
  ];
  const expectedReset = {
    lastExpiryScanAt: null,
    expiryScanInProgress: false,
    expiryScanCursor: null,
  };

  for (const next of changes) {
    assert.equal(hasExpiryReminderScheduleChanged(previous, next), true);
    assert.deepEqual(expiryScanResetFields(true), expectedReset);
  }
});


test("toggling the master email switch resets expiry scan progress", () => {
  const previous = {
    emailNotificationsEnabled: true,
    issuedEmailMode: "CREDITFLOW_CUSTOM",
    expiryReminderEnabled: true,
    expiryReminderDays: [7, 1],
  };
  const next = { ...previous, emailNotificationsEnabled: false };
  assert.equal(hasExpiryReminderScheduleChanged(previous, next), true);
  assert.deepEqual(expiryScanResetFields(true), {
    lastExpiryScanAt: null,
    expiryScanInProgress: false,
    expiryScanCursor: null,
  });
});

test("first-time email settings do not apply an unnecessary scan reset", () => {
  assert.equal(hasExpiryReminderScheduleChanged(null, {
    issuedEmailMode: "SHOPIFY_NATIVE",
    expiryReminderEnabled: false,
    expiryReminderDays: [7, 1],
  }), false);
  assert.deepEqual(expiryScanResetFields(false), {});
});
