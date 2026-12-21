import { Prisma } from "@prisma/client";
import type { CreditGrant, PrismaClient } from "@prisma/client";
import type { authenticate } from "../shopify.server";
import { getBillingStatus, hasDeveloperEmailTestAccess } from "./billing.server";

import {
  calculateEligibleLineSubtotal,
  calculateReward,
  evaluateRuleConditions,
} from "../domain/reward-engine.mjs";
import { createAutomationRuleSnapshot } from "../domain/automation-rule-snapshot.mjs";
import { evaluateRuleSchedule } from "../domain/shop-time.mjs";
import {
  buildAutomationExecutionKey,
  classifyAutomationExecution,
} from "../domain/automation-execution.mjs";

export type ShopifyAdmin = NonNullable<
  Awaited<ReturnType<typeof authenticate.webhook>>["admin"]
>;

type ShopifyOrderLineItem = {
  product_id?: string | number | null;
  quantity: number;
  price: string;
  total_discount?: string | null;
};

export type ShopifyFulfilledOrder = {
  id?: string | number | null;
  name?: string | null;
  admin_graphql_api_id?: string | null;
  fulfillment_status?: string | null;
  created_at?: string | null;
  customer?: {
    admin_graphql_api_id?: string | null;
  } | null;
  currency?: string | null;
  payment_gateway_names?: string[] | null;
  financial_status?: string | null;
  current_subtotal_price?: string | null;
  subtotal_price?: string | null;
  tags?: string;
  discount_codes?: Array<string | { code?: string }>;
  shipping_address?: {
    country_code?: string;
    country_code_v2?: string;
  } | null;
  line_items?: ShopifyOrderLineItem[];
};

export type CustomerConditionData = {
  id: string;
  tags: string[];
  numberOfOrders?: number | null;
  previousOrderCount?: number | null;
  daysSincePreviousOrder?: number | null;
  previousOrderHistoryVerified?: boolean;
};

type GraphqlError = {
  message?: string;
};

type CustomerQueryResponse = {
  data?: {
    currentAppInstallation?: { accessScopes?: Array<{ handle?: string | null }> } | null;
    customer?: CustomerConditionData | null;
    ordersCount?: { count?: number; precision?: string } | null;
    orders?: { nodes?: Array<{ createdAt?: string | null }> } | null;
  };
  errors?: GraphqlError[];
};

type CollectionPage = {
  nodes?: Array<{ id: string }>;
  pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
};

type CollectionMembershipResponse = {
  data?: {
    nodes?: Array<{
      id: string;
      collections?: CollectionPage;
    } | null>;
    product?: { id: string; collections?: CollectionPage } | null;
  };
  errors?: GraphqlError[];
};

type StoreCreditMutationResponse = {
  data?: {
    storeCreditAccountCredit?: {
      storeCreditAccountTransaction?: {
        id: string;
        account?: { id: string } | null;
      } | null;
      userErrors?: GraphqlError[];
    } | null;
  };
  errors?: GraphqlError[];
};

type ProcessingError = Error & {
  knownRejection?: boolean;
};

function createProcessingError(
  message: string,
  knownRejection: boolean,
): ProcessingError {
  const error = new Error(message) as ProcessingError;
  error.knownRejection = knownRejection;
  return error;
}

function isKnownRejection(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "knownRejection" in error &&
    error.knownRejection === true
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Unknown store credit processing error";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function issueNativeStoreCredit(
  admin: ShopifyAdmin,
  {
    customerGid,
    amount,
    currencyCode,
    expiresAt,
    notifyCustomer,
  }: {
    customerGid: string;
    amount: string;
    currencyCode: string;
    expiresAt?: string;
    notifyCustomer?: boolean;
  },
): Promise<{ id: string; accountId: string }> {
  // Passing the customer ID allows Shopify to create the currency-specific
  // Store Credit account when the customer does not already have one.
  const creditResponse = await admin.graphql(
    `#graphql
      mutation CreditFlowStoreCreditCredit(
        $customerId: ID!
        $creditInput: StoreCreditAccountCreditInput!
      ) {
        storeCreditAccountCredit(id: $customerId, creditInput: $creditInput) {
          storeCreditAccountTransaction {
            id
            account {
              id
            }
          }
          userErrors {
            message
          }
        }
      }
    `,
    {
      variables: {
        customerId: customerGid,
        creditInput: {
          creditAmount: { amount, currencyCode },
          ...(expiresAt ? { expiresAt } : {}),
          notify: notifyCustomer ?? false,
        },
      },
    },
  );

  const creditBody = (await creditResponse.json()) as StoreCreditMutationResponse;
  const payload = creditBody.data?.storeCreditAccountCredit;
  const graphqlErrors = creditBody.errors ?? [];
  const userErrors = payload?.userErrors ?? [];
  const transactionId = payload?.storeCreditAccountTransaction?.id;
  const accountId = payload?.storeCreditAccountTransaction?.account?.id;

  if (graphqlErrors.length > 0 || userErrors.length > 0 || !transactionId || !accountId) {
    const messages = [...graphqlErrors, ...userErrors]
      .map((item) => item.message)
      .filter((message): message is string => Boolean(message));

    throw createProcessingError(
      messages.join("; ") || "Shopify did not return a store credit transaction and account reference.",
      graphqlErrors.length === 0 && userErrors.length > 0,
    );
  }

  return { id: transactionId, accountId };
}

