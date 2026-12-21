# Merchant sending-domain onboarding

Pikmora Perks uses the central Resend account to send custom reward emails. Each merchant can connect one sending domain; the merchant does not need a Resend account, API key, mailbox password, or access to Pikmora's provider account.

## Merchant flow

1. In Shopify Admin, open **Pikmora Perks → Reward Emails** and switch to **Custom email**.
2. Under **Send from your domain**, enter a dedicated sending subdomain such as `mail.example.com`. The app defaults the sender address name to `rewards`.
3. Pikmora creates the domain in its Resend account and displays the DNS records returned by Resend.
4. The merchant adds those exact records at their DNS host (for example Cloudflare, GoDaddy, or Hostinger). A sending subdomain is recommended to separate transactional mail from the root domain's website and existing mailbox provider.
5. The merchant returns to Pikmora and selects **Verify DNS records**. DNS propagation can take time; use **Refresh status** and retry verification until the provider reports `verified`.
6. The merchant can then use an address such as `rewards@mail.example.com`. The local part can be changed after verification.

Pikmora only uses a merchant sender address when Resend reports the stored domain as `verified` and the address domain matches that verified domain. Until then, the configured Pikmora sender remains the fallback. The app never treats a merchant-submitted status as proof of domain ownership.

## Staging / production configuration

- `RESEND_API_KEY`: Resend API key with permission to create, retrieve, and verify sending domains (use a full-access key for domain management).
- `CREDITFLOW_EMAIL_FROM`: existing Pikmora fallback sender, retained for stores that have not connected a domain.
- `RESEND_WEBHOOK_SECRET`: existing webhook signing secret used to track delivery events.

The application stores each merchant's Resend domain ID, normalized domain name, provider status, DNS records, verification timestamp, and selected sender email in that merchant's `EmailNotificationSettings` row. The domain ID and domain name are unique across this central Resend account so one sending domain cannot be assigned to multiple Shopify stores.

## Operational notes

- Resend sending region is currently fixed to `us-east-1` at domain creation; it cannot be changed after creation.
- DNS record values are fetched from Resend and stored for display. Do not hard-code provider record values in the application.
- The initial implementation supports one sending domain per Shopify store. Domain replacement and multi-domain management require a separate lifecycle feature.
- Custom sending-domain setup is available only to stores entitled to custom branded email, plus the allowlisted developer test store.
- The route is authenticated through the Shopify Admin session. The server validates domains and sender aliases and never accepts a client-supplied verified state.
