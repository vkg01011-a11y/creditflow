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

const CREDIT_FILTER_CATEGORIES = new Set(["OTHER_CREDIT", "DEBIT_REVERT"]);
const DEBIT_FILTER_CATEGORIES = new Set(["REDEMPTION", "REFUND_REVERSAL", "EXPIRATION", "OTHER_DEBIT"]);

const TRANSACTION_SEARCH_TERMS = {
  CREDITFLOW_ISSUED: "pikmora perks reward issued rewards issued reward credit cashback",
  OTHER_CREDIT: "customer store credit added store credit added other credits other credit shopify credit",
  DEBIT_REVERT: "previous store credit debit reversed debit reversal previous debit reversed",
  REDEMPTION: "store credit used at checkout checkout redemption redeemed store credit",
  REFUND_REVERSAL: "reward credit adjusted after refund refund reversal refund adjustment",
  EXPIRATION: "store credit expired expiry expiration",
  OTHER_DEBIT: "customer store credit deducted store credit deducted other debits other debit adjustment",
  UNCLASSIFIED: "store credit transaction unclassified",
};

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

function matchesTransactionFilter(category, filter) {
  if (filter === "rewards") return category === "CREDITFLOW_ISSUED";
  if (filter === "credits") return CREDIT_FILTER_CATEGORIES.has(category);
  if (filter === "debits") return DEBIT_FILTER_CATEGORIES.has(category);
  return true;
}

function matchesTransactionSearch(row, query) {
  if (!query) return true;

  const shortId = String(row.id ?? "").split("/").pop();
  const searchable = `${row.id} ${shortId} ${row.orderName ?? ""} ${row.event ?? ""} ${TRANSACTION_SEARCH_TERMS[row.category] ?? ""}`.toLowerCase();
  if (searchable.includes(query)) return true;

  const queryTerms = query.split(/\s+/).filter(Boolean);
  return queryTerms.length > 1 && queryTerms.every((term) => searchable.includes(term));
}

/** Classifies Native Store Credit transactions using Shopify transaction data and local references. */
export function classifyStoreCreditTransaction(transaction, {
  creditFlowTransactionIds = new Set(),
  refundReversalTransactionIds = new Set(),
} = {}) {
  return transactionCategory(transaction, creditFlowTransactionIds, refundReversalTransactionIds);
}

/**
 * Aggregates transaction magnitudes by currency and category; amounts across
 * currencies are never combined. Optional table filters and pagination only
 * affect the returned transaction rows, never the financial totals.
 */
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
      orderName: String(transaction?.origin?.order?.name ?? ""),
    });
  }

  const normalized = Object.fromEntries(Object.entries(byCurrency).map(([currencyCode, categories]) => [
    currencyCode,
    Object.fromEntries(Object.entries(categories).map(([category, value]) => [category, {
      amount: fromMinorUnits(value.amountMinorUnits, currencyCode),
      count: value.count,
    }])),
  ]));

  const filter = ["all", "rewards", "credits", "debits"].includes(options.categoryFilter)
    ? options.categoryFilter
    : "all";
  const referenceQuery = String(options.referenceQuery ?? "").trim().toLowerCase();
  const filteredRecent = recent
    .filter((row) => matchesTransactionFilter(row.category, filter))
    .filter((row) => matchesTransactionSearch(row, referenceQuery))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const pageSize = Number.isInteger(options.pageSize)
    ? Math.min(100, Math.max(1, options.pageSize))
    : 20;
  const pageCount = Math.max(1, Math.ceil(filteredRecent.length / pageSize));
  const requestedPage = Number.isInteger(options.page) ? options.page : 1;
  const page = Math.max(1, Math.min(requestedPage, pageCount));
  const startIndex = (page - 1) * pageSize;
  const paginated = options.pageSize
    ? filteredRecent.slice(startIndex, startIndex + pageSize)
    : filteredRecent.slice(0, 20);

  return {
    byCurrency: normalized,
    recent: paginated,
    recentCount: filteredRecent.length,
    recentPage: page,
    recentPageSize: pageSize,
    recentPageCount: pageCount,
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
