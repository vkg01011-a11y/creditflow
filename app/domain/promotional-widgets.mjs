import { fromMinorUnits, toMinorUnits } from "./money.mjs";
import { calculateEligibleLineSubtotal, calculateReward, evaluateRuleConditions } from "./reward-engine.mjs";
import { evaluateRuleSchedule, isValidTimeZone } from "./shop-time.mjs";

export const PROMOTIONAL_WIDGET_PLACEMENTS = Object.freeze([
  "PRODUCT",
  "CART",
  "CHECKOUT",
  "CUSTOMER_PROFILE",
]);

const PLACEMENTS = new Set(PROMOTIONAL_WIDGET_PLACEMENTS);
const STYLES = new Set(["CARD", "INLINE", "BANNER", "COMPACT"]);
const ICONS = new Set(["SPARKLES", "GIFT", "STAR", "HEART", "NONE"]);
const FONT_FAMILIES = new Set(["SYSTEM", "SERIF", "MONO"]);
const ALIGNMENTS = new Set(["LEFT", "CENTER", "RIGHT"]);
const BOX_SHADOWS = new Set(["NONE", "SOFT"]);
const BANNER_TONES = new Set(["INFO", "SUCCESS", "WARNING"]);
const MOBILE_PRESENTATIONS = new Set(["STACKED", "COMPACT"]);
const COUNTRIES = new Set((
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IS IT JE JM JO JP KE KG KH KI KM KN KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW"
).split(" "));

function cleanText(value, field, limit, { optional = false } = {}) {
  const text = String(value ?? "").trim();
  if (!text && optional) return null;
  if (!text) throw new TypeError(`${field} is required.`);
  if (text.length > limit) throw new RangeError(`${field} must be ${limit} characters or fewer.`);
  return text;
}

function cleanColor(value, field, fallback) {
  const color = String(value ?? fallback).trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
    throw new TypeError(`${field} must be a six-digit hex color.`);
  }
  return color.toUpperCase();
}

function cleanLocalDateTime(value, field) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    throw new TypeError(`${field} must be a local date and time.`);
  }
  const [date, time] = value.split("T");
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day || hour > 23 || minute > 59
  ) {
    throw new TypeError(`${field} is not a valid local date and time.`);
  }
  return value;
}

function cleanCallToAction(labelValue, urlValue) {
  const label = cleanText(labelValue, "Call-to-action label", 40, { optional: true });
  const url = cleanText(urlValue, "Call-to-action URL", 2048, { optional: true });
  if (Boolean(label) !== Boolean(url)) {
    throw new TypeError("Add both a call-to-action label and URL, or leave both empty.");
  }
  if (!url) return { ctaLabel: null, ctaUrl: null };
  if (url.startsWith("/") && !url.startsWith("//")) {
    if (url.includes("\\") || /[\u0000-\u001F\u007F]/.test(url) || new URL(url, "https://pikmora.invalid").origin !== "https://pikmora.invalid") {
      throw new TypeError("Call-to-action URL must be a same-store path or an HTTPS link.");
    }
    return { ctaLabel: label, ctaUrl: url };
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("unsafe");
  } catch {
    throw new TypeError("Call-to-action URL must be a same-store path or an HTTPS link.");
  }
  return { ctaLabel: label, ctaUrl: url };
}

