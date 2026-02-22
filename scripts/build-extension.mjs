import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const outDir = resolve(root, "dist/extension");
const srcDir = resolve(root, "src/extension");
const isProduction = process.env.NODE_ENV === "production";

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await build({
  entryPoints: [resolve(srcDir, "popup.js")],
  outfile: resolve(outDir, "popup.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["safari16"],
  sourcemap: false,
  minify: isProduction
});

await build({
  entryPoints: [resolve(srcDir, "background.js")],
  outfile: resolve(outDir, "background.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["safari16"],
  sourcemap: false,
  minify: isProduction
});

await cp(resolve(srcDir, "popup.html"), resolve(outDir, "popup.html"));
await cp(resolve(srcDir, "manifest.json"), resolve(outDir, "manifest.json"));

console.log(`Built Safari extension files at dist/extension (minify=${isProduction})`);
