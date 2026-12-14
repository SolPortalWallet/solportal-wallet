// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Explore browser/bridge security (2026-12-14): a page is decided before it loads.
 * Runtime plans, store transitions and list loading; the one source guard at the end is
 * for component wiring this suite cannot mount.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DAPPS } from "./dapps.ts";
import { DISCOVER_APPS } from "./discover.ts";
import { bridgeAllowedForUrl, bridgeMessageFromFrame, isListedBrowserOrigin, loadWebBlocklist, planExternalOpen } from "./browser-gate.ts";
import { assessDomain, checkDomainRisk, domainBlocksOnMainnet, localBlocklistRisk } from "../../../extension/src/shared/domain-risk.ts";
import { BLOCKLIST_SNAPSHOT } from "../../../extension/src/shared/blocklist-snapshot.ts";

const memory = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, String(value)),
    removeItem: (key: string) => memory.delete(key),
    clear: () => memory.clear(),
    key: (index: number) => [...memory.keys()][index] ?? null,
    get length() {
      return memory.size;
    },
  },
  configurable: true,
});
const { useVela } = await import("./store.ts");

describe("browser gate: listed origins are exact, everything else stops first", () => {
  it("normal: every Discover app and listed directory dApp opens direct over HTTPS with a bridge", () => {
    for (const app of DISCOVER_APPS) {
      const plan = planExternalOpen(app.url);
      assert.equal(plan.kind, "live", `${app.id} ${app.url}`);
      assert.equal(plan.kind === "live" && plan.bridge, true, app.id);
    }
    for (const dapp of DAPPS.filter((d) => d.listed)) {
      assert.equal(planExternalOpen(dapp.origin).kind, "live", dapp.id);
    }
    assert.equal(planExternalOpen("jup.ag").kind, "live", "a typed bare listed host");
    assert.equal(planExternalOpen("https://jup.ag/perps?x=1").kind, "live", "same origin, any path");
  });

  it("attack: a substring, subdomain, parent, port or http twin of a listed site is not listed", () => {
    for (const url of [
      "https://jup.ag.evil.example",
      "https://evil.example/jup.ag",
      "https://evil.example/?next=https://jup.ag",
      "https://station.jup.ag",
      "https://sub.save.finance",
      "https://save.finance:8443",
      "http://jup.ag",
      "http://save.finance",
      "https://jup-ag.example",
    ]) {
      assert.equal(isListedBrowserOrigin(url), false, url);
      assert.notEqual(planExternalOpen(url).kind, "live", url);
    }
  });

  it("unknown, trusted-but-unlisted and warning sites gate with the full host and risk", () => {
    const unknown = planExternalOpen("https://new-dapp.example/swap");
    assert.equal(unknown.kind, "gate");
    if (unknown.kind !== "gate") return;
    assert.equal(unknown.risk.host, "new-dapp.example");
    assert.equal(unknown.risk.level, "unknown");
    assert.deepEqual([unknown.canLoad, unknown.bridge], [true, true]);

    const trusted = planExternalOpen("https://station.jup.ag");
    assert.equal(trusted.kind === "gate" && trusted.risk.level, "trusted", "official is not the same as listed");

    const puny = planExternalOpen("https://xn--jupter-6va.ag");
    assert.equal(puny.kind === "gate" && puny.risk.level, "warning");
    assert.match(puny.kind === "gate" ? puny.risk.reasons.join(" ") : "", /punycode/);
    // A typed unicode host is normalized to its punycode form, so the gate shows that.
    const unicode = planExternalOpen("https://jupitér.example");
    assert.equal(unicode.kind, "gate");
    assert.match(unicode.kind === "gate" ? unicode.risk.host : "", /^xn--/);
  });

  it("attack: danger lookalikes and reported phishing never load and never get a bridge", () => {
    for (const url of ["https://raydiurn.io", "https://jup.ag.evil.example", "https://sol-rewards.gift", "https://claim.sol-rewards.gift/x", "https://phantom-wallet.app"]) {
      const plan = planExternalOpen(url);
      assert.equal(plan.kind, "gate", url);
      if (plan.kind !== "gate") continue;
      assert.deepEqual([plan.risk.level, plan.canLoad, plan.bridge], ["danger", false, false], url);
    }
    // The old drainer substring is gone: the words in a path claim nothing.
    const path = planExternalOpen("https://example.com/sol-rewards.gift");
    assert.equal(path.kind === "gate" && path.risk.host, "example.com");
  });

  it("attack: plain http never loads in the wallet, official domains included", () => {
    for (const url of ["http://jup.ag", "http://example.com/path", "http://raydium.io/swap/"]) {
      const plan = planExternalOpen(url);
      assert.equal(plan.kind, "gate", url);
      if (plan.kind !== "gate") continue;
      assert.deepEqual([plan.risk.insecure, plan.canLoad, plan.bridge], [true, false, false], url);
      assert.ok(domainBlocksOnMainnet(plan.risk), url);
    }
  });

  it("attack: credentials and bad schemes are rejected before any gate", () => {
    for (const url of [
      "https://jup.ag@evil.example",
      "https://user:pass@jup.ag",
      "https://user@jup.ag",
      "javascript:alert(1)",
      "data:text/html,hi",
      "file:///etc/passwd",
      "",
    ]) {
      assert.equal(planExternalOpen(url).kind, "reject", url);
    }
  });

  it("raw IPs and local hosts may be looked at after the gate, but get no wallet", () => {
    for (const url of ["https://8.8.8.8", "https://192.168.1.10", "https://localhost:3000", "https://app.local", "https://box.internal"]) {
      const plan = planExternalOpen(url);
      assert.equal(plan.kind, "gate", url);
      assert.equal(plan.kind === "gate" && plan.bridge, false, url);
      assert.equal(bridgeAllowedForUrl(url), false, url);
    }
    assert.equal(bridgeAllowedForUrl("https://jup.ag"), true);
    assert.equal(bridgeAllowedForUrl("http://jup.ag"), false);
    assert.equal(bridgeAllowedForUrl("https://raydiurn.io"), false);
  });
});

