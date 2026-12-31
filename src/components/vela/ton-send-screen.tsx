// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Full-screen Telegram TON Send (GRAM or official USDT): recipient, big amount on our own
 * keypad, review, one signed broadcast. TON Home's only Send: Home's Send opens it on GRAM and
 * the Market USDT coin sheet's Send USDT on USDT (lib/vela/ton-send-entry.ts). It replaced the
 * old ton-send-panel.tsx / ton-usdt-panel.tsx, which are deleted.
 *
 * UI only. Preparing, signing, broadcasting and confirming go through the EXISTING clients
 * unchanged (prepareTonTransfer / executeTonTransfer, prepareUsdtTransfer /
 * executeUsdtTransfer), with the same caps, fee reserve, jetton gas, fee ceiling and the same
 * never-resend rule for an ambiguous broadcast. Amounts are bigint base units parsed by the
 * existing parseTonAmount / parseUsdtAmount; no floats. The keypad is the shared AmountKeypad
 * from the buy screen; all flow rules (wallet switch reset, unknown-outcome lock, busy
 * navigation, review invalidation) live in lib/vela/ton-send-flow.ts. An unknown outcome is
 * persisted per wallet (lib/vela/ton-send-lock.ts, localStorage on this device), written before
 * the broadcast, and blocks that wallet's sends until Refresh proves the signed message can no
 * longer land (seqno past it, or two agreeing state reads a few seconds apart with chain time past
 * its validUntil). A client `expired` (device clock) is not proof: it shows "Not confirmed yet"
 * and keeps the lock. A lock this device can't read
 * is cleared only through the explicit recovery below (check activity, then acknowledge that a
 * duplicate send is possible). No network read happens on open: the
 * balances and any USD price come in as props from state the app already holds, and USD is
 * hidden without a real price (USDT is never assumed to be $1). No analytics, no logging.
 */
import { useEffect, useReducer, useState, type ReactNode } from "react";
import { ArrowLeft, ExternalLink, Info, Lock, TriangleAlert } from "lucide-react";
import { mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { formatTon } from "@/lib/vela/ton-parse";
import { TON_SEND_CAP_TON, checkTonComment } from "@/lib/vela/ton-send";
import { formatPinnedUnits } from "@/lib/vela/ton-jetton-registry";
import { executeTonTransfer, prepareTonTransfer, tonSendApi, tonTransferInFlight } from "@/lib/vela/ton-send-client";
import { executeJettonTransfer, prepareJettonTransfer } from "@/lib/vela/ton-jetton-client";
import { TON_NO_PHRASE_NOTE, type TonWalletState } from "@/lib/telegram/mode";
import {
  MEMO_WARNING, SEND_ASSET_CAP_LABEL, SEND_ASSET_DECIMALS, SEND_ASSET_MAX_WHOLE, USDT_GAS_MESSAGE,
  amountMessage, amountState, balanceToBaseUnits, destinationWarning, fromBaseUnits, recipientState, sendAssetBalance,
  sendAssetName, sendAssetSymbol, sendChipOptions, sendMax, tonSendGate, usdValue, usdtGasState, visibleSendAssets,
  type SendAsset, type SendBalances,
} from "@/lib/vela/ton-send-rules";
import {
  DUPLICATE_ACK_TEXT, canClose, canLeave, initialSendState, lockOpen, runCheckActivity, runPrepare, runRecover, runRefresh, runSend,
  sendBlock, sendReducer, toReady, type SendDeps,
} from "@/lib/vela/ton-send-flow";
import { tonSendLocks } from "@/lib/vela/ton-send-lock";
import { AmountKeypad } from "@/components/vela/amount-keypad";
import { MainnetUnlock } from "@/components/vela/mainnet-ui";
import { TonContactLabel, TonContactPicker } from "@/components/vela/ton-contacts";
import { CopyAddressButton, PasteAddressButton } from "@/components/vela/address-actions";

/** The real, existing clients. Tests drive the same controller with mocks (ton-send-flow.test.ts). */
const REAL_DEPS: SendDeps = {
  prepareTon: (input) => prepareTonTransfer(input),
  prepareJetton: (input) => prepareJettonTransfer(input),
  executeTon: (input) => executeTonTransfer(input),
  executeJetton: (input) => executeJettonTransfer(input),
  inFlight: tonTransferInFlight,
  errText: mainnetErrText,
  lock: tonSendLocks,
  // The existing /api/ton-send state read (no destination): seqno + the chain's syncUtime, or a throw when unreadable.
  readState: async (from) => {
    const r = (await tonSendApi({ action: "state", address: from })) as { seqno?: unknown; syncUtime?: unknown } | null;
    if (typeof r?.seqno !== "number" || !Number.isSafeInteger(r.seqno) || r.seqno < 0) return null;
    const syncUtime = typeof r.syncUtime === "number" && Number.isSafeInteger(r.syncUtime) && r.syncUtime > 0 ? r.syncUtime : null;
    return { seqno: r.seqno, syncUtime };
  },
  // The pause between the two state reads an expiry unlock needs (runRefresh).
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // Module-level, so it also spans a remount mid-attempt.
  gate: { held: false },
};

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
  /** Other pinned jetton units already in app state, by asset. Missing = unknown. */
  jettonUnits?: Partial<Record<SendAsset, string | null>>;
  /** A real USD price per whole coin already in app state, as an exact decimal string. Omitted = USD hidden. */
  usdPrice?: Partial<Record<SendAsset, string | null>>;
  /** Called after a send resolves, and after "Refresh TON activity" clears an unknown outcome (Home refetches). */
  onDone: () => void;
  onClose: () => void;
};

