# Pikmora Perks project handoff

Updated: 2026-12-01

## Repository state

- Worktree: `C:\Projects\CreditFlow`
- Expected branch: `feature/reliability-webhook-queue`
- Starting commit: `35bbe68` (`[skip render] Record staging validation results`)
- No commit, push, merge, Shopify configuration deploy, database migration, or Render deploy was performed during the acceptance run.
- PR #1 must remain draft. Only local working-tree changes are ready for review.

## Product and architecture invariants

Pikmora Perks is a public embedded Shopify app built with React Router 7, TypeScript, Prisma 6, and PostgreSQL. Shopify Native Store Credit is the only customer balance authority. The database stores reward rules, execution and grant metadata, Shopify transaction/account references, reversal reservations, billing usage events, minimized webhook records, privacy work, queues, and reporting metadata. Never sum app ledger rows to infer spendable customer credit.

The core reward flow is:

1. Shopify sends an authenticated order-fulfilled webhook.
2. `app/routes/webhooks.orders-fulfilled.tsx` normalizes the payload and inserts a unique shop/webhook record; it does not issue a reward synchronously.
3. The worker claims durable work with PostgreSQL `FOR UPDATE SKIP LOCKED` and a lease.
4. `app/services/fulfillment-reward.server.ts` checks active rules, product/collection targeting, schedule and conditions, then calls Shopify's Store Credit mutation only for a qualifying order.
5. Shopify's transaction/account identifiers are stored as references and audit metadata. Ambiguous outcomes require review and must not be blindly retried.

Refund webhooks are also queued. `app/services/refund-reversal.server.ts` reserves a unique shop/refund/grant reversal before Shopify debit, computes proportional reversal from saved grant/rule snapshots, caps cumulative reversals at the grant, and sends uncertain or insufficient-credit cases to review. Rule snapshots preserve refund inputs if a rule is edited or removed.

Other major areas:

- Rules, API validation and templates: `app/routes/app.automations.tsx`, `app/routes/api.automations.ts`, `app/domain/reward-engine.mjs`.
- Simulator and history: `app/routes/app.automation-simulator.tsx`, `app/routes/api.automation-simulator.ts`, `app/domain/automation-simulator.mjs`, `app/routes/app.automation-history.tsx`. Simulation is read-only and does not issue Shopify credit.
- Native Store Credit analytics: `app/routes/app.analytics.tsx`, `app/services/native-store-credit-analytics.server.ts`, `app/domain/store-credit-analytics.mjs`. It reads native account balances and transaction history from Shopify for accounts discoverable through issued grants; it is not a whole-store account inventory. App transaction IDs classify returned events but never supply the balance.
- Billing: `app/services/billing.server.ts`, `app/domain/billing-policy.mjs`, `app/routes/app.billing.tsx`. It reads Partner API subscriptions and queues App Events usage under stable idempotency keys; Shopify's Partner Dashboard remains the plan/meter configuration source.
- Email: `app/services/email-notifications.server.ts`, `app/domain/email-template.mjs`. Shopify-native and custom Resend issuance modes are exclusive; queued custom sends use idempotency. Expiry reminders verify Shopify's remaining amount and expiry immediately before sending.
- Privacy: `app/services/privacy.server.ts`, privacy webhook routes and protected request pages. Payloads are minimized; redaction pseudonymizes or removes shop/customer-linked records.
- Operations/health: `app/routes/app.operations.tsx`, `app/domain/worker-health.mjs`, `app/domain/runtime-readiness.mjs`, `/healthz`, `/readyz`.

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

`render.yaml` describes the feature-branch staging topology: Docker web service, PostgreSQL, and a one-minute scheduled worker in Singapore. `scripts/worker-once.mjs` sends an authenticated HTTPS request to the web worker endpoint. The worker serially processes jobs after claiming queues; the documented scheduler request limit and lease behavior should be considered in load testing. Render staging was observed on 2026-11-30 at commit `d95f14b` (`Add reward automation and store credit analytics`), with `/readyz` and worker requests returning HTTP 200. It is separate from this local working tree.

`npm run setup` runs `prisma generate && prisma migrate deploy` as Render's pre-deploy command. Do not move migration execution to every web replica startup. `/healthz` is liveness; `/readyz` checks configuration and database connectivity but does not prove Shopify webhook registration, billing setup, or scheduler health. Current private environment variable names are documented in `.env.example`, `render.yaml`, and the billing/email docs; never copy values into this file or source control.

## Current milestone acceptance status

### 1. Advanced Reward Automation — not production accepted

