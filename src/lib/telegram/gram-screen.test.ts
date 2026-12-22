// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Native GRAM coin screen: identity, wallet gate, existing-route direction
// mapping, real quote-token chart, and wiring. No network, keys or funds:
// upstream answers are fakes and signing panels are checked as the same
// existing components, never reimplemented here.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { gramActionsGate, gramSolDirection, gramUsdtCopy, gramUsdtDirection } from "./gram-screen.ts";
import { telegramMarketAction, tradeCapError } from "./market.ts";
import { clearTonSparkCache, loadPinnedCoinCandles } from "./ton-sparklines.server.ts";
import { tradableJetton } from "@/lib/vela/mainnet-core";
import { TON_SEND_FROM_MARKET_GRAM } from "@/lib/vela/ton-send-entry";
import { xchainInitialDirection } from "@/lib/vela/xchain-targets";

const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const ohlcv = (rows: unknown[]) => ({ data: { attributes: { ohlcv_list: rows } } });

describe("native GRAM coin screen", () => {
  it("only the address-less native row opens GRAM; a flagged contract borrows nothing", () => {
    assert.equal(telegramMarketAction({ network: "ton", native: true, address: null }), "ton-gram");
    assert.equal(telegramMarketAction({ network: "ton", native: true, address: tradableJetton("usdt")!.master }), "none");
    assert.equal(telegramMarketAction({ network: "ton", native: false, address: tradableJetton("usdt")!.master }), "read-only");
    assert.equal(telegramMarketAction({ network: "sol", native: true, address: null }), "none");
  });

  it("locked, private-key, unverified and pending wallets never get actions", () => {
    const ready = { walletState: "ready" as const, verifiedLaunch: true, unlocked: true, hasTonAddress: true };
    assert.equal(gramActionsGate(ready), "ready");
    assert.equal(gramActionsGate({ ...ready, verifiedLaunch: null }), "loading");
    assert.equal(gramActionsGate({ ...ready, walletState: "loading" }), "loading");
    assert.equal(gramActionsGate({ ...ready, verifiedLaunch: false }), "unverified");
    assert.equal(gramActionsGate({ ...ready, walletState: "no-phrase", hasTonAddress: false }), "no-phrase");
    assert.equal(gramActionsGate({ ...ready, walletState: "locked", unlocked: false, hasTonAddress: false }), "locked");
    assert.equal(gramActionsGate({ ...ready, unlocked: false }), "locked", "a stale ready state cannot outlive the lock");
    assert.equal(gramActionsGate({ ...ready, hasTonAddress: false }), "locked");
  });

  it("USDT directions and words are GRAM-perspective; existing caps are exact", () => {
    assert.equal(gramUsdtDirection("buy"), "JETTON_TO_TON", "spend USDT, receive GRAM");
    assert.equal(gramUsdtDirection("sell"), "TON_TO_JETTON", "spend GRAM, receive USDT");
    assert.deepEqual(gramUsdtCopy(gramUsdtDirection("buy")), {
      tab: "Buy GRAM", review: "Review buy · GRAM with USDT", confirm: "Confirm buy", spends: "USDT", receives: "GRAM",
    });
    assert.deepEqual(gramUsdtCopy(gramUsdtDirection("sell")), {
      tab: "Sell GRAM", review: "Review sell · GRAM to USDT", confirm: "Confirm sell", spends: "GRAM", receives: "USDT",
    });
    const usdt = tradableJetton("usdt")!;
    assert.equal(tradeCapError(usdt, gramUsdtDirection("buy"), "25"), null);
    assert.ok(tradeCapError(usdt, gramUsdtDirection("buy"), "25.000001"));
    assert.equal(tradeCapError(usdt, gramUsdtDirection("sell"), "25"), null);
    assert.ok(tradeCapError(usdt, gramUsdtDirection("sell"), "25.000000001"));
  });

  it("SOL reverse opens only for Telegram native GRAM; every older entry is forward", () => {
    assert.equal(gramSolDirection("buy"), "sol_to_other");
    assert.equal(gramSolDirection("sell"), "ton_to_sol");
    assert.equal(xchainInitialDirection({ tonOnly: true, targetId: "ton.ton", requested: "ton_to_sol" }), "ton_to_sol");
    for (const args of [
      { tonOnly: true, targetId: "ton.ton" },
      { tonOnly: true, targetId: "ton.ton", requested: null },
      { tonOnly: true, targetId: "ton.ton", requested: "sol_to_other" as const },
      { tonOnly: true, targetId: "ton.usdt", requested: "ton_to_sol" as const },
      { tonOnly: true, targetId: "ton.gram", requested: "ton_to_sol" as const },
      { tonOnly: true, targetId: "eth.eth", requested: "ton_to_sol" as const },
      { tonOnly: false, targetId: "ton.ton", requested: "ton_to_sol" as const },
      { tonOnly: true, targetId: undefined, requested: "ton_to_sol" as const },
    ]) assert.equal(xchainInitialDirection(args), "sol_to_other", JSON.stringify(args));
  });

  it("GRAM chart is the fixed pinned USDT pool's quote token, cached apart from USDT base", async () => {
    clearTonSparkCache();
    const urls: string[] = [];
    const keys: string[] = [];
    const deps = {
      get: async (u: string) => {
        urls.push(u);
        return { status: 200, body: ohlcv([[1000, 2, 3, 2, 2.5, 10]]) };
      },
      candleStore: { get: async (k: string) => { keys.push(k); return null; }, set: async () => {} },
    };
    const usdt = tradableJetton("usdt")!;
    assert.equal((await loadPinnedCoinCandles("gram", "15m", deps))?.candles[0]?.c, 2.5);
    assert.ok(urls[0]?.includes(encodeURIComponent(usdt.pool)));
    assert.match(urls[0]!, /currency=usd&token=quote$/);
    assert.equal((await loadPinnedCoinCandles("usdt", "15m", deps))?.candles.length, 1);
    assert.match(urls[1]!, /currency=usd&token=base$/);
    assert.deepEqual(keys, ["gram:15m", "usdt:15m"], "GRAM can never serve USDT's base series");
    await loadPinnedCoinCandles("gram", "15m", deps);
    assert.equal(urls.length, 2, "GRAM cached under its own key");
    for (const junk of ["GRAM", "gram:evil", "native", usdt.pool, usdt.master, "", null, 7])
      assert.equal(await loadPinnedCoinCandles(junk, "15m", deps), null, String(junk));
    assert.equal(await loadPinnedCoinCandles("gram", "1m", deps), null);
    assert.equal(urls.length, 2, "junk never reaches upstream");
    clearTonSparkCache();
  });

  it("Market and Home open the same screen; proven balance only, no QR-first tap", () => {
    const market = src("../../components/vela/telegram-market.tsx");
    assert.equal(market.match(/<GramSheet /g)?.length, 2, "Market tab plus Home Market");
    assert.match(market, /returnTo="market"/);
    assert.match(market, /returnTo="ton-home"/);
    assert.match(market, /<TonCoinChart coinId="gram" \/>/);
    assert.match(market, /Price unavailable/);
    assert.match(market, /provenGram !== null \? `\$\{provenGram\} GRAM` : "Unknown here"/);
    assert.match(market, /pinned DeDust GRAM\/USDT pool SolPortal trades, so a quote can differ/);
    assert.match(market, /lazyWithReload\(\(\) => import\("@\/components\/vela\/ton-gram-actions"\)\)/);
    assert.doesNotMatch(market, /onNative/);
    assert.doesNotMatch(src("../../components/vela/ton-home.tsx"), /onNative/);
    // The chart component itself keeps the honest empty state and stale label.
    const chart = src("../../components/vela/ton-coin-chart.tsx");
    assert.match(chart, /Chart unavailable for this coin right now/);
    assert.match(chart, /Last good chart/);
  });

  it("actions reuse the existing panels only: sticky Buy/Sell, smaller Receive/Send, honest fees, no auto quote", () => {
    const actions = src("../../components/vela/ton-gram-actions.tsx");
    assert.match(actions, /data-testid="ton-gram-sticky-trade"/);
    assert.match(actions, /data-testid="ton-gram-secondary"/);
    for (const id of ["ton-gram-buy", "ton-gram-sell", "ton-gram-buy-usdt", "ton-gram-buy-sol", "ton-gram-sell-usdt", "ton-gram-sell-sol", "ton-gram-receive", "ton-gram-send"])
      assert.ok(actions.includes(`"${id}"`), id);
    assert.match(actions, /<PinnedCoinTrade\s+tradeId="usdt"/);
    assert.match(actions, /gramPerspective/);
    assert.match(actions, /openXchain\(destinationForTarget\("ton\.ton"\), returnTo, gramSolDirection\(next\)\)/);
    assert.match(actions, /SolPortal fee \$0/);
    assert.match(actions, /including SolPortal's split, are in the quote/);
    assert.match(actions, /<TonSendScreen/);
    assert.ok(actions.includes('<ReceivePanel') && actions.includes('chains={["ton"]}'));
    assert.doesNotMatch(actions, /fetch\(|prepareDedust|executeDedust|prepareTon|executeTon|signTon|fetchXchain|createXchain|createTonToSol/);
    assert.deepEqual(TON_SEND_FROM_MARKET_GRAM, { asset: "GRAM", origin: "market" });

    // GRAM words are refused for every other coin or venue, and the panel
    // still quotes only on its explicit tap and never resends an unknown.
    const panel = src("../../components/vela/ton-trade-panel.tsx");
    assert.match(panel, /gramPerspective && entry\.id === "usdt" && entry\.venue === "dedust"/);
    assert.match(panel, /DeDust pays SolPortal nothing/);
    assert.equal(panel.match(/useEffect/g)?.length, 2, "import + busy reporting only, never a quote effect");
    assert.match(panel, /onBusyChange\?\.\(busy !== null\)/);
    assert.match(panel, /onClick=\{\(\) => void prepare\(\)\}/);
    assert.match(panel, /tradeUnknown/);

    // Instaswap starts with an empty amount in both directions, so opening
    // a route cannot quote; its reverse tracks an unknown deposit.
    assert.match(src("../../components/vela/mainnet-sol-to-gram.tsx"), /const \[amount, setAmount\] = useState\(""\)/);
    assert.match(src("../../components/vela/mainnet-sol-to-gram.tsx"), /targetId: picked\.id/, "raw pick, never the canonicalised target");
    const reverse = src("../../components/vela/mainnet-ton-to-sol.tsx");
    assert.match(reverse, /const \[amount, setAmount\] = useState\(""\)/);
    assert.match(reverse, /depositOutcome: "unknown"/);
    assert.match(reverse, /checkTonToSolOrder/);
  });
});
