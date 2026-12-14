import test from "node:test";
import assert from "node:assert/strict";
import { cartLineAmountAfterDiscounts } from "../app/domain/cart-discounts.mjs";
import {
  calculatePromotionalWidgetReward,
  evaluatePromotionalWidgetSchedule,
  normalizePromotionalWidgetPreviewRequest,
  normalizePromotionalWidgetSettings,
} from "../app/domain/promotional-widgets.mjs";

const baseSettings = {
  name: "Checkout reward",
  placements: ["PRODUCT", "CHECKOUT", "PRODUCT"],
  headline: "Earn Store Credit",
  description: "A thank-you for shopping.",
  message: "Earn {{credit_amount}} in Store Credit",
  supportingText: "Issued after fulfilment.",
  termsAndConditions: "Eligible orders only.",
  ctaLabel: "Shop now",
  ctaUrl: "/collections/all",
  profileHeadline: "Next order rewards",
  profileMessage: "Add items to see your estimate.",
  style: "card",
  rewardDisplay: "amount_and_rate",
  accentColor: "#5b21b6",
  backgroundColor: "#f7f2fc",
  textColor: "#28183b",
  borderRadius: "14",
  fontSize: "15",
  widthPercent: "88",
  verticalPadding: "10",
  icon: "sparkles",
  mobilePresentation: "compact",
  startsAt: "2026-12-01T09:00",
  endsAt: "2026-12-10T18:00",
  scheduleTimeZone: "Asia/Kolkata",
  priority: "20",
  enabled: true,
};

const baseWidget = {
  id: "widget-a",
  automationRuleId: null,
  startsAt: null,
  endsAt: null,
  scheduleTimeZone: "UTC",
  rewardDisplay: "AMOUNT_AND_RATE",
};

const baseRule = {
  id: "rule-a",
  name: "Ten percent back",
  enabled: true,
  rewardType: "PERCENTAGE",
  rewardBase: "ORDER_SUBTOTAL",
  percentage: "10.00",
  fixedAmount: null,
  minimumOrderValue: null,
  maximumReward: null,
  productMode: "ALL",
  productIds: [],
  collectionMode: "ALL",
  collectionIds: [],
  startsOn: null,
  endsOn: null,
  scheduleTimeZone: "UTC",
  conditions: null,
  requirePrepaid: false,
};

function estimate({
  widget = baseWidget,
  rules = [baseRule],
  subtotal = "5000.00",
  lines = [{ product_id: "100", quantity: 1, price: "5000.00", total_discount: "0.00" }],
  collectionIdsByProduct = {},
  collectionMembershipAvailable = true,
  collectionMembershipFailure = false,
  customer = null,
  currencyCode = "INR",
  evaluatedAt = new Date("2026-12-01T06:00:00.000Z"),
} = {}) {
  return calculatePromotionalWidgetReward({
    widget,
    rules,
    orderSubtotal: subtotal,
    currencyCode,
    orderContext: { line_items: lines, tags: "", discount_codes: [], shipping_address: null },
    eligibleLines: lines,
    collectionIdsByProduct,
    collectionMembershipAvailable,
    collectionMembershipFailure,
    customer,
    timezone: "UTC",
    evaluatedAt,
  });
}

test("settings normalize content, placements, style, colors, and responsive controls", () => {
  const settings = normalizePromotionalWidgetSettings(baseSettings);
  assert.deepEqual(settings.placements, ["PRODUCT", "CHECKOUT"]);
  assert.equal(settings.style, "CARD");
  assert.equal(settings.rewardDisplay, "AMOUNT_AND_RATE");
  assert.equal(settings.accentColor, "#5B21B6");
  assert.equal(settings.borderRadius, 14);
  assert.equal(settings.fontSize, 15);
  assert.equal(settings.widthPercent, 88);
  assert.equal(settings.verticalPadding, 10);
  assert.equal(settings.horizontalPadding, 12);
  assert.equal(settings.borderWidth, 1);
  assert.equal(settings.fontFamily, "SYSTEM");
  assert.equal(settings.fontWeight, 600);
  assert.equal(settings.textAlignment, "LEFT");
  assert.equal(settings.boxAlignment, "LEFT");
  assert.equal(settings.boxShadow, "NONE");
  assert.equal(settings.bannerTone, "INFO");
  assert.equal(settings.mobilePresentation, "COMPACT");
  assert.equal(settings.enabled, true);
  assert.equal(settings.ctaUrl, "/collections/all");
});

