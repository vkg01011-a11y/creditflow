# Pikmora Perks project handoff

Updated: 2026-12-01

## Repository state

- Worktree: `C:\\Projects\\CreditFlow`
- Expected branch: `feature/reliability-webhook-queue`; current branch head is `4e63534396b46a3a172def1836f27a6a2f7f36a3`, synchronized with GitHub. The latest application behavior changes are in `8da6cab`; commits `3d3c4db` and `4e63534` add regression tests and test bootstrap only.
- GitHub Actions runs #427 (push) and #428 (PR) passed for `4e63534`. Validation includes clean PostgreSQL migrations, all six focused database integrations, automated tests, TypeScript, ESLint, production build and Docker image build.
- Render staging web deploy `dep-dc7ec14s728c73bnrog0` and worker deploy `dep-dc7ec1cs728c73bnrsl0` are live on `4e63534`. Both are on `feature/reliability-webhook-queue`, use `autoDeployTrigger=checksPass`, and are not suspended. Web health check is `/readyz`; worker schedule is once per minute. The web build and pre-deploy migration succeeded.
- **Resolved staging incident (2026-12-01):** 78 scheduled worker attempts failed between 06:00:36Z and 07:17:17Z. Postgres logs identified `column item.firstAttemptAt does not exist` in the notification-claim SQL. Migration `20261201120000_email_delivery_and_reversal_notifications` adds that column. The last matching database error was 07:17:17Z; no matching column error was logged after that through 12:30Z. From 12:00Z through 12:22Z, sampled worker calls returned HTTP 200 with `success=true` and zero jobs claimed or failed. This verifies the idle-queue path only, not live queue delivery. Do not erase the incident history from operational records.
- A separate last-hour HTTP request-log check found no recent 5xx. The Render HTTP metrics showed the earlier 500 burst, which was traced to the same missing-column error. The web and cron deployments both ran their pre-deploy migration successfully before the current live deploy.
- After the `4e63534` deploy, Render's worker `lastSuccessfulRunAt` was 15:23:18Z. The 15:22:45Z–15:23:37Z sample contained no web or worker errors and no web 5xx requests. This confirms the recent invocation/idle path only; no live queued financial or email job was observed.
- Render marks the web service live with `/readyz` configured. A direct `/readyz` request from this workstation failed DNS resolution, so the external response body/status could not be captured.
- Local validation on this checkout passed: `npm ci --no-audit --no-fund`, `npm ls --depth=0`, Prisma generation/schema validation, `npm test` (186 passed, 13 PostgreSQL-gated tests skipped), TypeScript, ESLint and production build. The workstation has no local PostgreSQL configuration; CI ran the database integrations.
- Security patches: `cross-spawn` is pinned to 7.1.0 and the React Router framework packages are aligned to 7.18.7. Latest full npm audit report: 39 total findings (8 moderate, 31 high, 0 critical); production tree: 7 findings (2 moderate, 5 high, 0 critical). Remaining production advisories involve Prisma 6.19/config + Shopify Prisma session-storage and `minimatch` under `@react-router/fs-routes`; do not force breaking major upgrades without a compatibility plan.
- M1 code guard: previous-order/win-back conditions fail closed with `ALL_TIME_ORDER_HISTORY_UNAVAILABLE` unless `read_all_orders` is actually granted and an exact all-time count is returned. Regression coverage verifies no credit mutation when only the 60-day window is available. The installed dev store still does not grant `read_all_orders`; Partner approval, app-config deployment and merchant reauthorization remain external.
- M2: native Store Credit service-level reads succeeded for the known account and complete transaction history (1/1); authenticated browser rendering of `/app/analytics` remains unverified.
- M3: one reversal remains `REVIEW_REQUIRED` with amount 0 and reason `OTHER_REVIEW_REASON`. Preserve it for manual reconciliation; do not retry the debit. Render SQL access remains blocked by the database's empty external IP allowlist, which has not been weakened.
- M4: the configured Resend API key returns HTTP 401 from domain and webhook listing; sender-domain state is unknown and `RESEND_WEBHOOK_SECRET` is absent. Shopify-native mode remains selected, expiry reminders are disabled, and no real email has been sent.
- Billing plan constants exist in code, but Partner Dashboard plan/meter objects and Partner API credentials remain unverified. Staging billing is not accepted until the actual plans, trials, usage meter, App Events and subscription lifecycle are verified.
- Both saved reward rules remain paused. The rule named “10% store credit” stores a percentage value of 2; confirm the intended value before enabling it.
- PR #1 remains open, draft and mergeable. No merge, production deploy, Shopify protected-scope approval, live Store Credit debit, or real customer email has been performed.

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
- Service-boundary regressions passed in Actions #427 and #428. The feature-branch web and worker deployments are live on `4e63534`.
- Live all-time previous-order/win-back testing remains blocked because the installed dev store does not grant `read_all_orders`. Code now fails closed when that scope is absent, and the regression passed Actions #427/#428. Both saved reward rules remain paused; no fulfillment test order was placed during this review. Shopify Partner approval, app-config deployment and merchant consent remain external steps.

