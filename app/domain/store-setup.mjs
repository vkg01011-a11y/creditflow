const VALID_PLACEMENTS = new Set(["PRODUCT", "CART", "CHECKOUT"]);

function enabledPlacementsFromRows(rows) {
  const enabled = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row?.enabled || !Array.isArray(row.placements)) continue;
    for (const placement of row.placements) {
      if (VALID_PLACEMENTS.has(placement)) enabled.add(placement);
    }
  }
  return [...enabled];
}

/**
 * An in-app widget toggle is not proof that a merchant added the app block.
 * The extension must be reported active by Shopify for every enabled placement.
 */
export function getStorefrontWidgetStatus(rows, extensions, {
  shopifyPlus = null,
  verified = false,
  checking = false,
} = {}) {
  const enabledPlacements = enabledPlacementsFromRows(rows);
  if (enabledPlacements.length === 0) {
    return {
      status: "DISABLED",
      label: "Disabled",
      completed: false,
      enabledPlacements,
      description: "Widget placements are disabled in Pikmora Perks.",
    };
  }

  if (checking) {
    return {
      status: "CHECKING",
      label: "Checking…",
      completed: false,
      enabledPlacements,
      description: "Checking installed Shopify app blocks and checkout extensions.",
    };
  }

  if (!verified || !Array.isArray(extensions)) {
    return {
      status: "SETUP_REQUIRED",
      label: "Setup required",
      completed: false,
      enabledPlacements,
      description: "Shopify app-block placement could not be verified. Open Widgets to check the installed blocks.",
    };
  }

  const themeExtension = extensions.find((item) => item?.type === "theme_app_extension");
  const checkoutExtension = extensions.find((item) =>
    item?.type === "ui_extension" && item?.handle === "pikmora-perks-checkout",
  );

  const placementReady = {
    PRODUCT: Boolean(themeExtension?.activations?.some((activation) =>
      activation?.handle === "product-reward" && activation?.status === "active",
    )),
    CART: Boolean(themeExtension?.activations?.some((activation) =>
      activation?.handle === "cart-reward" && activation?.status === "active",
    )),
    CHECKOUT: shopifyPlus === true && Boolean(checkoutExtension?.activations?.some((activation) =>
      activation?.target === "purchase.checkout.block.render",
    )),
  };

  const allEnabledPlacementsReady = enabledPlacements.every((placement) => placementReady[placement]);
  if (!allEnabledPlacementsReady) {
    return {
      status: "SETUP_REQUIRED",
      label: "Setup required",
      completed: false,
      enabledPlacements,
      description: enabledPlacements.includes("CHECKOUT") && shopifyPlus === false
        ? "Checkout placement requires a Shopify-supported plan. Product and cart app blocks can still be placed in your theme."
        : "Add and activate each enabled reward block in Shopify's Theme Editor or Checkout Editor.",
    };
  }

  const checkoutOnly = enabledPlacements.length === 1 && enabledPlacements[0] === "CHECKOUT";
  return {
    status: "ADDED",
    label: checkoutOnly ? "Enabled in checkout" : "Added to theme",
    completed: true,
    enabledPlacements,
    description: checkoutOnly
      ? "The checkout reward extension is active in Shopify."
      : "All enabled product and cart reward blocks are active in your Shopify theme.",
  };
}
