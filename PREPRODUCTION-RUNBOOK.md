# Pikmora Perks pre-production deployment runbook

This runbook describes a staged deployment. Do not point a live merchant store at this environment until all release gates are signed off.

## 1. Managed services

The repository includes a Render Blueprint at `render.yaml`. The current staging Blueprint is `creditflow-staging`, pinned to `feature/pikmora-dashboard-redesign-staging`; it manages the existing Singapore web service, PostgreSQL database, and five-minute cron worker. The staging web and worker now pull a prebuilt private GitHub Container Registry (GHCR) image. Do not create a second service to use this image. The separate production stack is not configured by this staging Blueprint.

Create three managed resources:

1. **Staging web service** — existing Render service `creditflow-staging-web`, using the private image `ghcr.io/vkg01011-a11y/creditflow-staging:latest` and registry credential `creditflow-ghcr-staging`; port 3000 and health check `/readyz`.
2. **Staging PostgreSQL** — existing managed database `creditflow-staging-db`. Keep it private; do not expose PostgreSQL publicly.
3. **Staging cron/worker** — existing `creditflow-staging-worker`, using the same GHCR image and overriding its command with `npm run worker:once`; schedule `*/5 * * * *`.

The Render Blueprint retains the existing resource IDs and service plans. It is configured for auto-sync on the staging branch. Production resources are separate and are not provisioned or changed by this file.

## 2. Web service configuration

**Current staging runtime: prebuilt private image, not a Render source build.** GitHub Actions validates the staging branch, builds the Docker image, and pushes both a commit-specific tag and `:latest` to GHCR. Render pulls the image using the saved registry credential `creditflow-ghcr-staging`; this avoids consuming Render source-build pipeline minutes for the staging web/worker deploys. Keep the package private and never place the PAT in repository files or application environment variables.

The image is built from the repository `Dockerfile`. Its default command is `npm run docker-start`, which runs `npm run setup && npm run start`; `setup` executes `prisma generate && prisma migrate deploy`, then `start` launches the web server. Render uses `/readyz` for readiness, `/healthz` for process liveness, and port `3000`. The staging cron uses the same image but overrides the command with `npm run worker:once` and calls the authenticated worker endpoint.

Because the web image runs setup on process startup, keep the web deployment single-instance unless the migration/startup design is changed and concurrency-safe migration orchestration is added. For production, design and test a dedicated release-migration phase and a separate production image/deploy process; do not assume this staging Blueprint or GHCR credential config is production-ready.

## 3. Required environment variables

Set these values in the provider's secret environment manager:

| Variable | Configuration |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | `3000`, unless the platform injects its own port |
| `SHOPIFY_API_KEY` | Shopify app client ID |
| `SHOPIFY_API_SECRET` | Shopify app secret |
| `SHOPIFY_APP_URL` | Final public HTTPS app URL |
| `SCOPES` | `read_orders,read_all_orders,read_customers,read_products,read_store_credit_accounts,read_store_credit_account_transactions,write_store_credit_account_transactions` |
| `DATABASE_URL` | Private production PostgreSQL connection string |
| `SHADOW_DATABASE_URL` | Separate shadow database connection string for Prisma schema tooling |
| `CREDITFLOW_WORKER_SECRET` | Unique cryptographically random secret, at least 32 characters |
| `RESEND_DOMAIN_MANAGEMENT_API_KEY` | Resend Full Access key for domain management and merchant key provisioning |
| `RESEND_CREDENTIAL_ENCRYPTION_KEY` | Stable 32-byte base64 or 64-character hex AES-256-GCM key for merchant tokens encrypted at rest |
| `RESEND_WEBHOOK_SECRET` | Resend/Svix signing secret for `POST /webhooks/resend` |
| `RESEND_DOMAIN_LIMIT` | Optional internal safety cap; never overrides Resend's actual lower limit |
| `RESEND_API_KEY` | Optional platform/support sender key; not used for merchant reward sends |
| `CREDITFLOW_EMAIL_FROM` | Platform/support sender identity on its verified domain |
| `CREDITFLOW_SUPPORT_EMAIL` | Optional merchant-support inbox |

Never commit production values to Git, print them in build logs, or place them in browser-visible code.

Generate a secret outside the app and paste it directly into the provider's secret manager. For example, on a trusted terminal with Node.js:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

## 4. Managed worker schedule

Create a cron job from the same Docker image:

