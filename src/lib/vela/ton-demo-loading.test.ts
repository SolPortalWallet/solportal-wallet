// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Regression: 2026-12-11 iPhone, demo stuck on "Loading the TON Connect SDK…" with an empty log. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TON_DEMO_CONNECT_ID, TON_DEMO_STUCK_ID, TON_DEMO_WATCHDOG_JS, TON_DEMO_WATCHDOG_MS, withTonDemoTimeout } from "./ton-demo-loading.ts";

const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("demo loading never hangs silently", () => {
  it("the SDK is static in the route chunk: no dynamic import() that can never settle", () => {
    const view = read("src/components/vela/ton-connect-demo-view.tsx");
    assert.match(view, /import \{ CHAIN, TonConnect, type Wallet \} from "@tonconnect\/sdk";/);
    assert.doesNotMatch(view, /import\("@tonconnect\/sdk"\)/);
    assert.doesNotMatch(view, /if \(!live \|\| connectorRef\.current\) return;/, "no silent early return");
    assert.match(view, /data-state=\{ready \? "ready" : loadError \? "error" : "loading"\}/);
    assert.match(view, /Try again/);
    assert.match(view, new RegExp(`id=\\{TON_DEMO_STUCK_ID\\} hidden`));
  });

  it("the watchdog is inline on the route, needs no React, and only reveals the stuck note", () => {
    assert.match(read("src/routes/ton-connect-demo.tsx"), /scripts: \[\{ children: TON_DEMO_WATCHDOG_JS \}\]/);
    assert.ok(TON_DEMO_WATCHDOG_JS.includes(TON_DEMO_CONNECT_ID) && TON_DEMO_WATCHDOG_JS.includes(TON_DEMO_STUCK_ID));
    assert.ok(TON_DEMO_WATCHDOG_JS.includes(String(TON_DEMO_WATCHDOG_MS)));
    assert.doesNotMatch(TON_DEMO_WATCHDOG_JS, /fetch|XMLHttpRequest|location\.reload|localStorage/);
    // It really works against a still-loading page, and leaves a ready page alone.
    for (const [state, hidden] of [["loading", false], ["ready", true], ["error", true]] as const) {
      const stuck = { hidden: true };
      const timers: (() => void)[] = [];
      const run = new Function("document", "setTimeout", TON_DEMO_WATCHDOG_JS);
      run(
        { getElementById: (id: string) => (id === TON_DEMO_STUCK_ID ? stuck : { getAttribute: () => state }) },
        (fn: () => void) => timers.push(fn),
      );
      timers.forEach((fn) => fn());
      assert.equal(stuck.hidden, hidden, state);
    }
  });

  it("a hung promise times out with a plain message; a settled one passes through", async () => {
    await assert.rejects(withTonDemoTimeout(new Promise(() => {}), 20, "Session restore"), /Session restore timed out/);
    assert.equal(await withTonDemoTimeout(Promise.resolve(7), 1_000, "x"), 7);
    await assert.rejects(withTonDemoTimeout(Promise.reject(new Error("boom")), 1_000, "x"), /boom/);
  });
});
