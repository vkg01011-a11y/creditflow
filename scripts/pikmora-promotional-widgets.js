/* global BigInt */
import { cartLineAmountAfterDiscounts } from "../app/domain/cart-discounts.mjs";

(function () {
  if (window.__pkwLoaded) return;
  window.__pkwLoaded = true;

  function fractionDigits(currency) {
    try {
      return new Intl.NumberFormat("en", { style: "currency", currency: currency }).resolvedOptions().maximumFractionDigits;
    } catch (_) {
      return 2;
    }
  }

  function decimalFromMinor(value, currency) {
    var digits = fractionDigits(currency);
    var minor = BigInt(String(value));
    if (digits === 0) return minor.toString();
    var scale = 10n ** BigInt(digits);
    var fraction = (minor % scale).toString().padStart(digits, "0");
    return (minor / scale).toString() + "." + fraction;
  }

  function formatMoney(amount, currency) {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency }).format(Number(amount));
  }

  function safeInteger(value) {
    var number = Number(value);
    return Number.isSafeInteger(number) && number >= 0 ? BigInt(number) : null;
  }

  function productLine(root) {
    var variantId = root.dataset.variantId;
    var variants = [];
    try { variants = JSON.parse(root.dataset.variants || "[]"); } catch (_) { variants = []; }
    var section = root.closest(".shopify-section") || root.parentElement;
    var form = section && section.querySelector('form[action*="/cart/add"]') || document.querySelector('form[action*="/cart/add"]');
    var variantInput = form && form.querySelector('[name="id"]');
    var quantityInput = form && form.querySelector('[name="quantity"]');
    if (variantInput && variantInput.value) variantId = variantInput.value;
    var variant = variants.find(function (item) { return String(item.id) === String(variantId); });
    var priceMinor = safeInteger(variant && variant.price !== undefined ? variant.price : root.dataset.variantPrice);
    var quantity = Number(quantityInput && quantityInput.value || 1);
    if (!variantId || priceMinor === null || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999) return [];
    var lineMinor = priceMinor * BigInt(quantity);
    return [{ variantId: String(variantId), quantity: quantity, lineTotal: decimalFromMinor(lineMinor, root.dataset.currency) }];
  }

  async function cartLines(root) {
    var base = window.Shopify && window.Shopify.routes && window.Shopify.routes.root || "/";
    var response = await fetch(base + "cart.js", { credentials: "same-origin", headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error("Cart could not be refreshed.");
    var cart = await response.json();
    var currency = cart.currency || root.dataset.currency;
    if (!currency || !Array.isArray(cart.items) || cart.items.length > 50) throw new Error("Cart is not available for preview.");
    var lines = cart.items.map(function (item) {
      var lineMinor = cartLineAmountAfterDiscounts(item.final_line_price, item.total_discount, item.line_level_total_discount);
      var quantity = Number(item.quantity);
      if (lineMinor === null || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999) {
        throw new Error("Cart line is not valid for preview.");
      }
      return {
        variantId: String(item.variant_id),
        quantity: quantity,
        lineTotal: decimalFromMinor(lineMinor, currency),
      };
    });
    return {
      currency: currency,
      country: root.dataset.countryCode || "",
      lines: lines,
      orderSubtotal: decimalFromMinor(safeInteger(cart.total_price), currency),
    };
  }

  function textElement(tag, className, text) {
    var element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  }

  function render(root, payload) {
    root.replaceChildren();
    if (!payload || !Array.isArray(payload.widgets) || !payload.widgets.length) {
      root.hidden = true;
      return;
    }

    var widget = payload.widgets[0];
    if (!widget || widget.estimatedCredit == null || !widget.currencyCode) {
      root.hidden = true;
      return;
    }

    var amount = formatMoney(widget.estimatedCredit, widget.currencyCode);
    var fontFamilies = {
      SYSTEM: "system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
      SERIF: "Georgia,'Times New Roman',serif",
      MONO: "'SFMono-Regular',Consolas,monospace"
    };

    var card = document.createElement("article");
    card.className = "pkw-strip";
    card.style.setProperty("--pkw-accent", widget.accentColor || "#287A5A");
    card.style.setProperty("--pkw-background", widget.backgroundColor || "#F2FAF5");
    card.style.setProperty("--pkw-text", widget.textColor || "#183B2D");
    card.style.setProperty("--pkw-radius", String(widget.borderRadius ?? 8) + "px");
    card.style.setProperty("--pkw-font-size", String(widget.fontSize || 12) + "px");
    card.style.setProperty("--pkw-width", String(widget.widthPercent || 100) + "%");
    card.style.setProperty("--pkw-pad-y", String(widget.verticalPadding ?? 6) + "px");
    card.style.setProperty("--pkw-pad-x", String(widget.horizontalPadding ?? 12) + "px");
    card.style.setProperty("--pkw-border-width", String(widget.borderWidth ?? 1) + "px");
    card.style.setProperty("--pkw-font-family", fontFamilies[widget.fontFamily] || fontFamilies.SYSTEM);
    card.style.setProperty("--pkw-font-weight", String(widget.fontWeight || 600));
    card.style.setProperty("--pkw-text-align", String(widget.textAlignment || "LEFT").toLowerCase());
    var boxAlignment = String(widget.boxAlignment || "LEFT").toLowerCase();
    card.style.setProperty("--pkw-margin-left", boxAlignment === "left" ? "0" : "auto");
    card.style.setProperty("--pkw-margin-right", boxAlignment === "right" ? "0" : "auto");
    card.style.setProperty("--pkw-shadow", widget.boxShadow === "SOFT" ? "0 2px 8px rgba(20,35,28,.08)" : "none");

    if (widget.icon && widget.icon !== "NONE") {
      var icon = textElement("span", "pkw-strip__icon", ({ SPARKLES: "✦", GIFT: "🎁", STAR: "★", HEART: "♥" })[widget.icon] || "✦");
      icon.setAttribute("aria-hidden", "true");
      card.appendChild(icon);
    }

    var copy = textElement("span", "pkw-strip__copy", "");
    var message = String(widget.message || "You can earn {{credit_amount}} Store Credit when you complete this purchase.");
    var messageParts = message.split(/(\{\{\s*credit_amount\s*\}\}|\{\{\s*reward_rate\s*\}\})/g);
    var hasCreditToken = /\{\{\s*credit_amount\s*\}\}/.test(message);
    messageParts.forEach(function (part) {
      if (/^\{\{\s*credit_amount\s*\}\}$/.test(part)) {
        var rewardAmount = textElement("strong", "pkw-strip__amount", amount);
        rewardAmount.setAttribute("aria-label", amount + " estimated Store Credit");
        copy.appendChild(rewardAmount);
      } else if (/^\{\{\s*reward_rate\s*\}\}$/.test(part)) {
        copy.appendChild(textElement("strong", "pkw-strip__amount", widget.rewardRate ? widget.rewardRate + "%" : ""));
      } else {
        copy.appendChild(document.createTextNode(part));
      }
    });
    if (!hasCreditToken) {
      copy.appendChild(document.createTextNode(" "));
      copy.appendChild(textElement("strong", "pkw-strip__amount", amount));
      copy.appendChild(document.createTextNode(" Store Credit"));
    }
    if (widget.supportingText) copy.appendChild(textElement("small", "pkw-strip__supporting", widget.supportingText));
    copy.setAttribute("aria-label", message.replace(/\{\{\s*credit_amount\s*\}\}/g, amount).replace(/\{\{\s*reward_rate\s*\}\}/g, widget.rewardRate ? widget.rewardRate + "%" : ""));
    card.appendChild(copy);

    root.appendChild(card);
    root.hidden = false;
  }
  async function update(root) {
    var requestNumber = Number(root.dataset.requestNumber || 0) + 1;
    root.dataset.requestNumber = String(requestNumber);
    var placement = root.dataset.placement;
    var currency = root.dataset.currency || "";
    var country = root.dataset.countryCode || "";
    var lines = [];
    var subtotal = "";
    try {
      if (placement === "PRODUCT") {
        lines = productLine(root);
      } else {
        var cart = await cartLines(root);
        currency = cart.currency;
        country = cart.country;
        lines = cart.lines;
        subtotal = cart.orderSubtotal;
      }
      if (!lines.length || !currency || !country) {
        root.replaceChildren();
        root.hidden = true;
        return;
      }
      var params = new URLSearchParams();
      params.set("placement", placement);
      params.set("currencyCode", currency);
      params.set("countryCode", country);
      params.set("lines", JSON.stringify(lines));
      if (subtotal) params.set("orderSubtotal", subtotal);
      if (root.dataset.widgetId) params.set("widgetId", root.dataset.widgetId);
      var routeRoot = window.Shopify && window.Shopify.routes && window.Shopify.routes.root || "/";
      var response = await fetch(routeRoot + "apps/pikmora-perks?" + params.toString(), {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error("Estimate is unavailable.");
      var payload = await response.json();
      if (root.dataset.requestNumber === String(requestNumber)) render(root, payload);
    } catch (error) {
      console.warn("[Pikmora Perks] Promotional widget could not render.", error);
      if (root.dataset.requestNumber === String(requestNumber)) {
        root.replaceChildren();
        root.hidden = true;
      }
    }
  }

  var widgetEmbedTemplate = null;
  var drawerItemsRefreshTimer;

  function getWidgetEmbedTemplate() {
    if (widgetEmbedTemplate) return widgetEmbedTemplate;
    var source = document.querySelector("[data-pkw-widget-template]") ||
      document.querySelector("[data-pkw-drawer-widget]");
    if (!source) return null;
    widgetEmbedTemplate = source.cloneNode(true);
    widgetEmbedTemplate.removeAttribute("id");
    widgetEmbedTemplate.removeAttribute("data-initialized");
    widgetEmbedTemplate.removeAttribute("data-request-number");
    widgetEmbedTemplate.removeAttribute("data-placement");
    widgetEmbedTemplate.removeAttribute("data-pkw-widget");
    widgetEmbedTemplate.removeAttribute("data-pkw-drawer-widget");
    widgetEmbedTemplate.setAttribute("data-pkw-widget-template", "");
    widgetEmbedTemplate.hidden = true;
    return widgetEmbedTemplate;
  }

  function createWidgetRoot(placement, id) {
    var template = getWidgetEmbedTemplate();
    if (!template) return null;
    var root = template.cloneNode(true);
    root.id = id;
    root.removeAttribute("data-pkw-widget-template");
    root.setAttribute("data-pkw-widget", "");
    root.dataset.placement = placement;
    root.dataset.autoInserted = "true";
    root.dataset.initialized = "";
    root.hidden = true;
    if (placement === "CART_DRAWER") root.dataset.pkwDrawerWidget = "true";
    return root;
  }

  function hasWidget(container, placement) {
    if (!container || !container.querySelector) return false;
    return !!container.querySelector('[data-pkw-widget][data-placement="' + placement + '"]');
  }

  function directChildContaining(parent, descendant) {
    var current = descendant;
    while (current && current.parentElement && current.parentElement !== parent) {
      current = current.parentElement;
    }
    return current && current.parentElement === parent ? current : null;
  }

  async function loadAutomaticProductData(root, productForm) {
    var match = window.location.pathname.match(/\/products\/([^/?#]+)/);
    if (!match) return;
    var routeRoot = window.Shopify && window.Shopify.routes && window.Shopify.routes.root || "/";
    var handle = encodeURIComponent(match[1]);
    try {
      var responses = await Promise.all([
        fetch(routeRoot + "products/" + handle + ".js", {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        }),
        fetch(routeRoot + "cart.js", {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        }),
      ]);
      if (!responses[0].ok || !responses[1].ok) throw new Error("Product price context is unavailable.");
      var product = await responses[0].json();
      var cart = await responses[1].json();
      if (!product || !Array.isArray(product.variants) || !cart || !cart.currency) {
        throw new Error("Shopify did not return product variants and presentment currency.");
      }
      var variants = product.variants.map(function (variant) {
        return { id: String(variant.id), price: String(variant.price) };
      });
      var selectedId = productForm && productForm.querySelector('[name="id"]');
      var selectedVariantId = selectedId && selectedId.value ? String(selectedId.value) : "";
      var selectedVariant = variants.find(function (variant) { return variant.id === selectedVariantId; }) ||
        variants.find(function (variant) {
          var original = product.variants.find(function (item) { return String(item.id) === variant.id; });
          return original && original.available;
        }) || variants[0];
      if (!selectedVariant) throw new Error("No product variant is available for the storefront estimate.");
      root.dataset.variants = JSON.stringify(variants);
      root.dataset.variantId = selectedVariant.id;
      root.dataset.variantPrice = selectedVariant.price;
      root.dataset.currency = String(cart.currency);
      void update(root);
    } catch (error) {
      console.warn("[Pikmora Perks] Automatic product estimate could not load the current variant.", error);
      root.hidden = true;
    }
  }

  function ensureProductPageWidget() {
    if (!/\/products\/[^/]+/.test(window.location.pathname)) return;
    var main = document.querySelector("#MainContent") || document.querySelector("main");
    if (!main || hasWidget(main, "PRODUCT")) return;

    var productInfo = main.querySelector(".product__info-container") ||
      main.querySelector("product-info") ||
      main.querySelector('[id^="MainProduct-"]');
    if (!productInfo) return;
    var productForm = productInfo.querySelector('form[action*="/cart/add"]');
    if (!productForm) return;

    var root = createWidgetRoot("PRODUCT", "pkw-auto-product-widget");
    if (!root) return;
    var purchaseControls = productForm.closest("product-form") ||
      productForm.closest(".product-form") || productForm;
    purchaseControls.insertAdjacentElement("afterend", root);
    void loadAutomaticProductData(root, productForm);
  }

  function ensureCartPageWidget() {
    if (!/(?:^|\/)cart\/?$/.test(window.location.pathname)) return;
    var main = document.querySelector("#MainContent") || document.querySelector("main");
    if (!main || hasWidget(main, "CART")) return;

    var target = main.querySelector("#main-cart-footer .cart__blocks") ||
      main.querySelector(".cart__footer-wrapper .cart__blocks") ||
      main.querySelector(".cart__blocks") ||
      main.querySelector("#main-cart-footer");
    if (!target) return;

    var root = createWidgetRoot("CART", "pkw-auto-cart-page-widget");
    if (!root) return;
    var totals = target.querySelector(".totals");
    var checkout = target.querySelector(".cart__ctas");
    var anchor = directChildContaining(target, totals) || directChildContaining(target, checkout);
    if (anchor) target.insertBefore(root, anchor);
    else target.insertBefore(root, target.firstChild);
  }

  function observeDrawerItems() {
    var items = document.getElementById("CartDrawer-CartItems");
    if (!items || items.dataset.pkwObserved === "true") return;
    items.dataset.pkwObserved = "true";
    new MutationObserver(function () {
      window.clearTimeout(drawerItemsRefreshTimer);
      drawerItemsRefreshTimer = window.setTimeout(function () {
        var root = document.getElementById("pkw-cart-drawer-widget");
        if (root) void update(root);
      }, 140);
    }).observe(items, { childList: true, subtree: true, characterData: true });
  }

  function ensureDrawerWidget() {
    var drawerFooter = document.querySelector("cart-drawer .drawer__footer");
    if (!drawerFooter) return;
    var drawerRoot = drawerFooter.querySelector('[data-pkw-widget][data-pkw-drawer-widget="true"]') ||
      document.getElementById("pkw-cart-drawer-widget");
    if (!drawerRoot) {
      drawerRoot = createWidgetRoot("CART", "pkw-cart-drawer-widget");
      if (!drawerRoot) return;
      drawerRoot.dataset.pkwDrawerWidget = "true";
    }

    var subtotal = drawerFooter.querySelector(".cart-drawer__footer");
    if (drawerRoot.parentElement !== drawerFooter) {
      if (subtotal) drawerFooter.insertBefore(drawerRoot, subtotal);
      else drawerFooter.appendChild(drawerRoot);
    }
    observeDrawerItems();
  }

  function init() {
    ensureProductPageWidget();
    ensureCartPageWidget();
    ensureDrawerWidget();
    document.querySelectorAll("[data-pkw-widget]").forEach(function (root) {
      if (root.dataset.initialized === "true") return;
      root.dataset.initialized = "true";
      void update(root);
    });
  }

  var cartTimer;
  function refreshCartWidgets() {
    window.clearTimeout(cartTimer);
    cartTimer = window.setTimeout(function () {
      document.querySelectorAll('[data-pkw-widget][data-placement="CART"]').forEach(function (root) { void update(root); });
    }, 120);
  }

  function refreshProductWidgets(target) {
    document.querySelectorAll('[data-pkw-widget][data-placement="PRODUCT"]').forEach(function (root) {
      if (target && target.matches && target.matches('form[action*="/cart/add"] [name="id"]')) {
        root.dataset.variantId = target.value;
      }
      void update(root);
    });
  }

  document.addEventListener("change", function (event) {
    var target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.matches('form[action*="/cart/add"] [name="id"], form[action*="/cart/add"] [name="quantity"]')) {
      refreshProductWidgets(target);
    }
  });
  document.addEventListener("input", function (event) {
    var target = event.target;
    if (target instanceof HTMLElement && target.matches('form[action*="/cart/add"] [name="quantity"]')) refreshProductWidgets(target);
  });
  document.addEventListener("shopify:product:select", function (event) {
    var variant = event.detail && event.detail.variant;
    if (variant && variant.id) {
      document.querySelectorAll('[data-pkw-widget][data-placement="PRODUCT"]').forEach(function (root) {
        root.dataset.variantId = String(variant.id);
      });
    }
    refreshProductWidgets(null);
  });
  ["shopify:cart:lines-update", "shopify:cart:discount-update", "shopify:cart:view", "shopify:cart:error"].forEach(function (eventName) {
    document.addEventListener(eventName, refreshCartWidgets);
  });
  var initTimer;
  function scheduleInit() {
    window.clearTimeout(initTimer);
    initTimer = window.setTimeout(init, 45);
  }

  document.addEventListener("shopify:section:load", scheduleInit);
  document.addEventListener("shopify:section:reorder", scheduleInit);
  new MutationObserver(scheduleInit).observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