### Milestone 2 — Native Shopify Store Credit Analytics: diagnostic code accepted; live analytics acceptance pending

- Analytics continues to use Shopify Native Store Credit balances and transactions as the authority; it does not infer balances from the Pikmora ledger.
- The service now captures safe per-account failure diagnostics (HTTP status, GraphQL error codes and field paths only). It avoids raw GraphQL messages, account/customer identifiers and query variables. The UI displays these diagnostics, and a CI regression verifies sensitive request identifiers and account GIDs are not exposed.
- The safe diagnostics passed CI #427/#428. On 2026-12-01, the deployed staging `loadNativeStoreCreditAnalytics` path successfully read the one known account and complete history (1/1, zero failed accounts, zero incomplete histories, no cap warning); separate read-only balance and detailed-history probes returned HTTP 200 without GraphQL errors.
- An authenticated browser request to `/app/analytics` was not present in the inspected Render request logs, so the UI render/formatting path still needs a browser smoke test. This is distinct from the service-level account-read failure, which is no longer reproduced.
- The same staging diagnostics confirmed that `read_store_credit_accounts` and `read_store_credit_account_transactions` are granted, while `read_all_orders` is not. The missing all-orders scope is an M1 issue, not the Store Credit analytics permission.

### Milestone 3 — Refund & Credit Reliability: code and PostgreSQL/CI acceptance accepted; live Shopify reconciliation pending

- Refund arithmetic requires the immutable saved grant snapshot and exact minor-unit currency math. Unique shop/refund/grant reservations serialize under a grant-row lock; confirmed Shopify debit transaction IDs are persisted before local finalization. Missing basis/account data, insufficient credit, timeout or uncertain finalization routes to review; the app never blindly retries an ambiguous debit.
- GitHub Actions #427/#428 passed clean PostgreSQL migrations, refund reservation concurrency/cumulative partial-full/before-fulfillment/stale-lease tests, and PostgreSQL privacy lifecycle tests for customer export, customer redaction and shop redaction.
- These database fixtures use deterministic/stubbed Shopify mutation responses. Actual Shopify debit mutation and dev-store reconciliation of debit transaction/account references remain pending. Staging diagnostics show one existing `REVIEW_REQUIRED` reversal with zero amount and a generic review-reason category; it must remain for manual reconciliation and must not be blindly retried.

### Milestone 4 — Branded Customer Email System: code and PostgreSQL/CI acceptance accepted; live Resend acceptance pending

