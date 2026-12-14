import test, { after } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const cacheDirectory = path.resolve("node_modules/.cache/creditflow-tests");
await mkdir(cacheDirectory, { recursive: true });
const serviceBundle = path.join(cacheDirectory, `email-suppression-${process.pid}.mjs`);
await build({
  entryPoints: [path.resolve("app/services/email-suppression.server.ts")],
  outfile: serviceBundle,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
});
const { deleteCustomerEmailSuppressions } = await import(pathToFileURL(serviceBundle).href);

test("customer redaction deletes suppression hashes scoped to that shop and customer", async () => {
  const calls = [];
  const tx = { emailSuppression: { deleteMany: async (query) => {
    calls.push(query);
    return { count: 1 };
  } } };

  const result = await deleteCustomerEmailSuppressions(
    tx,
    "privacy-redaction.myshopify.com",
    "gid://shopify/Customer/42",
  );

  assert.deepEqual(calls, [{ where: {
    shop: "privacy-redaction.myshopify.com",
    customerGid: "gid://shopify/Customer/42",
  } }]);
  assert.deepEqual(result, { count: 1 });
});

after(async () => {
  await rm(serviceBundle, { force: true });
});
