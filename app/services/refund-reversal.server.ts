
import type { PrismaClient } from "@prisma/client";
import type { authenticate } from "../shopify.server";
import {
  calculateProportionalReversal,
  sumMoneyAmounts,
} from "../domain/refund-reversal.mjs";
import { fromMinorUnits, toMinorUnits } from "../domain/money.mjs";
import { resolveRefundRuleConfiguration } from "../domain/automation-rule-snapshot.mjs";
import { isEmailTypeEnabled, shouldQueueManualReversalEmail } from "../domain/email-preferences.mjs";

type ShopifyAdmin = NonNullable<
  Awaited<ReturnType<typeof authenticate.webhook>>["admin"]
>;

export type NormalizedRefundPayload = {
  refundGid: string;
  orderGid: string;
  lineItems: Array<{
    productId: string | null;
    subtotal: string | null;
    currencyCode: string | null;
  }>;
  detailsComplete?: boolean;
  paymentRefundRecorded?: boolean;
  nonMerchandiseRefundType?: "SHIPPING_ONLY" | "TAX_OR_ADJUSTMENT_ONLY" | null;
  detailsError?: string | null;
};

type ProcessRefundResult =
  | { status: "PROCESSED"; reason: string }
  | { status: "RETRY"; reason: string }
  | { status: "REVIEW_REQUIRED"; reason: string };

type DebitResponse = {
  data?: {
    storeCreditAccountDebit?: {
      storeCreditAccountTransaction?: { id: string } | null;
      userErrors?: Array<{ message?: string; field?: string[] }>;
    } | null;
  };
  errors?: Array<{ message?: string }>;
};

type RefundMoney = { amount: string; currencyCode: string };
type RefundConnection<T> = {
  edges: Array<{ node: T }>;
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
};
type RefundDetailsNode = {
  __typename?: string;
  id?: string;
  refundLineItems?: RefundConnection<{
    subtotalSet?: { shopMoney?: RefundMoney };
    lineItem?: { product?: { id?: string | null } | null } | null;
  }>;
  refundShippingLines?: RefundConnection<{
    subtotalAmountSet?: { shopMoney?: RefundMoney };
    taxAmountSet?: { shopMoney?: RefundMoney };
  }>;
  orderAdjustments?: RefundConnection<{
    amountSet?: { shopMoney?: RefundMoney };
    taxAmountSet?: { shopMoney?: RefundMoney };
  }>;
  transactions?: RefundConnection<{
    kind?: string;
    status?: string;
    amountSet?: { shopMoney?: RefundMoney };
  }>;
};
type RefundDetailsResponse = {
  data?: { node?: RefundDetailsNode | null };
  errors?: Array<{ message?: string }>;
};

function readRefundConnection<T>(
  connection: RefundConnection<T> | undefined,
  label: string,
) {
  if (!connection || !Array.isArray(connection.edges) ||
      !connection.pageInfo ||
      typeof connection.pageInfo.hasNextPage !== "boolean") {
    throw new Error("Shopify returned incomplete " + label + " refund details.");
  }
  if (connection.pageInfo.hasNextPage && !connection.pageInfo.endCursor) {
    throw new Error("Shopify did not return a cursor for the next " + label + " refund page.");
  }
  return connection;
}

function refundProductId(value: string | null | undefined) {
  if (!value) return null;
  const id = value.split("/").pop() ?? "";
  return /^\d+$/.test(id) ? id : null;
}

/**
 * Webhook payloads do not always contain all refund components. When any
 * required component is absent, this reads the complete Shopify Refund
 * resource and all pages before deciding whether merchandise was refunded.
 */
