# Pikmora Perks product-readiness checklist

Updated: 2026-12-01

This is an engineering readiness tracker, not a claim that the app is approved for production or the Shopify App Store.

## Latest staging health checkpoint — 2026-12-01 12:30 UTC

- GitHub Actions push and PR validations for branch head `e10f353` both passed (runs #422 and #423), including clean PostgreSQL migrations, six focused database integrations, the full test suite, TypeScript, ESLint, production build and Docker image build.
- Render web deploy `dep-dc7blsojo6nc73f9v5l0` and worker deploy `dep-dc7blt0jo6nc73f9v5u0` are live on `e10f353`; both use `checksPass` auto-deploy gating. Both deployment pre-deploy migration steps succeeded.
- A staging incident earlier today caused 78 worker attempts to fail from 06:00:36Z through 07:17:17Z because the database lacked `Notification.firstAttemptAt`. The existing migration `20261201120000_email_delivery_and_reversal_notifications` adds this column. The last matching Postgres error was 07:17:17Z; no matching column error appeared through 12:30Z. Worker samples from 12:00Z to 12:22Z returned HTTP 200 and `success=true`, with zero jobs claimed and zero queue failures. This is an idle-queue check, not evidence of successful live notification/reward delivery.
- No recent 5xx request logs were returned for the final 30-minute window checked. The earlier HTTP 500 burst corresponds to the missing-column errors above; keep this incident in the record rather than describing the whole day as error-free.
- The remaining gates are unchanged: Partner approval/deployment/merchant reauthorization for `read_all_orders`; authenticated browser verification of Analytics; manual refund reconciliation without a debit retry; valid Resend API key, verified domain and webhook signing secret; Partner Dashboard plans/meters and private Partner API credentials; dependency-advisory remediation; and install/uninstall/privacy/backup/restore acceptance.
- Both saved reward rules remain paused. The rule named “10% store credit” stores 2 as its percentage value and must be confirmed before activation. PR #1 remains draft/open; production has not been deployed.

## Implemented on the feature branch

- [x] Embedded Shopify React Router app shell.
- [x] PostgreSQL persistence with Prisma.
- [x] Merchant-scoped automation rules and product selection.
- [x] Permanent automation-rule deletion for paused rules, with immutable grant snapshots and preserved Shopify Store Credit/refund/ledger history.
- [x] Exact currency arithmetic with integer minor units for reward calculations.
- [x] Shopify native Store Credit issuance.
- [x] Durable fulfillment webhook inbox and worker queue.
- [x] Duplicate protection and conservative handling of uncertain credit issuance.
- [x] Durable customer data request, customer redaction, and shop redaction queues.
- [x] Customer data export and pseudonymization/redaction routines.
- [x] Refund webhook inbox and proportional cashback reversal logic.
- [x] Unique refund/grant reservations before Shopify Store Credit debit.
- [x] Manual-review state for uncertain debit outcomes and legacy grants without a stored reward basis.
- [x] Immutable grant snapshot is mandatory for refund math; Shopify debit transaction references are saved before local reversal/ledger finalization.
- [x] Refund debits use the exact Native Store Credit account ID returned during issuance; missing account references are review-only rather than targeting an ambiguous customer account.
- [x] Expired interrupted refund reservations become `REVIEW_REQUIRED`; the worker never repeats an ambiguous debit.
- [x] Refund reversals history page.
- [x] Operations page for webhook/privacy queue visibility.
- [x] New automation rules start paused.
- [x] Previous-order and win-back conditions explicitly fail closed unless `read_all_orders` is granted and an exact all-time order count is returned; integration coverage verifies no Native Store Credit mutation occurs when only the default 60-day window is available (Actions #418/#419).
- [x] Runtime configuration readiness checks that do not expose secret values.
- [x] Liveness endpoint (`/healthz`) and database/config readiness endpoint (`/readyz`).
- [x] One-shot worker runner for managed cron/scheduler services.
- [x] Persistent worker heartbeat records, stale detection, and Operations visibility.
- [x] Docker build definition and secret-excluding Docker build context.
- [x] Deployment instructions for release migrations, web process, and scheduled worker.
- [x] Render Blueprint for a feature-branch staging web service, private Postgres, and one-minute cron worker.
- [x] Merchant-facing Customer emails settings with live issued/expiry email preview, logo, colour, sender, reply-to, subjects, body, and CTA customization.
- [x] Mutually exclusive Shopify-native or Pikmora Perks-branded credit-issued email modes.
- [x] Resend delivery queue with retry and idempotency protection.
- [x] Opt-in 7/3/1-day credit-expiry reminders, checked against Shopify's exact remaining credit transaction amount before delivery.
- [x] Operations visibility for customer email queue states and failures.
- [x] Reversal emails are linked to refund/reversal records and queued only after Shopify confirms the debit, when both the saved customer preference and current branded-email mode allow it.
- [x] Signed Resend webhook tracks provider acceptance/delivery/failure/bounce/suppression separately; provider acceptance is not treated as delivery.
- [x] Permanent bounce/complaint suppression uses a shop/customer-scoped HMAC and customer redaction deletes the associated suppression record.
- [x] Operations visibility for Shopify usage billing queue states, without showing customer/order identifiers.
- [x] Merchant billing page keeps Shopify-hosted plan management available and explains status outages in plain language.
- [x] Plan page shows trial countdown, included order allowance, usage returned by Shopify, cancellation-at-cycle-end status, and explains the overage model without presenting it as a final invoice.
- [x] Durable `REVIEW_REQUIRED` reservation for fulfilled-order billing eligibility when the Partner API or cycle/plan data is uncertain.
- [x] Plan/trial/cycle revalidation before App Events submission; pending plan changes require reconciliation.
- [x] Stable billing idempotency key and bounded App Events/token/Partner API request timeouts.
- [x] New automation rules start paused through both the merchant UI and create API, even if an API caller submits `enabled: true`.
- [x] Editable reward templates and multiple condition groups with AND/OR logic.
- [x] Branded email test send checks plan entitlement and provider configuration and describes provider acceptance accurately.
- [x] Expiry scans use a persisted cursor, page-size limit, per-run work cap, and per-shop lease for crash recovery.
- [x] Worker claims share a single invocation limit across webhook, privacy, notification and billing queues, with rotating remainder allocation.
- [x] Merchant support form and configurable support-email link report when staging email settings are absent.
- [x] Dashboard labels Pikmora Perks credit issuance and reversals separately and explains that current records do not establish native balance, redemption or expiry totals.
- [x] Add Shopify collection include/exclude targeting with fail-closed collection membership lookup and review-required execution on lookup failure.
- [x] Add inclusive scheduled date windows evaluated in a persisted Shopify IANA timezone using the original webhook trigger time.
- [x] Add exact previous-order count and days-since-previous-order conditions while preserving the existing total-order-count behavior for old rules.
- [x] Extend the read-only simulator to cover schedule dates, sample collection membership, previous-order counts and win-back days.
- [x] Add a Shopify Native Store Credit analytics page that reads live balances and transaction history from Shopify and never derives balances from the app metadata ledger.
- [x] Keep transaction analytics grouped by currency and separate checkout redemptions, refund reversals, debit reversals, expirations, other transactions and unknown debits.
- [x] Add explicit analytics coverage counts for account caps, failed account reads and transaction pagination caps; label later fulfilled orders as observed rather than causal.
- [x] Add a resumable merchant setup checklist with a shop-scoped persisted completion record.
- [x] Verify installed Shopify access from the Admin API's current app-installation scopes; show app-configured scopes separately.
- [x] Probe only already-known Native Store Credit accounts and transaction access; do not mint test credit or claim access without a successful Shopify response.
- [x] Keep setup non-blocking and preserve paused-by-default first reward behavior.
- [x] Add Pikmora design tokens, global keyboard focus treatments, responsive onboarding layouts, and first-time reward explanations.

## Milestones 1–4 acceptance review (2026-12-01; latest staging checkpoint)

- **M1 — Advanced Reward Automation:** commit `8da6cab` passed both full validation runs #418 (push) and #419 (PR), including clean PostgreSQL migrations/integration checks, automated tests, TypeScript, ESLint, production build and Docker image. The reward engine now explicitly fails closed with `ALL_TIME_ORDER_HISTORY_UNAVAILABLE` unless Shopify `read_all_orders` is actually granted and the all-time count is exact; a regression test confirms no credit mutation occurs for an exact-looking 60-day zero count without that scope. The installed development store still does not grant `read_all_orders`, so real previous-order/win-back acceptance remains blocked on Shopify approval, app configuration deployment and merchant reauthorization. Both saved rules remain paused; the “10% store credit” rule stores 2 as its percentage value, which must be confirmed before enabling.
- **M2 — Native Shopify Store Credit Analytics:** staging service-level acceptance passed: the live analytics service read the one known account and complete transaction history (1/1), with zero account failures, incomplete histories or page-cap warnings; separate balance and transaction probes returned HTTP 200 without GraphQL errors. Authenticated browser/UI acceptance of `/app/analytics` is still open. This connector cannot establish the embedded app's authenticated browser rendering.
- **M3 — Refund & Credit Reliability:** refund reservation/concurrency/recovery, worker SQL and privacy lifecycle integration tests passed in both successful Actions runs #418 and #419. The merchant Refunds page now exposes the credit-grant and stored Shopify debit-transaction references for read-only reconciliation. One staging reversal remains `REVIEW_REQUIRED` with amount 0 and reason `OTHER_REVIEW_REASON`; preserve it for auditable manual reconciliation and do not retry a debit. Read-only Shopify inspection found successful INR refund transactions for recent orders (including a two-part ₹49.90 total and a separate ₹1,449 refund), plus a ₹0 refund record without a transaction. The Render-hosted SQL connector is blocked by the database's empty external IP allowlist, so none of those Shopify refund records can safely be linked to the app's review row. No debit was repeated.
- **M4 — Branded Customer Email:** code/database validation passed in both successful Actions runs #418 and #419, including the production Docker image build. The configured staging Resend key receives HTTP 401 from both domain-list and webhook-list endpoints; sender-domain status is unknown, not confirmed absent. `RESEND_WEBHOOK_SECRET` is absent. Shopify-native email remains selected and expiry reminders remain disabled. No real email or signed callback was sent.
- **Latest branch code changes:** on `8da6cab`, the temporary staging-diagnostics hook is removed; the worker's Shopify Admin import is restored; unused product-webhook payload logging is removed; the Notifications page no longer overstates Resend readiness; navigation is consolidated to six entries; the Refunds page exposes reconciliation references; `cross-spawn` is patched to 7.1.0; and the React Router framework packages are patched to 7.18.7.
- **Render staging:** web deploy `dep-dc7av20ae00c73avmq4g` and cron deploy `dep-dc7av28ae00c73avmqdg` are live on `8da6cab`. Both services use `autoDeployTrigger=checksPass`; the old diagnostics token is cleared on both. Web `/readyz` returns HTTP 200 repeatedly, with no recent 5xx. Cron runs succeed with HTTP 200 and zero claimed jobs.
- **CI:** Actions runs #398 (push) and #399 (PR) both completed successfully for `8864098`. They passed the non-blocking full/production npm audit report, clean PostgreSQL migrations, six focused PostgreSQL integration checks, the full automated suite, TypeScript, ESLint, production build and Docker image build.
- PR #1 remains open and draft. No merge, production deployment, Shopify scope/config deployment, live Store Credit debit, or real customer email was performed. The staging database's private IP allowlist was not modified.

## Verified development-store flows

These checks were performed against the connected development store and local PostgreSQL. They are not a substitute for a clean-install and privacy compliance test pass.

- [x] Create a cashback rule paused, then deliberately enable the QA rule.
- [x] Fulfill an eligible order and verify native Shopify Store Credit plus Pikmora Perks grant/ledger records.
- [x] Replay the fulfillment webhook and confirm the reward is not duplicated.
- [x] Process a partial merchandise refund and verify the proportional native Store Credit debit.
- [x] Process a second partial refund and verify only the remaining incremental debit.
- [x] Confirm cumulative refunds reverse the full original ₹1.00 reward, with two ₹0.50 Shopify debit transactions.
- [x] Replay a refund webhook and confirm one reversal reservation and one debit ledger entry for that delivery.
- [x] Confirm old ambiguous/invalid refund events remain in manual review without a blind debit.

Current store caution: the staging diagnostics confirm both saved reward rules are paused. The ₹1.00 QA rule is not enabled. The rule named “10% store credit” stores 2 as its percentage value; verify the intended setting before enabling either rule.

## Automated validation status

- [x] Previous production-operations baseline passed clean PostgreSQL migration deployment, tests, TypeScript, ESLint, production build, and Docker image build.
- [x] 2026-11-30 acceptance working tree: `npm test` passed 119 tests with 1 PostgreSQL rule-deletion integration test skipped; TypeScript typecheck, ESLint, production build, and Prisma schema validation passed. Prisma validation used a temporary localhost placeholder URL and did not connect to a database. Render Blueprint YAML parsing passed in the prior validation pass.
- [x] 2026-12-01 Milestone 5 working tree: `npm test` passed 134 tests with the existing PostgreSQL rule-deletion integration test skipped; Prisma validation and client generation, React Router type generation/typecheck, ESLint, and production build passed. Fifteen onboarding tests cover scope response errors, missing grants, Store Credit probes, store configuration, progress persistence/shop isolation, setup completion gates, paused rewards, accessibility and responsive CSS contracts.
- [x] 2026-12-01 Milestones 3/4 local validation: `npm test` passed 169 tests and skipped 6 database-gated tests; Prisma validation/client generation, TypeScript typecheck, ESLint, and production build passed. Prisma validation used a temporary localhost placeholder `DATABASE_URL`; it did not connect to PostgreSQL. Production build emitted existing React Router future-flag warnings.
- [x] Validated all three read-only onboarding Admin GraphQL queries against Shopify Admin API `2026-10`; no Shopify scope change or configuration deploy was performed.
- [x] Manually inspected Setup at 1440, 1920, 1280, 768, 375, and 390 px. No visible horizontal overflow or clipped controls appeared. Keyboard navigation reached links and progress controls with a visible focus ring; no onboarding form or store setting was submitted.
- [x] Desktop read-only route smoke check covered Overview, Rewards, Activity, Analytics, Customer emails, Plan & usage, Settings & support, and Operations. This does not cover responsive behavior, every modal, dense table, or full keyboard paths on those routes.
- [x] Pushed M5 code commit `25edf18` on `feature/reliability-webhook-queue`; GitHub Actions run 265 passed clean PostgreSQL migrations and the automation-deletion integration test, tests, typecheck, lint, production build, and Docker build.
- [x] Render staging deployed `25edf18`; the additive pre-deploy migration succeeded and the service is marked live with `/readyz` configured. A direct health endpoint response could not be captured because local DNS resolution failed.
- [x] Added local service-boundary fixtures for reward collection targeting/schedules/history/fail-closed review states, paused rule creation, simulator isolation, and analytics native-balance source/currency/limits/coverage/non-causal repeat counts.
- [x] GitHub Actions run 316 passed the updated M1 collection pagination regressions, M2 diagnostics privacy regression, M3 PostgreSQL privacy/refund integrations, M4 email retry/expiry-scan persistence integrations, full tests, typecheck, lint, production build and Docker build.
- [x] Added path-only HTTP access logging with regression tests so Shopify authentication query parameters are excluded from new access-log lines.
- [x] Clean `npm ci --no-audit --no-fund` passed from the final lockfile; `npm ls --depth=0` is clean.
- [x] GitHub Actions run 269 applied all migrations to clean PostgreSQL and passed the automation-deletion, refund-reservation, and email-provider persistence integration tests for `76dd2bf`.
- [x] GitHub Actions run 269 built the production Docker image and passed tests, typecheck, lint, and production build for `76dd2bf`. Docker CLI is unavailable locally.
- [x] GitHub Actions run 269 completed successfully for pushed commit `76dd2bf`.
- [ ] Shopify GraphQL code generation could not load the remote Admin API schema during this run because `shopify.dev` DNS resolution failed; rerun when network access is available.
- [x] Render staging deployed `76dd2bf` as deploy `dep-dc75un7b9u1s7382eu70`; the pre-deploy migration succeeded and Render marked the service live. `/readyz` remains the configured health check; a direct endpoint probe was blocked by local DNS resolution.
- [x] Historical GitHub Actions runs 261 and 265 and earlier Render deploys remain as baseline evidence; run 269 / `76dd2bf` is the current M3/M4 code evidence.
- [ ] Remediate the remaining dependency advisories after compatibility review. Actions #418/#419 report 39 total findings (8 moderate, 31 high, no critical) and 7 production findings (2 moderate, 5 high, no critical). The `cross-spawn@7.1.0` critical fix and React Router `7.18.7` framework-package patch are in the current lockfile and passed CI. Remaining production findings are the Prisma 6.19/config + Shopify Prisma session-storage dependency chain (`@prisma/config`, `prisma`, `deepmerge-ts`, `effect`, `@shopify/shopify-app-session-storage-prisma`) and `minimatch` under `@react-router/fs-routes`. Do not force a Prisma 7/session-storage major migration or a minimatch major override without a compatibility plan; review the remaining development-only GraphQL Codegen/GraphQL Tools advisories separately.

## Remaining application reliability tests

- [x] Add refund-before-fulfillment unit and PostgreSQL integration fixtures; tests stub Shopify responses and do not claim live mutation acceptance.
- [x] Add tests for insufficient Store Credit, missing currency/product/subtotal data, legacy grant snapshots, ambiguous debit timeout, post-debit metadata failure and stale reservation lease; uncertain states stay review-only without a second debit.
- [x] Add and run PostgreSQL tests for concurrent duplicate reservations, incremental partial/full totals, persisted Shopify transaction refs and stale lease recovery; GitHub Actions run 269 passed these cases.
- [x] Integration-test expiry-scan cursor continuation and crash recovery against clean PostgreSQL; GitHub Actions #365 passed both bounded-page continuation and simulated worker-interruption recovery.
- [x] Verify expiry-scan cursor and lease reset when reminder mode, enablement, or reminder-day settings change; the `email-reminder-schedule` unit regression passed in the current full test run #365.
- [x] Verify customer data request exports linked refund reversals and refund webhook records; GitHub Actions #365 passed the clean-PostgreSQL privacy integration test.
- [x] Verify customer redaction pseudonymizes refund references and removes customer-linked data; GitHub Actions #365 passed the clean-PostgreSQL privacy integration test.
- [x] Verify shop redaction removes shop-owned merchant records, sessions, and privacy inbox data; GitHub Actions #365 passed the clean-PostgreSQL privacy integration test.
- [ ] Test install, reauthorization/scope changes, uninstall/reinstall, offline token expiry, and app removal.

## Reward schedule and Native Store Credit analytics gates

- [ ] Obtain/confirm Shopify approval for the protected `read_all_orders` scope if the Partner Dashboard requires it, deploy the updated app configuration, and have the development-store merchant approve the new required scope. The current staging diagnostics confirmed it is not granted. Then verify `currentAppInstallation.accessScopes` and test previous-order/win-back against real history.
- [ ] Open `/app/analytics` in an authenticated staging browser session and confirm the page renders the balance, transaction categories, coverage counts and INR formatting. The live service path and detailed read probes now succeed for the one known account; broader account/transaction-limit acceptance remains separate.
- [ ] Validate actual Shopify Native Store Credit balances and checkout redemption, refund reversal, expiration, debit revert, and currencies against real dev-store records; the Analytics page returned no balance or transactions despite the successful Setup probes.
- [ ] Exercise the 100-account and 1,000-transactions-per-account limits with representative staging data and confirm warning counts; current automated coverage uses test fixtures only.
- [ ] Test collection INCLUDE/EXCLUDE and scheduled/history conditions against real products and real order history. The new local tests use fixtures; no live orders were placed. Pause/review the active ₹1.00 QA reward rule before any fulfillment trial.

## Customer email release gates

- [x] Implement Shopify-native versus Pikmora Perks-branded issue email selection without sending both for one grant.
- [x] Implement merchant email design controls and live preview.
- [x] Implement a plan-gated test email send for the saved merchant design.
- [x] Implement opt-in expiry reminders with Shopify remainingAmount verification and idempotent queued delivery.
- [x] Customer email settings display provider-configuration status; live staging diagnostics show the configured Resend key is rejected with HTTP 401, so sender-domain availability is unknown and branded delivery is not accepted.
- [x] Add linked reversal notifications, exact currency formatting, safe HTML/text rendering, provider-event idempotency, signed webhook verification, and provider-evidence delivery statuses.
- [x] Add unit fixtures for API rejection, network timeout/retry backoff, stable provider idempotency, expiry amount/date changes, partial reversal messages, bounce/complaint suppression and customer-redaction cleanup.
- [x] Run the clean-PostgreSQL email provider-event, reversal-link, and suppression integration test; GitHub Actions #365 passed it on the current branch head.
- [ ] Configure private staging `RESEND_WEBHOOK_SECRET`, register the app's `/webhooks/resend` endpoint in Resend, and verify signed delivery/bounce events against a test inbox.
- [ ] Replace the staging Resend API key with a valid key (the currently configured value receives HTTP 401), register/verify the sender domain, then send controlled credit-issued/expiry test messages to a real inbox.
- [ ] Configure a real `CREDITFLOW_SUPPORT_EMAIL` in staging; the environment template intentionally contains no support address.
- [ ] Send and review test credit-issued and expiry emails in a real inbox across desktop/mobile clients.
- [x] Fixture-test suppression after Shopify reports spent credit or an expiry date no longer matches the queued window; repeat against live native transactions before launch.
- [x] Fixture-test provider rejection, network timeout, bounded retry, stable idempotency, signed webhook and duplicate delivery-event handling; provider acceptance/live delivery remains unverified.

## Pre-production infrastructure gates

- [x] Add a Render Blueprint pinned to the feature branch.
- [x] Add a container build definition.
- [x] Add a safe environment template.
- [x] Add process liveness and runtime/database readiness probes.
- [x] Add a one-shot scheduled worker command.
- [x] Deploy the path-only request-logging change in staging with commit `25edf18`; Render marked the new build live. Review access to and retention of logs written before that deployment.
- [ ] Choose the managed hosting project and configure the real HTTPS app URL.
- [ ] Provision production PostgreSQL with private connectivity, automated backups, and a tested restore.
- [ ] Configure production Shopify API credentials, required Store Credit read/write scopes, and a 32+ character worker secret.
- [ ] Configure Resend API key and verified sender domain if branded email mode is enabled.
- [ ] Configure a one-minute scheduled worker using `npm run worker:once`.
- [ ] Verify `/healthz` and `/readyz` after deployment.
- [ ] Configure centralized logs, error monitoring, uptime checks, and alerts for queue age, failures, and review-required financial operations.
- [ ] Establish retention and deletion policies for webhook payloads, audit metadata, privacy exports, and financial records.
- [ ] Define a rollback procedure that does not reverse or drop applied database migrations.

## Shopify App Pricing implementation and configuration

- [x] Add Partner API active-subscription lookup and plan-handle mapping.
- [x] Add durable per-shop/per-order usage outbox with stable hashed idempotency keys.
- [x] Add App Events API sender and trial / Business / billing-cycle / plan-snapshot guards.
- [x] Add worker retries and review-required state for unresolved usage deliveries.
- [x] Add pure billing-policy tests for plan changes, cycle boundaries, trial status, and idempotency.
- [x] Persist unknown billing eligibility as a review row without blocking rewards.
- [x] Expose billing queue counts and review items in Operations and scheduled-worker logs.
- [x] Add the Plan & usage page and Shopify-hosted plan-selection link.
- [x] Enforce branded-email entitlement in settings, reward issuance, and delivery worker.
- [ ] Create public plans with recurring item handles `starter_plan`, `growth_plan`, `professional_plan`, `business_plan`.
- [ ] Configure `orders_processed` as graduated pricing: 1–100 / 1–300 / 1–1,000 units at $0.00, then each additional unit at $0.10 on Starter / Growth / Professional; Business has no meter.
- [ ] Set 14-day trials on Growth, Professional, and Business; Starter has no trial.
- [ ] Configure Partner API client with Manage apps permission and set Partner ID/token, app GID, and app secrets in staging.
- [ ] On 2026-12-01 the staging Plan & usage page reported that Shopify App Pricing credentials are not configured, with no selected plan or usage totals. Configure private Partner API credentials and Partner Dashboard plans/meters/trials, then verify plan selection before claiming live billing works.
- [ ] Verify subscription item handles and no-charge plan selection on a development store.
- [ ] Verify duplicate fulfillment webhooks produce one usage row and one App Events idempotency key.
- [ ] Verify trial usage is not submitted, Business sends no events, and events fall within the active billing cycle.
- [ ] Inspect Dev Dashboard App Billing Event logs; HTTP 202 is receipt, not final billing validation.

## Commercial and Shopify App Store gates

Pikmora Perks uses Shopify App Pricing. Starter is $0/month with 100 evaluated orders then $0.10/order; Growth is $9/month with 300 then $0.10/order; Professional is $19/month with 1,000 then $0.10/order; Business is $49/month with unlimited orders and no overage. Growth, Professional, and Business have a 14-day trial; Starter is free forever. Branded email and expiry reminders are Professional/Business features.

- [ ] Confirm the launch feature boundary and referral disclosures.
- [ ] Verify Shopify API scopes are minimal and accurately described.
- [ ] Verify privacy compliance webhook subscriptions are deployed and tested.
- [ ] Publish accessible privacy policy, terms, support contact, and support documentation.
- [ ] Complete App Store listing assets, feature descriptions, screenshots, and review notes.
- [ ] Review Shopify policy compliance and data handling with appropriate legal advice.

## Safety invariants

1. Shopify Native Store Credit is the authoritative customer balance.
2. Pikmora Perks never calculates or displays a wallet balance by summing its own ledger.
3. A credit or debit mutation with an uncertain external outcome is not blindly repeated.
4. Every financial operation is scoped to the authenticated Shopify shop.
5. Customer and shop privacy requests must remain observable until completed or escalated.
6. Production deployment and migration must be deliberate, backed up, and separately validated.
