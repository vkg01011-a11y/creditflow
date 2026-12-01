import "@shopify/shopify-app-react-router/adapters/node";

import {
  ApiVersion,
  AppDistribution,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";

import { PostgreSQLSessionStorage } from "@shopify/shopify-app-session-storage-postgresql";

import { activateMerchant } from "./services/merchant.server";

const databaseUrl = process.env.DATABASE_URL;

// App proxy access is required by the storefront promotional widget blocks.
// Keep this mandatory even when an older Render SCOPES value is still set.
const scopes = [
  ...new Set([
    ...(process.env.SCOPES || "").split(",").map((scope) => scope.trim()).filter(Boolean),
    "write_app_proxy",
  ]),
];

if (!databaseUrl) {
  throw new Error("DATABASE_URL is not configured");
}

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",

  apiVersion: ApiVersion.October26,

  scopes,

  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",

  sessionStorage: new PostgreSQLSessionStorage(databaseUrl),

  distribution: AppDistribution.AppStore,

  future: {
    expiringOfflineAccessTokens: true,
  },

  hooks: {
    afterAuth: async ({ session }) => {
      await activateMerchant(session.shop);
    },
  },

  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? {
        customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN],
      }
    : {}),
});

export default shopify;

export const apiVersion = ApiVersion.October26;

export const addDocumentResponseHeaders =
  shopify.addDocumentResponseHeaders;

export const authenticate = shopify.authenticate;

export const unauthenticated = shopify.unauthenticated;

export const login = shopify.login;

export const registerWebhooks = shopify.registerWebhooks;

export const sessionStorage = shopify.sessionStorage;