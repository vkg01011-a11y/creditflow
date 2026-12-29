# Pikmora Perks product-readiness checklist

Updated: 2026-12-29

This is an engineering readiness tracker, not a claim that the app is approved for production or the Shopify App Store.

## Current staging checkpoint — 2026-12-29 (authoritative)

- Staging branch `feature/pikmora-dashboard-redesign-staging` is at `bb168cc2866c27231d0fe9ab1c5669fe2fd5765d`; the two latest commits update documentation only, with no application-code changes after `8bc80d931ac17f3e4f48e724e451cd1b929464d3`. GitHub Actions run #1045 passed on the current branch head: clean PostgreSQL migrations/integrations, 323 passing tests (23 skipped; 0 failures), TypeScript, ESLint, production build, Shopify extension/Theme Check, and private GHCR image publication. Run #1045 published image digest `sha256:52042c7e991cadc0dc9dd58d73e3e0d7b5563853fa2b044b91562cdaaaf5a4c0`; Render is still serving the equivalent application-code image `sha256:c793affac3a321390d776717249f2d99a038571527d3` from commit `8bc80d9` because the changes since it are documentation-only.
- Render now deploys the existing staging web service and five-minute cron worker from `ghcr.io/vkg01011-a11y/creditflow-staging:latest`, using the Render registry credential named `creditflow-ghcr-staging`. Both image deployments are LIVE. The web service returned `/readyz 200` and authenticated app routes returned HTTP 200. The most recent cron run on 2026-12-29 10:30 UTC completed successfully (worker HTTP 200). The current WorkerRun audit has 7,465 completed rows and no failed rows; 29/29 Prisma migrations are complete with zero incomplete or rolled-back migrations. The last 24-hour Render request-log query returned no HTTP 5xx responses. Repeated `/readyz` requests returned HTTP 200, and the internal worker endpoint returned HTTP 200. An external direct probe from the audit runtime could not resolve the Render hostname, so route health is evidenced by Render logs rather than that direct probe. The Blueprint is back on auto-sync. Existing web/worker/DB plans and the staging database were not changed; production remains untouched.
- This image-based staging deployment bypasses Render source-build pipeline minutes for the existing staging web and worker. GitHub Actions builds and pushes the image; Render pulls it. Keep the GHCR package private and retain the Render registry credential. Do not create a second web service to deploy the image.
- Staging Render web environment contains Shopify app, worker, Resend and encryption configuration. The Partner billing secrets `SHOPIFY_PARTNER_ID`, `SHOPIFY_PARTNER_API_ACCESS_TOKEN`, and `SHOPIFY_APP_GID` are absent. `CREDITFLOW_SUPPORT_EMAIL` is also absent. Secret values were not read or exposed.
- The staging database currently has one ACTIVE merchant, `creditflow-dev-vivek.myshopify.com`, currency INR, with onboarding marked complete. The stored offline Shopify session scopes do not include `read_store_credit_account_transactions`, although the app configuration declares it. Reauthorization is required before Native Store Credit transaction-history analytics and expiry flows can be accepted.
- **Reward safety — do not place another fulfillment test order yet.** The live database currently has three enabled rules: `100 store credit` (fixed ₹100; date window ended 2026-12-22), `10% store credit` (stored percentage is 2.00%, not 10%), and `CreditFlow QA - Fixed Credit` (fixed ₹1). Rules execute by ascending priority and the first matching rule wins; they do not stack. The database also contains 15 issued grants with the QA rule snapshot. Review/disable or correct these rules through the authenticated Rewards UI before any new test order. Do not edit financial rows directly.
- **Credit-ledger reference integrity:** the staging database contains 30 CreditGrant rows; all 30 have both a Shopify Store Credit account GID and Shopify transaction GID. Fifteen `CreditFlow QA - Fixed Credit` grants total ₹15 and remain ISSUED; these are real Shopify-linked test credits and must be reconciled against the test customer accounts before cleanup. Eleven CreditReversal rows are REVERSED for ₹37.04 total and all have Shopify transaction references. Three `NO_REVERSAL` rows are amount ₹0 and have no Shopify transaction reference; preserve and reconcile their original grant/refund basis. There are no duplicate CreditGrant event keys. The app ledger is audit metadata only; Shopify Native Store Credit remains authoritative.
- **Manual-review queues remain open.** There are 25 `BillingUsageEvent` rows in `REVIEW_REQUIRED` because Shopify plan eligibility could not be verified; no usage event was sent. There are 7 `REFUNDS_CREATE` webhook rows in `REVIEW_REQUIRED`: six tax/adjustment-only refunds with no merchandise lines and one refund with no merchandise lines. No automatic Store Credit debit was made for these records. The separate `CreditReversal` table contains 11 `REVERSED` and 3 `NO_REVERSAL` rows. Preserve these records and reconcile against Shopify/Partner records; do not clear them or blindly retry financial mutations.
- **Email evidence and remaining acceptance:** the database contains 12 signed `email.sent` and 12 `email.delivered` provider events. One verified sending domain and one active encrypted merchant-scoped Resend key were previously confirmed. A second live merchant/domain isolation test, controlled bounce/complaint acceptance, and desktop/mobile inbox rendering remain open. The email suppression table currently has no suppression rows; that is not proof bounce/complaint behavior has been accepted. BIMI remains optional.
- **Privacy and data controls:** the current `PrivacyRequest` table has no rows. This is an empty-queue observation, not proof of end-to-end privacy webhook acceptance or a clean install/uninstall/redaction test.
- **Quality gates:** the run #1043 dependency audit reports 41 vulnerabilities across all dependencies (8 moderate, 33 high, 0 critical) and 7 production dependency findings (2 moderate, 5 high, 0 critical). The shared promotional-widget JavaScript asset is 11,953 bytes against the 10,000-byte app-block threshold (reported for three blocks). These remain release work; do not use an unreviewed force upgrade to clear the audit.
- **Launch decision: NOT READY for a public production launch yet.** Remaining gates include reward-rule cleanup and safe test plan, manual refund/billing reconciliation, Shopify scope reauthorization and authenticated analytics/balance reconciliation, Partner Dashboard plans/meters/trials and Partner API secrets, second-merchant email isolation and inbox/bounce tests, dependency review, app-block bundle reduction, production infrastructure/backups/restore/monitoring, privacy/install/uninstall testing, and public support/privacy/terms/App Store review materials. The January 1, 2027 target is a deadline, not evidence that these gates have passed.

