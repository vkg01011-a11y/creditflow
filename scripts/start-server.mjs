import compression from "compression";
import express from "express";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequestHandler } from "@react-router/express";
import { formatAccessLog } from "./safe-access-log.mjs";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const buildPath = path.join(rootDirectory, "build", "server", "index.js");
const buildModule = await import(pathToFileURL(buildPath).href);
const serveConfig = {
  publicPath: "/",
  assetsBuildDirectory: path.join("..", "client"),
  ...buildModule.unstable_reactRouterServeConfig,
};
const assetsDirectory = path.resolve(path.dirname(buildPath), serveConfig.assetsBuildDirectory);
const app = express();

app.disable("x-powered-by");
// Render terminates TLS at its edge and forwards the request over HTTP.
// Trust that single proxy hop so React Router sees the public HTTPS origin
// when validating same-origin action submissions.
app.set("trust proxy", 1);
app.use(compression());
// Give every response a runtime commit marker. Keep fingerprinted build assets
// immutable, but force documents and non-fingerprinted responses to revalidate.
app.use((request, response, next) => {
  if (process.env.RENDER_SERVICE_ID === "srv-dc2k6dd9fdbs73fuf0d0") {
    response.setHeader("X-Pikmora-Build-Commit", process.env.RENDER_GIT_COMMIT || "unknown");
    if (!request.path.startsWith("/assets/")) {
      response.setHeader("Cache-Control", "no-store, max-age=0, must-revalidate");
      response.setHeader("Pragma", "no-cache");
    }
  }
  next();
});
app.use(path.posix.join(serveConfig.publicPath, "assets"), express.static(path.join(assetsDirectory, "assets"), {
  immutable: true,
  maxAge: "1y",
}));
app.use(serveConfig.publicPath, express.static(assetsDirectory));
app.use(express.static(path.join(rootDirectory, "public"), { maxAge: "1h" }));
app.use((request, response, next) => {
  const startedAt = process.hrtime.bigint();
  response.once("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    console.log(formatAccessLog({
      method: request.method,
      originalUrl: request.originalUrl,
      statusCode: response.statusCode,
      durationMs,
    }));
  });
  next();
});
app.all("*", createRequestHandler({ build: buildModule, mode: process.env.NODE_ENV }));

const configuredPort = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(configuredPort) || configuredPort < 1 || configuredPort > 65535) {
  throw new Error("PORT must be a valid TCP port.");
}

const server = process.env.HOST
  ? app.listen(configuredPort, process.env.HOST, () => console.log(`[Pikmora Perks] listening on port ${configuredPort}`))
  : app.listen(configuredPort, () => console.log(`[Pikmora Perks] listening on port ${configuredPort}`));

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    server.close((error) => {
      if (error) {
        console.error("Server shutdown failed.", error);
        process.exitCode = 1;
      }
    });
  });
}
