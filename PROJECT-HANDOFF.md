# Pikmora Perks project handoff

Updated: 2026-12-01

## Repository state

- Worktree: `C:\Projects\CreditFlow`
- Expected branch: `feature/reliability-webhook-queue`
- Current M3/M4 implementation commit: `76dd2bf` (`feat: harden refund reversals and transactional email`), pushed to `origin/feature/reliability-webhook-queue`.
- GitHub Actions run 269 passed clean PostgreSQL migrations, all three database integration tests, tests, typecheck, lint, production build and container build for `76dd2bf`. Render staging deploy `dep-dc75un7b9u1s7382eu70` is live after its pre-deploy migration succeeded; `/readyz` is configured as the health check. The direct local HTTP probe could not resolve the staging hostname.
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

## Milestones 3 and 4 — current status (2026-12-01)

### Milestone 3 — Refund & Credit Reliability: Partially Completed

- Refund arithmetic consumes only the saved grant snapshot and exact currency minor units. Partial/out-of-order refunds accrue cumulatively and cap at the original grant amount. Debits target the exact Native Store Credit account ID saved with the grant; missing account IDs, currency, product/subtotal information, reward basis, or inconsistent totals become review work.
- A unique reservation per shop/refund/grant is created under a PostgreSQL grant-row lock. Duplicate/concurrent deliveries do not issue a second debit. Confirmed Shopify transaction IDs are written before final grant/ledger updates; timeout, interrupted lease, insufficient credit and failed finalization remain review-only pending reconciliation. Shopify's debit mutation accepts an account or owner ID; the app chooses the saved account ID. See [Shopify's debit mutation](https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/storeCreditAccountDebit).
- Local unit tests cover discounted eligible-item calculations, multiple partials/full refund, over-cap totals, duplicate concurrency, refund-before-fulfillment, missing data, legacy snapshot, ambiguous timeout, insufficient funds, persisted transaction reference after local failure, and notification suppression for uncertain reversals. PostgreSQL-gated tests cover concurrency, partial/full accumulation, before-fulfillment recovery and interrupted worker lease; test Shopify responses are deterministic fixtures, not live Shopify evidence.
- PostgreSQL integration tests passed in GitHub Actions run 269. Production acceptance remains incomplete until a safe dev-store reconciliation exercise checks actual Shopify refund debit transaction and account references. The app does not compute Native Store Credit balance from its ledger.

### Milestone 4 — Branded Customer Email System: Partially Completed

- Shopify-native, branded and disabled modes remain exclusive. Custom issuance, opt-in expiry and confirmed reversal notices use durable notification rows and stable Resend idempotency. Merchant content is escaped; templates include plain text, accessible CTA contrast, HTTPS-only logo URLs and exact currency formatting.
- `/webhooks/resend` verifies Resend/Svix signatures against the raw payload and deduplicates events by provider event ID. `ACCEPTED` is distinct from provider-evidenced `DELIVERED`; bounce/failure/suppression statuses are retained. Permanent bounce/complaint hashes are shop/customer-scoped and customer redaction removes them.
- Unit tests cover email queue eligibility, channel exclusivity, provider errors/retry bounds, idempotency window, expiry transaction re-checks, partial reversal notice linking, uncertain reversal suppression, signatures, event idempotency/order, permanent bounces, safe rendering and customer-redaction suppression cleanup. PostgreSQL-gated tests assert persisted provider event/reversal links and unique suppression records.
- Shopify's `storeCreditAccountDebit` contract for Admin API `2026-10` accepts either a Store Credit account or account-owner ID. CreditFlow uses the exact saved account ID and reviews grants without it; unit/database fixtures assert the mutation target. See [Shopify's debit mutation](https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/storeCreditAccountDebit).
- Live provider setup and delivery are not verified. Before enabling branded email in staging, set private `RESEND_WEBHOOK_SECRET` and register the exact staging HTTPS `/webhooks/resend` endpoint in Resend. Verify sender domain and real inbox rendering/delivery. The existing HTTPS logo URL field is adequate; no upload workflow is being introduced.

Local validation after these changes: `npm test` passed 169 tests and skipped 6 database-gated tests; focused refund tests passed 20 and skipped the 4 PostgreSQL integration cases. Prisma schema validation and client generation, TypeScript typecheck, ESLint and production build passed. Validation used a temporary localhost URL only to parse Prisma schema. CI run 269 additionally passed clean PostgreSQL migration/integration and Docker image builds. No live Shopify debit mutation or real Resend send was exercised.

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

### 1. Advanced Reward Automation — not production accepted

Eight local mocked service-boundary tests passed for collection INCLUDE/EXCLUDE, schedule timezone boundaries, previous-order history beyond 60 days, win-back, fail-closed unavailable history, failed conditions with no credit mutation, collection lookup failure to `REVIEW_REQUIRED`, paused creation, and simulator isolation. These fixtures are not live Shopify evidence. No real product membership, customer history, or fulfillment test was exercised in this run. The development store currently has an active `CreditFlow QA - Fixed Credit` rule granting ₹1.00; pause/review it before creating test orders.

### 2. Native Shopify Store Credit Analytics — failed live acceptance

Five local mocked service-boundary tests passed for Shopify-sourced balance, currency grouping, account/history caps, failed-account coverage, and non-causal repeat-order counts. The staging Analytics page still reports 0 of 1 known accounts read and 1 failed, with no balance or transaction records to compare. On 2026-12-01 the Setup page's separate read-only probes successfully queried an existing Shopify-issued Store Credit account and transaction, and the installed-scope response showed both Store Credit scopes granted. This makes the analytics failure a query-path discrepancy to diagnose; it does not establish that analytics reconciliation works. No actual balance, checkout redemption, refund reversal, expiration, debit revert, or multiple-currency comparison was possible. Do not report this milestone as production-safe.

The Setup route's live `currentAppInstallation.accessScopes` response showed `read_store_credit_accounts` and `read_store_credit_account_transactions` granted, but `read_all_orders` not granted. No scope reauthorization or Shopify config deploy was performed. All-time previous-order/win-back testing remains blocked until the dev-store installation receives `read_all_orders` (and any Shopify approval that scope requires). The earlier analytics error must be diagnosed using a safe GraphQL error path before considering a Store Credit scope change.

## Validation from the current local worktree

- `npm test`: 134 passed, 1 skipped (PostgreSQL rule-deletion integration test; no local database configured).
- `npm run typecheck`: passed.
- `npm run lint`: passed.
- `npm run build`: passed, with existing React Router future-flag warnings.
- `npx prisma validate`: passed after setting a temporary localhost placeholder `DATABASE_URL`; it did not connect to a database.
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
