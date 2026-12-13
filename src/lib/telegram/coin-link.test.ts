// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { coinDeepLink, coinLinkIdFromSignedStartParam, coinLinkOpening, coinLinkStep } from "./coin-link.ts";
import { telegramMarketCoins, tradableJettonIdForCoin } from "./market.ts";
import { TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";
import { refFromStartParam } from "@/lib/vela/xchain";
import { PARTNER_REF_KEY, capturePartnerRef, readPartnerRef, refFromLocation } from "@/lib/vela/partner-ref";
import { tonConnectLaunchFromSignedStartParam } from "@/lib/vela/ton-connect";
import type { MarketCoin } from "@/lib/vela/market-coins";

function coin(over: Partial<MarketCoin>): MarketCoin {
  return {
    id: "ton:x", network: "ton", address: "EQx", symbol: "X", name: "X token", image: null, decimals: 9,
    verified: false, priceUsd: 1, change1hPct: null, change24hPct: 2, volume1hUsd: null, volume24hUsd: 10,
    marketCapUsd: null, txns1h: null, txns24h: 5, xchainTarget: null, native: false, rank: 1, ...over,
  };
}
const store = () => {
  const mem = new Map<string, string>();
  return { mem, getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
};

describe("partner coin links", () => {
  it("round-trips every pinned id, derived from the table", () => {
    assert.ok(TRADABLE_JETTONS.length >= 8);
    for (const e of TRADABLE_JETTONS) {
      assert.equal(coinDeepLink(e.id), `https://t.me/SolPortalWalletbot?startapp=coin_${e.id}`);
      assert.equal(coinLinkIdFromSignedStartParam(`coin_${e.id}`), e.id);
    }
  });

  it("refuses everything but the exact signed value", () => {
    const fish = TRADABLE_JETTONS.find((e) => e.id === "fish")!;
    for (const v of [
      "coin_unknown", "coin_FISH", "COIN_fish", "Coin_fish", "coin-fish", " coin_fish", "coin_fish ",
      "coin_fish_10", "coin_fish_buy", "coin_fish_sell", "coin_fish-ref_partner", "coin_fish_ref",
      fish.master, `coin_${fish.master}`, "ref_coin_fish", "coin_coin_fish", "tonconnect-abc",
      "", "coin_", "coin_fish%00", "coin%5Ffish", "coin_fiѕh", "coin_fish\n", "x".repeat(4096),
      null, undefined, 7, {}, ["coin_fish"], true,
    ]) assert.equal(coinLinkIdFromSignedStartParam(v), null, String(v));
    // Namespaces never cross.
    assert.equal(tonConnectLaunchFromSignedStartParam("coin_fish"), null);
  });

  it("coin and TON Connect namespaces are never partner refs", () => {
    for (const v of ["coin_fish", "coin_unknown", "COIN_fish", "Coin_Unknown", "ref_coin_fish", "tonconnect-abc", "TONCONNECT-abc", "ref_tonconnect-abc"])
      assert.equal(refFromStartParam(v), null, v);
    assert.equal(refFromLocation({ search: "?ref=coin_fish", hash: "" }), null);
    assert.equal(refFromLocation({ search: "", hash: "#tgWebAppStartParam=coin_fish" }), null);
    // Ordinary partners unchanged, first touch included.
    assert.equal(refFromStartParam("ref_Guild"), "guild");
    assert.deepEqual(refFromLocation({ search: "?ref=KOL1", hash: "" }), { code: "kol1", source: "url" });
    const s = store();
    assert.equal(capturePartnerRef({ search: "", hash: "#tgWebAppStartParam=coin_fish" }, s, 1), null);
    assert.equal(s.mem.size, 0, "a coin link writes no storage");
    assert.equal(capturePartnerRef({ search: "?ref=first", hash: "" }, s, 2), "first");
    assert.equal(capturePartnerRef({ search: "?ref=second", hash: "" }, s, 3), "first");
    // A reserved value stored before coin links never poisons the slot.
    const old = store();
    old.mem.set(PARTNER_REF_KEY, JSON.stringify({ code: "coin_fish", at: 1, source: "telegram" }));
    assert.equal(readPartnerRef(old), null);
    assert.equal(capturePartnerRef({ search: "?ref=real1", hash: "" }, old, 2), "real1");
  });

  it("waits through set up, loading, locked and private-key; opens once ready", () => {
    const base = { intent: "fish" as const, consumed: false, inApp: true };
    assert.equal(coinLinkStep({ ...base, inApp: false, wallet: "ready" }), "wait", "onboarding");
    assert.equal(coinLinkStep({ ...base, inApp: false, wallet: "locked" }), "wait");
    for (const wallet of ["loading", "locked", "no-phrase"] as const)
      assert.equal(coinLinkStep({ ...base, wallet }), "wait", wallet);
    assert.equal(coinLinkStep({ ...base, wallet: "ready" }), "open");
    assert.equal(coinLinkStep({ ...base, consumed: true, wallet: "ready" }), "none", "never reopens");
    assert.equal(coinLinkStep({ intent: null, consumed: false, inApp: true, wallet: "ready" }), "none");
  });

  it("opens the local pin after the feed settles, honest on miss and copycats", () => {
    const fish = TRADABLE_JETTONS.find((e) => e.id === "fish")!;
    const settled = (feed: MarketCoin[]) => coinLinkOpening(telegramMarketCoins(feed, "ton"), "fish", false, tradableJettonIdForCoin);
    assert.equal(coinLinkOpening(telegramMarketCoins([], "ton"), "fish", true, tradableJettonIdForCoin).kind, "wait");
    // Feed miss / unavailable: local identity, blank price, still tradable.
    const miss = settled([]);
    assert.equal(miss.kind, "open");
    if (miss.kind === "open") {
      assert.equal(miss.row.address, fish.master);
      assert.equal(miss.row.priceUsd, null);
    }
    // Copycat symbol/name with a price never supplies identity or numbers.
    const copycat = settled([coin({ symbol: fish.symbol, name: fish.name, address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", priceUsd: 999 })]);
    assert.equal(copycat.kind, "open");
    if (copycat.kind === "open") {
      assert.equal(copycat.row.address, fish.master);
      assert.notEqual(copycat.row.priceUsd, 999);
    }
    // Exact master keeps its real feed price.
    const real = settled([coin({ address: fish.master, poolAddress: fish.pool, priceUsd: 0.001 })]);
    assert.equal(real.kind, "open");
    if (real.kind === "open") assert.equal(real.row.priceUsd, 0.001);
    assert.equal(coinLinkOpening([], "fish", false, tradableJettonIdForCoin).kind, "consume", "no loop");
  });

  it("signed param only, page-load memory, no tracking or automatic trade", () => {
    const lib = readFileSync(new URL("./coin-link.ts", import.meta.url), "utf8");
    const app = readFileSync(new URL("../../components/vela/app.tsx", import.meta.url), "utf8");
    const gate = readFileSync(new URL("../../components/vela/ton-coin-link-gate.tsx", import.meta.url), "utf8");
    const market = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    for (const src of [lib, gate]) {
      assert.doesNotMatch(src, /localStorage|sessionStorage|document\.cookie|fetch\(|console\./);
    }
    assert.match(app, /telegramSigning \? coinLinkIdFromSignedStartParam\(telegramSigning\.startParam\)/);
    assert.doesNotMatch(app, /tgWebAppStartParam/);
    assert.match(market, /ton-coin-copy-link/);
    assert.match(market, /copyTextNow\(coinDeepLink\(tradeId\)\)/);
    // The copy control sits inside the pinned-only branch; GRAM and unpinned get none.
    assert.match(market, /\{tradeId \? \(\s*<button[^>]*data-testid="ton-coin-copy-link"/s);
    assert.doesNotMatch(lib + gate, /\bsafe\b|audited|guaranteed|profit/i);
  });
});
