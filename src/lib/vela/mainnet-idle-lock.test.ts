// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Idle auto-lock (30 min): activity anywhere in the app resets the timer, true idle locks.
 * Regression: the pointerdown/keydown listener used to live in MainnetPage, which unmounts
 * on Telegram Home/Market/Assets/Swap and web Solana Home/Swap/Explore/Market — taps there
 * never reset the timer and the wallet locked mid-use. The listener now lives in watchIdle()
 * on window (capture, passive, throttled), so every tab/sheet shares it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { IDLE_LOCK_MIN, IDLE_LOCK_MS, MAINNET_TERMS_KEY } from "@/lib/vela/mainnet-core";

const MIN = 60_000;
let now = 1_800_000_000_000;
const realNow = Date.now;
Date.now = () => now;

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};

// Fake window/document capturing exactly what watchIdle registers.
type Handler = (event: { isTrusted: boolean }) => void;
const windowHandlers = new Map<string, Array<{ fn: Handler; opts?: unknown }>>();
const documentHandlers = new Map<string, Array<() => void>>();
const doc = {
  visibilityState: "visible" as string,
  addEventListener: (type: string, fn: () => void) => void documentHandlers.set(type, [...(documentHandlers.get(type) ?? []), fn]),
};
(globalThis as { window?: unknown }).window = {
  location: { hostname: "app.solportalwallet.com" },
  setInterval: () => 0,
  addEventListener: (type: string, fn: Handler, opts?: unknown) =>
    void windowHandlers.set(type, [...(windowHandlers.get(type) ?? []), { fn, opts }]),
};
(globalThis as { document?: unknown }).document = doc;

const m = await import("@/lib/vela/mainnet");
m.setAcked();

const fire = (type: string, isTrusted = true) => {
  for (const h of windowHandlers.get(type) ?? []) h.fn({ isTrusted });
};
const fireVisibility = () => {
  for (const fn of documentHandlers.get("visibilitychange") ?? []) fn();
};
const unlock = () => m.setSession(Keypair.generate());
const alive = () => m.getSession() !== null;

test("idle timeout is 30 minutes, one constant for code and copy", () => {
  assert.equal(IDLE_LOCK_MIN, 30);
  assert.equal(IDLE_LOCK_MS, 30 * MIN);
  assert.equal(m.IDLE_LOCK_MS, IDLE_LOCK_MS, "mainnet.ts re-export matches mainnet-core");
});

