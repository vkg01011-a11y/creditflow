import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const embed = readFileSync(new URL("../extensions/promotional-widgets-theme/blocks/cart-drawer-reward.liquid", import.meta.url), "utf8");
const script = readFileSync(new URL("../scripts/pikmora-promotional-widgets.js", import.meta.url), "utf8");
const route = readFileSync(new URL("../app/routes/app.promotional-widgets.tsx", import.meta.url), "utf8");

test("one Storefront Widgets app embed provides a hidden reusable template", () => {
  assert.match(embed, /"name":\s*"Storefront Widgets"/);
  assert.match(embed, /"target":\s*"body"/);
  assert.match(embed, /data-pkw-widget-template/);
  assert.doesNotMatch(embed, /data-pkw-widget\s/);
  assert.match(embed, /pikmora-promotional-widgets\.js/);
  assert.match(embed, /pikmora-promotional-widgets\.css/);
});

test("automatic product placement is limited to product URLs and skips an existing app block", () => {
  assert.match(script, /function ensureProductPageWidget\(\)/);
  assert.match(script, /products\/" \+ handle \+ "\.js/);
  assert.match(script, /cart\.js/);
  assert.match(script, /if \(!main \|\| hasWidget\(main, "PRODUCT"\)\) return;/);
  assert.match(script, /form\[action\*="\/cart\/add"\]/);
  assert.match(script, /insertAdjacentElement\("afterend", root\)/);
});

test("automatic full-cart placement skips manually placed cart app blocks and sits before totals", () => {
  assert.match(script, /function ensureCartPageWidget\(\)/);
  assert.match(script, /hasWidget\(main, "CART"\)/);
  assert.match(script, /main-cart-footer/);
  assert.match(script, /directChildContaining\(target, totals\)/);
});

test("automatic cart drawer placement reuses the Cart configuration and observes cart updates", () => {
  assert.match(script, /function ensureDrawerWidget\(\)/);
  assert.match(script, /createWidgetRoot\("CART", "pkw-cart-drawer-widget"\)/);
  assert.match(script, /drawerFooter\.insertBefore\(drawerRoot, subtotal\)/);
  assert.match(script, /function observeDrawerItems\(\)/);
  assert.match(script, /new MutationObserver\(function \(\)/);
});

test("one-time automatic setup is the default and manual blocks are an advanced fallback", () => {
  assert.match(route, /"Manage" : "Enable"/);
  assert.match(route, /MANUAL_PRODUCT/);
  assert.match(route, /MANUAL_CART/);
  assert.match(route, /Add Product and Cart to your theme/);
  assert.match(route, /label: "Enabled"/);
});

test("widget preview can switch between product, cart page, and cart drawer", () => {
  assert.match(route, /Preview placement/);
  assert.match(route, />Product<\/button>/);
  assert.match(route, />Cart page<\/button>/);
  assert.match(route, />Cart drawer<\/button>/);
  assert.match(route, /cfpw-preview-drawer/);
});

test("merchant widget screen uses clear status switches and keeps style editing optional", () => {
  assert.ok(route.includes("Cart drawer widget"));
  assert.ok(route.includes("Enabled"));
  assert.ok(route.includes("Disabled"));
  assert.ok(route.includes("Edit style"));
  assert.ok(route.includes("useState(false)"));
  assert.ok(route.includes("showStyleEditor && currentWidget"));
  assert.ok(route.includes("Fine-tune (optional)"));
  assert.ok(route.includes("Choose a look"));
  assert.ok(route.includes("Slim strip"));
  assert.ok(route.includes("Save style"));
  assert.ok(route.includes("Done"));
  assert.ok(route.includes("preview-only"));
  assert.doesNotMatch(route, /Install Storefront Widgets automatically/);
  assert.doesNotMatch(route, /RECOMMENDED · ONE-TIME SETUP/);
});
