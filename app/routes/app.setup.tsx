import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Link, useFetcher, useLoaderData } from "react-router";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  getOnboardingReadiness,
  getStoreCreditProbeStatuses,
} from "../domain/onboarding.mjs";
import { activateMerchant } from "../services/merchant.server";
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
  emailProviderConfigured: boolean;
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

  const [rewardRuleCount, activeRewardCount, emailSettings, access] = await Promise.all([
    db.automationRule.count({ where: { shop, archivedAt: null } }),
    db.automationRule.count({ where: { shop, archivedAt: null, enabled: true } }),
    db.emailNotificationSettings.findUnique({
      where: { shop },
      select: { issuedEmailMode: true },
    }),
    verifyOnboardingAccess(admin, shop, db),
  ]);

  const configuredScopes = process.env.SCOPES ?? "";
  const emailMode = emailSettings?.issuedEmailMode ?? "SHOPIFY_NATIVE";
  const emailProviderConfigured = Boolean(
    process.env.RESEND_API_KEY && process.env.CREDITFLOW_EMAIL_FROM,
  );
  const readiness = getOnboardingReadiness({
    connectionVerified: access.connectionVerified,
    storeConfigVerified: access.storeConfigVerified,
    scopesVerified: access.scopesVerified,
    configuredScopes,
    grantedScopes: access.grantedScopes,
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
    emailProviderConfigured,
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

function emailStatus(mode: string, providerConfigured: boolean) {
  if (mode === "SHOPIFY_NATIVE") return { label: "Shopify notification selected", detail: "The standard Shopify Store Credit notification is selected; no separate email provider is needed.", ready: true };
  if (mode === "CREDITFLOW_CUSTOM" && providerConfigured) return { label: "Pikmora email provider configured", detail: "Custom messages use the configured email provider. Provider credentials are never shown here.", ready: true };
  if (mode === "CREDITFLOW_CUSTOM") return { label: "Email provider needs setup", detail: "Custom email is selected, but the host is missing one or more provider settings. Use Shopify's native notification until the provider is configured.", ready: false };
  return { label: "Notifications disabled by choice", detail: "Customers will not receive an issuance email. You can review this choice in Customer emails.", ready: true };
}

function setupStepStatus(ready: boolean, previouslyCompleted: boolean) {
  if (ready) return { label: "Ready", tone: "good" };
  if (previouslyCompleted) return { label: "Needs attention", tone: "warning" };
  return { label: "To do", tone: "neutral" };
}

export default function SetupPage() {
  const data = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const email = emailStatus(data.emailMode, data.emailProviderConfigured);
  const completedSteps = new Set(data.merchant.onboardingCompletedSteps);
  const percentage = Math.round((data.readiness.progressCount / data.readiness.totalSteps) * 100);
  const connection = data.connectionVerified
    ? { label: "Connected and verified", tone: "good" }
    : { label: "Connection could not be verified", tone: "warning" };
  const accountStatus = probeStatus(data.accountStatus);
  const transactionStatus = probeStatus(data.transactionStatus);
  const permissionStepStatus = setupStepStatus(data.readiness.permissionsReady, completedSteps.has("permissions"));
  const notificationStepStatus = setupStepStatus(data.readiness.notificationsReady, completedSteps.has("notifications"));
  const automationStepStatus = setupStepStatus(data.readiness.automationReady, completedSteps.has("automation"));
  const previousReview = completedSteps.has("review");
  const finalStatus = data.readiness.completed
    ? { label: "Completed", tone: "good" }
    : data.readiness.canComplete
      ? { label: "Ready for your review", tone: "neutral" }
      : { label: previousReview ? "Current checks need attention" : "Waiting for setup", tone: previousReview ? "warning" : "neutral" };
  const actionError = fetcher.data && "error" in fetcher.data ? String(fetcher.data.error ?? "") : null;

  return (
    <s-page heading="Setup &amp; onboarding">
      <main className="pp-setup" aria-labelledby="pp-setup-title">
        <section className={`pp-setup-hero${data.readiness.completed ? " pp-setup-hero--complete" : ""}`}>
          <div className="pp-setup-hero-copy">
            <p className="pp-eyebrow">PIKMORA PERKS · REWARDS. RETENTION. REPEAT.</p>
            <h1 id="pp-setup-title">{data.readiness.completed ? "Your setup is complete" : "A confident start for your rewards"}</h1>
            <p>
              {data.readiness.completed
                ? "Your setup review is saved. Come back here to check permissions, notifications, and reward status whenever you need."
                : "Set up cashback at your pace. Pikmora Perks sends rewards to Shopify Native Store Credit, so Shopify remains the balance customers can spend."}
            </p>
          </div>
          <aside className="pp-setup-progress" aria-label={`Setup progress: ${data.readiness.progressCount} of ${data.readiness.totalSteps} checks ready`}>
            <div className="pp-setup-progress-top">
              <span>Setup progress</span>
              <strong>{data.readiness.progressCount}/{data.readiness.totalSteps}</strong>
            </div>
            <div className="pp-progress-track" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage}>
              <span style={{ width: `${percentage}%` }} />
            </div>
            <small>{data.readiness.completed ? "Review complete" : "Checks update from your current Shopify and app settings."}</small>
          </aside>
        </section>

        <section className="pp-native-credit-note" aria-label="How Pikmora Perks works">
          <span className="pp-native-credit-mark" aria-hidden="true">PP</span>
          <div>
            <h2>Shopify owns every customer balance</h2>
            <p>When an eligible order is fulfilled, the worker asks Shopify to issue Native Store Credit. Pikmora Perks stores rule and transaction references for reporting and refunds; it does not create a separate wallet.</p>
          </div>
          <Link to="/app/analytics">View Store Credit analytics</Link>
        </section>

        {fetcher.data?.success && <p className="pp-setup-alert pp-setup-alert--success" role="status">{fetcher.data.message}</p>}
        {actionError && <p className="pp-setup-alert pp-setup-alert--error" role="alert">{actionError}</p>}

        <section className="pp-setup-grid" aria-label="Setup checklist">
          <article className="pp-setup-card pp-setup-card--wide">
            <div className="pp-setup-card-heading">
              <span className="pp-setup-step" aria-hidden="true">1</span>
              <div>
                <p className="pp-eyebrow">SHOPIFY CONNECTION</p>
                <h2>Store connection and permissions</h2>
              </div>
              <span className={`pp-status pp-status--${permissionStepStatus.tone}`}>{permissionStepStatus.label}</span>
            </div>
            <p className="pp-setup-card-copy">This check uses Shopify&apos;s current app-installation scope response. A scope listed in app configuration is not treated as granted until Shopify confirms it.</p>
            <div className="pp-connection-row">
              <span><strong>Shopify Admin API</strong><small>Authenticated read-only setup check</small></span>
              <span className={`pp-status pp-status--${connection.tone}`}>{connection.label}</span>
            </div>
            <div className="pp-connection-row">
              <span><strong>Store configuration</strong><small>{data.storeConfigVerified ? `${data.storeName} · ${data.currencyCode} · ${data.timeZone}` : "Store name, currency, or timezone could not be verified from Shopify."}</small></span>
              <span className={`pp-status pp-status--${data.storeConfigVerified ? "good" : "warning"}`}>{data.storeConfigVerified ? "Verified" : "Needs verification"}</span>
            </div>
            <div className="pp-scope-list">
              {data.scopeStatuses.map((scope) => {
                const label = SCOPE_LABELS[scope.handle];
                const status = scopeStatusLabel(scope.status);
                const tone = scope.status === "VERIFIED" ? "good" : scope.status === "MISSING" || scope.status === "NOT_CONFIGURED" ? "warning" : "neutral";
                return (
                  <div className="pp-scope-row" key={scope.handle}>
                    <span><strong>{label?.title ?? scope.handle}</strong><small>{label?.detail}</small></span>
                    <span className={`pp-status pp-status--${tone}`}>{status}</span>
                  </div>
                );
              })}
            </div>
            <div className="pp-probe-grid">
              <div className="pp-probe-card">
                <span className="pp-probe-label">Existing Store Credit account</span>
                <span className={`pp-status pp-status--${accountStatus.tone}`}>{accountStatus.label}</span>
                <small>{data.accountIdKnown ? "Checked using an account reference from a Shopify-issued reward." : "No account created by an issued reward is available to probe yet. No test credit was created."}</small>
              </div>
              <div className="pp-probe-card">
                <span className="pp-probe-label">Existing transaction history</span>
                <span className={`pp-status pp-status--${transactionStatus.tone}`}>{transactionStatus.label}</span>
                <small>{data.accountIdKnown ? "The app requested at most one transaction type from Shopify; balances and transaction amounts are not displayed here." : "Transaction access will be checked after Shopify returns an account from a real reward."}</small>
              </div>
            </div>
            <p className="pp-setup-guidance">If a scope is missing, ask the app owner to review Shopify access approval. Scope changes may require a new merchant approval; this page never starts that flow.</p>
          </article>

          <article className="pp-setup-card">
            <div className="pp-setup-card-heading">
              <span className="pp-setup-step" aria-hidden="true">2</span>
              <div>
                <p className="pp-eyebrow">CUSTOMER EXPERIENCE</p>
                <h2>Customer notifications</h2>
              </div>
              <span className={`pp-status pp-status--${notificationStepStatus.tone}`}>{notificationStepStatus.label}</span>
            </div>
            <p className="pp-setup-card-copy">Choose Shopify&apos;s native notification or a branded email. Custom email and expiry reminders depend on a configured provider and an eligible plan.</p>
            <div className="pp-setup-summary">
              <strong>{email.label}</strong>
              <span>{email.detail}</span>
            </div>
            <Link className="pp-button pp-button--secondary" to="/app/notifications">Review customer emails</Link>
          </article>

          <article className="pp-setup-card">
            <div className="pp-setup-card-heading">
              <span className="pp-setup-step" aria-hidden="true">3</span>
              <div>
                <p className="pp-eyebrow">YOUR FIRST AUTOMATION</p>
                <h2>Create a reward rule</h2>
              </div>
              <span className={`pp-status pp-status--${automationStepStatus.tone}`}>
                {data.readiness.automationStatus === "NOT_CREATED" ? automationStepStatus.label : data.readiness.automationStatus === "PAUSED" ? "Saved paused" : "Active"}
              </span>
            </div>
            <p className="pp-setup-card-copy">Start with Welcome cashback, Returning customer, or Win-back. Percentage rewards scale with eligible order value; fixed rewards use one amount. Product/collection targeting, minimums, caps, expiry, schedules, and customer conditions can be reviewed before saving.</p>
            <div className="pp-setup-summary">
              <strong>{data.rewardRuleCount ? `${data.rewardRuleCount} saved · ${data.activeRewardCount} active · ${data.pausedRewardCount} paused` : "New rules start paused"}</strong>
              <span>After fulfillment, the first matching rule by priority can issue Shopify Native Store Credit. Rules do not stack.</span>
            </div>
            <Link className="pp-button pp-button--primary" to="/app/automations">{data.readiness.automationReady ? "Review reward rules" : "Create your first reward"}</Link>
            <p className="pp-setup-guidance">A paused rule cannot issue credit. Review its targeting, schedule, conditions, and estimated reward; activate it explicitly only when you are ready.</p>
          </article>

          <article className="pp-setup-card pp-setup-card--review">
            <div className="pp-setup-card-heading">
              <span className="pp-setup-step" aria-hidden="true">4</span>
              <div>
                <p className="pp-eyebrow">FINAL CHECK</p>
                <h2>Review and finish</h2>
              </div>
              <span className={`pp-status pp-status--${finalStatus.tone}`}>{finalStatus.label}</span>
            </div>
            <ul className="pp-review-list">
              <li className={data.readiness.permissionsReady ? "is-ready" : ""}>Shopify connection, store configuration, and required scopes verified</li>
              <li className={data.readiness.notificationsReady ? "is-ready" : ""}>Customer notification choice configured</li>
              <li className={data.readiness.automationReady ? "is-ready" : ""}>At least one reward rule saved</li>
              <li className={data.readiness.completed ? "is-ready" : ""}>Merchant review saved</li>
            </ul>
            {data.readiness.completed && data.merchant.onboardingCompletedAt && (
              <p className="pp-setup-guidance">Completed {new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(data.merchant.onboardingCompletedAt))}. Current checks above continue to reflect Shopify and app configuration.</p>
            )}
            {!data.readiness.completed && (
              <>
                <p className="pp-setup-card-copy">Finish only after reviewing the current statuses and your first reward. Completing onboarding does not activate a rule or issue credit.</p>
                <div className="pp-setup-actions">
                  <fetcher.Form method="post">
                    <input type="hidden" name="intent" value="save-progress" />
                    <button className="pp-button pp-button--secondary" type="submit" disabled={fetcher.state !== "idle"}>
                      {fetcher.state !== "idle" ? "Saving…" : "Save progress"}
                    </button>
                  </fetcher.Form>
                  <fetcher.Form method="post" className="pp-finish-form">
                    <input type="hidden" name="intent" value="finish" />
                    <label className="pp-confirm-label">
                      <input type="checkbox" name="confirm" required />
                      I reviewed the setup and understand rewards stay paused until I activate a rule.
                    </label>
                    <button className="pp-button pp-button--primary" type="submit" disabled={!data.readiness.canComplete || fetcher.state !== "idle"}>
                      {fetcher.state !== "idle" ? "Saving…" : "Complete setup review"}
                    </button>
                    {!data.readiness.canComplete && <small className="pp-form-hint">Resolve the checks above before completing setup. Store Credit data probes can remain untested until the first real reward is issued.</small>}
                  </fetcher.Form>
                </div>
              </>
            )}
            {data.readiness.completed && <Link className="pp-button pp-button--secondary" to="/app/automations">Review reward activation</Link>}
          </article>
        </section>

        <fetcher.Form method="post" className="pp-setup-footer-save">
          <input type="hidden" name="intent" value="save-progress" />
          <span>Setup progress is private to this Shopify store and contains only completed step IDs.</span>
          {!data.readiness.completed && <button type="submit" disabled={fetcher.state !== "idle"}>Save verified progress</button>}
        </fetcher.Form>
      </main>
    </s-page>
  );
}
