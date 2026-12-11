# Pikmora Perks — 7-Day Accelerated Production Launch Sprint

**Planning baseline:** 11–17 December 2026 (Asia/Kolkata).  
**Release posture:** STAGING ONLY. No production activation, production data migration, merge to `main`, or merge of PR #1 without explicit owner approval.  
**Sprint rule:** One full dedicated testing day per milestone. The date range is a target, not permission to skip tests. Any critical failure keeps that milestone **BLOCKED** and moves all dependent milestones; the sprint may extend beyond seven calendar days.

## Operating rules

1. Complete implementation, staging deployment, fixture preparation, test scenario preparation and environment-health checks before each milestone's dedicated test day.
2. Execute the full test matrix on that day. Record pass/fail evidence, fix critical defects, then run regression tests.
3. Never mark a milestone PASS because CI passed, the worker ran, or the calendar says it is due.
4. Use isolated development/test stores, customers and test orders. Get explicit approval before any action that could alter a real customer's Shopify Store Credit balance or create a real paid charge.
5. Never blindly retry an uncertain Shopify debit. Shopify's Native Store Credit transaction history is authoritative; the app ledger is supporting metadata.
6. No unrelated features or UI redesigns. No TinyFish, no new paid service, and no new API scopes without an exact feature rationale and owner approval.
7. All code changes stay on the staging feature branch. The documentation branch is not deployed. Do not touch `main`, production secrets or production infrastructure during testing.
8. If a Shopify approval, DNS change, legal review or App Store review is pending, mark it as an external dependency; do not report it as a completed engineering task.

## Status vocabulary

Only use: **NOT STARTED**, **IN PROGRESS**, **PASS**, **FAIL**, **BLOCKED**.

- PASS requires all acceptance criteria and attached evidence.
- FAIL means a test ran and failed.
- BLOCKED means a required precondition, access path, external approval or critical defect prevents a valid test.
- A worker run, CI pass or HTTP 200 alone is not proof of financial correctness.

## Seven-day sequence

| Day / target date | Milestone | Priority | Current status |
|---|---|---|---|
| Day 1 — Fri 11 Dec 2026 | Store credit and refund reliability | Critical | **BLOCKED** — refund reconciliation evidence is inaccessible through current read-only DB route; see D1-01 |
| Day 2 — Sat 12 Dec 2026 | Reward engine and automation | Critical | **NOT STARTED** — gated by Day 1 PASS |
| Day 3 — Sun 13 Dec 2026 | Shopify integration and compatibility | Critical | **NOT STARTED** — gated by Day 2 PASS |
| Day 4 — Mon 14 Dec 2026 | Email and notifications | High | **NOT STARTED** — gated by Day 3 PASS |
| Day 5 — Tue 15 Dec 2026 | Production infrastructure, security and privacy | Critical | **NOT STARTED** — gated by Day 4 PASS; prod setup remains separate and approval-gated |
| Day 6 — Wed 16 Dec 2026 | Shopify billing and commercial model | High | **NOT STARTED** — gated by Day 5 PASS |
| Day 7 — Thu 17 Dec 2026 | End-to-end acceptance and launch decision | Critical | **NOT STARTED** — gated by all prior milestones PASS |

**Calendar caveat:** if Day 1 or any later day is BLOCKED or FAIL, move the remaining dedicated test days forward. Do not compress two milestones into one day to preserve 17 December.

---

## Day 1 — Store credit and refund reliability

**Milestone ID:** D1 / P1  
**Priority:** Critical  
**Status:** **BLOCKED**

### Pre-test implementation and preparation

- Inspect the refund reversal service, reservation/idempotency constraints, webhook inbox and worker retry/review handling on the staging branch.
- Establish a read-only route to inspect both the exact app review row and Shopify's authoritative Native Store Credit account transaction history. Do not widen database access or alter allowlists until explicitly approved.
- Prepare isolated test customers, test orders and a documented mapping between order, shop, customer, credit account, app refund record and Shopify transaction IDs.
- Confirm staging health, deployment commit, database migrations and worker health before any financial test.
- Keep all QA reward rules paused until their configuration has been reviewed. A prior audit found a saved rule titled “10% store credit” with a stored percentage value of 2; confirm intended value before enabling or testing it.

### Test matrix

| Test ID | Scenario | Required result / evidence |
|---|---|---|
| D1-01 | Reconcile the outstanding refund reversal | Match the exact app review record to the Shopify account and transaction history; determine whether a debit exists, whether it is absent, or whether evidence is incomplete. No retry while uncertain. |
| D1-02 | Store-credit issuance | One qualifying test event creates one Shopify credit transaction and one traceable app record; identifiers and amount match. |
| D1-03 | Full refund | Exact reversal amount is calculated and reconciles with the original issued credit, subject to the app's documented redeemed-credit policy. |
| D1-04 | Partial refund | Reversal matches the refunded eligible amount; unrefunded portion remains correctly accounted for. |
| D1-05 | Multiple partial refunds | Cumulative reversals never exceed the eligible original reward; each refund is individually idempotent. |
| D1-06 | Order cancellation | Cancellation path follows the documented issuance/refund state and creates no duplicate debit. |
| D1-07 | Refund after cashback issuance | Issued reward is located and reversed once according to policy. |
| D1-08 | Refund after earned credit has been redeemed | Insufficient balance is handled safely; no negative/unauthorized balance and no blind repeated debit. |
| D1-09 | Duplicate refund webhook | Replays do not produce a second financial mutation. |
| D1-10 | Failed or uncertain refund processing | Transitions to retry/review state with durable evidence; external mutation uncertainty is not treated as a safe retry. |
| D1-11 | Insufficient available credit | No debit beyond available/eligible balance; failure is recorded and observable. |
| D1-12 | Shopify/app transaction history | Shopify transaction IDs, account IDs, amounts, currency, direction and timestamps reconcile to app metadata. |

### Acceptance criteria

- Every test credit/debit is traceable from the originating order/refund through its app record and Shopify transaction ID.
- Full, partial and multiple partial refund calculations are correct.
- No duplicate Shopify financial mutation under webhook replay or worker retry.
- Shopify's balance and transaction history reconcile with the app's metadata.
- Uncertain operations remain reviewable and are never automatically re-debited without reconciliation.
- Tests use isolated development customers/orders; no real-customer balance is changed.

