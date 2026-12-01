# Pikmora Perks project handoff

Updated: 2026-12-01

## Repository state

- Worktree: `C:\Projects\CreditFlow`
- Expected branch: `feature/reliability-webhook-queue`
- Latest app-code revision reviewed: `0827b576134564a7150608ede8ff88f57ddc8dfe` (`chore: add controlled notification-free staging QA mode`), on `feature/reliability-webhook-queue`. Readiness documentation was reconciled in commit `95357996fa04672c4e87b7d37793470eef87e3dc`; the current branch head may advance with subsequent documentation-only updates.
- GitHub Actions runs **365** and **364** both passed on app-code revision `0827b576`. Run #365 passed clean PostgreSQL migrations, permanent automation deletion, refund reservation concurrency/recovery, email provider events/reversal links, worker-claim SQL, expiry-scan pagination/interruption recovery, customer export/redaction, full tests, typecheck, ESLint, production build and Docker image build. The full suite also includes the expiry-settings cursor-reset regression.
- The last separately verified Render staging deployment recorded in the previous handoff is `e27ace0`; `/readyz` and scheduled worker calls returned HTTP 200 on that deployed revision, with zero jobs claimed. This is idle-worker health evidence only. Deployment of the newer `0827b576` app-code revision has not yet been verified, so do not treat the current branch as deployed.
- PR #1 remains open and draft. No merge or production deployment occurred. The follow-up acceptance and documentation update is limited to the existing feature branch.

## Product and architecture invariants

Pikmora Perks is a public embedded Shopify app built with React Router 7, TypeScript, Prisma 6, and PostgreSQL. Shopify Native Store Credit is the only customer balance authority. The database stores reward rules, execution and grant metadata, Shopify transaction/account references, reversal reservations, billing usage events, minimized webhook records, privacy work, queues, and reporting metadata. Never sum app ledger rows to infer spendable customer credit.

The core reward flow is:

1. Shopify sends an authenticated order-fulfilled webhook.
2. `app/routes/webhooks.orders-fulfilled.tsx` normalizes the payload and inserts a unique shop/webhook record; it does not issue a reward synchronously.
3. The worker claims durable work with PostgreSQL `FOR UPDATE SKIP LOCKED` and a lease.
4. `app/services/fulfillment-reward.server.ts` checks active rules, product/collection targeting, schedule and conditions, then calls Shopify's Store Credit mutation only for a qualifying order.
5. Shopify's transaction/account identifiers are stored as references and audit metadata. Ambiguous outcomes require review and must not be blindly retried.

Refund webhooks are also queued. `app/services/refund-reversal.server.ts` reserves a unique shop/refund/grant reversal while locking the grant row, requires the immutable grant/rule snapshot and saved Native Store Credit account ID, computes exact proportional reversals, caps cumulative reversals at the grant, and sends uncertain or insufficient-credit cases to review. The debit targets the exact account returned at issuance; missing account IDs are review-only. Shopify debit transaction references are persisted before final local metadata; expired interrupted reservations become review-only. Rule snapshots preserve refund inputs if a rule is edited or removed.

Other major areas:

