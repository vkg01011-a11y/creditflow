import { mergeCompletedSteps, parseScopeList } from "../domain/onboarding.mjs";

const INSTALLATION_SCOPES_QUERY = `#graphql
  query PikmoraSetupAccessScopes {
    shop { id name currencyCode ianaTimezone }
    currentAppInstallation {
      accessScopes { handle }
    }
  }
`;

const ACCOUNT_ACCESS_QUERY = `#graphql
  query PikmoraSetupStoreCreditAccount($id: ID!) {
    storeCreditAccount(id: $id) { id }
  }
`;

const TRANSACTION_ACCESS_QUERY = `#graphql
  query PikmoraSetupStoreCreditTransactions($id: ID!) {
    storeCreditAccount(id: $id) {
      transactions(first: 1) { nodes { __typename } }
    }
  }
`;

async function requestProbe(request) {
  try {
    const response = await request;
    const body = await response.json();
    return { response, body };
  } catch {
    return null;
  }
}

/** Reads only installation scopes and existing account metadata. Never mutates Shopify. */
export async function verifyOnboardingAccess(admin, shop, database, { probeStoreCredit = true } = {}) {
  const installationResult = await requestProbe(
    admin.graphql(INSTALLATION_SCOPES_QUERY),
  );
  const installationBody = installationResult?.body;
  const connectionVerified = Boolean(
    installationResult?.response.ok &&
    !installationBody?.errors?.length &&
    installationBody?.data?.shop?.id,
  );
  const shopData = installationBody?.data?.shop;
  let validTimeZone = false;
  if (shopData?.ianaTimezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: shopData.ianaTimezone }).format(0);
      validTimeZone = true;
    } catch {
      validTimeZone = false;
    }
  }
  const storeConfigVerified = Boolean(
    connectionVerified &&
    shopData?.name?.trim() &&
    /^[A-Z]{3}$/.test(shopData.currencyCode ?? "") &&
    validTimeZone,
  );
  const scopesVerified = Boolean(
    connectionVerified &&
    Array.isArray(installationBody?.data?.currentAppInstallation?.accessScopes),
  );
  const grantedScopes = scopesVerified
    ? parseScopeList(installationBody?.data?.currentAppInstallation?.accessScopes)
    : [];

  const report = {
    connectionVerified,
    storeConfigVerified,
    storeName: storeConfigVerified ? shopData.name.trim() : null,
    currencyCode: storeConfigVerified ? shopData.currencyCode : null,
    timeZone: storeConfigVerified ? shopData.ianaTimezone : null,
    scopesVerified,
    grantedScopes,
    accountIdKnown: false,
    accountLookupFailed: false,
    accountProbe: null,
    transactionProbe: null,
  };

  const hasReadAccounts = grantedScopes.includes("read_store_credit_accounts");
  const hasReadTransactions = grantedScopes.includes("read_store_credit_account_transactions");
  if (!probeStoreCredit || !scopesVerified || !hasReadAccounts || !hasReadTransactions) return report;

  let accountId = null;
  try {
    const grant = await database.creditGrant.findFirst({
      where: { shop, status: "ISSUED", shopifyAccountGid: { not: null } },
      orderBy: { issuedAt: "desc" },
      select: { shopifyAccountGid: true },
    });
    accountId = grant?.shopifyAccountGid ?? null;
  } catch {
    report.accountLookupFailed = true;
    return report;
  }

  if (!accountId) return report;
  report.accountIdKnown = true;

  const accountResult = await requestProbe(
    admin.graphql(ACCOUNT_ACCESS_QUERY, { variables: { id: accountId } }),
  );
  const account = accountResult?.body.data?.storeCreditAccount;
  if (!accountResult?.response.ok || accountResult.body.errors?.length) {
    report.accountProbe = "FAILED";
    return report;
  }
  if (!account?.id) {
    report.accountProbe = "NOT_FOUND";
    report.transactionProbe = "NOT_FOUND";
    return report;
  }
  report.accountProbe = "VERIFIED";

  const transactionResult = await requestProbe(
    admin.graphql(TRANSACTION_ACCESS_QUERY, { variables: { id: accountId } }),
  );
  const transactionAccount = transactionResult?.body.data?.storeCreditAccount;
  if (!transactionResult?.response.ok || transactionResult.body.errors?.length) {
    report.transactionProbe = "FAILED";
  } else if (transactionAccount?.transactions) {
    report.transactionProbe = "VERIFIED";
  } else {
    report.transactionProbe = "NOT_FOUND";
  }

  return report;
}


/** Reads only Shopify installation metadata for Overview without probing customer credit accounts. */
export async function verifyOverviewOnboardingAccess(admin, shop, database) {
  return verifyOnboardingAccess(admin, shop, database, { probeStoreCredit: false });
}

/** Persists only onboarding step IDs against the authenticated shop's Merchant row. */
export async function saveOnboardingProgress(database, shop, merchant, readiness, { complete = false } = {}) {
  const onboardingCompletedSteps = mergeCompletedSteps(
    merchant.onboardingCompletedSteps,
    readiness,
    { complete },
  );
  return database.merchant.update({
    where: { shop },
    data: {
      onboardingCompletedSteps,
      ...(complete && readiness.canComplete
        ? { onboardingCompletedAt: merchant.onboardingCompletedAt ?? new Date() }
        : {}),
    },
    select: {
      onboardingCompletedSteps: true,
      onboardingCompletedAt: true,
    },
  });
}