### Current evidence and blocker

- Prior audit identified one unresolved reversal in `REVIEW_REQUIRED`, amount 0, reason `OTHER_REVIEW_REASON`. This is not resolved by the status alone.
- On 11 Dec 2026, Render confirmed the staging PostgreSQL database `creditflow_staging` is available, but its IP allowlist is empty and the read-only Render SQL connector is denied. The connector specified three /32 addresses to add; no network change has been made.
- Recent worker logs show successful cron invocations but zero jobs claimed and zero refund counters processed/reviewed in the sampled runs. This does not prove the existing review record was reconciled or removed.
- **Next action:** obtain an approved, least-exposure read-only method to inspect the exact staging record and separately retrieve the matching Shopify Native Store Credit transaction history. Until both sides match, D1-01 and Day 1 remain BLOCKED.
- **Prohibited action:** do not call a debit mutation, rerun the refund handler, reset the review record, or mark it complete merely to clear the queue.

### End-of-day report

Record: milestone/test IDs; features exercised; passed/failed/blocked cases; defect IDs; fixes; regression results; remaining blockers; Git commit; staging deploy ID; sanitized logs/transaction evidence; and whether Day 2 can begin. Attach evidence without publishing tokens, customer personal data or secret values.

---

## Day 2 — Reward engine and automation

**Milestone ID:** D2 / P2  
**Priority:** Critical  
**Status:** NOT STARTED — requires Day 1 PASS.

### Pre-test preparation

- Complete implementation fixes from Day 1 and deploy to staging.
- Confirm the exact reward rule schema, trigger evaluation, eligibility calculation, rounding/currency rules and idempotency key.
- Keep saved QA rules paused until their settings are verified; correct the percentage rule only after confirming the intended percentage.
- Create isolated test shops/customers/orders and fixtures for all eligibility branches.

### Test matrix

| Test ID | Scenario | Required result / evidence |
|---|---|---|
| D2-01 | Fixed store credit | Exact fixed amount issued once. |
| D2-02 | Percentage cashback | Correct percentage, decimal precision and rounding. |
| D2-03 | Order-based calculation | Eligible order subtotal/basis matches documented calculation. |
| D2-04 | Product-based calculation | Only qualifying products contribute. |
| D2-05 | Collection-specific reward | Collection membership and product eligibility are correct. |
| D2-06 | Minimum order value | Below threshold excluded; boundary and above-threshold included. |
| D2-07 | Maximum reward cap | Cap applies exactly and consistently. |
| D2-08 | Prepaid-only eligibility | Paid/prepaid orders included only according to configured status/payment semantics. |
| D2-09 | COD exclusion | COD orders excluded when rule says so. |
| D2-10 | Customer eligibility | Customer conditions, tags and exclusions are respected. |
| D2-11 | Order paid / fulfilled triggers | Each configured trigger behaves as specified; no reward before eligibility. |
| D2-12 | Multiple fulfillment events | Multiple fulfillments do not multiply the order-level reward unless explicitly designed. |
| D2-13 | Duplicate webhook delivery | Duplicate event never causes duplicate credit. |
| D2-14 | Out-of-order events | Later/earlier events converge to a valid final state without double issue. |
| D2-15 | Worker restart / failed job retry | Lease recovery and retry preserve exactly-once financial effect. |
| D2-16 | Multi-store isolation | A shop cannot read or mutate another shop's rules, jobs, customers or credits. |

### Acceptance criteria

- Reward value, calculation basis, eligibility and trigger are correct for all boundaries.
- Every qualifying order receives the correct reward at most once.
- Duplicate, repeated, delayed and out-of-order events do not duplicate credit.
- Worker crash/restart and retries do not create a second external mutation.
- Customer balance remains consistent with Shopify Native Store Credit.
- Cross-merchant reads and writes are denied.

### Evidence

Test fixture IDs (non-PII), rule snapshots, event/webhook IDs, Shopify transaction IDs, expected-vs-actual calculations, worker logs, automated test output, regression results, commit and staging deploy ID.

---

## Day 3 — Shopify integration and compatibility

**Milestone ID:** D3 / P3  
**Priority:** Critical  
**Status:** NOT STARTED — requires Day 2 PASS.

### Pre-test preparation

- Complete and deploy staging fixes from Day 2.
- Prepare a fresh Shopify development store and a second store for tenant-isolation tests.
- Produce a least-privilege scope matrix: each scope must map to a concrete API operation and user-visible feature.
- Document the purpose and necessity of `read_all_orders` for lifetime prior-order/winback conditions. It is a protected scope; if this feature is not approved and retained, remove/disable those lifetime-history conditions rather than silently depending on the scope.
- Inspect extension targets/API versions and clearly identify unsupported checkout or customer-account surfaces.

### Test matrix

| Test ID | Scenario | Required result / evidence |
|---|---|---|
| D3-01 | Fresh OAuth installation | Correct app, shop identity, redirect, scopes and authenticated session. |
| D3-02 | Reinstallation | Session/token lifecycle is correct; no duplicate tenant or broken state. |
| D3-03 | API permissions | Only necessary scopes are requested; missing protected scope fails closed for dependent features. |
| D3-04 | Customer authentication | Logged-in customer identity is validated by Shopify; forged/missing identity is rejected. |
| D3-05 | Native Store Credit access | Account and transactions read from the correct shop/customer. |
| D3-06 | Product theme app block | Block installs, renders and respects app-provided data. |
| D3-07 | Cart theme app block | Block renders and updates correctly for cart context. |
| D3-08 | Widget positioning | Merchant-selected placement does not break theme layout; verify desktop and mobile. |
| D3-09 | Checkout extension | Verify supported target, availability and network access; no unsupported behaviour is advertised. |
| D3-10 | Shopify Plus restrictions | Document plan/checkout limitations using actual target compatibility. |
| D3-11 | Thank-you / order-status surfaces | Verify actual configured extension targets; identify unsupported or deprecated surfaces. |
| D3-12 | Legacy / new customer accounts | Verify each supported account surface; do not advertise the currently disabled customer-account placeholder as functional. |
| D3-13 | App uninstall | Webhook arrives, tenant data lifecycle is correct and access is revoked. |
| D3-14 | Cross-merchant identity | A valid customer/session for Shop A cannot access Shop B's account or widget data. |

