export const REQUIRED_ONBOARDING_SCOPES = [
  "read_orders",
  "read_all_orders",
  "read_customers",
  "read_products",
  "read_store_credit_accounts",
  "read_store_credit_account_transactions",
  "write_store_credit_account_transactions",
];

export const ONBOARDING_STEPS = [
  "permissions",
  "notifications",
  "automation",
  "review",
];

export function parseScopeList(value) {
  const values = Array.isArray(value) ? value : String(value ?? "").split(",");
  return [...new Set(values.map((item) => {
    if (typeof item === "string") return item.trim();
    if (item && typeof item.handle === "string") return item.handle.trim();
    return "";
  }).filter(Boolean))];
}

export function getScopeStatuses({ configuredScopes, grantedScopes, scopesVerified }) {
  const configured = new Set(parseScopeList(configuredScopes));
  const granted = new Set(parseScopeList(grantedScopes));

  return REQUIRED_ONBOARDING_SCOPES.map((handle) => {
    const isConfigured = configured.has(handle);
    const isGranted = granted.has(handle);
    const status = !isConfigured
      ? "NOT_CONFIGURED"
      : !scopesVerified
        ? "UNVERIFIED"
        : isGranted
          ? "VERIFIED"
          : "MISSING";

    return { handle, configured: isConfigured, granted: isGranted, status };
  });
}

export function getStoreCreditProbeStatuses({
  grantedScopes,
  scopesVerified = true,
  accountId,
  accountLookupFailed = false,
  accountProbe,
  transactionProbe,
}) {
  const granted = new Set(parseScopeList(grantedScopes));
  const accountScopeGranted = granted.has("read_store_credit_accounts");
  const transactionScopeGranted = granted.has("read_store_credit_account_transactions");

  const accountStatus = !scopesVerified
    ? "UNVERIFIED"
    : !accountScopeGranted
    ? "MISSING_PERMISSION"
    : accountLookupFailed
      ? "FAILED"
    : !accountId
      ? "NOT_YET_TESTED"
      : accountProbe === "VERIFIED"
        ? "VERIFIED"
        : accountProbe === "NOT_FOUND"
          ? "NOT_FOUND"
          : accountProbe === "FAILED"
            ? "FAILED"
            : "UNVERIFIED";

  const transactionStatus = !scopesVerified
    ? "UNVERIFIED"
    : !accountScopeGranted || !transactionScopeGranted
    ? "MISSING_PERMISSION"
    : accountLookupFailed
      ? "FAILED"
    : !accountId
      ? "NOT_YET_TESTED"
      : transactionProbe === "VERIFIED"
        ? "VERIFIED"
        : transactionProbe === "FAILED"
          ? "FAILED"
          : transactionProbe === "NOT_FOUND"
            ? "NOT_FOUND"
            : "UNVERIFIED";

  return { accountStatus, transactionStatus };
}

export function normalizeCompletedSteps(value) {
  if (!Array.isArray(value)) return [];
  const allowed = new Set(ONBOARDING_STEPS);
  return [...new Set(value.filter((step) => typeof step === "string" && allowed.has(step)))];
}

export function mergeCompletedSteps(previous, readiness, { complete = false } = {}) {
  const next = new Set(normalizeCompletedSteps(previous));
  if (readiness.permissionsReady) next.add("permissions");
  if (readiness.notificationsReady) next.add("notifications");
  if (readiness.automationReady) next.add("automation");
  if (complete && readiness.canComplete) next.add("review");
  return ONBOARDING_STEPS.filter((step) => next.has(step));
}

export function getOnboardingReadiness({
  connectionVerified,
  storeConfigVerified = true,
  scopesVerified,
  configuredScopes,
  grantedScopes,
  emailMode,
  emailProviderConfigured,
  rewardRuleCount,
  activeRewardCount,
  completedSteps,
  completedAt,
}) {
  const scopeStatuses = getScopeStatuses({ configuredScopes, grantedScopes, scopesVerified });
  const permissionsReady = connectionVerified && storeConfigVerified && scopeStatuses.every((scope) => scope.status === "VERIFIED");
  const notificationsReady = emailMode === "SHOPIFY_NATIVE" || emailMode === "DISABLED" ||
    (emailMode === "CREDITFLOW_CUSTOM" && emailProviderConfigured);
  const automationReady = Number(rewardRuleCount) > 0;
  const previous = normalizeCompletedSteps(completedSteps);
  const canComplete = permissionsReady && notificationsReady && automationReady;
  const completed = Boolean(completedAt);

  return {
    scopeStatuses,
    storeConfigVerified,
    permissionsReady,
    notificationsReady,
    automationReady,
    canComplete,
    completed,
    progressCount: [permissionsReady, notificationsReady, automationReady, completed].filter(Boolean).length,
    totalSteps: ONBOARDING_STEPS.length,
    previousCompletedSteps: previous,
    automationStatus: Number(rewardRuleCount) === 0
      ? "NOT_CREATED"
      : Number(activeRewardCount) > 0
        ? "ACTIVE"
        : "PAUSED",
  };
}
