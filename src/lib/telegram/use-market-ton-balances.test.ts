// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** The Market mount's one shared TON balance read (Joe, 2026-12-15):
 *  Home's three reads exactly once each, progressive proven parts, true
 *  zeros, failures and aborts prove nothing, and the hook's guards. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadMarketTonBalances, MARKET_JETTONS_PACING_MS, type MarketTonBalanceDeps } from "./use-market-ton-balances.ts";
import type { ProvenTonBalances } from "./market.ts";
import { MARKET_JETTONS } from "@/lib/vela/mainnet-core";

const TON = "UQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJKZ";
const pinnedZeros = Object.fromEntries(
  MARKET_JETTONS.filter((e) => e.id !== "usdt").map((e) => [e.id, "0"]),
);

function mocks(over: MarketTonBalanceDeps = {}) {
  const calls = { chain: [] as unknown[][], usdt: [] as unknown[][], jettons: [] as unknown[][], sleep: [] as number[] };
  const deps: MarketTonBalanceDeps = {
    fetchChainBalance: async (...args) => { calls.chain.push(args); return over.fetchChainBalance ? over.fetchChainBalance(...args) : "0.33084157"; },
    fetchUsdtWallet: async (...args) => { calls.usdt.push(args); return over.fetchUsdtWallet ? over.fetchUsdtWallet(...args) : { jettonWallet: "x".repeat(48), units: "0", deployed: false }; },
    fetchTonJettons: async (...args) => { calls.jettons.push(args); return over.fetchTonJettons ? over.fetchTonJettons(...args) : { other: null, history: null, pinned: pinnedZeros }; },
    sleep: async (ms) => { calls.sleep.push(ms); return over.sleep?.(ms); },
  };
  return { calls, deps };
}