### Acceptance criteria

- A fresh development store installs and authorizes successfully.
- API scopes are least-privilege and all are justified by specific operations.
- Theme/checkout/account targets work only where genuinely supported.
- Unsupported features and plan limitations are documented before merchant onboarding.
- App proxy/customer identity cannot be forged or crossed between shops.
- Uninstall behaviour is verified.

### Known review items

- Prior audit found `read_all_orders` not granted; scope rationale and approval decision remain open.
- The customer-account extension target exists, but its source is an intentionally disabled placeholder. It must be implemented and tested or removed from launch promises.
- Do not request any additional permission without an approved exact-purpose matrix.

### Evidence

OAuth/install/reinstall traces, granted-scope snapshot, redacted authentication tests, extension build and runtime evidence, desktop/mobile screenshots, cross-tenant negative tests, uninstall webhook evidence, commit and deploy ID.

---

## Day 4 — Email and notifications

**Milestone ID:** D4 / P4  
**Priority:** High  
**Status:** NOT STARTED — requires Day 3 PASS.

### Pre-test preparation

- Complete and deploy staging fixes from Day 3.
- Decide whether branded Resend email is in launch scope. Shopify-native notifications remain the safe fallback.
- Verify sender domain and credentials without exposing secret values in logs.
- Configure and validate the signed Resend webhook secret before relying on delivery, bounce or complaint events.
- Confirm one notification mode per event to prevent Shopify default and custom email duplication.

### Test matrix

| Test ID | Scenario | Required result / evidence |
|---|---|---|
| D4-01 | Resend credentials | Authenticated provider request succeeds from staging; secret not logged. |
| D4-02 | Sender verification | Sending domain and from-address are verified. |
| D4-03 | Credit-issued email | Correct recipient, amount, currency, order reference and balance context. |
| D4-04 | Custom template | Branding, layout and dynamic variables render correctly. |
| D4-05 | Shopify default mode | Shopify-native mode works without duplicate app email. |
| D4-06 | Custom email mode | Custom mode works and suppresses competing duplicate mode where controllable. |
| D4-07 | Expiry reminder | Only eligible, unexpired/expiring credit and valid customer are included. |
| D4-08 | Refund notification | Correct refund/reversal status and amount; no misleading success message. |
| D4-09 | Dynamic variables | Missing, null, special-character and currency values render safely. |
| D4-10 | Test email function | Sends only to an explicitly designated test recipient. |
| D4-11 | Failed delivery | Failure is persisted and observable. |
| D4-12 | Retry behaviour | Retry is bounded and does not create duplicate sends. |
| D4-13 | Duplicate notification events | Same event produces at most one applicable notification. |
| D4-14 | Signed provider webhook | Valid signature accepted; invalid/replayed signature rejected or idempotently ignored. |
| D4-15 | Settings persistence | Mode, sender and template settings persist after reload. |

### Acceptance criteria

- Test-recipient delivery is confirmed at the receiving mailbox.
- Sender identity is verified and template values are correct.
- Failed delivery/bounce/complaint events are recorded and handled.
- Duplicate notifications are prevented.
- Exactly one applicable notification mode is active for each event.
- Settings persist after reload.
- If Resend remains unverified, custom emails and expiry reminders remain disabled; Shopify-native notification mode is documented as the launch fallback.

### Known review items

Prior audit observed staging Resend authentication returning HTTP 401, an unknown/unverified sender domain and missing `RESEND_WEBHOOK_SECRET`. These must be rechecked. No sender verification or delivery is assumed.

### Evidence

Provider authentication result (status only; no secret), sender DNS/domain verification, message delivery/test recipient evidence, webhook signature test logs, notification outbox/inbox records, settings reload proof, commit and staging deploy ID.

---

## Day 5 — Production infrastructure, security and privacy

**Milestone ID:** D5 / P5  
**Priority:** Critical  
**Status:** NOT STARTED — requires Day 4 PASS. Production creation is separately approval-gated.

### Pre-test preparation

- Finish and deploy all staging code required for operational readiness.
- Prepare a production architecture and cost estimate for approval before creating paid infrastructure.
- Production must be separate: web service, worker, PostgreSQL database, secrets, OAuth configuration, webhook registrations and app URL. Never expose production credentials to staging or vice versa.
- Prepare backup/restore and rollback runbooks before provisioning or activation.
- Confirm monitoring/alerting can use existing approved services; do not buy new services without approval.

### Test matrix

| Test ID | Scenario | Required result / evidence |
|---|---|---|
| D5-01 | Production web/worker/DB isolation design | Separate resource IDs, networks and environment references; no shared staging DB. |
| D5-02 | Production secrets | Unique secret set; no staging secret present; secrets never shown in logs or source. |
| D5-03 | OAuth configuration | Correct production app URL, redirect allowlist and scopes. |
| D5-04 | Webhook configuration | Production endpoint, signature verification and required topics are registered. |
| D5-05 | Database migrations | Repeatable, observable migration on a clean production-equivalent DB. |
| D5-06 | Backup creation | Automated/manual backup exists, with retention and access controls documented. |
| D5-07 | Restore test | Restore into an isolated target and validate schema/data consistency and application startup. |
| D5-08 | Rollback | Document and test app rollback and database recovery limits. |
| D5-09 | Monitoring and alerts | Health/readiness, worker failure, queue age, retry/review counts, DB capacity and financial mutation errors are observable. |
| D5-10 | Error logging | Correlation IDs and safe diagnostics exist; PII, tokens and secrets are redacted. |
| D5-11 | Rate limiting | Shopify API throttling is handled with bounded backoff; no duplicate mutation. |
| D5-12 | Tenant access control | Positive and negative cross-tenant tests pass across app data and jobs. |
| D5-13 | Privacy webhooks | `customers/data_request`, `customers/redact` and `shop/redact` receive valid authenticated delivery and complete lifecycle. |
| D5-14 | Customer data deletion | Required data is deleted/anonymized on policy-defined schedule with retained legal/financial exceptions documented. |
| D5-15 | App uninstall | Revoke access, stop future processing and execute documented retention/deletion policy. |