test("activity listener is app-wide (window capture), not owned by a tab page", () => {
  unlock();
  for (const type of ["pointerdown", "keydown"]) {
    const hs = windowHandlers.get(type) ?? [];
    assert.equal(hs.length, 1, `${type} registered once on window`);
    assert.deepEqual(hs[0].opts, { capture: true, passive: true }, `${type} capture+passive: sees taps no component can swallow, never blocks them`);
  }
  // Shared path proof: every surface renders under the same app root, and no tab page
  // owns its own activity listener any more (Telegram Home/Market/Assets/Swap and web
  // Solana Home/Swap/Assets/Explore/Market/More all bubble/capture through window).
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const app = read("../../components/vela/app.tsx");
  for (const view of ["HomeView", "ExploreView", "SwapView", "MarketView", "TelegramMarketView", "MoreView"]) {
    assert.match(app, new RegExp(`<${view}`), `${view} renders in the app root the window listener covers`);
  }
  const page = read("../../components/vela/mainnet-page.tsx");
  assert.doesNotMatch(page, /addEventListener\("pointerdown"/, "MainnetPage no longer owns the activity listener");
  // All user copy derives from the constant; no hard-coded minute count survives.
  for (const f of ["mainnet-page.tsx", "mainnet-ui.tsx", "mainnet-more.tsx"]) {
    const src = read(`../../components/vela/${f}`);
    assert.match(src, /IDLE_LOCK_MIN/, `${f} copy derives from IDLE_LOCK_MIN`);
    assert.doesNotMatch(src, /\b15 minutes\b/, `${f} has no stale 15-minute copy`);
  }
});

test("taps/keys reset the timer: active use past 30 min never locks", () => {
  unlock();
  const storedBefore = [...mem.entries()];
  // 29 min on Telegram Market / web Solana Home (MainnetPage unmounted), then a tap.
  now += 29 * MIN;
  fire("pointerdown");
  now += 29 * MIN;
  assert.equal(m.lockIfIdle(), false, "tap at 29 min pushed the lock out");
  assert.ok(alive());
  // Typing counts too (Swap amount, search, password fields while unlocked).
  fire("keydown");
  now += 29 * MIN;
  assert.equal(m.lockIfIdle(), false);
  assert.ok(alive());
  assert.deepEqual([...mem.entries()], storedBefore, "activity writes nothing to storage (no persisted session/tracking)");
});

test("true 30-minute idle locks, boundary exact", () => {
  unlock();
  now += IDLE_LOCK_MS;
  assert.equal(m.lockIfIdle(), false, "exactly 30 min is not yet idle-locked");
  assert.ok(alive());
  now += 1;
  assert.equal(m.lockIfIdle(), true, "30 min + 1ms with no use locks");
  assert.equal(alive(), false);
  assert.equal(m.securityState().appUnlocked, false);
});

test("brief hidden does not lock; long hidden locks on return", () => {
  unlock();
  doc.visibilityState = "hidden";
  now += 5 * MIN; // switched to another app briefly
  doc.visibilityState = "visible";
  fireVisibility();
  assert.ok(alive(), "5 min hidden: still unlocked on return");
  doc.visibilityState = "hidden";
  now += IDLE_LOCK_MS + MIN; // timers suspended while hidden; clock check on return catches it
  doc.visibilityState = "visible";
  fireVisibility();
  assert.equal(alive(), false, "hidden past the idle window: locked on return");
});

test("locked screen taps/keys never extend or resurrect a session", () => {
  unlock();
  m.lock(); // manual lock still immediate, recent activity or not
  assert.equal(alive(), false);
  now += 2_000; // past the activity throttle
  fire("pointerdown");
  fire("keydown");
  m.touch();
  now += IDLE_LOCK_MS + MIN;
  assert.equal(m.lockIfIdle(), false, "nothing to lock: locked touches created no session");
  assert.equal(alive(), false);
  // And a later real unlock starts its own full window from the unlock, not the locked taps.
  unlock();
  now += 29 * MIN;
  assert.equal(m.lockIfIdle(), false);
  assert.ok(alive());
  m.lock();
});

test("activity is throttled: a burst counts once, next second counts again", () => {
  unlock();
  const t0 = now;
  now += 500;
  fire("pointerdown"); // inside the 1s throttle window after unlock's own stamp? unlock does not stamp activity
  now += 500;
  fire("pointerdown"); // 500ms after the accepted tap: throttled away
  // Lock fires 30 min after the accepted tap (t0+500), not the throttled one (t0+1000).
  now = t0 + 500 + IDLE_LOCK_MS + 1;
  assert.equal(m.lockIfIdle(), true, "throttled tap did not move lastActive");
  assert.equal(alive(), false);
});

test("synthetic (untrusted) events never reset the timer or consume the throttle", () => {
  unlock();
  now += 29 * MIN;
  fire("pointerdown", false); // script-dispatched: isTrusted=false
  fire("keydown", false);
  fire("pointerdown"); // real tap at the same instant still counts (no throttle stamp eaten)
  now += 29 * MIN;
  assert.equal(m.lockIfIdle(), false, "real tap reset the timer");
  assert.ok(alive());
  fire("pointerdown", false);
  fire("keydown", false);
  now += 2 * MIN; // 31 min since the last real activity
  assert.equal(m.lockIfIdle(), true, "synthetic events did not keep the session alive");
  assert.equal(alive(), false);
});

test("activity never bypasses the Terms gate", () => {
  unlock();
  mem.delete(MAINNET_TERMS_KEY); // Terms bump / corrupt ack while unlocked
  now += 2_000;
  fire("pointerdown"); // a tap is activity, not consent
  assert.equal(m.getSession(), null, "unacked session locks despite fresh activity");
  m.setAcked();
});

test("cleanup: restore the real clock", () => {
  Date.now = realNow;
});