type PaymentStatus = "PREPAID" | "COD" | "UNKNOWN";

function resolvePaymentStatus(order: ShopifyFulfilledOrder): PaymentStatus {
  const gateways = (order.payment_gateway_names ?? []).map((name) =>
    String(name).toLowerCase(),
  );

  const looksLikeCod = gateways.some((name) =>
    /cash.?on.?delivery|\bcod\b/.test(name),
  );

  if (looksLikeCod) return "COD";
  if (order.financial_status === "paid") return "PREPAID";

  return "UNKNOWN";
}

export function hasCustomerConditions(conditions: unknown): boolean {
  if (!isRecord(conditions)) return false;
  const rules = Array.isArray(conditions.rules) ? conditions.rules : [];
  const groups = Array.isArray(conditions.groups) ? conditions.groups : [];
  return rules.some(
    (condition: unknown) =>
      isRecord(condition) &&
      typeof condition.field === "string" &&
      (condition.field.startsWith("CUSTOMER_") || condition.field === "DAYS_SINCE_PREVIOUS_ORDER"),
  ) || groups.some((group: unknown) => hasCustomerConditions(group));
}

export async function loadCustomerConditionData(
  admin: ShopifyAdmin,
  customerGid: string,
  orderCreatedAt: string | null,
  includeOrderHistory: boolean,
): Promise<CustomerConditionData | null> {
  try {
    const customerNumericId = customerGid.match(/^gid:\/\/shopify\/Customer\/(\d+)$/)?.[1];
    if (!customerNumericId) return null;
    const orderDate = orderCreatedAt ? new Date(orderCreatedAt) : null;
    const canQueryOrderHistory = Boolean(orderDate && Number.isFinite(orderDate.getTime()));
    const orderSearch = includeOrderHistory && canQueryOrderHistory
      ? `customer_id:${customerNumericId} created_at:<'${orderDate!.toISOString()}'`
      : null;
    const response = await admin.graphql(
      orderSearch
        ? `#graphql
          query PikmoraPreviousCustomerOrderData($id: ID!, $orderSearch: String!) {
            currentAppInstallation { accessScopes { handle } }
            customer(id: $id) { id tags numberOfOrders }
            ordersCount(query: $orderSearch, limit: null) { count precision }
            orders(first: 1, query: $orderSearch, sortKey: CREATED_AT, reverse: true) {
              nodes { createdAt }
            }
          }
        `
        : `#graphql
          query PikmoraCustomerConditionData($id: ID!) { customer(id: $id) { id tags numberOfOrders } }
        `,
      { variables: { id: customerGid, ...(orderSearch ? { orderSearch } : {}) } },
    );

    const body = (await response.json()) as CustomerQueryResponse;

    const customer = body.data?.customer;

    if (
      !customer ||
      !Array.isArray(customer.tags)
    ) {
      return null;
    }

    if (body.errors?.length) {
      console.warn("[CreditFlow] Prior-order data unavailable; history conditions will fail closed", {
        shopifyErrorCount: body.errors.length,
      });
      return {
        ...customer,
        tags: customer.tags,
        previousOrderCount: null,
        daysSincePreviousOrder: null,
        previousOrderHistoryVerified: false,
      };
    }

    if (!includeOrderHistory || !orderSearch || !orderDate) {
      return {
        ...customer,
        tags: customer.tags,
        previousOrderCount: null,
        daysSincePreviousOrder: null,
        previousOrderHistoryVerified: false,
      };
    }

    // Shopify's ordinary read_orders scope exposes only the most recent
    // 60 days. An ordersCount response can still look exact within that
    // window, so never treat it as lifetime history unless this installation
    // explicitly has read_all_orders.
    const hasAllOrderHistoryScope = body.data?.currentAppInstallation?.accessScopes
      ?.some((scope) => scope?.handle === "read_all_orders") === true;
    if (!hasAllOrderHistoryScope) {
      console.warn("[CreditFlow] All-time order history scope is not granted; previous-order and win-back conditions will fail closed.");
      return {
        ...customer,
        tags: customer.tags,
        previousOrderCount: null,
        daysSincePreviousOrder: null,
        previousOrderHistoryVerified: false,
      };
    }

    const count = body.data?.ordersCount;
    const previousOrderCount = count?.precision === "EXACT" && Number.isInteger(count.count)
      ? count.count
      : null;
    const previousOrderAt = body.data?.orders?.nodes?.[0]?.createdAt;
    const previousOrderDate = previousOrderAt ? new Date(previousOrderAt) : null;
    const daysSincePreviousOrder = previousOrderDate && orderDate &&
      Number.isFinite(previousOrderDate.getTime()) && previousOrderDate < orderDate
      ? Math.floor((orderDate.getTime() - previousOrderDate.getTime()) / 86400000)
      : null;

    return {
      ...customer,
      tags: customer.tags,
      previousOrderCount,
      daysSincePreviousOrder,
      previousOrderHistoryVerified: count?.precision === "EXACT" && Number.isInteger(count.count),
    };
  } catch (error) {
    console.error("[CreditFlow] Unable to load customer condition data:", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      historyRequested: includeOrderHistory,
    });
    return null;
  }
}