### Acceptance criteria

- Production infrastructure is separate and not activated until explicit approval.
- Staging cannot access production customer data or credentials; production cannot use staging credentials.
- Backup can be restored and verified.
- Recovery/rollback limits and procedures are documented.
- Tenant isolation, privacy webhooks, retention/deletion and uninstall lifecycle pass.
- No unresolved critical security/privacy defect or exploitable high-severity vulnerability remains.
- Monitoring and alerting are sufficient to detect failures affecting credit, refunds, queues and availability.

### Evidence

Redacted service/resource configuration, environment-key names only (never values), OAuth/webhook configuration, migration logs, backup/restore report, rollback exercise, monitoring screenshots/alerts, tenant-negative tests, privacy webhook payload IDs/statuses, deletion evidence, security scan report and approvals.

---

## Day 6 — Shopify billing and commercial model

**Milestone ID:** D6 / P6  
**Priority:** High  
**Status:** NOT STARTED — requires Day 5 PASS.

### Pre-test preparation

- Verify plan names, pricing, trial length, included order limits and overage policy against approved commercial terms.
- Configure plans and usage meters in the Shopify Partner Dashboard only after owner approval.
- Obtain Partner API credentials in staging; never copy them into production or expose values.
- Prepare same-Partner development test stores and test the billing lifecycle without real paid transactions.
- Confirm failure behaviour is safe: no paid entitlement without valid subscription, no unexpected usage charges.

### Test matrix

| Test ID | Scenario | Required result / evidence |
|---|---|---|
| D6-01 | Plan selection | Merchant sees correct plan name, price, billing interval and included limits. |
| D6-02 | Free plan | Correct limits and no paid subscription event. |
| D6-03 | Trial start | Eligible plan trial starts with exact approved duration and no unintended charge. |
| D6-04 | Monthly subscription approval | Shopify approval screen shows correct recurring price; test environment only. |
| D6-05 | Upgrade | Entitlements and Shopify subscription state synchronize correctly. |
| D6-06 | Downgrade | Future entitlements and billing follow approved effective-date semantics. |
| D6-07 | Cancellation | Paid access is removed/retained according to Shopify subscription state and documented policy. |
| D6-08 | Reinstallation | Existing billing state is recovered; no duplicate subscription is created. |
| D6-09 | Usage charge | One billable event creates one usage record with expected amount and cycle. |
| D6-10 | Duplicate usage event | Idempotency prevents duplicate usage charge. |
| D6-11 | Included order limit | Included usage is not charged as overage. |
| D6-12 | Over-limit usage | Only eligible overage is charged at approved amount. |
| D6-13 | Billing failure / API outage | Retry/review handling avoids duplicate charges and does not grant unsupported entitlements. |
| D6-14 | Subscription synchronization | Local status matches Shopify status after approval, cancellation, trial expiry and reinstall. |
| D6-15 | No unintended charge | Partner Dashboard logs and app records show no charge outside the test plan. |

### Acceptance criteria

- Plans, trials and usage meters match the approved commercial model.
- A new test merchant can select and approve the correct plan in Shopify's supported test environment.
- App entitlements track Shopify subscription state.
- Cancelled/expired subscriptions lose paid access according to policy.
- Reinstall does not create duplicate subscriptions.
- Usage charges are idempotent, within limits and never unexpected.
- No real paid transaction is used without explicit owner approval.

### Known review items

Prior audit found Partner Dashboard plans/meters/trials not yet configured and Partner API credentials missing. Billing code/outbox/idempotency logic exists but has not been proven end-to-end against configured Partner Dashboard plans. An HTTP 202 means a usage event was accepted for processing; it is not proof of final billing acceptance.

### Evidence

Partner Dashboard plan/meter snapshots, redacted credential-presence check, Shopify test approval screen, subscription/billing event IDs, usage-cycle ledger, idempotency replay evidence, cancellation/reinstall results, commit and staging deploy ID.

---

## Day 7 — Complete end-to-end acceptance and launch decision

**Milestone ID:** D7 / P7  
**Priority:** Critical  
**Status:** NOT STARTED — requires Days 1–6 PASS.

### Pre-test preparation

- Freeze the release candidate branch and record exact commit SHA.
- Confirm the candidate is deployed to staging and deployment health is green.
- Prepare one fresh development merchant store, isolated customers/products/orders and test plan.
- Verify all earlier milestone reports and evidence are attached; no unresolved critical/high release blocker.
- Prepare App Store submission checklist, support contact, privacy policy, terms, pricing and product claims.

### End-to-end journey

1. Install Pikmora Perks on a fresh development/test store.
2. Complete onboarding.
3. Authorize the documented Shopify scopes.
4. Create a reward program.
5. Configure product and cart widgets.
6. Configure the supported notification mode.
7. Place an isolated test order.
8. Confirm reward eligibility and calculation.
9. Fulfil the order.
10. Confirm Shopify Native Store Credit issuance and matching app metadata.
11. Inspect customer credit balance through Shopify.
12. Redeem available credit through a supported checkout path.
13. Test a full refund.
14. Test a partial refund.
15. Confirm Shopify and app transaction histories reconcile.
16. Review Overview analytics and transaction history.
17. Test merchant billing only in Shopify's supported test environment.
18. Uninstall and verify privacy/uninstall lifecycle.

### Application-section and device matrix

| Section / surface | Desktop | Mobile | Required result |
|---|---|---|---|
| Overview | Test | Test | Accurate, understandable merchant summary. |
| Rewards | Test | Test | Create/edit/pause rules and see saved configuration correctly. |
| Reward Emails | Test | Test | Exactly one supported notification mode; settings persist. |
| Widgets | Test | Test | Product/cart widget preview, placement and rendering are correct. |
| Transactions | Test | Test | Accurate searchable history, amounts and status; no 200 errors on actions. |
| Settings | Test | Test | Required settings persist and advanced controls are not misleading. |
| Product page block | Test | Test | Supported widget displays correctly. |
| Cart page block | Test | Test | Correct cart/order context. |
| Checkout/customer account | Where supported | Where supported | Only advertise surfaces that passed on eligible Shopify plans/accounts. |

