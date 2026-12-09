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
    ? "Shopify native Store Credit notifications are selected."
    : "Custom customer email delivery is configured.";
  if (emailMode === "DISABLED") {
    emailStatus = "NOT_SET_UP";
    emailDescription = "Reward and expiry emails are disabled.";
  } else if (emailNeedsAttention) {
    emailStatus = "NEEDS_ATTENTION";
    emailDescription = "Custom email delivery is selected, but the email provider is not fully configured.";
  } else if (expiryReminderEnabled) {
    emailDescription += " Expiry reminders are enabled.";
  }

  const widgetStatus = enabledPlacementCount === 0
    ? "NOT_SET_UP"
    : Number(activeRewardCount) === 0
      ? "NEEDS_ATTENTION"
      : "UNVERIFIED";
  const widgetDescription = enabledPlacementCount === 0
    ? "No storefront widget placements are enabled in Pikmora Perks."
    : Number(activeRewardCount) === 0
      ? `${enabledPlacementCount} placement(s) are enabled, but there is no active reward to display.`
      : `${enabledPlacementCount} of ${OVERVIEW_WIDGET_PLACEMENTS.length} placements are enabled in Pikmora Perks. Shopify theme app-block installation has not been verified.`;

  return [
    {
      key: "connection",
      label: "Shopify connection",
      status: connectionVerified && storeConfigVerified ? "CONNECTED" : "NEEDS_ATTENTION",
      description: connectionVerified
        ? storeConfigVerified
          ? "Shopify store details and connection were verified."
          : "Shopify responded, but some store details could not be verified."
        : "The Shopify Admin connection could not be verified.",
      href: "/app/setup",
      action: "Manage",
    },
    {
      key: "permissions",
      label: "Required permissions",
      status: allPermissionsVerified ? "CONFIGURED" : "NEEDS_ATTENTION",
      description: permissionStatusUnverified
        ? "Shopify did not return verifiable required permission details."
        : `${verifiedScopes} of ${scopeStatuses.length} required permissions verified.`,
      href: "/app/setup",
      action: "Review",
    },
    {
      key: "emails",
      label: "Customer emails",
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