- Command: `npm run worker:once`
- Current staging schedule: every five minutes. Production target after load/monitoring validation: every minute.
- `WORKER_APP_URL`: same HTTPS app URL as the web service
- `CREDITFLOW_WORKER_SECRET`: exactly the same secret configured on the web service
- `WORKER_BATCH_LIMIT`: start at `5`

The runner sends one authenticated POST request, times out after 55 seconds, and prints structured queue counts. It never prints the bearer secret. Each authenticated invocation is also recorded in the platform-level WorkerRun heartbeat table; the embedded Operations page reports ONLINE, RUNNING, FAILED, STALE, or NOT_SEEN. Heartbeats older than 14 days are purged.

Do not treat a successful HTTP request as proof that all financial jobs were completed. Review the returned processed/retry/review/failed counts and the embedded Operations page. A `REVIEW_REQUIRED` financial operation is a safety stop and must be reconciled against Shopify's Store Credit transaction history.

## 5. Shopify app configuration

Before deploying the Shopify app configuration, edit `shopify.app.toml` and replace:

- `application_url` with the final public HTTPS URL.
- `auth.redirect_urls` with the exact OAuth callback URL under that domain.

Keep the configured API scopes aligned with the provider's `SCOPES` environment variable. `read_all_orders` is a Shopify protected scope; the staging offline session checked on 2026-12-28 now includes it, but each new merchant must grant it before previous-order and win-back conditions are used. The same staging session is missing `read_store_credit_account_transactions`, which is required for complete Native Store Credit transaction-history reads; reauthorize staging before accepting analytics/expiry flows. Review the webhook subscription list, then deploy any approved configuration change with:

```bash
npm run deploy
```

Do not deploy the current `https://example.com` placeholders to a production app configuration.

## 6. Customer email delivery

Pikmora Perks supports two mutually exclusive credit-issued email channels:

- Shopify native notification: the Store Credit mutation uses Shopify's `notify: true` flag. Merchants edit this template in Shopify Admin → Settings → Notifications.
- Pikmora Perks branded notification: the app uses `notify: false` for that grant and queues a designed transactional email through Resend. Merchants customize its logo, brand colour, sender display name, reply-to, subject, headline, body, CTA, and footer in `/app/notifications`.

The branded channel requires:

1. Each merchant to connect one unique sending domain and publish the DNS records Resend provides until that domain is verified.
2. Private web-service configuration for the Full Access `RESEND_DOMAIN_MANAGEMENT_API_KEY`, stable `RESEND_CREDENTIAL_ENCRYPTION_KEY`, and `RESEND_WEBHOOK_SECRET`; register the provider webhook at `POST /webhooks/resend`.
3. Pikmora to provision a domain-scoped Sending Access key for each verified merchant. The returned token is encrypted at rest and selected by authenticated shop/domain. `RESEND_API_KEY` and `CREDITFLOW_EMAIL_FROM` are for the platform/support sender only.
4. Shopify scopes `read_store_credit_accounts` and `read_store_credit_account_transactions` granted by the merchant after reauthorization if required. The staging offline session currently lacks the transaction-history scope.

Expiry reminders are separately disabled by default. Merchants may select 7, 3, and/or 1 day before expiry. Pikmora Perks checks the exact Shopify credit transaction's `expiresAt` and `remainingAmount` immediately before sending. No reminder is sent if the credit has expired, has been fully spent, or Shopify no longer reports an expiry for that transaction.

The worker processes notification jobs through the same durable queue and exposes the result in **Operations**. Resend requests use a stable idempotency key to protect against duplicate sends when the worker retries an uncertain network request.

## 7. Release sequence

1. Provision PostgreSQL and configure a tested automated backup policy.
2. Configure all web-service environment variables and verify that secrets are not present in Git.
3. For the existing staging stack, verify GitHub Actions succeeded and published the image tag/digest before allowing the Render Blueprint sync to deploy it. Do not use Render source builds for these two staging services while build-pipeline minutes are exhausted.
4. Confirm the web deployment is LIVE, `GET /healthz` and `GET /readyz` return HTTP 200, and the readiness response confirms runtime configuration and database checks are `ok`.
5. Confirm the existing five-minute cron execution history shows successful runs and the embedded Operations page reports the worker heartbeat ONLINE. A successful idle run is not evidence that review queues are resolved.
6. Review the Operations and Refunds pages for queue age and action-required records. Resolve financial review items only after comparing the underlying Shopify native Store Credit or Partner billing records; never clear or blindly retry uncertain mutations.
7. Reauthorize the staging Shopify app for every missing declared scope before accepting the affected features. Deploy app configuration/webhook changes only after checking the exact staging URL and OAuth callback.
8. Complete the dedicated development-store acceptance matrix, including authenticated Analytics UI/balance reconciliation, controlled email tests, install/uninstall/privacy and backup/restore checks.
9. Keep public production onboarding closed until all release gates, support/privacy materials, production backups, monitoring, security review and rollback gates are signed off.