### Acceptance criteria

- Fresh merchant journey completes without manual database repair.
- Financial transactions reconcile at Shopify and app levels.
- Rewards and automations are correct and idempotent.
- Storefront/checkout/account surfaces work only where supported and are not over-advertised.
- Notification mode is correct and delivery evidence exists, or Shopify-native fallback is explicitly chosen.
- Billing lifecycle and test charges reconcile; no unexpected charges.
- No critical security/privacy issue remains.
- Production infrastructure is separately provisioned, validated and approved.
- App Store listing, support, privacy, terms and review requirements are complete.
- A formal GO/NO-GO decision is recorded with evidence.

### Formal launch gate

**GO** only if all seven milestone statuses are PASS, all Critical requirements are evidenced, external approvals are complete, production environment is validated separately, and the owner explicitly authorizes production activation/submission.

**NO-GO** if any critical test is FAIL/BLOCKED, refund reconciliation is uncertain, Shopify balances do not match, duplicate financial mutations are possible, required privacy/security controls fail, billing can charge unexpectedly, or unsupported functionality remains advertised.

---

## Daily reporting template

Use this exact report at the end of each dedicated test day:

1. **Milestone and task IDs:**
2. **Milestone status:** NOT STARTED / IN PROGRESS / PASS / FAIL / BLOCKED
3. **Features tested:**
4. **Tests passed (IDs):**
5. **Tests failed (IDs):**
6. **Tests blocked / not run (IDs and reason):**
7. **Bugs discovered (severity and issue/commit):**
8. **Fixes implemented:**
9. **Regression test results:**
10. **Remaining blockers and external dependencies:**
11. **Git commit SHA:**
12. **Staging deployment ID and deployed commit:**
13. **Evidence / sanitized logs / Shopify transaction references:**
14. **Can the next milestone begin? YES only if all required acceptance criteria passed.**

Do not include customer PII, authentication tokens, API keys, database URLs or other secrets in the report.

## Current baseline — 11 December 2026

| Area | Verified current position | Sprint implication |
|---|---|---|
| Render environment | Only `creditflow-staging-web`, `creditflow-staging-worker` and `creditflow-staging-db` were found in the confirmed workspace. No production web/worker/database exists there. | Production infrastructure must be separate and owner-approved; no production activation. |
| Staging web | Tracks `feature/pikmora-dashboard-redesign-staging`; current deploy commit from prior verified deploy is `bcb2fb6bbae0155f0ce92194b772067acbf281e0`. | Verify current deploy/health before the first valid test. |
| Staging worker | Scheduled `*/1 * * * *`; latest successful run observed 11 Dec 2026 08:03:07Z. | Do not change schedule during this sprint without a separate cost/reliability decision. A successful invocation does not prove queue correctness. |
| Staging database | `creditflow_staging`, status available. The read-only SQL connector cannot connect while its IP allowlist is empty. | Day 1 refund record inspection is blocked until an approved read-only route is available. |
| Refund reconciliation | Prior audit: one `REVIEW_REQUIRED` reversal, amount 0, `OTHER_REVIEW_REASON`. | Must reconcile against Shopify Native Store Credit history before any retry/debit. |
| QA reward rules | Prior audit found rules paused and a “10% store credit” rule storing percentage value 2. | Keep paused; verify intended value before any reward engine tests. |
| Shopify permissions | `read_all_orders` was not granted; customer-account extension source was disabled placeholder. | Day 3 must decide whether lifetime-history feature is retained and scope approved; do not advertise disabled account block. |
| Email | Prior audit: Resend staging key returned HTTP 401; sender domain unknown/unverified; webhook secret missing. | Day 4 custom email remains blocked; Shopify-native notification fallback. |
| Billing | Partner Dashboard plans/meters/trials and Partner API credentials were missing in the prior audit. | Day 6 depends on external Partner configuration and test credentials. |
| Git safety | Existing PR #1 remains draft/open/unmerged; main branch must remain untouched. Documentation lives on `docs/production-readiness-plan`. | Keep implementation only on staging branch; update documentation branch separately. |

## Scope control / explicit non-goals

- No new features beyond fixing launch blockers and making required existing features testable.
- Freeze unrelated UI redesigns.
- No changes to production (which is not provisioned in the confirmed Render workspace).
- No merge to `main` or PR #1 without explicit owner approval.
- No new Shopify API scopes without an exact feature-to-operation explanation and approval.
- No database allowlist, credential, DNS, billing-plan, infrastructure-plan or paid-service change without approval.
- No real financial adjustments or paid charges without explicit approval.
- Do not treat an external Shopify/Partner/App Store approval as an engineering task that can be completed by code alone.

## Shortest safe path if seven days is not achievable

Do not waive acceptance criteria. Keep the failing milestone BLOCKED, retain the evidence and defect, resolve the exact dependency, redeploy staging, rerun the full affected test matrix and regression suite, then resume with the next dedicated day. A delayed safe launch is preferable to an unverified launch involving customer balances, refunds, privacy or billing.


## Day 1 investigation update — 11 December 2026

**Status remains: BLOCKED. No financial runtime test has been marked PASS.**

### Source review completed

Reviewed the staging branch source at `feature/pikmora-dashboard-redesign-staging`:

- `app/services/refund-reversal.server.ts`: refund calculation uses the immutable grant rule snapshot; the exact Shopify Store Credit account ID saved on the grant is the debit target; a unique reversal reservation is committed before the external debit; Shopify's returned transaction ID is saved before final aggregate/ledger updates; ambiguous outcomes are moved to `REVIEW_REQUIRED` rather than blindly retried.
- `app/routes/webhooks.refunds.create.tsx`: authenticated Shopify refund webhooks are persisted idempotently using the shop + webhook ID key and normalized payload hash.
- `app/routes/internal.webhook-worker.ts`: refund jobs are processed through the durable webhook queue and reflected in worker counters; review-required work is not treated as successful.
- `app/routes/app.developer-diagnostics.tsx`: the existing developer diagnostics page is limited to staging build verification; it does not provide a refund/account transaction reconciliation view.