describe("browser gate: store transitions cannot be talked past the gate", () => {
  it("a typed unknown site gates, then loads only when the gate says so", () => {
    useVela.getState().openExternal("example.com");
    assert.deepEqual(
      [useVela.getState().browser?.stage, useVela.getState().browser?.bridge],
      ["gate", true],
    );
    useVela.getState().goLive();
    assert.equal(useVela.getState().browser?.stage, "live");
    useVela.getState().closeBrowser();
  });

  it("attack: goLive refuses danger and http whatever the screen showed", () => {
    for (const url of ["https://raydiurn.io", "http://jup.ag", "https://sol-rewards.gift"]) {
      useVela.getState().openExternal(url);
      assert.equal(useVela.getState().browser?.stage, "gate", url);
      useVela.getState().goLive();
      assert.equal(useVela.getState().browser?.stage, "gate", `${url} must stay gated`);
      useVela.getState().closeBrowser();
    }
  });

  it("a gate can turn the bridge off, never on", () => {
    useVela.getState().openExternal("https://example.com");
    useVela.getState().goLive(false);
    assert.deepEqual([useVela.getState().browser?.stage, useVela.getState().browser?.bridge], ["live", false]);
    useVela.getState().closeBrowser();
    useVela.getState().openExternal("https://8.8.8.8");
    useVela.getState().goLive(true);
    assert.equal(useVela.getState().browser?.bridge, false, "true cannot upgrade a no-bridge page");
    useVela.getState().closeBrowser();
  });

  it("the simulated drainer stays a sandbox demo; a listed dApp still opens live", () => {
    useVela.getState().openDapp("drainer", "live");
    assert.deepEqual([useVela.getState().browser?.stage, useVela.getState().browser?.bridge], ["gate", false]);
    useVela.getState().acceptGate();
    assert.equal(useVela.getState().browser?.stage, "site", "the sandbox preview still works");
    useVela.getState().goLive();
    assert.equal(useVela.getState().browser?.stage, "site", "the demo can never become the live site");
    useVela.getState().closeBrowser();

    useVela.getState().openDapp("jupiter");
    assert.deepEqual([useVela.getState().browser?.stage, useVela.getState().browser?.bridge], ["live", true]);
    useVela.getState().closeBrowser();
  });

  it("credentials never reach browser state", () => {
    useVela.getState().openExternal("https://jup.ag@evil.example");
    assert.equal(useVela.getState().browser, null);
    assert.match(useVela.getState().toast ?? "", /username or password/);
  });
});

