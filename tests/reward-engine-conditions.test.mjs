
import test from "node:test";
import assert from "node:assert/strict";

import {
  calculateEligibleLineSubtotal,
  matchesRuleConditions,
} from "../app/domain/reward-engine.mjs";

const order = {
  tags: "VIP, Summer Sale",
  discount_codes: [{ code: "WELCOME10" }],
  line_items: [
    { quantity: 2 },
    { quantity: 1 },
  ],
  shipping_address: {
    country_code: "IN",
  },
};

const base = {
  order,
  orderSubtotal: "10000.00",
  currencyCode: "INR",
  paymentStatus: "PREPAID",
  customer: {
    tags: ["VIP", "Returning"],
    numberOfOrders: "5",
  },
};

test("AND requires every condition to match", () => {
  const matched = matchesRuleConditions({
    ...base,
    conditions: {
      version: 1,
      logic: "AND",
      rules: [
        {
          field: "ORDER_SUBTOTAL",
          operator: "GREATER_THAN_OR_EQUAL",
          value: "5000",
        },
        {
          field: "ITEM_QUANTITY",
          operator: "GREATER_THAN",
          value: "2",
        },
        {
          field: "PAYMENT_STATUS",
          operator: "EQUALS",
          value: "PREPAID",
        },
      ],
    },
  });

  assert.equal(matched, true);
});

test("AND fails when one condition does not match", () => {
  const matched = matchesRuleConditions({
    ...base,
    conditions: {
      version: 1,
      logic: "AND",
      rules: [
        {
          field: "ORDER_SUBTOTAL",
          operator: "GREATER_THAN_OR_EQUAL",
          value: "5000",
        },
        {
          field: "ITEM_QUANTITY",
          operator: "GREATER_THAN",
          value: "5",
        },
      ],
    },
  });

  assert.equal(matched, false);
});

test("OR passes when at least one condition matches", () => {
  const matched = matchesRuleConditions({
    ...base,
    conditions: {
      version: 1,
      logic: "OR",
      rules: [
        {
          field: "ORDER_SUBTOTAL",
          operator: "GREATER_THAN",
          value: "50000",
        },
        {
          field: "ITEM_QUANTITY",
          operator: "GREATER_THAN_OR_EQUAL",
          value: "3",
        },
      ],
    },
  });

  assert.equal(matched, true);
});

test("matches customer tags", () => {
  const matched = matchesRuleConditions({
    ...base,
    conditions: {
      version: 1,
      logic: "AND",
      rules: [
        {
          field: "CUSTOMER_TAG",
          operator: "CONTAINS",
          value: "vip",
        },
      ],
    },
  });

  assert.equal(matched, true);
});

test("matches customer order count", () => {
  const matched = matchesRuleConditions({
    ...base,
    conditions: {
      version: 1,
      logic: "AND",
      rules: [
        {
          field: "CUSTOMER_ORDER_COUNT",
          operator: "GREATER_THAN_OR_EQUAL",
          value: "5",
        },
      ],
    },
  });

  assert.equal(matched, true);
});

test("preserves total-order count semantics and separately evaluates prior orders", () => {
  const customer = { ...base.customer, numberOfOrders: 5, previousOrderCount: 4 };
  assert.equal(matchesRuleConditions({
    ...base,
    customer,
    conditions: { version: 1, logic: "AND", rules: [{ field: "CUSTOMER_ORDER_COUNT", operator: "EQUALS", value: "5" }] },
  }), true);
  assert.equal(matchesRuleConditions({
    ...base,
    customer,
    conditions: { version: 2, logic: "AND", groups: [{ logic: "AND", rules: [{ field: "CUSTOMER_PREVIOUS_ORDER_COUNT", operator: "EQUALS", value: "4" }] }] },
  }), true);
});

test("evaluates days since previous order and fails closed when history is unavailable", () => {
  assert.equal(matchesRuleConditions({
    ...base,
    customer: { ...base.customer, daysSincePreviousOrder: 60 },
    conditions: { version: 2, logic: "AND", groups: [{ logic: "AND", rules: [{ field: "DAYS_SINCE_PREVIOUS_ORDER", operator: "GREATER_THAN_OR_EQUAL", value: "60" }] }] },
  }), true);
  assert.equal(matchesRuleConditions({
    ...base,
    customer: { ...base.customer, daysSincePreviousOrder: null },
    conditions: { version: 2, logic: "AND", groups: [{ logic: "AND", rules: [{ field: "DAYS_SINCE_PREVIOUS_ORDER", operator: "GREATER_THAN_OR_EQUAL", value: "60" }] }] },
  }), false);
});