### Existing test coverage discovered (not a runtime PASS)

- `tests/refund-reversal.test.mjs` covers proportional partial reversal, cumulative partial refunds, caps, JPY/KWD precision and invalid/negative monetary values.
- `tests/refund-service.test.mjs` covers immutable snapshot use, duplicate/concurrent processing with a mock, refund-before-fulfillment, missing line/currency data, account targeting, missing account IDs, ambiguous debit timeout, insufficient balance, persistence failure after a confirmed Shopify transaction ID and notification idempotency.
- `tests/refund-reversal.integration.test.mjs` contains PostgreSQL-backed concurrency, cumulative partial/full refund, refund-before-fulfillment and worker-interruption tests. It is skipped unless `CREDITFLOW_RUN_DB_TESTS=1`; the staging database access blocker currently prevents executing it through the existing read-only Render connector.

These tests demonstrate intended behaviour in code and mocks, but do not establish the actual state of the outstanding staging refund or prove the deployed service passes the full financial acceptance matrix.

### Exact blocker / next permitted step

Render's read-only SQL connector rejected a query against `creditflow_staging` because the database IP allowlist is empty. It named the following connector egress addresses: `216.24.60.108/32`, `216.24.60.109/32`, `216.24.60.110/32`. No allowlist change has been made. The secure next step is an owner-approved least-exposure read-only inspection path, followed by a separate read of the matching Shopify Native Store Credit transaction history. Do not issue a debit, rerun the refund worker for this item, or clear the review state as a workaround.

### Day 1 run record

- Features reviewed: refund webhook persistence, reversal reservation and mutation flow, worker review handling, unit/integration test definitions.
- Runtime tests passed: none recorded in this sprint.
- Runtime tests failed: none recorded; the required reconciliation test is blocked before execution.
- Blocked test: D1-01 (exact app record ↔ Shopify Store Credit transaction reconciliation).
- Fixes made: none; no application code or infrastructure configuration was changed.
- Regression tests: not run in this sprint.
- Git commit for this documentation update: recorded in GitHub commit history; application branch/deployment unchanged.
- Next milestone: Day 2 cannot begin until Day 1 passes its financial reconciliation and runtime test acceptance criteria.


### Shopify test-store context

The connected Shopify store metadata was read successfully: `creditflow-dev-vivek.myshopify.com`, Plan `Basic App Development`, currency INR. This is a development store suitable for the sprint. No customer accounts, store-credit balances or transactions were read yet because the app-side record is needed to identify the exact account/refund without scanning unrelated customer data.


## Owner authorization update — 11 December 2026

The owner explicitly approved the following three addresses for the `creditflow_staging` database allowlist only:

- `216.24.60.108/32`
- `216.24.60.109/32`
- `216.24.60.110/32`

Approval also covers read/write staging test records, staging migrations and isolated financial test transactions. It explicitly excludes the Confidential Couture production store, live customer balances, production credentials/infrastructure, production DB and `main`.

**Execution limitation:** the Render connector available in this session exposes Postgres inspection and a read-only SQL query action, but exposes no Postgres IP-allowlist update action and no SQL write action. After owner approval, `get_postgres` was called again and still returned `ipAllowList: []`. The database SQL query is therefore still rejected before execution. No allowlist update, DB write, migration, credit/debit, test transaction or financial recovery was performed. Do not report the approval as applied.

