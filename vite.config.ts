import { reactRouter } from "@react-router/dev/vite";
import { defineConfig, type UserConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

// Related: https://github.com/remix-run/remix/issues/2835#issuecomment-1144102176
// Replace the HOST env var with SHOPIFY_APP_URL so that it doesn't break the Vite server.
// The CLI will eventually stop passing in HOST,
// so we can remove this workaround after the next major release.
if (
  process.env.HOST &&
  (!process.env.SHOPIFY_APP_URL ||
    process.env.SHOPIFY_APP_URL === process.env.HOST)
) {
  process.env.SHOPIFY_APP_URL = process.env.HOST;
  delete process.env.HOST;
}

const host = new URL(process.env.SHOPIFY_APP_URL || "http://localhost")
  .hostname;

let hmrConfig;
if (host === "localhost") {
  hmrConfig = {
    protocol: "ws",
    host: "localhost",
    port: 64999,
    clientPort: 64999,
  };
} else {
  hmrConfig = {
    protocol: "wss",
    host: host,
    port: parseInt(process.env.FRONTEND_PORT!) || 8002,
    clientPort: 443,
  };
}

const STAGING_RENDER_SERVICE_ID = "srv-dc2k6dd9fdbs73fuf0d0";
const appBuildCommit = process.env.RENDER_GIT_COMMIT || process.env.GITHUB_SHA || "unknown";
const isStagingRenderBuild = process.env.RENDER_SERVICE_ID === STAGING_RENDER_SERVICE_ID;

if (isStagingRenderBuild && !/^[a-f0-9]{40}$/i.test(appBuildCommit)) {
  throw new Error(
    "Staging frontend build requires a 40-character RENDER_GIT_COMMIT. " +
      "Declare RENDER_GIT_COMMIT as a Docker ARG so Vite can embed the exact revision.",
  );
}

export default defineConfig({
  define: {
    __APP_BUILD_COMMIT__: JSON.stringify(appBuildCommit),
  },
  server: {
    allowedHosts: [host],
    cors: {
      preflightContinue: true,
    },
    port: Number(process.env.PORT || 3000),
    hmr: hmrConfig,
    fs: {
      // See https://vitejs.dev/config/server-options.html#server-fs-allow for more information
      allow: ["app", "node_modules"],
    },
  },
  plugins: [
    reactRouter(),
    tsconfigPaths(),
  ],
  build: {
    assetsInlineLimit: 0,
  },
  optimizeDeps: {
    include: ["@shopify/app-bridge-react"],
  },
}) satisfies UserConfig;