// Premium skin only (Joe, 2026-12-13 phone screenshot: wired Send worked but looked basic).
// Same engraved-gold language as Market banners, premium Receive and the buy keypad: bundled
// wallet art, the exact SolPortal mark, deep inset trays and thick type. No handler, rule,
// cap, lock or signer behavior lives in these classes.
const gold = "border-2 border-[#e0b86a]/50 bg-[radial-gradient(120%_150%_at_50%_0%,rgba(224,184,106,0.17),transparent_55%),linear-gradient(165deg,#241c10_0%,#14110b_58%,#1e170d_100%)] shadow-[inset_0_1px_0_rgba(240,205,132,0.32),inset_0_0_28px_rgba(0,0,0,0.5),0_14px_34px_-18px_rgba(224,184,106,0.55)]";
const goldButton = "flex min-h-14 w-full items-center justify-center rounded-[18px] border-2 border-[#f1d08e]/80 bg-[linear-gradient(180deg,#f7dd9f_0%,#e0b86a_52%,#bd8f3e_100%)] px-4 py-3 text-lg leading-snug font-black tracking-wide text-black shadow-[inset_0_1px_0_rgba(255,255,255,0.55),inset_0_-10px_18px_rgba(122,84,24,0.35),0_12px_28px_-12px_rgba(224,184,106,0.8)] active:scale-[0.98] motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-55";
const ghostButton = "flex min-h-14 w-full items-center justify-center rounded-[18px] border-2 border-[#e0b86a]/45 bg-[linear-gradient(180deg,rgba(240,205,132,0.13),rgba(224,184,106,0.04)_48%,rgba(0,0,0,0.4))] px-4 py-3 text-base leading-snug font-black text-[#f3e3bd] shadow-[inset_0_1px_0_rgba(240,205,132,0.3),inset_0_-8px_16px_rgba(0,0,0,0.45)] active:border-[#e0b86a]/80 disabled:opacity-40";
const field = "w-full rounded-[18px] border-2 border-[#e0b86a]/40 bg-[linear-gradient(180deg,rgba(0,0,0,0.62),rgba(28,22,13,0.92))] px-4 text-[16px] leading-relaxed text-white shadow-[inset_0_2px_10px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(240,205,132,0.12)] outline-none placeholder:text-white/35 focus:border-[#e0b86a]";
const fieldLabel = "block text-[11px] font-black tracking-[0.2em] text-[#e0b86a] uppercase";
const goldText = "bg-[linear-gradient(180deg,#fff3cf_0%,#f0cd84_38%,#e0b86a_62%,#9a7434_100%)] bg-clip-text text-transparent drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)]";