Eight local mocked service-boundary tests passed for collection INCLUDE/EXCLUDE, schedule timezone boundaries, previous-order history beyond 60 days, win-back, fail-closed unavailable history, failed conditions with no credit mutation, collection lookup failure to `REVIEW_REQUIRED`, paused creation, and simulator isolation. These fixtures are not live Shopify evidence. No real product membership, customer history, or fulfillment test was exercised in this run. The development store currently has an active `CreditFlow QA - Fixed Credit` rule granting ₹1.00; pause/review it before creating test orders.

### 2. Native Shopify Store Credit Analytics — failed live acceptance

Five local mocked service-boundary tests passed for Shopify-sourced balance, currency grouping, account/history caps, failed-account coverage, and non-causal repeat-order counts. The live dev-store analytics page reported 0 of 1 known accounts read and 1 failed. The app installation settings page showed Store Credit view/edit permissions, while the GraphQL error and exact active scope grant remained unavailable. No actual balance, redemption, refund reversal, expiration, debit revert, or multiple-currency comparison was possible. Do not report this milestone as production-safe.

The user authorized a read-scope reauthorization including `read_all_orders`, `read_store_credit_accounts`, and `read_store_credit_account_transactions`. No reauthorization was performed: the installed CLI did not provide the expected `shopify store auth` command, and existing app settings already showed broad Store Credit permission. Confirm the exact API scopes and capture the underlying GraphQL error through a safe diagnostic path before retrying authentication. `read_all_orders` approval/grant still needs verification.

## Validation from the current local worktree

- `npm test`: 119 passed, 1 skipped (PostgreSQL rule-deletion integration test; no local database configured).
- `npm run typecheck`: passed.
- `npm run lint`: passed.
- `npm run build`: passed, with existing React Router future-flag warnings.
- `npx prisma validate`: passed after setting a temporary localhost placeholder `DATABASE_URL`; it did not connect to a database.
- `npm ci --no-audit --no-fund` passed from the final lockfile, `npm ls --depth=0` passed, and the package/lockfile root dependency declarations match.
- Docker build was not run because the Docker CLI is unavailable in this environment.
- A local app server smoke test was blocked because `shopify.server.ts` initializes PostgreSQL session storage and no local PostgreSQL instance is configured. No Render database was used for local testing.
- Existing CI run 261 and Render deploy evidence are from commit `d95f14b`, before this working tree's acceptance tests and logger changes. Current-tree Docker and clean-PostgreSQL migration evidence remains pending.

## Verified security follow-up

Staging access logs from the deployed `react-router-serve` format recorded full request URLs for embedded app routes, including transient Shopify authentication query parameters. The local working tree replaces the default server with an Express wrapper that keeps the original request URL intact for OAuth/authentication but logs only the URL pathname. Unit tests verify query omission. This fix is not deployed; staging still runs `d95f14b`. Existing log access/retention should be reviewed. Do not reproduce logged credential-like values in tickets or reports.

## Next safe steps

1. Diagnose why Shopify returned an account read failure. Keep diagnostics free of query tokens, customer/order PII, and full GraphQL variables.
2. Verify exact scopes/approval and reauthorize only if the Shopify response confirms that access is missing.
3. Review and pause the active ₹1 QA reward rule before creating any live order.
4. Use representative development-store products and history to exercise automation; separately compare analytics to actual native account/transaction records across required event types and currencies.
5. Run the current branch through clean-PostgreSQL CI and a Docker build. Only after review, push branch changes while keeping PR #1 draft; staging rollout and production deployment require separate authorization.
6. Complete Partner Dashboard plan/meter/trial validation and billing-event checks. Do not claim billing is live based on repository code alone.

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

- Implemented in the local feature worktree: persisted per-shop progress on `Merchant`, verified installation-scope and store metadata checks, non-mutating Store Credit account/transaction probes when an issued account reference exists, notification/provider status, first paused reward guidance, explicit final review, and Setup navigation.
- The progress action only writes `onboardingCompletedSteps` and `onboardingCompletedAt`; it cannot create or activate a rule, issue Store Credit, or change customer settings. The Shopify checks are query-only.
- Added 15 onboarding tests. Full local validation: 134 tests passed and 1 existing DB-dependent test skipped; Prisma validation and generation, typecheck, lint and production build passed. Admin GraphQL operations validated for API `2026-10`.
- The app's Shopify scopes and TOML config were not changed. Store Credit data access remains explicitly unverified until Shopify returns data for an account created by a real issued reward.
- Staging viewport/keyboard review, feature-branch push, current CI clean-database migration result, and Render staging deploy/health check are pending. Keep PR #1 draft; do not merge or deploy to production.
