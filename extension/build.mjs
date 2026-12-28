// Builds the MV3 extension into extension/dist: popup + approval pages (ES modules),
// and the service worker, content script and MAIN-world inpage script as single
// self-contained IIFE files (content scripts cannot be ES modules).
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isKeystoreModule, KEYSTORE_CHUNK } from "../scripts/key-bundle.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(root, "dist");
const pkg = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));

/** @type {import("vite").InlineConfig} */
const shared = {
  configFile: false,
  root,
  logLevel: "warn",
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    global: "globalThis",
  },
  resolve: { alias: { "@": resolve(root, "../src") } },
};

await build({
  ...shared,
  publicDir: resolve(root, "public"),
  plugins: [react()],
  build: {
    outDir,
    emptyOutDir: true,
    target: "chrome111",
    minify: true,
    sourcemap: false,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: { popup: resolve(root, "popup.html"), approve: resolve(root, "approve.html") },
      // Audit M6: key code (only the popup's "Create" tab needs it, for a fresh recovery phrase) builds into its own
      // keystore chunk, so the approval window never loads it. Unlike the web app, the chunk keeps its dependencies
      // (web3.js's Keypair): the popup uses them only through the keystore, and leaving them in the popup chunk would
      // make the two chunks import each other. The service worker below is one IIFE file by necessity (MV3 workers
      // can't import() chunks), so its keys/vault/signer stay inline there.
      output: {
        codeSplitting: {
          groups: [{ name: KEYSTORE_CHUNK, test: isKeystoreModule, priority: 100 }],
        },
      },
    },
  },
});

for (const [name, entry] of [
  ["background", "src/background/index.ts"],
  ["content", "src/content/index.ts"],
  ["inpage", "src/inpage/index.ts"],
  ["xcoin", "src/content/x-coin.ts"],
]) {
  await build({
    ...shared,
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: false,
      target: "chrome111",
      minify: true,
      sourcemap: false,
      lib: { entry: resolve(root, entry), name: `solportal_${name}`, formats: ["iife"], fileName: () => `${name}.js` },
    },
  });
}

mkdirSync(outDir, { recursive: true });
copyFileSync(resolve(root, "manifest.json"), resolve(outDir, "manifest.json"));
console.log(`SolPortal extension v${pkg.version} built -> ${outDir}`);
