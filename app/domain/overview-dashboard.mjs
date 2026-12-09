export const OVERVIEW_WIDGET_PLACEMENTS = ["PRODUCT", "CART", "CHECKOUT", "CUSTOMER_PROFILE"];

/**
 * @param {{
 *   connectionVerified: boolean;
 *   storeConfigVerified: boolean;
 *   scopeStatuses?: Array<{ handle: string; status: string }>;
 *   emailMode?: string;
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

  const emailNeedsAttention =
    (emailMode === "CREDITFLOW_CUSTOM" && !emailProviderConfigured) ||
    (expiryReminderEnabled && (emailMode !== "CREDITFLOW_CUSTOM" || !emailProviderConfigured));

  let emailStatus = "CONFIGURED";
  let emailDescription = emailMode === "SHOPIFY_NATIVE"
    ? "Shopify reward notifications are selected."
    : "Custom reward emails are set up.";
  if (emailMode === "DISABLED") {
    emailStatus = "NOT_SET_UP";
    emailDescription = "Reward emails are turned off.";
  } else if (emailNeedsAttention) {
    emailStatus = "NEEDS_ATTENTION";
    emailDescription = "Reward email delivery needs setup.";
  } else if (expiryReminderEnabled) {
    emailDescription += " Expiry reminders are on.";
  }

  const widgetStatus = enabledPlacementCount === 0
    ? "NOT_SET_UP"
    : Number(activeRewardCount) === 0
      ? "NEEDS_ATTENTION"
      : "UNVERIFIED";
  const widgetDescription = enabledPlacementCount === 0
    ? "No reward displays are enabled. Choose where customers should see your reward message."
    : Number(activeRewardCount) === 0
      ? `${enabledPlacementCount} displays are enabled. Add an active reward before customers can see an estimate.`
      : `${enabledPlacementCount} reward displays are enabled. Check that your reward message is showing on your storefront.`;

  return [
    {
      key: "connection",
      label: "Shopify connected",
      status: connectionVerified && storeConfigVerified ? "CONNECTED" : "NEEDS_ATTENTION",
      description: connectionVerified
        ? storeConfigVerified
          ? "Your Shopify store is connected."
          : "Shopify is connected, but some store details need checking."
        : "Your Shopify connection needs checking.",
      href: "/app/setup",
      action: "Manage",
    },
    {
      key: "permissions",
      label: "Shopify access",
      status: allPermissionsVerified ? "CONFIGURED" : "NEEDS_ATTENTION",
      description: permissionStatusUnverified
        ? "Shopify access could not be confirmed. Review your setup."
        : `${verifiedScopes} of ${scopeStatuses.length} Shopify permissions are ready.`,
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
      label: "Storefront display",
      status: widgetStatus,
      description: widgetDescription,
      href: "/app/promotional-widgets",
      action: "Manage",
    },
  ];
}

export function getOverviewActivityPresentation(category) {
  const presentations = {
    CREDITFLOW_ISSUED: { description: "Pikmora Perks reward issued", kind: "CREDIT", label: "Credit" },
    OTHER_CREDIT: { description: "Customer Store Credit added", kind: "CREDIT", label: "Credit" },
    DEBIT_REVERT: { description: "Previous Store Credit debit reversed", kind: "CREDIT", label: "Credit" },
    REDEMPTION: { description: "Store Credit used at checkout", kind: "DEBIT", label: "Debit" },
    REFUND_REVERSAL: { description: "Reward credit adjusted after refund", kind: "DEBIT", label: "Debit" },
    EXPIRATION: { description: "Store Credit expired", kind: "DEBIT", label: "Debit" },
    OTHER_DEBIT: { description: "Customer Store Credit deducted", kind: "DEBIT", label: "Debit" },
    UNCLASSIFIED: { description: "Store Credit transaction", kind: "UNKNOWN", label: "Unclassified" },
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
