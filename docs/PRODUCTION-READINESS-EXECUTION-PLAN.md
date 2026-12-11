# Pikmora Perks — Production Readiness Execution Plan

**Plan owner:** Pikmora Perks engineering  
**Baseline reviewed:** 11 December 2026  
**Status:** NOT APPROVED FOR PRODUCTION  
**Live checklist branch:** docs/production-readiness-plan  
**Baseline application branch:** feature/pikmora-dashboard-redesign-staging @ bcb2fb6  
**Production main baseline:** 72657fe (must remain untouched until release gates pass)

This document is the single working checklist for commercial-launch readiness. It records implementation that already exists separately from release acceptance that is still missing. A task is not complete merely because code or a test fixture exists.

## 1. Executive status

| Area | Current evidence | Release position |
|---|---|---|
| Staging application | Render web deployment dep-dcdba6dg1s2s73dde7pg is LIVE on bcb2fb6. GitHub Actions validation run 833 passed for that commit. | Staging only |
| Staging database | creditflow-staging-db is available. | No production database exists |
| Staging worker | Existing cron worker has recent successful runs. | Staging worker only |
| Core Store Credit code | Native Shopify credit grant, durable webhook queue, refund reversal reservations, transaction references, and conservative review states are implemented. | Live edge-case and outstanding review reconciliation remain |
| Shopify permissions | Staging config declares eight scopes. Admin, webhook, and app-proxy authentication mechanisms exist in code. | Scope-by-scope necessity and installed-store grants still need sign-off |
| Extensions | Theme and checkout extension manifests exist. Customer-account extension source is currently a deliberate placeholder/disabled implementation. | Customer-account surface is not accepted |
| Email | Native Shopify email and Resend-based branded email paths are implemented. | Existing staging Resend key was previously reported as HTTP 401; RESEND_WEBHOOK_SECRET is absent from current Render web-service key names |
| Production infrastructure | Render currently lists staging web, staging worker, and staging Postgres only. | No production services, production DB, backup/restore evidence, or production secrets |
| App Pricing | Plan logic, Partner API lookup, usage outbox, idempotency, and delivery guards exist in code. | Partner Dashboard plans/meters/trials and Partner API credentials are not configured in staging |
| Release management | PR #1 is still open and draft from feature/reliability-webhook-queue to main. The deployed staging branch is feature/pikmora-dashboard-redesign-staging. | Release branches are not yet consolidated; do not merge |
| App Store/commercial | README and readiness notes identify missing policy, support, listing, and review evidence. | Not ready for submission |

### Verified baseline details

- Render workspace: Vivek's workspace.
- Staging web: creditflow-staging-web, service ID srv-dc2k6dd9fdbs73fuf0d0, branch feature/pikmora-dashboard-redesign-staging.
- Staging worker: creditflow-staging-worker, service ID crn-dc2k6059fdbs73fue130.
- Staging database: creditflow-staging-db, database name creditflow_staging, PostgreSQL 18, 5 GB disk, private IP allow-list.
- Staging web environment key names include SHOPIFY_API_KEY, SHOPIFY_API_SECRET, SHOPIFY_APP_URL, SCOPES, DATABASE_URL, RESEND_API_KEY, CREDITFLOW_EMAIL_FROM and the worker secret. Values were not read or copied.
- The current staging web key-name list does not include SHOPIFY_PARTNER_ID, SHOPIFY_PARTNER_API_ACCESS_TOKEN, SHOPIFY_APP_GID, or RESEND_WEBHOOK_SECRET. The worker key-name list contains its worker URL, batch limit, diagnostics token and worker secret.
- The last recorded Render worker event sample showed successful cron executions. This is evidence of scheduler invocation, not proof that all queued financial operations are reconciled.
- Staging app config uses the staging HTTPS URL and API version 2026-10.
- Current configured scopes: read_orders, read_all_orders, read_customers, read_products, read_store_credit_accounts, read_store_credit_account_transactions, write_store_credit_account_transactions, write_app_proxy.
- Current app authentication code uses Shopify admin authentication for merchant pages, Shopify webhook authentication for webhook routes, and Shopify app-proxy authentication for the public storefront proxy.
- Theme extension blocks target product and cart placements. Checkout extension targets purchase.checkout.block.render. Customer-account extension targets customer-account.profile.block.render, but CustomerProfile.jsx currently says the placement is intentionally disabled.
- A previously documented staging refund reversal remains REVIEW_REQUIRED with amount 0 and reason OTHER_REVIEW_REASON. The prior audit could not safely match that row to Shopify's authoritative transaction because the external SQL inspection path was blocked by the database IP allow-list. Do not repeat a debit to clear it.
- Both saved QA reward rules were previously recorded as paused. A rule named “10% store credit” was recorded with a percentage value of 2; verify the intended rule configuration before any live test.
- A prior readiness report recorded one known Native Store Credit account successfully read by the service (1/1), but authenticated Analytics UI reconciliation and larger-volume pagination coverage remain open.
- A prior dependency audit reported outstanding production dependency advisories. That scan is historical and must be rerun against the current release candidate before sign-off.

## 2. Operating rules and change control

1. All code changes, migrations, integration tests, Shopify configuration tests, email tests, and pilot acceptance happen on staging or dedicated Shopify development stores.
2. Do not merge to main, deploy production, change live merchant stores, or activate production billing until every Critical gate is signed off.
3. Keep production secrets and production database credentials exclusively in a separately approved production secret store. Never copy production credentials into staging, GitHub, screenshots, logs, chat, or browser code.
4. Production Render services and databases must be separate from staging. No shared database, environment group containing production secrets, worker secret, session store, OAuth callback, app URL, or email provider credentials.
5. Do not create a new paid service, monitoring product, email provider, database, or other billable integration without explicit approval of its cost and plan. Use existing connected services where possible.
6. Do not request new Shopify scopes unless the exact feature and GraphQL operation requiring the scope are documented below and approved. Prefer removing or disabling a non-essential feature over asking for a broad permission.
7. Keep Shopify Native Store Credit as the only authoritative customer balance. Never calculate a customer wallet balance by summing Pikmora Perks metadata.
8. Never automatically repeat a Store Credit debit or credit when the Shopify mutation outcome is uncertain. Reconcile the exact Shopify transaction/account history first.
9. New reward rules remain paused by default. A merchant must review and explicitly enable a rule.
10. Do not add features or redesign screens as part of this release programme unless a documented launch blocker requires it.
11. Do not use TinyFish for this programme.
12. Only mark a checklist item complete when the stated acceptance criteria and evidence are attached to the item or linked from the release evidence log.

