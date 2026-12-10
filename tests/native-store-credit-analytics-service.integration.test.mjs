import test from "node:test";
import assert from "node:assert/strict";
import { loadNativeStoreCreditAnalytics } from "../app/services/native-store-credit-analytics.server.ts";

const shop = "analytics-fixture.myshopify.com";
const range = {
  start: new Date("2026-11-01T00:00:00.000Z"),
  endExclusive: new Date("2026-12-01T00:00:00.000Z"),
};

function makeDb({ accountRows, knownAccountCount = accountRows.length, grantReferences = [] }) {
  const calls = { rawQueries: [], grantReads: [], reversalReads: [] };
  const db = {
    $queryRaw: async (strings) => {
      const sql = strings.join(" ");
      calls.rawQueries.push(sql);
      if (sql.includes('MAX("issuedAt")')) return accountRows;
      if (sql.includes('COUNT(DISTINCT "shopifyAccountGid")')) return [{ accountCount: BigInt(knownAccountCount) }];
      if (sql.includes("WITH rewarded_customers")) {
        return [{ repeatOrderCount: 2n, repeatCustomerCount: 1n }];
      }
      throw new Error(`Unexpected analytics query fixture: ${sql}`);
    },
    creditGrant: {
      findMany: async (query) => {
        calls.grantReads.push(query);
        const ids = query.where.shopifyTransactionGid.in;
        return grantReferences.filter((reference) => ids.includes(reference.shopifyTransactionGid));
      },
    },
    creditReversal: {
      findMany: async (query) => {
        calls.reversalReads.push(query);
        return [];
      },
    },
  };
  return { db, calls };
}

function shopifyResponse(body, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => body };
}

function adminForAccountResponse(makeBody) {
  const calls = [];
  return {
    calls,
    admin: {
      graphql: async (query, { variables }) => {
        calls.push({ query, variables });
        return shopifyResponse(makeBody(variables, calls.length, query));
      },
    },
  };
}

