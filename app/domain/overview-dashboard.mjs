import { classifyStoreCreditTransaction } from "./store-credit-analytics.mjs";

export const OVERVIEW_WIDGET_PLACEMENTS = ["PRODUCT", "CART", "CHECKOUT"];

/**
 * @param {{
 *   connectionVerified: boolean;
 *   storeConfigVerified: boolean;
 *   scopeStatuses?: Array<{ handle: string; status: string }>;
 *   emailMode?: string;
 *   emailNotificationsEnabled?: boolean;
 *   emailProviderConfigured?: boolean;
 *   expiryReminderEnabled?: boolean;
 *   widgets?: Array<{ enabled: boolean; placements: string[] }>;
 *   activeRewardCount?: number;
 * }} options
 */
export function buildOverviewSetupStatuses({
  connectionVerified,
  storeConfigVerified,
  scopeStatuses = [],
  emailMode = "SHOPIFY_NATIVE",
  emailNotificationsEnabled = true,
  emailProviderConfigured = false,
  expiryReminderEnabled = false,
  widgets = [],
  activeRewardCount = 0,
}) {
  const verifiedScopes = scopeStatuses.filter((scope) => scope.status === "VERIFIED").length;
  const allPermissionsVerified = scopeStatuses.length > 0 && verifiedScopes === scopeStatuses.length;
  const permissionStatusUnverified = scopeStatuses.length === 0 ||
    scopeStatuses.every((scope) => scope.status === "UNVERIFIED");

  const enabledPlacements = new Set(
    widgets
      .filter((widget) => widget.enabled)
      .flatMap((widget) => Array.isArray(widget.placements) ? widget.placements : []),
  );
  const enabledPlacementCount = OVERVIEW_WIDGET_PLACEMENTS
    .filter((placement) => enabledPlacements.has(placement))
    .length;

  const effectiveEmailMode = emailNotificationsEnabled ? emailMode : "DISABLED";
  const emailNeedsAttention =
    (effectiveEmailMode === "CREDITFLOW_CUSTOM" && !emailProviderConfigured) ||
    (expiryReminderEnabled && (effectiveEmailMode !== "CREDITFLOW_CUSTOM" || !emailProviderConfigured));

  let emailStatus = "CONFIGURED";
  let emailDescription = effectiveEmailMode === "SHOPIFY_NATIVE"
    ? "Shopify default reward email is selected."
    : "Custom reward email delivery is configured.";
  if (effectiveEmailMode === "DISABLED") {
    emailStatus = "NOT_SET_UP";
    emailDescription = "Reward email notifications are turned off.";
  } else if (emailNeedsAttention) {
    emailStatus = "NEEDS_ATTENTION";
    emailDescription = "Reward email delivery needs attention.";
  } else if (expiryReminderEnabled) {
    emailDescription += " Expiry reminders are enabled.";
  }

  const widgetStatus = enabledPlacementCount === 0
    ? "NOT_SET_UP"
    : Number(activeRewardCount) === 0
      ? "NEEDS_ATTENTION"
      : "UNVERIFIED";
  const widgetDescription = enabledPlacementCount === 0
    ? "No reward displays are enabled. Choose where customers should see reward messages."
    : Number(activeRewardCount) === 0
      ? `${enabledPlacementCount} displays are enabled. Add an active reward program before showing a reward estimate.`
      : `${enabledPlacementCount} reward displays are enabled. Confirm the app blocks are visible in your storefront.`;

  return [
    {
      key: "connection",
      label: "Shopify connection",
      status: connectionVerified && storeConfigVerified ? "CONNECTED" : "NEEDS_ATTENTION",
      description: connectionVerified
        ? storeConfigVerified
          ? "Your Shopify store connection is verified."
          : "Shopify is connected, but some store details need checking."
        : "Your Shopify connection could not be verified.",
      href: "/app/setup",
      action: "Manage",
    },
    {
      key: "permissions",
      label: "Shopify permissions",
      status: allPermissionsVerified ? "CONFIGURED" : "NEEDS_ATTENTION",
      description: permissionStatusUnverified
        ? "Shopify permissions could not be confirmed. Review your setup."
        : `${verifiedScopes} of ${scopeStatuses.length} required permissions are ready.`,
      href: "/app/setup",
      action: "Review",
    },
    {
      key: "emails",
      label: "Reward emails",
      status: emailStatus,
      description: emailDescription,
      href: "/app/notifications",
      action: "Manage",
    },
    {
      key: "widgets",
      label: "Storefront widgets",
      status: widgetStatus,
      description: widgetDescription,
      href: "/app/promotional-widgets",
      action: "Manage",
    },
  ];
}

