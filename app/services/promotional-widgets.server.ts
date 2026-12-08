import type { ShopifyAdmin } from "./fulfillment-reward.server";
import db from "../db.server";
import { fromMinorUnits, toMinorUnits } from "../domain/money.mjs";
import { calculatePromotionalWidgetReward, evaluatePromotionalWidgetSchedule, normalizePromotionalWidgetPreviewRequest } from "../domain/promotional-widgets.mjs";
import { hasCustomerConditions, hasPreviousOrderConditions, loadCustomerConditionData, loadProductCollectionMembership } from "./fulfillment-reward.server";
import { getShopMetadata } from "./merchant.server";

type Placement = "PRODUCT" | "CART" | "CHECKOUT" | "CUSTOMER_PROFILE";
type VariantPrice = {
  amount?: string;
  currencyCode?: string;
};
type VariantLookupResponse = {
  data?: {
    nodes?: Array<{
      id?: string;
      availableForSale?: boolean;
      contextualPricing?: { price?: VariantPrice };
      product?: { id?: string } | null;
    } | null>;
  };
  errors?: Array<{ message?: string }>;
};
type PromoRule = {
  id: string;
  name: string;
  enabled: boolean;
  rewardType: string;
  rewardBase: string;
  percentage: unknown;
  fixedAmount: unknown;
  minimumOrderValue: unknown;
  maximumReward: unknown;
  productMode: string;
  productIds: string;
  collectionMode: string;
  collectionIds: string;
  startsOn: string | null;
  endsOn: string | null;
  scheduleTimeZone: string | null;
  conditions: unknown;
  requirePrepaid: boolean;
};
type PromotionalWidget = {
  id: string;
  automationRuleId: string | null;
  name: string;
  headline: string;
  description: string | null;
  message: string;
  supportingText: string | null;
  termsAndConditions: string | null;
  ctaLabel: string | null;
  ctaUrl: string | null;
  profileHeadline: string;
  profileMessage: string;
  style: string;
  rewardDisplay: string;
  accentColor: string;
  backgroundColor: string;
  textColor: string;
  borderRadius: number;
  fontSize: number;
  widthPercent?: number;
  verticalPadding?: number;
  horizontalPadding: number;
  borderWidth: number;
  fontFamily: string;
  fontWeight: number;
  textAlignment: string;
  boxAlignment: string;
  boxShadow: string;
  bannerTone: string;
  icon: string;
  mobilePresentation: string;
  startsAt: string | null;
  endsAt: string | null;
  scheduleTimeZone: string;
};

function numericProductId(gid: string) {
  return gid.match(/^gid:\/\/shopify\/Product\/([0-9]+)$/)?.[1] ?? null;
}

function parseIdList(value: string, label: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(value || "[]"); }
  catch { throw new Error(`An active reward rule has invalid ${label} configuration.`); }
  if (!Array.isArray(parsed)) throw new Error(`An active reward rule has invalid ${label} configuration.`);
  const ids = parsed.map(String);
  if (ids.some((id) => !/^[0-9]+$/.test(id))) throw new Error(`An active reward rule has invalid ${label} references.`);
  return [...new Set(ids)];
}