test("service-boundary fixture: analytics gets balances from Shopify and keeps currencies separate", async () => {
  const accountRows = [
    { accountGid: "gid://shopify/StoreCreditAccount/usd", latestIssuedAt: new Date() },
    { accountGid: "gid://shopify/StoreCreditAccount/inr", latestIssuedAt: new Date() },
  ];
  const { db, calls: dbCalls } = makeDb({
    accountRows,
    grantReferences: [{ shopifyTransactionGid: "shopify-tx-1", amount: "999999.00" }],
  });
  const { admin, calls: adminCalls } = adminForAccountResponse((variables, _call, query) => {
    const isInr = variables.id.endsWith("/inr");
    if (query.includes("PikmoraAnalyticsAccount")) {
      return {
        data: {
          storeCreditAccount: {
            id: variables.id,
            balance: { amount: isInr ? "250.00" : "12.34", currencyCode: isInr ? "INR" : "USD" },
          },
        },
      };
    }
    return {
      data: {
        storeCreditAccount: {
          id: variables.id,
          transactions: {
            edges: [{
              node: {
                id: "shopify-tx-1",
                __typename: "StoreCreditAccountCreditTransaction",
                createdAt: "2026-11-15T12:00:00.000Z",
                event: "ADJUSTMENT",
                amount: { amount: "5.00", currencyCode: isInr ? "INR" : "USD" },
              },
            }],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      },
    };
  });

  const result = await loadNativeStoreCreditAnalytics({ db, admin, shop, ...range });

  assert.deepEqual(result.accounts.map(({ balance }) => balance), [
    { amount: "12.34", currencyCode: "USD" },
    { amount: "250.00", currencyCode: "INR" },
  ]);
  assert.equal(result.coverage.accountDataCount, 2);
  assert.equal(result.creditFlowTransactionIds.has("shopify-tx-1"), true);
  assert.equal(adminCalls.filter((call) => call.query.includes("PikmoraAnalyticsAccount")).length, 2);
  assert.equal(adminCalls.filter((call) => call.query.includes("PikmoraAnalyticsTransactions")).length, 2);
  assert.ok(dbCalls.grantReads.every((query) => "shopifyTransactionGid" in query.where));
  assert.equal(JSON.stringify(result.accounts).includes("999999.00"), false);
});

test("service-boundary fixture: the 100-account cap reports accounts it did not query", async () => {
  const accountRows = Array.from({ length: 101 }, (_, index) => ({
    accountGid: `gid://shopify/StoreCreditAccount/${index + 1}`,
    latestIssuedAt: new Date(),
  }));
  const { db } = makeDb({ accountRows, knownAccountCount: 101 });
  const { admin, calls } = adminForAccountResponse((variables, _call, query) => ({
    data: {
      storeCreditAccount: query.includes("PikmoraAnalyticsAccount")
        ? { id: variables.id, balance: { amount: "0.00", currencyCode: "USD" } }
        : { id: variables.id, transactions: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } },
    },
  }));

  const result = await loadNativeStoreCreditAnalytics({ db, admin, shop, ...range });

  assert.equal(calls.filter((call) => call.query.includes("PikmoraAnalyticsAccount")).length, 100);
  assert.deepEqual({
    known: result.coverage.knownAccountCount,
    queried: result.coverage.queriedAccountCount,
    capped: result.coverage.cappedAccountCount,
    read: result.coverage.accountDataCount,
  }, { known: 101, queried: 100, capped: 1, read: 100 });
});

test("service-boundary fixture: the 1,000-transaction history cap reports incomplete history", async () => {
  const accountRows = [{ accountGid: "gid://shopify/StoreCreditAccount/deep", latestIssuedAt: new Date() }];
  const { db } = makeDb({ accountRows });
  const { admin, calls } = adminForAccountResponse((variables, page, query) => ({
    data: {
      storeCreditAccount: query.includes("PikmoraAnalyticsAccount")
        ? { id: variables.id, balance: { amount: "40.00", currencyCode: "USD" } }
        : {
            id: variables.id,
            transactions: {
              edges: Array.from({ length: 100 }, (_, index) => ({
                node: {
                  id: `transaction-${page}-${index}`,
                  __typename: "StoreCreditAccountCreditTransaction",
                  createdAt: "2026-11-15T12:00:00.000Z",
                  event: "ADJUSTMENT",
                  amount: { amount: "1.00", currencyCode: "USD" },
                },
              })),
              pageInfo: { hasNextPage: true, endCursor: `cursor-${page}` },
            },
          },
    },
  }));

  const result = await loadNativeStoreCreditAnalytics({ db, admin, shop, ...range });

  assert.equal(calls.filter((call) => call.query.includes("PikmoraAnalyticsTransactions")).length, 10);
  assert.equal(result.transactions.length, 1000);
  assert.equal(result.coverage.transactionHistoryIncompleteCount, 1);
  assert.equal(result.coverage.transactionHistoryCompleteCount, 0);
});

test("Analytics transaction query requests IDs only on transaction types that expose them", async () => {
  const accountRows = [{ accountGid: "gid://shopify/StoreCreditAccount/query-shape", latestIssuedAt: new Date() }];
  const { db } = makeDb({ accountRows });
  const { admin, calls } = adminForAccountResponse((variables, _call, query) => ({
    data: {
      storeCreditAccount: query.includes("PikmoraAnalyticsAccount")
        ? { id: variables.id, balance: { amount: "5.00", currencyCode: "USD" } }
        : {
            id: variables.id,
            transactions: {
              edges: [],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
    },
  }));

  await loadNativeStoreCreditAnalytics({ db, admin, shop, ...range });

  const historyQuery = calls.find((call) => call.query.includes("PikmoraAnalyticsTransactions"))?.query ?? "";
  assert.match(historyQuery, /\.\.\. on StoreCreditAccountCreditTransaction \{ id \}/);
  assert.match(historyQuery, /\.\.\. on StoreCreditAccountDebitTransaction \{ id \}/);
  assert.match(historyQuery, /\.\.\. on StoreCreditAccountDebitRevertTransaction \{ id \}/);
  assert.doesNotMatch(historyQuery, /\.\.\. on StoreCreditAccountExpirationTransaction \{ id \}/);
});

test("service-boundary fixture: Store Credit GraphQL failures expose safe codes and field paths without account IDs or raw messages", async () => {
  const accountRows = [{ accountGid: "gid://shopify/StoreCreditAccount/permission", latestIssuedAt: new Date() }];
  const { db } = makeDb({ accountRows });
  const { admin } = adminForAccountResponse(() => ({
    errors: [{
      message: "Access denied for storeCreditAccount field",
      path: ["storeCreditAccount"],
      extensions: { code: "ACCESS_DENIED", requestId: "sensitive-request-id" },
    }],
  }));

  const result = await loadNativeStoreCreditAnalytics({ db, admin, shop, ...range });

  assert.equal(result.accounts.length, 0);
  assert.equal(result.coverage.knownAccountCount, 1);
  assert.equal(result.coverage.failedAccountCount, 1);
  assert.equal(result.coverage.accountDataCount, 0);
  assert.deepEqual(result.coverage.accountReadDiagnostics, [{
    failureKind: "GRAPHQL_ERROR",
    httpStatus: 200,
    graphqlErrorCodes: ["ACCESS_DENIED"],
    graphqlErrorPaths: ["storeCreditAccount"],
  }]);
  assert.equal(JSON.stringify(result.coverage.accountReadDiagnostics).includes("sensitive-request-id"), false);
  assert.equal(JSON.stringify(result.coverage.accountReadDiagnostics).includes("gid://shopify/StoreCreditAccount"), false);
});

test("service-boundary fixture: repeat counts are returned as observed event metrics", async () => {
  const accountRows = [];
  const { db, calls: dbCalls } = makeDb({ accountRows });
  const { admin, calls: adminCalls } = adminForAccountResponse(() => { throw new Error("No accounts should be queried"); });

  const result = await loadNativeStoreCreditAnalytics({ db, admin, shop, ...range });

  assert.equal(result.coverage.repeatOrderCount, 2);
  assert.equal(result.coverage.repeatCustomerCount, 1);
  assert.equal(adminCalls.length, 0);
  assert.ok(dbCalls.rawQueries.some((query) => query.includes("WITH rewarded_customers")));
});


test("service-boundary fixture: transaction-history failure preserves the Shopify balance and exposes a separate safe diagnostic", async () => {
  const accountRows = [{ accountGid: "gid://shopify/StoreCreditAccount/history-error", latestIssuedAt: new Date() }];
  const { db } = makeDb({ accountRows });
  const { admin } = adminForAccountResponse((variables, _call, query) => {
    if (query.includes("PikmoraAnalyticsAccount")) {
      return {
        data: {
          storeCreditAccount: {
            id: variables.id,
            balance: { amount: "42.75", currencyCode: "USD" },
          },
        },
      };
    }
    return {
      errors: [{
        message: "Transaction history is unavailable for this account",
        path: ["storeCreditAccount", "transactions"],
        extensions: { code: "ACCESS_DENIED", requestId: "private-history-request" },
      }],
    };
  });

  const result = await loadNativeStoreCreditAnalytics({ db, admin, shop, ...range });

  assert.equal(result.accounts.length, 1);
  assert.deepEqual(result.accounts[0].balance, { amount: "42.75", currencyCode: "USD" });
  assert.equal(result.coverage.accountDataCount, 1);
  assert.equal(result.coverage.failedAccountCount, 0);
  assert.equal(result.coverage.transactionHistoryIncompleteCount, 1);
  assert.deepEqual(result.coverage.accountReadDiagnostics, []);
  assert.deepEqual(result.coverage.transactionReadDiagnostics, [{
    failureKind: "GRAPHQL_ERROR",
    httpStatus: 200,
    graphqlErrorCodes: ["ACCESS_DENIED"],
    graphqlErrorPaths: ["storeCreditAccount.transactions"],
  }]);
  const diagnostics = JSON.stringify(result.coverage.transactionReadDiagnostics);
  assert.equal(diagnostics.includes("private-history-request"), false);
  assert.equal(diagnostics.includes("gid://shopify/StoreCreditAccount"), false);
});


test("overview transaction-only mode avoids balance and repeat-purchase queries", async () => {
  const accountRows = [{ accountGid: "gid://shopify/StoreCreditAccount/overview", latestIssuedAt: new Date() }];
  const { db, calls: dbCalls } = makeDb({ accountRows });
  const { admin, calls: adminCalls } = adminForAccountResponse((variables) => ({
    data: {
      storeCreditAccount: {
        id: variables.id,
        transactions: {
          edges: [{
            node: {
              id: "overview-transaction",
              __typename: "StoreCreditAccountCreditTransaction",
              createdAt: "2026-11-15T12:00:00.000Z",
              event: "ADJUSTMENT",
              amount: { amount: "12.00", currencyCode: "USD" },
            },
          }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    },
  }));

  const result = await loadNativeStoreCreditAnalytics({
    db,
    admin,
    shop,
    ...range,
    includeBalances: false,
    includeRepeatPurchaseMetrics: false,
    maxTransactionPagesPerAccount: 1,
  });

  assert.equal(adminCalls.length, 1);
  assert.ok(adminCalls[0].query.includes("PikmoraAnalyticsTransactions"));
  assert.equal(adminCalls.some((call) => call.query.includes("PikmoraAnalyticsAccount")), false);
  assert.equal(result.accounts.length, 0);
  assert.equal(result.transactions.length, 1);
  assert.equal(result.transactions[0].id, "overview-transaction");
  assert.equal(result.coverage.transactionHistoryCompleteCount, 1);
  assert.equal(result.coverage.repeatOrderCount, 0);
  assert.equal(dbCalls.rawQueries.some((query) => query.includes("WITH rewarded_customers")), false);
});

test("overview transaction-only mode reports partial history when its one-page sample is exhausted", async () => {
  const accountRows = [{ accountGid: "gid://shopify/StoreCreditAccount/overview-partial", latestIssuedAt: new Date() }];
  const { db } = makeDb({ accountRows });
  const { admin, calls } = adminForAccountResponse((variables) => ({
    data: {
      storeCreditAccount: {
        id: variables.id,
        transactions: {
          edges: Array.from({ length: 100 }, (_, index) => ({
            node: {
              id: `overview-transaction-${index}`,
              __typename: "StoreCreditAccountCreditTransaction",
              createdAt: "2026-11-15T12:00:00.000Z",
              event: "ADJUSTMENT",
              amount: { amount: "1.00", currencyCode: "USD" },
            },
          })),
          pageInfo: { hasNextPage: true, endCursor: "overview-next-page" },
        },
      },
    },
  }));

  const result = await loadNativeStoreCreditAnalytics({
    db,
    admin,
    shop,
    ...range,
    includeBalances: false,
    includeRepeatPurchaseMetrics: false,
    maxTransactionPagesPerAccount: 1,
  });

  assert.equal(calls.length, 1);
  assert.equal(result.transactions.length, 100);
  assert.equal(result.coverage.transactionHistoryIncompleteCount, 1);
});


test("transaction history asks Shopify for the linked order name when the origin is an OrderTransaction", async () => {
  const accountRows = [{ accountGid: "gid://shopify/StoreCreditAccount/order-origin", latestIssuedAt: new Date() }];
  const { db } = makeDb({ accountRows });
  const { admin, calls } = adminForAccountResponse((variables, _call, query) => ({
    data: {
      storeCreditAccount: query.includes("PikmoraAnalyticsAccount")
        ? { id: variables.id, balance: { amount: "0.00", currencyCode: "INR" } }
        : {
            id: variables.id,
            transactions: {
              edges: [{
                node: {
                  id: "order-origin-tx",
                  __typename: "StoreCreditAccountDebitTransaction",
                  event: "ORDER_PAYMENT",
                  createdAt: "2026-11-15T12:00:00.000Z",
                  amount: { amount: "-1.00", currencyCode: "INR" },
                  origin: { __typename: "OrderTransaction", order: { id: "gid://shopify/Order/1006", name: "#1006" } },
                },
              }],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
    },
  }));
  const result = await loadNativeStoreCreditAnalytics({ db, admin, shop, ...range, includeBalances: false });
  const historyQuery = calls.find((call) => call.query.includes("PikmoraAnalyticsTransactions"))?.query ?? "";
  assert.match(historyQuery, /\.\.\. on OrderTransaction \{ order \{ id name \} \}/);
  assert.equal(result.transactions[0].origin.order.name, "#1006");
});
