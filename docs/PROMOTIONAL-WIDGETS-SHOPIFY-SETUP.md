# Promotional widgets: Shopify setup

## Why the block may not appear yet

Product and cart promotions are **theme app blocks**, not app embeds. The files in `extensions/promotional-widgets-theme` must be included in a Shopify app version and that version must be released before Shopify Admin can list them under **Add block → Apps**.

The regular app CI build validates the web app; it does not publish Shopify app versions.

## Release the extension version

Run this from the CreditFlow repository using the Shopify app owner account:

```bash
npm ci
npm run build
npm run deploy
```

`npm run deploy` invokes `shopify app deploy`. Shopify creates and releases an app version containing the app configuration and extensions. This affects stores where this app is installed, so use the intended development app/config first and get approval before releasing a production version.

This does not deploy the web server. The web app must separately be running at the URL configured in `shopify.app.toml`.

## Add the product reward block

1. In CreditFlow, open **Promotional widgets** and create a **Product reward**.
2. In the widget card, click **Add to product page**.
3. Shopify opens the product template with **CreditFlow product reward** inserted into the main product section.
4. Review the position and click **Save** in the Shopify theme editor.

Manual path: **Online Store → Themes → Customize → Products → Default product → Product information → Add block → Apps → CreditFlow product reward**.

## Add the cart reward block

Create a **Cart reward**, click **Add to cart page**, review the block in the Apps section of the cart template, then click **Save**.

## Notes

- One product app block per product template and one cart app block per cart template is enough. Each block displays the highest-priority eligible reward as a single compact strip; merchants do not paste widget IDs.
- To position the strip, drag the app block below the Add to cart / Buy it now controls in the Shopify theme editor. Merchants can adjust strip width, font size, padding, corner radius and colours in the Pikmora Perks widget editor.
- Do not look under **Theme settings → App embeds** for these inline widgets. App embeds are for site-wide or floating/overlay UI; product and cart promotions need repositionable app blocks.
- The theme must support Online Store 2.0 app blocks (JSON templates). The connected development store's active `test-data` theme has a JSON product template and its `main-product` section renders `@app` blocks.
- Checkout and customer-account placements are separate UI extensions. They also appear only after their extensions are included in a released Shopify app version, and their availability is subject to Shopify's placement and plan requirements.