export function TonSendScreen(props: TonSendScreenProps) {
  const gate = tonSendGate(props.walletState, props.unlocked);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Send"
      data-testid="ton-send-screen"
      className="safe-header fixed inset-y-0 left-1/2 z-50 flex w-full max-w-lg -translate-x-1/2 flex-col bg-[radial-gradient(520px_300px_at_50%_-60px,rgba(224,184,106,0.16),transparent_70%),linear-gradient(180deg,#14100a_0%,#0B0A09_34%,#0d0a06_100%)] lg:left-0 lg:w-112 lg:translate-x-0"
    >
      <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(420px_220px_at_50%_0%,rgb(224_184_106/0.12),transparent_70%)]" />
      {gate === "ready" && props.from ? (
        <SendFlow {...props} from={props.from} />
      ) : (
        <Frame title="Send" onBack={props.onClose} backLabel="Close">
          <div className={`mx-4 mt-5 rounded-card p-5 ${gold}`} data-testid={`ton-send-gate-${gate}`}>
            {gate === "locked" ? (
              <>
                <p className="flex items-center gap-2 text-base font-black text-fg"><Lock className="size-5 shrink-0 text-[#e0b86a]" aria-hidden /> Unlock your wallet to send.</p>
                <MainnetUnlock variant="page" purpose="send from your TON wallet" />
              </>
            ) : gate === "no-phrase" ? (
              <p className="text-base leading-relaxed font-bold text-pretty text-fg" data-testid="ton-send-no-phrase">{TON_NO_PHRASE_NOTE}</p>
            ) : (
              <p className="text-base font-bold text-[#f3e3bd]">Making your TON address on this device…</p>
            )}
          </div>
        </Frame>
      )}
    </div>
  );
}

function Frame({ title, onBack, backLabel, children, footer, backDisabled = false }: { title: string; onBack: () => void; backLabel: string; children: ReactNode; footer?: ReactNode; backDisabled?: boolean }) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <header className="relative flex min-h-[76px] shrink-0 items-center justify-between gap-2 overflow-hidden border-b-2 border-[#e0b86a]/45 bg-[#12100c] px-3 py-2 shadow-[0_10px_30px_-16px_rgba(224,184,106,0.6)]">
        <img src="/more-art/wallets.webp" alt="" aria-hidden draggable={false} className="pointer-events-none absolute inset-0 size-full object-cover object-right opacity-45" />
        <span aria-hidden className="absolute inset-0 bg-[linear-gradient(90deg,rgba(7,5,3,0.97)_0%,rgba(7,5,3,0.84)_58%,rgba(7,5,3,0.35)_100%)]" />
        <button type="button" aria-label={backLabel} disabled={backDisabled} onClick={() => { if (!backDisabled) onBack(); }} data-testid="ton-send-back" className="relative grid size-11 shrink-0 place-items-center rounded-full border-2 border-[#e0b86a]/55 bg-black/55 text-[#f0cd84] shadow-[inset_0_1px_0_rgba(240,205,132,0.35)] active:border-[#e0b86a] disabled:opacity-30">
          <ArrowLeft className="size-5" aria-hidden />
        </button>
        <div className="relative min-w-0 text-center">
          <p className="text-[9px] font-black tracking-[0.28em] text-[#e0b86a] uppercase">SolPortal · <span className="rounded-full border border-[#e0b86a]/70 px-2 py-0.5 text-[#f7efdd]">TELEGRAM</span></p>
          <h1 className="truncate text-xl leading-tight font-black tracking-wide text-white">{title}</h1>
        </div>
        <img src="/solportal-mark.jpg" alt="" aria-hidden draggable={false} className="relative size-11 shrink-0 rounded-2xl border-2 border-[#e0b86a]/70 object-cover shadow-[0_8px_24px_rgba(0,0,0,0.55)]" />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      {footer ? <div className="shrink-0 border-t border-[#e0b86a]/25 bg-[#0d0a06]/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-14px_30px_-18px_rgba(224,184,106,0.5)]">{footer}</div> : null}
    </div>
  );
}