## 7. Backup, restore, and rollback

- Use managed PostgreSQL automated backups or point-in-time recovery where available.
- Take an explicit backup before every schema migration.
- Periodically restore a backup into a separate database and verify application migration status against it.
- Keep migrations additive and forward-compatible. Do not roll back production by dropping columns or restoring an old schema over newer financial records.
- If application code must be rolled back, use a compatible prior image while retaining the forward-migrated database.
- Never manually delete a grant, reversal reservation, or debit ledger record to clear an operational warning.
- Investigate uncertain Store Credit mutations against Shopify's own customer transaction history before any manual correction.

## 8. Monitoring and incident response

At minimum, alert on:

- Web service unavailable or `/readyz` failing.
- Worker schedule missing, failing, or not running for more than a few minutes.
- Oldest unprocessed webhook/privacy request exceeding the operational target.
- Any webhook or privacy job in `FAILED` or `REVIEW_REQUIRED`.
- Database connection exhaustion, elevated query latency, and storage/backup failures.
- Store Credit issuance/debit errors and any uncertain financial mutation.

Keep customer personal data and access tokens out of application logs. Restrict access to database backups, privacy exports, and operational dashboards.

## 9. Shopify App Pricing setup

Create four monthly public plans in the Shopify Partner Dashboard. Recurring item handles must match exactly so the Partner API plan lookup can resolve them:

| Plan | Recurring handle | Monthly | Included orders | Meter |
|---|---|---:|---:|---|
| Starter | `starter_plan` | $0 | 100 | `orders_processed` at $0.10/order after allowance |
| Growth | `growth_plan` | $9 | 300 | `orders_processed` at $0.10/order after allowance |
| Professional | `professional_plan` | $19 | 1,000 | `orders_processed` at $0.10/order after allowance |
| Business | `business_plan` | $49 | Unlimited | No meter and no overage |

Set 14 free-trial days on Growth, Professional, and Business. Starter is free forever and has no trial. Shopify shares used trial days across the app's plans for a given store over a rolling 180-day period, so a plan switch does not restart a full 14-day trial. The meter handle is case-sensitive: `orders_processed`. Business must not include this meter. Set each plan's Shopify welcome link to `/app/billing`.

Add these as private hosting secrets/configuration: `SHOPIFY_PARTNER_ID` (the number in the Partner Dashboard URL, not the Dev Dashboard organization ID), `SHOPIFY_PARTNER_API_ACCESS_TOKEN` (Partner API client needs Manage apps permission), and `SHOPIFY_APP_GID`. Optional version overrides are `SHOPIFY_PARTNER_API_VERSION` and `SHOPIFY_APP_EVENTS_API_VERSION` (defaults `2026-10`); the staging Blueprint uses `SHOPIFY_APP_HANDLE=creditflow-1`, matching the installed app URL. Set the handle for the relevant app listing in other environments. The App Events API uses existing `SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET`. Never commit credentials.

Test only with a development store in the same Partner organization using no-charge plans. Verify each plan handle, trial duration, included meter allowance, and $0.10 event price. A 202 Accepted response confirms receipt only; inspect Dev Dashboard App Billing Event logs for asynchronous billing validation. Never use production stores for paid testing.

Usage is one distinct fully fulfilled order that Pikmora Perks evaluates after customer and currency validation, regardless of whether a reward is issued. Duplicate webhook deliveries and worker retries do not add usage. Refunds do not remove usage. Trial, Business, and shops without an active plan selection do not emit overage events.

Core rewards, Shopify-native Store Credit, refund safety, and privacy features remain available on Starter. Branded emails and expiry reminders require Professional or Business and the delivery worker rechecks entitlement.

## 10. Launch model

Shopify App Pricing manages subscription and usage billing; do not use the legacy Billing API or create charges directly from app code. Production billing stays inactive until Partner Dashboard plans and production secrets are configured, dev-store testing passes, and release gates are complete.

Billing plan-change safety: the worker snapshots the active billable plan when a fulfilled order is evaluated. It does not enqueue Business or trial orders. At delivery, the active plan must still match the snapshot; plan changes during a queued event route the item to manual review instead of risking a charge under the wrong allowance. A temporary Partner API failure must not delay Store Credit processing and results in no automatic usage event for that order.
