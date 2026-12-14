import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const STAGING_RENDER_SERVICE_ID = "srv-dc2k6dd9fdbs73fuf0d0";
const serviceId = process.env.RENDER_SERVICE_ID || "";
const commit = process.env.RENDER_GIT_COMMIT || "";

if (serviceId !== STAGING_RENDER_SERVICE_ID) {
  console.log("[build verification] Not the Pikmora staging service; staging asset check skipped.");
  process.exit(0);
}

if (!/^[a-f0-9]{40}$/i.test(commit)) {
  throw new Error(
    "[build verification] Missing or invalid RENDER_GIT_COMMIT. " +
      "Refusing to create a staging image without an identifiable frontend revision.",
  );
}

const clientAssetsDir = path.resolve("build/client/assets");
const serverBundlePath = path.resolve("build/server/index.js");
const verificationFile = path.resolve("build/client/pikmora-build-verification.json");

async function collectFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const result = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      result.push(...(await collectFiles(fullPath)));
    } else if (entry.isFile()) {
      result.push(fullPath);
    }
  }
  return result;
}

const clientFiles = await collectFiles(clientAssetsDir);
const javascriptFiles = clientFiles.filter((file) => /\.(?:m?js|cjs)$/i.test(file));
const clientAssetsContainingCommit = [];

for (const file of javascriptFiles) {
  const contents = await readFile(file, "utf8");
  if (contents.includes(commit)) {
    clientAssetsContainingCommit.push(path.relative(path.resolve("build/client"), file).split(path.sep).join("/"));
  }
}

if (clientAssetsContainingCommit.length === 0) {
  throw new Error(
    `[build verification] Frontend commit ${commit} was not found in any generated client JavaScript asset.`,
  );
}

const serverBundle = await readFile(serverBundlePath, "utf8");
const serverBundleContainsCommit = serverBundle.includes(commit);

if (!serverBundleContainsCommit) {
  throw new Error(
    `[build verification] Server bundle does not contain expected commit ${commit}.`,
  );
}

const verification = {
  app: "Pikmora Perks",
  serviceId,
  commit,
  verified: true,
  clientAssetsContainingCommit,
  serverBundleContainsCommit,
  verifiedAt: new Date().toISOString(),
};

await writeFile(verificationFile, JSON.stringify(verification, null, 2) + "\n", "utf8");
console.log(
  `[build verification] Verified ${commit} in ${clientAssetsContainingCommit.length} client JS asset(s) and the production server bundle.`,
);
