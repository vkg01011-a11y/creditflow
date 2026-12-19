import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregateNativeStoreCreditBalances,
  aggregateStoreCreditTransactions,
  classifyStoreCreditTransaction,
} from "../app/domain/store-credit-analytics.mjs";

test("classifies Shopify native Store Credit transactions using Shopify and local references", () => {
  const common = { id: "gid://shopify/StoreCreditAccountTransaction/1" };
  assert.equal(classifyStoreCreditTransaction({ ...common, __typename: "StoreCreditAccountCreditTransaction" }, {
    creditFlowTransactionIds: new Set([common.id]),
  }), "CREDITFLOW_ISSUED");
  assert.equal(classifyStoreCreditTransaction({ ...common, __typename: "StoreCreditAccountCreditTransaction" }), "OTHER_CREDIT");
  assert.equal(classifyStoreCreditTransaction({ ...common, __typename: "StoreCreditAccountDebitTransaction", event: "ORDER_PAYMENT", origin: { __typename: "OrderTransaction" } }), "REDEMPTION");
  assert.equal(classifyStoreCreditTransaction({ ...common, __typename: "StoreCreditAccountDebitTransaction", event: "ORDER_REFUND" }, {
    refundReversalTransactionIds: new Set([common.id]),
  }), "REFUND_REVERSAL");
  assert.equal(classifyStoreCreditTransaction({ ...common, __typename: "StoreCreditAccountDebitRevertTransaction", event: "ORDER_PAYMENT", origin: { __typename: "OrderTransaction" } }), "DEBIT_REVERT");
  assert.equal(classifyStoreCreditTransaction({ ...common, __typename: "StoreCreditAccountExpirationTransaction" }), "EXPIRATION");
  assert.equal(classifyStoreCreditTransaction({ ...common, __typename: "UnknownTransaction" }), "UNCLASSIFIED");
});

test("aggregates actual transaction magnitudes by currency and selected time range", () => {
  const result = aggregateStoreCreditTransactions([
    { id: "issued", __typename: "StoreCreditAccountCreditTransaction", createdAt: "2026-11-01T00:00:00Z", amount: { amount: "12.50", currencyCode: "USD" } },
    { id: "redeemed", __typename: "StoreCreditAccountDebitTransaction", event: "ORDER_PAYMENT", origin: { __typename: "OrderTransaction" }, createdAt: "2026-11-02T00:00:00Z", amount: { amount: "4.25", currencyCode: "USD" } },
    { id: "outside", __typename: "StoreCreditAccountCreditTransaction", createdAt: "2026-10-31T23:59:59Z", amount: { amount: "99", currencyCode: "USD" } },
    { id: "inr", __typename: "StoreCreditAccountCreditTransaction", createdAt: "2026-11-03T00:00:00Z", amount: { amount: "100", currencyCode: "INR" } },
  ], {
    start: "2026-11-01T00:00:00Z",
    endExclusive: "2026-11-04T00:00:00Z",
    creditFlowTransactionIds: new Set(["issued"]),
  });

  assert.equal(result.byCurrency.USD.CREDITFLOW_ISSUED.amount, "12.50");
  assert.equal(result.byCurrency.USD.REDEMPTION.amount, "4.25");
  assert.equal(result.byCurrency.INR.OTHER_CREDIT.amount, "100.00");
  assert.equal(result.recent.length, 3);
});

test("aggregates negative Shopify debit amounts by absolute transaction magnitude", () => {
  const result = aggregateStoreCreditTransactions([
    {
      id: "negative-redemption",
      __typename: "StoreCreditAccountDebitTransaction",
      event: "ORDER_PAYMENT",
      origin: { __typename: "OrderTransaction" },
      createdAt: "2026-12-07T12:00:00Z",
      amount: { amount: "-0.50", currencyCode: "USD" },
    },
  ]);

  assert.equal(result.byCurrency.USD.REDEMPTION.amount, "0.50");
  assert.equal(result.byCurrency.USD.REDEMPTION.count, 1);
  assert.equal(result.recent[0].amount, "0.50");
});

test("aggregates live account balances without combining currencies", () => {
  assert.deepEqual(aggregateNativeStoreCreditBalances([
    { balance: { amount: "10.25", currencyCode: "USD" } },
    { balance: { amount: "4.75", currencyCode: "USD" } },
    { balance: { amount: "200", currencyCode: "INR" } },
  ]), { USD: "15.00", INR: "200.00" });
});