export function hasPreviousOrderConditions(conditions: unknown): boolean {
  if (!isRecord(conditions)) return false;
  const rules = Array.isArray(conditions.rules) ? conditions.rules : [];
  const groups = Array.isArray(conditions.groups) ? conditions.groups : [];
  const matches = (condition: unknown) => isRecord(condition) &&
    ["CUSTOMER_PREVIOUS_ORDER_COUNT", "DAYS_SINCE_PREVIOUS_ORDER"].includes(String(condition.field));
  return rules.some(matches) || groups.some((group) => hasPreviousOrderConditions(group));
}

function numericIdFromGid(value: string, resource: "Product" | "Collection") {
  return value.match(new RegExp("^gid://shopify/" + resource + "/([0-9]+)$"))?.[1] ?? null;
}

function validateCollectionPage(page: CollectionPage | null | undefined): CollectionPage {
  if (
    !page ||
    !Array.isArray(page.nodes) ||
    !page.pageInfo ||
    typeof page.pageInfo.hasNextPage !== "boolean"
  ) {
    throw new Error("Shopify returned incomplete product collection membership; the reward was not issued.");
  }

  if (page.nodes.some((item) =>
    !item ||
    typeof item.id !== "string" ||
    !numericIdFromGid(item.id, "Collection")
  )) {
    throw new Error("Shopify returned an invalid collection reference; the reward was not issued.");
  }

  if (
    page.pageInfo.hasNextPage &&
    (typeof page.pageInfo.endCursor !== "string" || !page.pageInfo.endCursor.trim())
  ) {
    throw new Error("Shopify returned an incomplete collection pagination cursor; the reward was not issued.");
  }

  return page;
}

function pageCollectionIds(page: CollectionPage) {
  return page.nodes!.map((item) => numericIdFromGid(item.id, "Collection")!);
}