test("settings reject unsafe links, invalid schedules, unsupported fields, and out-of-range appearance", () => {
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, placements: ["ADMIN"] }), /placement/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, accentColor: "purple" }), /hex color/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, ctaUrl: "javascript:alert(1)" }), /HTTPS link/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, ctaUrl: "https://user:pass@example.com" }), /HTTPS link/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, ctaUrl: "/" + String.fromCharCode(92) + "evil.example" }), /same-store path/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, ctaLabel: "Shop" , ctaUrl: "" }), /both/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, startsAt: "2026-02-30T09:00" }), /valid local/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, startsAt: "2026-12-10T18:00", endsAt: "2026-12-01T09:00" }), /later than start/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, scheduleTimeZone: "Mars/Olympus" }), /IANA timezone/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, borderRadius: 50 }), /border radius/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, widthPercent: 49 }), /width/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, verticalPadding: 19 }), /padding/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, horizontalPadding: 25 }), /horizontal padding/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, fontFamily: "COMIC" }), /font family/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, fontWeight: 800 }), /font weight/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, boxShadow: "HUGE" }), /box shadow/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, bannerTone: "DANGER" }), /banner tone/i);
  assert.throws(() => normalizePromotionalWidgetSettings({ ...baseSettings, icon: "UNKNOWN" }), /icon/i);
});

test("widget scheduling includes timezone-aware start and end minute boundaries", () => {
  assert.equal(evaluatePromotionalWidgetSchedule({
    startsAt: "2026-12-01T09:00",
    endsAt: "2026-12-01T18:00",
    timeZone: "Asia/Kolkata",
    evaluatedAt: new Date("2026-12-01T03:30:00.000Z"),
  }), true);
  assert.equal(evaluatePromotionalWidgetSchedule({
    startsAt: "2026-12-01T09:01",
    timeZone: "Asia/Kolkata",
    evaluatedAt: new Date("2026-12-01T03:30:00.000Z"),
  }), false);
  assert.equal(evaluatePromotionalWidgetSchedule({
    endsAt: "2026-12-01T08:59",
    timeZone: "Asia/Kolkata",
    evaluatedAt: new Date("2026-12-01T03:30:00.000Z"),
  }), false);
  assert.equal(evaluatePromotionalWidgetSchedule({ timeZone: "not/a-zone", evaluatedAt: new Date() }), false);
});

test("preview converts Shopify variant IDs and sums decimal-safe minor units", () => {
  const request = normalizePromotionalWidgetPreviewRequest({
    placement: "CART",
    countryCode: "IN",
    currencyCode: "INR",
    lines: [
      { variantId: "gid://shopify/ProductVariant/123", quantity: 2, lineTotal: "199.00" },
      { variantId: "456", quantity: 1, lineTotal: "100.50" },
    ],
  });
  assert.equal(request.lines[0].variantId, "gid://shopify/ProductVariant/123");
  assert.equal(request.orderSubtotal, "299.50");
  assert.equal(request.lines[0].quantity, 2);
  assert.equal(request.countryCode, "IN");
});

test("preview rejects invalid variants, quantities, countries, and unreconciled discounts", () => {
  assert.throws(() => normalizePromotionalWidgetPreviewRequest({ placement: "PRODUCT", countryCode: "IN", currencyCode: "INR", lines: [{ variantId: "nope", quantity: 1, lineTotal: "10.00" }] }), /variant ID/i);
  assert.throws(() => normalizePromotionalWidgetPreviewRequest({ placement: "PRODUCT", countryCode: "IN", currencyCode: "INR", lines: [{ variantId: "123", quantity: 1000, lineTotal: "10.00" }] }), /quantity/i);
  assert.throws(() => normalizePromotionalWidgetPreviewRequest({ placement: "PRODUCT", countryCode: "XX", currencyCode: "INR", lines: [{ variantId: "123", quantity: 1, lineTotal: "10.00" }] }), /country/i);
  assert.throws(() => normalizePromotionalWidgetPreviewRequest({ placement: "CART", countryCode: "IN", currencyCode: "INR", orderSubtotal: "500.00", lines: [{ variantId: "123", quantity: 1, lineTotal: "100.00" }] }), /exact discounted cart total/i);
  assert.throws(() => normalizePromotionalWidgetPreviewRequest({ placement: "CART", countryCode: "IN", currencyCode: "INR", lines: [{ variantId: "123", quantity: 1, lineTotal: "-1.00" }] }), /non-negative/i);
  assert.throws(() => normalizePromotionalWidgetPreviewRequest({ placement: "CART", countryCode: "IN", currencyCode: "INR", lines: Array.from({ length: 51 }, (_, index) => ({ variantId: String(index + 1), quantity: 1, lineTotal: "1.00" })) }), /50 cart lines/i);
});

test("cart totals allocate Shopify order-level discounts onto exact line amounts", () => {
  // Shopify's Ajax Cart example: final_line_price=2249 includes 250 of line discounts;
  // total_discount=474 also includes a 224 cart-level allocation.
  assert.equal(cartLineAmountAfterDiscounts(2249, 474, 250), "2025");
  assert.equal(cartLineAmountAfterDiscounts(900, 0, 0), "900");
  assert.equal(cartLineAmountAfterDiscounts(0, 0, 0), "0");
  assert.equal(cartLineAmountAfterDiscounts(100, 50, 60), null);
  assert.equal(cartLineAmountAfterDiscounts(20, 50, 10), null);
  assert.equal(cartLineAmountAfterDiscounts("not-money", 0, 0), null);
});

