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
import { bridgeAllowedForUrl, FRAMED_PAGE_WARNING, openedHostLabel, bridgeMessageFromFrame, isListedBrowserOrigin, LISTED_BROWSER_ORIGINS, liveLoadAllowed, loadWebBlocklist, planExternalOpen, selfSiteForUrl } from "./browser-gate.ts";
import { EXPLORE_DAPPS, PERP_VENUES } from "./explore-dapps.ts";
import { BRANDS, assessDomain, checkDomainRisk, domainBlocksOnMainnet, localBlocklistRisk, registrableDomain } from "../../../extension/src/shared/domain-risk.ts";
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

    const unlisted = planExternalOpen("https://station.jup.ag");
    assert.equal(unlisted.kind === "gate" && unlisted.risk.level, "warning", "on the official domain is not the same as a listed trusted origin");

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

describe("browser gate: SolPortal itself is self, never an iframe or a bridge (2026-12-16)", () => {
  it("exact app and marketing origins are self with no bridge and no live load", () => {
    const app = planExternalOpen("https://app.solportalwallet.com");
    assert.deepEqual([app.kind, app.kind === "self" && app.bridge, app.kind === "self" && app.self.site], ["self", false, "app"]);
    const site = planExternalOpen("https://solportalwallet.com/terms");
    assert.deepEqual([site.kind, site.kind === "self" && site.self.site, site.kind === "self" && site.self.internalPath], ["self", "marketing", null]);
    assert.equal(planExternalOpen("app.solportalwallet.com/xray").kind, "self", "typed bare own host");
    for (const u of ["https://app.solportalwallet.com", "https://solportalwallet.com"]) {
      assert.deepEqual([bridgeAllowedForUrl(u), liveLoadAllowed(u)], [false, false], u);
    }
  });

  it("honest normalization: uppercase host and default :443 ARE the exact origin", () => {
    for (const u of ["https://APP.SOLPORTALWALLET.COM/xray", "https://app.solportalwallet.com:443/xray", "https://SolPortalWallet.com"]) {
      assert.equal(planExternalOpen(u).kind, "self", u);
    }
    assert.equal(selfSiteForUrl("https://APP.SOLPORTALWALLET.COM/xray")?.url, "https://app.solportalwallet.com/xray");
  });

  it("attack: trailing dot, other ports, http, subdomains, vercel and lookalikes are not self", () => {
    for (const u of [
      "https://app.solportalwallet.com./",
      "https://solportalwallet.com./",
      "https://app.solportalwallet.com:8443/",
      "https://solportalwallet.com:8443/",
      "http://app.solportalwallet.com",
      "http://solportalwallet.com",
      "https://www.solportalwallet.com",
      "https://evil-app.solportalwallet.com",
      "https://xn--pp-2na.solportalwallet.com",
      "https://app.solportalwallet.com.evil.example",
      "https://evil.example/app.solportalwallet.com",
      "https://solportalwallet.co",
      "https://solporta1wallet.com",
      "https://solportal-wallet.vercel.app",
    ]) {
      assert.equal(selfSiteForUrl(u), null, u);
      assert.equal(planExternalOpen(u).kind, "gate", `${u} keeps the ordinary gate`);
    }
    // http own host still cannot load inside; credentials are rejected before any plan.
    const http = planExternalOpen("http://app.solportalwallet.com");
    assert.deepEqual(http.kind === "gate" ? [http.canLoad, http.bridge] : [], [false, false]);
    assert.equal(planExternalOpen("https://user@app.solportalwallet.com/").kind, "reject");
    assert.equal(selfSiteForUrl("https://user@app.solportalwallet.com/"), null);
    const co = planExternalOpen("https://solportalwallet.co");
    assert.equal(co.kind === "gate" && co.risk.level, "danger", "the exact domain label on another TLD is danger");
  });

  it("internal route only for a validated same-origin app path", () => {
    assert.equal(selfSiteForUrl("https://app.solportalwallet.com/xray?a=1#h")?.internalPath, "/xray?a=1#h");
    assert.equal(selfSiteForUrl("https://app.solportalwallet.com")?.internalPath, "/");
    // Protocol-relative and backslash-folded paths are self, but get no in-app route.
    for (const u of ["https://app.solportalwallet.com//evil.example/x", "https://app.solportalwallet.com/\\evil.example"]) {
      const self = selfSiteForUrl(u);
      assert.deepEqual([self?.site, self?.internalPath], ["app", null], u);
    }
    assert.equal(selfSiteForUrl("https://solportalwallet.com/terms")?.internalPath, null, "marketing opens top-level");
  });

  it("listed and danger behavior is unchanged; the store cannot talk self live or into a sandbox", () => {
    assert.equal(planExternalOpen("https://jup.ag").kind, "live");
    const danger = planExternalOpen("https://sol-rewards.gift");
    assert.deepEqual(danger.kind === "gate" ? [danger.risk.level, danger.canLoad] : [], ["danger", false]);
    useVela.getState().openExternal("https://app.solportalwallet.com/xray");
    assert.deepEqual([useVela.getState().browser?.stage, useVela.getState().browser?.bridge], ["self", false]);
    useVela.getState().goLive();
    assert.equal(useVela.getState().browser?.stage, "self", "goLive refuses self");
    useVela.getState().acceptGate();
    assert.equal(useVela.getState().browser?.stage, "self", "no sandbox preview of home");
    useVela.getState().closeBrowser();
  });

  it("wiring (source guard): self screen has no iframe/bridge, trusted copy is not 'listed addresses', headers untouched", () => {
    const view = readFileSync(new URL("../../components/vela/browser-view.tsx", import.meta.url), "utf8");
    const self = view.slice(view.indexOf("function SelfSiteView"), view.indexOf("function ExternalGate"));
    assert.match(self, /already in SolPortal/);
    assert.doesNotMatch(self, /<iframe|MainnetBridgeHost/);
    assert.match(self, /openSafeHttpUrl\(self\.url\)/, "marketing opens top-level");
    assert.doesNotMatch(view, /listed addresses/);
    assert.match(view, /a listed dApp in SolPortal/);
  });
});