### Completion status vocabulary

- **Implemented, acceptance open:** source code exists, but a live staging/development-store test or operational evidence is missing.
- **Partially implemented:** some code or tests exist, but an identified blocker remains.
- **Not configured:** required external dashboard setting, credential, infrastructure or merchant action is missing.
- **Not started:** no verified implementation or acceptance evidence was found.
- **Complete:** all acceptance criteria passed and evidence is recorded. Do not use this label for code-only completion.

## 3. Priority 1 — Core Store Credit reliability, refunds and webhook idempotency

This is the first engineering milestone. No production infrastructure or paid-plan launch should precede resolution of financial safety blockers.

### P1-01 — Reconcile the outstanding staging refund reversal

- [ ] **Requirement:** Resolve the existing REVIEW_REQUIRED reversal by comparing the exact Pikmora Perks grant/reversal record with Shopify's authoritative Store Credit account and transaction history.
- **Current implementation status:** Conservative manual-review state and persisted Shopify account/transaction references are implemented. One staging review record remains unresolved (amount 0; reason OTHER_REVIEW_REASON).
- **What is missing:** Secure read-only access to the exact staging database record and Shopify transaction evidence. The previous SQL inspection path was blocked by the database IP allow-list. No debit may be repeated to “test” the record.
- **Priority:** Critical.
- **Dependencies:** Authorized staging Admin API session; safe, private read-only inspection path; exact shop, refund, grant and Shopify account references.
- **Estimated engineering effort:** 0.5–1.5 engineer-days, excluding investigation time caused by unavailable transaction evidence.
- **Testing procedure:** Inspect the record through an authenticated Operations/Refunds page or approved private staging access. Locate the matching Shopify Store Credit credit and debit transactions. Compare amount, currency, account ID, refund ID, transaction ID and reservation state. If the external debit occurred, record its exact Shopify transaction ID and safely finalize local metadata. If it did not occur and the outcome is provably known, follow the controlled manual-review resolution procedure. If outcome remains uncertain, keep the record blocked.
- **Acceptance criteria:** The review item has a documented, evidence-backed final state; customer balance is unchanged except for the exact Shopify transaction already recorded by Shopify; no second debit is issued; the reconciliation is shop-scoped and auditable.
- **Evidence required:** Redacted before/after Operations record; exact Shopify transaction GID and amount/currency; reconciliation note; test proving an uncertain reservation cannot be retried.
- **Status:** Open — Critical blocker.

### P1-02 — Complete the financial mutation and refund acceptance matrix

- [ ] **Requirement:** Demonstrate correct Native Store Credit issuance and proportional reversal for controlled development-store orders.
- **Current implementation status:** Reward grant and refund services exist. Prior development-store evidence covers an eligible grant, duplicate fulfillment replay, two partial refunds, cumulative reversal, and duplicate refund replay. PostgreSQL integration tests cover reservation/concurrency and error states.
- **What is missing:** One current, reproducible, evidence-backed acceptance run on the current staging release candidate covering the complete scenario matrix, including refund-before-fulfillment, out-of-order events, insufficient balance, ambiguous API timeout and recovery.
- **Priority:** Critical.
- **Dependencies:** P1-01 review isolated; dedicated Shopify development store; paused QA rules reviewed; staging database migration current; no-charge test orders.
- **Estimated engineering effort:** 2–4 engineer-days.
- **Testing procedure:** On a dedicated development store, run fixed-value and percentage rewards; single and duplicate fulfillment webhooks; partial and full refunds; multiple refunds; refund arriving before the fulfillment worker completes; duplicate refund deliveries; missing product/currency/subtotal inputs; insufficient Store Credit; Shopify GraphQL user errors; network timeout after mutation submission; and worker crash after Shopify success but before local finalization. Reconcile every resulting transaction in Shopify Admin.
- **Acceptance criteria:** Amounts are exact to currency minor units; cumulative refund debits never exceed the original grant; duplicate/replayed events never duplicate a grant or debit; unknown mutation outcomes move to REVIEW_REQUIRED; no automatic retry of an uncertain external mutation; Shopify remains the source of truth.
- **Evidence required:** Redacted Shopify order/refund and Store Credit transaction IDs, amounts/currencies, queue states, staging commit SHA, test run IDs and signed acceptance record.
- **Status:** Partially implemented — live acceptance open.

### P1-03 — Prove webhook, grant and reversal idempotency under replay and concurrency

- [ ] **Requirement:** Prove that duplicate delivery, concurrent worker claims and retries create exactly one financial effect per shop/order/refund/grant.
- **Current implementation status:** Fulfillment/refund webhook inbox uses shop + webhook ID upsert; grants and reversals use durable unique reservations; worker claims use PostgreSQL concurrency controls and leases. Automated duplicate and database integration tests exist.
- **What is missing:** Current release-candidate CI evidence plus staging stress tests using multiple deliveries and concurrent worker invocations; verify that every external Shopify mutation is keyed by stable local reservation identity.
- **Priority:** Critical.
- **Dependencies:** P1-02; current PostgreSQL migration state; repeatable test fixture with distinct shops and orders.
- **Estimated engineering effort:** 1.5–3 engineer-days.
- **Testing procedure:** Replay identical Shopify webhook IDs and equivalent payloads with different webhook IDs; send concurrent copies for the same order/refund; terminate a worker during processing; allow lease expiry; restart workers; simulate stale and duplicate queue messages; verify payload-hash mismatch handling.
- **Acceptance criteria:** At most one confirmed Shopify credit grant and one permitted reversal per intended financial event; unique constraints and lease recovery are effective; cross-shop events never collide; all ambiguous outcomes are review-only.
- **Evidence required:** Clean-PostgreSQL integration test results, concurrency test output, database constraint names, staging webhook/worker log correlation IDs and Shopify transaction history.
- **Status:** Implemented, acceptance open.

### P1-04 — Validate multi-merchant data isolation and worker recovery

