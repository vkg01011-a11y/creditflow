import { fromMinorUnits, toMinorUnits } from "./money.mjs";

const CATEGORIES = [
  "CREDITFLOW_ISSUED",
  "OTHER_CREDIT",
  "REDEMPTION",
  "REFUND_REVERSAL",
  "EXPIRATION",
  "DEBIT_REVERT",
  "OTHER_DEBIT",
  "UNCLASSIFIED",
];

function transactionCategory(transaction, creditFlowTransactionIds, refundReversalTransactionIds) {
  const type = String(transaction?.__typename ?? "");
  const id = String(transaction?.id ?? "");

  if (type === "StoreCreditAccountCreditTransaction") {
    return creditFlowTransactionIds.has(id) ? "CREDITFLOW_ISSUED" : "OTHER_CREDIT";
  }
  if (type === "StoreCreditAccountExpirationTransaction") return "EXPIRATION";
  if (type === "StoreCreditAccountDebitRevertTransaction") return "DEBIT_REVERT";
  if (type === "StoreCreditAccountDebitTransaction") {
    if (refundReversalTransactionIds.has(id)) return "REFUND_REVERSAL";
    if (transaction.event === "ORDER_PAYMENT" && transaction.origin?.__typename === "OrderTransaction") {
      return "REDEMPTION";
    }
    return "OTHER_DEBIT";
  }
  return "UNCLASSIFIED";
}

function emptyTotals() {
  return Object.fromEntries(CATEGORIES.map((category) => [category, { amountMinorUnits: 0n, count: 0 }]));
}

function minorUnits(amount, currencyCode) {
  return toMinorUnits(String(amount ?? "0"), currencyCode);
}

function absoluteMinorUnits(amount, currencyCode) {
  // Shopify debit transactions can carry a leading minus sign. Convert the
  // magnitude only because this analytics view groups transaction amounts by
  // category; the transaction type carries the credit/debit classification.
  const text = String(amount ?? "0").trim();
  const unsigned = text.startsWith("-") ? text.slice(1) : text;
  return minorUnits(unsigned, currencyCode);
}

/** Classifies Native Store Credit transactions using Shopify transaction data and local references. */
export function classifyStoreCreditTransaction(transaction, {
  creditFlowTransactionIds = new Set(),
  refundReversalTransactionIds = new Set(),
} = {}) {
  return transactionCategory(transaction, creditFlowTransactionIds, refundReversalTransactionIds);
}

/** Aggregates transaction magnitudes by currency and category; amounts across currencies are never combined. */
export function aggregateStoreCreditTransactions(transactions, options = {}) {
  const creditFlowTransactionIds = options.creditFlowTransactionIds ?? new Set();
  const refundReversalTransactionIds = options.refundReversalTransactionIds ?? new Set();
  const start = options.start ? new Date(options.start).getTime() : Number.NEGATIVE_INFINITY;
  const endExclusive = options.endExclusive ? new Date(options.endExclusive).getTime() : Number.POSITIVE_INFINITY;
  const byCurrency = {};
  const recent = [];

  for (const transaction of transactions ?? []) {
    const createdAt = new Date(transaction?.createdAt ?? "").getTime();
    if (!Number.isFinite(createdAt) || createdAt < start || createdAt >= endExclusive) continue;
    const currencyCode = String(transaction?.amount?.currencyCode ?? "").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currencyCode)) continue;
    const category = transactionCategory(transaction, creditFlowTransactionIds, refundReversalTransactionIds);
    const bucket = byCurrency[currencyCode] ??= emptyTotals();
    const amountMinorUnits = absoluteMinorUnits(transaction.amount.amount, currencyCode);
    bucket[category].amountMinorUnits += amountMinorUnits;
    bucket[category].count += 1;
    recent.push({
      id: String(transaction.id ?? ""),
      createdAt: new Date(createdAt).toISOString(),
      currencyCode,
      amount: fromMinorUnits(amountMinorUnits, currencyCode),
      category,
      event: String(transaction.event ?? "UNKNOWN"),
    });
  }

  const normalized = Object.fromEntries(Object.entries(byCurrency).map(([currencyCode, categories]) => [
    currencyCode,
    Object.fromEntries(Object.entries(categories).map(([category, value]) => [category, {
      amount: fromMinorUnits(value.amountMinorUnits, currencyCode),
      count: value.count,
    }])),
  ]));

  return {
    byCurrency: normalized,
    recent: recent.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20),
  };
}

/** Sums current balances read from Shopify Native Store Credit accounts by currency. */
export function aggregateNativeStoreCreditBalances(accounts) {
  const totals = new Map();
  for (const account of accounts ?? []) {
    const currencyCode = String(account?.balance?.currencyCode ?? "").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currencyCode)) continue;
    const current = totals.get(currencyCode) ?? 0n;
    totals.set(currencyCode, current + minorUnits(account.balance.amount, currencyCode));
  }
  return Object.fromEntries([...totals.entries()].map(([currencyCode, amount]) => [
    currencyCode,
    fromMinorUnits(amount, currencyCode),
  ]));
}