export function normalizePromotionalWidgetSettings(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Promotional widget settings are invalid.");
  }
  const placements = [...new Set((Array.isArray(input.placements) ? input.placements : [])
    .map((value) => String(value).trim().toUpperCase()))];
  if (!placements.length || placements.some((value) => !PLACEMENTS.has(value))) {
    throw new TypeError("Choose at least one valid placement.");
  }
  const style = String(input.style || "INLINE").trim().toUpperCase();
  if (!STYLES.has(style)) throw new TypeError("Choose a valid widget style.");
  const icon = String(input.icon || "SPARKLES").trim().toUpperCase();
  if (!ICONS.has(icon)) throw new TypeError("Choose a valid widget icon.");
  const mobilePresentation = String(input.mobilePresentation || "STACKED").trim().toUpperCase();
  if (!MOBILE_PRESENTATIONS.has(mobilePresentation)) {
    throw new TypeError("Choose a valid mobile presentation.");
  }
  const rewardDisplay = String(input.rewardDisplay || "AMOUNT").trim().toUpperCase();
  if (!["AMOUNT", "AMOUNT_AND_RATE"].includes(rewardDisplay)) {
    throw new TypeError("Choose a valid reward display.");
  }
  const priority = Number(input.priority ?? 100);
  const borderRadius = Number(input.borderRadius ?? 8);
  const fontSize = Number(input.fontSize ?? 12);
  const widthPercent = Number(input.widthPercent ?? 100);
  const verticalPadding = Number(input.verticalPadding ?? 6);
  const horizontalPadding = Number(input.horizontalPadding ?? 12);
  const borderWidth = Number(input.borderWidth ?? 1);
  const fontFamily = String(input.fontFamily || "SYSTEM").trim().toUpperCase();
  const fontWeight = Number(input.fontWeight ?? 600);
  const textAlignment = String(input.textAlignment || "LEFT").trim().toUpperCase();
  const boxAlignment = String(input.boxAlignment || "LEFT").trim().toUpperCase();
  const boxShadow = String(input.boxShadow || "NONE").trim().toUpperCase();
  const bannerTone = String(input.bannerTone || "INFO").trim().toUpperCase();
  if (!Number.isInteger(priority) || priority < 0 || priority > 100000) {
    throw new TypeError("Priority must be a whole number from 0 to 100000.");
  }
  if (!Number.isInteger(borderRadius) || borderRadius < 0 || borderRadius > 32) {
    throw new TypeError("Border radius must be a whole number from 0 to 32 pixels.");
  }
  if (!Number.isInteger(fontSize) || fontSize < 11 || fontSize > 28) {
    throw new TypeError("Font size must be a whole number from 11 to 28 pixels.");
  }
  if (!Number.isInteger(widthPercent) || widthPercent < 50 || widthPercent > 100) {
    throw new TypeError("Widget width must be a whole number from 50% to 100%.");
  }
  if (!Number.isInteger(verticalPadding) || verticalPadding < 4 || verticalPadding > 18) {
    throw new TypeError("Widget padding must be a whole number from 4 to 18 pixels.");
  }
  if (!Number.isInteger(horizontalPadding) || horizontalPadding < 0 || horizontalPadding > 24) {
    throw new TypeError("Horizontal padding must be a whole number from 0 to 24 pixels.");
  }
  if (!Number.isInteger(borderWidth) || borderWidth < 0 || borderWidth > 3) {
    throw new TypeError("Border width must be a whole number from 0 to 3 pixels.");
  }
  if (!FONT_FAMILIES.has(fontFamily)) throw new TypeError("Choose a valid font family.");
  if (![400, 500, 600, 700].includes(fontWeight)) throw new TypeError("Choose a valid font weight.");
  if (!ALIGNMENTS.has(textAlignment) || !ALIGNMENTS.has(boxAlignment)) throw new TypeError("Choose a valid alignment.");
  if (!BOX_SHADOWS.has(boxShadow)) throw new TypeError("Choose a valid box shadow.");
  if (!BANNER_TONES.has(bannerTone)) throw new TypeError("Choose a valid Shopify banner tone.");

  const scheduleTimeZone = String(input.scheduleTimeZone || "UTC").trim();
  if (!isValidTimeZone(scheduleTimeZone)) throw new TypeError("Enter a valid IANA timezone.");
  const startsAt = cleanLocalDateTime(input.startsAt, "Start time");
  const endsAt = cleanLocalDateTime(input.endsAt, "End time");
  if (startsAt && endsAt && startsAt > endsAt) {
    throw new TypeError("End time must be the same as or later than start time.");
  }

  const automationRuleId = String(input.automationRuleId ?? "").trim() || null;
  if (automationRuleId && !/^[A-Za-z0-9_-]{1,64}$/.test(automationRuleId)) {
    throw new TypeError("Choose a valid reward rule.");
  }

  return {
    name: cleanText(input.name, "Widget name", 80),
    placements,
    headline: cleanText(input.headline, "Headline", 120),
    description: cleanText(input.description, "Description", 240, { optional: true }),
    message: cleanText(input.message, "Storefront message", 240),
    supportingText: cleanText(input.supportingText, "Supporting text", 240, { optional: true }),
    termsAndConditions: cleanText(input.termsAndConditions, "Terms and conditions", 500, { optional: true }),
    profileHeadline: cleanText(input.profileHeadline, "Customer account headline", 120),
    profileMessage: cleanText(input.profileMessage, "Customer account message", 240),
    ...cleanCallToAction(input.ctaLabel, input.ctaUrl),
    style,
    rewardDisplay,
    accentColor: cleanColor(input.accentColor, "Accent color", "#5B21B6"),
    backgroundColor: cleanColor(input.backgroundColor, "Background color", "#F7F2FC"),
    textColor: cleanColor(input.textColor, "Text color", "#28183B"),
    borderRadius,
    fontSize,
    widthPercent,
    verticalPadding,
    horizontalPadding,
    borderWidth,
    fontFamily,
    fontWeight,
    textAlignment,
    boxAlignment,
    boxShadow,
    bannerTone,
    icon,
    mobilePresentation,
    priority,
    enabled: input.enabled === true,
    startsAt,
    endsAt,
    scheduleTimeZone,
    automationRuleId,
  };
}

