
import { useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";

import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getShopMetadata } from "../services/merchant.server";
import { formatShopDate } from "../domain/shop-date-format.mjs";
import { getRewardRuleTemplate, listRewardRuleTemplates } from "../domain/reward-rule-templates.mjs";
import { calculateReward } from "../domain/reward-engine.mjs";

type ProductOption = {
  id: string;
  title: string;
  handle: string;
};

type ProductCatalogResponse = {
  products?: ProductOption[];
  selectedProducts?: ProductOption[];
  pageInfo?: {
    hasNextPage: boolean;
    endCursor: string | null;
  };
  after?: string | null;
  error?: string;
};

type CollectionOption = ProductOption;
type CollectionCatalogResponse = {
  collections?: CollectionOption[];
  selectedCollections?: CollectionOption[];
  pageInfo?: { hasNextPage: boolean; endCursor: string | null };
  after?: string | null;
  error?: string;
};

type ConditionField =
  | "ORDER_SUBTOTAL"
  | "ITEM_QUANTITY"
  | "PAYMENT_STATUS"
  | "ORDER_TAG"
  | "DISCOUNT_CODE"
  | "SHIPPING_COUNTRY"
  | "CUSTOMER_TAG"
  | "CUSTOMER_ORDER_COUNT"
  | "CUSTOMER_PREVIOUS_ORDER_COUNT"
  | "DAYS_SINCE_PREVIOUS_ORDER";

type ConditionOperator =
  | "EQUALS"
  | "NOT_EQUALS"
  | "GREATER_THAN"
  | "GREATER_THAN_OR_EQUAL"
  | "LESS_THAN"
  | "LESS_THAN_OR_EQUAL"
  | "CONTAINS"
  | "NOT_CONTAINS";

type RuleCondition = {
  field: ConditionField;
  operator: ConditionOperator;
  value: string;
};

type RuleConditionGroup = {
  logic: "AND" | "OR";
  rules: RuleCondition[];
};

type ConditionGroup = {
  version: 2;
  logic: "AND" | "OR";
  groups: RuleConditionGroup[];
};

type Rule = {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  trigger: string;
  priority: number;
  rewardType: string;
  rewardBase: string;
  percentage: string | null;
  fixedAmount: string | null;
  minimumOrderValue: string | null;
  maximumReward: string | null;
  productMode: string;
  productIds: string[];
  collectionMode: string;
  collectionIds: string[];
  startsOn: string | null;
  endsOn: string | null;
  scheduleTimeZone: string;
  conditions: ConditionGroup;
  requirePrepaid: boolean;
  expiryDays: number | null;
  notifyCustomer: boolean;
  createdAt: string;
  archivedAt: string | null;
};

type FormState = {
  name: string;
  description: string;
  rewardType: "PERCENTAGE" | "FIXED";
  percentage: string;
  fixedAmount: string;
  rewardBase: "ORDER_SUBTOTAL" | "ELIGIBLE_ITEMS";
  minimumOrderValue: string;
  maximumReward: string;
  productMode: "ALL" | "INCLUDE" | "EXCLUDE";
  productIds: string[];
  conditions: ConditionGroup;
  requirePrepaid: boolean;
  expiryDays: string;
  expiryDaysCustom: boolean;
  notifyCustomer: boolean;
  priority: string;
  collectionMode: "ALL" | "INCLUDE" | "EXCLUDE";
  collectionIds: string[];
  startsOn: string;
  endsOn: string;
  scheduleTimeZone: string;
};

type ActionResponse = {
  success?: boolean;
  error?: string;
  operation?: string;
  preservedGrantCount?: number;
  rule?: { id: string };
};

type Notice = {
  type: "success" | "error";
  message: string;
};

type BuilderField = "name" | "minimumOrderValue" | "productIds" | "collectionIds" | "conditions" | "rewardValue" | "maximumReward" | "startsOn" | "endsOn" | "priority" | "expiryDays";
type BuilderFieldErrors = Partial<Record<BuilderField, string>>;

type ConfirmationDialog = {
  title: string;
  message: string;
  confirmLabel: string;
  tone: "default" | "danger";
  payload: Record<string, unknown>;
};

type Filter = "ALL" | "ACTIVE" | "PAUSED" | "ARCHIVED";

const MAX_SELECTED_PRODUCTS = 500;
const PRESET_EXPIRY_DAYS = ["1", "7", "30", "60", "90", "180", "365", "730"];
const RULE_TEMPLATES = listRewardRuleTemplates();

const CONDITION_FIELDS: Array<{
  value: ConditionField;
  label: string;
}> = [
  { value: "ORDER_SUBTOTAL", label: "Order subtotal" },
  { value: "ITEM_QUANTITY", label: "Total item quantity" },
  { value: "PAYMENT_STATUS", label: "Payment status" },
  { value: "CUSTOMER_ORDER_COUNT", label: "Total customer orders (includes this order)" },
  { value: "CUSTOMER_PREVIOUS_ORDER_COUNT", label: "Previous orders before this order" },
  { value: "DAYS_SINCE_PREVIOUS_ORDER", label: "Days since previous order" },
  { value: "CUSTOMER_TAG", label: "Customer tag" },
  { value: "ORDER_TAG", label: "Order tag" },
  { value: "DISCOUNT_CODE", label: "Discount code" },
  { value: "SHIPPING_COUNTRY", label: "Shipping country" },
];

const NUMERIC_FIELDS = new Set<ConditionField>([
  "ORDER_SUBTOTAL",
  "ITEM_QUANTITY",
  "CUSTOMER_ORDER_COUNT",
  "CUSTOMER_PREVIOUS_ORDER_COUNT",
  "DAYS_SINCE_PREVIOUS_ORDER",
]);

const TEXT_FIELDS = new Set<ConditionField>([
  "ORDER_TAG",
  "DISCOUNT_CODE",
  "CUSTOMER_TAG",
]);

const EQUALITY_OPERATORS: ConditionOperator[] = [
  "EQUALS",
  "NOT_EQUALS",
];

const NUMERIC_OPERATORS: ConditionOperator[] = [
  "EQUALS",
  "NOT_EQUALS",
  "GREATER_THAN",
  "GREATER_THAN_OR_EQUAL",
  "LESS_THAN",
  "LESS_THAN_OR_EQUAL",
];

const TEXT_OPERATORS: ConditionOperator[] = [
  "CONTAINS",
  "NOT_CONTAINS",
  "EQUALS",
  "NOT_EQUALS",
];

function operatorsForField(
  field: ConditionField,
): ConditionOperator[] {
  if (NUMERIC_FIELDS.has(field)) return NUMERIC_OPERATORS;

  if (TEXT_FIELDS.has(field)) return TEXT_OPERATORS;

  return EQUALITY_OPERATORS;
}

function defaultOperator(field: ConditionField): ConditionOperator {
  if (NUMERIC_FIELDS.has(field)) {
    return "GREATER_THAN_OR_EQUAL";
  }

  if (TEXT_FIELDS.has(field)) {
    return "CONTAINS";
  }

  return "EQUALS";
}

function defaultValue(field: ConditionField) {
  switch (field) {
    case "ORDER_SUBTOTAL":
      return "5000";
    case "ITEM_QUANTITY":
      return "2";
    case "CUSTOMER_ORDER_COUNT":
    case "CUSTOMER_PREVIOUS_ORDER_COUNT":
      return "2";
    case "DAYS_SINCE_PREVIOUS_ORDER":
      return "30";
    case "PAYMENT_STATUS":
      return "PREPAID";
    case "SHIPPING_COUNTRY":
      return "IN";
    default:
      return "";
  }
}

function emptyConditions(): ConditionGroup {
  return {
    version: 2,
    logic: "AND",
    groups: [{ logic: "AND", rules: [] }],
  };
}

function nextRulePriority(rules: Rule[]) {
  const current = rules
    .filter((rule) => !rule.archivedAt)
    .reduce((maximum, rule) => Math.max(maximum, rule.priority), 0);
  return String(Math.min(current + 1, 100000));
}

function initialForm(timeZone = "UTC", priority = "100"): FormState {
  return {
    name: "",
    description: "",
    rewardType: "PERCENTAGE",
    percentage: "2",
    fixedAmount: "100",
    rewardBase: "ORDER_SUBTOTAL",
    minimumOrderValue: "",
    maximumReward: "",
    productMode: "ALL",
    productIds: [],
    collectionMode: "ALL",
    collectionIds: [],
    startsOn: "",
    endsOn: "",
    scheduleTimeZone: timeZone,
    conditions: emptyConditions(),
    requirePrepaid: false,
    expiryDays: "90",
    expiryDaysCustom: false,
    notifyCustomer: true,
    priority,
  };
}

function normalizeConditions(value: unknown): ConditionGroup {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value)
  ) {
    return emptyConditions();
  }

  const raw = value as {
    logic?: unknown;
    rules?: unknown;
    groups?: unknown;
  };

  const normalizeRules = (items: unknown): RuleCondition[] =>
    Array.isArray(items)
      ? items
          .filter(
            (item): item is Record<string, unknown> =>
              typeof item === "object" &&
              item !== null &&
              !Array.isArray(item),
          )
          .map((item) => ({
            field: item.field as ConditionField,
            operator: item.operator as ConditionOperator,
            value: String(item.value ?? ""),
          }))
      : [];

  if (Array.isArray(raw.groups) && raw.groups.length > 0) {
    return {
      version: 2,
      logic: raw.logic === "OR" ? "OR" : "AND",
      groups: raw.groups
        .filter(
          (item): item is Record<string, unknown> =>
            typeof item === "object" && item !== null && !Array.isArray(item),
        )
        .map((item) => ({
          logic: item.logic === "OR" ? "OR" as const : "AND" as const,
          rules: normalizeRules(item.rules),
        })),
    };
  }

  return {
    version: 2,
    logic: raw.logic === "OR" ? "OR" : "AND",
    groups: [{ logic: raw.logic === "OR" ? "OR" : "AND", rules: normalizeRules(raw.rules) }],
  };
}