- [ ] **Requirement:** Prove that all app records, sessions, worker claims, reward rules, billing events and privacy jobs are isolated by Shopify shop.
- **Current implementation status:** Shop-scoped queries and worker processing patterns exist; unit/integration coverage exists for selected shop isolation and privacy lifecycle cases.
- **What is missing:** Two or more development stores exercising the same customer/order-like IDs, simultaneous queue processing, separate credentials and shop removal. Complete recovery evidence for lease expiry and worker crashes around external mutations.
- **Priority:** Critical.
- **Dependencies:** P1-03; at least two development stores available in the same controlled test environment.
- **Estimated engineering effort:** 2–3 engineer-days.
- **Testing procedure:** Create independent stores with overlapping test identifiers; issue distinct rewards; replay webhooks; submit refunds; view app pages and operations queues from each shop; run concurrent workers; uninstall one store and verify that the other store's records and worker activity are unaffected.
- **Acceptance criteria:** No cross-shop reads, writes, credits, debits, billing usage events, privacy exports or notifications. Worker crash/restart never repeats uncertain financial mutations.
- **Evidence required:** Automated multi-shop isolation test report; redacted per-shop record counts; worker run IDs; Shopify transaction evidence; uninstall data-cleanup evidence.
- **Status:** Partially implemented — full multi-shop acceptance open.

### P1-05 — Reconcile Native Store Credit analytics and QA reward configuration

- [ ] **Requirement:** Ensure displayed balance/transaction analytics match Shopify and confirm reward rules cannot issue unintended amounts.
- **Current implementation status:** Analytics service reads Shopify Native Store Credit; it does not infer balances from the Pikmora Perks metadata ledger. A previous service check read 1 of 1 known account. QA rules were previously recorded as paused.
- **What is missing:** Authenticated Analytics UI reconciliation, representative customer/transaction pagination tests, and review of the rule whose name says “10% store credit” but whose stored percentage was recorded as 2.
- **Priority:** High.
- **Dependencies:** Shopify account/transaction read scopes; P1-02; current development-store data.
- **Estimated engineering effort:** 1–2 engineer-days.
- **Testing procedure:** Compare each visible balance and transaction category with Shopify Admin for known test accounts and currencies. Exercise account and transaction pagination limits. Inspect every saved rule's stored calculation fields, preview it with known order values, and leave it paused until approved.
- **Acceptance criteria:** Analytics clearly distinguishes credits, redemptions, refund reversals, expirations and unknown debits; incomplete coverage is labelled; all figures match Shopify; no QA rule is enabled with an unconfirmed rate.
- **Evidence required:** Redacted screenshot/export reconciliation, query coverage counts, pagination test results, and signed rule configuration review.
- **Status:** Partially implemented — release acceptance open.

## 4. Priority 2 — Shopify API permissions, customer authentication and extension compatibility

No new scopes are approved by this plan. The current scopes must be justified against the exact operations below. If a scope is not needed for the final feature set, remove it and disable the dependent capability rather than requesting broader access.

### P2-01 — Complete least-privilege Shopify scope review

- [ ] **Requirement:** Map every requested scope to a shipped feature and exact Admin GraphQL operation; remove unnecessary scopes before production review.
- **Current implementation status:** Staging shopify.app.toml and Render SCOPES contain eight scopes. Code uses customer/order conditions, product selection/eligibility, Native Store Credit reads/writes and Shopify App Proxy.
- **What is missing:** A signed permission matrix, confirmation from Shopify documentation/GraphQL schema, and agreement on whether lifetime previous-order/win-back rules are in the launch scope.
- **Priority:** Critical.
- **Dependencies:** Feature-scope decision; current staging release branch; current Shopify Admin API schema.
- **Estimated engineering effort:** 1–2 engineer-days.
- **Testing procedure:** Trace each scope to code and GraphQL operations, then install the staging app with only the approved set. Verify every feature still works and unavailable features fail closed with clear merchant guidance.
- **Acceptance criteria:** No unexplained scope remains; each permission has a user-visible purpose; no hidden feature depends on a scope that was removed; the final scope list matches the app configuration and installed access scopes.
- **Evidence required:** Reviewed scope-to-operation matrix, schema validation output, app configuration diff, installed-scope response and staging test report.
- **Status:** Partially implemented — review/sign-off open.

#### Current scope rationale — decision required for every row

| Scope currently declared | Exact purpose in current implementation | Decision |
|---|---|---|
| read_orders | Read order data used for fulfilled-order reward evaluation and order-based conditions. | Retain only while those rule features ship. |
| read_all_orders | Required for verified all-time previous-order count/win-back conditions. Ordinary read_orders access exposes a limited recent window; code deliberately fails closed unless the installed app has this scope. | Conditional. Keep only if lifetime history rules remain in launch scope and Shopify approves it; otherwise remove it and disable those conditions. |
| read_customers | Read the customer record/tags/numberOfOrders used by customer-condition evaluation and identity-linked reward logic. | Retain only for the actual customer queries that remain in the release. |
| read_products | Read products/collections used for reward product eligibility and merchant product selection. | Retain only while product targeting ships. |
| read_store_credit_accounts | Read customers' Native Store Credit accounts/balances for app functionality and account-level checks. | Retain if balance/account features ship. |
| read_store_credit_account_transactions | Read exact Native Store Credit transactions, including remaining amount and expiry, for analytics and expiry reminder validation. | Retain if analytics/reminders ship. |
| write_store_credit_account_transactions | Create Native Store Credit credits and refund-related debits. This is a financial write permission. | Critical to core product; explicitly disclose its effect and test safeguards. |
| write_app_proxy | Enable Shopify App Proxy configuration used by storefront promotional widget requests. | Retain only if product/cart app-proxy widgets ship. |

**No additional scope should be requested as part of this plan unless a new exact GraphQL operation and user-facing purpose are documented and approved first.**

### P2-02 — Decide and close the protected all-order-history requirement

- [ ] **Requirement:** Either obtain Shopify's approval for read_all_orders and merchant reauthorization, or remove the scope and disable lifetime history conditions for launch.
- **Current implementation status:** Code detects installed accessScopes and fails closed when read_all_orders is not granted; a previous staging audit recorded that it was not granted.
- **What is missing:** Shopify protected-scope decision, app configuration deployment on staging, development-store reauthorization, and a real-history test. If the scope is not approved, UI and simulator must clearly show the feature is unavailable rather than imply an exact lifetime count.
- **Priority:** High (Critical only if lifetime-history conditions are advertised as a launch feature).
- **Dependencies:** P2-01 scope decision; Shopify approval process; development-store merchant action.
- **Estimated engineering effort:** 0.5–2 engineer-days, excluding external approval and merchant response time.
- **Testing procedure:** After approval, deploy the updated staging app config, reauthorize the development store, verify currentAppInstallation.accessScopes, and compare previous-order counts against known store history. If not approved, verify the feature is hidden/disabled and creates no Store Credit mutation.
- **Acceptance criteria:** The app never interprets a 60-day result as lifetime history; the feature is either verified with the protected scope or unavailable with explicit UI messaging.
- **Evidence required:** Shopify approval record (if applicable), installed accessScopes response, staging config deployment ID and known-history comparison—or test evidence of fail-closed disabled behavior.
- **Status:** Open — decision required.