- Rules, API validation and templates: `app/routes/app.automations.tsx`, `app/routes/api.automations.ts`, `app/domain/reward-engine.mjs`.
- Simulator and history: `app/routes/app.automation-simulator.tsx`, `app/routes/api.automation-simulator.ts`, `app/domain/automation-simulator.mjs`, `app/routes/app.automation-history.tsx`. Simulation is read-only and does not issue Shopify credit.
- Native Store Credit analytics: `app/routes/app.analytics.tsx`, `app/services/native-store-credit-analytics.server.ts`, `app/domain/store-credit-analytics.mjs`. It reads native account balances and transaction history from Shopify for accounts discoverable through issued grants; it is not a whole-store account inventory. App transaction IDs classify returned events but never supply the balance.
- Billing: `app/services/billing.server.ts`, `app/domain/billing-policy.mjs`, `app/routes/app.billing.tsx`. It reads Partner API subscriptions and queues App Events usage under stable idempotency keys; Shopify's Partner Dashboard remains the plan/meter configuration source.
- Email: `app/services/email-notifications.server.ts`, `app/services/email-suppression.server.ts`, `app/domain/email-template.mjs`, `app/domain/resend-webhook.mjs`, `app/services/resend-webhook.server.ts`, `app/routes/webhooks.resend.tsx`. Shopify-native and custom Resend issuance modes are exclusive; queued custom sends use stable idempotency and correlation tags. Reversal email rows are linked to confirmed refund/reversal records. Expiry reminders verify Shopify's remaining amount and expiry immediately before sending. A signed Resend callback records accepted/delivered/failed/bounced/suppressed evidence without treating API acceptance as delivery. Permanent suppressions store only a shop/customer-scoped HMAC and are removed by customer redaction.
- Privacy: `app/services/privacy.server.ts`, privacy webhook routes and protected request pages. Payloads are minimized; redaction pseudonymizes or removes shop/customer-linked records.
- Operations/health: `app/routes/app.operations.tsx`, `app/domain/worker-health.mjs`, `app/domain/runtime-readiness.mjs`, `/healthz`, `/readyz`.

## Milestones 1–4 — acceptance decision (2026-12-01)

### Milestone 1 — Advanced Reward Automation: code/CI/staging accepted; live store acceptance pending

- Reward conditions, paused-by-default creation, collection targeting, schedule windows, customer-history conditions, read-only simulation and execution history are implemented.
- Added a fail-closed collection-membership fix: product results are keyed by Shopify GID, collection pages and cursors are validated, page two is fetched when needed for EXCLUDE rules, and an unavailable later page becomes `REVIEW_REQUIRED` rather than a false “not in excluded collection” result.
- Both service-boundary regressions passed in current-head code CI #365. The collection-targeting implementation was previously reported deployed, but deployment of the later branch revision is not verified.
- Live all-time previous-order/win-back testing remains blocked because the installed dev store does not grant `read_all_orders`. Do not place a fulfillment test order while the active `CreditFlow QA - Fixed Credit` rule is enabled; it awards ₹1.00 and must be reviewed/paused by the merchant first.

### Milestone 2 — Native Shopify Store Credit Analytics: diagnostic code accepted; live analytics acceptance pending

- Analytics continues to use Shopify Native Store Credit balances and transactions as the authority; it does not infer balances from the Pikmora ledger.
- The service now captures safe per-account failure diagnostics (HTTP status, GraphQL error codes and field paths only). It avoids raw GraphQL messages, account/customer identifiers and query variables. The UI displays these diagnostics, and a CI regression verifies sensitive request identifiers and account GIDs are not exposed.
- The safe diagnostic implementation passed current-head code CI #365. Its live failure code/path still needs a fresh `/app/analytics` request on the current staging deployment.
- No `/app/analytics` request or diagnostic event appeared in the inspected post-deploy Render log window. The live 0/1 account-read issue has therefore not yet been re-tested with the diagnostic code; no balance or transaction reconciliation is accepted. Open Analytics in the staging embedded app and read the displayed code/path before changing scopes or query structure.
- The installed dev-store scope response previously showed `read_store_credit_accounts` and `read_store_credit_account_transactions` granted, but `read_all_orders` absent. That scope is a separate M1 gate.

### Milestone 3 — Refund & Credit Reliability: code and PostgreSQL/CI acceptance accepted; live Shopify reconciliation pending

- Refund arithmetic requires the immutable saved grant snapshot and exact minor-unit currency math. Unique shop/refund/grant reservations serialize under a grant-row lock; confirmed Shopify debit transaction IDs are persisted before local finalization. Missing basis/account data, insufficient credit, timeout or uncertain finalization routes to review; the app never blindly retries an ambiguous debit.
- GitHub Actions #365 passed clean PostgreSQL migrations, refund reservation concurrency/cumulative partial-full/before-fulfillment/stale-lease tests, and PostgreSQL privacy lifecycle tests for customer export, customer redaction and shop redaction.
- These database fixtures use deterministic/stubbed Shopify mutation responses. Actual Shopify debit mutation and dev-store reconciliation of debit transaction/account references remain pending.

### Milestone 4 — Branded Customer Email System: code and PostgreSQL/CI acceptance accepted; live Resend acceptance pending