describe("loadMarketTonBalances", () => {
  it("exactly one call each, GRAM/USDT first, 1,100 ms pacing, then jettons; every pin proved", async () => {
    const { calls, deps } = mocks();
    const order: string[] = [];
    const seen: ProvenTonBalances[] = [];
    const ctrl = new AbortController();
    await loadMarketTonBalances(TON, ctrl.signal, (fresh) => { seen.push(fresh); order.push("proven"); }, {
      ...deps,
      sleep: async (ms) => { order.push(`sleep:${ms}`); return deps.sleep!(ms); },
      fetchTonJettons: async (...args) => { order.push("jettons"); return deps.fetchTonJettons!(...args); },
    });
    assert.equal(calls.chain.length, 1);
    assert.equal(calls.usdt.length, 1);
    assert.equal(calls.jettons.length, 1);
    assert.deepEqual(calls.chain[0]!.slice(0, 2), ["ton", TON]);
    assert.equal(calls.usdt[0]![0], TON);
    assert.equal(calls.jettons[0]![0], TON);
    assert.deepEqual(calls.sleep, [1_100]);
    assert.equal(MARKET_JETTONS_PACING_MS, 1_100);
    assert.ok(order.indexOf("sleep:1100") > order.indexOf("proven"), "GRAM/USDT prove before the pacing wait");
    assert.ok(order.indexOf("jettons") > order.indexOf("sleep:1100"), "jettons go last, as on Home");
    const last = seen.at(-1)!;
    assert.equal(last.gramBalance, "0.33084157");
    assert.deepEqual(Object.keys(last.holdings).sort(), MARKET_JETTONS.map((e) => e.id).sort());
    assert.ok(Object.values(last.holdings).every((u) => u === "0"), "true zeros kept, not dropped like X-ray");
  });

  it("progressive: GRAM shows while USDT is still in flight, jettons fill in after", async () => {
    let releaseUsdt!: () => void;
    const gate = new Promise<void>((r) => { releaseUsdt = r; });
    const { deps } = mocks({
      fetchUsdtWallet: async () => { await gate; return { jettonWallet: "x".repeat(48), units: "5000000", deployed: true }; },
      fetchTonJettons: async () => ({ other: null, history: null, pinned: { fish: "7" } }),
    });
    const seen: ProvenTonBalances[] = [];
    const done = loadMarketTonBalances(TON, new AbortController().signal, (f) => seen.push(f), deps);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(seen, [{ gramBalance: "0.33084157", holdings: {} }], "no waiting for the slowest read");
    releaseUsdt();
    await done;
    assert.deepEqual(seen.at(-1), { gramBalance: "0.33084157", holdings: { usdt: "5000000", fish: "7" } });
  });

  it("failures prove nothing and never poison the other parts; no retry", async () => {
    const all = mocks({
      fetchChainBalance: async () => { throw new Error("down"); },
      fetchUsdtWallet: async () => null,
      fetchTonJettons: async () => ({ other: null, history: null, pinned: null }),
    });
    const seen: ProvenTonBalances[] = [];
    await loadMarketTonBalances(TON, new AbortController().signal, (f) => seen.push(f), all.deps);
    assert.deepEqual(seen, [], "unavailable is a dash, never a manufactured zero");
    assert.deepEqual([all.calls.chain.length, all.calls.usdt.length, all.calls.jettons.length], [1, 1, 1], "one attempt, no retry loop");

    const partial = mocks({
      fetchChainBalance: async () => null,
      fetchTonJettons: async () => { throw new Error("down"); },
    });
    const kept: ProvenTonBalances[] = [];
    await loadMarketTonBalances(TON, new AbortController().signal, (f) => kept.push(f), partial.deps);
    assert.deepEqual(kept, [{ gramBalance: null, holdings: { usdt: "0" } }], "USDT's proven zero survives both neighbours failing");
  });

  it("junk drops part by part; USDT is contract-only, an indexer USDT key never merges", async () => {
    const { deps } = mocks({
      fetchChainBalance: async () => "1.0000000001", // ten decimals is not a GRAM balance
      fetchUsdtWallet: async () => ({ jettonWallet: "x".repeat(48), units: "junk", deployed: true }),
      fetchTonJettons: async () => ({
        other: null, history: null,
        pinned: { fish: "junk", dogs: "0", usdt: "999", bogus: "9" } as never,
      }),
    });
    const seen: ProvenTonBalances[] = [];
    await loadMarketTonBalances(TON, new AbortController().signal, (f) => seen.push(f), deps);
    assert.deepEqual(seen, [{ gramBalance: null, holdings: { dogs: "0" } }]);
  });

  it("abort before, during the first reads, and during pacing: nothing later is called or proved", async () => {
    const before = mocks();
    const dead = new AbortController();
    dead.abort();
    await loadMarketTonBalances(TON, dead.signal, () => assert.fail("proved after abort"), before.deps);
    assert.deepEqual([before.calls.chain.length, before.calls.usdt.length, before.calls.jettons.length, before.calls.sleep.length], [0, 0, 0, 0]);

    const ctrl = new AbortController();
    const during = mocks({ fetchChainBalance: async () => { ctrl.abort(); return "9"; } });
    await loadMarketTonBalances(TON, ctrl.signal, () => assert.fail("proved after abort"), during.deps);
    assert.deepEqual([during.calls.sleep.length, during.calls.jettons.length], [0, 0]);

    const pacing = new AbortController();
    const late = mocks({ sleep: async () => { pacing.abort(); } });
    const seen: ProvenTonBalances[] = [];
    await loadMarketTonBalances(TON, pacing.signal, (f) => seen.push(f), late.deps);
    assert.equal(late.calls.jettons.length, 0, "an unmounted Market never spends the jettons read");
    assert.equal(seen.at(-1)!.gramBalance, "0.33084157", "parts proved before the abort stand");
  });

  it("hook guards: snapshot first, one attempt per wallet, session recheck, no polling or X-ray", () => {
    const src = readFileSync(new URL("./use-market-ton-balances.ts", import.meta.url), "utf8");
    // One call site per read, Home's own three; nothing per coin.
    for (const name of ["fetchChainBalance", "fetchUsdtWallet", "fetchTonJettons"])
      assert.equal(src.match(new RegExp(`deps\\.${name} \\?\\? ${name}`, "g"))!.length, 1, name);
    assert.doesNotMatch(src, /setInterval|fetchPinnedJettonWallet|fetchTonHistory|ton-xray|localStorage|MARKET_JETTONS\.map\(.*fetch/);
    assert.doesNotMatch(src, /from "@\/lib\/vela\/mainnet"/, "key code only through the lazy chunk");
    assert.match(src, /const snapshot = enabled \? provenTonBalances\(wallet, unlocked\) : null/);
    assert.match(src, /if \(!unlocked\) \{\s+attempts\.current\.clear\(\);/, "a lock clears attempts");
    assert.match(src, /if \(!enabled \|\| !wallet\) return;/);
    assert.match(src, /if \(!tonMarketBalancesNeedRead\(base\) \|\| attempts\.current\.has\(wallet\)\) return;/);
    assert.match(src, /attempts\.current\.add\(wallet\);/);
    assert.match(src, /new AbortController\(\)/);
    assert.match(src, /await loadMainnet\(\)/);
    assert.match(src, /mainnet\.getSession\(\)\?\.publicKey\.toBase58\(\) === wallet/);
    assert.match(src, /multi\.kind !== "ok"/, "phrase wallets only");
    assert.match(src, /!ctrl\.signal\.aborted && sequence\.current === id && sameWallet\(\)/, "abort, sequence and session in one live check");
    assert.equal(src.match(/if \(!live\(\)\) return;/g)!.length, 2, "before the reads and before every commit");
    assert.match(src, /mergeTonMarketBalances\(base, fresh\)/);
    assert.match(src, /rememberProvenTonBalances\(\{ wallet, unlocked: true, gramBalance: merged\.gramBalance, holdings: merged\.holdings \}\)/);
    assert.match(src, /setLocal\(\{ wallet, proven: merged \}\)/);
    assert.match(src, /ctrl\.abort\(\);/, "cleanup aborts");
    // forget: module and local cleared, in-flight invalidated, attempt kept.
    const forget = src.slice(src.indexOf("const forget"), src.indexOf("const proven =", src.indexOf("const forget")));
    assert.match(forget, /forgetProvenTonBalances\(\)/);
    assert.match(forget, /sequence\.current\+\+/);
    assert.match(forget, /proven: null/);
    assert.doesNotMatch(forget, /attempts\.current\.(delete|clear)/, "a trade earns no second automatic read");
    const ui = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    assert.match(ui, /enabled: network === "ton" && net\.ready,\s+wallet: net\.mainnetAddress,\s+unlocked: net\.unlocked,/);
    assert.doesNotMatch(ui, /provenTonBalances\(|forgetProvenTonBalances/, "the hook is the only door");
  });
});