test("collection filters include and exclude only known matching line collections", () => {
  const lineItems = [
    { product_id: "101", quantity: 1, price: "100", total_discount: "0" },
    { product_id: "202", quantity: 1, price: "50", total_discount: "0" },
  ];
  const membership = { "101": ["7"], "202": [] };
  assert.equal(calculateEligibleLineSubtotal(lineItems, { productMode: "ALL", collectionMode: "INCLUDE", collectionIds: ["7"] }, "USD", membership), "100.00");
  assert.equal(calculateEligibleLineSubtotal(lineItems, { productMode: "ALL", collectionMode: "EXCLUDE", collectionIds: ["7"] }, "USD", membership), "50.00");
  assert.equal(calculateEligibleLineSubtotal(lineItems, { productMode: "ALL", collectionMode: "INCLUDE", collectionIds: ["7"] }, "USD", { "101": null, "202": [] }), "0.00");
});

test("customer conditions fail closed when customer data is missing", () => {
  const matched = matchesRuleConditions({
    ...base,
    customer: null,
    conditions: {
      version: 1,
      logic: "AND",
      rules: [
        {
          field: "CUSTOMER_TAG",
          operator: "NOT_CONTAINS",
          value: "blocked",
        },
      ],
    },
  });

  assert.equal(matched, false);
});

test("matches order tags and discount codes", () => {
  const matched = matchesRuleConditions({
    ...base,
    conditions: {
      version: 1,
      logic: "AND",
      rules: [
        {
          field: "ORDER_TAG",
          operator: "CONTAINS",
          value: "summer sale",
        },
        {
          field: "DISCOUNT_CODE",
          operator: "CONTAINS",
          value: "welcome10",
        },
      ],
    },
  });

  assert.equal(matched, true);
});

test("matches shipping country codes", () => {
  const matched = matchesRuleConditions({
    ...base,
    conditions: {
      version: 1,
      logic: "AND",
      rules: [
        {
          field: "SHIPPING_COUNTRY",
          operator: "EQUALS",
          value: "IN",
        },
      ],
    },
  });

  assert.equal(matched, true);
});

test("an empty condition group imposes no additional restriction", () => {
  assert.equal(
    matchesRuleConditions({
      ...base,
      conditions: {
        version: 1,
        logic: "AND",
        rules: [],
      },
    }),
    true,
  );
});

test("supports AND conditions inside OR condition groups", () => {
  const matched = matchesRuleConditions({
    ...base,
    conditions: {
      version: 2,
      logic: "OR",
      groups: [
        {
          logic: "AND",
          rules: [
            { field: "ORDER_SUBTOTAL", operator: "GREATER_THAN", value: "20000" },
            { field: "PAYMENT_STATUS", operator: "EQUALS", value: "COD" },
          ],
        },
        {
          logic: "AND",
          rules: [
            { field: "CUSTOMER_ORDER_COUNT", operator: "GREATER_THAN_OR_EQUAL", value: "5" },
            { field: "CUSTOMER_TAG", operator: "CONTAINS", value: "VIP" },
          ],
        },
      ],
    },
  });

  assert.equal(matched, true);
});

test("requires every group when group matching is AND", () => {
  const matched = matchesRuleConditions({
    ...base,
    conditions: {
      version: 2,
      logic: "AND",
      groups: [
        { logic: "AND", rules: [{ field: "ORDER_SUBTOTAL", operator: "GREATER_THAN", value: "5000" }] },
        { logic: "OR", rules: [{ field: "PAYMENT_STATUS", operator: "EQUALS", value: "COD" }] },
      ],
    },
  });

  assert.equal(matched, false);
});

test("malformed empty alternative groups fail closed", () => {
  const matched = matchesRuleConditions({
    ...base,
    conditions: {
      version: 2,
      logic: "OR",
      groups: [
        { logic: "AND", rules: [] },
        { logic: "AND", rules: [{ field: "PAYMENT_STATUS", operator: "EQUALS", value: "PREPAID" }] },
      ],
    },
  });

  assert.equal(matched, false);
});