describe("bridge: exact iframe, exact opening origin", () => {
  it("normal: the mounted frame on its opening origin counts", () => {
    assert.equal(bridgeMessageFromFrame({ frameOrigin: "https://jup.ag", eventOrigin: "https://jup.ag", sourceIsFrame: true }), true);
  });

  it("attack: a redirect, another window, or no eligible origin gets no wallet", () => {
    assert.equal(bridgeMessageFromFrame({ frameOrigin: "https://jup.ag", eventOrigin: "https://evil.example", sourceIsFrame: true }), false, "redirected frame");
    assert.equal(bridgeMessageFromFrame({ frameOrigin: "https://jup.ag", eventOrigin: "https://station.jup.ag", sourceIsFrame: true }), false, "sibling subdomain");
    assert.equal(bridgeMessageFromFrame({ frameOrigin: "https://jup.ag", eventOrigin: "http://jup.ag", sourceIsFrame: true }), false, "scheme downgrade");
    assert.equal(bridgeMessageFromFrame({ frameOrigin: "https://jup.ag", eventOrigin: "https://jup.ag", sourceIsFrame: false }), false, "another window");
    assert.equal(bridgeMessageFromFrame({ frameOrigin: null, eventOrigin: "https://jup.ag", sourceIsFrame: true }), false, "ineligible page");
  });
});

describe("web blocklist: the shipped snapshot is the floor", () => {
  it("an outage, an empty answer and a short download all keep the snapshot in force", async () => {
    assert.ok(BLOCKLIST_SNAPSHOT.length >= 1000, "the real snapshot, not an invented one");
    const listed = BLOCKLIST_SNAPSHOT.find((h) => assessDomain(`https://${h}`).level !== "danger") ?? BLOCKLIST_SNAPSHOT[0]!;
    for (const download of [
      async () => null,
      async () => [],
      async () => ["one-new-scam.example"],
      async () => {
        throw new Error("down");
      },
    ]) {
      const list = await loadWebBlocklist(download, async () => BLOCKLIST_SNAPSHOT);
      assert.ok(list.includes(listed));
      assert.equal((await checkDomainRisk(`https://${listed}`, localBlocklistRisk(async () => list))).level, "danger");
    }
    const fresh = await loadWebBlocklist(async () => ["one-new-scam.example"], async () => BLOCKLIST_SNAPSHOT);
    assert.ok(fresh.includes("one-new-scam.example"), "fresh hosts are added on top");
  });

  it("attack: no list at all is unavailable and blocks mainnet, listed sites included", async () => {
    const empty = await loadWebBlocklist(
      async () => null,
      async () => {
        throw new Error("chunk gone");
      },
    );
    assert.deepEqual(empty, []);
    for (const origin of ["https://example.com", "https://jup.ag"]) {
      const risk = await checkDomainRisk(origin, localBlocklistRisk(async () => empty));
      assert.equal(risk.blocklistUnavailable, true, origin);
      assert.ok(domainBlocksOnMainnet(risk), origin);
    }
  });

  it("normal: with the snapshot answering, a clean listed site is not blocked", async () => {
    const list = await loadWebBlocklist(async () => null, async () => BLOCKLIST_SNAPSHOT);
    const risk = await checkDomainRisk("https://jup.ag", localBlocklistRisk(async () => list));
    assert.equal(risk.blocklistUnavailable, undefined);
    assert.equal(domainBlocksOnMainnet(risk), false);
  });
});

describe("component wiring (source guard: this suite mounts no components)", () => {
  it("News opens the user's browser only, and the bridge mounts only for a gated-in page", () => {
    const news = readFileSync(new URL("../../components/vela/news-section.tsx", import.meta.url), "utf8");
    assert.match(news, /openSafeHttpUrl\(item\.url\)/);
    assert.doesNotMatch(news, /openExternal|MainnetBridgeHost/);
    const browser = readFileSync(new URL("../../components/vela/browser-view.tsx", import.meta.url), "utf8");
    assert.match(browser, /onMainnet && bridge \? <MainnetBridgeHost/);
    assert.match(browser, /checkDomainRisk\(originOf\(url\) \?\? url, localBlocklistRisk\(webBlocklist\)\)/, "the gate checks the blocklist before loading");
  });
});