test("profile preview requires no cart, currency, or customer data", () => {
  const request = normalizePromotionalWidgetPreviewRequest({ placement: "CUSTOMER_PROFILE", widgetId: "widget-a", lines: [] });
  assert.equal(request.placement, "CUSTOMER_PROFILE");
  assert.equal(request.currencyCode, null);
  assert.equal(request.widgetId, "widget-a");
  assert.deepEqual(request.lines, []);
});

test("percentage reward uses the existing engine and integer currency units without issuing credit", () => {
  const result = estimate();
  assert.equal(result.estimatedCredit, "500.00");
  assert.equal(result.currencyCode, "INR");
  assert.equal(result.rewardRate, "10.00");
  assert.equal(result.ruleName, baseRule.name);
  assert.equal("shopifyTransactionGid" in result, false);
});

test("fixed, capped, minimum-value, discounted, and zero-decimal rewards follow the existing engine", () => {
  assert.equal(estimate({ rules: [{ ...baseRule, rewardType: "FIXED", fixedAmount: "75.00" }] }).estimatedCredit, "75.00");
  assert.equal(estimate({ rules: [{ ...baseRule, maximumReward: "125.00" }] }).estimatedCredit, "125.00");
  assert.equal(estimate({ rules: [{ ...baseRule, minimumOrderValue: "5000.01" }] }), null);
  assert.equal(estimate({ subtotal: "4500.00", lines: [{ product_id: "100", quantity: 1, price: "5000.00", total_discount: "500.00" }] }).estimatedCredit, "450.00");
  const jpy = estimate({
    subtotal: "5000",
    currencyCode: "JPY",
    lines: [{ product_id: "100", quantity: 1, price: "5000", total_discount: "0" }],
    rules: [{ ...baseRule, percentage: "10.00" }],
  });
  assert.equal(jpy.estimatedCredit, "500");
});

test("product include/exclude and collection conditions hide ineligible or uncertain rewards", () => {
  const include = estimate({ rules: [{ ...baseRule, productMode: "INCLUDE", productIds: ["100"] }] });
  assert.equal(include.estimatedCredit, "500.00");
  assert.equal(estimate({ rules: [{ ...baseRule, productMode: "INCLUDE", productIds: ["200"] }] }), null);
  assert.equal(estimate({ rules: [{ ...baseRule, productMode: "EXCLUDE", productIds: ["100"] }] }), null);
  assert.equal(estimate({
    rules: [{ ...baseRule, collectionMode: "INCLUDE", collectionIds: ["900"] }],
    collectionIdsByProduct: { "100": ["900"] },
  }).estimatedCredit, "500.00");
  assert.equal(estimate({
    rules: [{ ...baseRule, collectionMode: "INCLUDE", collectionIds: ["900"] }],
    collectionMembershipAvailable: false,
  }), null);
});

test("customer and quantity conditions fail closed when information is missing", () => {
  const customerRule = {
    ...baseRule,
    conditions: { logic: "AND", rules: [{ field: "CUSTOMER_TAG", operator: "CONTAINS", value: "VIP" }] },
  };
  assert.equal(estimate({ rules: [customerRule] }), null);
  assert.equal(estimate({ rules: [customerRule], customer: { tags: ["VIP"], numberOfOrders: 3 } }).estimatedCredit, "500.00");
  const quantityRule = {
    ...baseRule,
    conditions: { logic: "AND", rules: [{ field: "ITEM_QUANTITY", operator: "GREATER_THAN_OR_EQUAL", value: "2" }] },
  };
  assert.equal(estimate({ rules: [quantityRule], lines: [{ product_id: "100", quantity: 2, price: "2500.00", total_discount: "0.00" }] }).estimatedCredit, "500.00");
  assert.equal(estimate({ rules: [{ ...baseRule, requirePrepaid: true }] }), null);
  assert.equal(estimate({ rules: [{ ...baseRule, conditions: { logic: "AND", rules: [{ field: "DISCOUNT_CODE", operator: "EQUALS", value: "VIP" }] } }] }), null);
});

test("widget schedule and selected reward-rule ID are respected independently", () => {
  const widget = { ...baseWidget, automationRuleId: "rule-b", startsAt: "2026-12-01T10:00", scheduleTimeZone: "Asia/Kolkata" };
  const alternateRule = { ...baseRule, id: "rule-b", percentage: "5.00" };
  assert.equal(estimate({ widget, rules: [baseRule, alternateRule] }).estimatedCredit, "250.00");
  assert.equal(estimate({ widget, rules: [baseRule, alternateRule], evaluatedAt: new Date("2026-12-01T04:29:00.000Z") }), null);
  assert.equal(estimate({ widget: { ...widget, automationRuleId: "missing" }, rules: [baseRule] }), null);
});
