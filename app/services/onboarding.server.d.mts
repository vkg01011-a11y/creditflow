export type OnboardingAccessReport = {
  connectionVerified: boolean;
  storeConfigVerified: boolean;
  storeName: string | null;
  currencyCode: string | null;
  timeZone: string | null;
  scopesVerified: boolean;
  grantedScopes: string[];
  accountIdKnown: boolean;
  accountLookupFailed: boolean;
  accountProbe: "VERIFIED" | "NOT_FOUND" | "FAILED" | null;
  transactionProbe: "VERIFIED" | "NOT_FOUND" | "FAILED" | null;
};

export function verifyOnboardingAccess(
  admin: {
    graphql(query: string, options?: { variables?: Record<string, unknown> }): Promise<Response>;
  },
  shop: string,
  database: {
    creditGrant: {
      findFirst(args: {
        where: { shop: string; status: "ISSUED"; shopifyAccountGid: { not: null } };
        orderBy: { issuedAt: "desc" };
        select: { shopifyAccountGid: true };
      }): Promise<{ shopifyAccountGid: string | null } | null>;
    };
  },
): Promise<OnboardingAccessReport>;

export function saveOnboardingProgress(
  database: {
    merchant: {
      update(args: Record<string, unknown>): Promise<{
        onboardingCompletedSteps: string[];
        onboardingCompletedAt: Date | null;
      }>;
    };
  },
  shop: string,
  merchant: { onboardingCompletedSteps: unknown; onboardingCompletedAt: Date | null },
  readiness: { permissionsReady: boolean; notificationsReady: boolean; automationReady: boolean; canComplete: boolean },
  options?: { complete?: boolean },
): Promise<{ onboardingCompletedSteps: string[]; onboardingCompletedAt: Date | null }>;

/** Read-only Shopify installation, store metadata, and permission snapshot without Store Credit account probes. */
export function verifyOverviewOnboardingAccess(
  admin: {
    graphql(query: string, options?: { variables?: Record<string, unknown> }): Promise<Response>;
  },
  shop: string,
  database: {
    creditGrant: {
      findFirst(args: {
        where: { shop: string; status: "ISSUED"; shopifyAccountGid: { not: null } };
        orderBy: { issuedAt: "desc" };
        select: { shopifyAccountGid: true };
      }): Promise<{ shopifyAccountGid: string | null } | null>;
    };
  },
): Promise<OnboardingAccessReport>;