async function fetchCompleteRefundDetails(
  admin: ShopifyAdmin,
  refund: NormalizedRefundPayload,
): Promise<NormalizedRefundPayload> {
  const query = `#graphql
    query CreditFlowCompleteRefund(
      $id: ID!,
      $lineAfter: String,
      $shippingAfter: String,
      $adjustmentAfter: String,
      $transactionAfter: String
    ) {
      node(id: $id) {
        __typename
        ... on Refund {
          id
          refundLineItems(first: 250, after: $lineAfter) {
            edges { node {
              subtotalSet { shopMoney { amount currencyCode } }
              lineItem { product { id } }
            } }
            pageInfo { hasNextPage endCursor }
          }
          refundShippingLines(first: 250, after: $shippingAfter) {
            edges { node {
              subtotalAmountSet { shopMoney { amount currencyCode } }
              taxAmountSet { shopMoney { amount currencyCode } }
            } }
            pageInfo { hasNextPage endCursor }
          }
          orderAdjustments(first: 250, after: $adjustmentAfter) {
            edges { node {
              amountSet { shopMoney { amount currencyCode } }
              taxAmountSet { shopMoney { amount currencyCode } }
            } }
            pageInfo { hasNextPage endCursor }
          }
          transactions(first: 250, after: $transactionAfter) {
            edges { node {
              kind
              status
              amountSet { shopMoney { amount currencyCode } }
            } }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    }
  `;

  const lineItems: NormalizedRefundPayload["lineItems"] = [];
  const shippingLines: Array<{
    subtotal: string;
    tax: string;
    currencyCode: string;
  }> = [];
  const adjustments: Array<{
    amount: string;
    tax: string;
    currencyCode: string;
  }> = [];
  const transactions: Array<{
    kind: string;
    status: string;
    amount: string;
    currencyCode: string;
  }> = [];

  let lineAfter: string | null = null;
  let shippingAfter: string | null = null;
  let adjustmentAfter: string | null = null;
  let transactionAfter: string | null = null;
  let lineDone = false;
  let shippingDone = false;
  let adjustmentDone = false;
  let transactionDone = false;
  let firstPage = true;

  for (let page = 0; page < 25; page += 1) {
    const response = await admin.graphql(query, {
      variables: {
        id: refund.refundGid,
        lineAfter,
        shippingAfter,
        adjustmentAfter,
        transactionAfter,
      },
    });
    const body = (await response.json()) as RefundDetailsResponse;
    if (!response.ok || (body.errors?.length ?? 0) > 0) {
      const message = body.errors?.map((item) => item.message).filter(Boolean).join("; ");
      throw new Error(message || "Shopify could not retrieve the complete refund details.");
    }
    const node = body.data?.node;
    if (!node || node.__typename !== "Refund" || node.id !== refund.refundGid) {
      throw new Error("Shopify did not return the requested Refund record.");
    }

    const lines = readRefundConnection(node.refundLineItems, "merchandise");
    const shipping = readRefundConnection(node.refundShippingLines, "shipping");
    const orderAdjustments = readRefundConnection(node.orderAdjustments, "adjustment");
    const paymentTransactions = readRefundConnection(node.transactions, "payment");

    if (firstPage || !lineDone) {
      for (const edge of lines.edges) {
        const money = edge.node.subtotalSet?.shopMoney;
        lineItems.push({
          productId: refundProductId(edge.node.lineItem?.product?.id),
          subtotal: money && /^\d+(?:\.\d+)?$/.test(String(money.amount))
            ? String(money.amount)
            : null,
          currencyCode: money?.currencyCode
            ? String(money.currencyCode).toUpperCase()
            : null,
        });
      }
    }
    if (firstPage || !shippingDone) {
      for (const edge of shipping.edges) {
        const subtotal = edge.node.subtotalAmountSet?.shopMoney;
        const tax = edge.node.taxAmountSet?.shopMoney;
        if (!subtotal?.currencyCode || !tax?.currencyCode) {
          throw new Error("Shopify returned incomplete shipping refund money fields.");
        }
        shippingLines.push({
          subtotal: String(subtotal.amount),
          tax: String(tax.amount),
          currencyCode: String(subtotal.currencyCode).toUpperCase(),
        });
      }
    }
    if (firstPage || !adjustmentDone) {
      for (const edge of orderAdjustments.edges) {
        const amount = edge.node.amountSet?.shopMoney;
        const tax = edge.node.taxAmountSet?.shopMoney;
        if (!amount?.currencyCode || !tax?.currencyCode) {
          throw new Error("Shopify returned incomplete refund adjustment money fields.");
        }
        adjustments.push({
          amount: String(amount.amount),
          tax: String(tax.amount),
          currencyCode: String(amount.currencyCode).toUpperCase(),
        });
      }
    }
    if (firstPage || !transactionDone) {
      for (const edge of paymentTransactions.edges) {
        const money = edge.node.amountSet?.shopMoney;
        if (!money?.currencyCode) {
          throw new Error("Shopify returned incomplete refund payment transaction details.");
        }
        transactions.push({
          kind: String(edge.node.kind ?? "").toUpperCase(),
          status: String(edge.node.status ?? "").toUpperCase(),
          amount: String(money.amount),
          currencyCode: String(money.currencyCode).toUpperCase(),
        });
      }
    }

    lineDone = !lines.pageInfo.hasNextPage;
    shippingDone = !shipping.pageInfo.hasNextPage;
    adjustmentDone = !orderAdjustments.pageInfo.hasNextPage;
    transactionDone = !paymentTransactions.pageInfo.hasNextPage;
    lineAfter = lineDone ? null : lines.pageInfo.endCursor;
    shippingAfter = shippingDone ? null : shipping.pageInfo.endCursor;
    adjustmentAfter = adjustmentDone ? null : orderAdjustments.pageInfo.endCursor;
    transactionAfter = transactionDone ? null : paymentTransactions.pageInfo.endCursor;
    firstPage = false;

    if (lineDone && shippingDone && adjustmentDone && transactionDone) break;
  }

  if (!(lineDone && shippingDone && adjustmentDone && transactionDone)) {
    throw new Error("Shopify refund details exceeded the safe pagination limit.");
  }

  const paymentRefundRecorded = transactions.some((item) =>
    item.kind === "REFUND" && item.status === "SUCCESS" &&
    /^\d+(?:\.\d+)?$/.test(item.amount) && Number(item.amount) > 0
  );
  const hasShippingAmount = shippingLines.some((item) =>
    /^\d+(?:\.\d+)?$/.test(item.subtotal) && Number(item.subtotal) > 0
  );
  const hasShippingTax = shippingLines.some((item) =>
    /^\d+(?:\.\d+)?$/.test(item.tax) && Number(item.tax) > 0
  );
  const nonMerchandiseRefundType = hasShippingAmount
    ? "SHIPPING_ONLY" as const
    : adjustments.length > 0 || hasShippingTax
      ? "TAX_OR_ADJUSTMENT_ONLY" as const
      : null;

  return {
    ...refund,
    lineItems,
    detailsComplete: true,
    detailsError: null,
    paymentRefundRecorded,
    nonMerchandiseRefundType,
  };
}

function noMerchandiseRefundReview(refund: NormalizedRefundPayload) {
  if (refund.nonMerchandiseRefundType === "SHIPPING_ONLY") {
    return "SHIPPING_ONLY_REFUND_NO_LINE_ITEMS: Shopify returned shipping refund details but no merchandise refund lines. Shipping is not part of the eligible merchandise reward basis, so no automatic Store Credit debit was made.";
  }
  if (refund.nonMerchandiseRefundType === "TAX_OR_ADJUSTMENT_ONLY") {
    return "TAX_OR_ADJUSTMENT_ONLY_REFUND_NO_LINE_ITEMS: Shopify returned tax or adjustment details but no merchandise refund lines. These amounts are not a safe substitute for the eligible merchandise reward basis, so no automatic Store Credit debit was made.";
  }
  if (refund.paymentRefundRecorded) {
    return "PAYMENT_ONLY_REFUND_NO_LINE_ITEMS: Shopify has recorded a payment refund, but has not provided merchandise refund details required to calculate the reward reversal. The payment refund amount is not used as the reward basis. No automatic Store Credit debit was made.";
  }
  return "REFUND_NO_MERCHANDISE_LINES: Shopify returned no merchandise refund lines or other verifiable merchandise basis. No automatic Store Credit debit was made; review the refund before changing Store Credit.";
}


function parseProductIds(value: string): string[] {
  let parsed: unknown;
  try { parsed = JSON.parse(value || "[]"); }
  catch { throw new Error("The reward rule has invalid product eligibility data."); }
  if (!Array.isArray(parsed)) throw new Error("The reward rule product eligibility data is invalid.");
  return parsed.map(String);
}