export function getOverviewActivityPresentation(category) {
  const presentations = {
    CREDITFLOW_ISSUED: {
      description: "Store credit issued",
      detail: "Reward for order purchase",
      kind: "CREDIT",
      label: "Credit issued",
    },
    OTHER_CREDIT: {
      description: "Store credit added",
      detail: "Additional credit added to a customer account",
      kind: "CREDIT",
      label: "Credit added",
    },
    DEBIT_REVERT: {
      description: "Store credit restored",
      detail: "A previous credit deduction was reversed",
      kind: "CREDIT",
      label: "Credit restored",
    },
    REDEMPTION: {
      description: "Credit redeemed",
      detail: "Used during checkout",
      kind: "DEBIT",
      label: "Redeemed",
    },
    REFUND_REVERSAL: {
      description: "Refund adjustment",
      detail: "Reward credit adjusted after a refund",
      kind: "DEBIT",
      label: "Refund adjustment",
    },
    EXPIRATION: {
      description: "Credit expired",
      detail: "Unused store credit reached its expiry date",
      kind: "DEBIT",
      label: "Expired",
    },
    OTHER_DEBIT: {
      description: "Store credit deducted",
      detail: "A store credit account adjustment",
      kind: "DEBIT",
      label: "Credit deducted",
    },
    UNCLASSIFIED: {
      description: "Store credit activity",
      detail: "Transaction type could not be classified",
      kind: "UNKNOWN",
      label: "Unclassified",
    },
  };
  return presentations[category] ?? presentations.UNCLASSIFIED;
}

export function getOverviewRewardIssuedTotal(summary, currencyCode) {
  const currency = String(currencyCode ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return { amount: "0", count: 0 };
  const issued = summary?.byCurrency?.[currency]?.CREDITFLOW_ISSUED;
  return {
    amount: typeof issued?.amount === "string" ? issued.amount : "0",
    count: Number.isInteger(issued?.count) && issued.count >= 0 ? issued.count : 0,
  };
}

export function getOverviewRedemptionTotal(summary, currencyCode, { available = true } = {}) {
  const currency = String(currencyCode ?? "").trim().toUpperCase();
  if (!available || !/^[A-Z]{3}$/.test(currency)) {
    return { amount: null, count: null, available: false };
  }
  const redeemed = summary?.byCurrency?.[currency]?.REDEMPTION;
  return {
    amount: typeof redeemed?.amount === "string" ? redeemed.amount : "0",
    count: Number.isInteger(redeemed?.count) && redeemed.count >= 0 ? redeemed.count : 0,
    available: true,
  };
}


/**
 * Builds a compact seven-point view from complete Shopify Store Credit
 * transaction history. Only Pikmora reward credits and checkout redemptions
 * are included; other account adjustments are deliberately excluded.
 *
 * @param {Array<{
 *   id?: string;
 *   __typename?: string;
 *   createdAt?: string;
 *   amount?: { amount?: string; currencyCode?: string } | null;
 *   event?: string;
 *   origin?: { __typename?: string } | null;
 * }>} transactions
 * @param {{
 *   currencyCode?: string | null;
 *   start?: Date | string;
 *   endExclusive?: Date | string;
 *   timeZone?: string;
 *   creditFlowTransactionIds?: Set<string>;
 *   refundReversalTransactionIds?: Set<string>;
 * }} options
 */
export function buildOverviewPerformanceSeries(transactions, {
  currencyCode,
  start,
  endExclusive,
  timeZone = "UTC",
  creditFlowTransactionIds = new Set(),
  refundReversalTransactionIds = new Set(),
} = {}) {
  const currency = String(currencyCode ?? "").trim().toUpperCase();
  const startMs = new Date(start ?? "").getTime();
  const endMs = new Date(endExclusive ?? "").getTime();
  if (!/^[A-Z]{3}$/.test(currency) || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return null;
  }

  const days = Math.max(1, Math.ceil((endMs - startMs) / 86400000));
  const bucketCount = Math.min(7, days);
  const duration = endMs - startMs;
  const labelFormatter = new Intl.DateTimeFormat("en-IN", {
    timeZone,
    day: "numeric",
    month: "short",
  });
  const buckets = Array.from({ length: bucketCount }, (_, index) => {
    const bucketStart = startMs + (duration * index) / bucketCount;
    return {
      label: labelFormatter.format(new Date(bucketStart)),
      issued: 0,
      redeemed: 0,
    };
  });

  for (const transaction of transactions ?? []) {
    const createdAt = new Date(transaction?.createdAt ?? "").getTime();
    if (!Number.isFinite(createdAt) || createdAt < startMs || createdAt >= endMs) continue;
    if (String(transaction?.amount?.currencyCode ?? "").toUpperCase() !== currency) continue;

    const category = classifyStoreCreditTransaction(transaction, {
      creditFlowTransactionIds,
      refundReversalTransactionIds,
    });
    if (category !== "CREDITFLOW_ISSUED" && category !== "REDEMPTION") continue;

    const amount = Math.abs(Number(transaction?.amount?.amount ?? 0));
    if (!Number.isFinite(amount)) continue;
    const bucketIndex = Math.min(
      bucketCount - 1,
      Math.max(0, Math.floor(((createdAt - startMs) / duration) * bucketCount)),
    );
    if (category === "CREDITFLOW_ISSUED") buckets[bucketIndex].issued += amount;
    if (category === "REDEMPTION") buckets[bucketIndex].redeemed += amount;
  }

  return buckets.map((bucket) => ({
    label: bucket.label,
    issued: Number(bucket.issued.toFixed(2)),
    redeemed: Number(bucket.redeemed.toFixed(2)),
  }));
}