function legacyProductId(id: string) {
  return id.replace(/^gid:\/\/shopify\/Product\//, "");
}

function legacyCollectionId(id: string) {
  return id.replace(/^gid:\/\/shopify\/Collection\//, "");
}

function formatMoney(
  value: string | number | null | undefined,
  currencyCode: string | null,
) {
  const amount = Number(value ?? 0);

  if (!Number.isFinite(amount)) return "—";

  if (!currencyCode) {
    return new Intl.NumberFormat(undefined, {
      maximumFractionDigits: 2,
    }).format(amount);
  }

  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currencyCode,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currencyCode} ${amount.toLocaleString()}`;
  }
}

function formatReward(rule: Rule, currency: string | null) {
  if (rule.rewardType === "PERCENTAGE") {
    return `${rule.percentage ?? "0"}% cashback`;
  }

  return `${formatMoney(rule.fixedAmount, currency)} fixed credit`;
}

function humanize(value: string) {
  return value
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatTrigger(value: string) {
  return value === "ORDER_FULFILLED" ? "Order fulfilled" : humanize(value);
}

function shortDate(value: string, timeZone: string) {
  return formatShopDate(value, timeZone);
}
function conditionSummary(conditions: ConditionGroup) {
  const populated = conditions.groups.filter((group) => group.rules.length > 0);
  if (populated.length === 0) return "No additional conditions";
  const count = populated.reduce((sum, group) => sum + group.rules.length, 0);
  return `${count} condition${count === 1 ? "" : "s"} in ${populated.length} group${populated.length === 1 ? "" : "s"} · Match ${conditions.logic === "AND" ? "all groups" : "any group"}`;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  const [rules, shopMetadata] = await Promise.all([
    db.automationRule.findMany({
      where: { shop },
      orderBy: [
        { archivedAt: "asc" },
        { priority: "asc" },
        { createdAt: "asc" },
      ],
    }),

    getShopMetadata(shop, () =>
      admin.graphql(`#graphql
        query CreditFlowAutomationShop {
          shop {
            name
            currencyCode
            ianaTimezone
          }
        }
      `),
    ),
  ]);

  return {
    storeName: shopMetadata.storeName,
    currencyCode: shopMetadata.currencyCode,
    timeZone: shopMetadata.timezone,

    rules: rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      description: rule.description,
      enabled: rule.enabled,
      trigger: rule.trigger,
      priority: rule.priority,
      rewardType: rule.rewardType,
      rewardBase: rule.rewardBase,
      percentage: rule.percentage?.toString() ?? null,
      fixedAmount: rule.fixedAmount?.toString() ?? null,
      minimumOrderValue:
        rule.minimumOrderValue?.toString() ?? null,
      maximumReward:
        rule.maximumReward?.toString() ?? null,
      productMode: rule.productMode,
      productIds: (() => {
        try {
          const parsed = JSON.parse(rule.productIds || "[]");
          return Array.isArray(parsed) ? parsed.map(String) : [];
        } catch {
          return [];
        }
      })(),
      collectionMode: rule.collectionMode,
      collectionIds: (() => {
        try {
          const parsed = JSON.parse(rule.collectionIds || "[]");
          return Array.isArray(parsed) ? parsed.map(String) : [];
        } catch {
          return [];
        }
      })(),
      startsOn: rule.startsOn,
      endsOn: rule.endsOn,
      scheduleTimeZone: rule.scheduleTimeZone || shopMetadata.timezone,
      conditions: normalizeConditions(rule.conditions),
      requirePrepaid: rule.requirePrepaid,
      expiryDays: rule.expiryDays,
      notifyCustomer: rule.notifyCustomer,
      createdAt: rule.createdAt.toISOString(),
      archivedAt:
        (rule as typeof rule & { archivedAt?: Date | null })
          .archivedAt?.toISOString() ?? null,
    })),
  };
};

export default function AutomationsPage() {
  const data = useLoaderData<typeof loader>();
  const fetcher = useFetcher<ActionResponse>();
  const productsFetcher = useFetcher<ProductCatalogResponse>();
  const collectionsFetcher = useFetcher<CollectionCatalogResponse>();
  const { revalidate } = useRevalidator();

  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [detailsRuleId, setDetailsRuleId] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [showWidgetNextStep, setShowWidgetNextStep] = useState(false);
  const [builderError, setBuilderError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<BuilderFieldErrors>({});
  const [focusFieldId, setFocusFieldId] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmationDialog | null>(null);
  const [sampleOrderSubtotal, setSampleOrderSubtotal] = useState("25000");
  const [sampleEligibleSubtotal, setSampleEligibleSubtotal] = useState("10000");
  const [step, setStep] = useState(1);
  const [form, setForm] = useState<FormState>(() =>
    initialForm(data.timeZone, nextRulePriority(data.rules)),
  );
  const [filter, setFilter] = useState<Filter>("ALL");
  const [search, setSearch] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [selectedProducts, setSelectedProducts] = useState<ProductOption[]>([]);
  const [activeProductQuery, setActiveProductQuery] = useState("");
  const [productNextCursor, setProductNextCursor] = useState<string | null>(null);
  const [hasMoreProducts, setHasMoreProducts] = useState(false);
  const [productError, setProductError] = useState<string | null>(null);
  const [collectionSearch, setCollectionSearch] = useState("");
  const [collections, setCollections] = useState<CollectionOption[]>([]);
  const [selectedCollections, setSelectedCollections] = useState<CollectionOption[]>([]);
  const [activeCollectionQuery, setActiveCollectionQuery] = useState("");
  const [collectionNextCursor, setCollectionNextCursor] = useState<string | null>(null);
  const [hasMoreCollections, setHasMoreCollections] = useState(false);
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [draggingRuleId, setDraggingRuleId] = useState<string | null>(null);
  const [dragOverRuleId, setDragOverRuleId] = useState<string | null>(null);
  const pendingActionResponseRef = useRef(false);

  const busy = fetcher.state !== "idle";
  const productsBusy = productsFetcher.state !== "idle";
  const collectionsBusy = collectionsFetcher.state !== "idle";

  useEffect(() => {
    if (!builderOpen || !focusFieldId) return;
    const target = document.getElementById(focusFieldId);
    if (target instanceof HTMLElement) {
      const parentDetails = target.closest("details");
      if (parentDetails instanceof HTMLDetailsElement) parentDetails.open = true;
      target.scrollIntoView({ block: "center", behavior: "smooth" });
      target.focus({ preventScroll: true });
    }
    setFocusFieldId(null);
  }, [builderOpen, focusFieldId, step]);

  useEffect(() => {
    const result = productsFetcher.data;
    if (!result) return;

    if (result.error) {
      setProductError(result.error);
      setHasMoreProducts(false);
      return;
    }

    setProductError(null);
    const incoming = result.products ?? [];

    setProducts((current) => {
      const combined = result.after
        ? [...current, ...incoming]
        : incoming;
      const unique = new Map<string, ProductOption>();
      for (const product of combined) {
        unique.set(product.id, product);
      }
      return Array.from(unique.values());
    });

    if (result.selectedProducts) {
      setSelectedProducts(result.selectedProducts);
    }

    setProductNextCursor(result.pageInfo?.endCursor ?? null);
    setHasMoreProducts(Boolean(result.pageInfo?.hasNextPage));
  }, [productsFetcher.data]);

  useEffect(() => {
    const result = collectionsFetcher.data;
    if (!result) return;
    if (result.error) {
      setCollectionError(result.error);
      setHasMoreCollections(false);
      return;
    }
    setCollectionError(null);
    setCollections((current) => {
      const combined = result.after ? [...current, ...(result.collections ?? [])] : (result.collections ?? []);
      const unique = new Map<string, CollectionOption>();
      for (const collection of combined) unique.set(collection.id, collection);
      return Array.from(unique.values());
    });
    if (result.selectedCollections) setSelectedCollections(result.selectedCollections);
    setCollectionNextCursor(result.pageInfo?.endCursor ?? null);
    setHasMoreCollections(Boolean(result.pageInfo?.hasNextPage));
  }, [collectionsFetcher.data]);

  const activeRules = data.rules.filter(
    (rule) => !rule.archivedAt && rule.enabled,
  );

  const pausedRules = data.rules.filter(
    (rule) => !rule.archivedAt && !rule.enabled,
  );

  const pickerProducts = useMemo(() => {
    const unique = new Map<string, ProductOption>();
    for (const product of [...selectedProducts, ...products]) {
      unique.set(product.id, product);
    }
    return Array.from(unique.values());
  }, [selectedProducts, products]);

  const pickerCollections = useMemo(() => {
    const unique = new Map<string, CollectionOption>();
    for (const collection of [...selectedCollections, ...collections]) unique.set(collection.id, collection);
    return Array.from(unique.values());
  }, [selectedCollections, collections]);

  const filteredRules = useMemo(() => {
    const query = search.trim().toLowerCase();

    return data.rules.filter((rule) => {
      const matchesStatus =
        filter === "ALL" ||
        (filter === "ACTIVE" &&
          !rule.archivedAt &&
          rule.enabled) ||
        (filter === "PAUSED" &&
          !rule.archivedAt &&
          !rule.enabled) ||
        (filter === "ARCHIVED" && Boolean(rule.archivedAt));

      const matchesSearch =
        !query ||
        [
          rule.name,
          rule.description ?? "",
          rule.trigger,
          rule.rewardType,
        ]
          .join(" ")
          .toLowerCase()
          .includes(query);

      return matchesStatus && matchesSearch;
    });
  }, [data.rules, filter, search]);

  const reorderableRules = useMemo(
    () => data.rules.filter((rule) => !rule.archivedAt),
    [data.rules],
  );
  const canReorderRules =
    filter === "ALL" && search.trim() === "" && reorderableRules.length > 1;
  const priorityPositionByRuleId = new Map(
    reorderableRules.map((rule, index) => [rule.id, index + 1]),
  );

  useEffect(() => {
    // Fetchers retain their last response after an action completes. Only
    // consume a response when this page has explicitly submitted a new action;
    // loader revalidation must never reset an edit dialog.
    if (
      fetcher.state !== "idle" ||
      !pendingActionResponseRef.current
    ) {
      return;
    }

    pendingActionResponseRef.current = false;
    const result = fetcher.data;

    if (!result) return;

    if (result.error) {
      const message = result.error;
      if (builderOpen) {
        const normalized = message.toLowerCase();
        if (normalized.includes("name is required")) {
          setStep(1);
          setFieldErrors((current) => ({ ...current, name: "Please enter a reward program name." }));
          setFocusFieldId("cf-name");
        } else if (normalized.includes("percentage") || normalized.includes("fixedamount") || normalized.includes("fixed amount")) {
          setStep(3);
          setFieldErrors((current) => ({ ...current, rewardValue: message }));
          setFocusFieldId("cf-value");
        } else if (normalized.includes("maximumreward") || normalized.includes("maximum reward")) {
          setStep(3);
          setFieldErrors((current) => ({ ...current, maximumReward: message }));
          setFocusFieldId("cf-cap");
        }
        setBuilderError(message);
      } else {
        setNotice({ type: "error", message });
      }
      return;
    }

    if (result.success) {
      const messages: Record<string, string> = {
        create: "Reward saved as paused. Review it, then activate it when ready.",
        update: "Reward updated. Changes apply to future order evaluations.",
        reorder: "Reward priority updated. Future evaluations will follow this order.",
        toggle: "Reward status updated.",
        duplicate: "A paused copy of the reward was created.",
        archive: "Reward archived.",
        restore: "Reward restored as paused.",
      };

      setBuilderError(null);
      setFieldErrors({});
      setFocusFieldId(null);
      setShowWidgetNextStep(result.operation === "create");
      setNotice({
        type: "success",
        message: result.operation === "delete"
          ? `Reward permanently deleted. ${result.preservedGrantCount ?? 0} historical grant(s) and their financial records were retained.`
          : messages[result.operation ?? ""] ||
            "Reward updated successfully.",
      });

      if (
        result.operation === "create" ||
        result.operation === "update"
      ) {
        setBuilderOpen(false);
        setEditingRuleId(null);
        setForm(initialForm(data.timeZone, nextRulePriority(data.rules)));
        setStep(1);
      }

      revalidate();
    }
  }, [builderOpen, data.rules, data.timeZone, fetcher.data, fetcher.state, revalidate]);

  function moveRule(ruleId: string, offset: -1 | 1) {
    if (!canReorderRules || busy) return;
    const orderedIds = reorderableRules.map((rule) => rule.id);
    const currentIndex = orderedIds.indexOf(ruleId);
    const targetIndex = currentIndex + offset;
    if (
      currentIndex < 0 ||
      targetIndex < 0 ||
      targetIndex >= orderedIds.length
    ) return;

    const [movedId] = orderedIds.splice(currentIndex, 1);
    orderedIds.splice(targetIndex, 0, movedId);
    setDraggingRuleId(null);
    setDragOverRuleId(null);
    sendOperation({ operation: "reorder", ruleIds: orderedIds });
  }

  function handleRuleDragStart(event: DragEvent<HTMLButtonElement>, ruleId: string) {
    if (!canReorderRules || busy) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", ruleId);
    setDraggingRuleId(ruleId);
  }

  function handleRuleDrop(event: DragEvent<HTMLTableRowElement>, targetRuleId: string) {
    event.preventDefault();
    const sourceRuleId =
      draggingRuleId || event.dataTransfer.getData("text/plain");
    setDraggingRuleId(null);
    setDragOverRuleId(null);
    if (!canReorderRules || busy || !sourceRuleId || sourceRuleId === targetRuleId) {
      return;
    }

    const orderedIds = reorderableRules.map((rule) => rule.id);
    const sourceIndex = orderedIds.indexOf(sourceRuleId);
    const targetIndex = orderedIds.indexOf(targetRuleId);
    if (sourceIndex < 0 || targetIndex < 0) return;

    const [movedId] = orderedIds.splice(sourceIndex, 1);
    orderedIds.splice(targetIndex, 0, movedId);
    sendOperation({ operation: "reorder", ruleIds: orderedIds });
  }

  function sendOperation(payload: Record<string, unknown>) {
    if (fetcher.state !== "idle") return;
    setNotice(null);
    setBuilderError(null);
    setShowWidgetNextStep(false);
    pendingActionResponseRef.current = true;

    fetcher.submit(JSON.stringify(payload), {
      method: "POST",
      action: "/api/automations",
      encType: "application/json",
      // The success effect below explicitly revalidates once. Do not also
      // trigger React Router's automatic loader revalidation for this action.
      defaultShouldRevalidate: false,
    });
  }

  function loadProductCatalog(
    query = productSearch,
    selectedProductIds: string[] = [],
  ) {
    const normalizedQuery = query.trim();
    const params = new URLSearchParams();

    if (normalizedQuery) params.set("q", normalizedQuery);
    if (selectedProductIds.length > 0) {
      params.set("selected", selectedProductIds.join(","));
      setSelectedProducts([]);
    }

    setActiveProductQuery(normalizedQuery);
    setProducts([]);
    setProductNextCursor(null);
    setHasMoreProducts(false);
    setProductError(null);

    const suffix = params.toString();
    productsFetcher.load(
      suffix
        ? `/api/products?${suffix}`
        : "/api/products",
    );
  }

  function loadMoreProducts() {
    if (
      productsBusy ||
      !hasMoreProducts ||
      !productNextCursor
    ) {
      return;
    }

    const params = new URLSearchParams({ after: productNextCursor });
    if (activeProductQuery) params.set("q", activeProductQuery);

    productsFetcher.load(
      `/api/products?${params.toString()}`,
    );
  }

  function loadCollectionCatalog(query = collectionSearch, selectedIds: string[] = []) {
    const normalizedQuery = query.trim();
    const params = new URLSearchParams();
    if (normalizedQuery) params.set("q", normalizedQuery);
    if (selectedIds.length > 0) {
      params.set("selected", selectedIds.join(","));
      setSelectedCollections([]);
    }
    setActiveCollectionQuery(normalizedQuery);
    setCollections([]);
    setCollectionNextCursor(null);
    setHasMoreCollections(false);
    setCollectionError(null);
    collectionsFetcher.load(`/api/collections${params.size ? `?${params.toString()}` : ""}`);
  }

  function loadMoreCollections() {
    if (collectionsBusy || !hasMoreCollections || !collectionNextCursor) return;
    const params = new URLSearchParams({ after: collectionNextCursor });
    if (activeCollectionQuery) params.set("q", activeCollectionQuery);
    collectionsFetcher.load(`/api/collections?${params.toString()}`);
  }

  function clearFieldError(field: BuilderField) {
    setFieldErrors((current) => {
      if (!(field in current)) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
    setBuilderError(null);
  }

  function clearBuilderValidation() {
    setBuilderError(null);
    setFieldErrors({});
  }

  function openCreate() {
    clearBuilderValidation();
    setFocusFieldId(null);
    setDetailsRuleId(null);
    setSelectedTemplateId(null);
    setShowWidgetNextStep(false);
    setConfirmation(null);
    setSampleOrderSubtotal("25000");
    setSampleEligibleSubtotal("10000");
    setSelectedProducts([]);
    setSelectedCollections([]);
    setForm(initialForm(data.timeZone, nextRulePriority(data.rules)));
    setEditingRuleId(null);
    setStep(1);
    setNotice(null);
    setProductSearch("");
    setBuilderOpen(true);
  }

  function openEdit(rule: Rule) {
    clearBuilderValidation();
    setFocusFieldId(null);
    setDetailsRuleId(null);
    setSelectedTemplateId(null);
    setSampleOrderSubtotal("25000");
    setSampleEligibleSubtotal("10000");
    if (rule.productMode !== "ALL") {
      setProductSearch("");
      loadProductCatalog("", rule.productIds);
    } else {
      setSelectedProducts([]);
    }
    if (rule.collectionMode !== "ALL") {
      setCollectionSearch("");
      loadCollectionCatalog("", rule.collectionIds);
    } else {
      setSelectedCollections([]);
    }

    setForm({
      name: rule.name,
      description: rule.description ?? "",
      rewardType: rule.rewardType as FormState["rewardType"],
      percentage: rule.percentage ?? "2",
      fixedAmount: rule.fixedAmount ?? "100",
      rewardBase: rule.rewardBase as FormState["rewardBase"],
      minimumOrderValue: rule.minimumOrderValue ?? "",
      maximumReward: rule.maximumReward ?? "",
      productMode: rule.productMode as FormState["productMode"],
      productIds: rule.productIds,
      collectionMode: rule.collectionMode as FormState["collectionMode"],
      collectionIds: rule.collectionIds,
      startsOn: rule.startsOn ?? "",
      endsOn: rule.endsOn ?? "",
      scheduleTimeZone: rule.scheduleTimeZone || data.timeZone,
      conditions: normalizeConditions(rule.conditions),
      requirePrepaid: rule.requirePrepaid,
      expiryDays: rule.expiryDays?.toString() ?? "",
      expiryDaysCustom: rule.expiryDays != null && !PRESET_EXPIRY_DAYS.includes(rule.expiryDays.toString()),
      notifyCustomer: rule.notifyCustomer,
      priority: String(rule.priority),
    });

    setEditingRuleId(rule.id);
    setStep(1);
    setNotice(null);
    setProductSearch("");
    setCollectionSearch("");
    setBuilderOpen(true);
  }

  function closeBuilder() {
    if (busy) return;

    setBuilderError(null);
    setFieldErrors({});
    setFocusFieldId(null);
    setBuilderOpen(false);
    setSelectedTemplateId(null);
    setEditingRuleId(null);
    setStep(1);
  }

  function updateCondition(
    groupIndex: number,
    conditionIndex: number,
    patch: Partial<RuleCondition>,
  ) {
    clearFieldError("conditions");
    setForm((current) => ({
      ...current,
      conditions: {
        ...current.conditions,
        groups: current.conditions.groups.map((group, currentGroupIndex) =>
          currentGroupIndex === groupIndex
            ? {
                ...group,
                rules: group.rules.map((condition, currentConditionIndex) =>
                  currentConditionIndex === conditionIndex
                    ? { ...condition, ...patch }
                    : condition,
                ),
              }
            : group,
        ),
      },
    }));
  }

  function changeConditionField(
    groupIndex: number,
    conditionIndex: number,
    field: ConditionField,
  ) {
    updateCondition(groupIndex, conditionIndex, {
      field,
      operator: defaultOperator(field),
      value: defaultValue(field),
    });
  }

  function addCondition(groupIndex: number) {
    clearFieldError("conditions");
    const totalConditions = form.conditions.groups.reduce(
      (sum, group) => sum + group.rules.length,
      0,
    );
    if (totalConditions >= 20) {
      setBuilderError("A maximum of 20 conditions is supported per reward.");
      return;
    }

    setForm((current) => ({
      ...current,
      conditions: {
        ...current.conditions,
        groups: current.conditions.groups.map((group, index) =>
          index === groupIndex
            ? {
                ...group,
                rules: [...group.rules, {
                  field: "ORDER_SUBTOTAL",
                  operator: "GREATER_THAN_OR_EQUAL",
                  value: "5000",
                }],
              }
            : group,
        ),
      },
    }));
  }

  function addConditionGroup() {
    clearFieldError("conditions");
    if (form.conditions.groups.length >= 10) {
      setBuilderError("A maximum of 10 condition groups is supported.");
      return;
    }
    setForm((current) => ({
      ...current,
      conditions: {
        ...current.conditions,
        groups: [...current.conditions.groups, { logic: "AND", rules: [] }],
      },
    }));
  }

  function removeConditionGroup(groupIndex: number) {
    clearFieldError("conditions");
    setForm((current) => ({
      ...current,
      conditions: {
        ...current.conditions,
        groups: current.conditions.groups.length === 1
          ? [{ logic: "AND", rules: [] }]
          : current.conditions.groups.filter((_, index) => index !== groupIndex),
      },
    }));
  }

  function removeCondition(groupIndex: number, conditionIndex: number) {
    clearFieldError("conditions");
    setForm((current) => ({
      ...current,
      conditions: {
        ...current.conditions,
        groups: current.conditions.groups.map((group, index) =>
          index === groupIndex
            ? { ...group, rules: group.rules.filter((_, ruleIndex) => ruleIndex !== conditionIndex) }
            : group,
        ),
      },
    }));
  }

  function setConditionGroupLogic(groupIndex: number, logic: "AND" | "OR") {
    setForm((current) => ({
      ...current,
      conditions: {
        ...current.conditions,
        groups: current.conditions.groups.map((group, index) =>
          index === groupIndex ? { ...group, logic } : group,
        ),
      },
    }));
  }

  function applyTemplate(templateId: string) {
    clearBuilderValidation();
    const template = getRewardRuleTemplate(templateId) as FormState | null;
    if (!template) return;
    setForm({ ...template, scheduleTimeZone: data.timeZone });
    setSelectedTemplateId(templateId);
    setSelectedProducts([]);
    setSelectedCollections([]);
    setEditingRuleId(null);
    setStep(1);
    setNotice(null);
    if (template.productMode !== "ALL") loadProductCatalog("");
  }

  function applyScratchTemplate() {
    clearBuilderValidation();
    setSelectedTemplateId("scratch");
    setForm(initialForm(data.timeZone, nextRulePriority(data.rules)));
    setSelectedProducts([]);
    setSelectedCollections([]);
    setNotice(null);
  }

  function toggleProduct(productId: string, checked: boolean) {
    if (
      checked &&
      !form.productIds.includes(productId) &&
      form.productIds.length >= MAX_SELECTED_PRODUCTS
    ) {
      setBuilderError(`A maximum of ${MAX_SELECTED_PRODUCTS} products can be selected per reward.`);
      return;
    }

    const product = pickerProducts.find(
      (item) => legacyProductId(item.id) === productId,
    );

    setForm((current) => ({
      ...current,
      productIds: checked
        ? Array.from(new Set([...current.productIds, productId]))
        : current.productIds.filter((id) => id !== productId),
    }));

    if (checked && product) {
      setSelectedProducts((current) =>
        current.some((item) => item.id === product.id)
          ? current
          : [...current, product],
      );
    } else if (!checked) {
      setSelectedProducts((current) =>
        current.filter((item) => legacyProductId(item.id) !== productId),
      );
    }
  }

  function toggleCollection(collectionId: string, checked: boolean) {
    if (checked && !form.collectionIds.includes(collectionId) && form.collectionIds.length >= 50) {
      setBuilderError("A maximum of 50 collections can be selected per reward.");
      return;
    }
    const collection = pickerCollections.find((item) => legacyCollectionId(item.id) === collectionId);
    setForm((current) => ({
      ...current,
      collectionIds: checked
        ? Array.from(new Set([...current.collectionIds, collectionId]))
        : current.collectionIds.filter((id) => id !== collectionId),
    }));
    if (checked && collection) {
      setSelectedCollections((current) => current.some((item) => item.id === collection.id) ? current : [...current, collection]);
    } else if (!checked) {
      setSelectedCollections((current) => current.filter((item) => legacyCollectionId(item.id) !== collectionId));
    }
  }

  function validateStepOne() {
    if (!form.name.trim()) {
      setFieldErrors((current) => ({
        ...current,
        name: "Please enter a reward program name.",
      }));
      setBuilderError(null);
      setFocusFieldId("cf-name");
      return false;
    }
    clearFieldError("name");
    return true;
  }

  function validateStepTwo() {
    const errors: BuilderFieldErrors = {};
    if (form.minimumOrderValue && (!Number.isFinite(Number(form.minimumOrderValue)) || Number(form.minimumOrderValue) < 0)) {
      errors.minimumOrderValue = "Enter a valid minimum order value.";
    }
    if (form.productMode === "INCLUDE" && form.productIds.length === 0) {
      errors.productIds = "Select at least one product, or choose All products.";
    }
    if (form.collectionMode === "INCLUDE" && form.collectionIds.length === 0) {
      errors.collectionIds = "Select at least one collection, or choose All collections.";
    }
    if (form.conditions.groups.length > 1 && form.conditions.groups.some((group) => group.rules.length === 0)) {
      errors.conditions = "Add a condition to each group or remove the empty group.";
    } else if (form.conditions.groups.some((group) => group.rules.some((condition) => !condition.value.trim()))) {
      errors.conditions = "Complete every condition or remove the empty condition.";
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors((current) => ({ ...current, ...errors }));
      setBuilderError(null);
      const firstField = Object.keys(errors)[0] as BuilderField;
      const fieldId: Record<BuilderField, string> = {
        name: "cf-name", minimumOrderValue: "cf-minimum", productIds: "cf-product-mode",
        collectionIds: "cf-collection-mode", conditions: "cf-conditions-heading",
        rewardValue: "cf-value", maximumReward: "cf-cap", startsOn: "cf-starts-on",
        endsOn: "cf-ends-on", priority: "cf-priority", expiryDays: "cf-expiry-custom",
      };
      setFocusFieldId(fieldId[firstField]);
      return false;
    }

    setFieldErrors((current) => {
      const next = { ...current };
      delete next.minimumOrderValue;
      delete next.productIds;
      delete next.collectionIds;
      delete next.conditions;
      return next;
    });
    setBuilderError(null);
    return true;
  }

  function validateStepThree() {
    const errors: BuilderFieldErrors = {};
    if (form.rewardType === "PERCENTAGE") {
      const value = Number(form.percentage);
      if (!Number.isFinite(value) || value <= 0 || value > 100) {
        errors.rewardValue = "Enter a cashback percentage greater than 0 and no more than 100.";
      }
    } else {
      const value = Number(form.fixedAmount);
      if (!Number.isFinite(value) || value <= 0) {
        errors.rewardValue = "Enter a fixed credit amount greater than zero.";
      }
    }
    if (form.maximumReward && (!Number.isFinite(Number(form.maximumReward)) || Number(form.maximumReward) <= 0)) {
      errors.maximumReward = "Maximum reward must be greater than zero.";
    }
    if (form.expiryDaysCustom && (!Number.isInteger(Number(form.expiryDays)) || Number(form.expiryDays) < 1 || Number(form.expiryDays) > 3650)) {
      errors.expiryDays = "Enter a whole number of days from 1 to 3650.";
    }
    if (form.startsOn && form.endsOn && form.startsOn > form.endsOn) {
      errors.endsOn = "The end date must be on or after the start date.";
    }
    if (!Number.isInteger(Number(form.priority)) || Number(form.priority) < 0 || Number(form.priority) > 100000) {
      errors.priority = "Priority must be between 0 and 100000.";
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors((current) => ({ ...current, ...errors }));
      setBuilderError(null);
      const firstField = Object.keys(errors)[0] as BuilderField;
      const fieldId: Record<BuilderField, string> = {
        name: "cf-name", minimumOrderValue: "cf-minimum", productIds: "cf-product-mode",
        collectionIds: "cf-collection-mode", conditions: "cf-conditions-heading",
        rewardValue: "cf-value", maximumReward: "cf-cap", startsOn: "cf-starts-on",
        endsOn: "cf-ends-on", priority: "cf-priority", expiryDays: "cf-expiry-custom",
      };
      setFocusFieldId(fieldId[firstField]);
      return false;
    }

    setFieldErrors((current) => {
      const next = { ...current };
      delete next.rewardValue;
      delete next.maximumReward;
      delete next.startsOn;
      delete next.endsOn;
      delete next.priority;
      delete next.expiryDays;
      return next;
    });
    setBuilderError(null);
    return true;
  }

  function navigateToStep(targetStep: number) {
    if (busy || targetStep < 1 || targetStep > 3) return;
    if (targetStep <= step) {
      clearBuilderValidation();
      setStep(targetStep);
      return;
    }
    if (!validateStepOne()) return;
    if (targetStep >= 3 && !validateStepTwo()) return;
    clearBuilderValidation();
    setStep(targetStep);
  }

  function saveRule() {
    if (busy || !validateStepThree()) return;

    sendOperation({
      operation: editingRuleId ? "update" : "create",
      ...(editingRuleId ? { ruleId: editingRuleId } : {}),
      name: form.name.trim(),
      description: form.description.trim(),
      trigger: "ORDER_FULFILLED",
      rewardType: form.rewardType,
      rewardBase: form.rewardBase,
      percentage:
        form.rewardType === "PERCENTAGE"
          ? form.percentage
          : null,
      fixedAmount:
        form.rewardType === "FIXED"
          ? form.fixedAmount
          : null,
      minimumOrderValue: form.minimumOrderValue || null,
      maximumReward: form.maximumReward || null,
      productMode: form.productMode,
      productIds: form.productIds,
      collectionMode: form.collectionMode,
      collectionIds: form.collectionIds,
      startsOn: form.startsOn || null,
      endsOn: form.endsOn || null,
      conditions: form.conditions,
      requirePrepaid: form.requirePrepaid,
      expiryDays: form.expiryDays || null,
      notifyCustomer: form.notifyCustomer,
      priority: Number(form.priority),
    });
  }

  function duplicateRule(rule: Rule) {
    sendOperation({
      operation: "duplicate",
      ruleId: rule.id,
    });
  }

  function archiveRule(rule: Rule) {
    setConfirmation({
      title: "Archive this reward?",
      message: `"${rule.name}" will stop being evaluated for new orders. Existing Shopify Store Credit, historical grants, transaction references and refund records will remain unchanged.`,
      confirmLabel: "Archive reward",
      tone: "default",
      payload: { operation: "archive", ruleId: rule.id },
    });
  }

  function restoreRule(rule: Rule) {
    sendOperation({
      operation: "restore",
      ruleId: rule.id,
    });
  }

  function deleteRule(rule: Rule) {
    setConfirmation({
      title: "Delete this reward permanently?",
      message: `"${rule.name}" will be removed from the rewards list and its rule definition will be deleted. Shopify Store Credit balances, issued grant records, transaction references, refund reversals and financial history will be retained. This cannot be undone.`,
      confirmLabel: "Delete permanently",
      tone: "danger",
      payload: { operation: "delete", ruleId: rule.id },
    });
  }

  function toggleRule(rule: Rule) {
    const willActivate = !rule.enabled;
    setConfirmation({
      title: willActivate ? "Activate this reward?" : "Pause this reward?",
      message: willActivate
        ? `"${rule.name}" will start evaluating eligible fulfilled orders. A matching order may receive Shopify Native Store Credit. Activate only after reviewing the reward settings.`
        : `"${rule.name}" will stop evaluating new orders. Store Credit already issued to customers and its transaction history will not be removed.`,
      confirmLabel: willActivate ? "Activate reward" : "Pause reward",
      tone: "default",
      payload: { operation: "toggle", ruleId: rule.id, enabled: willActivate },
    });
  }

  function confirmPendingAction() {
    if (!confirmation || busy) return;
    const payload = confirmation.payload;
    setConfirmation(null);
    sendOperation(payload);
  }

  const liveConditionGroups = form.conditions.groups
    .filter((group) => group.rules.length > 0)
    .map((group) => {
      const rules = group.rules.map((condition) => {
        const fieldLabel = CONDITION_FIELDS.find((field) => field.value === condition.field)?.label ?? "Condition";
        const value = condition.field === "ORDER_SUBTOTAL"
          ? formatMoney(condition.value, data.currencyCode)
          : condition.field === "PAYMENT_STATUS"
            ? humanize(condition.value)
            : condition.value;
        return `${fieldLabel} ${humanize(condition.operator).toLowerCase()} ${value}`;
      });
      return rules.join(group.logic === "AND" ? " and " : " or ");
    });
  const liveConditionText = liveConditionGroups.length > 0
    ? liveConditionGroups
        .map((group) => liveConditionGroups.length > 1 ? `(${group})` : group)
        .join(form.conditions.logic === "AND" ? " and " : " or ")
    : "";
  const liveProductText = form.productMode === "ALL"
    ? "any product"
    : `${form.productMode === "INCLUDE" ? "selected products only" : "all except selected products"} (${form.productIds.length} selected)`;
  const liveCollectionText = form.collectionMode === "ALL"
    ? "any collection"
    : `${form.collectionMode === "INCLUDE" ? "selected collections only" : "all except selected collections"} (${form.collectionIds.length} selected)`;
  const liveBaseText = form.rewardBase === "ORDER_SUBTOTAL"
    ? "the order subtotal"
    : "eligible product value";
  const liveRewardText = form.rewardType === "PERCENTAGE"
    ? `${form.percentage || "0"}% of ${liveBaseText}`
    : `${formatMoney(form.fixedAmount, data.currencyCode)} fixed credit`;
  const reviewEligibilityText = [
    liveConditionText ? `Conditions: ${liveConditionText} (match ${form.conditions.logic === "AND" ? "all groups" : "any group"})` : "No additional order conditions",
    `Products: ${liveProductText}`,
    `Collections: ${liveCollectionText}`,
    form.minimumOrderValue ? `Minimum order: ${formatMoney(form.minimumOrderValue, data.currencyCode)}` : "",
    form.requirePrepaid ? "Prepaid orders only" : "",
  ].filter(Boolean).join(" · ");
  const reviewScheduleText = form.startsOn || form.endsOn
    ? `${form.startsOn || "No start date"} – ${form.endsOn || "No end date"} · ${form.scheduleTimeZone || data.timeZone}`
    : "No schedule restrictions";
  const editingRule = data.rules.find((rule) => rule.id === editingRuleId) ?? null;
  const reviewStatusBadge = editingRuleId
    ? (editingRule?.enabled ? "Currently active" : "Currently paused")
    : "Starts paused";
  
  // The sample preview reuses the backend integer-minor-unit calculator.
  // Targeted/eligible-item rewards ask the merchant for an estimated eligible
  // subtotal; the UI never guesses which catalogue items are in a hypothetical order.
  const previewUsesEligibleItems = form.rewardBase === "ELIGIBLE_ITEMS";
  const previewOrderIsValid = /^\d+(?:\.\d+)?$/.test(sampleOrderSubtotal.trim())
    && Number(sampleOrderSubtotal) > 0;
  const previewEligibleIsValid = !previewUsesEligibleItems || (
    /^\d+(?:\.\d+)?$/.test(sampleEligibleSubtotal.trim())
    && Number(sampleEligibleSubtotal) > 0
    && Number(sampleEligibleSubtotal) <= Number(sampleOrderSubtotal)
  );
  const previewInputIsValid = previewOrderIsValid && previewEligibleIsValid;
  const previewEligibleValue = previewUsesEligibleItems ? sampleEligibleSubtotal : sampleOrderSubtotal;
  const previewCalculation = (() => {
    if (!previewInputIsValid) return null;
    try {
      return calculateReward({
        orderSubtotal: sampleOrderSubtotal.trim(),
        eligibleSubtotal: previewEligibleValue.trim(),
        currencyCode: data.currencyCode || "INR",
        paymentStatus: "PREPAID",
        rule: {
          enabled: true,
          requirePrepaid: form.requirePrepaid,
          minimumOrderValue: form.minimumOrderValue || null,
          rewardBase: form.rewardBase,
          rewardType: form.rewardType,
          percentage: form.percentage,
          fixedAmount: form.fixedAmount,
          maximumReward: form.maximumReward || null,
        },
      });
    } catch {
      return null;
    }
  })();
  const previewReward = previewCalculation?.eligible ? Number(previewCalculation.amount) : 0;
  const previewBasisLabel = previewUsesEligibleItems ? "estimated eligible product value" : "order subtotal";
  const previewResultText = !previewInputIsValid
    ? previewUsesEligibleItems && previewOrderIsValid
      ? "Eligible product value must be greater than zero and no higher than the example order value."
      : "Enter a valid example order value to calculate the reward."
    : previewCalculation?.eligible
      ? "Estimated credit for an otherwise qualifying order."
      : previewCalculation?.reason === "MINIMUM_ORDER_VALUE_NOT_MET"
        ? "This example order is below the reward minimum."
        : previewCalculation
          ? "This example amount does not produce a credit reward."
          : "Check the reward value and selected currency precision to calculate a preview.";
  const detailsRule = data.rules.find((rule) => rule.id === detailsRuleId) ?? null;

  return (
    <s-page heading="Rewards" inlineSize="large">
      <div className="cfa-page">
        <style>{`
          .cfa-page {
            --ink: #202a26;
            --muted: #78827b;
            --border: #e4e9e5;
            --green: #315b48;
            display: grid;
            gap: 19px;
            padding: 8px 0 36px;
            color: var(--ink);
          }

          .cfa-page *,
          .cfa-page *::before,
          .cfa-page *::after {
            box-sizing: border-box;
          }

          .cfa-page button,
          .cfa-page input,
          .cfa-page select,
          .cfa-page textarea {
            font: inherit;
          }

          .cfa-page button { cursor: pointer; }
          .cfa-page button:disabled { opacity: .55; cursor: not-allowed; }

          .cfa-head {
            display: flex;
            align-items: flex-end;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 15px;
          }

          .cfa-head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

          .cfa-kicker {
            color: #7b867e;
            font-size: 10px;
            font-weight: 650;
            letter-spacing: .07em;
            text-transform: uppercase;
          }

          .cfa-title {
            margin: 5px 0;
            font-size: clamp(22px, 2.4vw, 26px);
            line-height: 1.2;
            font-weight: 700;
            letter-spacing: -.6px;
          }

          .cfa-subtitle {
            margin: 0;
            color: var(--muted);
            font-size: 12px;
            line-height: 1.5;
          }

          .cfa-button {
            min-height: 35px;
            padding: 8px 12px;
            border: 1px solid #dce2dd;
            border-radius: 7px;
            background: #fff;
            color: #344039;
            font-size: 11px;
            font-weight: 630;
            transition: background .15s ease, border-color .15s ease;
          }

          .cfa-button:hover {
            background: #f6f8f6;
            border-color: #cbd5ce;
          }

          .cfa-button--primary {
            background: var(--ink);
            color: #fff;
            border-color: var(--ink);
          }

          .cfa-button--primary:hover {
            background: #35483d;
            border-color: #35483d;
            color: #fff;
          }

          .cfa-button--quiet {
            min-height: 28px;
            padding: 5px 8px;
            font-size: 10px;
          }

          .cfa-button--danger {
            color: #9b4639;
          }

          .cfa-stats {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 11px;
          }

          .cfa-stat {
            padding: 14px 16px;
            background: #fff;
            border: 1px solid var(--border);
            border-radius: 10px;
          }

          .cfa-stat-label {
            margin-bottom: 8px;
            color: var(--muted);
            font-size: 11px;
          }

          .cfa-stat-value {
            font-size: 23px;
            font-weight: 700;
            letter-spacing: -.5px;
            line-height: 1.2;
          }

          .cfa-stat-note {
            margin-top: 5px;
            color: #8b958d;
            font-size: 10px;
          }

          .cfa-info {
            display: flex;
            align-items: flex-start;
            gap: 9px;
            padding: 10px 12px;
            border: 1px solid #e4eae5;
            border-radius: 8px;
            background: #f8faf8;
            color: #637066;
            font-size: 10px;
            line-height: 1.55;
          }

          .cfa-info-mark {
            flex: 0 0 18px;
            width: 18px;
            height: 18px;
            display: grid;
            place-items: center;
            border-radius: 50%;
            background: #e8efe9;
            color: var(--green);
            font-weight: 700;
          }

          .cfa-tools {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 12px;
            flex-wrap: wrap;
          }

          .cfa-search {
            width: min(300px, 100%);
            min-height: 35px;
            padding: 8px 10px;
            border: 1px solid #dce2dd;
            border-radius: 7px;
            background: #fff;
            color: var(--ink);
            font-size: 11px;
          }

          .cfa-tabs {
            display: flex;
            gap: 3px;
            padding: 3px;
            border-radius: 8px;
            background: #f0f3f0;
          }

          .cfa-tab {
            min-height: 27px;
            padding: 5px 10px;
            border: 0;
            border-radius: 6px;
            background: transparent;
            color: #69736c;
            font-size: 10px;
            font-weight: 620;
          }

          .cfa-tab[aria-pressed="true"] {
            background: #fff;
            color: #25342b;
            box-shadow: 0 1px 3px #17251a12;
          }

          .cfa-list {
            overflow: hidden;
            background: #fff;
            border: 1px solid var(--border);
            border-radius: 10px;
          }

          .cfa-list-head {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 10px;
            padding: 14px 16px;
            border-bottom: 1px solid #edf0ed;
          }

          .cfa-list-title {
            font-size: 12px;
            font-weight: 680;
          }

          .cfa-muted {
            color: #89928b;
            font-size: 10px;
          }

          .cfa-table-wrap { overflow-x: auto; }

          .cfa-table {
            width: 100%;
            min-width: 930px;
            border-collapse: collapse;
            font-size: 11px;
          }

          .cfa-table th {
            padding: 10px 12px;
            border-bottom: 1px solid #edf0ed;
            background: #fafbfa;
            color: #879088;
            text-align: left;
            text-transform: uppercase;
            letter-spacing: .045em;
            font-size: 9px;
            font-weight: 680;
            white-space: nowrap;
          }

          .cfa-table td {
            padding: 12px;
            border-bottom: 1px solid #f0f2f0;
            vertical-align: middle;
          }

          .cfa-table tbody tr:last-child td { border-bottom: 0; }

          .cfa-rule-name {
            color: #29332d;
            font-size: 11px;
            font-weight: 680;
          }

          .cfa-rule-desc {
            max-width: 190px;
            margin-top: 3px;
            color: #8a938c;
            font-size: 9px;
            line-height: 1.4;
          }

          .cfa-status {
            display: inline-flex;
            align-items: center;
            padding: 4px 7px;
            border-radius: 20px;
            background: #edf5ef;
            color: #2e6848;
            font-size: 9px;
            font-weight: 650;
            white-space: nowrap;
          }

          .cfa-status--paused {
            background: #f0f2f0;
            color: #6e786f;
          }

          .cfa-status--archived {
            background: #f8eeee;
            color: #87534d;
          }

          .cfa-actions {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 5px;
          }

          .cfa-switch {
            width: 33px;
            height: 19px;
            padding: 2px;
            display: inline-flex;
            align-items: center;
            border: 0;
            border-radius: 20px;
            background: #cbd2cd;
          }

          .cfa-switch[aria-checked="true"] {
            justify-content: flex-end;
            background: var(--green);
          }

          .cfa-switch[aria-checked="false"] {
            justify-content: flex-start;
          }

          .cfa-switch span {
            width: 15px;
            height: 15px;
            border-radius: 50%;
            background: #fff;
            box-shadow: 0 1px 2px #0002;
          }

          .cfa-empty {
            padding: 42px 18px;
            text-align: center;
          }

          .cfa-empty-mark {
            width: 39px;
            height: 39px;
            display: grid;
            place-items: center;
            margin: 0 auto 11px;
            border-radius: 10px;
            background: #edf2ee;
            color: var(--green);
            font-size: 17px;
          }

          .cfa-empty-title {
            margin-bottom: 5px;
            font-size: 13px;
            font-weight: 700;
          }

          .cfa-empty-text {
            max-width: 390px;
            margin: 0 auto 14px;
            color: #7d8780;
            font-size: 10px;
            line-height: 1.55;
          }

          .cfa-notice {
            padding: 10px 12px;
            border-radius: 8px;
            font-size: 11px;
            line-height: 1.5;
          }

          .cfa-notice--success {
            border: 1px solid #d6e7d9;
            background: #f0f7f1;
            color: #286344;
          }

          .cfa-notice--error {
            border: 1px solid #efd8d3;
            background: #fff4f2;
            color: #984337;
          }

          /* Builder */

          .cfa-overlay {
            position: fixed;
            z-index: 1000;
            inset: 0;
            display: flex;
            justify-content: center;
            align-items: center;
            padding: 15px;
            background: #121b164d;
          }

          .cfa-modal {
            display: flex;
            flex-direction: column;
            width: min(700px, 100%);
            max-height: 92vh;
            overflow: hidden;
            border: 1px solid #e3e8e4;
            border-radius: 12px;
            background: #fff;
            box-shadow: 0 18px 60px #101b1425;
          }

          .cfa-modal-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 16px 19px;
            border-bottom: 1px solid #edf0ed;
          }

          .cfa-modal-title {
            font-size: 15px;
            font-weight: 700;
          }

          .cfa-modal-subtitle {
            margin-top: 3px;
            color: #808a82;
            font-size: 10px;
          }

          .cfa-close {
            width: 28px;
            height: 28px;
            border: 0;
            border-radius: 50%;
            background: #f0f2f0;
            color: #59635c;
            font-size: 18px;
          }

          .cfa-progress {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 8px;
            padding: 12px 19px 0;
          }

          .cfa-progress-item {
            display: flex;
            align-items: center;
            gap: 7px;
            min-width: 0;
            padding-bottom: 8px;
            border-bottom: 2px solid #e9ede9;
            color: #879088;
            font-size: 10px;
            font-weight: 620;
          }

          .cfa-progress-item--active {
            border-color: var(--green);
            color: var(--green);
          }

          .cfa-step-dot {
            flex: 0 0 19px;
            width: 19px;
            height: 19px;
            display: grid;
            place-items: center;
            border-radius: 50%;
            background: #eef1ee;
            font-size: 9px;
          }

          .cfa-progress-item--active .cfa-step-dot {
            background: var(--green);
            color: #fff;
          }

          .cfa-modal-body {
            overflow: auto;
            padding: 17px 19px 19px;
          }

          .cfa-step-heading {
            margin-bottom: 4px;
            font-size: 13px;
            font-weight: 700;
          }

          .cfa-step-help {
            margin-bottom: 15px;
            color: #7f8981;
            font-size: 10px;
            line-height: 1.5;
          }

          .cfa-form-grid {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 12px;
          }

          .cfa-field {
            display: grid;
            align-content: start;
            gap: 6px;
            min-width: 0;
          }

          .cfa-field--full { grid-column: 1 / -1; }

          .cfa-label {
            color: #465148;
            font-size: 10px;
            font-weight: 680;
          }

          .cfa-field input:not([type="checkbox"]),
          .cfa-field select,
          .cfa-field textarea {
            width: 100%;
            min-height: 35px;
            margin: 0;
            padding: 8px 10px;
            border: 1px solid #dce3de;
            border-radius: 7px;
            background: #fff;
            color: #29332c;
            font-size: 11px;
            line-height: 1.4;
          }

          .cfa-field textarea {
            min-height: 57px;
            resize: vertical;
          }

          .cfa-help {
            color: #8a938c;
            font-size: 9px;
            line-height: 1.45;
          }

          /* Fixed-size checkbox dimensions: no inherited full-width inputs. */

          .cfa-page input[type="checkbox"] {
            appearance: auto;
            -webkit-appearance: checkbox;
            flex: 0 0 16px;
            width: 16px;
            min-width: 16px;
            max-width: 16px;
            height: 16px;
            min-height: 16px;
            margin: 1px 0 0;
            padding: 0;
            border: initial;
            accent-color: var(--green);
            cursor: pointer;
          }

          .cfa-check-row {
            display: flex;
            align-items: flex-start;
            gap: 9px;
            padding: 10px 11px;
            border: 1px solid #e4e9e5;
            border-radius: 8px;
          }

          .cfa-check-content {
            display: block;
            min-width: 0;
            cursor: pointer;
          }

          .cfa-check-title {
            color: #3c4940;
            font-size: 10px;
            font-weight: 680;
          }

          .cfa-check-help {
            margin-top: 3px;
            color: #869088;
            font-size: 9px;
            line-height: 1.45;
          }

          .cfa-trigger {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding: 11px;
            border: 1px solid #dce8df;
            border-radius: 8px;
            background: #f8faf8;
          }

          .cfa-trigger-title {
            font-size: 11px;
            font-weight: 680;
          }

          .cfa-trigger-help {
            margin-top: 3px;
            color: #819087;
            font-size: 9px;
            line-height: 1.45;
          }

          .cfa-condition-list {
            display: grid;
            gap: 8px;
          }

          .cfa-condition-groups { display: grid; gap: 10px; }
          .cfa-condition-group {
            display: grid;
            gap: 9px;
            padding: 10px;
            border: 1px solid #e3e9e4;
            border-radius: 8px;
            background: #fbfcfb;
          }
          .cfa-group-title { margin-right: auto; color: #3c4940; font-size: 10px; }
          .cfa-template-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
          .cfa-template-button {
            display: grid;
            gap: 4px;
            padding: 9px 10px;
            border: 1px solid #dfe7e1;
            border-radius: 8px;
            background: #fff;
            color: #344039;
            text-align: left;
            cursor: pointer;
          }
          .cfa-template-button:hover { border-color: #9bb3a1; background: #f7faf7; }
          .cfa-template-button strong { font-size: 10px; }
          .cfa-template-button span { color: #78847d; font-size: 9px; line-height: 1.45; }

          .cfa-condition-row {
            display: grid;
            grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr) minmax(0, 1fr) 28px;
            align-items: center;
            gap: 7px;
            padding: 9px;
            border: 1px solid #e5e9e6;
            border-radius: 8px;
            background: #fff;
          }

          .cfa-condition-row select,
          .cfa-condition-row input {
            width: 100%;
            min-width: 0;
            height: 33px;
            padding: 6px 8px;
            border: 1px solid #dce3de;
            border-radius: 6px;
            background: #fff;
            color: #344039;
            font-size: 10px;
          }

          .cfa-remove {
            width: 27px;
            height: 27px;
            border: 0;
            border-radius: 6px;
            background: #f5f2f1;
            color: #8c5a51;
            font-size: 15px;
          }

          .cfa-group-logic {
            display: flex;
            align-items: center;
            gap: 7px;
            flex-wrap: wrap;
            margin-bottom: 9px;
          }

          .cfa-logic-btn {
            min-height: 28px;
            padding: 5px 10px;
            border: 1px solid #dce3de;
            border-radius: 6px;
            background: #fff;
            color: #68746b;
            font-size: 10px;
            font-weight: 620;
          }

          .cfa-logic-btn[aria-pressed="true"] {
            background: #edf4ef;
            border-color: #c8d8cd;
            color: #285d43;
          }

          .cfa-product-box {
            border: 1px solid #e1e6e2;
            border-radius: 8px;
            overflow: hidden;
          }

          .cfa-product-search {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 8px;
            border-bottom: 1px solid #edf0ed;
          }

          .cfa-product-search input {
            flex: 1;
            min-width: 0;
            min-height: 31px;
            padding: 7px 9px;
            border: 1px solid #dce3de;
            border-radius: 6px;
            font-size: 10px;
          }

          .cfa-product-list {
            max-height: 160px;
            overflow-y: auto;
          }

          .cfa-product-item {
            display: flex;
            align-items: flex-start;
            gap: 9px;
            padding: 8px 10px;
            border-bottom: 1px solid #f0f2f0;
            cursor: pointer;
          }

          .cfa-product-item:last-child { border-bottom: 0; }

          .cfa-product-item > label {
            display: flex;
            flex: 1;
            flex-direction: column;
            min-width: 0;
            cursor: pointer;
          }

          .cfa-product-name {
            color: #354138;
            font-size: 10px;
            line-height: 1.4;
          }

          .cfa-product-handle {
            margin-top: 2px;
            color: #939b95;
            font-size: 9px;
          }

          .cfa-preview {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 11px;
            border: 1px solid #e3eae4;
            border-radius: 8px;
            background: #f7faf7;
          }

          .cfa-preview-label {
            margin-bottom: 4px;
            color: #849087;
            font-size: 9px;
          }

          .cfa-preview-description {
            font-size: 10px;
            font-weight: 650;
          }

          .cfa-preview-amount {
            color: #286449;
            font-size: 19px;
            font-weight: 730;
            white-space: nowrap;
          }

          .cfa-rule-summary {
            padding: 12px;
            border: 1px solid #dce8df;
            border-radius: 8px;
            background: #f4f8f4;
            color: #536258;
            font-size: 11px;
            line-height: 1.65;
          }

          .cfa-rule-summary strong {
            display: block;
            margin-bottom: 4px;
            color: #315b48;
            font-size: 10px;
          }

          .cfa-modal-foot {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding: 11px 19px;
            border-top: 1px solid #edf0ed;
          }

          .cfa-foot-actions {
            display: flex;
            gap: 7px;
            align-items: center;
          }

          @media (max-width: 720px) {
            .cfa-stats { grid-template-columns: 1fr; gap: 8px; }
            .cfa-stat { padding: 11px 13px; }
            .cfa-stat-value { font-size: 21px; }
            .cfa-form-grid { grid-template-columns: 1fr; }
            .cfa-field--full { grid-column: auto; }
          }

          @media (max-width: 560px) {
            .cfa-condition-row {
              grid-template-columns: 1fr 1fr;
            }

            .cfa-condition-row select:first-child {
              grid-column: 1 / -1;
            }

            .cfa-condition-row .cfa-remove {
              justify-self: end;
            }

            .cfa-modal {
              max-height: 96vh;
            }

            .cfa-modal-head,
            .cfa-modal-body,
            .cfa-modal-foot {
              padding-left: 13px;
              padding-right: 13px;
            }

            .cfa-progress {
              padding-left: 13px;
              padding-right: 13px;
            }

            .cfa-progress-item {
              gap: 4px;
              font-size: 9px;
            }

            .cfa-tools { align-items: stretch; }
            .cfa-search { width: 100%; }
          }

          @media (prefers-reduced-motion: reduce) {
            .cfa-page * {
              transition: none !important;
              animation: none !important;
            }
          }
          /* Rewards refresh: Polaris-inspired spacing, neutrals and purple actions */
          .cfa-page { --ink:#202124; --muted:#6d7175; --border:#e3e5e7; --green:#247a52; color:#202124; gap:18px; padding-top:4px; }
          .cfa-head { align-items:center; }
          .cfa-kicker { display:none; }
          .cfa-title { margin:0 0 5px; font-size:25px; letter-spacing:-.45px; }
          .cfa-subtitle { color:#61666b; font-size:13px; }
          .cfa-button { min-height:36px; padding:8px 13px; border-radius:8px; border-color:#d9dce0; color:#30343a; font-size:12px; }
          .cfa-button--primary { background:#5b36c8; border-color:#5b36c8; color:#fff; }
          .cfa-button--primary:hover { background:#4c2bb5; border-color:#4c2bb5; }
          .cfa-stats { gap:12px; }
          .cfa-stat { padding:15px 16px; border-color:#e3e5e7; border-radius:10px; }
          .cfa-stat-label { margin-bottom:7px; color:#62676d; font-size:12px; }
          .cfa-stat-value { color:#202124; font-size:24px; }
          .cfa-stat-note { color:#777c82; font-size:11px; }
          .cfa-tools { justify-content:flex-start; gap:12px; }
          .cfa-search { width:min(360px,100%); min-height:38px; border-color:#d9dce0; border-radius:8px; font-size:12px; }
          .cfa-tabs { padding:3px; background:#f4f3f7; border:1px solid #eceaf0; border-radius:8px; }
          .cfa-tab { min-height:30px; padding:6px 12px; color:#5f6368; font-size:11px; }
          .cfa-tab[aria-pressed="true"] { color:#4f2bb5; box-shadow:0 1px 3px #27202e12; }
          .cfa-list { border-color:#e3e5e7; border-radius:10px; }
          .cfa-list-head { padding:14px 16px; }
          .cfa-list-title { color:#202124; font-size:13px; }
          .cfa-list-meta { display:grid; justify-items:end; gap:4px; text-align:right; }
          .cfa-muted { color:#777c82; font-size:11px; }
          .cfa-priority-hint { color:#74707d; font-size:10px; line-height:1.4; }
          .cfa-table { min-width:0; font-size:12px; }
          .cfa-table th { padding:11px 14px; background:#f8f8f9; color:#6f7379; font-size:10px; }
          .cfa-table td { padding:14px; color:#41464d; font-size:12px; }
          .cfa-priority-cell { display:flex; align-items:center; gap:7px; min-width:150px; white-space:nowrap; }
          .cfa-priority-handle { display:grid; width:27px; height:29px; flex:0 0 27px; place-items:center; padding:0; border:1px solid #e0dbea; border-radius:7px; background:#faf9fd; color:#70677f; font-size:17px; line-height:1; cursor:grab; }
          .cfa-priority-handle:active { cursor:grabbing; }
          .cfa-priority-handle:disabled { opacity:.4; cursor:not-allowed; }
          .cfa-priority-value { display:inline-flex; align-items:center; min-height:25px; padding:4px 8px; border:1px solid #e8e2f5; border-radius:20px; background:#f7f4fd; color:#5239a0; font-size:10px; font-weight:700; }
          .cfa-priority-moves { display:inline-flex; gap:3px; }
          .cfa-priority-moves button { width:23px; height:25px; padding:0; border:1px solid #e3e2e7; border-radius:6px; background:#fff; color:#58545f; font-size:13px; cursor:pointer; }
          .cfa-priority-moves button:hover:not(:disabled) { border-color:#b9a9e7; background:#f8f6ff; color:#5239a0; }
          .cfa-priority-moves button:disabled { opacity:.3; cursor:not-allowed; }
          .cfa-priority-archived { color:#8b8f95; font-size:10px; }
          .cfa-rule-row { transition:background .12s,opacity .12s; }
          .cfa-rule-row--dragging { opacity:.48; }
          .cfa-rule-row--drop-target td { border-top:2px solid #6847ca; background:#faf8ff; }

          .cfa-rule-name { color:#272a30; font-size:12px; font-weight:650; }
          .cfa-rule-name-link { display:inline; padding:0; border:0; background:transparent; text-align:left; cursor:pointer; }
          .cfa-rule-name-link:hover { color:#5b36c8; text-decoration:underline; }
          .cfa-rule-desc { max-width:270px; font-size:11px; color:#70757b; }
          .cfa-reward-value { color:#30343a; font-weight:600; white-space:nowrap; }
          .cfa-status { padding:4px 9px; background:#eaf5ee; color:#207346; font-size:10px; }
          .cfa-status--paused { background:#fff5e5; color:#916015; }
          .cfa-status--archived { background:#f1f2f3; color:#62676d; }
          .cfa-actions { flex-wrap:nowrap; gap:6px; }
          .cfa-edit-button { min-height:31px; padding:6px 11px; font-size:11px; }
          .cfa-button--quiet { min-height:31px; padding:6px 9px; font-size:11px; }
          .cfa-more { position:relative; flex:0 0 auto; }
          .cfa-more > summary { display:grid; width:31px; height:31px; place-items:center; border:1px solid #e0e2e5; border-radius:7px; color:#52575d; background:#fff; font-size:16px; line-height:1; cursor:pointer; list-style:none; }
          .cfa-more > summary::-webkit-details-marker { display:none; }
          .cfa-more[open] > summary { border-color:#c9bdf0; background:#f7f4ff; color:#5933c5; }
          .cfa-more-menu { position:absolute; z-index:20; top:calc(100% + 5px); right:0; display:grid; min-width:170px; padding:5px; border:1px solid #e1e3e6; border-radius:9px; background:#fff; box-shadow:0 8px 24px #17151d1c; }
          .cfa-more-menu button { width:100%; padding:9px 10px; border:0; border-radius:6px; background:transparent; color:#30343a; text-align:left; font-size:11px; cursor:pointer; }
          .cfa-more-menu button:hover { background:#f5f4f7; }
          .cfa-more-menu button.is-danger { color:#b42318; }
          .cfa-more-menu button:disabled { opacity:.45; cursor:not-allowed; }
          .cfa-next-step { display:flex; align-items:center; justify-content:space-between; gap:16px; padding:13px 15px; border:1px solid #dcd5f2; border-radius:9px; background:#faf9fe; }
          .cfa-next-step-copy { display:grid; gap:3px; min-width:0; }
          .cfa-next-step-copy strong { color:#30234d; font-size:12px; }
          .cfa-next-step-copy span { color:#686171; font-size:11px; line-height:1.45; }
          .cfa-next-step-link { flex:0 0 auto; color:#5634bd; font-size:11px; font-weight:650; text-decoration:none; }
          .cfa-next-step-link:hover { text-decoration:underline; }
          .cfa-overlay { padding:20px; background:#17151d66; backdrop-filter:blur(2px); }
          .cfa-modal { width:min(760px,100%); max-height:min(90vh,900px); border-color:#e2e3e6; border-radius:14px; box-shadow:0 24px 70px #17151d2b; }
          .cfa-modal-head { padding:19px 23px; border-color:#ececef; }
          .cfa-modal-title { color:#202124; font-size:17px; letter-spacing:-.25px; }
          .cfa-modal-subtitle { color:#6d7278; font-size:12px; }
          .cfa-close { width:32px; height:32px; border-radius:7px; background:#f3f3f5; font-size:19px; }
          .cfa-progress { gap:9px; padding:15px 23px 0; }
          .cfa-progress-item { gap:8px; padding:0 0 10px; border-color:#e7e7eb; color:#777b82; font-size:11px; }
          .cfa-progress-item--active { border-color:#5b36c8; color:#4f2bb5; }
          .cfa-progress-item--complete { border-color:#b9a9ec; color:#5740a0; }
          .cfa-step-dot { width:23px; height:23px; flex-basis:23px; background:#f0eff3; color:#6e7077; font-size:10px; }
          .cfa-progress-item--active .cfa-step-dot { background:#5b36c8; color:#fff; }
          .cfa-progress-item--complete .cfa-step-dot { background:#eee9fb; color:#5634bd; }
          .cfa-progress-caption { padding:8px 23px 0; color:#7a7e84; font-size:10px; }
          .cfa-modal-body { padding:20px 23px 23px; }
          .cfa-step-heading { color:#25282d; font-size:15px; }
          .cfa-step-help { margin-bottom:17px; color:#6f747a; font-size:12px; }
          .cfa-label { color:#41464d; font-size:11px; }
          .cfa-field input:not([type="checkbox"]), .cfa-field select, .cfa-field textarea { min-height:39px; padding:9px 11px; border-color:#d9dce0; border-radius:8px; color:#282c31; font-size:12px; }
          .cfa-field input:focus, .cfa-field select:focus, .cfa-field textarea:focus, .cfa-condition-row input:focus, .cfa-condition-row select:focus { outline:2px solid #8b73da; outline-offset:1px; border-color:#5b36c8; }
          .cfa-help { color:#737980; font-size:10px; }
          .cfa-trigger { border-color:#ddd5f3; background:#faf9fe; }
          .cfa-trigger-title { color:#2d263b; font-size:12px; }
          .cfa-trigger-help { color:#6d6878; font-size:10px; }
          .cfa-template-intro { margin:-4px 0 5px; color:#6c7177; font-size:11px; line-height:1.5; }
          .cfa-template-grid { gap:9px; }
          .cfa-template-button { min-height:82px; gap:7px; padding:12px; border-color:#e0e1e5; border-radius:9px; }
          .cfa-template-button:hover { border-color:#b7a8e6; background:#fbfaff; }
          .cfa-template-button.is-selected { border:1.5px solid #6847ca; background:#f8f6ff; box-shadow:0 0 0 2px #6847ca12; }
          .cfa-template-topline { display:flex; align-items:center; justify-content:space-between; gap:8px; }
          .cfa-template-button strong { color:#2d3036; font-size:11px; }
          .cfa-template-button span { color:#6e737a; font-size:10px; line-height:1.45; }
          .cfa-template-check { display:inline-grid; width:18px; height:18px; flex:0 0 18px; place-items:center; border-radius:50%; background:#5b36c8; color:#fff !important; font-size:11px !important; font-weight:700; }
          .cfa-template-scratch { border-style:dashed; background:#fbfbfc; }
          .cfa-condition-group { padding:13px; border-color:#e1e2e6; border-radius:9px; background:#fbfbfc; }
          .cfa-group-title { color:#34383e; font-size:11px; }
          .cfa-logic-btn { min-height:30px; border-radius:7px; font-size:10px; }
          .cfa-logic-btn[aria-pressed="true"] { border-color:#c8b9ee; background:#f5f2ff; color:#5634bd; }
          .cfa-condition-row { border-color:#e4e5e8; border-radius:8px; }
          .cfa-condition-row select, .cfa-condition-row input { min-height:36px; border-color:#d9dce0; border-radius:7px; font-size:11px; }
          .cfa-check-row { border-color:#e2e3e7; border-radius:8px; }
          .cfa-page input[type="checkbox"] { accent-color:#5b36c8; }
          .cfa-reward-type-picker { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
          .cfa-reward-type-card { display:flex; align-items:center; gap:10px; min-width:0; padding:12px; border:1px solid #e0e1e5; border-radius:9px; background:#fff; color:#30343a; text-align:left; cursor:pointer; }
          .cfa-reward-type-card:hover { border-color:#b7a8e6; background:#fbfaff; }
          .cfa-reward-type-card.is-selected { border:1.5px solid #6847ca; background:#f8f6ff; }
          .cfa-reward-type-icon { display:grid; width:34px; height:34px; flex:0 0 34px; place-items:center; border-radius:8px; background:#f0ecfb; color:#5b36c8; font-size:16px; font-weight:700; }
          .cfa-reward-type-card > span:nth-child(2) { display:grid; gap:3px; min-width:0; }
          .cfa-reward-type-card strong { color:#2c3036; font-size:11px; }
          .cfa-reward-type-card small { color:#6e737a; font-size:10px; line-height:1.4; }
          .cfa-preview { padding:14px; border-color:#ddd5f3; border-radius:9px; background:#faf9fe; }
          .cfa-preview-label { color:#6f687b; font-size:10px; }
          .cfa-preview-description { color:#474052; font-size:11px; }
          .cfa-preview-amount { color:#5634bd; font-size:22px; }
          .cfa-rule-summary { padding:14px; border-color:#e2e0e9; border-radius:9px; background:#f8f8fa; color:#535860; font-size:11px; }
          .cfa-rule-summary strong { color:#383044; font-size:11px; }
          .cfa-modal-foot { position:sticky; bottom:0; padding:13px 23px; background:#fff; border-color:#ececef; }
          .cfa-details-modal { width:min(700px,100%); }
          .cfa-detail-topline { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:10px; }
          .cfa-detail-description { margin:0 0 16px; color:#646970; font-size:12px; line-height:1.5; }
          .cfa-detail-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:0 18px; border-top:1px solid #ececef; }
          .cfa-detail-grid > div { display:grid; gap:4px; padding:11px 0; border-bottom:1px solid #ececef; min-width:0; }
          .cfa-detail-grid > div > span { color:#747980; font-size:10px; }
          .cfa-detail-grid strong { color:#30343a; font-size:11px; font-weight:600; overflow-wrap:anywhere; }
          .cfa-detail-grid small { color:#777c82; font-size:10px; font-weight:400; }
          .cfa-detail-section { margin-top:18px; }
          .cfa-detail-section h3 { margin:0 0 9px; color:#30343a; font-size:12px; }
          .cfa-detail-section p { margin:0; color:#6d7279; font-size:11px; line-height:1.5; }
          .cfa-detail-condition-groups { display:grid; gap:8px; }
          .cfa-detail-condition-group { display:grid; gap:6px; padding:11px; border:1px solid #e4e5e8; border-radius:8px; background:#fafafa; }
          .cfa-detail-condition-group > span { color:#6f747a; font-size:10px; font-weight:650; }
          .cfa-detail-condition-group > div { color:#4c5158; font-size:11px; line-height:1.5; }
          .cfa-detail-condition-group strong { color:#282c32; font-weight:650; }
          @media (max-width:720px) {
            .cfa-stats { grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
            .cfa-stat { min-width:0; padding:12px; }
            .cfa-stat:last-child { grid-column:1 / -1; }
            .cfa-table { display:block; min-width:0; }
            .cfa-table thead { display:none; }
            .cfa-table tbody { display:grid; }
            .cfa-table tr { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px 14px; padding:13px; border-bottom:1px solid #ececef; }
            .cfa-table tbody tr:last-child { border-bottom:0; }
            .cfa-table td { display:block; min-width:0; padding:2px 0; border:0; font-size:11px; overflow-wrap:anywhere; }
            .cfa-table td[data-label="Program"], .cfa-table td[data-label="Actions"] { grid-column:1 / -1; }
            .cfa-table td[data-label="Trigger"]::before, .cfa-table td[data-label="Reward"]::before, .cfa-table td[data-label="Expiry"]::before, .cfa-table td[data-label="Status"]::before { display:block; margin-bottom:4px; color:#797e84; content:attr(data-label); font-size:9px; text-transform:uppercase; letter-spacing:.04em; }
            .cfa-actions { flex-wrap:wrap; }
            .cfa-next-step { align-items:flex-start; flex-direction:column; }
          }
          @media (max-width:560px) {
            .cfa-template-grid, .cfa-reward-type-picker { grid-template-columns:1fr; }
            .cfa-template-button { min-height:70px; }
            .cfa-modal { max-height:96vh; }
            .cfa-modal-head, .cfa-modal-body, .cfa-modal-foot { padding-left:15px; padding-right:15px; }
            .cfa-progress, .cfa-progress-caption { padding-left:15px; padding-right:15px; }
            .cfa-progress-item { font-size:10px; }
            .cfa-detail-grid { grid-template-columns:1fr; }
            .cfa-tools { align-items:stretch; flex-direction:column; }
            .cfa-tabs { width:fit-content; max-width:100%; flex-wrap:wrap; }
            .cfa-tab { padding:6px 9px; }
          }

          .cfa-preview-input-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; margin-bottom:12px; }
          .cfa-preview-input-grid .cfa-field { min-width:0; }
          .cfa-preview-result-note { margin-top:5px; color:#6f687b; font-size:10px; line-height:1.45; }
          .cfa-preview-amount { color:#5634bd; font-size:23px; }
          .cfa-review-summary { padding:15px; border:1px solid #e1deeb; border-radius:10px; background:#fbfaff; color:#363240; }
          .cfa-review-summary-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; margin-bottom:12px; }
          .cfa-review-summary-head > div { display:grid; gap:3px; }
          .cfa-review-summary-head strong { color:#30234d; font-size:12px; }
          .cfa-review-summary-head > div > span { color:#77717f; font-size:10px; }
          .cfa-review-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); margin:0; border-top:1px solid #e9e6ef; }
          .cfa-review-grid > div { min-width:0; padding:10px 10px 10px 0; border-bottom:1px solid #e9e6ef; }
          .cfa-review-grid dt { margin-bottom:4px; color:#77717f; font-size:10px; font-weight:600; }
          .cfa-review-grid dd { margin:0; color:#383341; font-size:11px; line-height:1.5; overflow-wrap:anywhere; }
          .cfa-review-status-note { margin:11px 0 0; color:#5d536d; font-size:10px; line-height:1.5; }
          .cfa-confirm-overlay { z-index:1100; }
          .cfa-confirm-modal { width:min(480px,100%); max-height:min(90vh,520px); }
          .cfa-confirm-body { padding:20px 23px 24px; }
          .cfa-confirm-body p { margin:0; color:#535860; font-size:12px; line-height:1.65; }
          .cfa-button--confirm-danger { background:#b42318; border-color:#b42318; color:#fff; }
          .cfa-button--confirm-danger:hover { background:#912018; border-color:#912018; color:#fff; }
          @media (max-width:560px) {
            .cfa-preview-input-grid, .cfa-review-grid { grid-template-columns:1fr; }
            .cfa-review-summary-head { flex-direction:column; }
            .cfa-confirm-body { padding:17px 15px 20px; }
          }


          /* Rewards refinement: compact Polaris surfaces and full-width data layout */
          .cfa-page {
            width: 100%;
            max-width: none;
            min-width: 0;
            gap: 18px;
            padding: 4px 0 32px;
            color: #202124;
            --ink: #202124;
            --muted: #6d7278;
            --border: #e3e6e8;
            --green: #247a52;
          }

          /* Remove the shared gradient hero treatment from this page only. */
          .cfa-page .cfa-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            padding: 0;
            overflow: visible;
            border: 0;
            border-radius: 0;
            background: #fff;
            box-shadow: none;
          }
          .cfa-page .cfa-head::before,
          .cfa-page .cfa-head::after { display: none; content: none; }
          .cfa-page .cfa-title {
            margin: 0 0 4px;
            color: #202124;
            font-size: 26px;
            font-weight: 650;
            letter-spacing: -.04em;
            line-height: 1.2;
          }
          .cfa-page .cfa-subtitle {
            max-width: 720px;
            color: #6b7177;
            font-size: 13px;
            line-height: 1.55;
          }
          .cfa-page .cfa-head-actions { gap: 9px; }
          .cfa-page .cfa-head > button {
            min-height: 38px;
            border-radius: 8px;
            box-shadow: none;
          }

          /* Plain white KPI cards, with consistent edges and no pastel gradients. */
          .cfa-page .cfa-stats {
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 12px;
            min-width: 0;
          }
          .cfa-page .cfa-stat,
          .cfa-page .cfa-stat:nth-child(1),
          .cfa-page .cfa-stat:nth-child(2),
          .cfa-page .cfa-stat:nth-child(3) {
            min-width: 0;
            padding: 15px 17px;
            border: 1px solid #e3e6e8;
            border-radius: 10px;
            background: #fff;
            box-shadow: 0 1px 2px rgba(16, 24, 40, .025);
          }
          .cfa-page .cfa-stat-label { margin-bottom: 7px; color: #6b7279; font-size: 11px; }
          .cfa-page .cfa-stat-value { color: #202124; font-size: 24px; font-weight: 650; letter-spacing: -.035em; }
          .cfa-page .cfa-stat-note { margin-top: 5px; color: #858b91; font-size: 10px; }

          /* Align search/filter controls and let the table use the full page width. */
          .cfa-page .cfa-tools {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            min-width: 0;
          }
          .cfa-page .cfa-search {
            flex: 1 1 380px;
            width: auto;
            max-width: 460px;
            min-width: 220px;
            min-height: 39px;
            border-color: #dfe3e6;
            border-radius: 8px;
            background: #fff;
            box-shadow: none;
            color: #272c31;
            font-size: 12px;
          }
          .cfa-page .cfa-tabs {
            flex: 0 0 auto;
            gap: 3px;
            padding: 3px;
            border: 1px solid #e3e6e8;
            border-radius: 8px;
            background: #f7f8f9;
          }
          .cfa-page .cfa-tab {
            min-height: 30px;
            padding: 6px 12px;
            border-radius: 6px;
            color: #5e656c;
            font-size: 11px;
          }
          .cfa-page .cfa-tab[aria-pressed="true"] {
            background: #fff;
            color: #333940;
            box-shadow: 0 1px 2px rgba(16, 24, 40, .08);
          }
          .cfa-page .cfa-list {
            position: relative;
            z-index: 1;
            min-width: 0;
            overflow: visible;
            border: 1px solid #e2e5e8;
            border-radius: 10px;
            background: #fff;
            box-shadow: 0 1px 3px rgba(16, 24, 40, .035);
          }
          .cfa-page .cfa-list-head {
            min-height: 49px;
            padding: 12px 16px;
            border-bottom: 1px solid #eceff1;
            background: #fff;
          }
          .cfa-page .cfa-list-title { color: #252a30; font-size: 13px; font-weight: 650; }
          .cfa-page .cfa-muted { color: #798087; }

          .cfa-page .cfa-table-wrap {
            width: 100%;
            min-width: 0;
            overflow: visible;
          }
          .cfa-page .cfa-table {
            width: 100%;
            min-width: 0;
            table-layout: fixed;
            border-collapse: separate;
            border-spacing: 0;
            color: #343a40;
            font-size: 12px;
          }
          .cfa-page .cfa-table th {
            padding: 11px 13px;
            border-bottom: 1px solid #e9ecef;
            background: #f8f9fa;
            color: #70777e;
            font-size: 10px;
            font-weight: 650;
            letter-spacing: .045em;
            white-space: nowrap;
          }
          .cfa-page .cfa-table td {
            min-width: 0;
            padding: 13px;
            border-bottom: 1px solid #edf0f2;
            color: #3e454c;
            font-size: 12px;
            line-height: 1.45;
            vertical-align: middle;
            overflow-wrap: anywhere;
          }
          .cfa-page .cfa-table th:nth-child(1),
          .cfa-page .cfa-table td:nth-child(1) { width: 23%; }
          .cfa-page .cfa-table th:nth-child(2),
          .cfa-page .cfa-table td:nth-child(2) { width: 17%; }
          .cfa-page .cfa-table th:nth-child(3),
          .cfa-page .cfa-table td:nth-child(3) { width: 15%; }
          .cfa-page .cfa-table th:nth-child(4),
          .cfa-page .cfa-table td:nth-child(4) { width: 13%; }
          .cfa-page .cfa-table th:nth-child(5),
          .cfa-page .cfa-table td:nth-child(5) { width: 11%; }
          .cfa-page .cfa-table th:nth-child(6),
          .cfa-page .cfa-table td:nth-child(6) { width: 8%; }
          .cfa-page .cfa-table th:nth-child(7),
          .cfa-page .cfa-table td:nth-child(7) { width: 13%; }
          .cfa-page .cfa-table th:last-child,
          .cfa-page .cfa-table td:last-child { white-space: nowrap; }
          .cfa-page .cfa-rule-name { color: #252a30; font-size: 12px; font-weight: 650; }
          .cfa-page .cfa-rule-desc { max-width: 100%; color: #737a81; font-size: 11px; }
          .cfa-page .cfa-reward-value { color: #30363c; font-weight: 650; white-space: nowrap; }
          .cfa-page .cfa-expiry-value { color: #59616a; font-size: 11px; white-space: nowrap; }
          .cfa-page .cfa-status { font-size: 10px; }
          .cfa-page .cfa-actions {
            display: inline-flex;
            align-items: center;
            flex-wrap: nowrap;
            gap: 6px;
            white-space: nowrap;
          }
          .cfa-page .cfa-actions .cfa-button { flex: 0 0 auto; }
          .cfa-page .cfa-edit-button { min-height: 31px; padding: 6px 10px; font-size: 11px; }
          .cfa-page .cfa-button--quiet { min-height: 31px; padding: 6px 9px; font-size: 11px; }
          .cfa-page .cfa-more { position: relative; z-index: 2; flex: 0 0 31px; }
          .cfa-page .cfa-more[open] { z-index: 30; }
          .cfa-page .cfa-more > summary {
            display: grid;
            width: 31px;
            height: 31px;
            place-items: center;
            border: 1px solid #e0e3e6;
            border-radius: 7px;
            background: #fff;
            color: #4d555d;
            cursor: pointer;
            list-style: none;
          }
          .cfa-page .cfa-more > summary::-webkit-details-marker { display: none; }
          .cfa-page .cfa-more[open] > summary { border-color: #cfc7e9; background: #f8f6fd; color: #5846a8; }
          .cfa-page .cfa-more-menu {
            position: absolute;
            z-index: 80;
            top: calc(100% + 5px);
            right: 0;
            display: grid;
            min-width: 184px;
            padding: 5px;
            border: 1px solid #e0e3e6;
            border-radius: 9px;
            background: #fff;
            box-shadow: 0 10px 28px rgba(16, 24, 40, .15);
          }
          .cfa-page .cfa-more-menu button {
            width: 100%;
            padding: 9px 10px;
            border: 0;
            border-radius: 6px;
            background: transparent;
            color: #343a40;
            text-align: left;
            font-size: 11px;
          }
          .cfa-page .cfa-more-menu button:hover { background: #f5f6f7; }
          .cfa-page .cfa-more-menu button.is-danger { color: #b42318; }
          .cfa-page .cfa-table tbody tr:has(.cfa-more[open]) { position: relative; z-index: 25; }
          .cfa-page .cfa-table tbody tr:nth-last-child(-n + 2) .cfa-more-menu {
            top: auto;
            bottom: calc(100% + 5px);
          }

          /* Wizard: widen it and give the body its own scroll region. The footer
             stays in normal flex flow, so it cannot cover the final form fields. */
          .cfa-page .cfa-overlay {
            align-items: center;
            justify-content: center;
            overflow: hidden;
            padding: 20px;
            background: rgba(20, 24, 29, .42);
            backdrop-filter: blur(2px);
          }
          .cfa-page .cfa-modal {
            display: flex;
            flex-direction: column;
            width: min(840px, calc(100vw - 40px));
            max-width: 840px;
            max-height: calc(100dvh - 40px);
            min-height: 0;
            overflow: hidden;
            border: 1px solid #e1e4e7;
            border-radius: 13px;
            background: #fff;
            box-shadow: 0 20px 56px rgba(16, 24, 40, .18);
          }
          .cfa-page .cfa-modal-head {
            flex: 0 0 auto;
            padding: 18px 24px;
            border-bottom: 1px solid #eceff1;
            background: #fff;
          }
          .cfa-page .cfa-modal-title { color: #20252a; font-size: 17px; font-weight: 650; }
          .cfa-page .cfa-modal-subtitle { color: #737a81; font-size: 12px; line-height: 1.5; }
          .cfa-page .cfa-progress,
          .cfa-page .cfa-progress-caption { flex: 0 0 auto; }
          .cfa-page .cfa-progress { gap: 12px; padding: 15px 24px 0; }
          .cfa-page .cfa-progress-item { gap: 8px; padding-bottom: 11px; font-size: 11px; }
          .cfa-page .cfa-progress-item--active { border-color: #6547c7; color: #5437b3; }
          .cfa-page .cfa-progress-item--complete { border-color: #bcb0e4; color: #6555a4; }
          .cfa-page .cfa-step-dot { width: 24px; height: 24px; flex-basis: 24px; font-size: 10px; }
          .cfa-page .cfa-progress-item--active .cfa-step-dot { background: #6043be; color: #fff; }
          .cfa-page .cfa-progress-item--complete .cfa-step-dot { background: #f0edfa; color: #5a43ad; }
          .cfa-page .cfa-progress-caption { padding: 8px 24px 0; color: #81878d; font-size: 10px; }
          .cfa-page .cfa-modal-body {
            flex: 1 1 auto;
            min-height: 0;
            overflow-x: hidden;
            overflow-y: auto;
            overscroll-behavior: contain;
            padding: 20px 24px 28px;
            scroll-padding-block: 20px;
            scrollbar-gutter: stable;
          }
          .cfa-page .cfa-step-heading {
            margin: 0 0 7px;
            color: #252a30;
            font-size: 15px;
            font-weight: 650;
            line-height: 1.35;
          }
          .cfa-page .cfa-step-help { margin: 0 0 18px; color: #70777e; font-size: 12px; line-height: 1.55; }
          .cfa-page .cfa-template-intro { margin: 0 0 10px; color: #687078; font-size: 12px; line-height: 1.55; }
          .cfa-page .cfa-template-grid { gap: 11px; }
          .cfa-page .cfa-template-button {
            position: relative;
            min-height: 86px;
            gap: 8px;
            padding: 13px 14px;
            border: 1px solid #e0e3e7;
            border-radius: 9px;
            background: #fff;
            color: #30363c;
            transition: border-color .14s ease, background-color .14s ease, box-shadow .14s ease;
          }
          .cfa-page .cfa-template-button strong { color: #272d33; font-size: 12px; font-weight: 650; }
          .cfa-page .cfa-template-button span { color: #697179; font-size: 11px; line-height: 1.45; }
          .cfa-page .cfa-template-button:hover { border-color: #b8acd9; background: #fbfaff; }
          .cfa-page .cfa-template-button.is-selected {
            border: 2px solid #7257c8;
            background: #faf8ff;
            box-shadow: 0 0 0 2px rgba(114, 87, 200, .08);
          }
          .cfa-page .cfa-template-button.is-selected strong { color: #4d3995; }
          .cfa-page .cfa-template-button .cfa-template-check {
            display: inline-grid;
            width: 20px;
            height: 20px;
            flex: 0 0 20px;
            place-items: center;
            border-radius: 50%;
            background: #6043be;
            color: #fff !important;
            font-size: 11px !important;
            font-weight: 750;
          }
          .cfa-page .cfa-form-grid { gap: 16px; }
          .cfa-page .cfa-field { gap: 7px; }
          .cfa-page .cfa-label { color: #434b52; font-size: 11px; font-weight: 620; }
          .cfa-page .cfa-field input:not([type="checkbox"]),
          .cfa-page .cfa-field select,
          .cfa-page .cfa-field textarea {
            min-height: 40px;
            padding: 9px 11px;
            border-color: #d9dee3;
            border-radius: 8px;
            color: #252b31;
            font-size: 12px;
          }
          .cfa-page .cfa-help { color: #757d84; font-size: 10px; line-height: 1.5; }
          .cfa-page .cfa-modal-foot {
            position: static;
            inset: auto;
            z-index: 2;
            flex: 0 0 auto;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 13px 24px;
            border-top: 1px solid #eceff1;
            background: #fff;
            box-shadow: 0 -3px 10px rgba(16, 24, 40, .025);
          }
          .cfa-page .cfa-foot-actions { gap: 8px; }
          .cfa-page .cfa-modal-foot .cfa-button { min-height: 36px; padding: 8px 13px; font-size: 11px; }

          @media (max-width: 980px) {
            .cfa-page .cfa-table { display: block; min-width: 0; }
            .cfa-page .cfa-table thead { display: none; }
            .cfa-page .cfa-table tbody { display: grid; }
            .cfa-page .cfa-table tr {
              display: grid;
              grid-template-columns: repeat(2, minmax(0, 1fr));
              gap: 9px 14px;
              padding: 13px 15px;
              border-bottom: 1px solid #eceff1;
            }
            .cfa-page .cfa-table tbody tr:last-child { border-bottom: 0; }
            .cfa-page .cfa-table td {
              display: block;
              min-width: 0;
              width: auto;
              padding: 2px 0;
              border: 0;
              font-size: 11px;
              white-space: normal;
            }
            .cfa-page .cfa-table td[data-label="Program"],
            .cfa-page .cfa-table td[data-label="Actions"] { grid-column: 1 / -1; }
            .cfa-page .cfa-table td[data-label="Trigger"]::before,
            .cfa-page .cfa-table td[data-label="Reward"]::before,
            .cfa-page .cfa-table td[data-label="Status"]::before {
              display: block;
              margin-bottom: 4px;
              color: #858c92;
              content: attr(data-label);
              font-size: 9px;
              font-weight: 650;
              letter-spacing: .045em;
              text-transform: uppercase;
            }
            .cfa-page .cfa-actions { flex-wrap: nowrap; }
            .cfa-page .cfa-more-menu { top: auto; bottom: calc(100% + 5px); }
          }
          @media (max-width: 760px) {
            .cfa-page .cfa-tools { align-items: stretch; flex-direction: column; }
            .cfa-page .cfa-search { flex: 1 1 auto; width: 100%; max-width: none; min-width: 0; }
            .cfa-page .cfa-tabs { width: 100%; justify-content: space-between; }
            .cfa-page .cfa-tab { flex: 1 1 auto; padding-inline: 8px; }
            .cfa-page .cfa-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            .cfa-page .cfa-stat:last-child { grid-column: 1 / -1; }
            .cfa-page .cfa-overlay { align-items: stretch; padding: 8px; }
            .cfa-page .cfa-modal {
              width: 100%;
              max-width: none;
              max-height: calc(100dvh - 16px);
              border-radius: 11px;
            }
            .cfa-page .cfa-modal-head { padding: 15px 16px; }
            .cfa-page .cfa-progress { padding: 13px 16px 0; gap: 7px; }
            .cfa-page .cfa-progress-caption { padding: 7px 16px 0; }
            .cfa-page .cfa-modal-body { padding: 17px 16px 24px; }
            .cfa-page .cfa-modal-foot { padding: 11px 16px; }
            .cfa-page .cfa-template-button { min-height: 78px; }
          }
          @media (max-width: 560px) {
            .cfa-page .cfa-head { align-items: flex-start; }
            .cfa-page .cfa-title { font-size: 23px; }
            .cfa-page .cfa-stats { gap: 8px; }
            .cfa-page .cfa-stat,
            .cfa-page .cfa-stat:nth-child(1),
            .cfa-page .cfa-stat:nth-child(2),
            .cfa-page .cfa-stat:nth-child(3) { padding: 12px; }
            .cfa-page .cfa-stat-value { font-size: 21px; }
            .cfa-page .cfa-table tr { padding: 12px; }
            .cfa-page .cfa-template-grid,
            .cfa-page .cfa-reward-type-picker { grid-template-columns: 1fr; }
            .cfa-page .cfa-template-button { min-height: 70px; }
            .cfa-page .cfa-modal-subtitle { max-width: 36ch; }
            .cfa-page .cfa-progress-item { gap: 6px; font-size: 10px; }
            .cfa-page .cfa-step-dot { width: 22px; height: 22px; flex-basis: 22px; }
            .cfa-page .cfa-detail-grid,
            .cfa-page .cfa-review-grid { grid-template-columns: 1fr; }
          }


          /* Reward wizard refinement: compact three-step flow, real step buttons,
             modal-scoped validation, and a footer that never overlays the form. */
          .cfa-page .cfa-modal {
            display: flex; flex-direction: column; width: min(900px, calc(100vw - 40px)); max-width: 900px;
            height: min(820px, calc(100dvh - 32px)); max-height: calc(100dvh - 32px); min-height: 0; overflow: hidden;
          }
          .cfa-page .cfa-modal-head { flex: 0 0 auto; padding: 15px 22px; }
          .cfa-page .cfa-modal-title { font-size: 17px; }
          .cfa-page .cfa-modal-subtitle { font-size: 11px; line-height: 1.4; }
          .cfa-page .cfa-progress { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); flex:0 0 auto; gap:10px; padding:12px 22px 0; }
          .cfa-page .cfa-progress-item {
            appearance:none; width:100%; min-width:0; min-height:38px; display:flex; align-items:center; gap:8px;
            padding:5px 7px 9px; border:0; border-bottom:2px solid #e6e8eb; border-radius:0; background:transparent;
            color:#777e85; text-align:left; font:inherit; font-size:11px; font-weight:620; cursor:pointer;
            transition:color .14s ease,border-color .14s ease,background-color .14s ease;
          }
          .cfa-page .cfa-progress-item:hover:not(:disabled) { border-bottom-color:#b5a6df; background:#faf9fe; color:#5038a2; }
          .cfa-page .cfa-progress-item:focus-visible { outline:2px solid #7458c9; outline-offset:2px; border-radius:5px; }
          .cfa-page .cfa-progress-item:disabled { cursor:wait; opacity:.65; }
          .cfa-page .cfa-progress-item--active { border-bottom-color:#5b36c8; color:#4d32ae; }
          .cfa-page .cfa-progress-item--complete { border-bottom-color:#b9abe4; color:#5e4aa7; }
          .cfa-page .cfa-progress-item--upcoming { color:#737a82; }
          .cfa-page .cfa-step-dot { width:22px; height:22px; flex:0 0 22px; border-radius:50%; background:#f0f1f3; color:#69717a; font-size:10px; font-weight:650; }
          .cfa-page .cfa-progress-item--active .cfa-step-dot { background:#5b36c8; color:#fff; }
          .cfa-page .cfa-progress-item--complete .cfa-step-dot { background:#eee9fb; color:#5634bd; }
          .cfa-page .cfa-progress-caption { flex:0 0 auto; padding:5px 29px 0; color:#81878e; font-size:10px; }
          .cfa-page .cfa-builder-error { flex:0 0 auto; display:flex; align-items:flex-start; gap:9px; margin:10px 22px 0; padding:9px 11px; border:1px solid #f0c9c7; border-radius:8px; background:#fff8f7; color:#9d2c25; font-size:11px; line-height:1.45; }
          .cfa-page .cfa-builder-error > span:first-child { display:grid; width:17px; height:17px; flex:0 0 17px; place-items:center; border-radius:50%; background:#fbe8e6; color:#a52d26; font-size:10px; font-weight:750; }
          .cfa-page .cfa-modal-body { flex:1 1 auto; min-height:0; overflow-x:hidden; overflow-y:auto; overscroll-behavior:contain; scrollbar-gutter:stable; padding:15px 22px 20px; }
          .cfa-page .cfa-step-heading { margin-bottom:4px; font-size:15px; }
          .cfa-page .cfa-step-help { margin-bottom:12px; font-size:11px; }
          .cfa-page .cfa-template-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
          .cfa-page .cfa-template-button { min-height:62px; gap:4px; padding:9px 11px; border-radius:8px; }
          .cfa-page .cfa-template-topline { min-height:17px; }
          .cfa-page .cfa-template-button strong { font-size:11px; line-height:1.3; }
          .cfa-page .cfa-template-button > span:last-child:not(.cfa-template-topline) { display:-webkit-box; overflow:hidden; -webkit-box-orient:vertical; -webkit-line-clamp:2; font-size:9px; line-height:1.35; }
          .cfa-page .cfa-template-button.is-selected { border:1.5px solid #6847ca; background:#f8f6ff; box-shadow:0 0 0 2px rgba(104,71,202,.09); }
          .cfa-page .cfa-form-grid { gap:10px 13px; }
          .cfa-page .cfa-field { gap:5px; }
          .cfa-page .cfa-field--full { grid-column:1 / -1; }
          .cfa-page .cfa-label { font-size:10px; }
          .cfa-page .cfa-field input:not([type="checkbox"]),.cfa-page .cfa-field select,.cfa-page .cfa-field textarea { min-height:36px; padding:7px 10px; font-size:11px; }
          .cfa-page .cfa-field textarea { min-height:54px; }
          .cfa-page .cfa-help { font-size:9px; line-height:1.4; }
          .cfa-page .cfa-field-error { display:block; color:#b42318; font-size:10px; line-height:1.4; }
          .cfa-page .cfa-field input[aria-invalid="true"],.cfa-page .cfa-field select[aria-invalid="true"] { border-color:#d92d20; box-shadow:0 0 0 1px rgba(217,45,32,.1); }
          .cfa-page .cfa-condition-builder { display:grid; gap:10px; padding:12px; border:1px solid #e1e4e8; border-radius:9px; background:#fff; }
          .cfa-page .cfa-condition-builder-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }
          .cfa-page .cfa-condition-builder-head h3 { margin:0; color:#2b3036; font-size:12px; font-weight:680; }
          .cfa-page .cfa-condition-builder-head h3:focus { outline:none; }
          .cfa-page .cfa-condition-builder-head p { margin:3px 0 0; color:#707780; font-size:10px; line-height:1.4; }
          .cfa-page .cfa-group-logic { gap:6px; }
          .cfa-page .cfa-group-logic--overall { display:flex; align-items:center; flex-wrap:wrap; padding-bottom:9px; border-bottom:1px solid #eef0f2; }
          .cfa-page .cfa-condition-groups { gap:8px; }
          .cfa-page .cfa-condition-group { padding:9px; border:1px solid #e6e8eb; border-radius:8px; background:#fafbfc; }
          .cfa-page .cfa-group-title { font-size:10px; }
          .cfa-page .cfa-logic-btn { min-height:27px; padding:5px 8px; font-size:9px; }
          .cfa-page .cfa-condition-row { grid-template-columns:minmax(130px,1.1fr) minmax(120px,.9fr) minmax(120px,.9fr) 27px; gap:6px; padding:6px; }
          .cfa-page .cfa-condition-row select,.cfa-page .cfa-condition-row input { min-height:32px; padding:6px 8px; font-size:10px; }
          .cfa-page .cfa-condition-empty { padding:8px; color:#79818a; font-size:10px; }
          .cfa-page .cfa-add-condition { min-height:29px; margin-top:7px; padding:5px 9px; font-size:10px; }
          .cfa-page .cfa-condition-builder-foot { display:flex; align-items:center; flex-wrap:wrap; gap:10px; }
          .cfa-page .cfa-condition-builder-foot > .cfa-button { min-height:30px; padding:6px 9px; font-size:10px; }
          .cfa-page .cfa-advanced { border:1px solid #e1e4e8; border-radius:9px; background:#fff; }
          .cfa-page .cfa-advanced > summary { display:flex; align-items:center; justify-content:space-between; gap:12px; min-height:48px; padding:9px 12px; color:#30353b; cursor:pointer; list-style:none; }
          .cfa-page .cfa-advanced > summary::-webkit-details-marker { display:none; }
          .cfa-page .cfa-advanced > summary > span:first-child { display:grid; gap:2px; min-width:0; }
          .cfa-page .cfa-advanced > summary strong { color:#30353b; font-size:11px; font-weight:650; }
          .cfa-page .cfa-advanced > summary small { color:#777f87; font-size:9px; line-height:1.35; }
          .cfa-page .cfa-advanced > summary:hover { background:#faf9fd; }
          .cfa-page .cfa-advanced-toggle { display:grid; width:23px; height:23px; flex:0 0 23px; place-items:center; border:1px solid #e2e4e8; border-radius:6px; color:#5c43aa; font-size:15px; }
          .cfa-page .cfa-advanced[open] > summary { border-bottom:1px solid #eceef1; background:#fbfaff; }
          .cfa-page .cfa-advanced[open] .cfa-advanced-toggle { background:#f1edfc; }
          .cfa-page .cfa-advanced-content { padding:12px; }
          .cfa-page .cfa-advanced-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
          .cfa-page .cfa-picker-clear { min-height:27px; padding:5px 8px; font-size:9px; }
          .cfa-page .cfa-product-box { border-radius:8px; }
          .cfa-page .cfa-product-search { display:flex; gap:7px; padding:8px; }
          .cfa-page .cfa-product-search input { min-width:0; min-height:33px; }
          .cfa-page .cfa-product-list { max-height:180px; }
          .cfa-page .cfa-product-item { padding:7px 9px; }
          .cfa-page .cfa-product-name { font-size:10px; }
          .cfa-page .cfa-product-handle { font-size:9px; }
          .cfa-page .cfa-picker-more { padding:7px; text-align:center; }
          .cfa-page .cfa-reward-basics { gap:12px; }
          .cfa-page .cfa-reward-type-picker { gap:8px; }
          .cfa-page .cfa-reward-type-card { min-height:60px; padding:9px 11px; }
          .cfa-page .cfa-reward-type-icon { width:29px; height:29px; flex-basis:29px; font-size:14px; }
          .cfa-page .cfa-preview { padding:12px 14px; }
          .cfa-page .cfa-preview-label,.cfa-page .cfa-preview-description { font-size:10px; }
          .cfa-page .cfa-preview-amount { font-size:22px; }
          .cfa-page .cfa-modal-foot { position:static; flex:0 0 auto; min-height:58px; padding:10px 22px; border-top:1px solid #e9ebee; background:#fff; box-shadow:0 -2px 7px rgba(16,24,40,.025); }
          .cfa-page .cfa-modal-foot .cfa-button { min-height:35px; padding:7px 13px; font-size:11px; }
          @media (max-width:760px) {
            .cfa-page .cfa-modal { width:calc(100vw - 16px); height:calc(100dvh - 16px); max-height:calc(100dvh - 16px); }
            .cfa-page .cfa-modal-head { padding:13px 15px; }
            .cfa-page .cfa-progress { gap:5px; padding:10px 14px 0; }
            .cfa-page .cfa-progress-item { justify-content:center; gap:5px; padding:5px 2px 8px; font-size:10px; }
            .cfa-page .cfa-progress-caption { padding:5px 16px 0; font-size:9px; }
            .cfa-page .cfa-builder-error { margin:8px 14px 0; padding:8px 9px; }
            .cfa-page .cfa-modal-body { padding:13px 14px 18px; }
            .cfa-page .cfa-modal-foot { padding:9px 14px; }
            .cfa-page .cfa-template-grid { grid-template-columns:repeat(2,minmax(0,1fr)); gap:7px; }
            .cfa-page .cfa-template-button { min-height:66px; padding:8px; }
            .cfa-page .cfa-advanced-grid { grid-template-columns:1fr; }
            .cfa-page .cfa-condition-row { grid-template-columns:minmax(0,1fr) minmax(0,1fr); }
            .cfa-page .cfa-condition-row select:first-child { grid-column:1 / -1; }
            .cfa-page .cfa-condition-row .cfa-remove { justify-self:end; }
            .cfa-page .cfa-preview-input-grid,.cfa-page .cfa-review-grid { grid-template-columns:1fr; }
          }
          @media (max-width:420px) {
            .cfa-page .cfa-progress-item { flex-direction:column; gap:3px; min-height:46px; font-size:9px; }
            .cfa-page .cfa-modal-title { font-size:15px; }
            .cfa-page .cfa-template-grid,.cfa-page .cfa-reward-type-picker { grid-template-columns:1fr; }
            .cfa-page .cfa-condition-builder-head { flex-direction:column; }
          }


          /* Rewards table: keep all seven columns inside the available row width. */
          .cfa-page .cfa-table-wrap {
            width: 100% !important;
            max-width: 100% !important;
            min-width: 0 !important;
            overflow: visible !important;
          }
          .cfa-page .cfa-table {
            width: 100% !important;
            max-width: 100% !important;
            min-width: 0 !important;
            table-layout: fixed !important;
          }
          .cfa-page .cfa-table th,
          .cfa-page .cfa-table td {
            box-sizing: border-box !important;
            min-width: 0 !important;
          }
          .cfa-page .cfa-table th:nth-child(1),
          .cfa-page .cfa-table td:nth-child(1) { width: 17% !important; }
          .cfa-page .cfa-table th:nth-child(2),
          .cfa-page .cfa-table td:nth-child(2) { width: 17% !important; }
          .cfa-page .cfa-table th:nth-child(3),
          .cfa-page .cfa-table td:nth-child(3) { width: 13% !important; }
          .cfa-page .cfa-table th:nth-child(4),
          .cfa-page .cfa-table td:nth-child(4) { width: 13% !important; }
          .cfa-page .cfa-table th:nth-child(5),
          .cfa-page .cfa-table td:nth-child(5) { width: 10% !important; }
          .cfa-page .cfa-table th:nth-child(6),
          .cfa-page .cfa-table td:nth-child(6) { width: 10% !important; }
          .cfa-page .cfa-table th:nth-child(7),
          .cfa-page .cfa-table td:nth-child(7) {
            width: 20% !important;
            white-space: nowrap !important;
          }
          .cfa-page .cfa-priority-cell {
            min-width: 0 !important;
            gap: 5px !important;
          }
          .cfa-page .cfa-priority-value {
            flex: 0 0 auto;
            white-space: nowrap;
          }
          .cfa-page .cfa-actions {
            display: flex !important;
            width: 100% !important;
            min-width: 0 !important;
            align-items: center !important;
            justify-content: flex-end !important;
            flex-wrap: nowrap !important;
            gap: 5px !important;
          }
          .cfa-page .cfa-actions .cfa-edit-button {
            min-width: 52px;
            padding-inline: 8px;
          }
          .cfa-page .cfa-actions .cfa-button--quiet {
            min-width: 78px;
            padding-inline: 8px;
          }
          .cfa-page .cfa-actions .cfa-more {
            flex: 0 0 31px !important;
          }
          @media (max-width: 980px) {
            .cfa-page .cfa-table { display: block !important; min-width: 0 !important; }
            .cfa-page .cfa-table td:nth-child(1),
            .cfa-page .cfa-table td:nth-child(2),
            .cfa-page .cfa-table td:nth-child(3),
            .cfa-page .cfa-table td:nth-child(4),
            .cfa-page .cfa-table td:nth-child(5),
            .cfa-page .cfa-table td:nth-child(6),
            .cfa-page .cfa-table td:nth-child(7) {
              width: auto !important;
            }
            .cfa-page .cfa-actions { justify-content: flex-start !important; }
          }

        `}</style>

        <header className="cfa-head">
          <div>
            <div className="cfa-kicker">Store credit rewards</div>
            <h1 className="cfa-title">Rewards</h1>
            <p className="cfa-subtitle">
              Create and manage your customer reward programs.
            </p>
          </div>

          <div className="cfa-head-actions">
            <button
              className="cfa-button cfa-button--primary"
              onClick={openCreate}
            >
              + Create reward
            </button>
          </div>
        </header>

        {notice && !builderOpen && (
          <div
            className={`cfa-notice ${
              notice.type === "success"
                ? "cfa-notice--success"
                : "cfa-notice--error"
            }`}
            role="status"
          >
            {notice.message}
          </div>
        )}

        {showWidgetNextStep && (
          <section className="cfa-next-step" aria-label="Next step">
            <div className="cfa-next-step-copy">
              <strong>Your reward is saved.</strong>
              <span>Next, check that your storefront widget is set up so customers can discover their rewards.</span>
            </div>
            <a className="cfa-next-step-link" href="/app/promotional-widgets">Open Widgets <span aria-hidden="true">→</span></a>
          </section>
        )}

        <section className="cfa-stats">
          <article className="cfa-stat">
            <div className="cfa-stat-label">Total programs</div>
            <div className="cfa-stat-value">
              {data.rules.filter((rule) => !rule.archivedAt).length}
            </div>
            <div className="cfa-stat-note">All saved reward rules</div>
          </article>

          <article className="cfa-stat">
            <div className="cfa-stat-label">Active</div>
            <div className="cfa-stat-value">{activeRules.length}</div>
            <div className="cfa-stat-note">Enabled rules</div>
          </article>

          <article className="cfa-stat">
            <div className="cfa-stat-label">Paused</div>
            <div className="cfa-stat-value">{pausedRules.length}</div>
            <div className="cfa-stat-note">Temporarily disabled</div>
          </article>
        </section>

        <div className="cfa-tools">
          <input
            className="cfa-search"
            type="search"
            placeholder="Search reward programs..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search automations"
          />

          <div className="cfa-tabs" aria-label="Filter automations">
            {([
              ["ALL", "All"],
              ["ACTIVE", "Active"],
              ["PAUSED", "Paused"],
              ["ARCHIVED", "Archived"],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className="cfa-tab"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <section className="cfa-list">
          <div className="cfa-list-head">
            <div className="cfa-list-title">Reward programs</div>
            <div className="cfa-list-meta">
              <span className="cfa-muted">{filteredRules.length} shown</span>
              <span className="cfa-priority-hint">
                {canReorderRules
                  ? "Drag rewards or use the arrows to change evaluation order. Lower priorities run first."
                  : filter !== "ALL" || search.trim()
                    ? "Clear search and choose All to reorder reward priorities."
                    : ""}
              </span>
            </div>
          </div>

          {filteredRules.length === 0 ? (
            <div className="cfa-empty">
              <div className="cfa-empty-mark">✦</div>
              <div className="cfa-empty-title">
                {data.rules.length === 0
                  ? "Create your first reward program"
                  : "No matching programs"}
              </div>
              <p className="cfa-empty-text">
                {data.rules.length === 0
                  ? "Create a trigger, qualifying conditions and a store-credit reward."
                  : "Try a different search or filter."}
              </p>
              {data.rules.length === 0 && (
                <button
                  className="cfa-button cfa-button--primary"
                  onClick={openCreate}
                >
                  Create reward
                </button>
              )}
            </div>
          ) : (
            <div className="cfa-table-wrap">
              <table className="cfa-table">
                <thead>
                  <tr>
                    <th>Reward priority</th>
                    <th>Program</th>
                    <th>Trigger</th>
                    <th>Reward</th>
                    <th>Expiry</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>

                <tbody>
                  {filteredRules.map((rule) => {
                    const archived = Boolean(rule.archivedAt);

                    const priorityPosition = priorityPositionByRuleId.get(rule.id);
                    const dragEnabled = canReorderRules && !archived && !busy;

                    return (
                      <tr
                        key={rule.id}
                        className={[
                          "cfa-rule-row",
                          dragOverRuleId === rule.id ? "cfa-rule-row--drop-target" : "",
                          draggingRuleId === rule.id ? "cfa-rule-row--dragging" : "",
                        ].filter(Boolean).join(" ")}
                        onDragOver={canReorderRules && !archived ? (event) => {
                          event.preventDefault();
                          event.dataTransfer.dropEffect = "move";
                          setDragOverRuleId(rule.id);
                        } : undefined}
                        onDrop={canReorderRules && !archived ? (event) => handleRuleDrop(event, rule.id) : undefined}
                      >
                        <td data-label="Reward priority">
                          {archived ? (
                            <span className="cfa-priority-archived">Archived</span>
                          ) : (
                            <div className="cfa-priority-cell">
                              <button
                                type="button"
                                className="cfa-priority-handle"
                                draggable={dragEnabled}
                                disabled={!canReorderRules || busy}
                                onDragStart={(event) => handleRuleDragStart(event, rule.id)}
                                onDragEnd={() => { setDraggingRuleId(null); setDragOverRuleId(null); }}
                                aria-label={"Drag to change priority for " + rule.name}
                                title={canReorderRules ? "Drag to change reward priority" : "Choose All and clear search to reorder"}
                              >
                                <span aria-hidden="true">⠿</span>
                              </button>
                              <span className="cfa-priority-value">Priority {rule.priority}</span>
                              {canReorderRules && (
                                <span className="cfa-priority-moves">
                                  <button type="button" disabled={busy || priorityPosition === 1} onClick={() => moveRule(rule.id, -1)} aria-label={"Move " + rule.name + " up"} title="Move up">↑</button>
                                  <button type="button" disabled={busy || priorityPosition === reorderableRules.length} onClick={() => moveRule(rule.id, 1)} aria-label={"Move " + rule.name + " down"} title="Move down">↓</button>
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td data-label="Program">
                          <button type="button" className="cfa-rule-name cfa-rule-name-link" onClick={() => setDetailsRuleId(rule.id)} aria-label={"View details for " + rule.name}>
                            {rule.name}
                          </button>
                          {rule.description && <div className="cfa-rule-desc">{rule.description}</div>}
                          <div className="cfa-muted" style={{ marginTop: 4 }}>Created {shortDate(rule.createdAt, data.timeZone)}</div>
                        </td>
                        <td data-label="Trigger">{formatTrigger(rule.trigger)}</td>
                        <td data-label="Reward"><span className="cfa-reward-value">{formatReward(rule, data.currencyCode)}</span></td>
                        <td data-label="Expiry">
                          <span
                            className="cfa-expiry-value"
                            title={rule.expiryDays == null ? "Store credit does not expire." : `Credit expires ${rule.expiryDays} days after it is issued.`}
                          >
                            {rule.expiryDays == null ? "No expiry" : `${rule.expiryDays} days`}
                          </span>
                        </td>
                        <td data-label="Status">
                          <span className={"cfa-status " + (archived ? "cfa-status--archived" : rule.enabled ? "" : "cfa-status--paused")}>
                            {archived ? "Archived" : rule.enabled ? "Active" : "Paused"}
                          </span>
                        </td>
                        <td data-label="Actions">
                          <div className="cfa-actions">
                            {!archived ? (
                              <>
                                <button type="button" className="cfa-button cfa-button--primary cfa-edit-button" disabled={busy} onClick={() => openEdit(rule)}>Edit</button>
                                <details className="cfa-more">
                                  <summary aria-label={"More actions for " + rule.name} title="More actions">•••</summary>
                                  <div className="cfa-more-menu">
                                    <button type="button" disabled={busy} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); duplicateRule(rule); }}>Duplicate</button>
                                    <button type="button" disabled={busy} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); toggleRule(rule); }}>{rule.enabled ? "Pause reward" : "Activate reward"}</button>
                                    <button type="button" disabled={busy} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); archiveRule(rule); }}>Archive</button>
                                    <button type="button" className="is-danger" disabled={busy || rule.enabled} title={rule.enabled ? "Pause this reward before deleting it." : "Financial grant and transaction history will be retained."} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); deleteRule(rule); }}>Delete permanently</button>
                                  </div>
                                </details>
                              </>
                            ) : (
                              <>
                                <button className="cfa-button cfa-button--quiet" type="button" disabled={busy} onClick={() => restoreRule(rule)}>Restore</button>
                                <details className="cfa-more">
                                  <summary aria-label={"More actions for " + rule.name} title="More actions">•••</summary>
                                  <div className="cfa-more-menu">
                                    <button type="button" disabled={busy} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); duplicateRule(rule); }}>Duplicate</button>
                                    <button type="button" className="is-danger" disabled={busy || rule.enabled} title="Financial grant and transaction history will be retained." onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); deleteRule(rule); }}>Delete permanently</button>
                                  </div>
                                </details>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {detailsRule && (
          <div className="cfa-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetailsRuleId(null); }}>
            <section className="cfa-modal cfa-details-modal" role="dialog" aria-modal="true" aria-labelledby="cfa-details-title">
              <header className="cfa-modal-head">
                <div>
                  <div className="cfa-modal-title" id="cfa-details-title">{detailsRule.name}</div>
                  <div className="cfa-modal-subtitle">Reward program details and saved settings</div>
                </div>
                <button className="cfa-close" type="button" onClick={() => setDetailsRuleId(null)} aria-label="Close reward details">×</button>
              </header>
              <div className="cfa-modal-body">
                <div className="cfa-detail-topline">
                  <span className={"cfa-status " + (detailsRule.archivedAt ? "cfa-status--archived" : detailsRule.enabled ? "" : "cfa-status--paused")}>{detailsRule.archivedAt ? "Archived" : detailsRule.enabled ? "Active" : "Paused"}</span>
                  <span className="cfa-muted">Created {shortDate(detailsRule.createdAt, data.timeZone)}</span>
                </div>
                {detailsRule.description && <p className="cfa-detail-description">{detailsRule.description}</p>}
                <div className="cfa-detail-grid">
                  <div><span>Trigger</span><strong>{formatTrigger(detailsRule.trigger)}</strong></div>
                  <div><span>Reward</span><strong>{formatReward(detailsRule, data.currencyCode)}</strong></div>
                  <div><span>Calculation basis</span><strong>{detailsRule.rewardBase === "ELIGIBLE_ITEMS" || detailsRule.productMode !== "ALL" || detailsRule.collectionMode !== "ALL" ? "Eligible product subtotal" : "Entire order subtotal"}</strong></div>
                  <div><span>Minimum order value</span><strong>{detailsRule.minimumOrderValue ? formatMoney(detailsRule.minimumOrderValue, data.currencyCode) : "No minimum"}</strong></div>
                  <div><span>Maximum reward</span><strong>{detailsRule.maximumReward ? formatMoney(detailsRule.maximumReward, data.currencyCode) : "No cap"}</strong></div>
                  <div><span>Credit expiry</span><strong>{detailsRule.expiryDays ? detailsRule.expiryDays + " days" : "Never expires"}</strong></div>
                  <div><span>Products</span><strong>{detailsRule.productMode === "ALL" ? "All products" : (detailsRule.productMode === "INCLUDE" ? "Selected products only" : "All except selected") + " · " + detailsRule.productIds.length + " selected"}</strong></div>
                  <div><span>Collections</span><strong>{detailsRule.collectionMode === "ALL" ? "All collections" : (detailsRule.collectionMode === "INCLUDE" ? "Selected collections only" : "All except selected") + " · " + detailsRule.collectionIds.length + " selected"}</strong></div>
                  <div><span>Schedule</span><strong>{detailsRule.startsOn || detailsRule.endsOn ? (detailsRule.startsOn || "No start") + " – " + (detailsRule.endsOn || "No end") : "Always available"}</strong></div>
                  <div><span>Schedule timezone</span><strong>{detailsRule.scheduleTimeZone || data.timeZone}</strong></div>
                  <div><span>Prepaid orders only</span><strong>{detailsRule.requirePrepaid ? "Yes" : "No"}</strong></div>
                  <div><span>Customer notification</span><strong>{detailsRule.notifyCustomer ? "Enabled" : "Disabled"}</strong></div>
                  <div><span>Priority</span><strong>{detailsRule.priority} <small>(lower runs first)</small></strong></div>
                </div>
                <section className="cfa-detail-section">
                  <h3>Eligibility conditions</h3>
                  <div className="cfa-muted">{conditionSummary(detailsRule.conditions)}</div>
                  {detailsRule.conditions.groups.filter((group) => group.rules.length > 0).length === 0 ? (
                    <p>No additional conditions. Orders that meet the trigger and product settings can qualify.</p>
                  ) : (
                    <div className="cfa-detail-condition-groups">
                      {detailsRule.conditions.groups.filter((group) => group.rules.length > 0).map((group, groupIndex) => (
                        <div className="cfa-detail-condition-group" key={groupIndex}>
                          <span>Group {groupIndex + 1} · Match {group.logic === "AND" ? "all" : "any"}</span>
                          {group.rules.map((condition, conditionIndex) => {
                            const conditionLabel = CONDITION_FIELDS.find((field) => field.value === condition.field)?.label ?? humanize(condition.field);
                            const conditionValue = condition.field === "ORDER_SUBTOTAL" ? formatMoney(condition.value, data.currencyCode) : condition.field === "PAYMENT_STATUS" ? humanize(condition.value) : condition.value;
                            return <div key={conditionIndex}>{conditionLabel} {humanize(condition.operator).toLowerCase()} <strong>{conditionValue}</strong></div>;
                          })}
                        </div>
                      ))}
                      <p className="cfa-help">Across groups: match {detailsRule.conditions.logic === "AND" ? "all groups" : "any group"}.</p>
                    </div>
                  )}
                </section>
              </div>
              <footer className="cfa-modal-foot">
                <button type="button" className="cfa-button" onClick={() => setDetailsRuleId(null)}>Close</button>
                {!detailsRule.archivedAt && <button type="button" className="cfa-button cfa-button--primary" onClick={() => openEdit(detailsRule)}>Edit reward</button>}
              </footer>
            </section>
          </div>
        )}

        {confirmation && (
          <div className="cfa-overlay cfa-confirm-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setConfirmation(null); }}>
            <section className="cfa-modal cfa-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="cfa-confirm-title" aria-describedby="cfa-confirm-message">
              <header className="cfa-modal-head">
                <div>
                  <div className="cfa-modal-title" id="cfa-confirm-title">{confirmation.title}</div>
                  <div className="cfa-modal-subtitle">Please confirm this reward change.</div>
                </div>
                <button className="cfa-close" type="button" onClick={() => setConfirmation(null)} disabled={busy} aria-label="Close confirmation">×</button>
              </header>
              <div className="cfa-confirm-body"><p id="cfa-confirm-message">{confirmation.message}</p></div>
              <footer className="cfa-modal-foot">
                <button type="button" className="cfa-button" onClick={() => setConfirmation(null)} disabled={busy}>Cancel</button>
                <button type="button" className={"cfa-button cfa-button--primary " + (confirmation.tone === "danger" ? "cfa-button--confirm-danger" : "")} onClick={confirmPendingAction} disabled={busy}>{busy ? "Processing..." : confirmation.confirmLabel}</button>
              </footer>
            </section>
          </div>
        )}

        {builderOpen && (
          <div
            className="cfa-overlay"
            role="presentation"
            onMouseDown={(event) => {
              if (
                event.target === event.currentTarget &&
                !busy
              ) {
                closeBuilder();
              }
            }}
          >
            <section
              className="cfa-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="cfa-dialog-title"
            >
              <header className="cfa-modal-head">
                <div>
                  <div className="cfa-modal-title" id="cfa-dialog-title">
                    {editingRuleId ? "Edit reward" : "Create Reward"}
                  </div>
                  <div className="cfa-modal-subtitle">
                    Configure when customers earn store credit, who qualifies and how much they receive.
                  </div>
                </div>

                <button
                  type="button"
                  className="cfa-close"
                  onClick={closeBuilder}
                  disabled={busy}
                  aria-label="Close"
                >
                  ×
                </button>
              </header>

              <nav className="cfa-progress" aria-label="Reward setup steps">
                {[
                  ["1", "Trigger"],
                  ["2", "Conditions"],
                  ["3", "Reward"],
                ].map(([number, label], index) => (
                  <button
                    key={number}
                    type="button"
                    className={"cfa-progress-item " + (step === index + 1 ? "cfa-progress-item--active" : step > index + 1 ? "cfa-progress-item--complete" : "cfa-progress-item--upcoming")}
                    aria-current={step === index + 1 ? "step" : undefined}
                    aria-label={`Go to ${label} step`}
                    disabled={busy}
                    onClick={() => navigateToStep(index + 1)}
                  >
                    <span className="cfa-step-dot">{step > index + 1 ? "✓" : number}</span>
                    <span>{label}</span>
                  </button>
                ))}
              </nav>
              <div className="cfa-progress-caption">Step {step} of 3 · Your entries are kept when you move between steps.</div>

              {builderError && (
                <div className="cfa-builder-error" role="alert" aria-live="assertive">
                  <span aria-hidden="true">!</span>
                  <span>{builderError}</span>
                </div>
              )}

              <div className="cfa-modal-body">
                {step === 1 && (
                  <>
                    <div className="cfa-step-heading">
                      Choose the trigger
                    </div>
                    <div className="cfa-step-help">
                      This event starts the reward evaluation.
                    </div>

                    {!editingRuleId ? (
                      <section className="cfa-field cfa-field--full" aria-label="Reward templates">
                        <div className="cfa-label">Choose a starting point</div>
                        <p className="cfa-template-intro">Choose a starting point for your reward program. You can customize the settings before saving.</p>
                        <div className="cfa-template-grid">
                          {RULE_TEMPLATES.map((template) => (
                            <button className={"cfa-template-button " + (selectedTemplateId === template.id ? "is-selected" : "")} type="button" key={template.id} aria-pressed={selectedTemplateId === template.id} onClick={() => applyTemplate(template.id)}>
                              <span className="cfa-template-topline"><strong>{template.name}</strong>{selectedTemplateId === template.id && <span className="cfa-template-check" aria-label="Selected">✓</span>}</span>
                              <span>{template.description}</span>
                            </button>
                          ))}
                          <button className={"cfa-template-button cfa-template-scratch " + (selectedTemplateId === "scratch" ? "is-selected" : "")} type="button" aria-pressed={selectedTemplateId === "scratch"} onClick={applyScratchTemplate}>
                            <span className="cfa-template-topline"><strong>Start from scratch</strong>{selectedTemplateId === "scratch" && <span className="cfa-template-check" aria-label="Selected">✓</span>}</span>
                            <span>Create your own reward using the supported trigger and eligibility settings.</span>
                          </button>
                        </div>
                        <span className="cfa-help">Templates are editable starting points, not fixed rules. New rewards are saved paused for review.</span>
                      </section>
                    ) : null}

                    <div className="cfa-form-grid">
                      <div className="cfa-field cfa-field--full">
                        <label className="cfa-label" htmlFor="cf-name">
                          Program name
                        </label>
                        <input
                          id="cf-name"
                          maxLength={100}
                          value={form.name}
                          aria-invalid={Boolean(fieldErrors.name)}
                          aria-describedby={fieldErrors.name ? "cf-name-error" : undefined}
                          onChange={(event) => {
                            clearFieldError("name");
                            setForm((current) => ({ ...current, name: event.target.value }));
                          }}
                          placeholder="e.g. 2% cashback on orders"
                        />
                        {fieldErrors.name && <span className="cfa-field-error" id="cf-name-error">{fieldErrors.name}</span>}
                      </div>

                      <div className="cfa-field cfa-field--full">
                        <label className="cfa-label" htmlFor="cf-description">
                          Description <span className="cfa-muted">(optional)</span>
                        </label>
                        <textarea
                          id="cf-description"
                          maxLength={500}
                          value={form.description}
                          onChange={(event) => {
                            setBuilderError(null);
                            setForm((current) => ({ ...current, description: event.target.value }));
                          }}
                          placeholder="Explain the purpose of this reward."
                        />
                      </div>

                      <div className="cfa-field cfa-field--full">
                        <span className="cfa-label">Trigger event</span>
                        <div className="cfa-trigger">
                          <div>
                            <div className="cfa-trigger-title">
                              Order fulfilled
                            </div>
                            <div className="cfa-trigger-help">
                              Reward evaluation runs after the order is fully fulfilled.
                            </div>
                          </div>
                          <span className="cfa-status">Only supported trigger</span>
                        </div>
                        <span className="cfa-help">
                          Order fulfilled is currently the only trigger supported by the active reward processor. Other triggers will appear only after their event handling is implemented and validated.
                        </span>
                      </div>
                    </div>
                  </>
                )}

                {step === 2 && (
                  <>
                    <div className="cfa-step-heading">Define qualifying conditions</div>
                    <div className="cfa-step-help">
                      Build the customer and order rules that decide who qualifies. Add one or more conditions and choose how they are combined.
                    </div>

                    <section className="cfa-condition-builder" aria-labelledby="cf-conditions-heading">
                      <div className="cfa-condition-builder-head">
                        <div>
                          <h3 id="cf-conditions-heading" tabIndex={-1}>Qualifying conditions</h3>
                          <p>Use AND to require every rule in a group, or OR to allow any rule in that group.</p>
                        </div>
                        <span className="cfa-muted">{form.conditions.groups.reduce((sum, group) => sum + group.rules.length, 0)} conditions</span>
                      </div>

                      <div className="cfa-group-logic cfa-group-logic--overall">
                        <span className="cfa-label">Across groups</span>
                        <button type="button" className="cfa-logic-btn" aria-pressed={form.conditions.logic === "AND"} onClick={() => { clearFieldError("conditions"); setForm((current) => ({ ...current, conditions: { ...current.conditions, logic: "AND" } })); }}>Match all groups</button>
                        <button type="button" className="cfa-logic-btn" aria-pressed={form.conditions.logic === "OR"} onClick={() => { clearFieldError("conditions"); setForm((current) => ({ ...current, conditions: { ...current.conditions, logic: "OR" } })); }}>Match any group</button>
                      </div>

                      <div className="cfa-condition-groups">
                        {form.conditions.groups.map((group, groupIndex) => (
                          <section className="cfa-condition-group" key={groupIndex}>
                            <div className="cfa-group-logic">
                              <strong className="cfa-group-title">Group {groupIndex + 1}</strong>
                              <button type="button" className="cfa-logic-btn" aria-pressed={group.logic === "AND"} onClick={() => { clearFieldError("conditions"); setConditionGroupLogic(groupIndex, "AND"); }}>Match all</button>
                              <button type="button" className="cfa-logic-btn" aria-pressed={group.logic === "OR"} onClick={() => { clearFieldError("conditions"); setConditionGroupLogic(groupIndex, "OR"); }}>Match any</button>
                              <button type="button" className="cfa-remove" aria-label={`Remove condition group ${groupIndex + 1}`} disabled={form.conditions.groups.length === 1} onClick={() => removeConditionGroup(groupIndex)}>×</button>
                            </div>

                            {group.rules.length > 0 ? (
                              <div className="cfa-condition-list">
                                {group.rules.map((condition, index) => (
                                  <div className="cfa-condition-row" key={index}>
                                    <select aria-label={`Group ${groupIndex + 1} condition ${index + 1} field`} value={condition.field} onChange={(event) => changeConditionField(groupIndex, index, event.target.value as ConditionField)}>
                                      {CONDITION_FIELDS.map((field) => <option key={field.value} value={field.value}>{field.label}</option>)}
                                    </select>
                                    <select aria-label={`Group ${groupIndex + 1} condition ${index + 1} operator`} value={condition.operator} onChange={(event) => updateCondition(groupIndex, index, { operator: event.target.value as ConditionOperator })}>
                                      {operatorsForField(condition.field).map((operator) => <option key={operator} value={operator}>{humanize(operator)}</option>)}
                                    </select>
                                    {condition.field === "PAYMENT_STATUS" ? (
                                      <select id={`cf-condition-value-${groupIndex}-${index}`} aria-label={`Group ${groupIndex + 1} condition ${index + 1} value`} value={condition.value} onChange={(event) => updateCondition(groupIndex, index, { value: event.target.value })}>
                                        <option value="PREPAID">Prepaid</option><option value="COD">COD</option><option value="UNKNOWN">Unknown</option>
                                      </select>
                                    ) : (
                                      <input id={`cf-condition-value-${groupIndex}-${index}`} aria-label={`Group ${groupIndex + 1} condition ${index + 1} value`} type={NUMERIC_FIELDS.has(condition.field) ? "number" : "text"} min={NUMERIC_FIELDS.has(condition.field) ? "0" : undefined} step={condition.field === "ORDER_SUBTOTAL" ? "0.01" : "1"} placeholder={condition.field === "SHIPPING_COUNTRY" ? "e.g. IN" : "Value"} value={condition.value} onChange={(event) => updateCondition(groupIndex, index, { value: event.target.value })} />
                                    )}
                                    <button className="cfa-remove" type="button" aria-label={`Remove group ${groupIndex + 1} condition ${index + 1}`} onClick={() => removeCondition(groupIndex, index)}>×</button>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="cfa-condition-empty">No condition added yet. Add a rule to make this group specific.</div>
                            )}

                            <button type="button" className="cfa-button cfa-add-condition" onClick={() => addCondition(groupIndex)} disabled={form.conditions.groups.reduce((sum, item) => sum + item.rules.length, 0) >= 20}>+ Add condition</button>
                          </section>
                        ))}
                      </div>

                      <div className="cfa-condition-builder-foot">
                        <button type="button" className="cfa-button" onClick={addConditionGroup} disabled={form.conditions.groups.length >= 10}>+ Add condition group</button>
                        <span className="cfa-help">Up to 20 conditions across 10 groups are supported.</span>
                      </div>
                      {fieldErrors.conditions && <span className="cfa-field-error" role="alert">{fieldErrors.conditions}</span>}
                    </section>

                    <details className="cfa-advanced">
                      <summary>
                        <span><strong>Advanced eligibility settings</strong><small>Minimum spend, product targeting and payment rules</small></span>
                        <span className="cfa-advanced-toggle">+</span>
                      </summary>
                      <div className="cfa-advanced-content">
                        <div className="cfa-advanced-grid">
                          <div className="cfa-field">
                            <label className="cfa-label" htmlFor="cf-minimum">Minimum order value ({data.currencyCode ?? "store currency"})</label>
                            <input id="cf-minimum" type="number" min="0" step="0.01" value={form.minimumOrderValue} aria-invalid={Boolean(fieldErrors.minimumOrderValue)} onChange={(event) => { clearFieldError("minimumOrderValue"); setForm((current) => ({ ...current, minimumOrderValue: event.target.value })); }} placeholder="No minimum" />
                            {fieldErrors.minimumOrderValue && <span className="cfa-field-error">{fieldErrors.minimumOrderValue}</span>}
                            <span className="cfa-help">The full order must meet this subtotal before the reward can qualify.</span>
                          </div>

                          <div className="cfa-field">
                            <label className="cfa-label" htmlFor="cf-product-mode">Product eligibility</label>
                            <select id="cf-product-mode" value={form.productMode} aria-invalid={Boolean(fieldErrors.productIds)} onChange={(event) => {
                              clearFieldError("productIds");
                              const productMode = event.target.value as FormState["productMode"];
                              if (productMode !== "ALL" && form.productMode === "ALL") loadProductCatalog("");
                              if (productMode === "ALL") setSelectedProducts([]);
                              setForm((current) => ({
                                ...current,
                                productMode,
                                productIds: productMode === "ALL" ? [] : current.productIds,
                                rewardBase: productMode === "ALL" ? current.rewardBase : "ELIGIBLE_ITEMS",
                              }));
                            }}>
                              <option value="ALL">All products</option>
                              <option value="INCLUDE">Selected products only</option>
                              <option value="EXCLUDE">Exclude selected products</option>
                            </select>
                          </div>

                          {form.productMode !== "ALL" && (
                            <div className="cfa-field cfa-field--full">
                              <span className="cfa-label">Select products ({form.productIds.length})</span>
                              {form.productIds.length > 0 && <button type="button" className="cfa-button cfa-picker-clear" onClick={() => { setSelectedProducts([]); setForm((current) => ({ ...current, productIds: [] })); clearFieldError("productIds"); }}>Clear selected products</button>}
                              <div className="cfa-product-box">
                                <form className="cfa-product-search" role="search" onSubmit={(event) => { event.preventDefault(); loadProductCatalog(productSearch); }}>
                                  <input type="search" value={productSearch} onChange={(event) => setProductSearch(event.target.value)} placeholder="Search the Shopify catalogue..." aria-label="Search Shopify products..." />
                                  <button type="submit" className="cfa-button" disabled={productsBusy}>Search</button>
                                </form>
                                <div className="cfa-product-list" aria-live="polite">
                                  {productsBusy && <div className="cfa-empty">Loading products from Shopify...</div>}
                                  {!productsBusy && productError && <div className="cfa-empty">{productError}<button type="button" className="cfa-button" onClick={() => loadProductCatalog(activeProductQuery)}>Retry</button></div>}
                                  {!productsBusy && !productError && products.length === 0 && <div className="cfa-empty">No matching products. Try another search term.</div>}
                                  {pickerProducts.map((product) => {
                                    const id = legacyProductId(product.id);
                                    return <div className="cfa-product-item" key={product.id}>
                                      <input id={`cf-product-${id}`} type="checkbox" aria-label={`Select ${product.title}`} checked={form.productIds.includes(id)} disabled={!form.productIds.includes(id) && form.productIds.length >= MAX_SELECTED_PRODUCTS} onChange={(event) => toggleProduct(id, event.target.checked)} />
                                      <label htmlFor={`cf-product-${id}`}><strong className="cfa-product-name">{product.title}</strong><small className="cfa-product-handle">/{product.handle}</small></label>
                                    </div>;
                                  })}
                                </div>
                                {hasMoreProducts && !productError && <div className="cfa-picker-more"><button type="button" className="cfa-button" onClick={loadMoreProducts} disabled={productsBusy}>{productsBusy ? "Loading..." : "Load more products"}</button></div>}
                              </div>
                              {fieldErrors.productIds && <span className="cfa-field-error" role="alert">{fieldErrors.productIds}</span>}
                              <span className="cfa-help">Selected product IDs stay saved when you change searches. Up to 500 products can be selected.</span>
                            </div>
                          )}

                          <div className="cfa-field">
                            <label className="cfa-label" htmlFor="cf-collection-mode">Collection eligibility</label>
                            <select id="cf-collection-mode" value={form.collectionMode} aria-invalid={Boolean(fieldErrors.collectionIds)} onChange={(event) => {
                              clearFieldError("collectionIds");
                              const collectionMode = event.target.value as FormState["collectionMode"];
                              if (collectionMode !== "ALL" && form.collectionMode === "ALL") loadCollectionCatalog("");
                              if (collectionMode === "ALL") setSelectedCollections([]);
                              setForm((current) => ({
                                ...current,
                                collectionMode,
                                collectionIds: collectionMode === "ALL" ? [] : current.collectionIds,
                                rewardBase: collectionMode === "ALL" && current.productMode === "ALL" ? current.rewardBase : "ELIGIBLE_ITEMS",
                              }));
                            }}>
                              <option value="ALL">All collections</option>
                              <option value="INCLUDE">Selected collections only</option>
                              <option value="EXCLUDE">Exclude selected collections</option>
                            </select>
                          </div>

                          {form.collectionMode !== "ALL" && (
                            <div className="cfa-field cfa-field--full">
                              <span className="cfa-label">Select collections ({form.collectionIds.length})</span>
                              {form.collectionIds.length > 0 && <button type="button" className="cfa-button cfa-picker-clear" onClick={() => { setSelectedCollections([]); setForm((current) => ({ ...current, collectionIds: [] })); clearFieldError("collectionIds"); }}>Clear selected collections</button>}
                              <div className="cfa-product-box">
                                <form className="cfa-product-search" role="search" onSubmit={(event) => { event.preventDefault(); loadCollectionCatalog(collectionSearch); }}>
                                  <input type="search" value={collectionSearch} onChange={(event) => setCollectionSearch(event.target.value)} placeholder="Search Shopify collections..." aria-label="Search Shopify collections" />
                                  <button type="submit" className="cfa-button" disabled={collectionsBusy}>Search</button>
                                </form>
                                <div className="cfa-product-list" aria-live="polite">
                                  {collectionsBusy && <div className="cfa-empty">Loading collections from Shopify...</div>}
                                  {!collectionsBusy && collectionError && <div className="cfa-empty">{collectionError}<button type="button" className="cfa-button" onClick={() => loadCollectionCatalog(activeCollectionQuery)}>Retry</button></div>}
                                  {!collectionsBusy && !collectionError && collections.length === 0 && <div className="cfa-empty">No matching collections. Try another search.</div>}
                                  {pickerCollections.map((collection) => {
                                    const id = legacyCollectionId(collection.id);
                                    return <div className="cfa-product-item" key={collection.id}>
                                      <input id={`cf-collection-${id}`} type="checkbox" aria-label={`Select ${collection.title}`} checked={form.collectionIds.includes(id)} disabled={!form.collectionIds.includes(id) && form.collectionIds.length >= 50} onChange={(event) => toggleCollection(id, event.target.checked)} />
                                      <label htmlFor={`cf-collection-${id}`}><strong className="cfa-product-name">{collection.title}</strong><small className="cfa-product-handle">/{collection.handle}</small></label>
                                    </div>;
                                  })}
                                </div>
                                {hasMoreCollections && !collectionError && <div className="cfa-picker-more"><button type="button" className="cfa-button" onClick={loadMoreCollections} disabled={collectionsBusy}>{collectionsBusy ? "Loading..." : "Load more collections"}</button></div>}
                              </div>
                              {fieldErrors.collectionIds && <span className="cfa-field-error" role="alert">{fieldErrors.collectionIds}</span>}
                              <span className="cfa-help">Up to 50 collections can be selected. Product and collection targeting both use eligible item value.</span>
                            </div>
                          )}

                          <div className="cfa-field">
                            <label className="cfa-label" htmlFor="cf-base">Calculate reward on</label>
                            <select id="cf-base" value={form.rewardBase} disabled={form.productMode !== "ALL" || form.collectionMode !== "ALL"} onChange={(event) => setForm((current) => ({ ...current, rewardBase: event.target.value as FormState["rewardBase"] }))}>
                              <option value="ORDER_SUBTOTAL">Entire order subtotal</option>
                              <option value="ELIGIBLE_ITEMS">Eligible product subtotal</option>
                            </select>
                            <span className="cfa-help">Targeted rewards automatically use the eligible product subtotal.</span>
                          </div>

                          <div className="cfa-field cfa-field--full">
                            <div className="cfa-check-row">
                              <input id="cf-require-prepaid" type="checkbox" checked={form.requirePrepaid} onChange={(event) => setForm((current) => ({ ...current, requirePrepaid: event.target.checked }))} />
                              <label className="cfa-check-content" htmlFor="cf-require-prepaid"><strong className="cfa-check-title">Prepaid orders only</strong><small className="cfa-check-help">Restrict the reward to orders identified as paid and not using a COD gateway.</small></label>
                            </div>
                          </div>
                        </div>
                      </div>
                    </details>
                  </>
                )}
                {step === 3 && (
                  <>
                    <div className="cfa-step-heading">Configure the reward</div>
                    <div className="cfa-step-help">Choose how much store credit a qualifying customer earns. Your example updates using the existing reward calculator.</div>

                    <div className="cfa-form-grid cfa-reward-basics">
                      <div className="cfa-field cfa-field--full">
                        <span className="cfa-label">How should customers earn credit?</span>
                        <div className="cfa-reward-type-picker" role="group" aria-label="Reward type">
                          <button type="button" className={"cfa-reward-type-card " + (form.rewardType === "PERCENTAGE" ? "is-selected" : "")} aria-pressed={form.rewardType === "PERCENTAGE"} onClick={() => { clearFieldError("rewardValue"); setForm((current) => ({ ...current, rewardType: "PERCENTAGE" })); }}>
                            <span className="cfa-reward-type-icon">%</span>
                            <span><strong>Percentage cashback</strong><small>Give customers a percentage of eligible order value.</small></span>
                            {form.rewardType === "PERCENTAGE" && <span className="cfa-template-check" aria-hidden="true">✓</span>}
                          </button>
                          <button type="button" className={"cfa-reward-type-card " + (form.rewardType === "FIXED" ? "is-selected" : "")} aria-pressed={form.rewardType === "FIXED"} onClick={() => { clearFieldError("rewardValue"); setForm((current) => ({ ...current, rewardType: "FIXED" })); }}>
                            <span className="cfa-reward-type-icon">₹</span>
                            <span><strong>Fixed store credit</strong><small>Give the same credit amount on every qualifying order.</small></span>
                            {form.rewardType === "FIXED" && <span className="cfa-template-check" aria-hidden="true">✓</span>}
                          </button>
                        </div>
                      </div>

                      <div className="cfa-field cfa-field--full">
                        <label className="cfa-label" htmlFor="cf-value">{form.rewardType === "PERCENTAGE" ? "Cashback percentage (%)" : `Credit amount (${data.currencyCode ?? "store currency"})`}</label>
                        <input id="cf-value" type="number" min="0.01" step="0.01" max={form.rewardType === "PERCENTAGE" ? "100" : undefined} value={form.rewardType === "PERCENTAGE" ? form.percentage : form.fixedAmount} aria-invalid={Boolean(fieldErrors.rewardValue)} aria-describedby={fieldErrors.rewardValue ? "cf-value-error" : undefined} onChange={(event) => { clearFieldError("rewardValue"); setForm((current) => ({ ...current, ...(current.rewardType === "PERCENTAGE" ? { percentage: event.target.value } : { fixedAmount: event.target.value }) })); }} />
                        {fieldErrors.rewardValue && <span className="cfa-field-error" id="cf-value-error">{fieldErrors.rewardValue}</span>}
                      </div>

                      {form.rewardType === "PERCENTAGE" && (
                      <div className="cfa-field cfa-field--full">
                        <div className="cfa-preview-input-grid">
                          <div className="cfa-field">
                            <label className="cfa-label" htmlFor="cf-sample-order">Example order value ({data.currencyCode ?? "store currency"})</label>
                            <input id="cf-sample-order" type="number" min="0.01" step="any" value={sampleOrderSubtotal} onChange={(event) => setSampleOrderSubtotal(event.target.value)} />
                          </div>
                          {previewUsesEligibleItems && (
                            <div className="cfa-field">
                              <label className="cfa-label" htmlFor="cf-sample-eligible">Estimated eligible product value ({data.currencyCode ?? "store currency"})</label>
                              <input id="cf-sample-eligible" type="number" min="0.01" step="any" max={sampleOrderSubtotal || undefined} value={sampleEligibleSubtotal} onChange={(event) => setSampleEligibleSubtotal(event.target.value)} />
                            </div>
                          )}
                        </div>
                        {previewUsesEligibleItems && <span className="cfa-help">For targeted rewards, enter the estimated part of this example order that contains eligible products or collections.</span>}
                        <div className="cfa-preview">
                          <div>
                            <div className="cfa-preview-label">Example calculation · {formatMoney(sampleOrderSubtotal, data.currencyCode)}</div>
                            <div className="cfa-preview-description">{form.percentage || "0"}% of {previewBasisLabel}</div>
                            <div className="cfa-preview-result-note" aria-live="polite">{previewResultText}</div>
                          </div>
                          <div className="cfa-preview-amount">{previewInputIsValid && previewCalculation ? formatMoney(previewReward, data.currencyCode) : "—"}</div>
                        </div>
                        <span className="cfa-help">Example only. Uses the same reward calculator, minimum, cap, currency precision and rounding as issuance. It does not test customer conditions, actual Shopify catalogue membership or the schedule.</span>
                      </div>
                      )}

                      <div className="cfa-field cfa-field--full">
                        <div className="cfa-check-row">
                          <input id="cf-notify-customer" type="checkbox" checked={form.notifyCustomer} onChange={(event) => setForm((current) => ({ ...current, notifyCustomer: event.target.checked }))} />
                          <label className="cfa-check-content" htmlFor="cf-notify-customer"><strong className="cfa-check-title">Notify customer when credit is issued</strong><small className="cfa-check-help">Use Shopify&apos;s native store-credit notification where supported.</small></label>
                        </div>
                      </div>
                    </div>

                    <details className="cfa-advanced">
                      <summary>
                        <span><strong>Reward limits</strong><small>Set an optional maximum credit amount per qualifying order</small></span>
                        <span className="cfa-advanced-toggle">+</span>
                      </summary>
                      <div className="cfa-advanced-content cfa-advanced-grid">
                        <div className="cfa-field">
                          <label className="cfa-label" htmlFor="cf-cap">Maximum reward ({data.currencyCode ?? "store currency"})</label>
                          <input id="cf-cap" type="number" min="0.01" step="0.01" value={form.maximumReward} aria-invalid={Boolean(fieldErrors.maximumReward)} onChange={(event) => { clearFieldError("maximumReward"); setForm((current) => ({ ...current, maximumReward: event.target.value })); }} placeholder="No cap" />
                          {fieldErrors.maximumReward && <span className="cfa-field-error">{fieldErrors.maximumReward}</span>}
                          <span className="cfa-help">Caps the credit amount for each qualifying order. Leave blank for no maximum.</span>
                        </div>
                      </div>
                    </details>

                    <details className="cfa-advanced">
                      <summary>
                        <span><strong>Reward validity and scheduling</strong><small>Set availability dates and credit expiry</small></span>
                        <span className="cfa-advanced-toggle">+</span>
                      </summary>
                      <div className="cfa-advanced-content cfa-advanced-grid">
                        <div className="cfa-field">
                          <label className="cfa-label" htmlFor="cf-starts-on">Starts on</label>
                          <input id="cf-starts-on" type="date" value={form.startsOn} onChange={(event) => { clearFieldError("startsOn"); setForm((current) => ({ ...current, startsOn: event.target.value })); }} />
                          <span className="cfa-help">Optional. Evaluated in {form.scheduleTimeZone || data.timeZone}.</span>
                        </div>
                        <div className="cfa-field">
                          <label className="cfa-label" htmlFor="cf-ends-on">Ends on</label>
                          <input id="cf-ends-on" type="date" value={form.endsOn} aria-invalid={Boolean(fieldErrors.endsOn)} onChange={(event) => { clearFieldError("endsOn"); setForm((current) => ({ ...current, endsOn: event.target.value })); }} />
                          {fieldErrors.endsOn && <span className="cfa-field-error">{fieldErrors.endsOn}</span>}
                          <span className="cfa-help">The end date is included in {form.scheduleTimeZone || data.timeZone}.</span>
                        </div>
                        <div className="cfa-field">
                          <label className="cfa-label" htmlFor="cf-expiry">Credit expiry</label>
                          <select
                            id="cf-expiry"
                            value={form.expiryDaysCustom ? "custom" : form.expiryDays}
                            onChange={(event) => {
                              const value = event.target.value;
                              clearFieldError("expiryDays");
                              setForm((current) => ({
                                ...current,
                                expiryDaysCustom: value === "custom",
                                expiryDays: value === "custom"
                                  ? (PRESET_EXPIRY_DAYS.includes(current.expiryDays) ? "" : current.expiryDays)
                                  : value,
                              }));
                            }}
                          >
                            <option value="">Never expires</option>
                            <option value="1">1 day</option>
                            <option value="7">7 days</option>
                            <option value="30">30 days</option>
                            <option value="60">60 days</option>
                            <option value="90">90 days</option>
                            <option value="180">180 days</option>
                            <option value="365">365 days</option>
                            <option value="730">2 years</option>
                            <option value="custom">Custom days</option>
                          </select>
                          {form.expiryDaysCustom && (
                            <div className="cfa-field">
                              <label className="cfa-label" htmlFor="cf-expiry-custom">Custom days</label>
                              <input id="cf-expiry-custom" type="number" min="1" max="3650" step="1" value={form.expiryDays} aria-invalid={Boolean(fieldErrors.expiryDays)} onChange={(event) => { clearFieldError("expiryDays"); setForm((current) => ({ ...current, expiryDays: event.target.value })); }} placeholder="Enter number of days" />
                              {fieldErrors.expiryDays && <span className="cfa-field-error">{fieldErrors.expiryDays}</span>}
                              <span className="cfa-help">Enter a whole number from 1 to 3650 days.</span>
                            </div>
                          )}
                        </div>
                      </div>
                    </details>

                    <details className="cfa-advanced">
                      <summary>
                        <span><strong>Priority and combinations</strong><small>Control which matching reward is evaluated first</small></span>
                        <span className="cfa-advanced-toggle">+</span>
                      </summary>
                      <div className="cfa-advanced-content cfa-advanced-grid">
                        <div className="cfa-field">
                          <label className="cfa-label" htmlFor="cf-priority">Rule priority</label>
                          <input id="cf-priority" type="number" min="0" max="100000" step="1" value={form.priority} aria-invalid={Boolean(fieldErrors.priority)} onChange={(event) => { clearFieldError("priority"); setForm((current) => ({ ...current, priority: event.target.value })); }} />
                          {fieldErrors.priority && <span className="cfa-field-error">{fieldErrors.priority}</span>}
                          <span className="cfa-help">Lower numbers are evaluated first. Only the first matching reward issues credit; reward stacking is not currently supported.</span>
                        </div>
                      </div>
                    </details>

                    <details className="cfa-advanced">
                      <summary>
                        <span><strong>Review reward summary</strong><small>Check the full configuration before saving</small></span>
                        <span className="cfa-advanced-toggle">+</span>
                      </summary>
                      <div className="cfa-advanced-content">
                        <section className="cfa-review-summary" aria-live="polite" aria-label="Final reward review">
                          <header className="cfa-review-summary-head">
                            <div><strong>Review your reward</strong><span>Confirm these settings before saving.</span></div>
                            <span className={"cfa-status " + (editingRuleId && editingRule?.enabled ? "" : "cfa-status--paused")}>{reviewStatusBadge}</span>
                          </header>
                          <dl className="cfa-review-grid">
                            <div><dt>Trigger</dt><dd>Order fulfilled</dd></div>
                            <div><dt>Eligibility</dt><dd>{reviewEligibilityText}</dd></div>
                            <div><dt>Calculation basis</dt><dd>{previewBasisLabel}</dd></div>
                            <div><dt>Reward</dt><dd>{liveRewardText}{form.maximumReward ? ` · Maximum ${formatMoney(form.maximumReward, data.currencyCode)}` : " · No maximum cap"}</dd></div>
                            <div><dt>Credit expiry</dt><dd>{form.expiryDays ? `${form.expiryDays} days after issue` : "Never expires"}</dd></div>
                            <div><dt>Customer notification</dt><dd>{form.notifyCustomer ? "Enabled · Shopify native notification where supported" : "Disabled"}</dd></div>
                            <div><dt>{editingRuleId ? "Current status" : "Initial status"}</dt><dd>{reviewStatusBadge}{editingRuleId ? " · Saving preserves this status" : " · New rewards are saved paused"}</dd></div>
                            <div><dt>Schedule</dt><dd>{reviewScheduleText}</dd></div>
                            <div><dt>Rule priority</dt><dd>{form.priority} · Lower numbers are evaluated first; only the first matching reward issues credit.</dd></div>
                          </dl>
                          <p className="cfa-review-status-note">{editingRuleId ? (editingRule?.enabled ? "Saving changes keeps this reward active." : "Saving changes keeps this reward paused.") : "New rewards are saved paused. You must activate the reward separately after reviewing it."}</p>
                        </section>
                      </div>
                    </details>
                  </>
                )}
              </div>

              <footer className="cfa-modal-foot">
                <button
                  type="button"
                  className="cfa-button"
                  onClick={closeBuilder}
                  disabled={busy}
                >
                  Cancel
                </button>

                <div className="cfa-foot-actions">
                  {step > 1 && (
                    <button
                      type="button"
                      className="cfa-button"
                      disabled={busy}
                      onClick={() => navigateToStep(step - 1)}
                    >
                      Back
                    </button>
                  )}

                  {step < 3 ? (
                    <button
                      type="button"
                      className="cfa-button cfa-button--primary"
                      onClick={() => navigateToStep(step + 1)}
                      disabled={busy}
                    >
                      Continue
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="cfa-button cfa-button--primary"
                      onClick={saveRule}
                      disabled={busy}
                    >
                      {busy
                        ? "Saving..."
                        : editingRuleId
                          ? "Save changes"
                          : "Save reward"}
                    </button>
                  )}
                </div>
              </footer>
            </section>
          </div>
        )}
      </div>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