function selectRefundBase(refund: NormalizedRefundPayload, grant: {
  currencyCode: string;
  ruleSnapshot?: unknown;
}) {
  const currencyCode = grant.currencyCode.toUpperCase();
  if (refund.detailsError || refund.detailsComplete !== true) {
    throw new Error(
      "REFUND_DETAILS_INCOMPLETE: " +
      (refund.detailsError || "Shopify refund details could not be verified completely. Review the refund before changing Store Credit."),
    );
  }
  if (
    typeof grant.ruleSnapshot !== "object" ||
    grant.ruleSnapshot === null ||
    Array.isArray(grant.ruleSnapshot)
  ) {
    throw new Error(
      "The grant has no immutable reward-rule snapshot. Review it manually before changing store credit.",
    );
  }

  // Refund math must never inherit today's edited rule settings. Only the
  // immutable settings captured when this grant was issued are authoritative.
  const ruleConfig = resolveRefundRuleConfiguration({
    ruleSnapshot: grant.ruleSnapshot,
    rule: null,
  });
  const { rewardBase, productMode, productIds: productIdsJson } = ruleConfig;

  const productIds = rewardBase === "ELIGIBLE_ITEMS" && productMode !== "ALL"
    ? parseProductIds(productIdsJson)
    : [];

  if (rewardBase === "ELIGIBLE_ITEMS" && productMode !== "ALL" &&
      refund.lineItems.some((item) => item.productId == null)) {
    throw new Error("A refund line is missing its product ID, so eligible-item cashback cannot be calculated safely.");
  }

  if (refund.lineItems.length === 0) {
    throw new Error(noMerchandiseRefundReview(refund));
  }

  if (refund.lineItems.some((item) =>
    typeof item.subtotal !== "string" || !/^\d+(?:\.\d+)?$/.test(item.subtotal)
  )) {
    throw new Error("A refund line is missing a valid subtotal. Review it manually before changing store credit.");
  }

  const selected: string[] = [];
  for (const item of refund.lineItems) {
    if (!item.currencyCode || item.currencyCode !== currencyCode) {
      throw new Error(
        "Refund line currency is missing or does not match reward currency " + currencyCode + ".",
      );
    }
    const included =
      rewardBase === "ORDER_SUBTOTAL" ||
      productMode === "ALL" ||
      (productMode === "INCLUDE" && productIds.includes(String(item.productId))) ||
      (productMode === "EXCLUDE" && !productIds.includes(String(item.productId)));
    if (included && typeof item.subtotal === "string") selected.push(item.subtotal);
  }

  return sumMoneyAmounts(selected, currencyCode);
}

async function reserveReversal({ db, shop, refund, webhookId, grantId }: {
  db: PrismaClient; shop: string; refund: NormalizedRefundPayload;
  webhookId: string; grantId: string;
}) {
  return db.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(
      'SELECT "id" FROM "CreditGrant" WHERE "id" = $1 AND "shop" = $2 FOR UPDATE',
      grantId, shop,
    );

    const grant = await tx.creditGrant.findFirst({
      where: { id: grantId, shop, orderGid: refund.orderGid },
    });
    if (!grant) return { kind: "SKIP" as const };

    const writeReview = async (reason: string) => {
      await tx.creditReversal.create({
        data: {
          shop,
          refundGid: refund.refundGid,
          webhookId,
          orderGid: refund.orderGid,
          creditGrantId: grant.id,
          refundedBaseAmount: "0",
          amount: "0",
          currencyCode: grant.currencyCode,
          status: "REVIEW_REQUIRED",
          errorMessage: reason.slice(0, 2000),
        },
      });
      return { kind: "REVIEW" as const, reason };
    };

    const existing = await tx.creditReversal.findUnique({
      where: { shop_refundGid_creditGrantId: {
        shop, refundGid: refund.refundGid, creditGrantId: grant.id,
      } },
    });
    if (existing) {
      if (existing.status === "REVERSED" || existing.status === "NO_REVERSAL") {
        return { kind: "DONE" as const };
      }

      // A crashed worker can leave a reservation PROCESSING. After the same
      // 15-minute lease used by the queue, expose it as manual-review work.
      if (existing.status === "PROCESSING") {
        if (Date.now() - existing.updatedAt.getTime() < 15 * 60 * 1000) {
          return {
            kind: "WAIT" as const,
            reason: "This refund debit is currently being processed by another worker.",
          };
        }

        const reason =
          "The previous worker lease expired before the debit outcome was confirmed. Reconcile Shopify's store-credit transactions before retrying.";
        await tx.creditReversal.update({
          where: { id: existing.id },
          data: { status: "REVIEW_REQUIRED", errorMessage: reason },
        });
        return { kind: "REVIEW" as const, reason };
      }

      return { kind: "REVIEW" as const, reason: existing.errorMessage ||
        "A reversal for this refund already exists without a confirmed outcome." };
    }

    if (grant.status === "REVERSED") return { kind: "SKIP" as const };
    if (grant.status !== "ISSUED" && grant.status !== "PARTIALLY_REVERSED") {
      return writeReview("The cashback grant is in " + grant.status +
        " state and must be reconciled before it can be reversed.");
    }
    const shopifyAccountGid = grant.shopifyAccountGid;
    if (!shopifyAccountGid) {
      return writeReview(
        "The grant has no saved Shopify Store Credit account reference. Reconcile the account before changing Store Credit.",
      );
    }
    if (!grant.rewardBaseAmount || grant.rewardBaseAmount.lte(0)) {
      return writeReview(
        "The grant has no stored reward basis. This legacy grant needs manual reconciliation.",
      );
    }

    const unresolved = await tx.creditReversal.findFirst({
      where: { creditGrantId: grant.id, status: { in: ["PROCESSING", "REVIEW_REQUIRED"] } },
      orderBy: { createdAt: "asc" },
    });
    if (unresolved) {
      if (
        unresolved.status === "PROCESSING" &&
        Date.now() - unresolved.updatedAt.getTime() < 15 * 60 * 1000
      ) {
        return {
          kind: "WAIT" as const,
          reason: "Another refund debit for this cashback grant is currently in progress.",
        };
      }

      if (unresolved.status === "PROCESSING") {
        await tx.creditReversal.update({
          where: { id: unresolved.id },
          data: {
            status: "REVIEW_REQUIRED",
            errorMessage: "The previous worker lease expired before the debit outcome was confirmed. Reconcile Shopify's store-credit transactions.",
          },
        });
      }

      return writeReview(
        "A previous reversal has an uncertain outcome. Reconcile its Shopify transaction before another debit.",
      );
    }

    let refundBaseAmount: string;
    try { refundBaseAmount = selectRefundBase(refund, grant); }
    catch (error) {
      return writeReview(
        error instanceof Error ? error.message : "Refund basis could not be calculated.",
      );
    }

    const prior = await tx.creditReversal.findMany({
      where: { creditGrantId: grant.id, status: { in: ["REVERSED", "NO_REVERSAL"] } },
      orderBy: { createdAt: "asc" },
      select: { refundedBaseAmount: true, amount: true },
    });

    let previouslyRefundedBaseAmount: string;
    let priorReversedAmount: string;
    try {
      previouslyRefundedBaseAmount = sumMoneyAmounts(
        prior.map((item) => item.refundedBaseAmount.toString()), grant.currencyCode,
      );
      priorReversedAmount = sumMoneyAmounts(
        prior.map((item) => item.amount.toString()), grant.currencyCode,
      );
    } catch (error) {
      return writeReview(
        error instanceof Error ? error.message : "Prior reversals could not be reconciled.",
      );
    }

    const storedReversedAmount = grant.reversedAmount?.toString() ?? "0";
    if (sumMoneyAmounts([storedReversedAmount], grant.currencyCode) !== priorReversedAmount) {
      return writeReview("Grant reversal totals do not match the reversal ledger.");
    }

    let calculation: ReturnType<typeof calculateProportionalReversal>;
    try {
      calculation = calculateProportionalReversal({
        grantAmount: grant.amount.toString(),
        rewardBaseAmount: grant.rewardBaseAmount.toString(),
        previouslyRefundedBaseAmount,
        refundBaseAmount,
        previouslyReversedAmount: priorReversedAmount,
        currencyCode: grant.currencyCode,
      });
    } catch (error) {
      return writeReview(
        error instanceof Error ? error.message : "Proportional reversal could not be calculated.",
      );
    }

    const amountIsZero = /^0(?:\.0+)?$/.test(calculation.amount);
    const reversal = await tx.creditReversal.create({
      data: {
        shop, refundGid: refund.refundGid, webhookId,
        orderGid: refund.orderGid, creditGrantId: grant.id,
        refundedBaseAmount: refundBaseAmount,
        amount: calculation.amount,
        currencyCode: grant.currencyCode,
        status: amountIsZero ? "NO_REVERSAL" : "PROCESSING",
        ...(amountIsZero ? { processedAt: new Date() } : {}),
      },
    });

    return {
      kind: amountIsZero ? "DONE" as const : "RESERVED" as const,
      reversalId: reversal.id,
      amount: calculation.amount,
      nextReversedAmount: calculation.targetReversedAmount,
      fullyReversed: calculation.fullyReversed,
      currencyCode: grant.currencyCode,
      shopifyAccountGid,
      customerGid: grant.customerGid,
      grantId: grant.id,
      notifyCustomer: typeof grant.ruleSnapshot === "object" &&
        grant.ruleSnapshot !== null && !Array.isArray(grant.ruleSnapshot) &&
        (grant.ruleSnapshot as Record<string, unknown>).notifyCustomer === true,
    };
  });
}