describe("security doors: the shared trusted list covers every listed brand origin", () => {
  it("every listed browser origin is not danger; every brand origin in any catalog is explicitly trusted", () => {
    for (const origin of LISTED_BROWSER_ORIGINS) {
      assert.notEqual(assessDomain(origin).level, "danger", origin);
    }
    const catalog = [
      ...LISTED_BROWSER_ORIGINS,
      ...EXPLORE_DAPPS.map((d) => new URL(d.url).origin),
      ...PERP_VENUES.map((d) => new URL(d.url).origin),
    ];
    let checked = 0;
    for (const origin of new Set(catalog)) {
      const reg = registrableDomain(new URL(origin).hostname);
      const brand = BRANDS.find((b) => b.domains.includes(reg));
      if (!brand) continue;
      checked++;
      assert.ok(brand.origins.includes(origin), `${origin} must be on the shared ${brand.name} list`);
      assert.equal(assessDomain(origin).level, "trusted", origin);
    }
    assert.ok(checked >= 15, `only ${checked} brand origins checked`);
    // The real listed subdomains a naive subdomain ban would have broken.
    for (const o of ["https://app.drift.trade", "https://app.kamino.finance", "https://app.meteora.ag", "https://play.staratlas.com", "https://www.tensor.trade", "https://app.marginfi.com", "https://app.sanctum.so", "https://stake.solblaze.org"]) {
      assert.equal(assessDomain(o).level, "trusted", o);
    }
  });
});

describe("framed-page chrome: opened, never current, never a lock (audit A-M1)", () => {
  it("labels only the host SolPortal opened, port included, path and query dropped", () => {
    assert.equal(openedHostLabel("https://jup.ag/swap?x=1#y"), "Opened: jup.ag");
    assert.equal(openedHostLabel("https://app.example.com:8443/"), "Opened: app.example.com:8443");
    assert.equal(openedHostLabel("https://JUP.AG/"), "Opened: jup.ag");
    assert.equal(openedHostLabel("not a url"), "Opened: not a url", "unparseable stays labelled, never bare");
  });

  it("the warning says pages move and never to type the recovery phrase", () => {
    assert.equal(FRAMED_PAGE_WARNING, "Pages can move after opening. Never type your recovery phrase here.");
  });

  it("wiring (source guard): live chrome has no lock, load ticks reassert nothing, bridge/sandbox untouched", () => {
    const view = readFileSync(new URL("../../components/vela/browser-view.tsx", import.meta.url), "utf8");
    const live = view.slice(view.indexOf("function LiveBrowser"));
    assert.doesNotMatch(live, /<Lock/, "no lock trust claim for framed content");
    assert.match(live, /\{openedHostLabel\(url\)\}/);
    assert.match(live, /\{FRAMED_PAGE_WARNING\}/);
    // The label derives from the opened URL prop only: no host state a load tick could refresh.
    assert.doesNotMatch(live, /setHost|setCurrent|contentWindow\.location|contentDocument/);
    const onLoad = live.slice(live.indexOf("onLoad="), live.indexOf("sandbox="));
    assert.match(onLoad, /setLoaded\(true\)/);
    assert.doesNotMatch(onLoad, /host|url|Label/, "a load tick proves nothing about where the page is");
    assert.match(live, /sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"/);
    assert.match(live, /onMainnet && bridge \? <MainnetBridgeHost/, "exact-origin bridge mounting unchanged");
    // Listed is not a safety promise in the gate/sandbox header either; home keeps its own icon.
    const header = view.slice(0, view.indexOf("function DappGate"));
    assert.doesNotMatch(header, /<Lock/);
  });
});