function SendFlow({ from, initialAsset = "GRAM", gramBalance, usdtUnits, jettonUnits, usdPrice, onDone, onClose }: TonSendScreenProps & { from: string }) {
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [assetQuery, setAssetQuery] = useState("");
  const [stored, dispatch] = useReducer(sendReducer, undefined, () => initialSendState(from, initialAsset, lockOpen(REAL_DEPS.lock.read(from))));
  // A wallet switch resets recipient, amount, review, result and error, and opens on that
  // wallet's persisted unknown-send lock if it has one. The render below never shows the old
  // wallet's state, even for the one frame before the reset.
  useEffect(() => { dispatch({ type: "wallet", from, locked: lockOpen(REAL_DEPS.lock.read(from)) }); }, [from]);
  const s = stored.from === from ? stored : initialSendState(from, stored.asset, lockOpen(REAL_DEPS.lock.read(from)));
  // The existing in-flight flag has no subscription; re-read it on a light tick (no network).
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1500); return () => clearInterval(t); }, []);
  const inFlight = REAL_DEPS.inFlight();

  const balances: SendBalances = {
    gramNano: balanceToBaseUnits(gramBalance, 9),
    usdtUnits: balanceToBaseUnits(usdtUnits, 0),
    jettonUnits: Object.fromEntries(
      Object.entries(jettonUnits ?? {}).map(([a, v]) => [a, balanceToBaseUnits(v, 0)]),
    ),
  };
  const asset = s.asset;
  const symbol = sendAssetSymbol(asset);
  const busy = s.busy;
  const recipient = recipientState(s.to, from);
  const memo = checkTonComment(s.comment);
  const amt = amountState(asset, s.amount, balances);
  const gas = asset !== "GRAM" ? usdtGasState(balances.gramNano) : "ok";
  const max = sendMax(asset, balances);
  const price = usdPrice?.[asset] ?? null;
  const decimals = SEND_ASSET_DECIMALS[asset];
  const block = sendBlock(s, inFlight);
  const leave = canLeave(s);
  const back = () => dispatch({ type: "back" });

  if (s.result) return (
    <Frame title="Send" onBack={onClose} backLabel="Close" backDisabled={s.unknown ? !canClose(s) : !leave} footer={
      s.unknown && s.corrupt
        ? <button type="button" className={goldButton} disabled={Boolean(busy) || !s.activityChecked || !s.duplicateAck} onClick={() => void runRecover(s, from, REAL_DEPS, dispatch, onDone)} data-testid="ton-send-recover">{busy ?? "Clear this wallet's send record"}</button>
        : s.unknown
          ? <button type="button" className={goldButton} disabled={Boolean(busy)} onClick={() => void runRefresh(s, from, REAL_DEPS, dispatch, onDone)} data-testid="ton-send-refresh">{busy ?? "Refresh TON activity"}</button>
          : <button type="button" className={ghostButton} onClick={onClose}>Done</button>
    }>
      <div className={`mx-4 mt-6 rounded-card p-5 ${gold}`}>
        <p className="text-lg leading-relaxed font-black text-pretty" data-testid="ton-send-screen-result">{s.result}</p>
      </div>
      {s.unknown && s.corrupt ? (
        <div className="mx-4 mt-3 space-y-3" data-testid="ton-send-recovery">
          <Warn testId="ton-send-recovery-warning">This device&apos;s record of the earlier send can&apos;t be read, so TON can&apos;t tell us whether it landed. Check your TON activity for this wallet before clearing it.</Warn>
          {/* The existing activity path: Home refetches balance + activity (onDone) and the wallet's explorer page opens, as on TON Home. */}
          <a href={`https://tonviewer.com/${from}`} target="_blank" rel="noreferrer" onClick={() => runCheckActivity(s, from, dispatch, onDone)}
            className={ghostButton} data-testid="ton-send-check-activity">
            Check TON activity <ExternalLink className="ml-1 size-4" aria-hidden />
          </a>
          <label className={`flex gap-3 rounded-control p-3 text-sm text-pretty ${gold} ${s.activityChecked ? "" : "opacity-40"}`}>
            <input type="checkbox" className="mt-0.5 size-4 shrink-0" disabled={!s.activityChecked || Boolean(busy)} checked={s.duplicateAck}
              onChange={(e) => dispatch({ type: "duplicate_ack", from, value: e.target.checked })} data-testid="ton-send-duplicate-ack" />
            <span>{DUPLICATE_ACK_TEXT}</span>
          </label>
        </div>
      ) : null}
      {s.unknown && s.error ? <p className="mx-4 mt-3 text-sm text-pretty text-danger" role="alert" data-testid="ton-send-error">{s.error}</p> : null}
    </Frame>
  );

  if (s.step === "review" && s.review) {
    const review = s.review;
    const p = review.p;
    const shownAmount = review.asset === "GRAM" ? formatTon(review.p.amountNano.toString()) : formatPinnedUnits(review.p.amountUnits.toString(), review.p.asset.decimals);
    const reviewSymbol = sendAssetSymbol(review.asset);
    const units = review.asset === "GRAM" ? review.p.amountNano : review.p.amountUnits;
    const usd = usdValue(units, SEND_ASSET_DECIMALS[review.asset], usdPrice?.[review.asset]);
    // Destination state comes only from the existing GRAM prepare read; USDT prepare reads none, so no guess.
    const destWarn = review.asset === "GRAM" ? destinationWarning(review.p.state.destinationState, review.p.bounceable) : null;
    return (
      <Frame title={`Review ${reviewSymbol} send`} onBack={back} backLabel="Back" backDisabled={!leave} footer={
        <button type="button" className={goldButton} disabled={Boolean(busy) || block !== null} onClick={() => void runSend(s, from, REAL_DEPS, dispatch, onDone)} data-testid="ton-send-screen-send">{busy ?? `Send ${reviewSymbol}`}</button>
      }>
        <div className="px-4 pb-4" data-testid="ton-send-screen-review">
          <div className={`mt-2 rounded-card p-5 text-center ${gold}`}>
            <p className="text-[11px] font-black tracking-[0.28em] text-[#e0b86a] uppercase">You send</p>
            <p className="mt-2 text-5xl leading-tight font-black tabular-nums break-all">{shownAmount} <span className="text-2xl text-[#e0b86a]">{reviewSymbol}</span></p>
            {review.asset !== "GRAM" ? <p className="mt-1 text-xs text-muted">{sendAssetName(review.asset)} on TON · master <span className="font-mono break-all">{review.p.asset.master}</span></p> : null}
            {usd ? <p className="mt-1 text-sm text-muted tabular-nums" data-testid="ton-send-usd">≈ {usd}</p> : null}
          </div>
          <dl className={`mt-3 space-y-4 rounded-card p-5 text-[15px] leading-relaxed ${gold}`}>
            <div>
              <dt className={fieldLabel}>To (full address)</dt>
              <dd><TonContactLabel address={p.to} /><span className="mt-1.5 block rounded-control border border-[#e0b86a]/35 bg-black/50 px-3 py-2.5 font-mono text-[13px] leading-relaxed break-all select-all" data-testid="ton-send-review-address">{p.to}</span><CopyAddressButton address={p.to} label="recipient address" className="mt-2" /></dd>
            </div>
            {p.comment ? <div><dt className={fieldLabel}>Comment (public)</dt><dd className="break-words">{p.comment}</dd></div> : null}
            {review.asset === "GRAM"
              ? <div><dt className={fieldLabel}>Network fee</dt><dd>Paid on top of the amount. The fee is estimated before broadcast; the send is refused if the estimate is over 0.05 GRAM or can&apos;t be checked.</dd></div>
              : <div><dt className={fieldLabel}>Gas and fee</dt><dd>0.1 GRAM attached for jetton gas, unused gas comes back. The network fee is estimated before broadcast and the send is refused if the estimate is over 0.05 GRAM or can&apos;t be checked.</dd></div>}
            <div>
              <dt className={fieldLabel}>Beta cap</dt>
              <dd>{review.asset === "GRAM"
                ? <>Up to {TON_SEND_CAP_TON} GRAM per send, fee on top. {review.p.state.state === "uninitialized" ? "This first send also deploys your TON wallet." : ""}</>
                : <>{review.p.ledger.betaCap}. SolPortal fee: $0. Recipient gets {review.p.ledger.recipientGets}. Left in wallet: {review.p.ledger.leftInWallet}.</>}</dd>
            </div>
          </dl>
          {destWarn ? <Warn testId="ton-send-dest-warning">{destWarn}</Warn> : null}
          <Warn testId="ton-send-memo-warning">{MEMO_WARNING}</Warn>
          <p className="mt-3 text-[13px] leading-relaxed font-bold text-pretty text-[#f3e3bd]">Sends on TON are final. Check the full address above, character by character.</p>
          {s.error ?? block ? <p className="mt-3 text-sm text-danger" role="alert" data-testid="ton-send-error">{s.error ?? block}</p> : null}
        </div>
      </Frame>
    );
  }

  if (s.step === "amount") {
    const msg = amountMessage(asset, amt);
    const usd = amt.kind !== "empty" && amt.kind !== "invalid" ? usdValue(amt.units, decimals, price) : null;
    const shown = s.amount === "" ? "0" : s.amount;
    const size = shown.length <= 7 ? "text-6xl" : shown.length <= 11 ? "text-5xl" : "text-4xl";
    const balanceUnits = sendAssetBalance(asset, balances);
    const chips = sendChipOptions(asset, balances);
    const canContinue = amt.kind === "ok" && !busy && block === null;
    return (
      <Frame title={`Send ${symbol}`} onBack={back} backLabel="Back" backDisabled={!leave} footer={
        <div className="grid grid-cols-2 gap-3" data-testid="telegram-twin-send-actions">
          <button type="button" className={ghostButton} disabled={!leave || Boolean(busy)} onClick={back}>Cancel</button>
          <button type="button" className={goldButton} disabled={!canContinue} onClick={() => void runPrepare(s, from, balances, REAL_DEPS, dispatch)} data-testid="ton-send-continue">{busy ?? "Review"}</button>
        </div>
      }>
        <div className="flex min-h-full flex-col px-4">
          <p className="mx-auto max-w-full truncate rounded-full border border-[#e0b86a]/35 bg-black/45 px-3 py-1.5 text-center text-xs font-black tracking-wide text-[#f3e3bd]">To <span className="font-mono">{recipient.ok ? `${recipient.address.slice(0, 6)}…${recipient.address.slice(-6)}` : ""}</span></p>
          <p className="mt-3 text-center text-sm font-black text-[#f0d49a]">Amount ({symbol})</p>
          <div className={`relative mt-2 flex min-h-[7.5rem] flex-1 flex-col items-center justify-center overflow-hidden rounded-card px-4 py-3 ${gold}`} aria-live="polite" data-testid="telegram-twin-send-amount">
            <span aria-hidden className="pointer-events-none absolute h-[78%] w-[92%] rounded-[50%] border border-[#e0b86a]/35" />
            <span aria-hidden className="pointer-events-none absolute h-[58%] w-[76%] rounded-[50%] border border-[#e0b86a]/25" />
            <p className={`max-w-full text-center leading-tight font-black tabular-nums break-all ${size} ${s.amount === "" ? "text-white/25" : goldText}`} data-testid="ton-send-amount">
              {shown}
            </p>
            <p className="relative mt-1 text-lg font-black tracking-[0.2em] text-[#e0b86a]">{symbol}</p>
            <p className="relative mt-1 text-xs font-black text-[#ffd21f]">Beta cap: {SEND_ASSET_CAP_LABEL[asset]} {symbol}{asset !== "GRAM" ? " · 25 GRAM of value" : ""}</p>
            {usd ? <p className="mt-1 text-sm text-muted tabular-nums" data-testid="ton-send-usd">≈ {usd}</p> : null}
          </div>
          <p className="mt-3 rounded-full border border-[#e0b86a]/35 bg-black/45 px-3 py-2 text-center text-xs leading-relaxed font-black text-[#f3e3bd] tabular-nums" data-testid="ton-send-balance">
            {balanceUnits === null
              ? `Balance unavailable here — checked fresh at review`
              : `Balance ${fromBaseUnits(balanceUnits, decimals)} ${symbol}${max !== null ? ` · Max ${fromBaseUnits(max, decimals)}` : ""}`}
            {` · cap ${SEND_ASSET_CAP_LABEL[asset]} ${symbol}`}
          </p>
          {chips.length > 0 ? (
            <div className="mt-2 grid grid-cols-4 gap-2" data-testid="ton-send-chips">
              {chips.map((c) => (
                <button key={String(c.chip)} type="button" disabled={Boolean(busy)} onClick={() => dispatch({ type: "amount", value: c.value })}
                  className={`h-11 rounded-full text-sm font-black active:scale-[0.97] motion-reduce:transition-none disabled:opacity-35 ${gold} ${c.chip === "max" ? "text-[#e0b86a]" : "text-[#f3e3bd]"}`}>
                  {c.label}
                </button>
              ))}
            </div>
          ) : null}
          <p className="mt-2 min-h-5 text-center text-sm text-pretty text-danger" role="alert" data-testid="ton-send-amount-message">{msg ?? s.error ?? block ?? ""}</p>
          {/* Presses while preparing/sending/unknown are ignored by sendReducer (tested), so the shared keypad needs no disabled prop. */}
          <div className="mt-1 pb-1">
            <AmountKeypad
              value={s.amount}
              onChange={(next) => dispatch({ type: "amount", value: next })}
              decimals={decimals}
              maxWholeDigits={SEND_ASSET_MAX_WHOLE[asset]}
              label={`${symbol} amount keypad`}
            />
          </div>
        </div>
      </Frame>
    );
  }

  // step === "to"
  const ready = toReady(s, gas === "short");
  return (
    <Frame title="Send" onBack={onClose} backLabel="Close" backDisabled={!leave} footer={
      <button type="button" className={goldButton} disabled={!ready || Boolean(busy)} onClick={() => dispatch({ type: "go", step: "amount" })} data-testid="ton-send-to-continue">Continue</button>
    }>
      <div className="px-4 pb-4">
        <label className="sr-only" htmlFor="ton-send-asset-search">Search coins</label>
        <input id="ton-send-asset-search" value={assetQuery} onChange={(e) => setAssetQuery(e.target.value)}
          placeholder="Search held coins, or find a jetton" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          className={`mt-1 h-12 ${field}`} data-testid="ton-send-asset-search" />
        <div role="radiogroup" aria-label="Coin" className={`mt-2 flex gap-1.5 overflow-x-auto rounded-[22px] p-1.5 ${gold}`}>
          {visibleSendAssets(balances, assetQuery, asset).map((a) => (
            <button key={a} type="button" role="radio" aria-checked={asset === a} disabled={Boolean(busy)} onClick={() => dispatch({ type: "asset", asset: a })}
              className={`h-12 shrink-0 rounded-[17px] px-4 text-base font-black tracking-wide ${asset === a ? "border border-[#f7dd9f]/80 bg-[linear-gradient(180deg,#f7dd9f_0%,#e0b86a_52%,#bd8f3e_100%)] text-black shadow-[inset_0_1px_0_rgba(255,255,255,0.55),0_8px_20px_-10px_rgba(224,184,106,0.85)]" : "text-[#f3e3bd] active:bg-white/5"}`}>
              {a === "USDT" ? "USDT · Tether" : sendAssetSymbol(a)}
            </button>
          ))}
        </div>
        <p className="mt-3 rounded-control border border-[#e0b86a]/30 bg-[#e0b86a]/[0.06] px-3 py-2.5 text-[13px] leading-relaxed font-bold text-pretty text-[#f3e3bd]">
          {asset === "GRAM"
            ? `Beta cap ${TON_SEND_CAP_TON} GRAM per send, network fee on top.`
            : `${sendAssetName(asset)} on TON. Beta cap ${SEND_ASSET_CAP_LABEL[asset]} ${symbol} and 25 GRAM of value per send, plus GRAM for gas.`} Check the address and any exchange memo carefully.
        </p>
        {asset !== "GRAM" && gas === "short" ? <Warn testId="ton-send-gas-short">{USDT_GAS_MESSAGE}</Warn> : null}
        {block ? <Warn testId="ton-send-in-flight-warning">{block}</Warn> : null}

        <div className="mt-5 flex items-center justify-between gap-3"><label className={fieldLabel} htmlFor="ton-send-to">Recipient&apos;s TON address</label><PasteAddressButton onPaste={(v) => { setPasteError(null); dispatch({ type: "to", value: v }); }} onError={setPasteError} /></div>
        <textarea id="ton-send-to" rows={2} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={s.to}
          onChange={(e) => dispatch({ type: "to", value: e.target.value })} placeholder="UQ… or EQ…"
          className={`mt-2 resize-none py-3 font-mono break-all ${field}`} />
        {pasteError ? <p className="mt-2 text-sm font-bold text-danger" role="alert">{pasteError}</p> : null}
        {recipient.ok ? <TonContactLabel address={recipient.address} /> : null}
        {!recipient.ok && recipient.error ? <p className="mt-2 text-sm leading-relaxed font-bold text-danger" role="alert" data-testid="ton-send-to-error">{recipient.error}</p> : null}
        <TonContactPicker onPick={(address) => dispatch({ type: "to", value: address })} />

        <label className={`mt-5 ${fieldLabel}`} htmlFor="ton-send-comment">Comment / memo (optional, public)</label>
        <input id="ton-send-comment" autoComplete="off" value={s.comment} onChange={(e) => dispatch({ type: "comment", value: e.target.value })}
          className={`mt-2 h-12 ${field}`} />
        {!memo.ok ? <p className="mt-2 text-sm leading-relaxed font-bold text-danger" role="alert">{memo.error}</p> : null}
        <Warn testId="ton-send-memo-note">{MEMO_WARNING}</Warn>
      </div>
    </Frame>
  );
}

function Warn({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <p className="mt-3 flex gap-2.5 rounded-[18px] border-2 border-[#e0b86a]/45 bg-[linear-gradient(160deg,rgba(224,184,106,0.13),rgba(224,184,106,0.04)_55%,rgba(0,0,0,0.35))] px-3.5 py-3 text-[13px] leading-relaxed font-semibold text-pretty text-fg shadow-[inset_0_1px_0_rgba(240,205,132,0.2)]" data-testid={testId}>
      {testId.includes("warning") || testId.includes("gas") ? <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[#e0b86a]" aria-hidden /> : <Info className="mt-0.5 size-4 shrink-0 text-[#e0b86a]" aria-hidden />}
      <span>{children}</span>
    </p>
  );
}

export default TonSendScreen;
