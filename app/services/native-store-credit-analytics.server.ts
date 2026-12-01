import type { authenticate } from "../shopify.server";
import type { PrismaClient } from "@prisma/client";

type ShopifyAdmin = NonNullable<Awaited<ReturnType<typeof authenticate.webhook>>["admin"]>;

type NativeTransaction = {
  __typename?: string;
  id?: string;
  amount?: { amount?: string; currencyCode?: string } | null;
  createdAt?: string;
  event?: string;
  origin?: { __typename?: string } | null;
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

type AccountQueryResponse = {
  data?: {
    storeCreditAccount?: {
      id: string;
      balance?: { amount?: string; currencyCode?: string } | null;
      transactions?: {
        nodes?: NativeTransaction[];
        pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
      } | null;
    } | null;
  };
  errors?: ShopifyGraphQLError[];
};

function buildAccountReadDiagnostics(
  response: { ok: boolean; status: number },
  body: AccountQueryResponse,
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

async function readAccount(admin: ShopifyAdmin, accountGid: string, start: Date, endExclusive: Date) {
  const transactions: NativeTransaction[] = [];
  let balance: { amount: string; currencyCode: string } | null = null;
  let after: string | null = null;
  let complete = false;
  let pages = 0;

  while (pages < MAX_TRANSACTION_PAGES_PER_ACCOUNT) {
    const response = await admin.graphql(`#graphql
      query PikmoraNativeStoreCreditAnalytics($id: ID!, $first: Int!, $after: String) {
        storeCreditAccount(id: $id) {
          id
          balance { amount currencyCode }
          transactions(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) {
            nodes {
              __typename
              amount { amount currencyCode }
              createdAt
              event
              origin { __typename }
              ... on StoreCreditAccountCreditTransaction { id }
              ... on StoreCreditAccountDebitTransaction { id }
              ... on StoreCreditAccountDebitRevertTransaction { id }
              ... on StoreCreditAccountExpirationTransaction { id }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    `, { variables: { id: accountGid, first: TRANSACTION_PAGE_SIZE, after } });

    const body = await response.json() as AccountQueryResponse;
    const account = body.data?.storeCreditAccount;
    if (!response.ok || body.errors?.length || !account?.balance || !account.transactions) {
      const diagnostics = buildAccountReadDiagnostics(response, body);
      const message = body.errors?.map((item) => item.message).filter(Boolean).join("; ") ||
        `Shopify returned HTTP ${response.status} or incomplete account data.`;
      const error = new Error(message) as AccountReadError;
      error.analyticsDiagnostics = diagnostics;
      throw error;
    }
    balance = { amount: String(account.balance.amount ?? "0"), currencyCode: String(account.balance.currencyCode ?? "") };
    const pageNodes = account.transactions.nodes ?? [];
    const inRange = pageNodes.filter((transaction) => {
      const at = new Date(transaction.createdAt ?? "").getTime();
      return Number.isFinite(at) && at >= start.getTime() && at < endExclusive.getTime();
    });
    transactions.push(...inRange);
    pages += 1;

    const oldestAt = pageNodes.length > 0 ? new Date(pageNodes[pageNodes.length - 1].createdAt ?? "").getTime() : Number.POSITIVE_INFINITY;
    if (!account.transactions.pageInfo?.hasNextPage || (Number.isFinite(oldestAt) && oldestAt < start.getTime())) {
      complete = true;
      break;
    }
    const cursor = account.transactions.pageInfo.endCursor;
    if (!cursor) throw new Error("Shopify did not return a transaction pagination cursor.");
    after = cursor;
  }

  return {
    account: { id: accountGid, balance },
    transactions,
    complete,
    pages,
  };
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

export async function loadNativeStoreCreditAnalytics({ db, admin, shop, start, endExclusive }: {
  db: import("@prisma/client").PrismaClient;
  admin: ShopifyAdmin;
  shop: string;
  start: Date;
  endExclusive: Date;
}) {
  const [accountRows, accountCountRows] = await Promise.all([
    db.$queryRaw<Array<{ accountGid: string; latestIssuedAt: Date }>>`
      SELECT "shopifyAccountGid" AS "accountGid", MAX("issuedAt") AS "latestIssuedAt"
      FROM "CreditGrant"
      WHERE "shop" = ${shop}
        AND "status" = 'ISSUED'
        AND "shopifyAccountGid" IS NOT NULL
      GROUP BY "shopifyAccountGid"
      ORDER BY MAX("issuedAt") DESC NULLS LAST, "shopifyAccountGid" ASC
      LIMIT ${MAX_ACCOUNTS_PER_LOAD + 1}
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
  const selectedAccountIds = accountRows.slice(0, MAX_ACCOUNTS_PER_LOAD).map((row) => row.accountGid);
  const accountResults = await mapWithConcurrency(selectedAccountIds, ACCOUNT_CONCURRENCY, async (accountGid) => {
    try {
      return { ...await readAccount(admin, accountGid, start, endExclusive), error: false };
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
  const uniqueAccountReadDiagnostics = Array.from(
    new Map<string, AccountReadDiagnostics>(
      failedAccountDiagnostics.map((diagnostics) => [
        JSON.stringify(diagnostics),
        diagnostics,
      ] as const),
    ).values(),
  ).slice(0, 5);

  if (failedAccountResults.length > 0) {
    console.error("[Pikmora Perks] Native Store Credit analytics account reads failed", {
      failedAccountCount: failedAccountResults.length,
      diagnostics: uniqueAccountReadDiagnostics,
    });
  }

  const transactions = accountResults.flatMap((result) => result.transactions);
  const transactionIds = [...new Set(transactions.map((transaction) => transaction.id).filter((id): id is string => Boolean(id)))];
  const [localReferences, repeatPurchaseRows] = await Promise.all([
    loadLocalTransactionReferences(db, shop, transactionIds),
    db.$queryRaw<Array<{ repeatOrderCount: bigint; repeatCustomerCount: bigint }>>`
      WITH rewarded_customers AS (
        SELECT DISTINCT ON ("customerGid") "customerGid", "issuedAt"
        FROM "CreditGrant"
        WHERE "shop" = ${shop}
          AND "status" = 'ISSUED'
          AND "issuedAt" >= ${start}
          AND "issuedAt" < ${endExclusive}
        ORDER BY "customerGid", "issuedAt" ASC
      ), observed_repeats AS (
        SELECT DISTINCT r."customerGid", e."payload"->>'admin_graphql_api_id' AS "orderGid"
        FROM rewarded_customers r
        JOIN "WebhookEvent" e
          ON e."shop" = ${shop}
         AND e."topic" = 'ORDERS_FULFILLED'
         AND e."status" = 'PROCESSED'
         AND e."triggeredAt" > r."issuedAt"
         AND e."payload"->>'customerGid' = r."customerGid"
         AND e."payload"->>'admin_graphql_api_id' <> ''
      )
      SELECT COUNT(DISTINCT "orderGid") AS "repeatOrderCount",
             COUNT(DISTINCT "customerGid") AS "repeatCustomerCount"
      FROM observed_repeats
    `,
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
      cappedAccountCount: Math.max(0, knownAccountCount - selectedAccountIds.length),
      repeatOrderCount: Number(repeatPurchaseRows[0]?.repeatOrderCount ?? 0),
      repeatCustomerCount: Number(repeatPurchaseRows[0]?.repeatCustomerCount ?? 0),
    },
  };
}
