import { build } from "esbuild";

await build({
  entryPoints: ["scripts/pikmora-promotional-widgets.js"],
  outfile: "extensions/promotional-widgets-theme/assets/pikmora-promotional-widgets.js",
  bundle: true,
  format: "iife",
  minify: true,
  target: "es2020",
  legalComments: "none",
  banner: { js: "/* global BigInt */" },
});
