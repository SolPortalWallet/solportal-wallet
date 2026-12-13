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
import { USDT_SEND_CAP, formatUsdt } from "@/lib/vela/ton-jetton";
import { executeTonTransfer, prepareTonTransfer, tonSendApi, tonTransferInFlight } from "@/lib/vela/ton-send-client";
import { executeUsdtTransfer, prepareUsdtTransfer } from "@/lib/vela/ton-jetton-client";
import { TON_NO_PHRASE_NOTE, type TonWalletState } from "@/lib/telegram/mode";
import {
  MEMO_WARNING, SEND_ASSET_CAP_LABEL, SEND_ASSET_DECIMALS, SEND_ASSET_MAX_WHOLE, USDT_GAS_MESSAGE,
  amountMessage, amountState, balanceToBaseUnits, destinationWarning, fromBaseUnits, recipientState, sendChipOptions,
  sendMax, tonSendGate, usdValue, usdtGasState, type SendAsset, type SendBalances,
} from "@/lib/vela/ton-send-rules";
import {
  DUPLICATE_ACK_TEXT, canClose, canLeave, initialSendState, lockOpen, runCheckActivity, runPrepare, runRecover, runRefresh, runSend,
  sendBlock, sendReducer, toReady, type SendDeps,
} from "@/lib/vela/ton-send-flow";
import { tonSendLocks } from "@/lib/vela/ton-send-lock";
import { AmountKeypad } from "@/components/vela/amount-keypad";
import { MainnetUnlock } from "@/components/vela/mainnet-ui";
import { TonContactLabel, TonContactPicker } from "@/components/vela/ton-contacts";

/** The real, existing clients. Tests drive the same controller with mocks (ton-send-flow.test.ts). */
const REAL_DEPS: SendDeps = {
  prepareTon: (input) => prepareTonTransfer(input),
  prepareUsdt: (input) => prepareUsdtTransfer(input),
  executeTon: (input) => executeTonTransfer(input),
  executeUsdt: (input) => executeUsdtTransfer(input),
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
  /** A real USD price per whole coin already in app state, as an exact decimal string. Omitted = USD hidden. */
  usdPrice?: Partial<Record<SendAsset, string | null>>;
  /** Called after a send resolves, and after "Refresh TON activity" clears an unknown outcome (Home refetches). */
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

function Frame({ title, onBack, backLabel, children, footer, backDisabled = false }: { title: string; onBack: () => void; backLabel: string; children: ReactNode; footer?: ReactNode; backDisabled?: boolean }) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 px-2">
        <button type="button" aria-label={backLabel} disabled={backDisabled} onClick={() => { if (!backDisabled) onBack(); }} data-testid="ton-send-back" className="grid size-11 place-items-center rounded-full text-fg active:bg-white/5 disabled:opacity-30">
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
  };
  const asset = s.asset;
  const busy = s.busy;
  const recipient = recipientState(s.to, from);
  const memo = checkTonComment(s.comment);
  const amt = amountState(asset, s.amount, balances);
  const gas = asset === "USDT" ? usdtGasState(balances.gramNano) : "ok";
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
        <p className="text-base text-pretty" data-testid="ton-send-screen-result">{s.result}</p>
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
    const shownAmount = review.asset === "GRAM" ? formatTon(review.p.amountNano.toString()) : formatUsdt(review.p.amountUnits.toString());
    const units = review.asset === "GRAM" ? review.p.amountNano : review.p.amountUnits;
    const usd = usdValue(units, SEND_ASSET_DECIMALS[review.asset], usdPrice?.[review.asset]);
    // Destination state comes only from the existing GRAM prepare read; USDT prepare reads none, so no guess.
    const destWarn = review.asset === "GRAM" ? destinationWarning(review.p.state.destinationState, review.p.bounceable) : null;
    return (
      <Frame title={`Review ${review.asset} send`} onBack={back} backLabel="Back" backDisabled={!leave} footer={
        <button type="button" className={goldButton} disabled={Boolean(busy) || block !== null} onClick={() => void runSend(s, from, REAL_DEPS, dispatch, onDone)} data-testid="ton-send-screen-send">{busy ?? `Send ${review.asset}`}</button>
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
    const balanceUnits = asset === "GRAM" ? balances.gramNano : balances.usdtUnits;
    const chips = sendChipOptions(asset, balances);
    const canContinue = amt.kind === "ok" && !busy && block === null;
    return (
      <Frame title={`Send ${asset}`} onBack={back} backLabel="Back" backDisabled={!leave} footer={
        <button type="button" className={goldButton} disabled={!canContinue} onClick={() => void runPrepare(s, from, balances, REAL_DEPS, dispatch)} data-testid="ton-send-continue">{busy ?? "Review"}</button>
      }>
        <div className="flex min-h-full flex-col px-4">
          <p className="truncate text-center text-xs text-muted">To <span className="font-mono">{recipient.ok ? `${recipient.address.slice(0, 6)}…${recipient.address.slice(-6)}` : ""}</span></p>
          <div className="flex min-h-[7.5rem] flex-1 flex-col items-center justify-center py-2" aria-live="polite">
            <p className={`max-w-full text-center font-extrabold tabular-nums break-all ${size} ${s.amount === "" ? "text-white/30" : ""}`} data-testid="ton-send-amount">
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
          {chips.length > 0 ? (
            <div className="mt-2 grid grid-cols-4 gap-2" data-testid="ton-send-chips">
              {chips.map((c) => (
                <button key={String(c.chip)} type="button" disabled={Boolean(busy)} onClick={() => dispatch({ type: "amount", value: c.value })}
                  className={`h-9 rounded-full text-sm font-bold active:scale-[0.97] disabled:opacity-35 ${gold} ${c.chip === "max" ? "text-[#e0b86a]" : ""}`}>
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
              label={`${asset} amount keypad`}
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
        <div role="radiogroup" aria-label="Coin" className={`grid grid-cols-2 gap-1 rounded-full p-1 ${gold}`}>
          {(["GRAM", "USDT"] as const).map((a) => (
            <button key={a} type="button" role="radio" aria-checked={asset === a} disabled={Boolean(busy)} onClick={() => dispatch({ type: "asset", asset: a })}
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
        {block ? <Warn testId="ton-send-in-flight-warning">{block}</Warn> : null}

        <label className="mt-4 block text-xs font-bold text-muted" htmlFor="ton-send-to">Recipient&apos;s TON address</label>
        <textarea id="ton-send-to" rows={2} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={s.to}
          onChange={(e) => dispatch({ type: "to", value: e.target.value })} placeholder="UQ… or EQ…"
          className="mt-1 w-full resize-none rounded-control border border-[#e0b86a]/30 bg-black/40 px-3 py-2.5 font-mono text-[16px] break-all" />
        {recipient.ok ? <TonContactLabel address={recipient.address} /> : null}
        {!recipient.ok && recipient.error ? <p className="mt-1.5 text-sm text-danger" role="alert" data-testid="ton-send-to-error">{recipient.error}</p> : null}
        <TonContactPicker onPick={(address) => dispatch({ type: "to", value: address })} />

        <label className="mt-4 block text-xs font-bold text-muted" htmlFor="ton-send-comment">Comment / memo (optional, public)</label>
        <input id="ton-send-comment" autoComplete="off" value={s.comment} onChange={(e) => dispatch({ type: "comment", value: e.target.value })}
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