## Historical staging checkpoint — 2026-12-28 (superseded by the 2026-12-29 checkpoint)

- Staging branch `feature/pikmora-dashboard-redesign-staging` is at `f419a3af7e062dd1b948e6eb1438eff0da9375f3`. GitHub Actions run #1038 passed: clean PostgreSQL migrations and integrations, 323 passing automated tests (23 skipped), TypeScript, ESLint, production build, Shopify extension/Theme Check and Docker image build. The added concurrent merchant/domain Resend-key provisioning regression passed.
- Render web deployment `dep-dcp20pbbc2fs7391pdn0` and worker deployment `dep-dcp20pjbc2fs7391pe6g` are LIVE on `f419a3af`. The web pre-deploy step completed with no pending migrations; Render readiness logs returned `GET /readyz 200`. No web 5xx request logs were returned for the seven-day audit window. Production remains untouched.
- The Render worker cron is active every five minutes. Its 2026-12-28 08:50 UTC run returned HTTP 200, `success=true`, and zero jobs claimed. This confirms scheduler/idle-queue health only, not work throughput.
- Staging Render environment variable names include `RESEND_DOMAIN_MANAGEMENT_API_KEY`, `RESEND_CREDENTIAL_ENCRYPTION_KEY`, `RESEND_WEBHOOK_SECRET`, `RESEND_API_KEY` and `CREDITFLOW_EMAIL_FROM`. Secret values were not read or exposed. The Shopify Partner billing variables `SHOPIFY_PARTNER_ID`, `SHOPIFY_PARTNER_API_ACCESS_TOKEN` and `SHOPIFY_APP_GID` are not configured; `CREDITFLOW_SUPPORT_EMAIL` is also absent.
- The staging database has one merchant with one verified sending domain and one ACTIVE merchant-scoped Resend Sending Access key, with its token encrypted at rest. Twelve unique Resend messages have paired signed `email.sent` and `email.delivered` evidence across credit-issued, expiry and reversal types (2026-12-18 through 2026-12-21); one additional message is ACCEPTED without a delivered event. Seventeen older FAILED notifications (2026-12-11 through 2026-12-14) all carry the provider's `example.com` test-recipient restriction; preserve them as historical evidence.
- Only one live merchant domain is connected. The second live merchant isolation test, controlled bounce/complaint acceptance, and desktop/mobile inbox rendering remain open. BIMI is optional and does not gate delivery.
- The staging offline Shopify session for `creditflow-dev-vivek.myshopify.com` includes `read_all_orders`, but lacks `read_store_credit_account_transactions`, despite the scope being declared in app configuration. Reauthorization is still required before accepting transaction-history analytics and expiry flows.
- **Reward test safety:** a read-only staging DB audit found three enabled rules: `CreditFlow QA - Fixed Credit` (₹1 fixed), `10% store credit` (stored value 2.00%, not 10%), and `100 store credit` (₹100 fixed). No new fulfillment order was placed. Pause/review these rules in the embedded Rewards page before placing any new live test order; do not assume the earlier two-rule/paused-state notes remain current.
- **Review queues:** 25 billing-usage events are `REVIEW_REQUIRED` because the app could not verify the Shopify subscription plan; no usage event was sent. Seven `REFUNDS_CREATE` webhook events are `REVIEW_REQUIRED` because they contain no merchandise refund lines (six tax/adjustment-only and one empty-line refund); no automatic Store Credit debit was made. Keep these records in review; do not retry or clear them. The separate `CreditReversal` table has 11 `REVERSED` rows with Shopify transaction references and 3 `NO_REVERSAL` rows; no row in that table is currently `REVIEW_REQUIRED`.
- **Quality and release gates:** the dependency audit reports 41 total issues (8 moderate, 33 high, no critical), with 7 production dependency issues (2 moderate, 5 high, no critical). Shopify CLI also reports the shared promotional-widget JavaScript asset at 11,953 bytes against its 10,000-byte app-block threshold (reported for three blocks); the CLI exits successfully, but size remediation remains open.
- Remaining staging gates include pausing/reviewing the three enabled reward rules before new orders, reauthorizing `read_store_credit_account_transactions`, authenticated Analytics UI and live balance reconciliation, a second live merchant email isolation test, inbox rendering, controlled bounce/complaint tests, Partner Dashboard credentials/plans/meters, dependency remediation, extension bundle-size reduction, and install/uninstall/privacy/backup/restore acceptance.