export function evaluatePromotionalWidgetSchedule({ startsAt, endsAt, timeZone = "UTC", evaluatedAt = new Date() }) {
  if (!isValidTimeZone(timeZone)) return false;
  const timestamp = evaluatedAt instanceof Date ? evaluatedAt : new Date(evaluatedAt);
  if (!Number.isFinite(timestamp.getTime())) return false;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(timestamp).reduce((result, part) => {
    if (part.type !== "literal") result[part.type] = part.value;
    return result;
  }, {});
  const localNow = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  return (!startsAt || localNow >= startsAt) && (!endsAt || localNow <= endsAt);
}

function collectConditionFields(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const rules = Array.isArray(value.rules) ? value.rules : [];
  const groups = Array.isArray(value.groups) ? value.groups : [];
  return [
    ...rules.filter((rule) => rule && typeof rule === "object").map((rule) => String(rule.field ?? "UNKNOWN")),
    ...groups.flatMap(collectConditionFields),
  ];
}

function containsCustomerConditions(value) {
  return collectConditionFields(value).some((field) => field.startsWith("CUSTOMER_") || field === "DAYS_SINCE_PREVIOUS_ORDER");
}

function ruleIsScheduled(rule, timezone, evaluatedAt) {
  try {
    const startsOn = rule.startsOn ? new Date(rule.startsOn).toISOString().slice(0, 10) : null;
    const endsOn = rule.endsOn ? new Date(rule.endsOn).toISOString().slice(0, 10) : null;
    return evaluateRuleSchedule({
      startsOn,
      endsOn,
      timeZone: rule.scheduleTimeZone || timezone || "UTC",
      evaluatedAt,
    }).active;
  } catch {
    return false;
  }
}

export function calculatePromotionalWidgetReward({
  widget,
  rules,
  orderSubtotal,
  currencyCode,
  orderContext,
  eligibleLines,
  collectionIdsByProduct = {},
  collectionMembershipAvailable = true,
  collectionMembershipFailure = false,
  customer = null,
  timezone = "UTC",
  evaluatedAt = new Date(),
}) {
  if (!evaluatePromotionalWidgetSchedule({
    startsAt: widget.startsAt,
    endsAt: widget.endsAt,
    timeZone: widget.scheduleTimeZone || timezone,
    evaluatedAt,
  })) return null;

  const candidates = widget.automationRuleId
    ? rules.filter((rule) => rule.id === widget.automationRuleId)
    : rules;
  if (widget.automationRuleId && candidates.length === 0) return null;
  const previewFields = new Set([
    "ORDER_SUBTOTAL",
    "ITEM_QUANTITY",
    "CUSTOMER_TAG",
    "CUSTOMER_ORDER_COUNT",
    "CUSTOMER_PREVIOUS_ORDER_COUNT",
    "DAYS_SINCE_PREVIOUS_ORDER",
  ]);

  for (const rule of candidates) {
    if (!ruleIsScheduled(rule, timezone, evaluatedAt)) continue;
    const fields = collectConditionFields(rule.conditions);
    // Unknown or checkout-only conditions cannot make a trustworthy promise.
    if (fields.some((field) => !previewFields.has(field))) return null;
    if (containsCustomerConditions(rule.conditions) && !customer) return null;
    if (rule.requirePrepaid) return null;
    const conditionResult = evaluateRuleConditions({
      order: orderContext,
      conditions: rule.conditions,
      orderSubtotal,
      currencyCode,
      paymentStatus: "UNKNOWN",
      customer,
    });
    if (!conditionResult.matches) continue;

    if (!["PERCENTAGE", "FIXED"].includes(rule.rewardType) ||
      !["ORDER_SUBTOTAL", "ELIGIBLE_ITEMS"].includes(rule.rewardBase) ||
      !["ALL", "INCLUDE", "EXCLUDE"].includes(rule.productMode) ||
      !["ALL", "INCLUDE", "EXCLUDE"].includes(rule.collectionMode)) return null;
    if (rule.collectionMode !== "ALL" && (!collectionMembershipAvailable || collectionMembershipFailure)) return null;

    const productIds = Array.isArray(rule.productIds) ? rule.productIds.map(String) : [];
    const collectionIds = Array.isArray(rule.collectionIds) ? rule.collectionIds.map(String) : [];
    if (rule.collectionMode !== "ALL" && collectionIds.length &&
      eligibleLines.some((line) => !Array.isArray(collectionIdsByProduct[String(line.product_id)]))) return null;

    const eligibleSubtotal = calculateEligibleLineSubtotal(eligibleLines, {
      productMode: rule.productMode,
      productIds,
      collectionMode: rule.collectionMode,
      collectionIds,
    }, currencyCode, collectionIdsByProduct);
    // Even ORDER_SUBTOTAL rewards must have at least one qualifying item.
    if (toMinorUnits(eligibleSubtotal, currencyCode) <= 0n) continue;

    const reward = calculateReward({
      orderSubtotal,
      eligibleSubtotal,
      currencyCode,
      paymentStatus: "UNKNOWN",
      rule,
    });
    if (!reward.eligible || BigInt(reward.amountMinorUnits) <= 0n) continue;
    return {
      estimatedCredit: reward.amount,
      currencyCode: reward.currencyCode,
      rewardRate: rule.rewardType === "PERCENTAGE" && widget.rewardDisplay === "AMOUNT_AND_RATE"
        ? String(rule.percentage ?? "")
        : null,
      ruleName: rule.name,
      note: "Estimate only. Shopify Store Credit is confirmed from the completed order and issued after fulfilment.",
    };
  }
  return null;
}