**Required manual dashboard step:** open [creditflow-staging-db in Render](https://dashboard.render.com/d/dpg-dc2k6059fdbs73fue13g-a), open Networking / IP Access, and add only the three approved /32 entries above. Do not add `0.0.0.0/0`. After the UI confirms they are saved, the next run must re-read the database configuration and verify those exact entries before issuing a read-only query. Only then inspect the exact `REVIEW_REQUIRED` reversal and the matching Shopify account history.

The connected Shopify test store remains `creditflow-dev-vivek.myshopify.com` (Basic App Development plan, INR currency). The Shopify Admin API schema has been checked: `QueryRoot.storeCreditAccount(id: ID!)` returns the account balance and transaction history; transactions expose amount, balance-after-transaction, created-at, type-specific ID and origin. The app-side `shopifyAccountGid` and refund reference are still required to identify the exact account safely. No broad customer/account scan has been run.

**Day 1 status remains BLOCKED.** Day 2 must not begin. No production resource, credential or branch was changed.


## Day 1 update — allowlist verified and target refund identified (11 Dec 2026)

**Status: IN PROGRESS — reconciliation is not complete; no financial mutation made.**

### Database access verified

Render `get_postgres` now reports exactly these entries on `creditflow-staging-db`:

- `216.24.60.108/32`
- `216.24.60.109/32`
- `216.24.60.110/32`

The database remains `creditflow_staging`, status `available`. A read-only SQL query succeeded using the database's restricted application user and confirmed the relevant tables `CreditReversal`, `CreditGrant`, `CreditLedgerEntry`, `Merchant` and `WebhookEvent`.

### Exact application-side record

A read-only join of the review reversals, grant and webhook inbox found one `REVIEW_REQUIRED` entry for the development store:

| Field | Value |
|---|---|
| Shop | `creditflow-dev-vivek.myshopify.com` |
| Reversal ID | `cmwuphpdi001oqc0jn7v9w3ky` |
| Status | `REVIEW_REQUIRED` |
| Created | `2026-11-24T13:04:06.583Z` |
| Refund GID | `gid://shopify/Refund/1120216645666` |
| Order GID | `gid://shopify/Order/19044643864610` |
| Webhook ID | `80e1975b-6803-5cd6-bf31-c02bcde77e80` |
| Credit grant ID | `cmwupgc3z001iqc0j1weojjs6` |
| Refund base / reversal amount | `0.000000 INR / 0.000000 INR` |
| App reversal Shopify debit reference | `NULL` |
| Review reason | `The refund contains no merchandise line items. Review it manually before changing store credit.` |
| Refund webhook status / attempts | `REVIEW_REQUIRED / 1` |
| Stored normalized webhook data | `lineItems: []` |

The linked original grant is `ISSUED` for `1.000000 INR`, with reward basis `1449.900000 INR`, `reversedAmount = NULL`, saved Shopify account `gid://shopify/StoreCreditAccount/9301229602`, and original credit transaction `gid://shopify/StoreCreditAccountCreditTransaction/12108595234`. Its immutable rule snapshot records a fixed INR 1 reward, order-subtotal basis, fulfilment trigger and 30-day expiry. The linked customer identifier is `gid://shopify/Customer/31589395169314`; it is a development-store test customer.

This database evidence shows why the refund was routed to manual review: the normalized refund event had no merchandise lines, so the service correctly refused to guess the refund basis. It does not prove whether a later debit exists in Shopify.

### Shopify authorization and next verification

The stored offline Shopify app session for the exact test shop reports these granted scopes: `read_store_credit_accounts`, `write_store_credit_account_transactions`, `read_orders`, `read_all_orders`, `read_customers`, `read_products`, `write_app_proxy`. The separate Shopify connector token was denied `read_store_credit_accounts`; this does not establish that the app's stored offline session lacks the scope.

To avoid using the weaker connector token, a temporary read-only diagnostic route was added to the staging feature branch, restricted by both the exact Render staging service ID and the exact development shop. It retrieves the exact Shopify Refund and the linked Store Credit account/transaction history using the app's authenticated offline session. It performs no mutation and cannot run on production or another shop.

- Diagnostic route file: `app/routes/app.refund-reconciliation-diagnostics.tsx`
- Current staging branch commit: `6d2eabcab5faa202f231ba93caecc36ebed1df16`
- GitHub Actions validation run: `48746315356`, run #835, observed in progress at last check.
- The prior run #834 was cancelled because a newer staging commit superseded it.
- Render remains on the previous live commit until the current validation succeeds and the new staging deployment completes.

### Financial safety and remaining checks

- No Store Credit debit, credit, redemption, refund replay, status change, DB write, migration, or test financial mutation has been performed in this update.
- Still required: diagnostic route validation/deploy; exact Shopify refund line-item and payment-refund record; complete Shopify Store Credit history for account `9301229602`; original credit transaction presence and balance-after; candidate debit inspection by transaction ID/type/amount/currency/date; reconciliation conclusion.
- If account history shows no debit and the Shopify refund has no merchandise line items, the existing zero-amount reversal should remain a manual-review/non-debit case until an operator-approved disposition is recorded. Do not convert it to `NO_REVERSAL` or clear its webhook just to pass the test.
- If a matching debit is found, compare its ID/amount/currency and balance-after to the app before any action. Never repeat it.
- Day 1 remains IN PROGRESS and cannot PASS until Shopify evidence and the rest of the financial test matrix pass.


### Shopify refund and order verified through the connected development-store Admin API

The exact Shopify Refund query and linked Order query succeeded using the connected development-store integration:

- Order: [#1007](https://admin.shopify.com/store/creditflow-dev-vivek/orders/19044643864610), created `2026-11-24T13:01:50Z`, status `FULFILLED`, financial status `PARTIALLY_REFUNDED`.
- Order original/current subtotal and total: `1449.90 INR`; amount received: `1449.90 INR`; total refunded: `1449.00 INR`; shipping and tax are `0.00 INR`.
- Order contains two merchandise line items, each still present on the order: The Complete Snowboard (`699.95 INR`) and The Hidden Snowboard (`749.95 INR`).
- Refund `gid://shopify/Refund/1120216645666`, created and processed `2026-11-24T13:03:56Z`, total refunded `1449.00 INR`; Shopify returns **zero refund line items** and no further line-item pages.
- Shopify payment refund transaction: `gid://shopify/OrderTransaction/20992757825570`, kind `REFUND`, status `SUCCESS`, gateway `manual`, amount `1449.00 INR`, created `2026-11-24T13:03:56Z`.
- Original sale transaction: `gid://shopify/OrderTransaction/20992753041442`, kind `SALE`, status `SUCCESS`, amount `1449.90 INR`.

This confirms a payment refund event for almost the entire order total but no item-level refund allocations. The refund webhook's lack of merchandise line items is consistent with Shopify's actual Refund object. It does not indicate a missing refund payment: Shopify shows the payment refund as successful. It also does not establish any Native Store Credit debit; payment transactions and Store Credit account transactions are separate ledgers.

**Current disposition:** do not retry any debit. The original reward's calculated basis was `1449.90 INR`; deciding the intended Store Credit reversal basis for a refund with no item allocations requires explicit policy/owner disposition after reviewing the Native Store Credit transaction history. The diagnostic route remains necessary to establish the account balance and any later debit.


### App ledger check for the target grant

A further read-only query of `CreditLedgerEntry` scoped to the target `creditGrantId` and original Shopify credit transaction returned exactly one row: `CASHBACK_CREDIT`, direction `CREDIT`, amount `1.000000 INR`, Shopify transaction `gid://shopify/StoreCreditAccountCreditTransaction/12108595234`, reason `Cashback for order #1007`, created `2026-11-24T13:03:03.128Z`. No app-ledger debit row is linked to this grant or original credit transaction. This establishes the app metadata side only; the authoritative Shopify account transaction history remains required to exclude an external debit or other account activity.


### Additional Shopify scope verification — transaction history not yet granted

The `shopify_sessions` row for the staging development store currently records:
`read_all_orders,read_customers,read_orders,read_products,read_store_credit_accounts,write_app_proxy,write_store_credit_account_transactions`.

It does **not** include `read_store_credit_account_transactions`. This is distinct from `read_store_credit_accounts`: Shopify's Admin GraphQL documentation says the `StoreCreditAccount` object requires `read_store_credit_accounts`, while the `StoreCreditAccountTransaction` interface and concrete transaction types require `read_store_credit_account_transactions`. The exact history query was schema-valid but the separate Shopify connector token was denied account reads; the app's saved session also currently lacks the transaction-history grant.

The scope `read_store_credit_account_transactions` is already present in this staging repository's `shopify.app.toml` and is not a newly invented permission. However, the existing development-store installation has not yet recorded the grant. Shopify documentation states that after deployed access-scope changes, an installed merchant is prompted to approve the updated scopes when opening the app. The built-in Store Setup page lists this exact scope as “Store Credit transactions” and exposes its granted/configured status.

**Required:** confirm the deployed staging app configuration requests this already-declared scope and have the development store approve the update. Then verify `shopify_sessions.scope` contains `read_store_credit_account_transactions` and retry the account-history query. No extra scope beyond the existing TOML declaration is being added. Day 1 remains BLOCKED until the transaction history is accessible and reconciled.


### Staging diagnostic CI and deployment evidence — 11 December 2026

- Staging diagnostic route commit: `6d2eabcab5faa202f231ba93caecc36ebed1df16`.
- GitHub Actions `CreditFlow validation` run #835 (`48746315356`) completed with conclusion `success`.
- Completed checks include Prisma schema validation/client generation, clean-database migration deployment, database-backed refund reservation concurrency/recovery, email provider-event and reversal-link DB tests, worker queue SQL tests, expiry scan pagination/recovery tests, privacy lifecycle DB tests, automated test suite, TypeScript typecheck, ESLint, production build, Shopify extension build/Theme Check and Docker container build.
- Render automatically started staging deploy `dep-dcdree3bc2fs73bgmd5g` for commit `6d2eabc...` at `2026-12-11T08:41:28Z`, because its configured trigger is `checksPass`.
- At last verification, Render still reported `build_in_progress`; build logs showed `npm ci` dependency deprecation warnings but no failure. The route is not yet declared live and has not been runtime-verified.
- The Render service still tracks only `feature/pikmora-dashboard-redesign-staging`; no production service or branch was targeted.

**Permission gate:** The source `shopify.app.toml` already declares `read_store_credit_account_transactions`, but the installed development-shop offline session has not yet granted it. Shopify documents `read_store_credit_accounts` for the account object and `read_store_credit_account_transactions` separately for transaction fields; the latter is needed to inspect IDs, amounts and balance-after values. The existing Shopify scope update workflow is documented at [Shopify Manage access scopes](https://shopify.dev/docs/apps/build/authentication-authorization/manage-access-scopes). Until the development shop has approved the existing declared permission and its scope-update webhook has updated the stored session, the Native Store Credit history cannot be reconciled.

**Milestone state:** Day 1 remains BLOCKED on Store Credit transaction-history permission and runtime account-history inspection. CI passing does not satisfy Day 1 acceptance.


### Runtime scope alignment deploy completed — 11 December 2026

- The staging web service's `SCOPES` environment variable was updated (merge, not replace) to the exact existing `shopify.app.toml` required-scope list, including `read_store_credit_account_transactions`.
- Render deploy `dep-dcdrgmt9fdbs73alhl6g` completed with status `live` at `2026-12-11T08:47:31Z`, for app code commit `6d2eabcab5faa202f231ba93caecc36ebed1df16`.
- Render pre-deploy setup succeeded; Prisma Client generated and no pending migrations were found. New app instance started on port 3000 and `/readyz` returned HTTP 200.
- Only the staging web service environment was changed. No secrets or production settings were read or modified.
- A fresh read of `shopify_sessions.scope` immediately after deployment still showed the old stored session without `read_store_credit_account_transactions`. That is expected until Shopify grants the scope and sends the `app/scopes_update` webhook.

**Owner action still needed:** open the Pikmora Perks app from the Shopify development store Admin. Since the staging runtime now declares the existing required scope, Shopify should show the updated access approval when the app authenticates. Approve the request. Then the app's existing `app/scopes_update` webhook updates the saved session. Re-check `shopify_sessions.scope` to prove the grant before attempting to read Store Credit transaction history.

- App list link for the exact development store: https://admin.shopify.com/store/creditflow-dev-vivek/apps
- This requests only the scope already present in the repository TOML; no additional scope is being introduced.
- Day 1 remains BLOCKED until the session scope update is observed and the Shopify Native Store Credit account history is fully reconciled.


### Correction: Shopify app configuration version still needs to be deployed/released

The previous instruction to simply reopen the development store app was premature. Updating Render's runtime `SCOPES` variable does not deploy the Shopify app configuration itself.

Evidence:
- Staging source `shopify.app.toml` already declares `read_store_credit_account_transactions`.
- Staging runtime `SCOPES` was aligned to the same comma-separated scope list and Render deploy `dep-dcdrgmt9fdbs73alhl6g` is LIVE.
- The installed development-shop offline session still lacks `read_store_credit_account_transactions`.
- The repository includes an `npm run deploy` script that invokes `shopify app deploy`; no Shopify app configuration release/deploy has been performed or verified during this milestone.
- Shopify official guidance: for a Shopify CLI app, changing `shopify.app.toml` scopes requires `shopify app deploy`; for a Dev Dashboard-created app, release a new app version. Only after the configuration is deployed do stores receive the new requested scope and merchant approval prompt. For managed installation, adding a required `scopes` entry triggers an approval request when an installed merchant next opens the app.

**Correct next steps:**
1. Inspect the app's active version in Shopify Dev Dashboard and confirm whether `read_store_credit_account_transactions` is included.
2. If absent, deploy the existing staging TOML configuration using Shopify CLI (`shopify app deploy`) or create/release the corresponding app version in Dev Dashboard. Do not change unrelated scopes, app URLs, extension settings or production deployment.
3. Once the new app configuration version is active, open Pikmora Perks in the exact development shop and approve the newly requested transaction-history permission if Shopify prompts.
4. Verify that the app/scopes_update webhook fires and `shopify_sessions.scope` contains `read_store_credit_account_transactions`.
5. Retry the read-only Native Store Credit account-history diagnostic and finish the refund reconciliation.

**Access limitation:** no Shopify Partner/Dev Dashboard app-version deployment action is currently available through the connected tools, and the previously inventoried Render environment did not include Partner API credentials. No attempt was made to deploy an app version without the proper Shopify configuration deployment context. Do not mark this gate complete until the active Shopify app version and store grant are both evidenced.

Reference: https://shopify.dev/docs/apps/build/authentication-authorization/manage-access-scopes