### P2-03 — Prove merchant session, webhook and storefront customer authentication

- [ ] **Requirement:** Verify that merchant pages, API mutations, Shopify webhooks, app-proxy requests and customer-facing extensions authenticate the correct actor and shop.
- **Current implementation status:** Merchant routes use authenticate.admin and PostgreSQL-backed Shopify session storage; webhooks use authenticate.webhook; the storefront app proxy uses authenticate.public.appProxy. The app proxy validates the Shopify shop context and returns no-store responses.
- **What is missing:** A release-candidate security test for forged/missing tokens, invalid webhook HMAC, expired/revoked offline sessions, wrong-shop IDs, customer identity absent/present, replay and cross-origin requests.
- **Priority:** Critical.
- **Dependencies:** P2-01; two development stores; staging sessions; current app proxy and extension builds.
- **Estimated engineering effort:** 2–4 engineer-days.
- **Testing procedure:** Attempt unauthenticated and malformed admin API requests; invalid webhook signatures; replayed webhook IDs; app-proxy requests with invalid signatures, unknown shops, missing customer identity and customer identity from another shop; expired sessions and reauthorization. Test GET/POST/OPTIONS CORS and cache headers.
- **Acceptance criteria:** Every merchant data read/write is scoped to the authenticated shop; invalid signatures/tokens fail safely; a public widget never reveals another shop's reward or customer data; customer identity is treated as untrusted input unless validated by Shopify's supported context.
- **Evidence required:** Security test report, auth failure responses, shop-isolation test output and redacted server logs without tokens or PII.
- **Status:** Implemented, security acceptance open.

### P2-04 — Validate theme, checkout and customer-account extension compatibility

- [ ] **Requirement:** Build, deploy and test each extension on the Shopify-supported surface/plan, with correct customer context and no dependency on unsupported browser/DOM APIs.
- **Current implementation status:** Theme extension has product/cart blocks. Checkout extension targets purchase.checkout.block.render on API version 2026-10. Customer-account extension manifest targets customer-account.profile.block.render, but CustomerProfile.jsx is explicitly a disabled placeholder.
- **What is missing:** Shopify CLI validation and real development-store placement tests for theme and checkout extensions; an explicit decision whether customer-account placement remains a launch promise. If it does, its placeholder must be implemented and tested; if not, remove it from launch copy/configuration.
- **Priority:** High.
- **Dependencies:** P2-01 and P2-03; staging app config; development store with supported checkout/customer-account configuration.
- **Estimated engineering effort:** 2–4 engineer-days; add no new surface beyond the agreed release scope.
- **Testing procedure:** Build all extension workspaces; deploy extension versions to the staging development app; add theme blocks to product/cart templates; add the checkout block in the supported editor; test logged-in/logged-out, mobile/desktop, empty cart, multiple lines, currency/market and network failure. Test customer-account block only if retained in the release scope.
- **Acceptance criteria:** Every advertised extension renders in a supported Shopify editor/runtime; no unsupported target or permission failure; estimates are labelled as estimates and do not issue credit; unavailable surfaces are not marketed as supported.
- **Evidence required:** Shopify CLI validation output, extension deployment IDs, screenshots/video from development store, supported target/API version record, and scope decision for customer account.
- **Status:** Partially implemented — customer-account placement is not ready.

## 5. Priority 3 — Email provider, sender verification and notification reliability

Use Shopify-native Store Credit notifications as the safe baseline. Branded Resend delivery must remain disabled until the provider credentials, sender domain, signed events and inbox tests pass. Do not add another provider.

### P3-01 — Restore and verify the existing Resend staging configuration

- [ ] **Requirement:** Verify the existing Resend account/key, sender domain, from-address and webhook signing secret in staging.
- **Current implementation status:** Resend delivery code and staging key names exist. A previous diagnostic recorded HTTP 401 from the configured Resend API key. The current Render web key-name list does not contain RESEND_WEBHOOK_SECRET. Sender-domain status is therefore unverified.
- **What is missing:** A valid key supplied directly through Render's private secret manager, verified sender DNS, CREDITFLOW_EMAIL_FROM confirmation, and RESEND_WEBHOOK_SECRET. Never paste secret values into chat or Git.
- **Priority:** High if branded email is in launch scope; otherwise Medium and keep branded delivery disabled.
- **Dependencies:** Existing Resend account and sender-domain ownership; user approval of any provider plan/cost; production email mode decision.
- **Estimated engineering effort:** 0.5–1 engineer-day plus DNS/provider propagation time.
- **Testing procedure:** Verify the configured key against Resend's authenticated domain and webhook endpoints using server-side diagnostics that do not print secret values. Confirm the sender domain is verified and test the from-address.
- **Acceptance criteria:** Provider authentication succeeds; sender domain and from-address are verified; webhook signing secret is configured privately; no secrets appear in logs or browser output.
- **Evidence required:** Redacted provider verification status, DNS verification result, successful staging diagnostics and proof that secret values are not logged.
- **Status:** Not configured/verified.

### P3-02 — Verify signed Resend delivery, bounce and complaint webhooks

- [ ] **Requirement:** Confirm provider events are signature-verified, idempotent and mapped to the correct shop/customer notification.
- **Current implementation status:** Resend webhook route/service, signature verification, provider-event idempotency, bounce/complaint suppression and tests exist in code.
- **What is missing:** Configured provider webhook endpoint, valid signing secret and a real signed callback test.
- **Priority:** High for branded-email launch.
- **Dependencies:** P3-01; public staging HTTPS endpoint; controlled test inbox.
- **Estimated engineering effort:** 1–2 engineer-days.
- **Testing procedure:** Register the staging webhook endpoint with Resend; deliver sent/delivered/bounced/complaint/suppressed events; replay the same event; submit invalid signatures; test delayed and out-of-order callbacks.
- **Acceptance criteria:** Valid events update the right notification once; duplicate events are harmless; invalid signatures are rejected; acceptance is not misreported as inbox delivery; permanent bounce/complaint suppression prevents further sends.
- **Evidence required:** Redacted webhook delivery IDs, signature test output, notification state transitions and duplicate-event test report.
- **Status:** Implemented, live provider acceptance open.

