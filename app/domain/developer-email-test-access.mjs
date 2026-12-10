function normalizeDomain(value) {
  return String(value ?? "").trim().toLowerCase();
}

export function isDeveloperEmailTestAccess({
  shop,
  observedShopDomain,
  partnerDevelopment,
  allowedShops,
  appUrl,
}) {
  const requestedShop = normalizeDomain(shop);
  const verifiedShop = normalizeDomain(observedShopDomain);
  const allowed = Array.isArray(allowedShops)
    ? allowedShops.map(normalizeDomain).filter(Boolean)
    : [];

  let appHost = "";
  try {
    appHost = new URL(String(appUrl ?? "")).hostname.toLowerCase();
  } catch {
    return false;
  }

  return Boolean(
    requestedShop &&
    requestedShop === verifiedShop &&
    allowed.includes(requestedShop) &&
    partnerDevelopment === true &&
    appHost === "creditflow-staging-web.onrender.com"
  );
}