- Shopify-native, branded and disabled modes are exclusive. Branded issue, expiry and confirmed-reversal messages use durable notifications, safe HTML/plain-text templates, stable provider idempotency and provider correlation tags. Signed Svix/Resend events are deduplicated; acceptance is distinct from delivery; permanent bounce/complaint suppression is HMAC-scoped and removed on customer redaction.
- GitHub Actions #365 passed PostgreSQL provider-event/reversal-link/suppression tests, a retry-claim test proving `firstAttemptAt` is initialized once and preserved across retries, expiry-scan pagination/interruption recovery, and customer privacy cleanup. The full suite also passed the expiry-schedule helper regression ensuring changed settings reset the cursor/lease.
- Real Resend API send, signed webhook receipt, sender-domain verification and inbox rendering/delivery remain unverified. Configure private `RESEND_API_KEY`, `CREDITFLOW_EMAIL_FROM` and `RESEND_WEBHOOK_SECRET`, register the exact staging `POST /webhooks/resend` endpoint, verify the sender domain, then conduct a controlled inbox test before enabling branded email.

### Shared validation and release state

- CI run **365** passed the full app-code validation pipeline on `0827b576`, including clean PostgreSQL migrations, all configured database integrations, full tests, TypeScript, ESLint, production build and Docker image build. Runs #366/#367 were created for the first readiness-doc commit; later docs-only commits also trigger validation.
- Last verified staging web/cron revision: `e27ace0` (older than current app-code revision). Its `/readyz` and worker calls returned HTTP 200 with zero jobs claimed. Current branch deployment and live queue processing remain unverified.
- PR #1 remains open and draft. No merge, production deployment, Shopify scope/config change, active reward rule change, live refund debit, or real Resend email was performed.

## Pricing source and external dependency

The application plan table defines the following intended pricing:

| Plan | Monthly price | Included orders | Overage | Trial |
|---|---:|---:|---:|---:|
| Starter | $0 | 100 | $0.10/order | None |
| Growth | $9 | 300 | $0.10/order | 14 days |
| Professional | $19 | 1,000 | $0.10/order | 14 days |
| Business | $49 | Unlimited | None | 14 days |

Branded issuance email and expiry reminders are Professional/Business features. Runtime plan handles and graduated usage meter tiers must be configured and verified in Shopify Partner Dashboard. The repository does not prove that those external objects, trials, App Events permissions, or Partner API credentials are configured. HTTP 202 from App Events is not proof of final billing.

## Worker and staging setup

`render.yaml` describes the feature-branch staging topology: Docker web service, PostgreSQL, and a one-minute scheduled worker in Singapore. `scripts/worker-once.mjs` sends an authenticated HTTPS request to the web worker endpoint. The worker serially processes jobs after claiming queues; the documented scheduler request limit and lease behavior should be considered in load testing. On 2026-12-01, Render service `creditflow-staging-web` reported commit `76dd2bf` live after its pre-deploy migration succeeded; `/readyz` is the configured service health-check path. A direct HTTP response from `/readyz` was not captured because DNS resolution failed from the local probe environment.

`npm run setup` runs `prisma generate && prisma migrate deploy` as Render's pre-deploy command. Do not move migration execution to every web replica startup. `/healthz` is liveness; `/readyz` checks configuration and database connectivity but does not prove Shopify webhook registration, billing setup, or scheduler health. Current private environment variable names are documented in `.env.example`, `render.yaml`, and the billing/email docs; never copy values into this file or source control.

## Current milestone acceptance status

The authoritative M1–M4 decisions and evidence are in **Milestones 1–4 — acceptance decision** above. In short: M1 code/CI accepted but live all-time history is blocked by the missing installed `read_all_orders` grant; M2 safe diagnostics pass CI but the live Analytics failure still needs a fresh request; M3 and M4 code/database acceptance passed current-head CI #365, with live Shopify debit and Resend delivery still outstanding.

## Validation from the current local worktree