### P3-03 — Prove notification idempotency, retries, expiry checks and privacy holds

- [ ] **Requirement:** Prove that credit-issued, reversal and expiry messages are sent at most once per intended event and are suppressed when no longer valid.
- **Current implementation status:** Mutually exclusive Shopify-native/branded/disabled modes, queue, retry backoff, idempotency keys, safe template rendering, expiry checks against Shopify remainingAmount/expiry, suppression and privacy holds are implemented and fixture-tested.
- **What is missing:** Real inbox acceptance and live Shopify transaction checks for issued credit, reversal, expiry, spent credit, revoked expiry, provider timeout and worker retry.
- **Priority:** High for every notification mode being sold; Medium for branded/expiry options if excluded from initial launch.
- **Dependencies:** P1-02; P3-01; P3-02; development store and test inbox.
- **Estimated engineering effort:** 1–2 engineer-days.
- **Testing procedure:** Send a controlled native Shopify email and a controlled branded test email (only after verified); replay grant/reversal jobs; force provider timeouts; inspect expiry reminders after the transaction is spent, expired or changed; start customer/shop redaction and verify outbound email is held.
- **Acceptance criteria:** No duplicate customer email; no reminder for spent/expired/no-longer-expiring credit; no simultaneous native and branded issue email; provider accepted and delivered are distinct states; privacy jobs hold outbound sends.
- **Evidence required:** Redacted inbox screenshots/headers, Shopify credit transaction references, provider event IDs, queue transitions and retry logs.
- **Status:** Implemented, real delivery acceptance open.

### P3-04 — Confirm support contact and launch notification mode

- [ ] **Requirement:** Ensure every merchant/customer-facing support route and notification configuration points to a monitored address and a tested channel.
- **Current implementation status:** Support form and configurable support-email setting exist. A real CREDITFLOW_SUPPORT_EMAIL was previously listed as absent from staging configuration. Shopify-native email remains the safe fallback.
- **What is missing:** Confirmed support mailbox, support response ownership, verified Shopify-native template, and a clear launch decision for branded email and expiry reminders.
- **Priority:** High.
- **Dependencies:** User provides/approves support address; P3-03 if branded email is included.
- **Estimated engineering effort:** 0.5–1 engineer-day.
- **Testing procedure:** Submit a support request in staging; verify delivery/visibility; test Shopify-native store-credit notification in a development store; confirm merchant settings explain which channel is active.
- **Acceptance criteria:** Support route reaches a monitored mailbox; sender/reply-to is valid; merchants cannot unknowingly send both issue-email channels.
- **Evidence required:** Redacted support test and test inbox screenshot; approved launch-mode decision.
- **Status:** Open.

## 6. Priority 4 — Production infrastructure, backups, security and privacy compliance

Production infrastructure must be provisioned separately, only after cost/plan approval. Existing staging services must not be repurposed or given production secrets.

### P4-01 — Approve and create an isolated production hosting design

- [ ] **Requirement:** Establish a separate production web service, private production PostgreSQL database and scheduled worker using the approved production domain and region.
- **Current implementation status:** Only staging web, cron worker and Postgres exist in the connected Render workspace. The current Render service is configured to auto-deploy the staging feature branch.
- **What is missing:** User approval of provider, service plans, region, expected monthly spend, domain, capacity and backup requirements. No production resource should be created before that approval.
- **Priority:** Critical.
- **Dependencies:** P1 and P2 acceptance; hosting/cost decision; production domain and DNS ownership.
- **Estimated engineering effort:** 1–2 engineer-days after approval; provisioning/provider time excluded.
- **Testing procedure:** Create a separate production blueprint/configuration only after approval; verify separate resource IDs, database, domain, OAuth URLs, secrets and worker schedule. Verify staging cannot access production DB and production cannot access staging DB.
- **Acceptance criteria:** Separate production web/worker/database are operational; private DB connectivity only; production URL and OAuth callback are correct; staging remains connected only to staging resources.
- **Evidence required:** Approved cost/plan record, redacted service configuration, distinct resource IDs, network access proof and deployment record.
- **Status:** Not started — explicit cost approval required.

### P4-02 — Configure production secrets and environment isolation

- [ ] **Requirement:** Store production Shopify, database, worker, billing and email secrets in the production secret manager only.
- **Current implementation status:** Staging environment key names exist; values were not read. Required Partner API keys are absent from the current staging key-name list. No production service is present.
- **What is missing:** Production-only credentials and secret values, unique production worker secret, production app URL, production database URL, optional verified email provider credentials and secret-rotation owner.
- **Priority:** Critical.
- **Dependencies:** P4-01; Partner Dashboard/app configuration; final scopes; email launch mode.
- **Estimated engineering effort:** 1–2 engineer-days.
- **Testing procedure:** Compare key names and resource references in staging and production; verify distinct DBs and worker secrets; test startup/readiness without printing values; scan build artifacts and browser bundles for secrets.
- **Acceptance criteria:** No production secret or DB connection appears in staging; no secret in Git, CI logs, application logs or browser bundle; only required keys are present in each environment.
- **Evidence required:** Redacted key-name matrices, secret separation review, production readiness probe and bundle scan report.
- **Status:** Not started.

### P4-03 — Configure database backups, restore drills and safe migration rollback

- [ ] **Requirement:** Protect production merchant/session/financial metadata with automated backups and prove a recovery path.
- **Current implementation status:** Prisma migrations and a pre-deploy migration command exist. The current staging DB is available, but no production backup/restore evidence was found.
- **What is missing:** Approved backup frequency/retention, point-in-time recovery availability, encryption/access restrictions, pre-migration snapshots, a tested restore to an isolated database and migration rollback procedure that preserves financial records.
- **Priority:** Critical.
- **Dependencies:** P4-01 production DB; database plan/cost approval; P1 schema/data review.
- **Estimated engineering effort:** 2–4 engineer-days.
- **Testing procedure:** Take a staging backup; restore to a distinct isolated DB; verify Prisma migration status, merchants, sessions, grant/reversal metadata and privacy queues; perform a forward-compatible migration; prove application rollback can run against the forward schema.
- **Acceptance criteria:** Restore is repeatable within the agreed recovery objectives; migrations run once in release phase; rollback never drops financial records or reverses Shopify mutations.
- **Evidence required:** Backup job history, restore run log, row-count/checksum reconciliation, migration output and approved RPO/RTO.
- **Status:** Not started for production.

