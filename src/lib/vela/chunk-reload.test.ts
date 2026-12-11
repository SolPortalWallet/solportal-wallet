// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ChunkUpdateError,
  RELOAD_NEEDED_MESSAGE,
  RELOAD_WINDOW_MS,
  UPDATING_MESSAGE,
  chunkErrorText,
  getUpdateSnapshot,
  importFresh,
  isChunkLoadError,
  isCriticalInFlight,
  isNewerBuild,
  parseStamp,
  recoveryUrl,
  runCritical,
  shouldAutoReload,
} from "@/lib/vela/chunk-reload";

test("matches every browser's stale-chunk wording", () => {
  assert.ok(isChunkLoadError(new TypeError("Importing a module script failed.")));
  assert.ok(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x.app/assets/mainnet-incinerator-client-abc.js")));
  assert.ok(isChunkLoadError(new TypeError("error loading dynamically imported module: https://x.app/assets/a.js")));
  assert.ok(isChunkLoadError(new Error("Unable to preload CSS for /assets/index-1.css")));
  assert.ok(isChunkLoadError(Object.assign(new Error("Loading chunk 42 failed."), { name: "ChunkLoadError" })));
  assert.ok(isChunkLoadError("Importing a module script failed."));
  assert.ok(isChunkLoadError(new Error("wrapped", { cause: new TypeError("Importing a module script failed.") })));
  // Vite's vite:preloadError event carries the error as `payload`.
  assert.ok(isChunkLoadError({ payload: new Error("Failed to fetch dynamically imported module: /assets/x.js") }));
  assert.ok(isChunkLoadError(new ChunkUpdateError(true)));
});

test("ignores ordinary errors", () => {
  assert.ok(!isChunkLoadError(new Error("Not enough SOL for this amount plus the network fee.")));
  assert.ok(!isChunkLoadError(new Error("blockhash not found")));
  assert.ok(!isChunkLoadError(null));
  assert.ok(!isChunkLoadError(undefined));
  assert.ok(!isChunkLoadError(42));
  // iOS "Load failed" is a generic network error: only a chunk failure when import() threw it.
  assert.ok(!isChunkLoadError(new TypeError("Load failed")));
  assert.ok(isChunkLoadError(new TypeError("Load failed"), { fromImport: true }));
  assert.ok(!isChunkLoadError(new Error("Wallet locked. Unlock and try again."), { fromImport: true }));
});

test("friendly text only for stale-deploy errors", () => {
  assert.equal(chunkErrorText(new ChunkUpdateError(true)), UPDATING_MESSAGE);
  assert.equal(chunkErrorText(new ChunkUpdateError(false)), RELOAD_NEEDED_MESSAGE);
  assert.equal(chunkErrorText(new TypeError("Importing a module script failed.")), RELOAD_NEEDED_MESSAGE);
  assert.equal(chunkErrorText(new Error("Simulation failed")), null);
  assert.equal(UPDATING_MESSAGE, "SolPortal just updated. Reloading…");
});

test("loop guard: at most one automatic reload per 30 s", () => {
  const now = 1_700_000_000_000;
  assert.equal(RELOAD_WINDOW_MS, 30_000);
  assert.ok(shouldAutoReload(null, now));
  assert.ok(!shouldAutoReload(now, now));
  assert.ok(!shouldAutoReload(now - 5_000, now));
  assert.ok(!shouldAutoReload(now - 29_999, now));
  assert.ok(shouldAutoReload(now - 30_000, now));
  assert.ok(shouldAutoReload(now - 600_000, now));
  // A stamp from the future (clock change) doesn't lock reloads out forever.
  assert.ok(shouldAutoReload(now + 60_000, now));
  assert.ok(shouldAutoReload(Number.NaN, now));
});

test("stamp parsing tolerates junk and the old '1' flag", () => {
  assert.equal(parseStamp(null), null);
  assert.equal(parseStamp(""), null);
  assert.equal(parseStamp("abc"), null);
  assert.equal(parseStamp("1700000000000"), 1_700_000_000_000);
  // The previous guard stored "1": read as an ancient timestamp, so it never blocks a reload.
  assert.ok(shouldAutoReload(parseStamp("1"), 1_700_000_000_000));
});

test("new-deploy check compares real build ids only", () => {
  assert.ok(isNewerBuild("abc123", "def456"));
  assert.ok(!isNewerBuild("abc123", "abc123"));
  assert.ok(!isNewerBuild("dev", "def456"));
  assert.ok(!isNewerBuild("abc123", "dev"));
  assert.ok(!isNewerBuild("abc123", ""));
  assert.ok(!isNewerBuild("abc123", undefined));
  assert.ok(!isNewerBuild("abc123", 5));
});

test("runCritical marks an in-flight action and always clears it", async () => {
  assert.ok(!isCriticalInFlight());
  let seen = false;
  const out = await runCritical(async () => {
    seen = isCriticalInFlight() && getUpdateSnapshot().busy;
    return 7;
  });
  assert.equal(out, 7);
  assert.ok(seen);
  assert.ok(!isCriticalInFlight());
  await assert.rejects(runCritical(async () => Promise.reject(new Error("boom"))), /boom/);
  assert.ok(!isCriticalInFlight());
  assert.equal(getUpdateSnapshot().busy, false);
});

test("importFresh passes results and ordinary errors through (no window: never reloads)", async () => {
  assert.equal(await importFresh(async () => ({ v: 1 })).then((m) => m.v), 1);
  await assert.rejects(importFresh(() => Promise.reject(new Error("module threw"))), /module threw/);
  // Without a window there is nothing to reload; the original error surfaces.
  await assert.rejects(importFresh(() => Promise.reject(new TypeError("Importing a module script failed."))), /Importing a module script failed/);
});

test("handleChunkError: banner mid-send, no loop inside 30 s, else one reload", async () => {
  const { handleChunkError, RELOAD_KEY, isReloading } = await import("@/lib/vela/chunk-reload");
  const store = new Map<string, string>();
  let reloads = 0;
  const timers: Array<() => void> = [];
  const g = globalThis as Record<string, unknown>;
  g.window = {
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    location: { reload: () => void reloads++ },
    setTimeout: (fn: () => void) => timers.push(fn),
  };
  const stale = new TypeError("Importing a module script failed.");
  try {
    assert.equal(handleChunkError(new Error("other")), false);

    // 1. A send is signing/sending: never reload, show "Reload to continue".
    await runCritical(async () => {
      assert.equal(handleChunkError(stale), true);
    });
    assert.equal(reloads + timers.length, 0);
    assert.equal(getUpdateSnapshot().state, "required");

    // 2. Reloaded 5 s ago already: no second automatic reload (no loop).
    store.set(RELOAD_KEY, String(Date.now() - 5_000));
    assert.equal(handleChunkError(stale), true);
    assert.equal(timers.length, 0);

    // 3. Last reload long ago: one reload, stamp refreshed, importFresh says "Reloading…".
    store.set(RELOAD_KEY, String(Date.now() - 60_000));
    await assert.rejects(importFresh(() => Promise.reject(stale)), (e: unknown) => e instanceof ChunkUpdateError && e.message === UPDATING_MESSAGE);
    assert.equal(timers.length, 1);
    timers[0]!();
    assert.equal(reloads, 1);
    assert.ok(isReloading());
    assert.ok(Date.now() - Number(store.get(RELOAD_KEY)) < 1_000);

    // 4. Further failures while the reload is on its way don't schedule another.
    assert.equal(handleChunkError(stale), true);
    assert.equal(timers.length, 1);
  } finally {
    delete g.window;
  }
});

test("recovery URL busts the document cache and keeps the Telegram fragment byte for byte", () => {
  const hash = "#tgWebAppData=query_id%3DAA%26user%3D%257B%2522id%2522%253A1%257D%26start_param%3Dtonconnect-x__y%26hash%3Dabc&tgWebAppPlatform=ios";
  const out = recoveryUrl(`https://app.solportalwallet.com/${hash}`, 123);
  assert.equal(out, `https://app.solportalwallet.com/?sp-updated=123${hash}`);
  // Signed launch data stays in the fragment: never in the query the server sees.
  assert.ok(!out.slice(0, out.indexOf("#")).includes("tgWebAppData"));
  // Existing query segments are not re-encoded; an old stamp is replaced, not stacked.
  assert.equal(
    recoveryUrl("https://x.app/?tgWebAppStartParam=tonconnect-a__b-c&sp-updated=1&ref=a%2Fb#h", 9),
    "https://x.app/?tgWebAppStartParam=tonconnect-a__b-c&ref=a%2Fb&sp-updated=9#h",
  );
  assert.equal(recoveryUrl("https://x.app/xray", 9), "https://x.app/xray?sp-updated=9");
});

test("stale route chunks recover in the error screen; ordinary errors never auto-reload", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const err = read("../error-component.tsx");
  assert.match(err, /isChunkLoadError\(error\)/);
  assert.match(err, /if \(stale\) handleChunkError\(error\)/);
  assert.match(err, /onClick=\{reloadNow\}/);
  assert.match(err, /SolPortal just updated/);
  // Guard installed when the router is created, before any route chunk loads.
  assert.match(read("../../router.tsx"), /installChunkReloadGuard\(\);\n {2}\/\/ Server:/);
  // Documents never stored; API caching is a different handler.
  assert.match(read("../../server.ts"), /responseHeaders\.set\("Cache-Control", "no-store"\)/);
  const sw = read("../../../public/sw.js");
  assert.match(sw, /sp-v3/);
  assert.match(sw, /cache: "no-store"/);
  assert.match(sw, /if \(res\.ok\)/);
  assert.doesNotMatch(sw, /localStorage\.|indexedDB\./);
  // The reload path itself clears no storage at all.
  assert.doesNotMatch(read("./chunk-reload.ts"), /\.clear\(\)|removeItem|indexedDB|caches\.delete/);
});