export async function loadProductCollectionMembership(
  admin: ShopifyAdmin,
  productIds: string[],
  targetCollectionIds: string[],
): Promise<Record<string, string[] | null>> {
  const normalizedProductIds = productIds.map((id) => id.trim());
  if (normalizedProductIds.some((id) => !/^[0-9]+$/.test(id))) {
    throw new Error("Shopify product references are incomplete for collection targeting; the reward was not issued.");
  }

  const productGids = [...new Set(normalizedProductIds)];
  const targets = new Set(targetCollectionIds);
  const membership: Record<string, string[] | null> = {};
  const first = 50;

  const fetchNextPage = async (productGid: string, after: string): Promise<CollectionPage> => {
    const response = await admin.graphql(`#graphql
      query PikmoraProductCollectionsAfter($id: ID!, $after: String!, $first: Int!) {
        product(id: $id) {
          id
          collections(first: $first, after: $after) {
            nodes { id }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    `, { variables: { id: productGid, after, first } });
    const body = await response.json() as CollectionMembershipResponse;
    const product = body.data?.product;
    if (!response.ok || body.errors?.length || !product || product.id !== productGid) {
      throw new Error(`Shopify could not confirm collection membership for a product. ${body.errors?.map((item) => item.message).filter(Boolean).join("; ") ?? ""}`);
    }
    return validateCollectionPage(product.collections);
  };

  for (let index = 0; index < productGids.length; index += 10) {
    const batch = productGids.slice(index, index + 10);
    const requestedGids = batch.map((id) => `gid://shopify/Product/${id}`);
    const response = await admin.graphql(`#graphql
      query PikmoraProductCollections($ids: [ID!]!, $first: Int!) {
        nodes(ids: $ids) {
          ... on Product {
            id
            collections(first: $first) {
              nodes { id }
              pageInfo { hasNextPage endCursor }
            }
          }
        }
      }
    `, { variables: { ids: requestedGids, first } });
    const body = await response.json() as CollectionMembershipResponse;
    if (
      !response.ok ||
      body.errors?.length ||
      !Array.isArray(body.data?.nodes) ||
      body.data.nodes.length !== requestedGids.length
    ) {
      throw new Error(`Shopify could not load product collection membership. ${body.errors?.map((item) => item.message).filter(Boolean).join("; ") ?? ""}`);
    }

    const returnedProducts = body.data?.nodes ?? [];
    const productsByGid = new Map<string, { id: string; collections?: CollectionPage }>();
    for (const product of returnedProducts) {
      if (!product || typeof product.id !== "string" || !requestedGids.includes(product.id) || productsByGid.has(product.id)) {
        throw new Error("Shopify returned incomplete product references for collection targeting; the reward was not issued.");
      }
      productsByGid.set(product.id, product);
    }

    for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
      const numericProductId = batch[batchIndex];
      const productGid = requestedGids[batchIndex];
      const product = productsByGid.get(productGid);
      if (!product) {
        throw new Error("Shopify did not return every product required for collection targeting; the reward was not issued.");
      }

      let page = validateCollectionPage(product.collections);
      const collected = new Set(pageCollectionIds(page));
      let pageCount = 1;
      while (
        page.pageInfo!.hasNextPage &&
        ![...targets].some((target) => collected.has(target))
      ) {
        if (pageCount >= 20 || !page.pageInfo!.endCursor) {
          throw new Error("Shopify collection membership exceeded the safe pagination limit; the reward was not issued.");
        }
        page = await fetchNextPage(productGid, page.pageInfo!.endCursor);
        pageCollectionIds(page).forEach((id) => collected.add(id));
        pageCount += 1;
      }
      membership[numericProductId] = [...collected];
    }
  }

  return membership;
}

/**
 * Handles one fully fulfilled order.
 *
 * Rules are evaluated in ascending priority order.
 * The first matching rule awards credit; rules do not stack.
 * Shopify remains the authoritative source of wallet balances.
 */