test("transaction table filters and paginates rows without changing currency totals", () => {
  const transactions = [
    { id: "reward-1", __typename: "StoreCreditAccountCreditTransaction", createdAt: "2026-11-01T10:00:00Z", amount: { amount: "10.00", currencyCode: "INR" } },
    { id: "other-credit-1", __typename: "StoreCreditAccountCreditTransaction", createdAt: "2026-11-02T10:00:00Z", amount: { amount: "2.00", currencyCode: "INR" } },
    { id: "debit-revert-1", __typename: "StoreCreditAccountDebitRevertTransaction", createdAt: "2026-11-03T10:00:00Z", amount: { amount: "1.00", currencyCode: "INR" } },
    { id: "redemption-1", __typename: "StoreCreditAccountDebitTransaction", event: "ORDER_PAYMENT", origin: { __typename: "OrderTransaction", order: { id: "gid://shopify/Order/1004", name: "#1004" } }, createdAt: "2026-11-04T10:00:00Z", amount: { amount: "-3.00", currencyCode: "INR" } },
    { id: "other-debit-1", __typename: "StoreCreditAccountDebitTransaction", event: "ADJUSTMENT", createdAt: "2026-11-05T10:00:00Z", amount: { amount: "-4.00", currencyCode: "INR" } },
  ];

  const creditFlowTransactionIds = new Set(["reward-1"]);
  const allFirstPage = aggregateStoreCreditTransactions(transactions, {
    creditFlowTransactionIds,
    page: 1,
    pageSize: 2,
  });
  const allSecondPage = aggregateStoreCreditTransactions(transactions, {
    creditFlowTransactionIds,
    page: 2,
    pageSize: 2,
  });
  const otherCredits = aggregateStoreCreditTransactions(transactions, {
    creditFlowTransactionIds,
    categoryFilter: "credits",
    page: 1,
    pageSize: 10,
  });
  const referenceSearch = aggregateStoreCreditTransactions(transactions, {
    creditFlowTransactionIds,
    referenceQuery: "other-debit",
    page: 1,
    pageSize: 10,
  });
  const descriptionSearch = aggregateStoreCreditTransactions(transactions, {
    creditFlowTransactionIds,
    referenceQuery: "customer store credit deducted",
    page: 1,
    pageSize: 10,
  });
  const rewardDescriptionSearch = aggregateStoreCreditTransactions(transactions, {
    creditFlowTransactionIds,
    referenceQuery: "Pikmora Perks reward issued",
    page: 1,
    pageSize: 10,
  });

  assert.equal(allFirstPage.recentCount, 5);
  assert.equal(allFirstPage.recentPageCount, 3);
  assert.deepEqual(allFirstPage.recent.map((row) => row.id), ["other-debit-1", "redemption-1"]);
  assert.deepEqual(allSecondPage.recent.map((row) => row.id), ["debit-revert-1", "other-credit-1"]);
  assert.deepEqual(otherCredits.recent.map((row) => row.id), ["debit-revert-1", "other-credit-1"]);
  assert.equal(otherCredits.recentCount, 2);
  assert.deepEqual(orderReferenceSearch.recent.map((row) => row.id), ["redemption-1"]);
  assert.equal(orderReferenceSearch.recent[0].orderName, "#1004");
  assert.deepEqual(referenceSearch.recent.map((row) => row.id), ["other-debit-1"]);
  assert.equal(referenceSearch.recentCount, 1);
  assert.deepEqual(descriptionSearch.recent.map((row) => row.id), ["other-debit-1"]);
  assert.equal(descriptionSearch.recentCount, 1);
  assert.deepEqual(rewardDescriptionSearch.recent.map((row) => row.id), ["reward-1"]);

  const orderReferenceSearch = aggregateStoreCreditTransactions(transactions, {
    creditFlowTransactionIds,
    referenceQuery: "#1004",
    page: 1,
    pageSize: 10,
  });

  // Filters/pagination only alter the table rows. Overview amounts and counts
  // still include every transaction in the selected date range.
  assert.equal(otherCredits.byCurrency.INR.CREDITFLOW_ISSUED.amount, "10.00");
  assert.equal(otherCredits.byCurrency.INR.CREDITFLOW_ISSUED.count, 1);
  assert.equal(otherCredits.byCurrency.INR.OTHER_CREDIT.amount, "2.00");
  assert.equal(otherCredits.byCurrency.INR.DEBIT_REVERT.amount, "1.00");
  assert.equal(otherCredits.byCurrency.INR.REDEMPTION.amount, "3.00");
  assert.equal(otherCredits.byCurrency.INR.OTHER_DEBIT.amount, "4.00");
});
