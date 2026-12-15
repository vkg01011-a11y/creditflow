import test from "node:test";
import assert from "node:assert/strict";

import { calculateReward } from "../app/domain/reward-engine.mjs";

function makeRule(overrides = {}) {
  return {
    enabled: true,
    rewardType: "PERCENTAGE",
    rewardBase: "ORDER_SUBTOTAL",
    percentage: "5.00",
    fixedAmount: null,
    minimumOrderValue: null,
    maximumReward: null,
    requirePrepaid: false,
    productMode: "ALL",
    productIds: [],
    ...overrides,
  };
}

test("fixed reward issues the configured amount in the order currency", () => {
  const result = calculateReward({
    orderSubtotal: "100.00",
    eligibleSubtotal: "40.00",
    currencyCode: "INR",
    paymentStatus: "PREPAID",
    rule: makeRule({
      rewardType: "FIXED",
      fixedAmount: "14.99",
      rewardBase: "ORDER_SUBTOTAL",
    }),
  });

  assert.equal(result.eligible, true);
  assert.equal(result.reason, "REWARD_CALCULATED");
  assert.equal(result.amount, "14.99");
  assert.equal(result.amountMinorUnits, "1499");
  assert.equal(result.currencyCode, "INR");
});

test("fixed reward can be capped without being converted into a percentage", () => {
  const result = calculateReward({
    orderSubtotal: "500.00",
    currencyCode: "INR",
    rule: makeRule({
      rewardType: "FIXED",
      fixedAmount: "25.00",
      maximumReward: "10.00",
    }),
  });

  assert.equal(result.eligible, true);
  assert.equal(result.amount, "10.00");
});

test("percentage reward uses order subtotal when reward base is ORDER_SUBTOTAL", () => {
  const result = calculateReward({
    orderSubtotal: "500.00",
    eligibleSubtotal: "150.00",
    currencyCode: "INR",
    rule: makeRule({
      percentage: "10.00",
      rewardBase: "ORDER_SUBTOTAL",
    }),
  });

  assert.equal(result.eligible, true);
  assert.equal(result.amount, "50.00");
});

test("percentage reward uses post-discount eligible subtotal for ELIGIBLE_ITEMS", () => {
  const result = calculateReward({
    orderSubtotal: "500.00",
    eligibleSubtotal: "180.00",
    currencyCode: "INR",
    rule: makeRule({
      percentage: "5.00",
      rewardBase: "ELIGIBLE_ITEMS",
    }),
  });

  assert.equal(result.eligible, true);
  assert.equal(result.amount, "9.00");
});

test("percentage reward rounds down to the currency minor unit", () => {
  const result = calculateReward({
    orderSubtotal: "19.99",
    currencyCode: "USD",
    rule: makeRule({ percentage: "2.50" }),
  });

  assert.equal(result.eligible, true);
  assert.equal(result.amount, "0.49");
  assert.equal(result.amountMinorUnits, "49");
});

test("minimum order value is inclusive at the threshold and rejects below it", () => {
  const rule = makeRule({ minimumOrderValue: "100.00" });
  const atThreshold = calculateReward({
    orderSubtotal: "100.00",
    currencyCode: "INR",
    rule,
  });
  const belowThreshold = calculateReward({
    orderSubtotal: "99.99",
    currencyCode: "INR",
    rule,
  });

  assert.equal(atThreshold.eligible, true);
  assert.equal(atThreshold.amount, "5.00");
  assert.equal(belowThreshold.eligible, false);
  assert.equal(belowThreshold.reason, "MINIMUM_ORDER_VALUE_NOT_MET");
  assert.equal(belowThreshold.amount, "0.00");
});

test("prepaid-only rule rejects COD and unknown payment status", () => {
  const rule = makeRule({ requirePrepaid: true });
  const cod = calculateReward({
    orderSubtotal: "100.00",
    currencyCode: "INR",
    paymentStatus: "COD",
    rule,
  });
  const unknown = calculateReward({
    orderSubtotal: "100.00",
    currencyCode: "INR",
    paymentStatus: "UNKNOWN",
    rule,
  });

  assert.equal(cod.eligible, false);
  assert.equal(cod.reason, "PREPAID_PAYMENT_REQUIRED");
  assert.equal(unknown.eligible, false);
  assert.equal(unknown.reason, "PREPAID_PAYMENT_REQUIRED");
});

test("zero fixed reward and zero reward base never qualify", () => {
  const zeroReward = calculateReward({
    orderSubtotal: "100.00",
    currencyCode: "INR",
    rule: makeRule({ rewardType: "FIXED", fixedAmount: "0.00" }),
  });
  const zeroBase = calculateReward({
    orderSubtotal: "0.00",
    currencyCode: "INR",
    rule: makeRule({ rewardType: "FIXED", fixedAmount: "5.00" }),
  });

  assert.equal(zeroReward.eligible, false);
  assert.equal(zeroReward.reason, "CALCULATED_REWARD_IS_ZERO");
  assert.equal(zeroBase.eligible, false);
  assert.equal(zeroBase.reason, "NO_ELIGIBLE_VALUE");
});

test("fixed reward preserves currencies with three and zero fraction digits", () => {
  const threeDecimal = calculateReward({
    orderSubtotal: "10.000",
    currencyCode: "KWD",
    rule: makeRule({ rewardType: "FIXED", fixedAmount: "1.250" }),
  });
  const zeroDecimal = calculateReward({
    orderSubtotal: "10",
    currencyCode: "JPY",
    rule: makeRule({ rewardType: "FIXED", fixedAmount: "2" }),
  });

  assert.equal(threeDecimal.amount, "1.250");
  assert.equal(zeroDecimal.amount, "2");
});