export async function processFulfilledOrder({
  db,
  admin,
  shop,
  order,
  evaluatedAt = new Date(),
}: {
  db: PrismaClient;
  admin: ShopifyAdmin;
  shop: string;
  order: ShopifyFulfilledOrder;
  evaluatedAt?: Date;
}) {
  if (order.fulfillment_status !== "fulfilled") {
    return {
      status: "SKIPPED",
      reason: "ORDER_NOT_FULLY_FULFILLED",
    } as const;
  }

  const customerGid = order.customer?.admin_graphql_api_id;
  const orderGid = order.admin_graphql_api_id;

  if (!customerGid || !orderGid) {
    return {
      status: "SKIPPED",
      reason: "ORDER_HAS_NO_CUSTOMER_OR_GID",
    } as const;
  }

  const currencyCode = String(order.currency ?? "").toUpperCase();

  if (!/^[A-Z]{3}$/.test(currencyCode)) {
    return {
      status: "SKIPPED",
      reason: "INVALID_ORDER_CURRENCY",
    } as const;
  }

  const rules = await db.automationRule.findMany({
    where: {
      shop,
      enabled: true,
      archivedAt: null,
      trigger: "ORDER_FULFILLED",
    },
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
  });

  if (rules.length === 0) {
    const executionKey = buildAutomationExecutionKey(shop, orderGid, null);
    const now = new Date();

    // A delayed webhook may be retried after the merchant has paused or
    // deleted its last active rule. Close older pending evaluations explicitly.
    await db.automationExecution.updateMany({
      where: {
        shop,
        orderGid,
        status: { in: ["PROCESSING", "RETRY_PENDING"] },
      },
      data: {
        status: "SKIPPED",
        reason: "NO_ACTIVE_RULES_AT_RETRY",
        errorMessage: null,
        completedAt: now,
      },
    });

    await db.automationExecution.upsert({
      where: { executionKey },
      create: {
        shop,
        executionKey,
        orderGid,
        orderName: order.name ?? null,
        ruleNameSnapshot: "No active automation",
        trigger: "ORDER_FULFILLED",
        status: "SKIPPED",
        reason: "NO_ACTIVE_REWARD_RULES",
        currencyCode,
        completedAt: now,
      },
      update: {
        status: "SKIPPED",
        reason: "NO_ACTIVE_REWARD_RULES",
        evaluatedAt: now,
        completedAt: now,
        attemptCount: { increment: 1 },
      },
    });
    return { status: "SKIPPED", reason: "NO_ACTIVE_REWARD_RULES" } as const;
  }

  const orderSubtotal = String(
    order.current_subtotal_price ?? order.subtotal_price ?? "0",
  );
  const paymentStatus = resolvePaymentStatus(order);

  const needsCustomerData = rules.some((rule) =>
    hasCustomerConditions(rule.conditions),
  );
  const needsPreviousOrderData = rules.some((rule) => hasPreviousOrderConditions(rule.conditions));

  const customer = needsCustomerData
    ? await loadCustomerConditionData(
        admin,
        customerGid,
        order.created_at ?? null,
        needsPreviousOrderData,
      )
    : null;

  const selectedCollectionIds = [...new Set(rules.flatMap((rule) => {
    if (rule.collectionMode === "ALL") return [];
    try {
      const parsed = JSON.parse(rule.collectionIds || "[]");
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      throw new Error(`Automation rule ${rule.id} has invalid collectionIds JSON.`);
    }
  }))];
  let collectionIdsByProduct: Record<string, string[] | null> = {};
  let collectionMembershipError: string | null = null;
  if (selectedCollectionIds.length > 0) {
    try {
      collectionIdsByProduct = await loadProductCollectionMembership(
        admin,
        (order.line_items ?? []).map((line) => String(line.product_id ?? "")),
        selectedCollectionIds,
      );
    } catch (error) {
      collectionMembershipError = errorMessage(error).slice(0, 1000);
      console.warn("[CreditFlow] Collection membership unavailable; collection-targeted rules require review", {
        shop,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  const lineItems = (order.line_items ?? []).map((line) => ({
    product_id: line.product_id ?? undefined,
    quantity: Number(line.quantity),
    price: String(line.price),
    total_discount: String(line.total_discount ?? "0"),
  }));

  for (const rule of rules) {
    if (
      rule.rewardType !== "PERCENTAGE" &&
      rule.rewardType !== "FIXED"
    ) {
      throw new Error(`Automation rule ${rule.id} has an invalid reward type.`);
    }

    if (
      rule.rewardBase !== "ORDER_SUBTOTAL" &&
      rule.rewardBase !== "ELIGIBLE_ITEMS"
    ) {
      throw new Error(`Automation rule ${rule.id} has an invalid reward base.`);
    }

    if (
      rule.productMode !== "ALL" &&
      rule.productMode !== "INCLUDE" &&
      rule.productMode !== "EXCLUDE"
    ) {
      throw new Error(`Automation rule ${rule.id} has an invalid product mode.`);
    }

    if (
      rule.collectionMode !== "ALL" &&
      rule.collectionMode !== "INCLUDE" &&
      rule.collectionMode !== "EXCLUDE"
    ) {
      throw new Error(`Automation rule ${rule.id} has an invalid collection mode.`);
    }

    let productIds: string[];
    let collectionIds: string[];

    try {
      const parsed: unknown = JSON.parse(rule.productIds || "[]");
      productIds = Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      throw new Error(`Automation rule ${rule.id} has invalid productIds JSON.`);
    }
    try {
      const parsed: unknown = JSON.parse(rule.collectionIds || "[]");
      collectionIds = Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      throw new Error(`Automation rule ${rule.id} has invalid collectionIds JSON.`);
    }

    const executionKey = buildAutomationExecutionKey(shop, orderGid, rule.id);
    const ruleEvaluatedAt = evaluatedAt;

    await db.automationExecution.upsert({
      where: { executionKey },
      create: {
        shop,
        executionKey,
        orderGid,
        orderName: order.name ?? null,
        ruleId: rule.id,
        ruleNameSnapshot: rule.name,
        rulePrioritySnapshot: rule.priority,
        trigger: rule.trigger,
        status: "PROCESSING",
        reason: "EVALUATING",
        orderSubtotal,
        currencyCode,
        evaluatedAt: ruleEvaluatedAt,
      },
      update: {
        orderName: order.name ?? null,
        ruleNameSnapshot: rule.name,
        rulePrioritySnapshot: rule.priority,
        trigger: rule.trigger,
        status: "PROCESSING",
        reason: "EVALUATING",
        orderSubtotal,
        currencyCode,
        conditions: Prisma.DbNull,
        eligibleSubtotal: null,
        rewardBase: null,
        rewardBaseAmount: null,
        estimatedReward: null,
        creditGrantId: null,
        grantAmount: null,
        errorMessage: null,
        evaluatedAt: ruleEvaluatedAt,
        completedAt: null,
        attemptCount: { increment: 1 },
      },
    });

    const baseConditionEvaluation = evaluateRuleConditions({
      order,
      conditions: rule.conditions,
      orderSubtotal,
      currencyCode,
      paymentStatus,
      customer,
    });
    const allTimeHistoryVerified = !hasPreviousOrderConditions(rule.conditions) ||
      customer?.previousOrderHistoryVerified === true;
    const guardedConditionEvaluation = allTimeHistoryVerified
      ? baseConditionEvaluation
      : {
          ...baseConditionEvaluation,
          matches: false,
          reason: "ALL_TIME_ORDER_HISTORY_UNAVAILABLE",
          results: [
            ...baseConditionEvaluation.results,
            {
              index: baseConditionEvaluation.results.length,
              groupIndex: -1,
              field: "ALL_TIME_ORDER_HISTORY_ACCESS",
              operator: "REQUIRES_READ_ALL_ORDERS",
              value: "verified",
              passed: false,
            },
          ],
        };
    const scheduleEvaluation = evaluateRuleSchedule({
      startsOn: rule.startsOn,
      endsOn: rule.endsOn,
      timeZone: rule.scheduleTimeZone || "UTC",
      evaluatedAt: ruleEvaluatedAt,
    });
    const conditionEvaluation = {
      ...guardedConditionEvaluation,
      matches: guardedConditionEvaluation.matches && scheduleEvaluation.active,
      reason: !allTimeHistoryVerified
        ? "ALL_TIME_ORDER_HISTORY_UNAVAILABLE"
        : scheduleEvaluation.active ? undefined : scheduleEvaluation.reason,
      schedule: scheduleEvaluation,
      results: [
        ...guardedConditionEvaluation.results,
        {
          index: baseConditionEvaluation.results.length,
          groupIndex: -1,
          field: "RULE_SCHEDULE",
          operator: "ACTIVE_ON",
          value: `${rule.startsOn || "any date"} through ${rule.endsOn || "any date"} (${rule.scheduleTimeZone || "UTC"})`,
          passed: scheduleEvaluation.active,
        },
      ],
    };
    const conditionSnapshot = conditionEvaluation as unknown as Prisma.InputJsonValue;

    if (rule.collectionMode !== "ALL" && collectionMembershipError) {
      await db.automationExecution.update({
        where: { executionKey },
        data: {
          status: "REVIEW_REQUIRED",
          reason: "COLLECTION_MEMBERSHIP_UNAVAILABLE",
          conditions: conditionSnapshot,
          errorMessage: collectionMembershipError,
          completedAt: new Date(),
        },
      });
      return {
        status: "REVIEW_REQUIRED",
        reason: "COLLECTION_MEMBERSHIP_UNAVAILABLE",
        ruleId: rule.id,
      } as const;
    }

    const eligibleSubtotal = conditionEvaluation.matches
      ? calculateEligibleLineSubtotal(
          lineItems,
          {
            productMode: rule.productMode,
            productIds,
            collectionMode: rule.collectionMode,
            collectionIds,
          },
          currencyCode,
          collectionIdsByProduct,
        )
      : null;

    const calculation = conditionEvaluation.matches
      ? calculateReward({
          orderSubtotal,
          eligibleSubtotal: eligibleSubtotal!,
          currencyCode,
          paymentStatus,
          rule: {
            enabled: rule.enabled,
            requirePrepaid: rule.requirePrepaid,
            minimumOrderValue:
              rule.minimumOrderValue == null
                ? null
                : String(rule.minimumOrderValue),
            rewardBase: rule.rewardBase,
            rewardType: rule.rewardType,
            fixedAmount:
              rule.fixedAmount == null ? undefined : String(rule.fixedAmount),
            percentage:
              rule.percentage == null ? undefined : String(rule.percentage),
            maximumReward:
              rule.maximumReward == null ? null : String(rule.maximumReward),
            productMode: rule.productMode,
            productIds,
            collectionMode: rule.collectionMode,
            collectionIds,
          },
        })
      : null;

    const executionOutcome = classifyAutomationExecution({
      conditionEvaluation,
      calculation,
    });
    const rewardBaseAmount = rule.rewardBase === "ELIGIBLE_ITEMS"
      ? eligibleSubtotal
      : orderSubtotal;

    if (executionOutcome.status !== "PROCESSING") {
      await db.automationExecution.update({
        where: { executionKey },
        data: {
          status: executionOutcome.status,
          reason: executionOutcome.reason,
          conditions: conditionSnapshot,
          eligibleSubtotal,
          rewardBase: rule.rewardBase,
          rewardBaseAmount,
          estimatedReward: "0",
          completedAt: new Date(),
        },
      });
      continue;
    }

    if (!calculation || !calculation.eligible || eligibleSubtotal == null) {
      continue;
    }

    await db.automationExecution.update({
      where: { executionKey },
      data: {
        status: "PROCESSING",
        reason: "REWARD_ELIGIBLE",
        conditions: conditionSnapshot,
        eligibleSubtotal,
        rewardBase: rule.rewardBase,
        rewardBaseAmount,
        estimatedReward: calculation.amount,
        completedAt: null,
      },
    });

    if (
      rule.expiryDays != null &&
      (!Number.isInteger(rule.expiryDays) || rule.expiryDays < 1 || rule.expiryDays > 3650)
    ) {
      throw new Error(`Automation rule ${rule.id} has invalid expiryDays.`);
    }

    const emailSettings = await db.emailNotificationSettings.findUnique({
      where: { shop },
      select: { emailNotificationsEnabled: true, issuedEmailEnabled: true, issuedEmailMode: true },
    });
    const emailNotificationsEnabled =
      emailSettings?.emailNotificationsEnabled !== false && emailSettings?.issuedEmailMode !== "DISABLED";
    const issuedEmailEnabled = emailSettings?.issuedEmailEnabled !== false;
    let issuedEmailMode = emailNotificationsEnabled && issuedEmailEnabled
      ? (emailSettings?.issuedEmailMode ?? "SHOPIFY_NATIVE")
      : "DISABLED";
    if (issuedEmailMode === "CREDITFLOW_CUSTOM") {
      try {
        const billing = await getBillingStatus(admin, shop);
        const developerEmailTestAccess = await hasDeveloperEmailTestAccess(admin, shop);
        if (!billing.emailEntitled && !developerEmailTestAccess) issuedEmailMode = "SHOPIFY_NATIVE";
      } catch {
        // Fail safe to Shopify-native delivery if entitlement cannot be verified.
        issuedEmailMode = "SHOPIFY_NATIVE";
      }
    }
    const expiresAt = rule.expiryDays
      ? new Date(Date.now() + rule.expiryDays * 86400000).toISOString()
      : undefined;
    const expiresAtDate = expiresAt ? new Date(expiresAt) : null;

    const eventKey = `fulfilled:${shop}:${orderGid}:${rule.id}`;
    let grant: CreditGrant;

    try {
      grant = await db.creditGrant.create({
        data: {
          shop,
          eventKey,
          customerGid,
          orderGid,
          ruleId: rule.id,
          ruleNameSnapshot: rule.name,
          ruleSnapshot: createAutomationRuleSnapshot(rule) as Prisma.InputJsonValue,
          amount: calculation.amount,
          currencyCode,
          rewardBaseAmount:
            rule.rewardBase === "ELIGIBLE_ITEMS"
              ? eligibleSubtotal
              : orderSubtotal,
          expiresAt: expiresAtDate,
          status: "PROCESSING",
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const existingGrant = await db.creditGrant.findUnique({
          where: { eventKey },
          select: { id: true, status: true, amount: true },
        });

        if (existingGrant?.status === "ISSUED") {
          await db.automationExecution.update({
            where: { executionKey },
            data: {
              status: "ISSUED",
              reason: "REWARD_ALREADY_ISSUED",
              creditGrantId: existingGrant.id,
              grantAmount: existingGrant.amount.toString(),
              completedAt: new Date(),
            },
          });
          return {
            status: "SKIPPED",
            reason: "REWARD_ALREADY_ISSUED",
            ruleId: rule.id,
          } as const;
        }

        if (existingGrant?.status === "PROCESSING") {
          await db.automationExecution.update({
            where: { executionKey },
            data: {
              status: "REVIEW_REQUIRED",
              reason: "REWARD_ALREADY_PROCESSING",
              creditGrantId: existingGrant.id,
              errorMessage: "A prior grant reservation is still processing.",
              completedAt: new Date(),
            },
          });
          return {
            status: "SKIPPED",
            reason: "REWARD_ALREADY_PROCESSING",
            ruleId: rule.id,
          } as const;
        }

        await db.automationExecution.update({
          where: { executionKey },
          data: {
            status: "REVIEW_REQUIRED",
            reason: "EXISTING_GRANT_REQUIRES_RECONCILIATION",
            creditGrantId: existingGrant?.id ?? null,
            errorMessage: "An existing grant requires financial reconciliation.",
            completedAt: new Date(),
          },
        });
        return {
          status: "REVIEW_REQUIRED",
          reason: "EXISTING_GRANT_REQUIRES_RECONCILIATION",
          ruleId: rule.id,
          grantId: existingGrant?.id ?? null,
        } as const;
      }

      await db.automationExecution.update({
        where: { executionKey },
        data: {
          status: "RETRY_PENDING",
          reason: "GRANT_RESERVATION_FAILED",
          errorMessage: errorMessage(error).slice(0, 1000),
        },
      });
      throw error;
    }

    let shopifyTransactionGid: string | null = null;

    let shopifyAccountGid: string | null = null;

    try {
      const transaction = await issueNativeStoreCredit(admin, {
        customerGid,
        amount: calculation.amount,
        currencyCode,
        expiresAt,
        notifyCustomer:
          rule.notifyCustomer &&
          emailNotificationsEnabled &&
          issuedEmailEnabled &&
          issuedEmailMode === "SHOPIFY_NATIVE",
      });

      // Retain external transaction references in case the following DB transaction fails.
      shopifyTransactionGid = transaction.id;
      shopifyAccountGid = transaction.accountId;

      await db.$transaction(async (tx) => {
        await tx.creditGrant.update({
          where: { id: grant.id },
          data: {
            status: "ISSUED",
            shopifyTransactionGid: transaction.id,
            shopifyAccountGid: transaction.accountId,
            expiresAt: expiresAtDate,
            issuedAt: new Date(),
          },
        });

        await tx.creditLedgerEntry.create({
          data: {
            shop,
            eventKey,
            customerGid,
            orderGid,
            creditGrantId: grant.id,
            transactionType: "CASHBACK_CREDIT",
            amount: calculation.amount,
            currencyCode,
            reason: `Cashback for order ${order.name || order.id || orderGid}`,
            shopifyTransactionGid: transaction.id,
            expiresAt: expiresAtDate,
          },
        });

        if (rule.notifyCustomer && emailNotificationsEnabled && issuedEmailEnabled && issuedEmailMode === "CREDITFLOW_CUSTOM") {
          await tx.notification.create({
            data: {
              shop,
              customerGid,
              dedupeKey: `credit-issued:${shop}:${grant.id}`,
              type: "CREDIT_ISSUED",
              status: "QUEUED",
              templateKey: "CREDIT_ISSUED",
              metadata: {
                creditGrantId: grant.id,
                amount: calculation.amount,
                currencyCode,
                issuedEmailMode,
                expiresAt: expiresAtDate?.toISOString() ?? null,
                shopifyAccountGid: transaction.accountId,
                shopifyTransactionGid: transaction.id,
                orderName: order.name || order.id || orderGid,
              },
              scheduledAt: new Date(),
            },
          });
        }

        await tx.automationExecution.update({
          where: { executionKey },
          data: {
            status: "ISSUED",
            reason: "REWARD_ISSUED",
            creditGrantId: grant.id,
            grantAmount: calculation.amount,
            completedAt: new Date(),
            errorMessage: null,
          },
        });
      });

      return {
        status: "ISSUED",
        amount: calculation.amount,
        currencyCode,
        transactionId: transaction.id,
        ruleId: rule.id,
      } as const;
    } catch (error) {
      try {
        await db.creditGrant.update({
          where: { id: grant.id },
          data: {
            status: isKnownRejection(error) ? "FAILED" : "REVIEW_REQUIRED",
            ...(shopifyTransactionGid
              ? { shopifyTransactionGid }
              : {}),
            ...(shopifyAccountGid
              ? { shopifyAccountGid }
              : {}),
            expiresAt: expiresAtDate,
            errorMessage: errorMessage(error),
          },
        });
      } catch (statusUpdateError) {
        console.error(
          `[CreditFlow] Could not persist failure status for grant ${grant.id}:`,
          statusUpdateError,
        );
      }

      try {
        await db.automationExecution.update({
          where: { executionKey },
          data: {
            status: isKnownRejection(error) ? "FAILED" : "REVIEW_REQUIRED",
            reason: isKnownRejection(error) ? "SHOPIFY_REJECTED" : "SHOPIFY_OUTCOME_UNCERTAIN",
            creditGrantId: grant.id,
            grantAmount: calculation.amount,
            errorMessage: errorMessage(error).slice(0, 1000),
            completedAt: new Date(),
          },
        });
      } catch (executionUpdateError) {
        console.error(
          `[CreditFlow] Could not persist execution history for grant ${grant.id}:`,
          executionUpdateError,
        );
      }

      // An uncertain Shopify mutation must be reconciled, not blindly retried.
      throw error;
    }
  }

  return {
    status: "SKIPPED",
    reason: "NO_MATCHING_REWARD_RULE",
  } as const;
}