- Current authoritative app-code validation is GitHub Actions run **365** for `0827b576`; clean PostgreSQL migrations and all configured integration tests, full automated suite, TypeScript typecheck, ESLint, production build and Docker image build passed. Documentation-only changes after that revision are validated separately by their own GitHub Actions runs.
- Older local validation records below describe earlier commits only and are superseded by run 316 for the current branch head.
- `npm ci --no-audit --no-fund` passed from the final lockfile, `npm ls --depth=0` passed, and the package/lockfile root dependency declarations match.
- Docker build was not run because the Docker CLI is unavailable in this environment.
- A local app server smoke test was blocked because `shopify.server.ts` initializes PostgreSQL session storage and no local PostgreSQL instance is configured. No Render database was used for local testing.
- GitHub Actions run 269 for `76dd2bf` passed clean PostgreSQL migrations, the automation-deletion, refund-reservation and email-provider DB integration tests, tests, typecheck, lint, production build and Docker build. Render deployed that commit and marked it live after the pre-deploy migration. The direct `/readyz` response was not captured due local DNS resolution failure.
- Render build logs reported 39 dependency audit findings (8 moderate, 31 high) during `npm ci`; these findings were not inspected or remediated here.
- The Shopify Admin GraphQL query validator accepted all three Setup queries for API `2026-10`. The separate remote schema code-generation check remains unavailable because `shopify.dev` DNS resolution failed in the earlier validation environment.

## Verified security follow-up

Staging access logs from the earlier deployed `react-router-serve` format recorded full request URLs for embedded app routes, including transient Shopify authentication query parameters. Commit `25edf18` includes the Express wrapper that preserves the original request URL for OAuth/authentication but logs only the pathname; regression tests verify query omission. Render marked this build live. Review access to and retention of log records created before the path-only logger was deployed. Do not reproduce logged credential-like values in tickets or reports.

## Next safe steps

1. Grant `read_all_orders` to the development-store installation, then test collection targeting, schedules, previous-order history and win-back against real Shopify products/customer history. Review/pause the active ₹1.00 QA reward rule before any fulfillment test.
2. Diagnose why the Analytics route fails its known account read while Setup's read-only account and transaction probes succeed. Keep diagnostics free of query tokens, customer/order PII, and full GraphQL variables; reconcile balances only after Analytics returns real records.
3. Validate real native Store Credit redemption, refund reversal, expiry, debit reversal, multiple currencies, and account/transaction pagination limits.
4. Configure and verify Shopify Partner Dashboard plan handles, meter tiers, trials, App Events permissions and private Partner API credentials; staging currently shows no connected plan/usage data.
5. Configure a real support address and verify the Resend sender domain, then test email delivery/retry in a real inbox.
6. Review the reported 39 dependency audit findings (8 moderate, 31 high), complete remaining worker/privacy/install/uninstall tests and the broader route accessibility review, then finish production/privacy/backup/restore gates before any launch decision.

## Milestone 5 audit and implementation plan — 2026-12-01

### Pre-implementation audit

- `app/routes/app.setup.tsx` is currently a three-card guide based on rule and email counts. It has no persisted step progress, no Shopify-granted-scope check, and no API access check.
- `app/routes/app.tsx` provides the authenticated embedded shell and Pikmora Perks header, but Setup is not in its navigation. `app/routes/app._index.tsx` is the Overview dashboard.
- Shared brand tokens and styling are in `app/styles/creditflow-ui.css`; individual routes still add substantial local styling. The shell, dashboard, rewards, email, analytics and Operations routes use the shared stylesheet and their own class families.
- `Merchant` is unique by trusted Shopify shop domain. `activateMerchant` upserts on OAuth and the uninstall webhook retains merchant records while removing sessions. Adding progress to `Merchant` is therefore additive and survives reauthorization/uninstall-reinstall; shop-redaction cleanup must remove it with its owning merchant data.
- The app's required scope declaration is in `shopify.app.toml`. `app/scopes_update` updates the persisted OAuth session scope. Shopify's Admin API also exposes currently granted app scopes from `currentAppInstallation.accessScopes`; declared scopes and granted scopes must not be conflated. The `read_all_orders` scope extends `read_orders` to orders older than 60 days and is present in TOML, but current merchant grants require verification.
- Store Credit account IDs are discovered from issued grants. A brand-new merchant has no linked account to probe. Onboarding must report that API access is untested until Shopify returns account and transaction data; it must never create a test credit or infer success from app metadata.
- `app/routes/app.automations.tsx` already has six editable starter templates, a review summary, and paused-on-create copy. `app/routes/api.automations.ts` currently creates new rules with `enabled: false`; toggling an existing rule is separate. Reuse that flow and do not activate rules during onboarding.
- Native Shopify email is the default. Custom Resend sending depends on host configuration and plan entitlements; show only whether values are present, never expose them.

