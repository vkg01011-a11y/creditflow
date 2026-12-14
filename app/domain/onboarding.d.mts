export const REQUIRED_ONBOARDING_SCOPES: string[];
export const ONBOARDING_STEPS: string[];

export function parseScopeList(value: unknown): string[];
export function getScopeStatuses(input: {
  configuredScopes: unknown;
  grantedScopes: unknown;
  scopesVerified: boolean;
}): Array<{ handle: string; configured: boolean; granted: boolean; status: string }>;
export function getStoreCreditProbeStatuses(input: {
  grantedScopes: unknown;
  scopesVerified?: boolean;
  accountId: string | null;
  accountLookupFailed?: boolean;
  accountProbe: string | null;
  transactionProbe: string | null;
}): { accountStatus: string; transactionStatus: string };
export function normalizeCompletedSteps(value: unknown): string[];
export function mergeCompletedSteps(
  previous: unknown,
  readiness: { permissionsReady: boolean; notificationsReady: boolean; automationReady: boolean; canComplete: boolean },
  options?: { complete?: boolean },
): string[];
export function getOnboardingReadiness(input: {
  connectionVerified: boolean;
  storeConfigVerified?: boolean;
  scopesVerified: boolean;
  configuredScopes: unknown;
  grantedScopes: unknown;
  emailMode: string;
  emailProviderConfigured: boolean;
  rewardRuleCount: number;
  activeRewardCount: number;
  completedSteps: unknown;
  completedAt: Date | string | null;
}): {
  scopeStatuses: Array<{ handle: string; configured: boolean; granted: boolean; status: string }>;
  storeConfigVerified: boolean;
  permissionsReady: boolean;
  notificationsReady: boolean;
  automationReady: boolean;
  canComplete: boolean;
  completed: boolean;
  progressCount: number;
  totalSteps: number;
  previousCompletedSteps: string[];
  automationStatus: "NOT_CREATED" | "ACTIVE" | "PAUSED";
};