function normalizeVariantId(value) {
  const match = String(value ?? "").trim().match(/^(?:gid:\/\/shopify\/ProductVariant\/)?([0-9]+)$/);
  if (!match) throw new TypeError("A valid Shopify variant ID is required for each cart line.");
  return { id: `gid://shopify/ProductVariant/${match[1]}`, numericId: match[1] };
}

export function normalizePromotionalWidgetPreviewRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Preview request is invalid.");
  }
  const placement = String(input.placement ?? "").trim().toUpperCase();
  if (!PLACEMENTS.has(placement)) throw new TypeError("A valid promotional widget placement is required.");
  const rawCurrency = String(input.currencyCode ?? "").trim().toUpperCase();
  const currencyCode = rawCurrency || null;
  if (placement !== "CUSTOMER_PROFILE" && !/^[A-Z]{3}$/.test(rawCurrency)) {
    throw new TypeError("A valid ISO currency code is required.");
  }
  if (currencyCode && !/^[A-Z]{3}$/.test(currencyCode)) throw new TypeError("A valid ISO currency code is required.");
  const rawCountry = String(input.countryCode ?? "").trim().toUpperCase();
  const countryCode = rawCountry || null;
  if (placement !== "CUSTOMER_PROFILE" && !COUNTRIES.has(rawCountry)) {
    throw new TypeError("A valid two-letter country code is required for contextual pricing.");
  }
  const widgetId = String(input.widgetId ?? "").trim() || null;
  if (widgetId && !/^[A-Za-z0-9_-]{1,64}$/.test(widgetId)) throw new TypeError("A valid widget ID is required.");
  const rawLines = Array.isArray(input.lines) ? input.lines : [];
  if (rawLines.length > 50) throw new RangeError("A preview can contain at most 50 cart lines.");
  if (placement !== "CUSTOMER_PROFILE" && !rawLines.length) throw new TypeError("At least one cart line is required.");
  const lines = rawLines.map((line) => {
    if (!line || typeof line !== "object" || Array.isArray(line)) throw new TypeError("A cart line is invalid.");
    const variant = normalizeVariantId(line.variantId);
    const quantity = Number(line.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999) {
      throw new RangeError("Cart line quantity must be a whole number from 1 to 999.");
    }
    if (line.lineTotal == null || line.lineTotal === "" || !currencyCode) {
      throw new TypeError("A cart line total is required.");
    }
    const minorUnits = toMinorUnits(String(line.lineTotal), currencyCode);
    return {
      variantId: variant.id,
      numericVariantId: variant.numericId,
      quantity,
      lineTotal: fromMinorUnits(minorUnits, currencyCode),
      lineTotalMinorUnits: minorUnits.toString(),
    };
  });
  if (placement === "CUSTOMER_PROFILE") {
    return { placement, currencyCode, countryCode, widgetId, lines: [], orderSubtotal: null, orderSubtotalMinorUnits: null };
  }
  const linesTotal = lines.reduce((total, line) => total + BigInt(line.lineTotalMinorUnits), 0n);
  const suppliedSubtotal = input.orderSubtotal == null || input.orderSubtotal === ""
    ? null
    : toMinorUnits(String(input.orderSubtotal), currencyCode);
  if (suppliedSubtotal !== null && suppliedSubtotal !== linesTotal) {
    throw new RangeError("An exact discounted cart total is required to estimate Store Credit.");
  }
  if (linesTotal <= 0n) throw new RangeError("Order subtotal must be greater than zero.");
  return {
    placement,
    currencyCode,
    countryCode,
    widgetId,
    lines,
    orderSubtotal: fromMinorUnits(linesTotal, currencyCode),
    orderSubtotalMinorUnits: linesTotal.toString(),
  };
}
