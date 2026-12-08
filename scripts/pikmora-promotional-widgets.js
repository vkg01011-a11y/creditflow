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

    var isThemePlacement = root.dataset.placement === "PRODUCT" || root.dataset.placement === "CART";
    var widget = payload.widgets[0];
    if (!widget || !widget.estimatedCredit || !widget.currencyCode) {
      root.hidden = true;
      return;
    }

    var amount = formatMoney(widget.estimatedCredit, widget.currencyCode);
    var style = String(widget.style || "INLINE").toLowerCase();
    var fontFamilies = {
      SYSTEM: "system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
      SERIF: "Georgia,'Times New Roman',serif",
      MONO: "'SFMono-Regular',Consolas,monospace"
    };
    var card = document.createElement("article");
    card.className = "pkw-card pkw-card--" + style;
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
    card.style.setProperty("--pkw-margin-left", boxAlignment === "right" ? "auto" : "0");
    card.style.setProperty("--pkw-margin-right", boxAlignment === "left" ? "auto" : "0");
    card.style.setProperty("--pkw-shadow", widget.boxShadow === "SOFT" ? "0 3px 12px rgba(20,35,28,.12)" : "none");

    if (widget.icon && widget.icon !== "NONE") {
      var icon = textElement("span", "pkw-icon", ({ SPARKLES: "✦", GIFT: "🎁", STAR: "★", HEART: "♥" })[widget.icon] || "✦");
      icon.setAttribute("aria-hidden", "true");
      card.appendChild(icon);
    }

    if (isThemePlacement) {
      var stripHeadline = String(widget.headline || "You can earn")
        .replace(/\s*(?:Shopify\s+)?Store Credit\b/gi, "")
        .replace(/\s{2,}/g, " ")
        .replace(/[.!:]+$/g, "")
        .trim();
      if (stripHeadline) card.appendChild(textElement("h3", "pkw-heading", stripHeadline));
      var stripAmount = textElement("strong", "pkw-amount", amount + " Store Credit");
      stripAmount.setAttribute("aria-label", "Estimated reward " + amount + " in Store Credit");
      card.appendChild(stripAmount);
      if (widget.supportingText) {
        card.appendChild(textElement("small", "pkw-supporting", widget.supportingText));
      }
    } else {
      if (widget.headline) card.appendChild(textElement("h3", "pkw-heading", widget.headline));
      var messageText = String(widget.message || "Complete this purchase to earn {{credit_amount}} in Shopify Store Credit.")
        .replace(/\{\{\s*credit_amount\s*\}\}/g, amount)
        .replace(/\{\{\s*reward_rate\s*\}\}/g, widget.rewardRate ? widget.rewardRate + "%" : "");
      card.appendChild(textElement("p", "pkw-message", messageText));
      if (widget.supportingText) card.appendChild(textElement("small", "pkw-supporting", widget.supportingText));
      var reward = textElement("strong", "pkw-amount", amount + " Store Credit");
      reward.setAttribute("aria-label", "Estimated reward " + amount + " in Store Credit");
      card.appendChild(reward);
    }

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
    } catch (_) {
      if (root.dataset.requestNumber === String(requestNumber)) {
        root.replaceChildren();
        root.hidden = true;
      }
    }
  }

  function init() {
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
  document.addEventListener("shopify:section:load", init);
  document.addEventListener("shopify:section:reorder", init);
  new MutationObserver(init).observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
