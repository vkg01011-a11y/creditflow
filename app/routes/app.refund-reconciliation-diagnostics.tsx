import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";

const STAGING_SERVICE_ID = "srv-dc2k6dd9fdbs73fuf0d0";
const TEST_SHOP = "creditflow-dev-vivek.myshopify.com";
const TARGET_REVERSAL_ID = "cmwuphpdi001oqc0jn7v9w3ky";

type Money = { amount: string; currencyCode: string };
type CreditTransaction = {
  type: string;
  id: string | null;
  amount: Money | null;
  balanceAfterTransaction: Money | null;
  createdAt: string;
  event: string;
  originType: string | null;
  originOrderId: string | null;
  originOrderName: string | null;
  debitTransactionId: string | null;
  remainingAmount: Money | null;
  expiresAt: string | null;
};
type GraphqlError = { message?: string };
type AccountPage = {
  data?: {
    storeCreditAccount?: {
      id: string;
      balance: Money;
      transactions: {
        edges: Array<{ node: {
          __typename: string;
          amount: Money;
          balanceAfterTransaction: Money;
          createdAt: string;
          event: string;
          origin: { __typename: string; order?: { id: string; name: string } | null } | null;
          id?: string;
          debitTransaction?: { id: string } | null;
          remainingAmount?: Money;
          expiresAt?: string | null;
        } }>;
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    } | null;
  };
  errors?: GraphqlError[];
};
type RefundResponse = {
  data?: {
    refund?: {
      id: string;
      createdAt: string | null;
      processedAt: string;
      note: string | null;
      totalRefundedSet: { shopMoney: Money };
      order: { id: string; name: string };
      refundLineItems: {
        edges: Array<{ node: {
          quantity: number;
          subtotalSet: { shopMoney: Money };
          lineItem: { id: string; title: string };
        } }>;
        pageInfo: { hasNextPage: boolean };
      };
      transactions: {
        edges: Array<{ node: {
          id: string;
          kind: string;
          status: string;
          createdAt: string;
          gateway: string | null;
          amountSet: { shopMoney: Money };
        } }>;
        pageInfo: { hasNextPage: boolean };
      };
    } | null;
  };
  errors?: GraphqlError[];
};

type CreditTransactionNode = {
  __typename: string;
  amount: Money;
  balanceAfterTransaction: Money;
  createdAt: string;
  event: string;
  origin: { __typename: string; order?: { id: string; name: string } | null } | null;
  id?: string;
  debitTransaction?: { id: string } | null;
  remainingAmount?: Money;
  expiresAt?: string | null;
};

function normalizeCreditTransaction(node: CreditTransactionNode): CreditTransaction {
  return {
    type: String(node.__typename ?? "UNKNOWN"),
    id: typeof node.id === "string" ? node.id : null,
    amount: node.amount ?? null,
    balanceAfterTransaction: node.balanceAfterTransaction ?? null,
    createdAt: String(node.createdAt ?? ""),
    event: String(node.event ?? "UNKNOWN"),
    originType: node.origin?.__typename ?? null,
    originOrderId: node.origin?.order?.id ?? null,
    originOrderName: node.origin?.order?.name ?? null,
    debitTransactionId: node.debitTransaction?.id ?? null,
    remainingAmount: node.remainingAmount ?? null,
    expiresAt: node.expiresAt ?? null,
  };
}

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);

  // This diagnostic intentionally cannot run on production or any other shop.
  if (
    process.env.RENDER_SERVICE_ID !== STAGING_SERVICE_ID ||
    session.shop !== TEST_SHOP
  ) {
    throw new Response("Not found", { status: 404 });
  }

  const reversal = await db.creditReversal.findFirst({
    where: { id: TARGET_REVERSAL_ID, shop: TEST_SHOP },
    select: {
      id: true,
      shop: true,
      refundGid: true,
      webhookId: true,
      orderGid: true,
      creditGrantId: true,
      refundedBaseAmount: true,
      amount: true,
      currencyCode: true,
      status: true,
      shopifyTransactionGid: true,
      errorMessage: true,
      createdAt: true,
      processedAt: true,
      creditGrant: {
        select: {
          id: true,
          customerGid: true,
          shopifyAccountGid: true,
          shopifyTransactionGid: true,
          amount: true,
          currencyCode: true,
          rewardBaseAmount: true,
          reversedAmount: true,
          status: true,
          ruleSnapshot: true,
          issuedAt: true,
        },
      },
    },
  });

  if (!reversal || !reversal.creditGrant?.shopifyAccountGid) {
    throw new Response("The target staging reversal or its Store Credit account reference was not found.", { status: 404 });
  }

  const webhook = await db.webhookEvent.findFirst({
    where: { shop: TEST_SHOP, webhookId: reversal.webhookId },
    select: {
      id: true,
      status: true,
      attemptCount: true,
      lastError: true,
      payload: true,
      payloadHash: true,
      receivedAt: true,
    },
  });

  const accountId = reversal.creditGrant.shopifyAccountGid;
  const creditTransactions: CreditTransaction[] = [];
  let accountBalance: Money | null = null;
  let accountIdReturned: string | null = null;
  let accountPages = 0;
  let accountHistoryComplete = false;
  let accountErrors: string[] = [];
  let after: string | null = null;

  while (accountPages < 10) {
    const response = await admin.graphql(`#graphql
      query StagingRefundAccountAudit($id: ID!, $first: Int!, $after: String) {
        storeCreditAccount(id: $id) {
          id
          balance { amount currencyCode }
          transactions(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) {
            edges {
              node {
                __typename
                amount { amount currencyCode }
                balanceAfterTransaction { amount currencyCode }
                createdAt
                event
                origin {
                  __typename
                  ... on OrderTransaction { order { id name } }
                }
                ... on StoreCreditAccountCreditTransaction {
                  id
                  remainingAmount { amount currencyCode }
                  expiresAt
                }
                ... on StoreCreditAccountDebitTransaction { id }
                ... on StoreCreditAccountDebitRevertTransaction {
                  id
                  debitTransaction { id }
                }
              }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    `, { variables: { id: accountId, first: 100, after } });

    const body = await response.json() as AccountPage;
    if (!response.ok || body.errors?.length || !body.data?.storeCreditAccount) {
      accountErrors = (body.errors ?? []).map((item) => item.message ?? "Unknown Shopify GraphQL error");
      if (!accountErrors.length) accountErrors = [`Shopify returned HTTP ${response.status} or no Store Credit account data.`];
      break;
    }

    const account = body.data.storeCreditAccount;
    if (account.id !== accountId) {
      accountErrors = ["Shopify returned an account ID different from the account stored on the original grant."];
      break;
    }

    accountIdReturned = account.id;
    accountBalance = account.balance;
    creditTransactions.push(...account.transactions.edges.map((edge) => normalizeCreditTransaction(edge.node)));
    accountPages += 1;

    if (!account.transactions.pageInfo.hasNextPage) {
      accountHistoryComplete = true;
      break;
    }
    if (!account.transactions.pageInfo.endCursor) {
      accountErrors = ["Shopify reported another transaction page but did not return a cursor."];
      break;
    }
    after = account.transactions.pageInfo.endCursor;
  }

  const refundResponse = await admin.graphql(`#graphql
    query StagingRefundRecordAudit($id: ID!) {
      refund(id: $id) {
        id
        createdAt
        processedAt
        note
        totalRefundedSet { shopMoney { amount currencyCode } }
        order { id name }
        refundLineItems(first: 100) {
          edges {
            node {
              quantity
              subtotalSet { shopMoney { amount currencyCode } }
              lineItem { id title }
            }
          }
          pageInfo { hasNextPage }
        }
        transactions(first: 100) {
          edges {
            node {
              id
              kind
              status
              createdAt
              gateway
              amountSet { shopMoney { amount currencyCode } }
            }
          }
          pageInfo { hasNextPage }
        }
      }
    }
  `, { variables: { id: reversal.refundGid } });

  const refundBody = await refundResponse.json() as RefundResponse;
  const refund = refundBody.data?.refund ?? null;
  const refundErrors = (refundBody.errors ?? []).map((item) => item.message ?? "Unknown Shopify GraphQL error");
  if (!refundResponse.ok && !refundErrors.length) refundErrors.push(`Shopify returned HTTP ${refundResponse.status} while reading the refund.`);

  const originalCreditTransaction = creditTransactions.find(
    (item) => item.id === reversal.creditGrant.shopifyTransactionGid,
  ) ?? null;

  const refundCreatedAt = refund?.createdAt ? new Date(refund.createdAt).getTime() : new Date(reversal.createdAt).getTime();
  const accountDebitsAtOrAfterRefund = creditTransactions.filter((item) =>
    item.type === "StoreCreditAccountDebitTransaction" &&
    Number.isFinite(new Date(item.createdAt).getTime()) &&
    new Date(item.createdAt).getTime() >= refundCreatedAt,
  );

  return {
    environment: "STAGING_ONLY",
    shop: TEST_SHOP,
    inspectedAt: new Date().toISOString(),
    application: {
      reversal: {
        id: reversal.id,
        refundGid: reversal.refundGid,
        webhookId: reversal.webhookId,
        orderGid: reversal.orderGid,
        creditGrantId: reversal.creditGrantId,
        refundedBaseAmount: reversal.refundedBaseAmount.toString(),
        amount: reversal.amount.toString(),
        currencyCode: reversal.currencyCode,
        status: reversal.status,
        shopifyTransactionGid: reversal.shopifyTransactionGid,
        errorMessage: reversal.errorMessage,
        createdAt: reversal.createdAt.toISOString(),
        processedAt: reversal.processedAt?.toISOString() ?? null,
      },
      originalGrant: {
        id: reversal.creditGrant.id,
        customerGid: reversal.creditGrant.customerGid,
        shopifyAccountGid: reversal.creditGrant.shopifyAccountGid,
        shopifyTransactionGid: reversal.creditGrant.shopifyTransactionGid,
        amount: reversal.creditGrant.amount.toString(),
        currencyCode: reversal.creditGrant.currencyCode,
        rewardBaseAmount: reversal.creditGrant.rewardBaseAmount?.toString() ?? null,
        reversedAmount: reversal.creditGrant.reversedAmount?.toString() ?? null,
        status: reversal.creditGrant.status,
        ruleSnapshot: reversal.creditGrant.ruleSnapshot,
        issuedAt: reversal.creditGrant.issuedAt?.toISOString() ?? null,
      },
      webhook: webhook ? {
        id: webhook.id,
        status: webhook.status,
        attemptCount: webhook.attemptCount,
        lastError: webhook.lastError,
        payloadHash: webhook.payloadHash,
        receivedAt: webhook.receivedAt.toISOString(),
        payload: webhook.payload,
      } : null,
    },
    shopify: {
      refund: refund ? {
        id: refund.id,
        createdAt: refund.createdAt,
        processedAt: refund.processedAt,
        note: refund.note,
        totalRefunded: refund.totalRefundedSet.shopMoney,
        order: refund.order,
        refundLineItems: refund.refundLineItems.edges.map((edge) => ({
          quantity: edge.node.quantity,
          subtotal: edge.node.subtotalSet.shopMoney,
          lineItemId: edge.node.lineItem.id,
          title: edge.node.lineItem.title,
        })),
        refundLineItemsHasNextPage: refund.refundLineItems.pageInfo.hasNextPage,
        paymentTransactions: refund.transactions.edges.map((edge) => ({
          id: edge.node.id,
          kind: edge.node.kind,
          status: edge.node.status,
          createdAt: edge.node.createdAt,
          gateway: edge.node.gateway,
          amount: edge.node.amountSet.shopMoney,
        })),
        paymentTransactionsHasNextPage: refund.transactions.pageInfo.hasNextPage,
      } : null,
      refundErrors,
      storeCreditAccount: {
        expectedId: accountId,
        returnedId: accountIdReturned,
        balance: accountBalance,
        historyPagesRead: accountPages,
        historyComplete: accountHistoryComplete,
        historyErrors: accountErrors,
        transactions: creditTransactions,
      },
    },
    comparison: {
      originalGrantTransactionFound: Boolean(originalCreditTransaction),
      originalGrantTransaction: originalCreditTransaction,
      reversalTransactionIdSavedInApp: reversal.shopifyTransactionGid,
      storeCreditDebitsAtOrAfterRefund: accountDebitsAtOrAfterRefund,
      potentialDebitFound: accountDebitsAtOrAfterRefund.length > 0,
      safeToRetry: false,
      note: "Read-only diagnostic. Payment refund transactions are separate from Native Store Credit debit transactions. No mutation or status update was performed.",
    },
  };
}

export default function RefundReconciliationDiagnosticsPage() {
  const data = useLoaderData<typeof loader>();
  return (
    <s-page heading="Staging refund reconciliation — read only">
      <s-section heading="Evidence">
        <s-banner tone="warning">
          Staging development shop only. This page performs read-only checks and cannot issue, reverse or adjust Store Credit.
        </s-banner>
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: "12px", lineHeight: 1.5 }}>
          {JSON.stringify(data, null, 2)}
        </pre>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
