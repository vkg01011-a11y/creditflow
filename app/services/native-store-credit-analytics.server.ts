import type { authenticate } from "../shopify.server";
import type { PrismaClient } from "@prisma/client";

type ShopifyAdmin = NonNullable<Awaited<ReturnType<typeof authenticate.webhook>>["admin"]>;

type NativeTransaction = {
  __typename?: string;
  id?: string;
  amount?: { amount?: string; currencyCode?: string } | null;
  createdAt?: string;
  event?: string;
  origin?: { __typename?: string; order?: { id?: string; name?: string } | null } | null;
};

type ShopifyGraphQLError = {
  message?: string;
  path?: Array<string | number>;
  extensions?: { code?: string };
};

type AccountReadDiagnostics = {
  failureKind: "GRAPHQL_ERROR" | "HTTP_ERROR" | "MISSING_ACCOUNT_DATA" | "UNKNOWN";
  httpStatus: number | null;
  graphqlErrorCodes: string[];
  graphqlErrorPaths: string[];
};

type AccountReadError = Error & { analyticsDiagnostics?: AccountReadDiagnostics };

type ShopifyGraphQLResponse = {
  errors?: ShopifyGraphQLError[];
};

type AccountBalanceQueryResponse = ShopifyGraphQLResponse & {
  data?: {
    storeCreditAccount?: {
      id: string;
      balance?: { amount?: string; currencyCode?: string } | null;
    } | null;
  };
};

function buildAccountReadDiagnostics(
  response: { ok: boolean; status: number },
  body: ShopifyGraphQLResponse,
): AccountReadDiagnostics {
  const errors = body.errors ?? [];
  const failureKind = !response.ok
    ? "HTTP_ERROR"
    : errors.length > 0
      ? "GRAPHQL_ERROR"
      : "MISSING_ACCOUNT_DATA";
  return {
    failureKind,
    httpStatus: Number.isInteger(response.status) ? response.status : null,
    graphqlErrorCodes: [...new Set(errors
      .map((item) => item.extensions?.code)
      .filter((code): code is string => typeof code === "string" && code.length > 0))].slice(0, 5),
    graphqlErrorPaths: [...new Set(errors
      .map((item) => Array.isArray(item.path) ? item.path.map(String).join(".") : "")
      .filter((path) => path.length > 0))].slice(0, 5),
  };
}

type TransactionHistoryQueryResponse = ShopifyGraphQLResponse & {
  data?: {
    storeCreditAccount?: {
      id: string;
      transactions?: {
        edges?: Array<{ node: NativeTransaction }>;
        pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
      } | null;
    } | null;
  };
};


function diagnosticsForUnknownAccountError(): AccountReadDiagnostics {
  return {
    failureKind: "UNKNOWN",
    httpStatus: null,
    graphqlErrorCodes: [],
    graphqlErrorPaths: [],
  };
}

const TRANSACTION_PAGE_SIZE = 100;
const MAX_TRANSACTION_PAGES_PER_ACCOUNT = 10;
const MAX_ACCOUNTS_PER_LOAD = 100;
const ACCOUNT_CONCURRENCY = 5;

