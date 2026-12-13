// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** DeDust TON <-> official USDT trading in Telegram, first-party only.
 * Beta caps 25 TON / 25 USDT, quote on a tap (no polling), one fresh re-quote
 * before signing, ambiguous broadcasts never resent. TON Connect DEX swaps
 * for apps stay refused. */
import { useState } from "react";
import { mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { parseTonAmount } from "@/lib/vela/ton-send";
import { formatTon } from "@/lib/vela/ton-parse";
import { formatUsdt, parseUsdtAmount } from "@/lib/vela/ton-jetton";
import { DEDUST_TRADE_CAP_TON, DEDUST_TRADE_CAP_USDT, type DedustDirection } from "@/lib/vela/mainnet-core";
import { executeDedustTrade, prepareDedustTrade, type PreparedTrade } from "@/lib/vela/ton-trade-client";
import { tonTransferInFlight, type TonTransferPhase } from "@/lib/vela/ton-send-client";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";

const PHASE_TEXT: Record<TonTransferPhase, string> = {
  signing: "Rechecking the price and signing on this device…",
  sending: "Sending…",
  confirming: "Waiting for DeDust to settle…",
  confirming_unknown: "Answer lost — checking whether it landed. Don't trade again…",
};

const fmtIn = (d: DedustDirection, units: string) => (d === "TON_TO_USDT" ? `${formatTon(units)} TON` : `${formatUsdt(units)} USDT`);
const fmtOut = (d: DedustDirection, units: string) => (d === "TON_TO_USDT" ? `${formatUsdt(units)} USDT` : `${formatTon(units)} TON`);
const impact = (bps: string) => (bps === "0" ? "under 0.01%" : `${(Number(bps) / 100).toFixed(2)}%`);

export function TonTradePanel({ from, onDone }: { from: string; onDone: () => void }) {
  const [direction, setDirection] = useState<DedustDirection>("TON_TO_USDT");
  const [amount, setAmount] = useState("");
  const [slippageBps, setSlippageBps] = useState(50);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [review, setReview] = useState<PreparedTrade | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [tradeUnknown, setTradeUnknown] = useState(false);

  async function prepare() {
    if (busy || tradeUnknown) return;
    setError(null);
    const amountIn = direction === "TON_TO_USDT" ? parseTonAmount(amount) : parseUsdtAmount(amount);
    if (!amountIn) return setError(direction === "TON_TO_USDT" ? "Enter an amount in TON, up to 9 decimals." : "Enter an amount in USDT, up to 6 decimals.");
    setBusy("Getting a DeDust quote…");
    try { setReview(await prepareDedustTrade({ from, direction, amountIn, slippageBps })); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn't get a quote."); }
    finally { setBusy(null); }
  }

  async function trade() {
    if (!review || busy || tonTransferInFlight() || tradeUnknown) return;
    setError(null);
    setBusy(PHASE_TEXT.signing);
    try {
      const r = await executeDedustTrade({ ...review, onPhase: (phase) => setBusy(PHASE_TEXT[phase]) });
      if (r.status === "confirmed") { setResult(`Trade settled. Transaction ${r.hash.slice(0, 12)}… Check your balances and activity for the exact amount received.`); onDone(); }
      else if (r.status === "failed") { setResult("The wallet processed the message but the trade didn't go out. Check activity before trying again."); onDone(); }
      else if (r.status === "expired") { setResult("The signed message expired without landing. Check activity, then you can try again."); onDone(); }
      else { setTradeUnknown(true); setResult("Couldn't confirm this trade. It may have filled, or DeDust may have rejected and refunded it. Check your TON activity and balances before trading again."); }
    } catch (e) {
      // A moved price refuses before signing: drop the stale review so the
      // next tap quotes fresh instead of re-trying the old terms.
      if (e instanceof Error && /price moved|wallet changed/.test(e.message)) setReview(null);
      setError(await mainnetErrText(e));
    } finally { setBusy(null); }
  }

  if (result) return (
    <div className="pb-2">
      <p className="text-sm text-pretty" data-testid="ton-trade-result">{result}</p>
      {tradeUnknown ? <PrimaryButton className="mt-4" onClick={() => { onDone(); setTradeUnknown(false); setReview(null); setAmount(""); setResult(null); }}>Refresh TON activity</PrimaryButton> : null}
    </div>
  );
  if (review) {
    const q = review.quote;
    return (
      <div className="pb-2" data-testid="ton-trade-review">
        <h2 className="text-lg font-semibold">Review trade</h2>
        <dl className="mt-3 space-y-2 text-sm">
          <div><dt className="text-xs text-muted">You pay</dt><dd className="font-semibold">{fmtIn(review.direction, q.amountIn)}</dd></div>
          <div><dt className="text-xs text-muted">Estimated receive</dt><dd className="font-semibold">{fmtOut(review.direction, q.amountOut)}</dd></div>
          <div><dt className="text-xs text-muted">Minimum receive (on-chain limit)</dt><dd>{fmtOut(review.direction, q.minimumOut)} — below this, DeDust rejects the trade instead of filling it.</dd></div>
          <div><dt className="text-xs text-muted">Pool fee and price impact</dt><dd>{fmtIn(review.direction, q.tradeFee)} pool fee, price impact {impact(q.priceImpactBps)}, slippage {(review.slippageBps / 100).toFixed(1)}%.</dd></div>
          <div><dt className="text-xs text-muted">Gas and fee</dt><dd>{review.direction === "TON_TO_USDT" ? "0.25 TON" : "0.3 TON"} attached for DeDust gas; some unused gas may come back, the exact amount isn&apos;t guaranteed. The network fee is estimated before broadcast and the trade is refused if the estimate is over 0.05 TON or can&apos;t be checked.</dd></div>
          <div><dt className="text-xs text-muted">Where</dt><dd>DeDust TON / Tether USDT pool, straight to this wallet. The price is rechecked before signing — if the minimum dropped, nothing is sent.</dd></div>
          <div><dt className="text-xs text-muted">Beta cap</dt><dd>Up to {DEDUST_TRADE_CAP_TON} TON or {DEDUST_TRADE_CAP_USDT} USDT per trade. Trades are final.</dd></div>
        </dl>
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
        <PrimaryButton className="mt-4" disabled={Boolean(busy)} onClick={() => void trade()}>{busy ?? "Trade"}</PrimaryButton>
        <GhostButton className="mt-2" disabled={Boolean(busy)} onClick={() => setReview(null)}>Back</GhostButton>
      </div>
    );
  }
  const toggle = (active: boolean) =>
    `h-11 flex-1 rounded-control border text-sm font-semibold ${active ? "border-[#e0b86a]/70 bg-[#e0b86a]/15 text-fg" : "border-line bg-surface text-muted"}`;
  return (
    <div className="pb-2" data-testid="ton-trade-form">
      <h2 className="text-lg font-semibold">Trade TON and USDT</h2>
      <p className="mt-1 text-xs text-muted">DeDust, inside SolPortal. Beta cap {DEDUST_TRADE_CAP_TON} TON or {DEDUST_TRADE_CAP_USDT} USDT per trade, plus TON for gas. Official Tether USDT only.</p>
      <div className="mt-4 flex gap-2" role="group" aria-label="Direction">
        <button type="button" className={toggle(direction === "TON_TO_USDT")} onClick={() => { setDirection("TON_TO_USDT"); setError(null); }}>TON → USDT</button>
        <button type="button" className={toggle(direction === "USDT_TO_TON")} onClick={() => { setDirection("USDT_TO_TON"); setError(null); }}>USDT → TON</button>
      </div>
      <label className="mt-3 block text-xs text-muted" htmlFor="trade-amount">Amount ({direction === "TON_TO_USDT" ? "TON" : "USDT"})</label>
      <input id="trade-amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1" className="mt-1 h-12 w-full rounded-control border border-line bg-bg px-3 text-lg tabular-nums" />
      <p className="mt-3 text-xs text-muted">Slippage limit</p>
      <div className="mt-1 flex gap-2" role="group" aria-label="Slippage limit">
        <button type="button" className={toggle(slippageBps === 50)} onClick={() => setSlippageBps(50)}>0.5%</button>
        <button type="button" className={toggle(slippageBps === 100)} onClick={() => setSlippageBps(100)}>1%</button>
      </div>
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      <PrimaryButton className="mt-4" disabled={Boolean(busy)} onClick={() => void prepare()}>{busy ?? "Review trade"}</PrimaryButton>
    </div>
  );
}
