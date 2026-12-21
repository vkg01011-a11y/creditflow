import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOverviewSetupStatuses,
  getOverviewActivityPresentation,
  getOverviewRewardIssuedTotal,
  getOverviewRedemptionTotal,
  OVERVIEW_WIDGET_PLACEMENTS,
  buildOverviewPerformanceSeries,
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
  assert.deepEqual(items.map((item) => item.label), ["Shopify connection", "Shopify permissions", "Reward emails", "Storefront widgets"]);
  assert.equal(items.find((item) => item.key === "permissions").status, "NEEDS_ATTENTION");
  assert.equal(items.find((item) => item.key === "permissions").description, "1 of 2 required permissions are ready.");
});

test("overview setup does not claim connection when Shopify configuration cannot be verified", () => {
  const items = buildOverviewSetupStatuses({
    connectionVerified: true,
    storeConfigVerified: false,
    scopeStatuses: [],
  });

  assert.equal(items.find((item) => item.key === "connection").status, "NEEDS_ATTENTION");
  assert.equal(items.find((item) => item.key === "permissions").status, "NEEDS_ATTENTION");
  assert.equal(items.find((item) => item.key === "permissions").description, "Shopify permissions could not be confirmed. Review your setup.");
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
  assert.match(enabledWithReward.description, /Confirm the app blocks are visible in your storefront/i);
  assert.equal(enabledWithReward.label, "Storefront widgets");
  assert.doesNotMatch(enabledWithReward.description, /theme app block|app-block|installation has not been verified/i);
});

test("native Store Credit categories distinguish credit and debit activity", () => {
  assert.deepEqual(getOverviewActivityPresentation("CREDITFLOW_ISSUED"), {
    description: "Store credit issued", detail: "Reward for order purchase", kind: "CREDIT", label: "Credit issued",
  });
  assert.equal(getOverviewActivityPresentation("OTHER_CREDIT").description, "Store credit added");
  assert.equal(getOverviewActivityPresentation("OTHER_DEBIT").description, "Store credit deducted");
  assert.equal(getOverviewActivityPresentation("REDEMPTION").kind, "DEBIT");
  assert.equal(getOverviewActivityPresentation("REFUND_REVERSAL").label, "Refund adjustment");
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


test("the Overview setup checklist has only Product, Cart and Checkout widget placements", () => {
  assert.deepEqual(OVERVIEW_WIDGET_PLACEMENTS, ["PRODUCT", "CART", "CHECKOUT"]);
});

test("the email master switch prevents Reward Emails from showing as configured", () => {
  const email = buildOverviewSetupStatuses({
    emailMode: "SHOPIFY_NATIVE",
    emailNotificationsEnabled: false,
  }).find((item) => item.key === "emails");
  assert.equal(email.status, "NOT_SET_UP");
  assert.equal(email.description, "Reward email notifications are turned off.");
});

test("redemption KPI uses successful checkout redemptions only and keeps currencies separate", () => {
  const summary = {
    byCurrency: {
      INR: {
        REDEMPTION: { amount: "28.50", count: 4 },
        EXPIRATION: { amount: "9.00", count: 2 },
      },
      USD: { REDEMPTION: { amount: "5.00", count: 1 } },
    },
  };
  assert.deepEqual(getOverviewRedemptionTotal(summary, "INR"), {
    amount: "28.50", count: 4, available: true,
  });
  assert.deepEqual(getOverviewRedemptionTotal(summary, "USD"), {
    amount: "5.00", count: 1, available: true,
  });
});

test("redemption KPI is unavailable rather than partial when Shopify coverage is incomplete", () => {
  const summary = { byCurrency: { INR: { REDEMPTION: { amount: "28.50", count: 4 } } } };
  assert.deepEqual(getOverviewRedemptionTotal(summary, "INR", { available: false }), {
    amount: null, count: null, available: false,
  });
  assert.deepEqual(getOverviewRedemptionTotal(summary, null), {
    amount: null, count: null, available: false,
  });
});


test("overview performance series uses actual reward and redemption transactions", () => {
  const transactions = [
    {
      id: "reward-1",
      __typename: "StoreCreditAccountCreditTransaction",
      createdAt: "2026-12-01T10:00:00.000Z",
      amount: { amount: "2.50", currencyCode: "INR" },
    },
    {
      id: "other-credit",
      __typename: "StoreCreditAccountCreditTransaction",
      createdAt: "2026-12-01T11:00:00.000Z",
      amount: { amount: "9.00", currencyCode: "INR" },
    },
    {
      id: "redemption-1",
      __typename: "StoreCreditAccountDebitTransaction",
      event: "ORDER_PAYMENT",
      origin: { __typename: "OrderTransaction" },
      createdAt: "2026-12-02T10:00:00.000Z",
      amount: { amount: "-1.25", currencyCode: "INR" },
    },
    {
      id: "other-currency",
      __typename: "StoreCreditAccountCreditTransaction",
      createdAt: "2026-12-03T10:00:00.000Z",
      amount: { amount: "50.00", currencyCode: "USD" },
    },
    {
      id: "outside-range",
      __typename: "StoreCreditAccountCreditTransaction",
      createdAt: "2026-12-08T00:00:00.000Z",
      amount: { amount: "100.00", currencyCode: "INR" },
    },
  ];

  const series = buildOverviewPerformanceSeries(transactions, {
    currencyCode: "INR",
    start: "2026-12-01T00:00:00.000Z",
    endExclusive: "2026-12-08T00:00:00.000Z",
    timeZone: "UTC",
    creditFlowTransactionIds: new Set(["reward-1"]),
  });

  assert.equal(series.length, 7);
  assert.equal(series[0].issued, 2.5);
  assert.equal(series[1].redeemed, 1.25);
  assert.equal(series.reduce((total, point) => total + point.issued, 0), 2.5);
  assert.equal(series.reduce((total, point) => total + point.redeemed, 0), 1.25);
  assert.ok(series.every((point) => typeof point.label === "string" && point.label.length > 0));
});

test("overview performance series is unavailable for invalid currency or date bounds", () => {
  assert.equal(buildOverviewPerformanceSeries([], {
    currencyCode: null,
    start: "2026-12-01T00:00:00.000Z",
    endExclusive: "2026-12-02T00:00:00.000Z",
  }), null);
  assert.equal(buildOverviewPerformanceSeries([], {
    currencyCode: "INR",
    start: "2026-12-02T00:00:00.000Z",
    endExclusive: "2026-12-01T00:00:00.000Z",
  }), null);
});