async function readAccount(
  admin: ShopifyAdmin,
  accountGid: string,
  start: Date,
  endExclusive: Date,
  {
    includeBalance = true,
    maxTransactionPagesPerAccount = MAX_TRANSACTION_PAGES_PER_ACCOUNT,
  }: { includeBalance?: boolean; maxTransactionPagesPerAccount?: number } = {},
) {
  let balance: { amount: string; currencyCode: string } | null = null;

  if (includeBalance) {
    // Read authoritative balance independently from transaction history.
    const accountResponse = await admin.graphql(`#graphql
      query PikmoraAnalyticsAccount($id: ID!) {
        storeCreditAccount(id: $id) { id balance { amount currencyCode } }
      }
    `, { variables: { id: accountGid } });
    const accountBody = await accountResponse.json() as AccountBalanceQueryResponse;
    const account = accountBody.data?.storeCreditAccount;
    if (!accountResponse.ok || accountBody.errors?.length || !account?.id || account.id !== accountGid || !account.balance) {
      const diagnostics = buildAccountReadDiagnostics(accountResponse, accountBody);
      const message = accountBody.errors?.map((item) => item.message).filter(Boolean).join('; ') ||
        `Shopify returned HTTP ${accountResponse.status} or incomplete account balance data.`;
      const error = new Error(message) as AccountReadError;
      error.analyticsDiagnostics = diagnostics;
      throw error;
    }
    balance = { amount: String(account.balance.amount ?? '0'), currencyCode: String(account.balance.currencyCode ?? '') };
  }

  const transactions: NativeTransaction[] = [];
  let after: string | null = null;
  let complete = false;
  let pages = 0;
  let historyDiagnostics: AccountReadDiagnostics | null = null;
  const pageLimit = Math.max(1, Math.min(MAX_TRANSACTION_PAGES_PER_ACCOUNT, maxTransactionPagesPerAccount));

  while (pages < pageLimit) {
    try {
      const historyResponse = await admin.graphql(`#graphql
        query PikmoraAnalyticsTransactions($id: ID!, $first: Int!, $after: String) {
          storeCreditAccount(id: $id) {
            id
            transactions(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) {
              edges { node { __typename amount { amount currencyCode } createdAt event origin { __typename ... on OrderTransaction { order { id name } } } ... on StoreCreditAccountCreditTransaction { id } ... on StoreCreditAccountDebitTransaction { id } ... on StoreCreditAccountDebitRevertTransaction { id } } }
              pageInfo { hasNextPage endCursor }
            }
          }
        }
      `, { variables: { id: accountGid, first: TRANSACTION_PAGE_SIZE, after } });
      const historyBody = await historyResponse.json() as TransactionHistoryQueryResponse;
      const historyAccount = historyBody.data?.storeCreditAccount;
      const connection = historyAccount?.transactions;
      if (!historyResponse.ok || historyBody.errors?.length || !historyAccount?.id || historyAccount.id !== accountGid || !connection?.pageInfo || !Array.isArray(connection.edges)) {
        const diagnostics = buildAccountReadDiagnostics(historyResponse, historyBody);
        const message = historyBody.errors?.map((item) => item.message).filter(Boolean).join('; ') ||
          `Shopify returned HTTP ${historyResponse.status} or incomplete transaction history data.`;
        const error = new Error(message) as AccountReadError;
        error.analyticsDiagnostics = diagnostics;
        throw error;
      }
      const pageNodes = connection.edges.map((edge) => edge.node);
      transactions.push(...pageNodes.filter((transaction) => {
        const at = new Date(transaction.createdAt ?? '').getTime();
        return Number.isFinite(at) && at >= start.getTime() && at < endExclusive.getTime();
      }));
      pages += 1;
      const oldestAt = pageNodes.length > 0 ? new Date(pageNodes[pageNodes.length - 1].createdAt ?? '').getTime() : Number.POSITIVE_INFINITY;
      if (!connection.pageInfo.hasNextPage || (Number.isFinite(oldestAt) && oldestAt < start.getTime())) { complete = true; break; }
      const cursor = connection.pageInfo.endCursor;
      if (!cursor) throw new Error('Shopify did not return a transaction pagination cursor.');
      after = cursor;
    } catch (error) {
      historyDiagnostics = error instanceof Error && 'analyticsDiagnostics' in error
        ? (error as AccountReadError).analyticsDiagnostics ?? diagnosticsForUnknownAccountError()
        : diagnosticsForUnknownAccountError();
      break;
    }
  }
  return { account: balance ? { id: accountGid, balance } : null, transactions, complete, pages, historyDiagnostics };
}
async function mapWithConcurrency<T, R>(items: T[], concurrency: number, callback: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await callback(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function loadLocalTransactionReferences(db: PrismaClient, shop: string, transactionIds: string[]) {
  const creditFlowIds = new Set<string>();
  const refundReversalIds = new Set<string>();
  for (let index = 0; index < transactionIds.length; index += 5000) {
    const batch = transactionIds.slice(index, index + 5000);
    const [grants, reversals] = await Promise.all([
      db.creditGrant.findMany({
        where: { shop, shopifyTransactionGid: { in: batch } },
        select: { shopifyTransactionGid: true },
      }),
      db.creditReversal.findMany({
        where: { shop, shopifyTransactionGid: { in: batch } },
        select: { shopifyTransactionGid: true },
      }),
    ]);
    grants.forEach((row) => { if (row.shopifyTransactionGid) creditFlowIds.add(row.shopifyTransactionGid); });
    reversals.forEach((row) => { if (row.shopifyTransactionGid) refundReversalIds.add(row.shopifyTransactionGid); });
  }
  return { creditFlowIds, refundReversalIds };
}

export async function loadNativeStoreCreditAnalytics({
  db, admin, shop, start, endExclusive,
  includeBalances = true,
  includeRepeatPurchaseMetrics = true,
  maxAccounts = MAX_ACCOUNTS_PER_LOAD,
  maxTransactionPagesPerAccount = MAX_TRANSACTION_PAGES_PER_ACCOUNT,
}: {
  db: import("@prisma/client").PrismaClient;
  admin: ShopifyAdmin;
  shop: string;
  start: Date;
  endExclusive: Date;
  includeBalances?: boolean;
  includeRepeatPurchaseMetrics?: boolean;
  maxAccounts?: number;
  maxTransactionPagesPerAccount?: number;
}) {
  const accountLimit = Math.max(1, Math.min(MAX_ACCOUNTS_PER_LOAD, Math.floor(maxAccounts)));
  const transactionPageLimit = Math.max(1, Math.min(MAX_TRANSACTION_PAGES_PER_ACCOUNT, Math.floor(maxTransactionPagesPerAccount)));
  const [accountRows, accountCountRows] = await Promise.all([
    db.$queryRaw<Array<{ accountGid: string; latestIssuedAt: Date }>>`
      SELECT "shopifyAccountGid" AS "accountGid", MAX("issuedAt") AS "latestIssuedAt"
      FROM "CreditGrant"
      WHERE "shop" = ${shop}
        AND "status" = 'ISSUED'
        AND "shopifyAccountGid" IS NOT NULL
      GROUP BY "shopifyAccountGid"
      ORDER BY MAX("issuedAt") DESC NULLS LAST, "shopifyAccountGid" ASC
      LIMIT ${accountLimit + 1}
    `,
    db.$queryRaw<Array<{ accountCount: bigint }>>`
      SELECT COUNT(DISTINCT "shopifyAccountGid") AS "accountCount"
      FROM "CreditGrant"
      WHERE "shop" = ${shop}
        AND "status" = 'ISSUED'
        AND "shopifyAccountGid" IS NOT NULL
    `,
  ]);
  const knownAccountCount = Number(accountCountRows[0]?.accountCount ?? 0);
  const selectedAccountIds = accountRows.slice(0, accountLimit).map((row) => row.accountGid);
  const accountResults = await mapWithConcurrency(selectedAccountIds, ACCOUNT_CONCURRENCY, async (accountGid) => {
    try {
      return { ...await readAccount(admin, accountGid, start, endExclusive, { includeBalance: includeBalances, maxTransactionPagesPerAccount: transactionPageLimit }), error: false };
    } catch (error) {
      const diagnostics = error instanceof Error && "analyticsDiagnostics" in error
        ? (error as AccountReadError).analyticsDiagnostics ?? diagnosticsForUnknownAccountError()
        : diagnosticsForUnknownAccountError();
      return {
        account: null,
        transactions: [],
        complete: false,
        pages: 0,
        error: true,
        errorName: error instanceof Error ? error.name : "UnknownError",
        diagnostics,
      };
    }
  });

  const failedAccountResults = accountResults.filter((result) => result.error);
  const failedAccountDiagnostics: AccountReadDiagnostics[] = accountResults.flatMap((result) => {
    if (!("diagnostics" in result) || !result.diagnostics) return [];
    return [result.diagnostics];
  });
  const transactionHistoryDiagnostics: AccountReadDiagnostics[] = accountResults.flatMap((result) =>
    "historyDiagnostics" in result && result.historyDiagnostics
      ? [result.historyDiagnostics]
      : [],
  );
  const uniqueAccountReadDiagnostics = Array.from(
    new Map<string, AccountReadDiagnostics>(
      failedAccountDiagnostics.map((diagnostics) => [
        JSON.stringify(diagnostics),
        diagnostics,
      ] as const),
    ).values(),
  ).slice(0, 5);
  const uniqueTransactionHistoryDiagnostics = Array.from(
    new Map<string, AccountReadDiagnostics>(
      transactionHistoryDiagnostics.map((diagnostics) => [
        JSON.stringify(diagnostics),
        diagnostics,
      ] as const),
    ).values(),
  ).slice(0, 5);

  if (failedAccountResults.length > 0 || uniqueTransactionHistoryDiagnostics.length > 0) {
    console.error("[Pikmora Perks] Native Store Credit analytics reads were incomplete", {
      failedAccountCount: failedAccountResults.length,
      accountDiagnostics: uniqueAccountReadDiagnostics,
      transactionHistoryDiagnostics: uniqueTransactionHistoryDiagnostics,
    });
  }

  const transactions = accountResults.flatMap((result) => result.transactions);
  const transactionIds = [...new Set(transactions.map((transaction) => transaction.id).filter((id): id is string => Boolean(id)))];
  const [localReferences, repeatPurchaseRows] = await Promise.all([
    loadLocalTransactionReferences(db, shop, transactionIds),
    includeRepeatPurchaseMetrics
      ? db.$queryRaw<Array<{ repeatOrderCount: bigint; repeatCustomerCount: bigint }>>`
          WITH rewarded_customers AS (
            SELECT DISTINCT ON ("customerGid") "customerGid", "issuedAt"
            FROM "CreditGrant"
            WHERE "shop" = ${shop} AND "status" = 'ISSUED' AND "issuedAt" >= ${start} AND "issuedAt" < ${endExclusive}
            ORDER BY "customerGid", "issuedAt" ASC
          ), observed_repeats AS (
            SELECT DISTINCT r."customerGid", e."payload"->>'admin_graphql_api_id' AS "orderGid"
            FROM rewarded_customers r
            JOIN "WebhookEvent" e ON e."shop" = ${shop} AND e."topic" = 'ORDERS_FULFILLED'
              AND e."status" = 'PROCESSED' AND e."triggeredAt" > r."issuedAt"
              AND e."payload"->>'customerGid' = r."customerGid" AND e."payload"->>'admin_graphql_api_id' <> ''
          )
          SELECT COUNT(DISTINCT "orderGid") AS "repeatOrderCount", COUNT(DISTINCT "customerGid") AS "repeatCustomerCount"
          FROM observed_repeats
        `
      : Promise.resolve([{ repeatOrderCount: 0n, repeatCustomerCount: 0n }]),
  ]);

  return {
    accounts: accountResults.map((result) => result.account).filter((account): account is NonNullable<typeof account> => Boolean(account)),
    transactions,
    creditFlowTransactionIds: localReferences.creditFlowIds,
    refundReversalTransactionIds: localReferences.refundReversalIds,
    coverage: {
      knownAccountCount,
      queriedAccountCount: selectedAccountIds.length,
      accountDataCount: accountResults.filter((result) => !result.error).length,
      transactionHistoryCompleteCount: accountResults.filter((result) => !result.error && result.complete).length,
      transactionHistoryIncompleteCount: accountResults.filter((result) => !result.error && !result.complete).length,
      failedAccountCount: failedAccountResults.length,
      accountReadDiagnostics: uniqueAccountReadDiagnostics,
      transactionReadDiagnostics: uniqueTransactionHistoryDiagnostics,
      cappedAccountCount: Math.max(0, knownAccountCount - selectedAccountIds.length),
      repeatOrderCount: Number(repeatPurchaseRows[0]?.repeatOrderCount ?? 0),
      repeatCustomerCount: Number(repeatPurchaseRows[0]?.repeatCustomerCount ?? 0),
    },
  };
}