- Shopify-native, branded and disabled modes are exclusive. Branded issue, expiry and confirmed-reversal messages use durable notifications, safe HTML/plain-text templates, stable provider idempotency and provider correlation tags. Signed Svix/Resend events are deduplicated; acceptance is distinct from delivery; permanent bounce/complaint suppression is HMAC-scoped and removed on customer redaction.
- GitHub Actions #427/#428 passed PostgreSQL provider-event/reversal-link/suppression tests, a retry-claim test proving `firstAttemptAt` is initialized once and preserved across retries, expiry-scan pagination/interruption recovery, and customer privacy cleanup. The full suite also passed expiry-schedule reset, duplicate reward issuance, and removed-transaction-expiry suppression regressions.
- Staging diagnostics show the configured `RESEND_API_KEY` is rejected with HTTP 401 by both Resend webhook-list and domain-list endpoints. Therefore sender-domain registration is unknown (not confirmed absent); `RESEND_WEBHOOK_SECRET` is missing. Shopify-native issue email is selected and expiry reminders are disabled. Do not enable branded email until a valid private API key, verified sender domain, signed webhook secret/callback, and real inbox send are verified.

### Shared validation and release state

- CI runs **427** (push) and **428** (PR) for branch revision `4e63534` both passed: clean PostgreSQL migrations, six database integrations, full tests, TypeScript, ESLint, production build and Docker image. The current commits add only regression coverage and make the privacy database integration suite skip cleanly when its explicit DB-test flag is disabled.
- Render staging web deploy `dep-dc7ec14s728c73bnrog0` and worker deploy `dep-dc7ec1cs728c73bnrsl0` are live on `4e63534`. Both report `autoDeployTrigger=checksPass`; the web pre-deploy migration succeeded. The staging database external IP allowlist was not changed; direct SQL inspection remains blocked.
- Latest staging diagnostics show one `REVIEW_REQUIRED` reversal, an invalid Resend API key (HTTP 401), and no Resend signing secret. Both saved reward rules are paused; the second rule's name says 10% but its stored percentage field is 2. Verify its intended value before enabling it.
- PR #1 remains open and draft. No merge, production deployment, Shopify scope/config update, live refund debit, or real Resend email was performed.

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

`render.yaml` describes the feature-branch staging topology: Docker web service, PostgreSQL, and a one-minute scheduled worker in Singapore. `scripts/worker-once.mjs` sends an authenticated HTTPS request to the web worker endpoint. The worker serially processes jobs after claiming queues; the documented scheduler request limit and lease behavior should be considered in load testing. On 2026-12-01, Render marked web and worker deploys for `4e63534` live after the web pre-deploy migration succeeded; `/readyz` is the configured service health-check path. A direct HTTP response from `/readyz` could not be captured because DNS resolution failed from the local probe environment.

`npm run setup` runs `prisma generate && prisma migrate deploy` as Render's pre-deploy command. Do not move migration execution to every web replica startup. `/healthz` is liveness; `/readyz` checks configuration and database connectivity but does not prove Shopify webhook registration, billing setup, or scheduler health. Current private environment variable names are documented in `.env.example`, `render.yaml`, and the billing/email docs; never copy values into this file or source control.

## Current milestone acceptance status

The authoritative M1–M4 decisions and evidence are in **Milestones 1–4 — acceptance decision** above. In short: M1 is blocked on approval/deployment/merchant consent for `read_all_orders`; M2 service-level live account/history reads now pass, but authenticated page rendering remains unverified; M3 code/DB acceptance passes while one live reversal requires manual review and no debit re-test was attempted; M4 code/DB acceptance passes while Resend authentication, sender domain, signing secret and inbox delivery remain outstanding.

## Validation from the current local worktree

