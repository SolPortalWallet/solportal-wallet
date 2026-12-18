// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Audit B-M2: estimated-receive sell cap, every venue/layer. No network/funds. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { marketSellOverCap, assertDedustTradeCap, tradableJetton, TRADABLE_JETTONS, DEDUST_FACTORY } from "./mainnet-core.ts";
import { evaluateDedustQuote, evaluateDedustQuoteResult } from "./dedust-quote.ts";
import { evaluateStonfiQuoteResult } from "./stonfi-quote.ts";
import { checkedTradeQuote } from "./ton-trade-client.ts";
import { signDedustTradeWithKey, signStonfiTradeWithKey } from "./mainnet-multichain.ts";
const CAP=25_000_000_000n;
describe("TON sell caps B-M2",()=>{
 it("boundary, buys unchanged, unit backstop every pin",()=>{
  assert.equal(marketSellOverCap("JETTON_TO_TON",CAP),false);
  assert.equal(marketSellOverCap("JETTON_TO_TON",CAP+1n),true);
  assert.equal(marketSellOverCap("TON_TO_JETTON",CAP+1n),false);
  for(const e of TRADABLE_JETTONS) assert.throws(()=>assertDedustTradeCap(e,"JETTON_TO_TON",e.jettonCapUnits+1n),/Beta cap/);
 });
 it("DeDust quote: exactly 25 passes, +1 named, USDT over refuses",()=>{
  const base={request:{jettonId:"usdt" as const,direction:"JETTON_TO_TON" as const,amountIn:20_000_000n,slippageBps:50},reserveIn:10_000_000_000n,reserveOut:12_600_000_000_000n,assetOut:"native" as const,amountOut:CAP,tradeFee:20_000n,quotedAtMs:1000,nowMs:1000};
  assert.ok(evaluateDedustQuote(base));
  assert.equal(evaluateDedustQuoteResult({...base,amountOut:CAP+1n}),"sell-cap");
  assert.equal(evaluateDedustQuote({...base,amountOut:CAP+1n}),null);
  // price-rise re-quote: same reviewed input, fresh estimate over -> refuses
  assert.equal(evaluateDedustQuoteResult({...base,amountOut:25_100_000_000n}),"sell-cap");
 });
 it("STON.fi v2.2 and VOLYA over refuse",()=>{
  assert.equal(evaluateStonfiQuoteResult({request:{jettonId:"major",direction:"JETTON_TO_TON",amountIn:1000000000000n,slippageBps:50},reserveIn:1000000000000000n,reserveOut:100000000000000n,lpFeeBps:70,protocolFeeBps:30,quotedAtMs:1000,nowMs:1000}),"sell-cap");
 });
 it("lying DeDust server over cap refuses client-side",()=>{
  const e=tradableJetton("usdt")!; if(e.venue!=="dedust") throw new Error("pin");
  const q={kind:"given_in",hops:1,jettonId:"usdt",direction:"JETTON_TO_TON",amountIn:"20000000",amountOut:(CAP+1n).toString(),minimumOut:((CAP+1n)*9950n/10000n).toString(),tradeFee:"20000",slippageBps:50,reserveIn:"10000000000",reserveOut:"12600000000000",inputReserveBps:"20",priceImpactBps:"67",caps:{ton:25,jettonUnits:e.jettonCapUnits.toString()},quotedAtMs:1000000,expiresAtMs:1030000,pool:e.pool,vault:e.jettonVault,factory:DEDUST_FACTORY};
  assert.throws(()=>checkedTradeQuote(q,{jettonId:"usdt",direction:"JETTON_TO_TON",amountIn:20_000_000n,slippageBps:50},1000000),/didn't check out/);
 });
 it("both signers: exactly 25 signs, +1 refuses",async()=>{
  const key=new Uint8Array(32).fill(7),now=Math.floor(Date.now()/1000);
  const t={slippageBps:50,queryId:42n,seqno:1,validUntil:now+60,deadline:now+180,deploy:false};
  const d={jettonId:"usdt" as const,direction:"JETTON_TO_TON" as const,amountIn:10_000_000n,estimatedOut:CAP,...t};
  assert.ok((await signDedustTradeWithKey(key,d)).boc);
  await assert.rejects(signDedustTradeWithKey(key,{...d,estimatedOut:CAP+1n}),/estimated receive/);
  const s={jettonId:"major" as const,direction:"JETTON_TO_TON" as const,amountIn:1_000_000n,estimatedOut:CAP,...t};
  assert.ok((await signStonfiTradeWithKey(key,s)).boc);
  await assert.rejects(signStonfiTradeWithKey(key,{...s,estimatedOut:CAP+1n}),/estimated receive/);
 });
});
