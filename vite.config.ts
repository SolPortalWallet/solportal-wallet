import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
// @ts-expect-error JS plugin alongside the TS vite config
import { grokPwaPlugin } from "./scripts/grok-pwa-plugin.mjs";
// @ts-expect-error JS plugin alongside the TS vite config
import { appEnvPlugin } from "./scripts/app-env-plugin.mjs";
import { isMigrationFile } from "./scripts/migration-plan.mjs";
import { securityVercelRoutes } from "./scripts/security-headers.mjs";
import { isKeystoreModule, KEYSTORE_CHUNK } from "./scripts/key-bundle.mjs";

/** The files `src/lib/db.ts` globs — same directory, same non-recursive scope. */
function hasGlobbedMigrations(root: string): boolean {
  try {
    return readdirSync(join(root, "migrations")).some(isMigrationFile);
  } catch {
    return false;
  }
}

/**
 * Finish PGLite bootstrap during dev-server setup (before traffic). Vite awaits
 * async `configureServer` hooks. Production: `src/lib/db` kicks `ensureDbReady`
 * on import.
 *
 * Vite awaiting the hook puts this on time-to-first-render, so an app with no
 * migrations — no schema to apply — skips it entirely rather than paying for a
 * PGLite instance it never queries.
 */
function pgliteBootstrapPlugin(): Plugin {
  return {
    name: "app-builder:pglite-bootstrap",
    apply: "serve",
    async configureServer(server) {
      if (!hasGlobbedMigrations(server.config.root)) return;
      try {
        const mod = (await server.ssrLoadModule("/src/lib/db.ts")) as {
          ensureDbReady?: () => Promise<void>;
        };
        if (typeof mod.ensureDbReady === "function") {
          await mod.ensureDbReady();
        }
      } catch (err) {
        console.error("[app-builder] DB bootstrap failed:", err);
        throw err;
      }
    },
  };
}

/** Server-only packages behind the X-ray share card (src/lib/vela/xray-og.server.ts). */
const OG_RENDERER_DEPS = ["@resvg/resvg-js", "satori"];

/**
 * Build identity, baked into both the client and the server bundles. The client compares its own
 * value with /api/version to notice a newer deploy ("Update available. Tap to reload").
 */
const BUILD_ID =
  process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID || `build-${Date.now().toString(36)}`;

// `0.0.0.0:8080` is the live-preview contract — don't change host/port.
// The dev server starts once `src/router.tsx` and `src/routes/` exist — see
// AGENTS.md § "First scaffold".
export default defineConfig(({ command, isPreview }) => ({
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
  },
  resolve: { tsconfigPaths: true },
  // Dev only: keep the X-ray share card renderer (server-only) out of the dep pre-bundler. The client scanner
  // crawls route files, so it reaches the /api/xray/og handler's imports too. @resvg/resvg-js loads a native .node
  // binary (the optimizer can't bundle it) and satori pulls in harfbuzzjs, which needs its own __dirname to find
  // hb.wasm. On the server, Node loads both straight from node_modules instead.
  optimizeDeps: { exclude: OG_RENDERER_DEPS },
  environments: {
    ssr: { optimizeDeps: { exclude: OG_RENDERER_DEPS } },
    // Audit M6: the keystore, vault, signer and keyring (plus the crypto packages only they use) build into their
    // own `keystore` chunk in the browser bundle. The app reaches it only through import() (scripts/key-bundle.test.mjs),
    // so it loads on its own, after startup. includeDependenciesRecursively is off so packages the rest of the app
    // shares (web3.js and its own @noble copies) stay where startup already loads them instead of being dragged in here.
    client: {
      build: {
        rolldownOptions: {
          output: {
            codeSplitting: {
              groups: [{ name: KEYSTORE_CHUNK, test: isKeystoreModule, priority: 100, includeDependenciesRecursively: false }],
            },
          },
        },
      },
    },
  },
  define: { __SP_BUILD_ID__: JSON.stringify(command === "build" ? BUILD_ID : "dev") },
  plugins: [
    pgliteBootstrapPlugin(),
    // Dev-only /__app-env, read by scripts/check-auth-invariant.mjs.
    appEnvPlugin(),
    // PWA head + ?install=1 tutorial page; runs before Start/Nitro.
    grokPwaPlugin(),
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview
      ? [
          nitro({
            preset: "vercel",
            // Auto-registers server/middleware/* (the PWA install page +
            // manifest + head-tag middleware). Nitro v3 defaults serverDir to
            // false, so removing this silently unwires /?install=1 on deploys.
            serverDir: "./server",
            // The X-ray share card (src/lib/vela/xray-og.server.ts) renders with satori, which shapes text with
            // harfbuzzjs: an Emscripten CJS build that loads hb.wasm from its own __dirname. Bundled into an ESM
            // chunk it throws "__dirname is not defined" at import and takes the whole server function down, so
            // ship it as an external package with every file (the trailing * = full trace, including hb.wasm).
            // @resvg/resvg-js is on Nitro's built-in native list and is traced automatically.
            traceDeps: ["harfbuzzjs*"],
            // /api/xray works inside an 8s budget (XRAY_BUDGET_MS); give its function headroom over the 10s
            // default for cold starts. Other routes keep the project default.
            // CSP, anti-framing and other security headers on every response, at the edge
            // (scripts/security-headers.mjs). Merged ahead of Nitro's own routes.
            // /api/cron/checkup (Weekly Checkup, vercel.json cron) stops starting scans after 45s
            // (CHECKUP_RUN_BUDGET_MS); 60s is within every plan's limit.
            // /api/ton-balance-history paces anonymous Toncenter calls past its ~1 rps tier and retries
            // 429s inside a 24s budget (TON_BALANCE_BUDGET_MS), so the 10s default would kill a funded
            // wallet's graph mid-retry; 30s gives the budget headroom. /api/ton-send state/USDT
            // reads and /api/dedust-quote pace the same way (a cold quote is 11 paced calls plus
            // bounded retries), so 10s would kill Trade review mid-quote; broadcast never retries.
            vercel: { functionRules: { "/api/xray": { maxDuration: 20 }, "/api/cron/checkup": { maxDuration: 60 }, "/api/ton-balance-history": { maxDuration: 30 }, "/api/survival-radar": { maxDuration: 30 }, "/api/ton-send": { maxDuration: 30 }, "/api/dedust-quote": { maxDuration: 30 }, "/api/stonfi-quote": { maxDuration: 30 }, "/api/ton-xray": { maxDuration: 30 } }, config: { version: 3, routes: securityVercelRoutes() } },
          }),
        ]
      : []),
    viteReact(),
  ],
}));
