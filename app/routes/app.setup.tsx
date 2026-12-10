import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Link, useFetcher, useLoaderData, useRevalidator } from "react-router";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  getOnboardingReadiness,
  getStoreCreditProbeStatuses,
} from "../domain/onboarding.mjs";
import { activateMerchant } from "../services/merchant.server";
import { getBillingStatus, hasDeveloperEmailTestAccess } from "../services/billing.server";
import { getStorefrontWidgetStatus } from "../domain/store-setup.mjs";
import "../styles/store-setup.css";
import {
  saveOnboardingProgress,
  verifyOnboardingAccess,
} from "../services/onboarding.server.mjs";

const SCOPE_LABELS: Record<string, { title: string; detail: string }> = {
  read_orders: { title: "Recent order history", detail: "Read orders from the last 60 days." },
  read_all_orders: { title: "All-time order history", detail: "Extends order history beyond 60 days for win-back and previous-order conditions." },
  read_customers: { title: "Customer records", detail: "Read customer records needed to evaluate reward eligibility." },
  read_products: { title: "Products and collections", detail: "Read catalogue data used by reward targeting." },
  read_store_credit_accounts: { title: "Native Store Credit accounts", detail: "Read Shopify's customer Store Credit accounts." },
  read_store_credit_account_transactions: { title: "Store Credit transactions", detail: "Read Shopify's native Store Credit transaction history." },
  write_store_credit_account_transactions: { title: "Issue and reverse Store Credit", detail: "Create Shopify-native credit and debit transactions for qualifying rewards and refunds." },
};

type Snapshot = {
  shop: string;
  merchant: {
    onboardingCompletedSteps: string[];
    onboardingCompletedAt: Date | null;
  };
  connectionVerified: boolean;
  storeConfigVerified: boolean;
  storeName: string | null;
  currencyCode: string | null;
  timeZone: string | null;
  scopesVerified: boolean;
  scopeStatuses: Array<{ handle: string; configured: boolean; granted: boolean; status: string }>;
  accountIdKnown: boolean;
  accountStatus: string;
  transactionStatus: string;
  rewardRuleCount: number;
  activeRewardCount: number;
  pausedRewardCount: number;
  emailMode: string;
  emailNotificationsEnabled: boolean;
  emailProviderConfigured: boolean;
  emailSetupReady: boolean;
  widgetRows: Array<{ enabled: boolean; placements: string[] }>;
  shopifyPlus: boolean | null;
  shopifyPlanName: string;
  readiness: ReturnType<typeof getOnboardingReadiness>;
};

