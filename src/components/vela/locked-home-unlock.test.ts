// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Full lock screen (Joe 2027-01-02): locked web Home is a dedicated unlock
// screen — no balance card, asset rows, banners or backup prompt rendered
// under/behind it, nothing to scroll to. The shared MainnetUnlock (Face ID
// first, password fallback, Terms gate, recovery) is the only content, and
// the balance hooks never mount while locked, so no amounts are fetched or
// sitting in the DOM. Idle stays 30 minutes and keys stay memory-only.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const home = read("./mainnet-home.tsx");
const practice = read("./home.tsx");
const core = read("../../lib/vela/mainnet-core.ts");

describe("locked Home is a full unlock screen", () => {
  it("locked branch returns the unlock screen before any Home content or balance hook mounts", () => {
    assert.match(home, /const homeLocked = !net\.unlocked && Boolean\(net\.vault\)/);
    assert.match(home, /if \(homeLocked\) return <LockedHomeScreen \/>/);
    assert.match(home, /data-testid="home-unlock-screen"/);
    assert.match(home, /<MainnetUnlock purpose="see your balances" \/>/);
    assert.equal(home.match(/<MainnetUnlock/g)?.length, 1, "exactly one unlock on Home");
    const lockedAt = home.indexOf("function LockedHomeScreen");
    const bodyAt = home.indexOf("function UnlockedMainnetHome");
    assert.ok(lockedAt > -1 && bodyAt > lockedAt, "locked screen precedes unlocked body");
    const lockedScreen = home.slice(lockedAt, bodyAt);
    assert.doesNotMatch(lockedScreen, /BalanceCard|AssetRow|HomeBanners|BackupReminder|useMainnetHoldings|useOtherChainBalances|fetchBronzeStatus/);
    assert.ok(home.indexOf("useMainnetHoldings(address)") > bodyAt, "holdings hook only in unlocked body");
  });

  it("unlock screen fills the shell height so there is nothing to scroll to", () => {
    assert.match(home, /flex min-h-full flex-col/);
    assert.doesNotMatch(home, /scrollToUnlock|home-unlock-card/);
  });

  it("focus lands on the screen itself, never the show-password eye", () => {
    assert.match(home, /tabIndex=\{-1\} role="region" aria-label="Wallet locked" data-testid="home-unlock-screen"/);
    assert.doesNotMatch(home, /querySelector.*button/);
  });

  it("copy is honest and idle/keys are untouched", () => {
    assert.match(home, /Locks on reload and after 30 minutes without use\./);
    assert.match(core, /IDLE_LOCK_MIN = 30/);
    assert.doesNotMatch(home, /sessionStorage|localStorage\.setItem/);
  });

  it("Practice Home twin carries no mainnet unlock", () => {
    assert.doesNotMatch(practice, /MainnetUnlock|home-unlock-screen/);
  });
});