### P4-04 — Complete security, dependency and operational monitoring review

- [ ] **Requirement:** Close exploitable production dependency findings and ensure failures are detectable before customers are affected.
- **Current implementation status:** Path-only HTTP access logging and secret-safe readiness probes exist. A historical dependency audit reported 7 production findings (2 moderate, 5 high; no critical) and more development findings. That scan is stale and not sufficient for release sign-off.
- **What is missing:** Fresh dependency/SCA scan on the release candidate; compatibility-safe upgrades; review of old log retention; uptime/5xx/queue-age/database/worker/REVIEW_REQUIRED alerts; incident owner and on-call response; rate-limit and abuse review; documented rollback playbook.
- **Priority:** Critical for high-risk production dependency vulnerabilities; High for monitoring and operations.
- **Dependencies:** Release-candidate branch; P4-01; production log/monitoring capability. No new paid monitor without approval.
- **Estimated engineering effort:** 2–4 engineer-days.
- **Testing procedure:** Run current lockfile audit and container scan; review transitive dependency paths; test alerting with controlled staging failures; test queue-age and REVIEW_REQUIRED alerts; inspect access logs for tokens, customer emails, addresses and query secrets; verify incident/rollback steps.
- **Acceptance criteria:** No unresolved critical/high exploitable production vulnerability without an approved written mitigation; application logs exclude credentials/PII; alerts fire for service down, readiness failure, worker stale, queue backlog, failed privacy jobs and financial review items.
- **Evidence required:** Fresh dated scan, upgrade PR/CI results, alert test records, redacted log review, incident and rollback runbook.
- **Status:** Open — current scan required.

### P4-05 — Complete Shopify privacy lifecycle and data-retention acceptance

- [ ] **Requirement:** Reliably process customers/data_request, customers/redact and shop/redact; minimise, export, retain and erase data according to Shopify requirements and the approved policy.
- **Current implementation status:** Authenticated privacy webhook routes, durable privacy queue, export, customer pseudonymisation/redaction and shop deletion logic exist. Clean-PostgreSQL tests have passed historically.
- **What is missing:** Confirm the latest staging app config subscriptions are deployed; run actual signed development-store privacy webhook flows; verify exports are complete and shop/customer redaction reaches every table, queued email, suppression record and session; approve retention policy and support process.
- **Priority:** Critical.
- **Dependencies:** P2-03; P4-01/02; Shopify webhook deployment; privacy policy and legal review.
- **Estimated engineering effort:** 2–3 engineer-days.
- **Testing procedure:** Use Shopify's supported test/webhook mechanism on a development store. Submit data request, customer redaction and shop redaction; verify acknowledgement, queue progress, export contents, deletion/pseudonymisation and email holds. Re-run after a worker interruption.
- **Acceptance criteria:** All required webhook topics are registered and authenticated; jobs complete within Shopify deadlines; all shop/customer-associated data follows the approved deletion/retention policy; no cross-shop export; failures are visible and escalated.
- **Evidence required:** Shopify webhook subscription state, redacted delivery IDs, export audit, table-by-table deletion test, worker status and signed privacy review.
- **Status:** Implemented, live lifecycle acceptance open.

## 7. Priority 5 — Shopify subscription billing, trials and usage-based pricing

Billing code exists, but commercial billing must remain inactive until Partner Dashboard configuration and no-charge development-store tests are complete.

### P5-01 — Configure public Shopify App Pricing plans and usage meters

- [ ] **Requirement:** Create and validate the four agreed public plans, exact recurring item handles, monthly amounts, graduated usage meter, trial days and welcome URL.
- **Current implementation status:** Code defines Starter $0 (100 included), Growth $9 (300 included), Professional $19 (1,000 included) and Business $49 (unlimited), in USD/month. Code expects handles starter_plan, growth_plan, professional_plan and business_plan; meter handle orders_processed; 14-day trial on paid tiers.
- **What is missing:** Partner Dashboard plan and usage-pricing definitions, exact tier boundaries/rates, 14-day paid-plan trials, no meter on Business, and each plan's welcome URL to /app/billing.
- **Priority:** Critical before charging merchants.
- **Dependencies:** Approved commercial pricing; correct Partner organization/app listing; Shopify Partner Dashboard access.
- **Estimated engineering effort:** 0.5–1 engineer-day plus external dashboard configuration/verification.
- **Testing procedure:** Configure plans in Partner Dashboard; inspect exact handles, USD recurring amounts, free allowances, $0.10 per additional evaluated order for Starter/Growth/Professional, no Business meter, 14-day trials on Growth/Professional/Business, and no trial on Starter.
- **Acceptance criteria:** Dashboard plans exactly match app code; handle matching is case-sensitive and exact; billing welcome links resolve; no production subscription is activated during staging tests.
- **Evidence required:** Redacted Partner Dashboard screenshots/config export, plan handles, meter tier table and trial settings.
- **Status:** Not configured.

### P5-02 — Configure Partner API access in staging securely

- [ ] **Requirement:** Allow staging to read the authenticated shop's active subscription and verify plan/cycle without exposing Partner credentials.
- **Current implementation status:** Partner API lookup, plan handle mapping and safe fallback behavior exist in code. Current Render staging web key-name list lacks SHOPIFY_PARTNER_ID, SHOPIFY_PARTNER_API_ACCESS_TOKEN and SHOPIFY_APP_GID.
- **What is missing:** A Partner API client with only the required Manage apps permission, numeric Partner ID, Partner API token and Shopify app GID added privately to staging.
- **Priority:** Critical for validating billing.
- **Dependencies:** P5-01 plan setup; user-controlled Partner Dashboard client creation; staging environment.
- **Estimated engineering effort:** 1–2 engineer-days.
- **Testing procedure:** Add credentials directly to staging secret manager; use the app's server-side diagnostic/Plan & usage page; check active subscription, plan handle, trial status, included quantity and cycle boundaries; test invalid/missing Partner API configuration and timeout.
- **Acceptance criteria:** Staging returns correct active-plan data; missing/invalid credentials never cause an incorrect charge or block Native Store Credit processing; credentials never appear in logs or browser output.
- **Evidence required:** Redacted key-name confirmation, Partner API request result with secret fields removed, Plan & usage screenshot and negative-path tests.
- **Status:** Not configured.

