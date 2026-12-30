// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** DeDust TON <-> pinned jetton trading in Telegram, first-party only.
 * One fixed coin per panel, by local table id and nothing else: Home's gold
 * button is USDT only, the rest trade from their Market coin screens
 * (Joe, 2026-12-13), and this is the one panel both mount — no second
 * signing path. Buy/Sell tabs, quick amounts only from balances already
 * proved (lib/telegram/market.ts), beta caps 25 GRAM buy / the entry's
 * fixed unit sell cap, quote on an explicit tap (no polling, no automatic
 * reads), one fresh re-quote before signing, ambiguous broadcasts never
 * resent. Non-USDT pools are thin and the panel says so before any buy;
 * nothing here is called safe or audited. TON Connect DEX swaps for apps
 * stay refused. */
import { useEffect, useState } from "react";
import { ArrowUpDown } from "lucide-react";
import { CopyAddressButton } from "@/components/vela/address-actions";
import { mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { parseTonAmount } from "@/lib/vela/ton-send";
import { formatTon } from "@/lib/vela/ton-parse";
import { formatPinnedUnits, parsePinnedAmount } from "@/lib/vela/ton-jetton-registry";
import {
  DEDUST_SLIPPAGE_DEFAULT_BPS, DEDUST_TRADE_CAP_TON, TRADABLE_JETTONS, tradableJetton,
  type DedustDirection, type TradableJetton, type TradableJettonId,
} from "@/lib/vela/mainnet-core";
import { executeDedustTrade, prepareDedustTrade, refreshTradeLock, TRADE_LOCKED_MESSAGE, type PreparedTrade } from "@/lib/vela/ton-trade-client";
import { tonSendLocks } from "@/lib/vela/ton-send-lock";
import { tonTransferInFlight, type TonTransferPhase } from "@/lib/vela/ton-send-client";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";
import { tradeCapError, tradeQuickAmounts } from "@/lib/telegram/market";
import { gramUsdtCopy } from "@/lib/telegram/gram-screen";
import { AmountKeypad } from "@/components/vela/amount-keypad";
import { keypadAmount } from "@/lib/telegram/keypad";

const phaseText = (venue: string): Record<TonTransferPhase, string> => ({
  signing: "Rechecking the price and signing on this device…",
  sending: "Sending…",
  confirming: `Waiting for ${venue} to settle…`,
  confirming_unknown: "Answer lost — checking whether it landed. Don't trade again…",
});

const fmtJetton = (e: TradableJetton, units: string) => `${formatPinnedUnits(units, e.decimals)} ${e.symbol}`;
const fmtIn = (e: TradableJetton, d: DedustDirection, units: string) => (d === "TON_TO_JETTON" ? `${formatTon(units)} GRAM` : fmtJetton(e, units));
const fmtOut = (e: TradableJetton, d: DedustDirection, units: string) => (d === "TON_TO_JETTON" ? fmtJetton(e, units) : `${formatTon(units)} GRAM`);
const impact = (bps: string) => (bps === "0" ? "under 0.01%" : `${(Number(bps) / 100).toFixed(2)}%`);

/** Thin-pool warning, one line, before a thin-pool buy and again at review. The coin screen's Jetton Check button sits right under the panel. */
function RiskNote({ entry }: { entry: TradableJetton }) {
  if (!entry.thin) return null;
  return (
    <p className="mt-3 rounded-control border border-[#e0b86a]/50 bg-[#e0b86a]/10 px-3 py-2.5 text-xs text-pretty" data-testid="ton-trade-risk">
      Thin pool — the price can move fast and {entry.symbol} can lose value. A pin is the contract, not a safe or audited token.{entry.id === "volya" ? " Older STON.fi v2.1 pool, liquidity provision disabled, open beta, not independently audited, no SolPortal fill yet. The quote may refuse if the pool is too thin." : ""}
    </p>
  );
}

export function TonTradePanel({ from, onDone, initialJettonId, gramBalance, holdingUnits, embedded = false, initialDirection, gramPerspective = false, onBusyChange }: {
  from: string;
  onDone: () => void;
  initialJettonId?: TradableJettonId;
  /** Home's proven GRAM balance (decimal string); unknown on the Market tab. Display and shortcuts only — the quote tap re-reads. */
  gramBalance?: string | null;
  /** Proven pinned holding in units, true zero included, if Home read one. */
  holdingUnits?: string;
  /** Inside a coin screen, which already shows the coin's name, price and chart. */
  embedded?: boolean;
  /** Sticky Buy/Sell on the coin screen opens this exact direction; Home defaults to buy. */
  initialDirection?: DedustDirection;
  /** Native GRAM screen words for the pinned USDT route. Copy only; ignored for every other coin or venue. */
  gramPerspective?: boolean;
  /** True while quoting/signing/submitting: the sheet around the panel must not close. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const entry = tradableJetton(initialJettonId) ?? TRADABLE_JETTONS[0]!;
  const venue = entry.venue === "stonfi" ? "STON.fi" : "DeDust";
  // Words only, and only where they are true: the GRAM screen's pinned
  // USDT DeDust route. Direction, quote, caps, guards and signer below
  // are the same code the USDT coin screen runs.
  const gramWords = gramPerspective && entry.id === "usdt" && entry.venue === "dedust";
  const PHASE_TEXT = phaseText(venue);
  const [direction, setDirection] = useState<DedustDirection>(initialDirection ?? "TON_TO_JETTON");
  const [amount, setAmount] = useState("");
  // Auto is a fixed, disclosed 0.5% tolerance: pool price impact is already
  // inside the exact quote, and reserves cannot predict movement after it.
  // The exact minimum is calculated from that quote; never widened to pass.
  const slippageBps = DEDUST_SLIPPAGE_DEFAULT_BPS;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [review, setReview] = useState<PreparedTrade | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [tradeUnknown, setTradeUnknown] = useState(false);
  // Audit M14: a persisted unconfirmed-send lock (this trade, a GRAM send or staking)
  // blocks trading for this wallet until chain proof clears it — reload included.
  const [locked, setLocked] = useState(() => tonSendLocks.read(from).locked);
  const [lockedFor, setLockedFor] = useState(from);
  if (lockedFor !== from) { setLockedFor(from); setLocked(tonSendLocks.read(from).locked); }
  useEffect(() => {
    onBusyChange?.(busy !== null);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);

  async function prepare() {
    if (busy || tradeUnknown || locked) return;
    setError(null);
    const exact = keypadAmount(amount);
    const cap = tradeCapError(entry, direction, exact);
    if (cap) return setError(cap);
    const amountIn = direction === "TON_TO_JETTON" ? parseTonAmount(exact) : parsePinnedAmount(exact, entry.decimals);
    if (!amountIn) return setError(direction === "TON_TO_JETTON" ? "Enter an amount in GRAM, up to 9 decimals." : `Enter an amount in ${entry.symbol}, up to ${entry.decimals} decimals.`);
    setBusy(`Getting a ${venue} quote…`);
    try { setReview(await prepareDedustTrade({ from, jettonId: entry.id, direction, amountIn, slippageBps })); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn't get a quote."); }
    finally { setBusy(null); }
  }

  async function trade() {
    if (!review || review.balanceError || busy || tonTransferInFlight() || tradeUnknown || locked) return; // quote-only reviews never reach execute
    setError(null);
    setBusy(PHASE_TEXT.signing);
    try {
      const r = await executeDedustTrade({ ...review, onPhase: (phase) => setBusy(PHASE_TEXT[phase]) });
      if (r.status === "confirmed") { setResult(`Trade settled. Transaction ${r.hash.slice(0, 12)}… Check your balances and activity for the exact amount received.`); onDone(); }
      else if (r.status === "failed") { setResult("The wallet processed the message but the trade didn't go out. Check activity before trying again."); onDone(); }
      else if (r.status === "expired") { setResult("The signed message expired without landing. Check activity, then you can try again."); onDone(); }
      else { setTradeUnknown(true); setResult(`Couldn't confirm this trade. It may have filled, or ${venue} may have rejected and refunded it. Check your TON activity and balances before trading again.`); }
    } catch (e) {
      // A moved price refuses before signing: drop the stale review so the
      // next tap quotes fresh instead of re-trying the old terms.
      if (e instanceof Error && /price moved|wallet changed/.test(e.message)) setReview(null);
      setError(await mainnetErrText(e));
    } finally { setBusy(null); setLocked(tonSendLocks.read(from).locked); }
  }

  async function refreshLock() {
    if (busy) return;
    setBusy("Checking TON activity…");
    try {
      const r = await refreshTradeLock(from);
      setLocked(r !== "cleared");
      if (r === "cleared") { setTradeUnknown(false); setResult(null); setReview(null); onDone(); }
      else setError(r === "corrupt" ? "This device's record of the unconfirmed send can't be read, so trading stays paused for this wallet." : TRADE_LOCKED_MESSAGE);
    } catch { setError(TRADE_LOCKED_MESSAGE); }
    finally { setBusy(null); }
  }

  if (locked && !result) return (
    <div className="pb-2" data-testid="ton-trade-locked">
      <p className="text-sm text-pretty">{TRADE_LOCKED_MESSAGE} Check your TON activity and balances before trading again — the earlier message may have gone through.</p>
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      <PrimaryButton className="mt-4" disabled={Boolean(busy)} onClick={() => void refreshLock()}>{busy ?? "Refresh TON activity"}</PrimaryButton>
    </div>
  );
  if (result) return (
    <div className="pb-2">
      <p className="text-sm text-pretty" data-testid="ton-trade-result">{result}</p>
      {tradeUnknown ? <PrimaryButton className="mt-4" disabled={Boolean(busy)} onClick={() => void refreshLock()}>{busy ?? "Refresh TON activity"}</PrimaryButton> : null}
    </div>
  );
  if (review) {
    const q = review.quote;
    const e = tradableJetton(review.jettonId) ?? entry;
    return (
      <div className="pb-2" data-testid="ton-trade-review">
        <h2 className="text-lg font-semibold">{gramWords ? gramUsdtCopy(review.direction).review : `Review ${review.direction === "TON_TO_JETTON" ? "buy" : "sell"} · ${e.symbol}`}</h2>
        <dl className="mt-3 space-y-2 text-sm">
          <div><dt className="text-xs text-muted">You pay</dt><dd className="font-semibold">{fmtIn(e, review.direction, q.amountIn)}</dd></div>
          <div><dt className="text-xs text-muted">Estimated receive</dt><dd className="font-semibold">{fmtOut(e, review.direction, q.amountOut)}</dd></div>
          <div><dt className="text-xs text-muted">Minimum receive (on-chain limit)</dt><dd>{fmtOut(e, review.direction, q.minimumOut)} — below this, {venue} rejects it.</dd></div>
          {"venue" in q && q.venue === "stonfi" ? (<>
            <div><dt className="text-xs text-muted">Pool fee and price impact</dt><dd>{((q.lpFeeBps + q.protocolFeeBps) / 100).toFixed(2)}% pool fee, price impact {impact(q.priceImpactBps)}, Auto slippage {(review.slippageBps / 100).toFixed(1)}% max.</dd></div>
            <div><dt className="text-xs text-muted">SolPortal fee</dt><dd>0.5% ({fmtOut(e, review.direction, q.solportalFee)}), already taken out of the estimate above. It accrues in a STON.fi vault for later withdrawal.</dd></div>
          </>) : (
            <div><dt className="text-xs text-muted">Pool fee and price impact</dt><dd>{fmtIn(e, review.direction, q.tradeFee)} pool fee, price impact {impact(q.priceImpactBps)}, Auto slippage {(review.slippageBps / 100).toFixed(1)}% max.</dd></div>
          )}
          {gramWords ? <div><dt className="text-xs text-muted">SolPortal fee</dt><dd>$0 — DeDust pays SolPortal nothing on this trade.</dd></div> : null}
          <div><dt className="text-xs text-muted">Gas and fee</dt><dd>{review.direction === "TON_TO_JETTON" ? (e.venue === "stonfi" ? "0.31 GRAM" : "0.25 GRAM") : "0.3 GRAM"} for {venue} gas (unused may come back, not guaranteed); refused if the network fee estimate is over 0.05 GRAM or can&apos;t be checked.</dd></div>
          <div><dt className="text-xs text-muted">Where</dt><dd>Pinned {venue} GRAM / {e.name} pool, to this wallet. Price rechecked before signing — if the minimum dropped, nothing is sent.</dd></div>
          <div><dt className="text-xs text-muted">{e.symbol} contract</dt><dd className="flex items-start gap-2"><span className="min-w-0 flex-1 font-mono text-[10px] break-all">{e.master}</span><CopyAddressButton address={e.master} label="coin contract" /></dd></div>
          <div><dt className="text-xs text-muted">Beta cap</dt><dd>Buys up to {DEDUST_TRADE_CAP_TON} GRAM; sells up to {DEDUST_TRADE_CAP_TON} GRAM estimated receive and {e.jettonCapText} {e.symbol}. Trades are final.</dd></div>
        </dl>
        {review.direction === "TON_TO_JETTON" || e.id === "volya" ? <RiskNote entry={e} /> : null}
        {review.balanceError ? <p className="mt-3 rounded-control border border-[#e0b86a]/50 bg-[#e0b86a]/10 px-3 py-2.5 text-sm text-pretty" data-testid="ton-trade-balance-error"><strong className="text-[#e0b86a]">Quote only.</strong> {review.balanceError}</p> : null}
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
        <PrimaryButton className="mt-4" disabled={Boolean(busy) || Boolean(review.balanceError)} onClick={() => void trade()}>{busy ?? (gramWords ? gramUsdtCopy(review.direction).confirm : review.direction === "TON_TO_JETTON" ? "Confirm buy" : "Confirm sell")}</PrimaryButton>
        <GhostButton className="mt-2" disabled={Boolean(busy)} onClick={() => setReview(null)}>Back</GhostButton>
      </div>
    );
  }
  const buying = direction === "TON_TO_JETTON";
  const quick = tradeQuickAmounts({ entry, direction, gramBalance, holdingUnits });
  const held = holdingUnits && /^\d{1,40}$/.test(holdingUnits) ? fmtJetton(entry, holdingUnits) : null;
  const capError = tradeCapError(entry, direction, keypadAmount(amount));
  const switchTo = (next: DedustDirection) => { setDirection(next); setAmount(""); setError(null); setReview(null); };
  return (
    <div className="rounded-[24px] border-2 border-[#ffd21f]/70 bg-black/60 p-3 pb-2 shadow-[inset_0_1px_0_rgba(255,210,31,0.25)]" data-testid="ton-trade-form">
      <div data-testid="telegram-twin-swap" className="relative overflow-hidden rounded-[18px] border border-[#e0b86a]/45 bg-[linear-gradient(90deg,rgba(10,8,5,0.97),rgba(10,8,5,0.82)_58%,rgba(10,8,5,0.3))] px-3 py-2.5">
        <img src="/ecosystem-solomon.svg" alt="" aria-hidden draggable={false} className="pointer-events-none absolute top-0 right-0 h-full w-[92px] object-cover object-top opacity-90 [mask-image:linear-gradient(90deg,transparent,black_38%)] [-webkit-mask-image:linear-gradient(90deg,transparent,black_38%)]" />
        <p className="relative text-[9px] font-black tracking-[0.28em] text-[#e0b86a]">◆ SOLPORTAL <span className="ml-1 rounded-full border border-[#ffd21f]/80 px-2 py-0.5 tracking-[0.08em] text-[#ffd21f]">● TELEGRAM</span></p>
        <h2 className="relative font-serif text-2xl leading-tight font-bold text-[#f7efdd]">Swap</h2>
        <p className="relative text-[11px] font-bold text-[#f0d49a]">GRAM first · buy hard cap {DEDUST_TRADE_CAP_TON} GRAM · {venue} · Slippage Auto 0.5% max</p>
      </div>
      {embedded ? null : <h2 className="sr-only">Trade GRAM ↔ {entry.symbol}</h2>}
      <div className="mt-2 grid grid-cols-2 gap-1 rounded-control border border-[#e0b86a]/40 bg-surface p-1" role="tablist" aria-label={gramWords ? "Buy or sell GRAM with USDT" : `Buy or sell ${entry.symbol}`}>
        {(gramWords
          ? ([["JETTON_TO_TON", gramUsdtCopy("JETTON_TO_TON").tab], ["TON_TO_JETTON", gramUsdtCopy("TON_TO_JETTON").tab]] as const)
          : ([["TON_TO_JETTON", `Buy ${entry.symbol}`], ["JETTON_TO_TON", `Sell ${entry.symbol}`]] as const)
        ).map(([d, label]) => (
          <button
            key={d}
            type="button"
            role="tab"
            aria-selected={direction === d}
            data-testid={(gramWords ? d === "JETTON_TO_TON" : d === "TON_TO_JETTON") ? "ton-trade-buy" : "ton-trade-sell"}
            onClick={() => switchTo(d)}
            className={`h-11 rounded-[10px] text-sm font-black ${direction === d ? "bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] text-black" : "text-muted"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {/* SolPortal's own swap amount: Sell/Buy cards and a custom keypad.
          No Limit tab, no automatic quote — the receive card stays a dash
          until the explicit Get quote tap quotes the pinned pool. */}
      <div className="mt-2 rounded-card border border-[#e0b86a]/40 bg-[linear-gradient(180deg,rgba(224,184,106,0.09),transparent)] px-4 py-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-black tracking-widest text-[#ffd21f] uppercase">You pay</span>
          {buying && gramBalance ? (
            <span className="truncate text-xs tabular-nums text-muted" data-testid="ton-trade-balance">Balance {gramBalance} GRAM</span>
          ) : !buying && held ? (
            <span className="truncate text-xs font-semibold tabular-nums text-[#e0b86a]" data-testid="ton-trade-balance">You hold {held}</span>
          ) : <span className="text-xs text-muted">Balance checked at quote</span>}
        </div>
        <div className="mt-1 flex items-baseline gap-2">
          <span aria-live="polite" aria-label={`Amount ${amount || "0"} ${buying ? "GRAM" : entry.symbol}`} data-testid="ton-trade-amount" className={`min-w-0 flex-1 truncate bg-[linear-gradient(180deg,#fff3cf,#f0cd84_42%,#e0b86a_65%,#9a7434)] bg-clip-text font-black tabular-nums text-transparent drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)] ${amount.length > 12 ? "text-2xl" : "text-4xl"} ${amount ? "" : "opacity-45"}`}>{amount || "0"}</span>
          <span className="shrink-0 rounded-full border border-[#e0b86a]/50 px-3 py-1 text-sm font-black text-[#e0b86a]">{buying ? "GRAM" : entry.symbol}</span>
        </div>
      </div>
      <div className="relative z-10 -my-1 flex justify-center">
        <button type="button" data-testid="ton-trade-flip" aria-label={`Swap direction: sell ${buying ? entry.symbol : "GRAM"} and buy ${buying ? "GRAM" : entry.symbol}`} onClick={() => switchTo(buying ? "JETTON_TO_TON" : "TON_TO_JETTON")} className="grid size-11 place-items-center rounded-full border-2 border-[#f1d08e]/80 bg-[#ffd21f] text-black shadow-[0_6px_18px_rgba(0,0,0,0.45),inset_0_1px_0_rgb(255_255_255/0.35)] active:scale-95">
          <ArrowUpDown className="size-5" aria-hidden />
        </button>
      </div>
      <div className="rounded-card border border-line bg-surface px-4 py-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-black tracking-widest text-[#ffd21f] uppercase">You receive</span>
          {!buying && gramBalance ? <span className="truncate text-xs tabular-nums text-muted">Balance {gramBalance} GRAM</span>
            : buying && held ? <span className="truncate text-xs tabular-nums text-muted">You hold {held}</span> : null}
        </div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-2xl font-semibold text-muted" data-testid="ton-trade-receive">—</span>
          <span className="shrink-0 rounded-full border border-line px-3 py-1 text-sm font-black">{buying ? entry.symbol : "GRAM"}</span>
        </div>
        <p className="mt-1 text-[11px] text-muted">Exact amount and minimum come from the pinned pool when you tap Get quote.</p>
      </div>
      {quick.length ? (
        <div className="mt-2 flex gap-2" role="group" aria-label="Quick amounts">
          {quick.map((q) => (
            <button key={q.label} type="button" data-testid={`ton-trade-quick-${q.label}`} onClick={() => { setAmount(q.value); setError(null); }} className={`h-10 flex-1 rounded-control border text-sm font-black tabular-nums ${amount === q.value ? "border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "border-line bg-surface text-fg"}`}>
              {q.label}
            </button>
          ))}
        </div>
      ) : null}
      <div className="mt-2">
        <AmountKeypad
          value={amount}
          onChange={(next) => { setAmount(next); setError(null); }}
          decimals={buying ? 9 : entry.decimals}
          maxWholeDigits={buying ? 9 : 12}
          label={`Amount keypad, ${buying ? "GRAM" : entry.symbol}`}
        />
      </div>
      <div className="mt-2 rounded-card border border-[#2f6b4f]/70 bg-[#0d2018] px-4 py-2.5" data-testid="telegram-twin-jetton-check">
        <p className="text-sm font-black text-[#7be3b0]">Jetton Check</p>
        <p className="text-[11px] text-muted">Signals only — not a safety verdict</p>
      </div>
      <dl className="mt-2 space-y-1.5 rounded-card border border-[#e0b86a]/35 bg-black/50 px-4 py-3 text-xs" data-testid="telegram-twin-swap-route">
        <div className="flex justify-between"><dt className="text-muted">Route</dt><dd className="font-black">—</dd></div>
        <div className="flex justify-between"><dt className="text-muted">Price impact</dt><dd className="font-black">—</dd></div>
        <div className="flex justify-between"><dt className="text-muted">Min received</dt><dd className="font-black">Estimate, not guaranteed</dd></div>
        <div className="flex justify-between"><dt className="text-muted">Sell cap</dt><dd className="font-black">{DEDUST_TRADE_CAP_TON} GRAM est. + unit cap</dd></div>
      </dl>
      <p className="mt-2 text-xs text-muted">
        Buys up to {DEDUST_TRADE_CAP_TON} GRAM; sells up to {DEDUST_TRADE_CAP_TON} GRAM estimated receive and {entry.jettonCapText} {entry.symbol}, plus GRAM for gas. {venue} pinned pool — the quote is its price, not the chart&apos;s.{gramWords ? " SolPortal fee $0." : ""}
      </p>
      {buying || entry.id === "volya" ? <RiskNote entry={entry} /> : null}
      <p className="mt-2 text-xs text-muted" data-testid="ton-trade-auto-slippage"><strong className="text-[#e0b86a]">Auto slippage · 0.5% max.</strong> Price impact is already in the pool quote; your exact minimum received is calculated from it and shown before you confirm.</p>
      {/* Solid bar with a fade above it: the cap/risk/slippage lines scroll
          under this footer, and a hard edge sliced their descenders off
          mid-line on iPhone (commas read as periods). */}
      <div className="sticky bottom-0 mt-2 border-t border-[#e0b86a]/25 bg-bg pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] before:pointer-events-none before:absolute before:inset-x-0 before:-top-7 before:h-7 before:bg-[linear-gradient(to_top,var(--color-bg),transparent)] before:content-['']" data-testid="ton-trade-footer">
        {capError ? <p className="mb-2 text-sm font-semibold text-danger" data-testid="ton-trade-cap">{capError}</p> : null}
        {error ? <p className="mb-2 text-sm text-danger">{error}</p> : null}
        <PrimaryButton className="bg-[#ffd21f] font-black text-black shadow-[0_4px_24px_rgba(255,210,31,0.3)]" disabled={Boolean(busy) || Boolean(capError) || !keypadAmount(amount) || /^0(\.0*)?$/.test(keypadAmount(amount))} onClick={() => void prepare()}>{busy ?? "Get quote"}</PrimaryButton>
      </div>
    </div>
  );
}
