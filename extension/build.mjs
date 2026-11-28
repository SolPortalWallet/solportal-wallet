// Builds the MV3 extension into extension/dist: popup + approval pages (ES modules),
// and the service worker, content script and MAIN-world inpage script as single
// self-contained IIFE files (content scripts cannot be ES modules).
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
    },
  },
});

for (const [name, entry] of [
  ["background", "src/background/index.ts"],
  ["content", "src/content/index.ts"],
  ["inpage", "src/inpage/index.ts"],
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