### P5-03 — Verify usage-event metering, idempotency and billing-cycle correctness

- [ ] **Requirement:** Submit one App Event for each distinct fully fulfilled evaluated order only when an eligible active metered plan and valid billing cycle are confirmed.
- **Current implementation status:** Durable usage outbox, per-shop/order idempotency key, original webhook timestamp, plan snapshot, trial/Business exclusions, retry and REVIEW_REQUIRED state exist in code.
- **What is missing:** Development-store plan selection for all tiers, end-to-end App Events delivery, duplicate webhook replay and verification in Shopify Dev Dashboard App Billing Events.
- **Priority:** Critical before usage billing.
- **Dependencies:** P5-01 and P5-02; same-Partner-organization development store; current staging worker.
- **Estimated engineering effort:** 2–3 engineer-days.
- **Testing procedure:** On development store, test Starter/Growth/Professional usage at allowance boundary and one unit over; test Business; test trial; duplicate webhook; worker retry; plan switch while queued; billing-cycle boundary; Partner API outage. Inspect Dev Dashboard billing-event log for each event. Do not use a production merchant or paid charge.
- **Acceptance criteria:** One event per distinct eligible order; no events for trial, Business or invalid/no-plan state; quantity and timestamp are correct; plan change/uncertain delivery moves to review; HTTP 202 is not treated as final billing validation.
- **Evidence required:** Development-store order IDs (redacted), outbox rows, idempotency keys (hashed), App Events response IDs and Dev Dashboard final validation status.
- **Status:** Implemented, external billing acceptance open.

### P5-04 — Validate plan entitlements and billing-outage safety

- [ ] **Requirement:** Ensure plan-gated features are available only on entitled plans and reward processing continues safely during billing API outages.
- **Current implementation status:** Entitlement checks exist for branded email and expiry reminders; code documents that Partner API failure must not block Native Store Credit rewards.
- **What is missing:** Staging tests across every plan, plan changes, cancellation-at-cycle-end, trial expiry, missing subscription, Partner API timeout and billing queue review states.
- **Priority:** High.
- **Dependencies:** P5-01–P5-03; P3 email decision.
- **Estimated engineering effort:** 1–2 engineer-days.
- **Testing procedure:** Select each no-charge plan on a development store; verify feature gating, included allowance, trial banner, cancellation status, plan switch, stale cached plan and API outage. Check reward issue/refund flows continue independently.
- **Acceptance criteria:** UI, API and worker enforce identical entitlements; no overage is submitted under an uncertain plan; reward credit/refund safety is not blocked by Partner API failure; plan changes never silently lose or double-submit queued usage.
- **Evidence required:** Plan-by-plan test matrix, entitlement screenshots, queue transitions and billing error injection report.
- **Status:** Implemented, staging acceptance open.

## 8. Priority 6 — Pilot merchants and Shopify App Store submission

### P6-01 — Consolidate the staging and reliability work into one release candidate

- [ ] **Requirement:** Make a single, reviewable release candidate containing all approved reliability, billing, privacy, widget and Store Setup work, with reproducible CI and deployment evidence.
- **Current implementation status:** Render staging deploys feature/pikmora-dashboard-redesign-staging at bcb2fb6. PR #1 is a draft from feature/reliability-webhook-queue to main. The branch heads differ; the deployed branch and draft PR head are not the same release candidate.
- **What is missing:** Compare both feature branches, selectively reconcile their changes, resolve conflicts, regenerate lock/schema output as needed, create one staging release candidate and an updated draft PR to main. Do not merge.
- **Priority:** Critical.
- **Dependencies:** P1–P5 implementation acceptance; current main and branch histories; no production changes.
- **Estimated engineering effort:** 1–2 engineer-days.
- **Testing procedure:** Compare the complete release candidate to main; check all migrations in order; run clean PostgreSQL migration deploy, full unit/integration suite, typecheck, lint, production build, Docker build, Shopify CLI extension validation and staging deployment; verify commit SHA on Render.
- **Acceptance criteria:** One branch represents the exact code tested on staging; CI is green; Render staging runs that same SHA; PR diff is reviewed and contains no secrets or unrelated feature work; main remains unchanged.
- **Evidence required:** Merge/rebase strategy note, branch comparison, CI run IDs, staging deployment ID, build SHA and draft PR review checklist.
- **Status:** Open — branch alignment required.

### P6-02 — Run a controlled multi-merchant pilot

- [ ] **Requirement:** Prove onboarding, configuration, operations, support and financial workflows across more than one independent development/pilot merchant before commercial activation.
- **Current implementation status:** One development store has earlier verified grant/refund scenarios. Multi-shop application features exist, but full pilot acceptance is not complete.
- **What is missing:** Two or more independent development/pilot stores, representative products/orders/currencies, controlled QA rules, a test script, issue log, merchant feedback and a monitoring period.
- **Priority:** Critical before public launch; High before a private pilot.
- **Dependencies:** P1–P5; P6-01; documented no-charge test plan; merchant consent.
- **Estimated engineering effort:** 3–5 engineer-days plus a 2–4 week observation window; external merchant availability excluded.
- **Testing procedure:** Install from the release candidate on each development store; complete OAuth and scope checks; configure paused rewards; run controlled orders/refunds; test widget placements, notifications, analytics, privacy requests, plan selection and uninstall; inspect Operations and support flow daily.
- **Acceptance criteria:** No cross-store data leakage, duplicate credit/debit, unexplained queue failures, unintended emails, or unexpected billing events. Every REVIEW_REQUIRED financial item is explained and reconciled. All pilot-critical issues are closed or explicitly block launch.
- **Evidence required:** Per-store signed test matrix, redacted Shopify transaction references, CI/deployment SHA, issue log, support tickets and pilot sign-off.
- **Status:** Not started as a formal pilot.

### P6-03 — Complete commercial and Shopify App Store compliance materials