### Implementation plan

1. Add an additive, shop-scoped onboarding progress field and migration to the existing `Merchant` model. Preserve it in OAuth reactivation and uninstall/reinstall; rely on shop redaction's Merchant deletion to remove it.
2. Replace the static Setup checklist with a resumable, non-blocking setup journey: welcome, verified Shopify access, customer notifications, first paused reward, and a final review. Persist acknowledgement/completion via an authenticated, shop-scoped action. Derive live configuration status from Shopify's granted scopes/API response, current email settings and existing rules.
3. For Store Credit, query only an account already referenced by an issued grant. If no account is discoverable, show “not yet verified”; if a query fails, show a warning. Do not mutate Shopify or infer native balances from local records.
4. Add Setup to embedded navigation and a compact Overview entry point when useful. Reuse existing automation templates and explain fixed/percentage rewards, targeting, schedules, conditions, expiry, and review-before-activation.
5. Extend the global Pikmora design tokens, accessible focus states, and shared status/panel treatments; refine the high-traffic Setup, Overview, and first-reward experiences without replacing Polaris web components or rewriting route behavior.
6. Add tests for scope/reporting states, persistence and shop isolation, setup readiness/error states, paused first-rule behavior, and no credit mutation. Run Prisma validation, tests, typecheck, lint, and production build. Inspect staging UI at requested breakpoints after the authorized branch push; report any browser/login limitations rather than inventing visual evidence.
7. Update product coverage/readiness, this handoff, and changelog with verified code and test evidence. Commit and push only after validation; keep PR #1 draft and verify the feature-branch Render staging result. No production deployment or Shopify configuration deploy.

## Milestone 5 implementation status — 2026-12-01

- Implemented on the feature branch: persisted per-shop progress on `Merchant`, verified installation-scope and store metadata checks, non-mutating Store Credit account/transaction probes when an issued account reference exists, notification/provider status, first paused reward guidance, explicit final review, and Setup navigation.
- The progress action only writes `onboardingCompletedSteps` and `onboardingCompletedAt`; it cannot create or activate a rule, issue Store Credit, or change customer settings. The Shopify checks are query-only.
- Added 15 onboarding tests. Full local validation: 134 tests passed and 1 existing DB-dependent test skipped; Prisma validation and generation, typecheck, lint and production build passed. Admin GraphQL operations validated for API `2026-10`.
- The app's Shopify scopes and TOML config were not changed. Setup verified Store Credit account and transaction scope grants and successful read-only probes on a known issued account. The current installation does not grant `read_all_orders`.
- The Setup route passed staging viewport checks at 1440/1920/1280/768/375/390 px and keyboard focus/navigation checks. Overview, Rewards, Activity, Analytics, Customer emails, Plan & usage, Settings & support, and Operations received a desktop read-only content/shell smoke check only; responsive layouts, full keyboard paths, modals and dense tables remain open.
- The code was pushed in commit `25edf18`; Actions run 265 passed the full validation pipeline, and Render staging marked it live after the pre-deploy migration succeeded. Render has `/readyz` configured, but no direct endpoint response was captured because local DNS resolution failed. PR #1 remains draft; no merge or production deploy occurred.
- The Analytics route still reports 0 of 1 known accounts read and 1 failed even though Setup probes succeed; no balance reconciliation is possible yet. Staging Plan & usage says Partner billing credentials are absent, Settings & support says no support address is configured, and Customer emails reports Resend available but sender-domain/inbox delivery are unverified.
- Render's build reported 39 dependency audit findings (8 moderate, 31 high); inspect these before production readiness. No settings or merchant data were changed during the browser checks.
