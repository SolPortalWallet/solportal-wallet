// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Full-screen Telegram TON Send (GRAM or official USDT): recipient, big amount on our own
 * keypad, review, one signed broadcast. Built to replace ton-send-panel.tsx and
 * ton-usdt-panel.tsx; NOT wired anywhere yet (Joe, 2026-12-13: X-ray and the buy screen land
 * first, Send is wired last).
 *
 * UI only. Preparing, signing, broadcasting and confirming go through the EXISTING clients
 * unchanged (prepareTonTransfer / executeTonTransfer, prepareUsdtTransfer /
 * executeUsdtTransfer), with the same caps, fee reserve, jetton gas, fee ceiling and the same
 * never-resend rule for an ambiguous broadcast. Amounts are bigint base units parsed by the
 * existing parseTonAmount / parseUsdtAmount; no floats. No network read happens on open: the
 * balances and any USD price come in as props from state the app already holds, and USD is
 * hidden without a real price (USDT is never assumed to be $1). No analytics, no logging.
 */
import { useState, type ReactNode } from "react";
import { ArrowLeft, Delete, Info, Lock, TriangleAlert } from "lucide-react";
import { mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { formatTon } from "@/lib/vela/ton-parse";
import { TON_SEND_CAP_TON, checkTonComment } from "@/lib/vela/ton-send";
import { USDT_SEND_CAP, formatUsdt } from "@/lib/vela/ton-jetton";
import { executeTonTransfer, prepareTonTransfer, tonTransferInFlight, type PreparedTonTransfer, type TonTransferPhase } from "@/lib/vela/ton-send-client";
import { executeUsdtTransfer, prepareUsdtTransfer, type PreparedUsdt } from "@/lib/vela/ton-jetton-client";
import { TON_NO_PHRASE_NOTE, type TonWalletState } from "@/lib/telegram/mode";
import {
  KEYPAD_KEYS, MEMO_WARNING, SEND_ASSET_CAP_LABEL, SEND_ASSET_DECIMALS, SEND_CHIPS, USDT_GAS_MESSAGE,
  amountMessage, amountState, balanceToBaseUnits, chipValue, destinationWarning, fromBaseUnits, keypadReduce,
  recipientState, sendMax, tonSendGate, usdValue, usdtGasState,
  type KeypadKey, type SendAsset, type SendBalances, type SendChip,
} from "@/lib/vela/ton-send-keypad";
import { MainnetUnlock } from "@/components/vela/mainnet-ui";
import { TonContactLabel, TonContactPicker } from "@/components/vela/ton-contacts";

const PHASE_TEXT: Record<SendAsset, Record<TonTransferPhase, string>> = {
  GRAM: {
    signing: "Signing on this device…",
    sending: "Sending…",
    confirming: "Waiting for TON to confirm…",
    confirming_unknown: "Answer lost — checking whether it landed. Don't send again…",
  },
  USDT: {
    signing: "Signing on this device…",
    sending: "Sending…",
    confirming: "Waiting for the USDT transfer to confirm…",
    confirming_unknown: "Answer lost — checking whether it landed. Don't send again…",
  },
};

type Step = "to" | "amount" | "review";
type Review = { asset: "GRAM"; p: PreparedTonTransfer } | { asset: "USDT"; p: PreparedUsdt };

export type TonSendScreenProps = {
  /** This wallet's friendly TON address; null while there is none (locked, private key, loading). */
  from: string | null;
  walletState: TonWalletState;
  /** The mainnet keypair is unlocked on this device. */
  unlocked: boolean;
  initialAsset?: SendAsset;
  /** GRAM balance already in app state ("12.5" from /api/chain-balance). null/undefined = unknown. */
  gramBalance?: string | null;
  /** USDT micro-units already in app state. null/undefined = unknown. */
  usdtUnits?: string | null;
  /** A real USD price per whole coin already in app state, as an exact decimal string. Omitted = USD hidden. */
  usdPrice?: Partial<Record<SendAsset, string | null>>;
  /** Called after a send resolves, and on "Refresh TON activity" (Home refetches). */
  onDone: () => void;
  onClose: () => void;
};

const gold = "border border-[#e0b86a]/30 bg-[linear-gradient(160deg,#1d1a14_0%,#15130f_60%,#211b11_100%)] shadow-[0_1px_0_rgb(255_255_255/0.06)_inset,0_10px_24px_-18px_rgb(224_184_106/0.7)]";
const goldButton = "flex h-12 w-full items-center justify-center rounded-control border border-[#f1d08e]/70 bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] px-4 text-base font-semibold text-black shadow-[0_1px_0_rgb(255_255_255/0.35)_inset,0_8px_20px_-10px_rgb(224_184_106/0.65)] active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40";
const ghostButton = "flex h-12 w-full items-center justify-center rounded-control border border-white/10 bg-white/[0.03] px-4 text-base font-medium text-fg active:bg-white/5 disabled:opacity-40";

export function TonSendScreen(props: TonSendScreenProps) {
  const gate = tonSendGate(props.walletState, props.unlocked);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Send"
      data-testid="ton-send-screen"
      className="safe-header fixed inset-y-0 left-1/2 z-50 flex w-full max-w-lg -translate-x-1/2 flex-col bg-[#0B0A09] lg:left-0 lg:w-112 lg:translate-x-0"
    >
      <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(420px_220px_at_50%_0%,rgb(224_184_106/0.12),transparent_70%)]" />
      {gate === "ready" && props.from ? (
        <SendFlow {...props} from={props.from} />
      ) : (
        <Frame title="Send" onBack={props.onClose} backLabel="Close">
          <div className="px-5 pt-6" data-testid={`ton-send-gate-${gate}`}>
            {gate === "locked" ? (
              <>
                <p className="flex items-center gap-2 text-sm text-fg"><Lock className="size-4 shrink-0" aria-hidden /> Unlock your wallet to send.</p>
                <MainnetUnlock variant="page" purpose="send from your TON wallet" />
              </>
            ) : gate === "no-phrase" ? (
              <p className="text-sm text-pretty text-fg" data-testid="ton-send-no-phrase">{TON_NO_PHRASE_NOTE}</p>
            ) : (
              <p className="text-sm text-muted">Making your TON address on this device…</p>
            )}
          </div>
        </Frame>
      )}
    </div>
  );
}