- [ ] **Requirement:** Publish accurate merchant-facing privacy, terms, support and pricing information; prepare complete App Store listing materials and review notes.
- **Current implementation status:** Product/readiness documents describe intended plans and features. README identifies privacy policy, terms, support contact/docs and App Store assets as outstanding.
- **What is missing:** Public HTTPS privacy policy, terms, support contact and docs; accurate data-use/retention disclosure; pricing and overage explanation; screenshots, icon, feature descriptions, installation instructions and reviewer test notes; policy/legal review.
- **Priority:** Critical for Shopify App Store submission; High for any public commercial launch.
- **Dependencies:** P2 scope decision; P3 notification decision; P4 privacy/data-retention policy; P5 final pricing; final feature boundary.
- **Estimated engineering effort:** 2–4 engineer-days plus legal review; legal fees are not included and require separate approval.
- **Testing procedure:** Verify public URLs, accessibility, consistency with actual collected data/scopes, delete/export behavior, pricing plans, email modes, app screenshots and reviewer test account. Review copy against the shipped product.
- **Acceptance criteria:** All public policies and support routes are live; feature and permission descriptions are accurate; pricing/overage/trial text matches Partner Dashboard; no unimplemented extension/email capability is advertised.
- **Evidence required:** Public URLs, legal review record, App Store listing checklist, final screenshots and reviewer notes.
- **Status:** Not started / incomplete.

### P6-04 — Production release authorization, controlled rollout and rollback

- [ ] **Requirement:** Deploy the approved release candidate to isolated production only after all Critical items are signed off; activate billing/customer onboarding in a controlled sequence.
- **Current implementation status:** No production service or production deployment exists. Main remains on its older baseline and must remain untouched until this gate.
- **What is missing:** Completed gates P1–P6, approved production hosting cost, production secrets, final OAuth/webhook config, verified production migrations, rollback plan, release owner and launch approval.
- **Priority:** Critical.
- **Dependencies:** All P1–P6 tasks; explicit user approval of production deployment and any billable resources.
- **Estimated engineering effort:** 1–2 engineer-days for deployment and verification; Shopify review/approval waiting time excluded.
- **Testing procedure:** Back up production DB; deploy one release migration; deploy the exact reviewed release SHA; verify /healthz and /readyz; perform a read-only smoke test; verify worker heartbeat, queues, webhooks, app install and pricing page; keep merchant billing activation disabled until final confirmation; enable onboarding gradually after approval.
- **Acceptance criteria:** Exact reviewed SHA is live; production DB backup/restore evidence exists; app and worker are healthy; no staging credentials/data are used; billing events only occur under approved plan configuration; rollback can restore application code without reversing financial records.
- **Evidence required:** User's explicit go-live approval, final PR approval/merge record, production deploy ID/SHA, health probe results, migration log, backup reference, worker heartbeat, billing-event verification and rollback checklist.
- **Status:** Not authorized / not started.

## 9. Execution sequence and dependency gates

The sequence below prevents commercial work from hiding financial or security defects.

| Gate | Required completion before moving forward |
|---|---|
| Gate A — Financial safety | P1-01 through P1-04 complete; P1-05 analytics/rule checks accepted; no unresolved unexplained financial review item |
| Gate B — Shopify trust boundary | P2-01 through P2-04 accepted; least-privilege scope list and customer/account extension scope decision recorded |
| Gate C — Notifications | P3-04 native baseline accepted. P3-01 through P3-03 also required before branded email/expiry reminders are marketed or enabled |
| Gate D — Operational readiness | P4-01 through P4-05 accepted; production secrets and DB separated; restore and alert tests complete |
| Gate E — Monetization | P5-01 through P5-04 accepted on a no-charge development store; Dev Dashboard validates App Events |
| Gate F — Commercial launch | P6-01 through P6-03 complete; pilot accepted; only then request explicit approval for P6-04 |

**Critical sequencing:** P1 is the first active engineering milestone. Do not start a production deployment while P1-01 or any financial idempotency/reconciliation test remains open. P4 production resources require explicit cost approval. P5 configuration uses development stores and no-charge testing only. P6-04 requires a separate explicit go-live approval.

## 10. Effort estimate

Estimated engineering effort for the outstanding work is **approximately 36–68 engineer-days**. This is a planning range, not a delivery promise. It excludes external Shopify protected-scope approval, Partner Dashboard/merchant actions, DNS propagation, provider support, legal review, App Store review queues, and any user-approved paid resource costs. Tasks may overlap after their dependencies are satisfied, but financial and security gates remain sequential release blockers.

| Priority group | Estimated effort |
|---|---:|
| 1. Store Credit reliability and refunds | 7–14 days |
| 2. Permissions, authentication and extensions | 6–12 days |
| 3. Email provider and notifications | 4–7 days |
| 4. Production infrastructure, security and privacy | 8–15 days |
| 5. Subscription billing and usage pricing | 4–8 days |
| 6. Pilot and App Store submission | 7–13 days |

## 11. Evidence log

Add one entry for every completed task. Do not mark a task complete without the relevant links or artifacts.

| Date | Task ID | Staging commit / deployment | CI / test evidence | External Shopify/provider evidence | Reviewer |
|---|---|---|---|---|---|
| 2026-12-11 | Baseline only | staging bcb2fb6; Render deploy dep-dcdba6dg1s2s73dde7pg | GitHub Actions run 833 passed | Render staging web/worker/DB identified; worker recent cron samples successful | Initial audit |

## 12. Current no-go conditions

Production remains **NO-GO** while any of the following is true:

- Any unresolved or unexplained Store Credit credit/debit outcome, including the recorded staging REVIEW_REQUIRED refund reversal.
- Any test showing duplicate grant/debit, incorrect partial refund math, cross-shop access or a worker retry that can repeat an uncertain financial mutation.
- Shopify scopes do not match the agreed least-privilege matrix or the installed store does not have the exact scopes for enabled features.
- A promised extension surface is unimplemented or fails on a supported Shopify editor/runtime.
- Branded notifications are enabled while provider authentication, sender domain, signed webhooks or real inbox delivery are unverified.
- Production has no separate private database, backups, tested restore, secret isolation, health checks, operational alerts or rollback procedure.
- Partner Dashboard plans/meters/trials are unconfigured or App Events remain unverified in Dev Dashboard.
- The exact code under test is not the code in the reviewed release candidate.
- Privacy webhooks, public policy URLs, support contact or App Store materials are incomplete.
- User has not explicitly approved production resource costs and final go-live deployment.

**Final release principle:** Pikmora Perks may launch only when the application is demonstrably safe for multiple merchants and customer balances, refunds, privacy, email and subscription charges can be reconciled to authoritative Shopify/provider evidence.