function publicWidget(widget: PromotionalWidget, estimate: {
  amount: string | null;
  currencyCode: string | null;
  rewardRate: string | null;
  ruleName: string | null;
  note: string;
}, placement: Placement, shop: string) {
  return {
    id: widget.id,
    name: widget.name,
    headline: widget.headline,
    description: widget.description,
    message: widget.message,
    supportingText: widget.supportingText,
    termsAndConditions: widget.termsAndConditions,
    ctaLabel: widget.ctaLabel,
    ctaUrl: widget.ctaUrl?.startsWith("/") && (placement === "CHECKOUT" || placement === "CUSTOMER_PROFILE")
      ? `https://${shop}${widget.ctaUrl}`
      : widget.ctaUrl,
    profileHeadline: widget.profileHeadline,
    profileMessage: widget.profileMessage,
    style: (placement === "PRODUCT" || placement === "CART") && widget.style === "CARD" ? "INLINE" : widget.style,
    rewardDisplay: widget.rewardDisplay,
    accentColor: widget.accentColor,
    backgroundColor: widget.backgroundColor,
    textColor: widget.textColor,
    borderRadius: Math.max(0, Math.min(32, widget.borderRadius)),
    fontSize: Math.max(11, Math.min(28, widget.fontSize)),
    widthPercent: Math.max(50, Math.min(100, widget.widthPercent ?? 100)),
    verticalPadding: Math.max(4, Math.min(18, widget.verticalPadding ?? 6)),
    horizontalPadding: Math.max(0, Math.min(24, widget.horizontalPadding ?? 12)),
    borderWidth: Math.max(0, Math.min(3, widget.borderWidth ?? 1)),
    fontFamily: widget.fontFamily || "SYSTEM",
    fontWeight: [400, 500, 600, 700].includes(widget.fontWeight) ? widget.fontWeight : 600,
    textAlignment: ["LEFT", "CENTER", "RIGHT"].includes(widget.textAlignment) ? widget.textAlignment : "LEFT",
    boxAlignment: ["LEFT", "CENTER", "RIGHT"].includes(widget.boxAlignment) ? widget.boxAlignment : "LEFT",
    boxShadow: widget.boxShadow === "SOFT" ? "SOFT" : "NONE",
    bannerTone: ["INFO", "SUCCESS", "WARNING"].includes(widget.bannerTone) ? widget.bannerTone.toLowerCase() : "info",
    icon: widget.icon,
    mobilePresentation: widget.mobilePresentation,
    estimatedCredit: estimate.amount,
    currencyCode: estimate.currencyCode,
    rewardRate: estimate.rewardRate,
    ruleName: estimate.ruleName,
    note: estimate.note,
  };
}

function moneyFromMinor(minorUnits: bigint, currencyCode: string) {
  return fromMinorUnits(minorUnits, currencyCode);
}

