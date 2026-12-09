import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOverviewSetupStatuses,
  getOverviewActivityPresentation,
  getOverviewRewardIssuedTotal,
} from "../app/domain/overview-dashboard.mjs";

test("overview setup uses verified connection and all required permission statuses", () => {
  const items = buildOverviewSetupStatuses({
    connectionVerified: true,
    storeConfigVerified: true,
    scopeStatuses: [
      { handle: "read_orders", status: "VERIFIED" },
      { handle: "read_customers", status: "MISSING" },
    ],
    emailMode: "SHOPIFY_NATIVE",
    widgets: [],
  });

  assert.equal(items.find((item) => item.key === "connection").status, "CONNECTED");
  assert.deepEqual(items.map((item) => item.label), ["Shopify connected", "Shopify access", "Reward emails", "Storefront display"]);
  assert.equal(items.find((item) => item.key === "permissions").status, "NEEDS_ATTENTION");
  assert.equal(items.find((item) => item.key === "permissions").description, "1 of 2 Shopify permissions are ready.");
});

test("overview setup does not claim connection when Shopify configuration cannot be verified", () => {
  const items = buildOverviewSetupStatuses({
    connectionVerified: true,
    storeConfigVerified: false,
    scopeStatuses: [],
  });

  assert.equal(items.find((item) => item.key === "connection").status, "NEEDS_ATTENTION");
  assert.equal(items.find((item) => item.key === "permissions").status, "NEEDS_ATTENTION");
  assert.equal(items.find((item) => item.key === "permissions").description, "Shopify access could not be confirmed. Review your setup.");
});

test("customer email status reflects provider configuration and disabled delivery", () => {
  const customMissing = buildOverviewSetupStatuses({
    emailMode: "CREDITFLOW_CUSTOM",
    emailProviderConfigured: false,
  }).find((item) => item.key === "emails");
  const customReady = buildOverviewSetupStatuses({
    emailMode: "CREDITFLOW_CUSTOM",
    emailProviderConfigured: true,
    expiryReminderEnabled: true,
  }).find((item) => item.key === "emails");
  const disabled = buildOverviewSetupStatuses({
    emailMode: "DISABLED",
  }).find((item) => item.key === "emails");

  assert.equal(customMissing.status, "NEEDS_ATTENTION");
  assert.equal(customReady.status, "CONFIGURED");
  assert.equal(disabled.status, "NOT_SET_UP");
});

test("widget status is derived from enabled placements and active reward availability", () => {
  const noWidgets = buildOverviewSetupStatuses({ widgets: [] }).find((item) => item.key === "widgets");
  const enabledNoReward = buildOverviewSetupStatuses({
    widgets: [{ enabled: true, placements: ["PRODUCT", "CART"] }],
    activeRewardCount: 0,
  }).find((item) => item.key === "widgets");
  const enabledWithReward = buildOverviewSetupStatuses({
    widgets: [{ enabled: true, placements: ["PRODUCT", "CART"] }],
    activeRewardCount: 1,
  }).find((item) => item.key === "widgets");

  assert.equal(noWidgets.status, "NOT_SET_UP");
  assert.equal(enabledNoReward.status, "NEEDS_ATTENTION");
  assert.equal(enabledWithReward.status, "UNVERIFIED");
  assert.match(enabledWithReward.description, /Check that your reward message is showing on your storefront/i);
  assert.equal(enabledWithReward.label, "Storefront display");
  assert.doesNotMatch(enabledWithReward.description, /theme app block|app-block|installation has not been verified/i);
});

test("native Store Credit categories distinguish credit and debit activity", () => {
  assert.deepEqual(getOverviewActivityPresentation("CREDITFLOW_ISSUED"), {
    description: "Pikmora Perks reward issued", kind: "CREDIT", label: "Credit",
  });
  assert.equal(getOverviewActivityPresentation("OTHER_CREDIT").description, "Customer Store Credit added");
  assert.equal(getOverviewActivityPresentation("OTHER_DEBIT").description, "Customer Store Credit deducted");
  assert.equal(getOverviewActivityPresentation("REDEMPTION").kind, "DEBIT");
  assert.equal(getOverviewActivityPresentation("REFUND_REVERSAL").label, "Debit");
  assert.equal(getOverviewActivityPresentation("UNCLASSIFIED").kind, "UNKNOWN");
});

test("reward issued total reads only the store currency and never mixes currencies", () => {
  const summary = {
    byCurrency: {
      INR: { CREDITFLOW_ISSUED: { amount: "125.00", count: 4 } },
      USD: { CREDITFLOW_ISSUED: { amount: "5.00", count: 2 } },
    },
  };

  assert.deepEqual(getOverviewRewardIssuedTotal(summary, "INR"), { amount: "125.00", count: 4 });
  assert.deepEqual(getOverviewRewardIssuedTotal(summary, "EUR"), { amount: "0", count: 0 });
});