## Historical staging health checkpoint — 2026-12-01 15:23 UTC (superseded by the current checkpoint)

- GitHub Actions push and PR validations for branch head `4e63534` both passed (runs #427 and #428), including clean PostgreSQL migrations, six focused database integrations, the full test suite, TypeScript, ESLint, production build and Docker image build.
- Render web deploy `dep-dc7ec14s728c73bnrog0` and worker deploy `dep-dc7ec1cs728c73bnrsl0` are live on `4e63534`. The web build and pre-deploy migration succeeded; both services use `checksPass` auto-deploy gating.
- The worker's `lastSuccessfulRunAt` was 15:23:18 UTC. No worker error logs, web error logs, or web 5xx request logs appeared from 15:22:45–15:23:37 UTC. A successful scheduled call is an idle-queue health check unless claimed work is separately observed.
- Render marks the web deployment live with `/readyz` configured. A direct `/readyz` probe from this workstation failed DNS resolution, so no external response body/status was captured.
- A staging incident earlier today caused 78 worker attempts to fail from 06:00:36Z through 07:17:17Z because the database lacked `Notification.firstAttemptAt`. Migration `20261201120000_email_delivery_and_reversal_notifications` adds this column; the current web deployment's pre-deploy migration succeeded. Preserve this incident history.
- Remaining release gates: Shopify approval/config deployment/merchant reauthorization for `read_all_orders`; authenticated browser verification and live balance reconciliation for Analytics; manual reconciliation of the existing review-required refund without retrying a debit; valid Resend API key, verified sender, webhook signing secret and inbox test; Partner Dashboard plans/meters and private Partner API credentials; dependency-advisory remediation; and install/uninstall/privacy/backup/restore acceptance.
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

## Milestones 1–4 acceptance review (2026-12-01; historical evidence, superseded by current checkpoint)

- **M1 — Advanced Reward Automation:** historical code/CI acceptance passed. The staging offline session checked on 2026-12-28 now includes `read_all_orders`; live previous-order/win-back execution against real history is still untested. The reward engine continues to fail closed unless Shopify returns an exact all-time count. Both saved rules were previously recorded as paused; confirm their current state and intended percentage before any fulfillment trial.
- **M2 — Native Shopify Store Credit Analytics:** staging service-level acceptance passed: the live analytics service read the one known account and complete transaction history (1/1), with zero account failures, incomplete histories or page-cap warnings; separate balance and transaction probes returned HTTP 200 without GraphQL errors. Authenticated browser/UI acceptance of `/app/analytics` is still open. This connector cannot establish the embedded app's authenticated browser rendering.
- **M3 — Refund & Credit Reliability:** refund reservation/concurrency/recovery, worker SQL and privacy lifecycle integration tests passed in Actions #427/#428. The merchant Refunds page exposes grant and stored Shopify debit-transaction references for read-only reconciliation. One staging reversal remains `REVIEW_REQUIRED` with amount 0 and reason `OTHER_REVIEW_REASON`; preserve it for manual reconciliation and do not retry a debit. The Render-hosted SQL connector is blocked by the database's empty external IP allowlist, so the Shopify refund records cannot safely be matched to that review row. No debit was repeated.
- **M4 — Branded Customer Email:** code/DB acceptance remains passed. Newer live staging evidence supersedes the older 2026-12-01 provider diagnostic: one merchant domain is verified with an active encrypted domain-scoped Sending Access key, and 12 unique Resend messages have both signed `email.sent` and `email.delivered` events. A second live merchant isolation test, inbox rendering and desktop/mobile review remain outstanding.
- **Application and security code changes:** source changes include the all-time order-history fail-closed guard, safe analytics diagnostics, restored worker Shopify Admin import, removal of unused product-webhook payload logging, six-item navigation, Refunds reconciliation references, `cross-spawn` 7.1.0, and React Router 7.18.7. The 2026-12-29 staging release adds the private GHCR image-publish path and changes the existing Render staging web/worker resources to pull that image. The deployed image is pinned by digest in the checkpoint above.
- **Render staging:** web deploy `dep-dc7ec14s728c73bnrog0` and worker deploy `dep-dc7ec1cs728c73bnrsl0` are live on `4e63534`; the web pre-deploy migration succeeded. Post-deploy sampled web and worker error logs and web 5xx logs were empty. A direct local `/readyz` request failed DNS resolution.
- **CI:** Actions #427 (push) and #428 (PR) passed clean PostgreSQL migrations, six focused database integrations, full tests, TypeScript, ESLint, production build and Docker image build on `4e63534`.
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

Current store caution (rechecked 2026-12-29): three rules are enabled: an expired ₹100 fixed rule, a rule named “10% store credit” whose saved percentage is 2.00%, and a ₹1 QA fixed-credit rule. Do not place another fulfillment test order until these are reviewed in the authenticated Rewards UI.

## Automated validation status

- [x] Latest local audit on `4e63534`: clean `npm ci --no-audit --no-fund`, `npm ls --depth=0`, Prisma client generation and schema validation, `npm test` (186 passed, 13 PostgreSQL-gated tests skipped), TypeScript typecheck, ESLint and production build. No local PostgreSQL URL was configured, so database integrations were exercised by CI rather than this workstation. The build emitted the existing React Router v8 future-flag warnings.
- [x] GitHub Actions runs #427 (push) and #428 (PR) passed on `4e63534`, including clean PostgreSQL migration deployment, six focused database integration checks, full tests, typecheck, lint, production build and Docker image build.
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
- [x] Test duplicate fulfillment replay does not issue a second Store Credit credit or a second customer notification; Actions #427/#428 passed this regression.
- [x] Add and run PostgreSQL tests for concurrent duplicate reservations, incremental partial/full totals, persisted Shopify transaction refs and stale lease recovery; GitHub Actions run 269 passed these cases.
- [x] Integration-test expiry-scan cursor continuation and crash recovery against clean PostgreSQL; GitHub Actions #365 passed both bounded-page continuation and simulated worker-interruption recovery.
- [x] Verify expiry-scan cursor and lease reset when reminder mode, enablement, or reminder-day settings change; the `email-reminder-schedule` unit regression passed in the current full test run #365.
- [x] Verify an expiry reminder is suppressed when Shopify removes the transaction expiry before delivery; Actions #427/#428 passed this regression.
- [x] Keep the PostgreSQL privacy integration suite skippable without local DB credentials by deferring service bootstrap until its DB-test flag is enabled; `npm test` passes with 13 DB-gated tests skipped locally.
- [x] Verify customer data request exports linked refund reversals and refund webhook records; GitHub Actions #365 passed the clean-PostgreSQL privacy integration test.
- [x] Verify customer redaction pseudonymizes refund references and removes customer-linked data; GitHub Actions #365 passed the clean-PostgreSQL privacy integration test.
- [x] Verify shop redaction removes shop-owned merchant records, sessions, and privacy inbox data; GitHub Actions #365 passed the clean-PostgreSQL privacy integration test.
- [ ] Test install, reauthorization/scope changes (including the missing Store Credit transaction-history scope), uninstall/reinstall, offline token expiry, and app removal.

## Reward schedule and Native Store Credit analytics gates

- [x] Confirm the staging offline OAuth session includes `read_all_orders` (read-only DB audit, 2026-12-28). [ ] Exercise previous-order/win-back against real customer/order history; passing the scope check alone is not live behavior acceptance.
- [ ] Reauthorize the staging installation to grant `read_store_credit_account_transactions`, which is declared in app config but absent from the current stored offline session. Then open `/app/analytics` in an authenticated staging browser session and confirm balances, transaction categories, coverage counts and INR formatting.
- [ ] Validate actual Shopify Native Store Credit balances and checkout redemption, refund reversal, expiration, debit revert, and currencies against real dev-store records. The earlier Analytics page snapshot showed no balance or transactions despite successful Setup probes; later service-level reads succeeded for 1/1 known account, but an authenticated page reconciliation is still pending.
- [ ] Exercise the 100-account and 1,000-transactions-per-account limits with representative staging data and confirm warning counts; current automated coverage uses test fixtures only.
- [ ] Test collection INCLUDE/EXCLUDE and scheduled/history conditions against real products and real order history. The new local tests use fixtures; no live orders were placed. Pause/review the active ₹1.00 QA reward rule before any fulfillment trial.

## Customer email release gates

- [x] Implement Shopify-native versus Pikmora Perks-branded issue email selection without sending both for one grant.
- [x] Implement merchant email design controls and live preview.
- [x] Implement a plan-gated test email send for the saved merchant design.
- [x] Implement opt-in expiry reminders with Shopify remainingAmount verification and idempotent queued delivery.
- [x] Configure merchant-specific Resend Sending Access credentials: one verified merchant domain and one ACTIVE domain-scoped key are present in staging; the token is encrypted at rest and the key is selected per authenticated shop.
- [x] Add linked reversal notifications, exact currency formatting, safe HTML/text rendering, provider-event idempotency, signed webhook verification, and provider-evidence delivery statuses.
- [x] Add unit fixtures for API rejection, network timeout/retry backoff, stable provider idempotency, expiry amount/date changes, partial reversal messages, bounce/complaint suppression and customer-redaction cleanup.
- [x] Run the clean-PostgreSQL email provider-event, reversal-link, and suppression integration test; GitHub Actions #365 passed it on the current branch head.
- [x] Configure the staging webhook signing secret and verify signed Resend provider events: 12 unique provider messages have paired `email.sent` and `email.delivered` events. [ ] Confirm bounce/complaint handling with a controlled provider test.
- [x] Verify one real merchant sending domain and controlled credit-issued, expiry and reversal delivery: staging contains 12 unique delivered provider messages. [ ] Add a second live merchant with a separate domain and verify credential isolation and inbox delivery end-to-end.
- [ ] Configure a real `CREDITFLOW_SUPPORT_EMAIL` in staging; the environment template intentionally contains no support address.
- [ ] Review delivered credit-issued, expiry and reversal emails in real inboxes across desktop/mobile clients; inspect branding, rendering, links and spam placement.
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