- Current authoritative full validation is GitHub Actions runs **427** and **428** for `4e63534`; both passed clean PostgreSQL migrations, six focused PostgreSQL integrations, full tests, TypeScript, ESLint, production build and Docker image build.
- Local validation on `4e63534` passed `npm ci --no-audit --no-fund`, `npm ls --depth=0`, Prisma client generation/schema validation, `npm test` (186 passed, 13 PostgreSQL-gated tests skipped), typecheck, ESLint and production build. No local PostgreSQL was configured; CI supplied database integration evidence.
- The newest local tests add duplicate fulfillment replay checks (one Shopify credit mutation and one email), suppression when Shopify removes a queued transaction expiry, and skip-safe privacy integration bootstrap when the database flag is off.
- A local app server smoke test was blocked because `shopify.server.ts` initializes PostgreSQL session storage and no local PostgreSQL instance is configured. No Render database was used for local testing.
- GitHub Actions audit now reports 39 total findings (8 moderate, 31 high, no critical) and 7 production findings (2 moderate, 5 high, no critical). The `cross-spawn` critical was fixed at 7.1.0 and React Router security findings at 7.18.7. Remaining production issues are the Prisma 6.19/config + Shopify Prisma session adapter chain (`@prisma/config`, `prisma`, `deepmerge-ts`, `effect`, `@shopify/shopify-app-session-storage-prisma`) and `minimatch` under `@react-router/fs-routes`. Prisma 7/session-storage is a breaking major migration; do not force it.
- The Shopify Admin GraphQL query validator accepted all three Setup queries for API `2026-10`. The separate remote schema code-generation check remains unavailable because `shopify.dev` DNS resolution failed in the earlier validation environment.

## Verified security follow-up

Staging access logs from the earlier deployed `react-router-serve` format recorded full request URLs for embedded app routes, including transient Shopify authentication query parameters. Commit `25edf18` includes the Express wrapper that preserves the original request URL for OAuth/authentication but logs only the pathname; regression tests verify query omission. Render marked this build live. Review access to and retention of log records created before the path-only logger was deployed. Do not reproduce logged credential-like values in tickets or reports.

## Next safe steps

1. Request/confirm Shopify's protected `read_all_orders` approval in the Partner Dashboard, deploy the updated app config, have the development-store merchant approve the new required scope, and verify the granted scope before testing real previous-order/win-back history. Keep both reward rules paused until the QA plan is ready.
2. Open `/app/analytics` in an authenticated staging browser and confirm INR balance/transaction UI rendering and coverage messaging; the service-level Shopify account and history query now returns successfully.
3. Investigate the existing `REVIEW_REQUIRED` reversal using an auditable manual review against the matching Shopify refund and account transaction; do not repeat any uncertain debit. Then validate live checkout redemption, refund debit, expiry, debit reversal and currency handling with controlled tests.
4. Configure and verify Shopify Partner Dashboard plan handles, meter tiers, trials, App Events permissions and private Partner API credentials; staging billing still needs a separate live Partner API check.
5. Replace the staging Resend API key that receives HTTP 401, verify the sender domain, register `/webhooks/resend`, set the signing secret privately, then test email delivery/retry in a real inbox. Keep Shopify-native mode selected until these gates pass.
6. Address the remaining 7 production npm advisories and development-only GraphQL Codegen/GraphQL Tools advisories through a compatibility-tested dependency plan, then complete install/uninstall and production/privacy/backup/restore gates before any launch decision.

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
- Earlier Render build logs reported 39 npm advisories; the Actions #418/#419 report now identifies the current split and remaining packages above.

## Earlier live acceptance diagnostics — 2026-12-01 (application source snapshot `8da6cab`)

- The old temporary worker diagnostic routine is removed from application code, and its Render flag is cleared on both web and cron services. Both services now run `8864098`; no temporary diagnostic routine is active.
- A separate privacy hardening commit prevents the unused/unregistered products-update webhook route from serializing full product payloads into logs. It logs only shop, topic and webhook ID.
- Shopify read-only refund inspection found recent successful INR refunds: order `#1002` has two ₹24.95 refund transactions (₹49.90 total), order `#1007` has a ₹1,449 refund transaction, and order `#1001` has a ₹12 successful refund plus a later ₹0 refund with no transaction. These are observations from Shopify, not a confirmed match for the app's `REVIEW_REQUIRED` row; that match requires the corresponding app refund/grant IDs from the database.
- Readiness: M1 protected all-orders scope and merchant grant; M2 authenticated analytics-page browser check; M3 auditable reversal correlation; M4 valid Resend key/domain/signing secret/inbox test; Shopify Partner Billing setup; support contact; remaining dependency-advisory remediation and production launch controls remain open.