export async function processRefund({ db, admin, shop, webhookId, refund }: {
  db: PrismaClient; admin: ShopifyAdmin; shop: string;
  webhookId: string; refund: NormalizedRefundPayload;
}): Promise<ProcessRefundResult> {
  const allGrants = await db.creditGrant.findMany({
    where: { shop, orderGid: refund.orderGid },
    select: { id: true, status: true },
    orderBy: { createdAt: "asc" },
  });

  if (allGrants.length === 0) {
    const processedFulfillment = await db.webhookEvent.findFirst({
      where: {
        shop, topic: "ORDERS_FULFILLED", status: "PROCESSED",
        payload: { path: ["admin_graphql_api_id"], equals: refund.orderGid },
      },
      select: { id: true },
    });
    if (processedFulfillment) {
      return { status: "PROCESSED", reason: "No cashback grant was issued for this order." };
    }
    return { status: "RETRY", reason:
      "Waiting for the order's fulfillment reward to finish before reconciling its refund." };
  }

  const unresolvedGrants = allGrants.filter((grant) =>
    grant.status === "PROCESSING" || grant.status === "REVIEW_REQUIRED"
  );
  if (unresolvedGrants.length > 0) {
    for (const grant of unresolvedGrants) {
      await reserveReversal({
        db, shop, refund, webhookId, grantId: grant.id,
      });
    }
    return { status: "REVIEW_REQUIRED", reason:
      "The order has a cashback grant with an uncertain outcome. Reconcile it before processing the refund." };
  }

  const grants = allGrants.filter((grant) =>
    grant.status === "ISSUED" || grant.status === "PARTIALLY_REVERSED"
  );

  if (grants.length === 0) {
    return { status: "PROCESSED", reason: "No cashback grant requires a refund reversal." };
  }

  let resolvedRefund = refund;
  if (refund.detailsComplete !== true) {
    try {
      resolvedRefund = await fetchCompleteRefundDetails(admin, refund);
    } catch (error) {
      resolvedRefund = {
        ...refund,
        detailsComplete: false,
        detailsError: error instanceof Error
          ? error.message
          : "Shopify refund details could not be retrieved completely.",
      };
    }
  }

  for (const candidate of grants) {
    const reservation = await reserveReversal({
      db, shop, refund: resolvedRefund, webhookId, grantId: candidate.id,
    });
    if (reservation.kind === "WAIT") {
      return { status: "RETRY", reason: reservation.reason };
    }
    if (reservation.kind === "REVIEW") {
      return { status: "REVIEW_REQUIRED", reason: reservation.reason };
    }
    if (reservation.kind === "SKIP" || reservation.kind === "DONE") continue;

    // Commit the unique reservation before the external mutation; never blindly retry.
    let transactionId: string | undefined;
    try {
      const response = await admin.graphql(
        "mutation CreditFlowStoreCreditDebit($id: ID!, $debitInput: StoreCreditAccountDebitInput!) { " +
        "storeCreditAccountDebit(id: $id, debitInput: $debitInput) { " +
        "storeCreditAccountTransaction { id } userErrors { message field } } }",
        {
          variables: {
            id: reservation.shopifyAccountGid,
            debitInput: { debitAmount: {
              amount: reservation.amount, currencyCode: reservation.currencyCode,
            } },
          },
        },
      );

      const body = (await response.json()) as DebitResponse;
      const payload = body.data?.storeCreditAccountDebit;
      const errors = [...(body.errors ?? []), ...(payload?.userErrors ?? [])];
      transactionId = payload?.storeCreditAccountTransaction?.id;

      if (!response.ok || errors.length > 0 || !transactionId) {
        const message = errors.map((item) => item.message).filter(Boolean).join("; ") ||
          "Shopify debit returned HTTP " + response.status + " without a transaction ID.";
        await db.creditReversal.updateMany({
          where: { id: reservation.reversalId, status: "PROCESSING" },
          data: {
            status: "REVIEW_REQUIRED",
            ...(transactionId ? { shopifyTransactionGid: transactionId } : {}),
            errorMessage: message.slice(0, 2000),
          },
        });
        return { status: "REVIEW_REQUIRED", reason: message };
      }

      // Save Shopify's exact transaction reference before committing the
      // aggregate metadata. If the following transaction fails, operations
      // can reconcile the known external debit without issuing another one.
      const referenceSaved = await db.creditReversal.updateMany({
        where: { id: reservation.reversalId, status: "PROCESSING" },
        data: { shopifyTransactionGid: transactionId },
      });
      if (referenceSaved.count !== 1) {
        const reason = "Shopify confirmed the debit, but its reversal reservation changed before the transaction reference could be saved. Reconcile Shopify before taking any further action.";
        await db.creditReversal.updateMany({
          where: { id: reservation.reversalId, status: { in: ["PROCESSING", "REVIEW_REQUIRED"] } },
          data: { status: "REVIEW_REQUIRED", shopifyTransactionGid: transactionId, errorMessage: reason },
        });
        return { status: "REVIEW_REQUIRED", reason };
      }

      await db.$transaction(async (tx) => {
        await tx.creditReversal.update({
          where: { id: reservation.reversalId },
          data: {
            status: "REVERSED", shopifyTransactionGid: transactionId,
            processedAt: new Date(), errorMessage: null,
          },
        });
        await tx.creditGrant.update({
          where: { id: reservation.grantId },
          data: {
            reversedAmount: reservation.nextReversedAmount,
            status: reservation.fullyReversed ? "REVERSED" : "PARTIALLY_REVERSED",
          },
        });
        await tx.creditLedgerEntry.create({
          data: {
            shop,
            eventKey: "refund:" + shop + ":" + refund.refundGid + ":" + reservation.grantId,
            customerGid: reservation.customerGid,
            orderGid: refund.orderGid,
            creditGrantId: reservation.grantId,
            transactionType: "REWARD_REVERSAL",
            direction: "DEBIT",
            amount: reservation.amount,
            currencyCode: reservation.currencyCode,
            reason: "Cashback reversal for refund " + refund.refundGid,
            shopifyTransactionGid: transactionId,
          },
        });

      });

      // Queue the email after the financial ledger transaction has committed.
      // A provider/queue failure must not unwind a confirmed Shopify debit.
      if (reservation.notifyCustomer) {
        try {
          const emailSettings = await db.emailNotificationSettings.findUnique({
            where: { shop },
            select: { emailNotificationsEnabled: true, issuedEmailMode: true, reversalEmailEnabled: true },
          });
          if (isEmailTypeEnabled(emailSettings, "CREDIT_REVERSED") &&
              emailSettings?.issuedEmailMode === "CREDITFLOW_CUSTOM") {
            await db.notification.create({
              data: {
                shop,
                customerGid: reservation.customerGid,
                dedupeKey: "credit-reversed:" + shop + ":" + reservation.reversalId,
                type: "CREDIT_REVERSED",
                status: "QUEUED",
                templateKey: "CREDIT_REVERSED",
                creditReversalId: reservation.reversalId,
                refundGid: refund.refundGid,
                metadata: {
                  creditReversalId: reservation.reversalId,
                  creditGrantId: reservation.grantId,
                  refundGid: refund.refundGid,
                  amount: reservation.amount,
                  currencyCode: reservation.currencyCode,
                },
                scheduledAt: new Date(),
              },
            });
          }
        } catch (notificationError) {
          console.error("[CreditFlow] Automatic refund adjustment email could not be queued", {
            shop,
            reversalId: reservation.reversalId,
            errorName: notificationError instanceof Error ? notificationError.name : "UnknownError",
          });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown Shopify debit or persistence error";
      try {
        await db.creditReversal.updateMany({
          where: { id: reservation.reversalId, status: "PROCESSING" },
          data: {
            status: "REVIEW_REQUIRED",
            ...(transactionId ? { shopifyTransactionGid: transactionId } : {}),
            errorMessage: message.slice(0, 2000),
          },
        });
      } catch (markError) {
        console.error("[CreditFlow] Unable to mark uncertain refund reversal:", markError);
      }
      return { status: "REVIEW_REQUIRED", reason:
        "The debit outcome is uncertain. Reconcile the Shopify store-credit transaction before taking any further action." };
    }
  }

  return { status: "PROCESSED", reason: "Refund has been reconciled against the cashback grants." };
}


type ManualResolutionType = "NO_REVERSAL" | "MANUAL_REVERSAL";
type ManualResolutionInput = {
  db: PrismaClient;
  admin: ShopifyAdmin;
  shop: string;
  reversalId: string;
  resolutionType: ManualResolutionType;
  amount?: string;
  reason: string;
  actorId?: string | null;
  notifyCustomer?: boolean;
};
type ManualResolutionResult =
  | { status: "RESOLVED"; message: string; amount: string; shopifyTransactionGid: string | null }
  | { status: "REVIEW_REQUIRED" | "CONFLICT" | "REJECTED"; message: string };

const MANUALLY_RESOLVABLE_REVIEW_CODES = new Set([
  "PAYMENT_ONLY_REFUND_NO_LINE_ITEMS",
  "SHIPPING_ONLY_REFUND_NO_LINE_ITEMS",
  "TAX_OR_ADJUSTMENT_ONLY_REFUND_NO_LINE_ITEMS",
  "REFUND_NO_MERCHANDISE_LINES",
  "REFUND_DETAILS_INCOMPLETE",
  "MANUAL_RESOLUTION_REJECTED",
  "MANUAL_RESOLUTION_INSUFFICIENT_STORE_CREDIT",
  "MANUAL_BALANCE_LOOKUP_FAILED",
]);

function reviewCodeFromMessage(value: string | null | undefined) {
  return /^([A-Z0-9_]+):/.exec(value ?? "")?.[1] ?? null;
}

/**
 * Merchant resolution is serialized on the original grant row. A review row
 * can transition only once from REVIEW_REQUIRED to PROCESSING/NO_REVERSAL.
 * The unique reversal and ledger keys make duplicate form submissions safe.
 */
export async function resolveRefundManually(input: ManualResolutionInput): Promise<ManualResolutionResult> {
  const reason = input.reason.trim().slice(0, 1000);
  if (reason.length < 8) {
    return { status: "REJECTED", message: "Enter a clear reason of at least 8 characters." };
  }
  if (input.resolutionType !== "NO_REVERSAL" && input.resolutionType !== "MANUAL_REVERSAL") {
    return { status: "REJECTED", message: "Choose a supported manual refund resolution." };
  }

  const reservation = await input.db.$transaction(async (tx) => {
    const initial = await tx.creditReversal.findFirst({
      where: { id: input.reversalId, shop: input.shop },
      select: { creditGrantId: true },
    });
    if (!initial) return { kind: "MISSING" as const };

    await tx.$queryRawUnsafe(
      'SELECT "id" FROM "CreditGrant" WHERE "id" = $1 AND "shop" = $2 FOR UPDATE',
      initial.creditGrantId,
      input.shop,
    );

    const reversal = await tx.creditReversal.findFirst({
      where: { id: input.reversalId, shop: input.shop },
      include: { creditGrant: true },
    });
    if (!reversal) return { kind: "MISSING" as const };
    if (reversal.status !== "REVIEW_REQUIRED" || reversal.shopifyTransactionGid) {
      return { kind: "CONFLICT" as const };
    }

    const reviewCode = reviewCodeFromMessage(reversal.errorMessage);
    if (!reviewCode || !MANUALLY_RESOLVABLE_REVIEW_CODES.has(reviewCode)) {
      return { kind: "CONFLICT" as const };
    }

    const grant = reversal.creditGrant;
    if (grant.status !== "ISSUED" && grant.status !== "PARTIALLY_REVERSED") {
      return { kind: "CONFLICT" as const };
    }

    const unresolved = await tx.creditReversal.findFirst({
      where: {
        creditGrantId: grant.id,
        status: { in: ["PROCESSING", "REVIEW_REQUIRED"] },
        id: { not: reversal.id },
      },
      select: { id: true },
    });
    if (unresolved) return { kind: "CONFLICT" as const };

    const now = new Date();
    if (input.resolutionType === "NO_REVERSAL") {
      await tx.creditReversal.update({
        where: { id: reversal.id },
        data: {
          amount: "0",
          status: "NO_REVERSAL",
          errorMessage: null,
          processedAt: now,
        },
      });
      await tx.auditLog.create({
        data: {
          shop: input.shop,
          actorType: "SHOPIFY_ADMIN_USER",
          actorId: input.actorId ?? null,
          action: "MANUAL_REFUND_RESOLUTION_ZERO",
          entityType: "CREDIT_REVERSAL",
          entityId: reversal.id,
          reason,
          metadata: {
            resolutionType: "NO_REVERSAL",
            amount: "0",
            currencyCode: grant.currencyCode,
            refundGid: reversal.refundGid,
            shopifyTransactionGid: null,
            reviewCode,
          },
        },
      });
      return { kind: "ZERO" as const };
    }

    if (!grant.shopifyAccountGid) {
      return { kind: "INVALID" as const, message: "The original Shopify Store Credit account is not saved on this reward. Reconcile the account before resolving." };
    }

    const previousRows = await tx.creditReversal.findMany({
      where: { creditGrantId: grant.id, status: "REVERSED" },
      select: { amount: true },
    });
    const previousReversed = sumMoneyAmounts(
      previousRows.map((row) => row.amount.toString()),
      grant.currencyCode,
    );
    const storedReversed = sumMoneyAmounts(
      [grant.reversedAmount?.toString() ?? "0"],
      grant.currencyCode,
    );
    if (previousReversed !== storedReversed) {
      return { kind: "INVALID" as const, message: "The stored reward reversal total does not match its reversal records. Reconcile it before applying another debit." };
    }

    let amountMinor: bigint;
    try {
      amountMinor = toMinorUnits(String(input.amount ?? ""), grant.currencyCode);
    } catch (error) {
      return { kind: "INVALID" as const, message: error instanceof Error ? error.message : "Enter a valid amount." };
    }
    if (amountMinor <= 0n) {
      return { kind: "INVALID" as const, message: "A manual reversal amount must be greater than zero. Use the zero-value option when no debit is required." };
    }

    const grantMinor = toMinorUnits(grant.amount.toString(), grant.currencyCode);
    const previousMinor = toMinorUnits(previousReversed, grant.currencyCode);
    const remainingMinor = grantMinor - previousMinor;
    if (remainingMinor <= 0n || amountMinor > remainingMinor) {
      return {
        kind: "INVALID" as const,
        message: "The manual reversal cannot exceed the remaining unreversed reward of " +
          fromMinorUnits(remainingMinor > 0n ? remainingMinor : 0n, grant.currencyCode) + " " + grant.currencyCode + ".",
      };
    }

    const nextReversedAmount = fromMinorUnits(previousMinor + amountMinor, grant.currencyCode);
    const amount = fromMinorUnits(amountMinor, grant.currencyCode);
    await tx.creditReversal.update({
      where: { id: reversal.id },
      data: { amount, status: "PROCESSING", errorMessage: null },
    });
    await tx.auditLog.create({
      data: {
        shop: input.shop,
        actorType: "SHOPIFY_ADMIN_USER",
        actorId: input.actorId ?? null,
        action: "MANUAL_REFUND_RESOLUTION_STARTED",
        entityType: "CREDIT_REVERSAL",
        entityId: reversal.id,
        reason,
        metadata: {
          resolutionType: "MANUAL_REVERSAL",
          amount,
          currencyCode: grant.currencyCode,
          refundGid: reversal.refundGid,
          shopifyAccountGid: grant.shopifyAccountGid,
          reviewCode,
        },
      },
    });

    return {
      kind: "RESERVED" as const,
      reversalId: reversal.id,
      refundGid: reversal.refundGid,
      grantId: grant.id,
      amount,
      currencyCode: grant.currencyCode,
      shopifyAccountGid: grant.shopifyAccountGid,
      customerGid: grant.customerGid,
      orderGid: grant.orderGid,
      nextReversedAmount,
      fullyReversed: previousMinor + amountMinor >= grantMinor,
    };
  });

  if (reservation.kind === "MISSING") {
    return { status: "REJECTED", message: "The refund review record was not found in this shop." };
  }
  if (reservation.kind === "CONFLICT") {
    return { status: "CONFLICT", message: "This refund review is already resolved, processing, or blocked by another unresolved reversal. No debit was issued." };
  }
  if (reservation.kind === "INVALID") {
    return { status: "REJECTED", message: reservation.message };
  }
  if (reservation.kind === "ZERO") {
    return {
      status: "RESOLVED",
      amount: "0",
      shopifyTransactionGid: null,
      message: "The refund was resolved with no Store Credit reversal. Your reason has been saved in the audit history.",
    };
  }

  const markReview = async (code: string, message: string, transactionId: string | null = null) => {
    await input.db.$transaction(async (tx) => {
      await tx.creditReversal.updateMany({
        where: { id: reservation.reversalId, shop: input.shop, status: "PROCESSING" },
        data: {
          status: "REVIEW_REQUIRED",
          shopifyTransactionGid: transactionId,
          errorMessage: code + ": " + message.slice(0, 1800),
        },
      });
      await tx.auditLog.create({
        data: {
          shop: input.shop,
          actorType: "SHOPIFY_ADMIN_USER",
          actorId: input.actorId ?? null,
          action: code === "MANUAL_DEBIT_OUTCOME_UNCERTAIN"
            ? "MANUAL_REFUND_RESOLUTION_UNCERTAIN"
            : "MANUAL_REFUND_RESOLUTION_REJECTED",
          entityType: "CREDIT_REVERSAL",
          entityId: reservation.reversalId,
          reason,
          metadata: {
            resolutionType: "MANUAL_REVERSAL",
            amount: reservation.amount,
            currencyCode: reservation.currencyCode,
            refundGid: reservation.refundGid,
            shopifyTransactionGid: transactionId,
            reviewCode: code,
            message,
          },
        },
      });
    });
  };

  try {
    const balanceResponse = await input.admin.graphql(`#graphql
      query CreditFlowManualStoreCreditBalance($id: ID!) {
        storeCreditAccount(id: $id) {
          id
          balance { amount currencyCode }
        }
      }
    `, { variables: { id: reservation.shopifyAccountGid } });
    const balanceBody = await balanceResponse.json() as {
      data?: { storeCreditAccount?: { id: string; balance?: { amount: string; currencyCode: string } } | null };
      errors?: Array<{ message?: string }>;
    };
    const balanceErrors = balanceBody.errors?.map((item) => item.message).filter(Boolean) ?? [];
    const account = balanceBody.data?.storeCreditAccount;
    if (!balanceResponse.ok || balanceErrors.length > 0 || !account ||
        account.id !== reservation.shopifyAccountGid || !account.balance?.currencyCode) {
      await markReview("MANUAL_BALANCE_LOOKUP_FAILED",
        balanceErrors.join("; ") || "The original Store Credit account balance could not be verified.");
      return { status: "REVIEW_REQUIRED", message: "The original Shopify Store Credit balance could not be verified. No debit was attempted." };
    }
    if (account.balance.currencyCode.toUpperCase() !== reservation.currencyCode ||
        toMinorUnits(account.balance.amount, reservation.currencyCode) <
          toMinorUnits(reservation.amount, reservation.currencyCode)) {
      await markReview("MANUAL_RESOLUTION_INSUFFICIENT_STORE_CREDIT",
        "The original Store Credit account does not have enough available balance for the requested manual reversal. No debit was attempted.");
      return { status: "REVIEW_REQUIRED", message: "Available Store Credit is below the requested reversal amount. No debit was attempted." };
    }

    const debitResponse = await input.admin.graphql(
      "mutation CreditFlowManualStoreCreditDebit($id: ID!, $debitInput: StoreCreditAccountDebitInput!) { " +
      "storeCreditAccountDebit(id: $id, debitInput: $debitInput) { " +
      "storeCreditAccountTransaction { id } userErrors { message field } } }",
      {
        variables: {
          id: reservation.shopifyAccountGid,
          debitInput: { debitAmount: {
            amount: reservation.amount,
            currencyCode: reservation.currencyCode,
          } },
        },
      },
    );
    const debitBody = await debitResponse.json() as DebitResponse;
    const debitPayload = debitBody.data?.storeCreditAccountDebit;
    const transactionId = debitPayload?.storeCreditAccountTransaction?.id ?? null;
    const userErrors = debitPayload?.userErrors?.map((item) => item.message).filter(Boolean) ?? [];
    const graphQLErrors = debitBody.errors?.map((item) => item.message).filter(Boolean) ?? [];

    if (!transactionId) {
      if (debitResponse.ok && userErrors.length > 0) {
        await markReview("MANUAL_RESOLUTION_REJECTED", userErrors.join("; "));
        return { status: "REVIEW_REQUIRED", message: "Shopify rejected the manual debit. No reversal was recorded; review the message and available balance before trying again." };
      }
      await markReview("MANUAL_DEBIT_OUTCOME_UNCERTAIN",
        graphQLErrors.join("; ") || "Shopify did not confirm a debit transaction ID. Reconcile native Store Credit history before any retry.");
      return { status: "REVIEW_REQUIRED", message: "Shopify did not confirm the manual debit outcome. Do not retry until Store Credit history is reconciled." };
    }

    const referenceSaved = await input.db.creditReversal.updateMany({
      where: { id: reservation.reversalId, shop: input.shop, status: "PROCESSING" },
      data: { shopifyTransactionGid: transactionId },
    });
    if (referenceSaved.count !== 1) {
      await input.db.creditReversal.updateMany({
        where: { id: reservation.reversalId, shop: input.shop, status: "PROCESSING" },
        data: {
          status: "REVIEW_REQUIRED",
          shopifyTransactionGid: transactionId,
          errorMessage: "MANUAL_DEBIT_CONFIRMED_RECONCILE: Shopify returned transaction " + transactionId + "; reconcile it before changing this record again.",
        },
      });
      return { status: "REVIEW_REQUIRED", message: "Shopify confirmed a debit, but the application could not save its reservation reference. Reconcile Shopify before any further action." };
    }

    await input.db.$transaction(async (tx) => {
      await tx.creditReversal.update({
        where: { id: reservation.reversalId },
        data: {
          status: "REVERSED",
          amount: reservation.amount,
          shopifyTransactionGid: transactionId,
          processedAt: new Date(),
          errorMessage: null,
        },
      });
      await tx.creditGrant.update({
        where: { id: reservation.grantId },
        data: {
          reversedAmount: reservation.nextReversedAmount,
          status: reservation.fullyReversed ? "REVERSED" : "PARTIALLY_REVERSED",
        },
      });
      await tx.creditLedgerEntry.create({
        data: {
          shop: input.shop,
          eventKey: "manual-refund-reversal:" + input.shop + ":" + reservation.reversalId,
          customerGid: reservation.customerGid,
          orderGid: reservation.orderGid,
          creditGrantId: reservation.grantId,
          transactionType: "REWARD_REVERSAL",
          direction: "DEBIT",
          amount: reservation.amount,
          currencyCode: reservation.currencyCode,
          reason: "Manual cashback reversal for refund " + reservation.reversalId,
          shopifyTransactionGid: transactionId,
          actorType: "SHOPIFY_ADMIN_USER",
          actorId: input.actorId ?? null,
        },
      });
      await tx.auditLog.create({
        data: {
          shop: input.shop,
          actorType: "SHOPIFY_ADMIN_USER",
          actorId: input.actorId ?? null,
          action: "MANUAL_REFUND_RESOLUTION_COMPLETED",
          entityType: "CREDIT_REVERSAL",
          entityId: reservation.reversalId,
          reason,
          metadata: {
            resolutionType: "MANUAL_REVERSAL",
            amount: reservation.amount,
            currencyCode: reservation.currencyCode,
            shopifyTransactionGid: transactionId,
            shopifyAccountGid: reservation.shopifyAccountGid,
            notifyCustomerRequested: input.notifyCustomer === true,
          },
        },
      });
    });

    // Email delivery is independent of the committed financial reversal.
    let notificationQueued = false;
    let notificationQueueFailed = false;
    if (input.notifyCustomer === true) {
      try {
        const emailSettings = await input.db.emailNotificationSettings.findUnique({
          where: { shop: input.shop },
          select: { emailNotificationsEnabled: true, issuedEmailMode: true, reversalEmailEnabled: true },
        });
        if (shouldQueueManualReversalEmail(emailSettings, true)) {
          await input.db.notification.create({
            data: {
              shop: input.shop,
              customerGid: reservation.customerGid,
              dedupeKey: "credit-reversed:" + input.shop + ":" + reservation.reversalId,
              type: "CREDIT_REVERSED",
              status: "QUEUED",
              templateKey: "CREDIT_REVERSED",
              creditReversalId: reservation.reversalId,
              refundGid: reservation.refundGid,
              metadata: {
                creditReversalId: reservation.reversalId,
                creditGrantId: reservation.grantId,
                refundGid: reservation.refundGid,
                amount: reservation.amount,
                currencyCode: reservation.currencyCode,
                manualResolution: true,
              },
              scheduledAt: new Date(),
            },
          });
          notificationQueued = true;
        }
      } catch (notificationError) {
        notificationQueueFailed = true;
        console.error("[CreditFlow] Manual refund adjustment email could not be queued", {
          shop: input.shop,
          reversalId: reservation.reversalId,
          errorName: notificationError instanceof Error ? notificationError.name : "UnknownError",
        });
      }
    }

    return {
      status: "RESOLVED",
      amount: reservation.amount,
      shopifyTransactionGid: transactionId,
      message: notificationQueued
        ? "The manual Store Credit reversal was confirmed and saved. The refund-adjustment email has been queued for the customer."
        : notificationQueueFailed
          ? "The manual Store Credit reversal was confirmed and saved, but the refund-adjustment email could not be queued. Check email notifications before retrying."
          : "The manual Store Credit reversal was confirmed by Shopify and saved to the reward ledger and audit history. No customer email was sent.",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown manual Store Credit debit or persistence error.";
    const current = await input.db.creditReversal.findFirst({
      where: { id: reservation.reversalId, shop: input.shop },
      select: { shopifyTransactionGid: true },
    });
    const code = current?.shopifyTransactionGid
      ? "MANUAL_DEBIT_CONFIRMED_RECONCILE"
      : "MANUAL_DEBIT_OUTCOME_UNCERTAIN";
    await input.db.creditReversal.updateMany({
      where: { id: reservation.reversalId, shop: input.shop, status: "PROCESSING" },
      data: {
        status: "REVIEW_REQUIRED",
        errorMessage: code + ": " + message.slice(0, 1800),
      },
    });
    await input.db.auditLog.create({
      data: {
        shop: input.shop,
        actorType: "SHOPIFY_ADMIN_USER",
        actorId: input.actorId ?? null,
        action: "MANUAL_REFUND_RESOLUTION_UNCERTAIN",
        entityType: "CREDIT_REVERSAL",
        entityId: reservation.reversalId,
        reason,
        metadata: {
          resolutionType: "MANUAL_REVERSAL",
          amount: reservation.amount,
          currencyCode: reservation.currencyCode,
          refundGid: reservation.refundGid,
          shopifyTransactionGid: current?.shopifyTransactionGid ?? null,
          reviewCode: code,
          message,
        },
      },
    });
    return { status: "REVIEW_REQUIRED", message: "The manual debit result is uncertain. Reconcile Shopify's Store Credit history before any retry." };
  }
}
