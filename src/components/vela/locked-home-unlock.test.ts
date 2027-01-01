// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Locked-Home unlock (Joe 2027-01-01): locked web Home unlocks in place with
// the shared MainnetUnlock (Face ID first, password fallback); a Locked
// balance row scrolls to that card instead of opening coin detail. Idle
// stays 30 minutes and keys stay memory-only — no session persistence.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const home = read("./mainnet-home.tsx");
const practice = read("./home.tsx");
const core = read("../../lib/vela/mainnet-core.ts");

describe("locked Home unlocks in place", () => {
  it("shows the shared unlock card only while locked with a vault, above the balance card", () => {
    assert.match(home, /const homeLocked = !net\.unlocked && Boolean\(net\.vault\)/);
    assert.match(home, /data-testid="home-unlock-card"/);
    assert.match(home, /<MainnetUnlock purpose="see your balances" \/>/);
    assert.ok(home.indexOf('data-testid="home-unlock-card"') < home.indexOf("<BalanceCard"), "unlock card sits above the balance card");
    assert.equal(home.match(/<MainnetUnlock/g)?.length, 1, "exactly one unlock card on Home");
  });

  it("Locked row tap scrolls to the unlock card, never coin detail", () => {
    assert.match(home, /if \(display\.amountText === "Locked" && homeLocked\) \{ scrollToUnlock\(\); return; \}/);
    assert.match(home, /prefers-reduced-motion/);
    assert.match(home, /tabIndex=\{-1\} data-testid="home-unlock-card"/);
    assert.doesNotMatch(home, /querySelector.*button/);
  });

  it("copy is honest and idle/keys are untouched", () => {
    assert.match(home, /Locks on reload and after 30 minutes without use\./);
    assert.match(core, /IDLE_LOCK_MIN = 30/);
    assert.doesNotMatch(home, /sessionStorage|localStorage\.setItem/);
  });

  it("Practice Home twin carries no mainnet unlock", () => {
    assert.doesNotMatch(practice, /MainnetUnlock|home-unlock-card/);
  });
});