function Frame({ title, onBack, backLabel, children, footer }: { title: string; onBack: () => void; backLabel: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 px-2">
        <button type="button" aria-label={backLabel} onClick={onBack} className="grid size-11 place-items-center rounded-full text-fg active:bg-white/5">
          <ArrowLeft className="size-5" aria-hidden />
        </button>
        <h1 className="text-base font-extrabold tracking-wide">{title}</h1>
        <span className="size-11" aria-hidden />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      {footer ? <div className="shrink-0 px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</div> : null}
    </div>
  );
}

function SendFlow({ from, initialAsset = "GRAM", gramBalance, usdtUnits, usdPrice, onDone, onClose }: TonSendScreenProps & { from: string }) {
  const [asset, setAsset] = useState<SendAsset>(initialAsset);
  const [step, setStep] = useState<Step>("to");
  const [to, setTo] = useState("");
  const [comment, setComment] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [result, setResult] = useState<string | null>(null);
  // Set when a send could not be confirmed: no new send from this screen until the user
  // refreshes TON activity, because the send may have gone through (same rule as the panels).
  const [sendUnknown, setSendUnknown] = useState(false);

  const balances: SendBalances = {
    gramNano: balanceToBaseUnits(gramBalance, 9),
    usdtUnits: balanceToBaseUnits(usdtUnits, 0),
  };
  const recipient = recipientState(to, from);
  const memo = checkTonComment(comment);
  const amt = amountState(asset, amount, balances);
  const gas = asset === "USDT" ? usdtGasState(balances.gramNano) : "ok";
  const max = sendMax(asset, balances);
  const price = usdPrice?.[asset] ?? null;
  const decimals = SEND_ASSET_DECIMALS[asset];

  function pickAsset(next: SendAsset) {
    if (next === asset || busy) return;
    setAsset(next);
    setAmount(""); // decimals differ; never carry an amount across assets
    setError(null);
  }

  async function prepare() {
    if (busy || sendUnknown || amt.kind !== "ok" || !recipient.ok || !memo.ok) return;
    setError(null);
    setBusy("Checking the wallet…");
    try {
      if (asset === "GRAM") setReview({ asset, p: await prepareTonTransfer({ from, destination: recipient.address, amountNano: amt.units, comment }) });
      else setReview({ asset, p: await prepareUsdtTransfer({ from, destination: recipient.address, amountUnits: amt.units, comment }) });
      setStep("review");
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn't check the wallet."); }
    finally { setBusy(null); }
  }

  async function send() {
    if (!review || busy || tonTransferInFlight() || sendUnknown) return;
    setError(null);
    setBusy("Signing on this device…");
    const phases = PHASE_TEXT[review.asset];
    try {
      const r = review.asset === "GRAM"
        ? await executeTonTransfer({
          from, destination: review.p.to, amountNano: review.p.amountNano, comment: review.p.comment,
          expectedState: review.p.state, onPhase: (phase) => setBusy(phases[phase]),
        })
        : await executeUsdtTransfer({
          from, destination: review.p.to, amountUnits: review.p.amountUnits, comment: review.p.comment,
          expectedState: review.p.state, onPhase: (phase) => setBusy(phases[phase]),
        });
      const shown = review.asset === "GRAM" ? `${formatTon(review.p.amountNano.toString())} GRAM` : `${formatUsdt(review.p.amountUnits.toString())} USDT`;
      if (r.status === "confirmed") { setResult(`Sent ${shown}. Transaction ${r.hash.slice(0, 12)}…`); setAmount(""); onDone(); }
      else if (r.status === "failed") { setResult("The wallet processed the message but the transfer didn't go out. Check activity before trying again."); setAmount(""); onDone(); }
      else if (r.status === "expired") { setResult("The signed message expired without landing. Check activity, then you can try again."); setAmount(""); onDone(); }
      // No onDone here: activity is refreshed only by the user's own tap below, which is
      // also what unblocks this screen. Never a try-again message on no evidence.
      else { setSendUnknown(true); setResult("Couldn't confirm this send. It may have gone through. Check your TON activity before sending again."); }
    } catch (e) { setError(await mainnetErrText(e)); }
    finally { setBusy(null); }
  }

  function refreshActivity() {
    onDone();
    setSendUnknown(false);
    setReview(null);
    setAmount(""); // no prefilled resend of a send that may have gone through
    setResult(null);
    setStep("amount");
  }

  if (result) return (
    <Frame title="Send" onBack={onClose} backLabel="Close" footer={
      sendUnknown
        ? <button type="button" className={goldButton} onClick={refreshActivity}>Refresh TON activity</button>
        : <button type="button" className={ghostButton} onClick={onClose}>Done</button>
    }>
      <div className={`mx-4 mt-6 rounded-card p-5 ${gold}`}>
        <p className="text-base text-pretty" data-testid="ton-send-screen-result">{result}</p>
      </div>
    </Frame>
  );

  if (step === "review" && review) {
    const p = review.p;
    const shownAmount = review.asset === "GRAM" ? formatTon(review.p.amountNano.toString()) : formatUsdt(review.p.amountUnits.toString());
    const units = review.asset === "GRAM" ? review.p.amountNano : review.p.amountUnits;
    const usd = usdValue(units, SEND_ASSET_DECIMALS[review.asset], usdPrice?.[review.asset]);
    // Destination state comes only from the existing GRAM prepare read; USDT prepare reads none, so no guess.
    const destWarn = review.asset === "GRAM" ? destinationWarning(review.p.state.destinationState, review.p.bounceable) : null;
    return (
      <Frame title={`Review ${review.asset} send`} onBack={() => { if (!busy) { setReview(null); setStep("amount"); } }} backLabel="Back" footer={
        <button type="button" className={goldButton} disabled={Boolean(busy)} onClick={() => void send()} data-testid="ton-send-screen-send">{busy ?? `Send ${review.asset}`}</button>
      }>
        <div className="px-4 pb-4" data-testid="ton-send-screen-review">
          <div className={`mt-2 rounded-card p-5 text-center ${gold}`}>
            <p className="text-xs font-bold tracking-widest text-[#e0b86a] uppercase">You send</p>
            <p className="mt-1 text-4xl font-extrabold tabular-nums break-all">{shownAmount} <span className="text-2xl text-[#e0b86a]">{review.asset}</span></p>
            {review.asset === "USDT" ? <p className="mt-1 text-xs text-muted">Tether USD on TON</p> : null}
            {usd ? <p className="mt-1 text-sm text-muted tabular-nums" data-testid="ton-send-usd">≈ {usd}</p> : null}
          </div>
          <dl className={`mt-3 space-y-3 rounded-card p-4 text-sm ${gold}`}>
            <div>
              <dt className="text-xs font-bold text-muted">To (full address)</dt>
              <dd><TonContactLabel address={p.to} /><span className="font-mono text-[13px] break-all" data-testid="ton-send-review-address">{p.to}</span></dd>
            </div>
            {p.comment ? <div><dt className="text-xs font-bold text-muted">Comment (public)</dt><dd className="break-words">{p.comment}</dd></div> : null}
            {review.asset === "GRAM"
              ? <div><dt className="text-xs font-bold text-muted">Network fee</dt><dd>Paid on top of the amount. The fee is estimated before broadcast; the send is refused if the estimate is over 0.05 GRAM or can&apos;t be checked.</dd></div>
              : <div><dt className="text-xs font-bold text-muted">Gas and fee</dt><dd>0.1 GRAM attached for jetton gas, unused gas comes back. The network fee is estimated before broadcast and the send is refused if the estimate is over 0.05 GRAM or can&apos;t be checked.</dd></div>}
            <div>
              <dt className="text-xs font-bold text-muted">Beta cap</dt>
              <dd>{review.asset === "GRAM"
                ? <>Up to {TON_SEND_CAP_TON} GRAM per send, fee on top. {review.p.state.state === "uninitialized" ? "This first send also deploys your TON wallet." : ""}</>
                : <>Up to {USDT_SEND_CAP} USDT per send.</>}</dd>
            </div>
          </dl>
          {destWarn ? <Warn testId="ton-send-dest-warning">{destWarn}</Warn> : null}
          <Warn testId="ton-send-memo-warning">{MEMO_WARNING}</Warn>
          <p className="mt-3 text-xs text-pretty text-muted">Sends on TON are final. Check the full address above, character by character.</p>
          {error ? <p className="mt-3 text-sm text-danger" role="alert">{error}</p> : null}
        </div>
      </Frame>
    );
  }

  if (step === "amount") {
    const msg = amountMessage(asset, amt);
    const usd = amt.kind !== "empty" && amt.kind !== "invalid" ? usdValue(amt.units, decimals, price) : null;
    const shown = amount === "" ? "0" : amount;
    const size = shown.length <= 7 ? "text-6xl" : shown.length <= 11 ? "text-5xl" : "text-4xl";
    const balanceUnits = asset === "GRAM" ? balances.gramNano : balances.usdtUnits;
    const canContinue = amt.kind === "ok" && !busy && !sendUnknown;
    return (
      <Frame title={`Send ${asset}`} onBack={() => { setError(null); setStep("to"); }} backLabel="Back" footer={
        <button type="button" className={goldButton} disabled={!canContinue} onClick={() => void prepare()} data-testid="ton-send-continue">{busy ?? "Review"}</button>
      }>
        <div className="flex min-h-full flex-col px-4">
          <p className="truncate text-center text-xs text-muted">To <span className="font-mono">{recipient.ok ? `${recipient.address.slice(0, 6)}…${recipient.address.slice(-6)}` : ""}</span></p>
          <div className="flex min-h-[7.5rem] flex-1 flex-col items-center justify-center py-2" aria-live="polite">
            <p className={`max-w-full text-center font-extrabold tabular-nums break-all ${size} ${amount === "" ? "text-white/30" : ""}`} data-testid="ton-send-amount">
              {shown}
            </p>
            <p className="mt-1 text-lg font-bold tracking-wide text-[#e0b86a]">{asset}</p>
            {usd ? <p className="mt-1 text-sm text-muted tabular-nums" data-testid="ton-send-usd">≈ {usd}</p> : null}
          </div>
          <p className="text-center text-xs text-muted tabular-nums" data-testid="ton-send-balance">
            {balanceUnits === null
              ? `Balance unavailable here — checked fresh at review`
              : `Balance ${fromBaseUnits(balanceUnits, decimals)} ${asset}${max !== null ? ` · Max ${fromBaseUnits(max, decimals)}` : ""}`}
            {` · cap ${SEND_ASSET_CAP_LABEL[asset]} ${asset}`}
          </p>
          {max !== null ? (
            <div className="mt-2 grid grid-cols-4 gap-2" data-testid="ton-send-chips">
              {SEND_CHIPS.map((c: SendChip) => {
                const v = chipValue(asset, c, balances);
                return (
                  <button key={String(c)} type="button" disabled={v === null || Boolean(busy)} onClick={() => v !== null && setAmount(v)}
                    className={`h-9 rounded-full text-sm font-bold active:scale-[0.97] disabled:opacity-35 ${gold} ${c === "max" ? "text-[#e0b86a]" : ""}`}>
                    {c === "max" ? "Max" : `${c}%`}
                  </button>
                );
              })}
            </div>
          ) : null}
          <p className="mt-2 min-h-5 text-center text-sm text-pretty text-danger" role="alert" data-testid="ton-send-amount-message">{msg ?? error ?? ""}</p>
          <div className="mt-1 grid grid-cols-3 gap-2 pb-1" data-testid="ton-send-keypad">
            {KEYPAD_KEYS.map((k: KeypadKey) => (
              <button key={k} type="button" disabled={Boolean(busy)} aria-label={k === "back" ? "Delete" : k === "." ? "Decimal point" : k}
                onClick={() => setAmount((v) => keypadReduce(asset, v, k))}
                className={`grid h-[3.25rem] place-items-center rounded-2xl text-2xl font-semibold tabular-nums select-none active:scale-[0.97] active:brightness-125 ${gold}`}>
                {k === "back" ? <Delete className="size-6 text-[#e0b86a]" aria-hidden /> : k}
              </button>
            ))}
          </div>
        </div>
      </Frame>
    );
  }

  // step === "to"
  const toReady = recipient.ok && memo.ok && !(asset === "USDT" && gas === "short");
  return (
    <Frame title="Send" onBack={onClose} backLabel="Close" footer={
      <button type="button" className={goldButton} disabled={!toReady} onClick={() => { setError(null); setStep("amount"); }} data-testid="ton-send-to-continue">Continue</button>
    }>
      <div className="px-4 pb-4">
        <div role="radiogroup" aria-label="Coin" className={`grid grid-cols-2 gap-1 rounded-full p-1 ${gold}`}>
          {(["GRAM", "USDT"] as const).map((a) => (
            <button key={a} type="button" role="radio" aria-checked={asset === a} onClick={() => pickAsset(a)}
              className={`h-10 rounded-full text-sm font-extrabold tracking-wide ${asset === a ? "bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] text-black" : "text-fg"}`}>
              {a === "GRAM" ? "GRAM" : "USDT · Tether"}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-pretty text-muted">
          {asset === "GRAM"
            ? `Beta cap ${TON_SEND_CAP_TON} GRAM per send, network fee on top.`
            : `Tether USD on TON. Beta cap ${USDT_SEND_CAP} USDT per send, plus GRAM for gas.`} Check the address and any exchange memo carefully.
        </p>
        {asset === "USDT" && gas === "short" ? <Warn testId="ton-send-gas-short">{USDT_GAS_MESSAGE}</Warn> : null}

        <label className="mt-4 block text-xs font-bold text-muted" htmlFor="ton-send-to">Recipient&apos;s TON address</label>
        <textarea id="ton-send-to" rows={2} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={to}
          onChange={(e) => setTo(e.target.value)} placeholder="UQ… or EQ…"
          className="mt-1 w-full resize-none rounded-control border border-[#e0b86a]/30 bg-black/40 px-3 py-2.5 font-mono text-[16px] break-all" />
        {recipient.ok ? <TonContactLabel address={recipient.address} /> : null}
        {!recipient.ok && recipient.error ? <p className="mt-1.5 text-sm text-danger" role="alert" data-testid="ton-send-to-error">{recipient.error}</p> : null}
        <TonContactPicker onPick={setTo} />

        <label className="mt-4 block text-xs font-bold text-muted" htmlFor="ton-send-comment">Comment / memo (optional, public)</label>
        <input id="ton-send-comment" autoComplete="off" value={comment} onChange={(e) => setComment(e.target.value)}
          className="mt-1 h-11 w-full rounded-control border border-[#e0b86a]/30 bg-black/40 px-3 text-[16px]" />
        {!memo.ok ? <p className="mt-1.5 text-sm text-danger" role="alert">{memo.error}</p> : null}
        <Warn testId="ton-send-memo-note">{MEMO_WARNING}</Warn>
      </div>
    </Frame>
  );
}

function Warn({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <p className="mt-3 flex gap-2 rounded-control border border-[#e0b86a]/35 bg-[#e0b86a]/[0.06] px-3 py-2.5 text-xs text-pretty text-fg" data-testid={testId}>
      {testId.includes("warning") || testId.includes("gas") ? <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-[#e0b86a]" aria-hidden /> : <Info className="mt-0.5 size-3.5 shrink-0 text-[#e0b86a]" aria-hidden />}
      <span>{children}</span>
    </p>
  );
}

export default TonSendScreen;
