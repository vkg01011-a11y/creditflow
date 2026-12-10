import test from "node:test";
import assert from "node:assert/strict";
import { getStorefrontWidgetStatus } from "../app/domain/store-setup.mjs";

const activeThemeExtensions = [{
  type: "theme_app_extension",
  activations: [
    { handle: "product-reward", status: "active" },
    { handle: "cart-reward", status: "active" },
  ],
}];
const activeCheckoutExtension = {
  type: "ui_extension",
  handle: "pikmora-perks-checkout",
  activations: [{ target: "purchase.checkout.block.render" }],
};

test("disabled widgets are not counted complete even if an old block remains in the theme", () => {
  const status = getStorefrontWidgetStatus(
    [{ enabled: false, placements: ["PRODUCT"] }],
    activeThemeExtensions,
    { verified: true, shopifyPlus: true },
  );
  assert.equal(status.status, "DISABLED");
  assert.equal(status.completed, false);
});

test("an enabled in-app toggle does not count until its matching Shopify block is active", () => {
  const status = getStorefrontWidgetStatus(
    [{ enabled: true, placements: ["PRODUCT"] }],
    [],
    { verified: true, shopifyPlus: true },
  );
  assert.equal(status.status, "SETUP_REQUIRED");
  assert.equal(status.completed, false);
});

test("all enabled product and cart placements must be active before completion", () => {
  const partial = getStorefrontWidgetStatus(
    [{ enabled: true, placements: ["PRODUCT", "CART"] }],
    [{ type: "theme_app_extension", activations: [{ handle: "product-reward", status: "active" }] }],
    { verified: true, shopifyPlus: true },
  );
  assert.equal(partial.status, "SETUP_REQUIRED");
  assert.equal(partial.completed, false);

  const complete = getStorefrontWidgetStatus(
    [{ enabled: true, placements: ["PRODUCT", "CART"] }],
    activeThemeExtensions,
    { verified: true, shopifyPlus: true },
  );
  assert.equal(complete.status, "ADDED");
  assert.equal(complete.label, "Added to theme");
  assert.equal(complete.completed, true);
});

test("checkout only counts when Shopify confirms the checkout extension target and the plan supports it", () => {
  const rows = [{ enabled: true, placements: ["CHECKOUT"] }];
  const unsupported = getStorefrontWidgetStatus(rows, [activeCheckoutExtension], {
    verified: true, shopifyPlus: false,
  });
  assert.equal(unsupported.status, "SETUP_REQUIRED");
  assert.equal(unsupported.completed, false);

  const complete = getStorefrontWidgetStatus(rows, [activeCheckoutExtension], {
    verified: true, shopifyPlus: true,
  });
  assert.equal(complete.status, "ADDED");
  assert.equal(complete.label, "Enabled in checkout");
});

test("unknown extension state never creates a successful setup status", () => {
  const status = getStorefrontWidgetStatus(
    [{ enabled: true, placements: ["PRODUCT"] }],
    null,
    { verified: false },
  );
  assert.equal(status.status, "SETUP_REQUIRED");
  assert.equal(status.completed, false);
});

test("unrelated or legacy customer-account placements are ignored by storefront setup completion", () => {
  const status = getStorefrontWidgetStatus(
    [{ enabled: true, placements: ["CUSTOMER_ACCOUNT"] }],
    activeThemeExtensions,
    { verified: true },
  );
  assert.equal(status.status, "DISABLED");
  assert.equal(status.completed, false);
});