async function loadSnapshot(admin: Awaited<ReturnType<typeof authenticate.admin>>["admin"], shop: string): Promise<Snapshot> {
  let merchant = await db.merchant.findUnique({
    where: { shop },
    select: {
      onboardingCompletedSteps: true,
      onboardingCompletedAt: true,
    },
  });

  if (!merchant) {
    const created = await activateMerchant(shop);
    merchant = {
      onboardingCompletedSteps: created.onboardingCompletedSteps,
      onboardingCompletedAt: created.onboardingCompletedAt,
    };
  }

  const [rewardRuleCount, activeRewardCount, emailSettings, access, widgetRows] = await Promise.all([
    db.automationRule.count({ where: { shop, archivedAt: null } }),
    db.automationRule.count({ where: { shop, archivedAt: null, enabled: true } }),
    db.emailNotificationSettings.findUnique({
      where: { shop },
      select: {
        issuedEmailMode: true,
        emailNotificationsEnabled: true,
        expiryReminderEnabled: true,
      },
    }),
    verifyOnboardingAccess(admin, shop, db),
    db.promotionalWidget.findMany({
      where: { shop },
      select: { enabled: true, placements: true },
    }),
  ]);

  let shopifyPlus: boolean | null = null;
  let shopifyPlanName = "Plan status unavailable";
  try {
    const planResponse = await admin.graphql(`#graphql
      query StoreSetupCheckoutPlan {
        shop { plan { publicDisplayName shopifyPlus } }
      }
    `);
    const planPayload = await planResponse.json() as {
      data?: { shop?: { plan?: { publicDisplayName?: string; shopifyPlus?: boolean } } };
      errors?: Array<{ message?: string }>;
    };
    if (planResponse.ok && !planPayload.errors?.length) {
      shopifyPlus = typeof planPayload.data?.shop?.plan?.shopifyPlus === "boolean"
        ? planPayload.data.shop.plan.shopifyPlus
        : null;
      shopifyPlanName = planPayload.data?.shop?.plan?.publicDisplayName || shopifyPlanName;
    }
  } catch (error) {
    console.warn("[Pikmora Perks] Store Setup could not verify checkout plan.", {
      shop,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }

  const storedEmailMode = emailSettings?.issuedEmailMode ?? "SHOPIFY_NATIVE";
  const emailNotificationsEnabled = emailSettings?.emailNotificationsEnabled !== false &&
    storedEmailMode !== "DISABLED";
  const emailMode = emailNotificationsEnabled ? storedEmailMode : "DISABLED";

  let emailEntitled = false;
  let developerEmailTestAccess = false;
  if (emailNotificationsEnabled && storedEmailMode === "CREDITFLOW_CUSTOM") {
    try {
      const [billing, developerAccess] = await Promise.all([
        getBillingStatus(admin, shop),
        hasDeveloperEmailTestAccess(admin, shop),
      ]);
      emailEntitled = Boolean(billing.emailEntitled);
      developerEmailTestAccess = developerAccess;
    } catch (error) {
      console.warn("[Pikmora Perks] Store Setup could not verify branded-email entitlement.", {
        shop,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  const hasEmailProvider = Boolean(
    process.env.RESEND_API_KEY && process.env.CREDITFLOW_EMAIL_FROM
  );
  const emailProviderConfigured = storedEmailMode === "CREDITFLOW_CUSTOM" &&
    hasEmailProvider &&
    (emailEntitled || developerEmailTestAccess) &&
    (Boolean(process.env.RESEND_WEBHOOK_SECRET) || developerEmailTestAccess);
  const emailSetupReady = emailNotificationsEnabled && (
    storedEmailMode === "SHOPIFY_NATIVE" ||
    (storedEmailMode === "CREDITFLOW_CUSTOM" && emailProviderConfigured)
  );

  const configuredScopes = process.env.SCOPES ?? "";
  const readiness = getOnboardingReadiness({
    connectionVerified: access.connectionVerified,
    storeConfigVerified: access.storeConfigVerified,
    scopesVerified: access.scopesVerified,
    configuredScopes,
    grantedScopes: access.grantedScopes,
    // Preserve the existing final-review rule: choosing Disabled is an explicit
    // notification choice, but it does not count as a completed setup row above.
    emailMode,
    emailProviderConfigured,
    rewardRuleCount,
    activeRewardCount,
    completedSteps: merchant.onboardingCompletedSteps,
    completedAt: merchant.onboardingCompletedAt,
  });
  const storeCredit = getStoreCreditProbeStatuses({
    grantedScopes: access.grantedScopes,
    scopesVerified: access.scopesVerified,
    accountId: access.accountIdKnown ? "known" : null,
    accountLookupFailed: access.accountLookupFailed,
    accountProbe: access.accountProbe,
    transactionProbe: access.transactionProbe,
  });

  return {
    shop,
    merchant,
    connectionVerified: access.connectionVerified,
    storeConfigVerified: access.storeConfigVerified,
    storeName: access.storeName,
    currencyCode: access.currencyCode,
    timeZone: access.timeZone,
    scopesVerified: access.scopesVerified,
    scopeStatuses: readiness.scopeStatuses,
    accountIdKnown: access.accountIdKnown,
    accountStatus: storeCredit.accountStatus,
    transactionStatus: storeCredit.transactionStatus,
    rewardRuleCount,
    activeRewardCount,
    pausedRewardCount: Math.max(0, rewardRuleCount - activeRewardCount),
    emailMode,
    emailNotificationsEnabled,
    emailProviderConfigured,
    emailSetupReady,
    widgetRows: widgetRows.map((widget) => ({
      enabled: Boolean(widget.enabled),
      placements: Array.isArray(widget.placements) ? widget.placements : [],
    })),
    shopifyPlus,
    shopifyPlanName,
    readiness,
  };
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const snapshot = await loadSnapshot(admin, session.shop);
  return {
    ...snapshot,
    merchant: {
      onboardingCompletedSteps: snapshot.merchant.onboardingCompletedSteps,
      onboardingCompletedAt: snapshot.merchant.onboardingCompletedAt?.toISOString() ?? null,
    },
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") {
    return Response.json({ success: false, error: "Method not allowed." }, { status: 405 });
  }

  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  if (intent !== "save-progress" && intent !== "finish") {
    return Response.json({ success: false, error: "Unknown setup action." }, { status: 400 });
  }
  if (intent === "finish" && form.get("confirm") !== "on") {
    return Response.json({ success: false, error: "Review and confirm the setup summary before finishing." }, { status: 400 });
  }

  const snapshot = await loadSnapshot(admin, session.shop);
  const complete = intent === "finish";
  if (complete && !snapshot.readiness.canComplete) {
    return Response.json({
      success: false,
      error: "Setup cannot be marked complete yet. Resolve the current permission, notification, and first-reward checks, then refresh this page.",
    }, { status: 400 });
  }

  const saved = await saveOnboardingProgress(
    db,
    session.shop,
    snapshot.merchant,
    snapshot.readiness,
    { complete },
  );

  return {
    success: true,
    message: complete
      ? "Setup review saved. Any reward rules that are paused remain paused."
      : "Your verified setup progress is saved. You can return here at any time.",
    completedAt: saved.onboardingCompletedAt?.toISOString() ?? null,
  };
};

function scopeStatusLabel(status: string) {
  switch (status) {
    case "VERIFIED": return "Granted";
    case "MISSING": return "Not granted";
    case "NOT_CONFIGURED": return "Not configured";
    default: return "Could not verify";
  }
}

function probeStatus(status: string) {
  switch (status) {
    case "VERIFIED": return { label: "Verified with Shopify", tone: "good" };
    case "NOT_YET_TESTED": return { label: "Not tested yet", tone: "neutral" };
    case "MISSING_PERMISSION": return { label: "Permission missing", tone: "warning" };
    case "NOT_FOUND": return { label: "Account not found", tone: "warning" };
    case "FAILED": return { label: "Could not verify access", tone: "warning" };
    default: return { label: "Could not verify", tone: "warning" };
  }
}

type ExtensionActivation = {
  handle?: string;
  status?: string;
  target?: string;
};
type ExtensionInfo = {
  handle?: string;
  type?: string;
  activations?: ExtensionActivation[];
};
type ExtensionCheckState = "checking" | "verified" | "unavailable";

function scopeStatusLabel(status: string) {
  switch (status) {
    case "VERIFIED": return "Granted";
    case "MISSING": return "Permission required";
    case "NOT_CONFIGURED": return "Not configured";
    default: return "Could not verify";
  }
}

function probeStatus(status: string) {
  switch (status) {
    case "VERIFIED": return { label: "Verified with Shopify", tone: "success" };
    case "NOT_YET_TESTED": return { label: "Not tested yet", tone: "neutral" };
    case "MISSING_PERMISSION": return { label: "Permission missing", tone: "warning" };
    case "NOT_FOUND": return { label: "Account not found", tone: "warning" };
    case "FAILED": return { label: "Could not verify access", tone: "warning" };
    default: return { label: "Could not verify", tone: "warning" };
  }
}

function SetupStatus({ label, tone }: { label: string; tone: "success" | "warning" | "neutral" }) {
  return <span className={"pp-store-status pp-store-status--" + tone}>{label}</span>;
}

function SetupGlyph({ kind }: { kind: "shopify" | "permissions" | "email" | "widgets" }) {
  if (kind === "shopify") return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <path d="M10 12h20l-2 23H12L10 12Z" />
      <path d="M15 13V9a5 5 0 0 1 10 0v4" />
      <path d="M17 22c2-2 5-2 7 0v8c-2 1-5 1-7 0Z" />
    </svg>
  );
  if (kind === "permissions") return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <path d="M20 5 32 10v9c0 8-5 13-12 17C13 32 8 27 8 19v-9l12-5Z" />
      <path d="m14 20 4 4 8-9" />
    </svg>
  );
  if (kind === "email") return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <rect x="5" y="9" width="30" height="22" rx="3" />
      <path d="m7 12 13 11 13-11" />
    </svg>
  );
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <path d="m20 5 15 8-15 8-15-8 15-8Z" />
      <path d="m5 20 15 8 15-8M5 27l15 8 15-8" />
    </svg>
  );
}

export default function SetupPage() {
  const data = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const revalidator = useRevalidator();
  const [extensions, setExtensions] = useState<ExtensionInfo[] | null>(null);
  const [extensionCheckState, setExtensionCheckState] = useState<ExtensionCheckState>("checking");
  const [extensionRefresh, setExtensionRefresh] = useState(0);
  const [permissionsExpanded, setPermissionsExpanded] = useState(false);
  const completedSteps = new Set(data.merchant.onboardingCompletedSteps);

  useEffect(() => {
    let active = true;
    setExtensionCheckState("checking");
    const bridge = (window as unknown as {
      shopify?: { app?: { extensions?: () => Promise<ExtensionInfo[]> } };
    }).shopify;
    const readExtensions = bridge?.app?.extensions;

    if (!readExtensions) {
      setExtensions(null);
      setExtensionCheckState("unavailable");
      return () => { active = false; };
    }

    void readExtensions.call(bridge?.app)
      .then((result) => {
        if (!active) return;
        setExtensions(Array.isArray(result) ? result : null);
        setExtensionCheckState(Array.isArray(result) ? "verified" : "unavailable");
      })
      .catch(() => {
        if (!active) return;
        setExtensions(null);
        setExtensionCheckState("unavailable");
      });

    return () => { active = false; };
  }, [extensionRefresh, data.widgetRows]);

  const widgetSetup = getStorefrontWidgetStatus(data.widgetRows, extensions, {
    shopifyPlus: data.shopifyPlus,
    verified: extensionCheckState === "verified",
    checking: extensionCheckState === "checking",
  });
  const connectionReady = data.connectionVerified && data.storeConfigVerified;
  const permissionsReady = data.readiness.permissionsReady;
  const emailReady = data.emailSetupReady;
  const setupRows = [
    {
      key: "connection",
      title: "Shopify connection",
      description: "Connect your Shopify store to sync orders and customers.",
      status: connectionReady
        ? { label: "Connected", tone: "success" as const }
        : { label: "Action required", tone: "warning" as const },
      complete: connectionReady,
      kind: "shopify" as const,
    },
    {
      key: "permissions",
      title: "App permissions",
      description: "Allow the required permissions to run your reward program.",
      status: permissionsReady
        ? { label: "Ready", tone: "success" as const }
        : { label: "Permission required", tone: "warning" as const },
      complete: permissionsReady,
      kind: "permissions" as const,
    },
    {
      key: "emails",
      title: "Reward emails",
      description: "Set up branded emails for store credit notifications.",
      status: !data.emailNotificationsEnabled
        ? { label: "Disabled", tone: "neutral" as const }
        : emailReady
          ? { label: "Configured", tone: "success" as const }
          : { label: "Setup required", tone: "warning" as const },
      complete: emailReady,
      kind: "email" as const,
    },
    {
      key: "widgets",
      title: "Storefront widgets",
      description: "Add reward widgets to your theme to show rewards on your store.",
      status: widgetSetup.status === "ADDED"
        ? { label: widgetSetup.label, tone: "success" as const }
        : widgetSetup.status === "CHECKING"
          ? { label: "Checking…", tone: "neutral" as const }
          : widgetSetup.status === "DISABLED"
            ? { label: "Disabled", tone: "neutral" as const }
            : { label: "Setup required", tone: "warning" as const },
      complete: widgetSetup.completed,
      kind: "widgets" as const,
    },
  ];
  const completedCount = setupRows.filter((item) => item.complete).length;
  const totalSteps = setupRows.length;
  const percentage = Math.round((completedCount / totalSteps) * 100);
  const circumference = 2 * Math.PI * 48;
  const remaining = totalSteps - completedCount;
  const shopHandle = data.shop.replace(/\.myshopify\.com$/i, "");
  const connectionSettingsUrl = /^[a-z0-9-]+$/i.test(shopHandle)
    ? "https://admin.shopify.com/store/" + shopHandle + "/settings/apps"
    : "https://admin.shopify.com/";
  const accountStatus = probeStatus(data.accountStatus);
  const transactionStatus = probeStatus(data.transactionStatus);
  const finalStatus = data.readiness.completed
    ? { label: "Completed", tone: "success" as const }
    : data.readiness.canComplete
      ? { label: "Ready for review", tone: "neutral" as const }
      : { label: completedSteps.has("review") ? "Needs attention" : "In progress", tone: "warning" as const };
  const actionError = fetcher.data && "error" in fetcher.data ? String(fetcher.data.error ?? "") : null;

  function refreshStatuses() {
    setExtensionCheckState("checking");
    setExtensionRefresh((value) => value + 1);
    revalidator.revalidate();
  }

  return (
    <s-page heading="Store Setup">
      <main className="pp-store-setup" aria-labelledby="pp-store-setup-title">
        <header className="pp-store-setup-heading">
          <div>
            <Link className="pp-store-back" to="/app/settings">‹ <span>Settings</span></Link>
            <h1 id="pp-store-setup-title">Store Setup</h1>
            <p>Get your reward program up and running in a few simple steps.</p>
          </div>
          <button className="pp-store-refresh" type="button" onClick={refreshStatuses} disabled={revalidator.state !== "idle" || extensionCheckState === "checking"}>
            <span aria-hidden="true">↻</span> Refresh status
          </button>
        </header>

        <section className={"pp-store-progress" + (completedCount === totalSteps ? " pp-store-progress--complete" : "")}
          aria-label={"Setup progress: " + completedCount + " of " + totalSteps + " completed"}>
          <div className="pp-store-progress-ring" aria-hidden="true">
            <svg viewBox="0 0 112 112">
              <circle className="pp-store-progress-ring-track" cx="56" cy="56" r="48" />
              <circle className="pp-store-progress-ring-value" cx="56" cy="56" r="48"
                strokeDasharray={circumference}
                strokeDashoffset={circumference * (1 - percentage / 100)}
              />
            </svg>
            <span><strong>{completedCount} of {totalSteps}</strong><small>Completed</small></span>
          </div>
          <div className="pp-store-progress-divider" aria-hidden="true" />
          <div className="pp-store-progress-copy">
            <h2>{remaining === 0 ? "You're all set!" : "Almost ready!"}</h2>
            <p>{remaining === 0
              ? "All four setup checks are verified and ready."
              : remaining === 1
                ? "Complete the remaining step to start showing rewards on your store."
                : "Complete the remaining steps to start showing rewards on your store."}</p>
            <div className="pp-store-progress-bar" role="progressbar" aria-label="Store setup completion"
              aria-valuemin={0} aria-valuemax={totalSteps} aria-valuenow={completedCount}>
              <span style={{ width: percentage + "%" }} />
            </div>
          </div>
        </section>

        {fetcher.data?.success ? <p className="pp-store-feedback pp-store-feedback--success" role="status">{fetcher.data.message}</p> : null}
        {actionError ? <p className="pp-store-feedback pp-store-feedback--error" role="alert">{actionError}</p> : null}

        <section className="pp-store-steps" aria-label="Store setup checklist">
          <article className="pp-store-step">
            <span className="pp-store-step-icon pp-store-step-icon--shopify"><SetupGlyph kind="shopify" /></span>
            <div className="pp-store-step-copy">
              <h2>Shopify connection</h2>
              <p>Connect your Shopify store to sync orders and customers.</p>
            </div>
            <SetupStatus {...setupRows[0].status} />
            <a className="pp-store-step-action" href={connectionSettingsUrl} target="_top" rel="noreferrer">Manage <span aria-hidden="true">›</span></a>
          </article>

          <article className="pp-store-step pp-store-step--permissions">
            <span className="pp-store-step-icon"><SetupGlyph kind="permissions" /></span>
            <div className="pp-store-step-copy">
              <h2>App permissions</h2>
              <p>Allow the required permissions to run your reward program.</p>
            </div>
            <SetupStatus {...setupRows[1].status} />
            <button className="pp-store-step-action" type="button" aria-expanded={permissionsExpanded}
              aria-controls="pp-store-permission-details" onClick={() => setPermissionsExpanded((value) => !value)}>
              {permissionsExpanded ? "Hide details" : "Manage"} <span aria-hidden="true">›</span>
            </button>
          </article>

          {permissionsExpanded ? (
            <section className="pp-store-permission-details" id="pp-store-permission-details" aria-label="Detailed Shopify permissions">
              <div className="pp-store-detail-head">
                <strong>Shopify permissions</strong>
                <span>{data.scopesVerified ? "Verified against Shopify" : "Could not verify with Shopify"}</span>
              </div>
              <div className="pp-store-scope-list">
                {data.scopeStatuses.map((scope) => {
                  const label = SCOPE_LABELS[scope.handle];
                  const status = scopeStatusLabel(scope.status);
                  const tone = scope.status === "VERIFIED" ? "success" : scope.status === "MISSING" || scope.status === "NOT_CONFIGURED" ? "warning" : "neutral";
                  return (
                    <div className="pp-store-scope-row" key={scope.handle}>
                      <span><strong>{label?.title ?? scope.handle}</strong><small>{label?.detail ?? "Required Shopify access for reward operations."}</small></span>
                      <SetupStatus label={status} tone={tone} />
                    </div>
                  );
                })}
              </div>
              <div className="pp-store-probe-grid">
                <div><span>Existing Store Credit account</span><SetupStatus {...accountStatus} /></div>
                <div><span>Existing transaction history</span><SetupStatus {...transactionStatus} /></div>
              </div>
              <p>Permissions listed in app configuration are not treated as granted until Shopify confirms them. If a required scope is missing, review app access approval in Shopify Admin.</p>
            </section>
          ) : null}

          <article className="pp-store-step">
            <span className="pp-store-step-icon"><SetupGlyph kind="email" /></span>
            <div className="pp-store-step-copy">
              <h2>Reward emails</h2>
              <p>Set up branded emails for store credit notifications.</p>
            </div>
            <SetupStatus {...setupRows[2].status} />
            <Link className="pp-store-step-action" to="/app/notifications">Edit emails <span aria-hidden="true">›</span></Link>
          </article>

          <article className="pp-store-step">
            <span className="pp-store-step-icon"><SetupGlyph kind="widgets" /></span>
            <div className="pp-store-step-copy">
              <h2>Storefront widgets</h2>
              <p>{widgetSetup.status === "ADDED"
                ? widgetSetup.description
                : widgetSetup.status === "CHECKING"
                  ? "Checking installed Shopify app blocks and checkout extensions."
                  : widgetSetup.status === "DISABLED"
                    ? "Widget placements are disabled in Pikmora Perks."
                    : data.shopifyPlus === false && data.widgetRows.some((row) => row.enabled && row.placements.includes("CHECKOUT"))
                      ? "Checkout placement needs Shopify Plus; product and cart blocks can still be added in your theme."
                      : "Add reward widgets to your theme to show rewards on your store."}</p>
            </div>
            <SetupStatus {...setupRows[3].status} />
            <Link className="pp-store-step-action pp-store-step-action--primary" to="/app/promotional-widgets">Set up widgets <span aria-hidden="true">›</span></Link>
          </article>
        </section>

        <details className="pp-store-final-review">
          <summary>
            <span><strong>Final onboarding review</strong><small>Keep the existing first-reward and merchant confirmation checks.</small></span>
            <SetupStatus label={finalStatus.label} tone={finalStatus.tone} />
          </summary>
          <div className="pp-store-final-body">
            <ul className="pp-store-review-list">
              <li className={data.readiness.permissionsReady ? "is-ready" : ""}>Shopify connection, store configuration, and required scopes verified</li>
              <li className={data.readiness.notificationsReady ? "is-ready" : ""}>Customer notification choice configured</li>
              <li className={data.readiness.automationReady ? "is-ready" : ""}>At least one reward rule saved ({data.rewardRuleCount} saved · {data.activeRewardCount} active · {data.pausedRewardCount} paused)</li>
              <li className={data.readiness.completed ? "is-ready" : ""}>Merchant review saved</li>
            </ul>
            {data.readiness.completed && data.merchant.onboardingCompletedAt ? (
              <p className="pp-store-final-note">Completed {new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(data.merchant.onboardingCompletedAt))}. Current setup statuses continue to reflect the latest Shopify and app configuration.</p>
            ) : null}
            {!data.readiness.completed ? (
              <>
                <p className="pp-store-final-note">Finishing this review does not activate a reward rule or issue customer credit. Paused rules remain paused until you activate them in Rewards.</p>
                <div className="pp-store-final-actions">
                  <fetcher.Form method="post">
                    <input type="hidden" name="intent" value="save-progress" />
                    <button className="pp-store-secondary-button" type="submit" disabled={fetcher.state !== "idle"}>
                      {fetcher.state !== "idle" ? "Saving…" : "Save progress"}
                    </button>
                  </fetcher.Form>
                  <fetcher.Form method="post" className="pp-store-finish-form">
                    <input type="hidden" name="intent" value="finish" />
                    <label className="pp-store-confirm">
                      <input type="checkbox" name="confirm" required />
                      I reviewed the setup and understand rewards stay paused until I activate a rule.
                    </label>
                    <button className="pp-store-primary-button" type="submit" disabled={!data.readiness.canComplete || fetcher.state !== "idle"}>
                      {fetcher.state !== "idle" ? "Saving…" : "Complete setup review"}
                    </button>
                    {!data.readiness.canComplete ? <small>Resolve the permission, notification and first-reward checks before finishing. Store Credit data probes can remain untested until the first real reward is issued.</small> : null}
                  </fetcher.Form>
                </div>
              </>
            ) : (
              <Link className="pp-store-secondary-link" to="/app/automations">Review reward activation</Link>
            )}
          </div>
        </details>
      </main>
    </s-page>
  );
}