export async function getPromotionalWidgetPayload({
  shop,
  admin,
  placement,
  input,
  customerGid,
  evaluatedAt = new Date(),
}: {
  shop: string;
  admin: ShopifyAdmin;
  placement: Placement;
  input: Record<string, unknown>;
  customerGid: string | null;
  evaluatedAt?: Date;
}) {
  const normalized = normalizePromotionalWidgetPreviewRequest({ ...input, placement });
  const [rawWidgets, rawRules, metadata] = await Promise.all([
    db.promotionalWidget.findMany({
      where: {
        shop,
        enabled: true,
        placements: { has: placement },
        ...(normalized.widgetId ? { id: normalized.widgetId } : {}),
      },
      orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
    }),
    db.automationRule.findMany({
      where: { shop, enabled: true, archivedAt: null, trigger: "ORDER_FULFILLED" },
      orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
    }),
    getShopMetadata(shop, () => admin.graphql("query PikmoraPromotionalWidgetShop { shop { currencyCode ianaTimezone } }")),
  ]);
  const widgets = rawWidgets as unknown as PromotionalWidget[];
  const rules = rawRules as unknown as PromoRule[];
  const calculationRules = rules.map((rule) => ({
    ...rule,
    productIds: parseIdList(rule.productIds, "productIds"),
    collectionIds: parseIdList(rule.collectionIds, "collectionIds"),
    percentage: rule.percentage == null ? undefined : String(rule.percentage),
    fixedAmount: rule.fixedAmount == null ? undefined : String(rule.fixedAmount),
    minimumOrderValue: rule.minimumOrderValue == null ? null : String(rule.minimumOrderValue),
    maximumReward: rule.maximumReward == null ? null : String(rule.maximumReward),
  }));
  const empty = {
    widgets: [] as ReturnType<typeof publicWidget>[],
    estimatedCredit: null as string | null,
    currencyCode: normalized.currencyCode || metadata.currencyCode,
    rewardRate: null as string | null,
    ruleName: null as string | null,
    note: null as string | null,
  };
  if (!widgets.length) return empty;
  const activeWidgets = widgets.filter((widget) => evaluatePromotionalWidgetSchedule({
    startsAt: widget.startsAt,
    endsAt: widget.endsAt,
    timeZone: widget.scheduleTimeZone,
    evaluatedAt,
  }));
  if (!activeWidgets.length) return empty;

  if (placement === "CUSTOMER_PROFILE") {
    const available = activeWidgets.filter((widget) => !widget.automationRuleId || rules.some((rule) => rule.id === widget.automationRuleId));
    const profiles = available.map((widget) => publicWidget(widget, {
      amount: null,
      currencyCode: metadata.currencyCode,
      rewardRate: null,
      ruleName: null,
      note: rules.length
        ? "Store Credit is subject to the active reward rules and is issued after order fulfilment."
        : "No active fulfilment reward rule is currently available. Store Credit is issued only when an active rule qualifies the completed order.",
    }, placement, shop));
    return { ...empty, widgets: profiles.slice(0, 1), note: profiles[0]?.note ?? null };
  }

  if (!normalized.currencyCode || !normalized.countryCode || !normalized.lines.length || !rules.length) return empty;
  const variantIds = [...new Set(normalized.lines.map((line) => line.variantId))];
  const response = await admin.graphql(
    `#graphql
      query PikmoraPromotionalWidgetVariants($ids: [ID!]!, $country: CountryCode!) {
        nodes(ids: $ids) {
          ... on ProductVariant {
            id
            availableForSale
            product { id }
            contextualPricing(context: { country: $country }) {
              price { amount currencyCode }
            }
          }
        }
      }
    `,
    { variables: { ids: variantIds, country: normalized.countryCode } },
  );
  const body = await response.json() as VariantLookupResponse;
  const nodes = body.data?.nodes ?? [];
  if (!response.ok || body.errors?.length || nodes.length !== variantIds.length) {
    throw new Error("Shopify could not verify every cart product and contextual price for the Store Credit estimate.");
  }

  const productByVariant = new Map<string, string>();
  const unitPriceByVariant = new Map<string, string>();
  for (const node of nodes) {
    if (!node || typeof node.id !== "string" || !node.product || typeof node.product.id !== "string") {
      throw new Error("Shopify returned an incomplete product reference for the Store Credit estimate.");
    }
    if (node.availableForSale !== true) throw new Error("Shopify confirmed that a cart variant is unavailable for sale.");
    const productId = numericProductId(node.product.id);
    const price = node.contextualPricing?.price;
    if (!productId || !price?.amount || price.currencyCode !== normalized.currencyCode || productByVariant.has(node.id)) {
      throw new Error("Shopify returned pricing that does not match the storefront cart currency.");
    }
    const unitPriceMinor = toMinorUnits(price.amount, normalized.currencyCode);
    productByVariant.set(node.id, productId);
    unitPriceByVariant.set(node.id, fromMinorUnits(unitPriceMinor, normalized.currencyCode));
  }

  const orderLines = normalized.lines.map((line) => {
    const productId = productByVariant.get(line.variantId);
    const price = unitPriceByVariant.get(line.variantId);
    if (!productId || !price) throw new Error("A cart product could not be verified by Shopify.");
    const grossMinor = toMinorUnits(price, normalized.currencyCode!) * BigInt(line.quantity);
    const lineMinor = BigInt(line.lineTotalMinorUnits);
    if (lineMinor > grossMinor) throw new Error("A cart line total exceeds Shopify's current contextual price.");
    const discountMinor = grossMinor - lineMinor;
    return {
      productId,
      product_id: productId,
      quantity: line.quantity,
      price,
      total_discount: moneyFromMinor(discountMinor, normalized.currencyCode!),
    };
  });
  const productIds = orderLines.map((line) => line.productId);
  const rulesForWidgets = activeWidgets.flatMap((widget) => widget.automationRuleId
    ? calculationRules.filter((rule) => rule.id === widget.automationRuleId)
    : calculationRules);
  const needsCustomer = rulesForWidgets.some((rule) => hasCustomerConditions(rule.conditions));
  const needsHistory = rulesForWidgets.some((rule) => hasPreviousOrderConditions(rule.conditions));
  const customerData = needsCustomer && customerGid
    ? await loadCustomerConditionData(admin, customerGid, evaluatedAt.toISOString(), needsHistory)
    : null;
  const customer = customerData
    ? { ...customerData, numberOfOrders: customerData.numberOfOrders == null ? null : customerData.numberOfOrders + 1 }
    : null;

  const selectedCollections = [...new Set(rulesForWidgets.flatMap((rule) =>
    rule.collectionMode === "ALL" ? [] : rule.collectionIds))];
  let collectionIdsByProduct: Record<string, string[] | null> = {};
  let collectionMembershipAvailable = true;
  let collectionMembershipFailure = false;
  if (selectedCollections.length) {
    try {
      collectionIdsByProduct = await loadProductCollectionMembership(admin, [...new Set(productIds)], selectedCollections);
      collectionMembershipFailure = [...new Set(productIds)].some((id) => !Array.isArray(collectionIdsByProduct[id]));
    } catch (error) {
      collectionMembershipAvailable = false;
      console.warn("[Pikmora Perks] Promotional estimate skipped because collection membership could not be verified.", {
        shop,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  const normalizedLines = normalized.lines.map((line, index) => ({
    ...orderLines[index],
    lineTotalMinorUnits: BigInt(line.lineTotalMinorUnits),
  }));
  const totalMinor = normalizedLines.reduce((sum, line) => sum + line.lineTotalMinorUnits, 0n);
  const orderSubtotal = fromMinorUnits(totalMinor, normalized.currencyCode);
  const eligibleLines = normalizedLines.map((line) => ({
    product_id: line.product_id,
    quantity: line.quantity,
    price: line.price,
    total_discount: line.total_discount,
  }));
  const orderContext = {
    tags: "",
    discount_codes: [],
    shipping_address: null,
    line_items: normalizedLines.map((line) => ({
      product_id: line.product_id,
      quantity: line.quantity,
      price: line.price,
      total_discount: line.total_discount,
    })),
  };

  const estimates = activeWidgets.flatMap((widget) => {
    const estimate = calculatePromotionalWidgetReward({
      widget,
      rules: calculationRules,
      orderSubtotal,
      currencyCode: normalized.currencyCode!,
      orderContext,
      eligibleLines,
      collectionIdsByProduct,
      collectionMembershipAvailable,
      collectionMembershipFailure,
      customer,
      timezone: metadata.timezone,
      evaluatedAt,
    });
    return estimate ? [publicWidget(widget, {
      amount: estimate.estimatedCredit,
      currencyCode: estimate.currencyCode,
      rewardRate: estimate.rewardRate,
      ruleName: estimate.ruleName,
      note: placement === "PRODUCT"
        ? "Estimate uses the current variant price. Applicable discounts and final eligibility are confirmed from the cart and fulfilled order."
        : estimate.note,
    }, placement, shop)] : [];
  });
  const first = estimates[0];
  return {
    ...empty,
    widgets: first ? [first] : [],
    estimatedCredit: first?.estimatedCredit ?? null,
    currencyCode: first?.currencyCode ?? normalized.currencyCode,
    rewardRate: first?.rewardRate ?? null,
    ruleName: first?.ruleName ?? null,
    note: first?.note ?? null,
  };
}
