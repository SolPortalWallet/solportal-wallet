// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Web GRAM plain send (Joe 2026-12-31). Reuses the exact Telegram flow
 * controller, prepare/execute clients, capped signer (75 GRAM, enforced in
 * mainnet-multichain) and unknown-outcome lock — only the presentation is
 * the Vault Treasury amount/review template. Phrase wallets sign from their
 * phrase; private-key wallets sign only via an attached companion phrase
 * (mainnet.ts tonSign); no companion = gated in the picker, never faked.
 * Jettons stay Telegram-only: this panel is GRAM native only.
 */
import { useEffect, useReducer, useRef } from "react";
import { mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { executeTonTransfer, prepareTonTransfer, tonSendApi, tonTransferInFlight } from "@/lib/vela/ton-send-client";
import { DUPLICATE_ACK_TEXT, canClose, initialSendState, lockOpen, runCheckActivity, runPrepare, runRecover, runRefresh, runSend, sendBlock, sendReducer, type SendDeps } from "@/lib/vela/ton-send-flow";
import { tonSendLocks } from "@/lib/vela/ton-send-lock";
import { amountState, balanceToBaseUnits, fromBaseUnits, recipientState, sendMax, type SendBalances } from "@/lib/vela/ton-send-rules";
import { checkTonComment } from "@/lib/vela/ton-send";
import { formatTon } from "@/lib/vela/ton-parse";
import { sendPickerNativeLogo } from "@/lib/vela/send-picker";
import { SendAmountTemplate, SendReviewTemplate } from "@/components/vela/send-amount-review";
import { SwipeToConfirm } from "@/components/vela/mainnet-ui";

const COIN = { symbol: "GRAM", network: "TON", mode: "Mainnet", image: sendPickerNativeLogo("ton.gram"), identityLabel: "Native coin", identity: null };

export function WebGramSendPanel({ from, gramBalance, onClose, onDone, onBusyChange }: {
  from: string;
  gramBalance: string | null;
  onClose: () => void;
  onDone: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const gate = useRef({ held: false });
  const deps: SendDeps = {
    prepareTon: (input) => prepareTonTransfer(input),
    prepareJetton: () => Promise.reject(new Error("Jetton sending lives in Telegram. Nothing was sent.")),
    executeTon: (input) => executeTonTransfer(input),
    executeJetton: () => Promise.reject(new Error("Jetton sending lives in Telegram. Nothing was sent.")),
    inFlight: tonTransferInFlight,
    errText: mainnetErrText,
    lock: tonSendLocks,
    readState: async (addr) => {
      const r = (await tonSendApi({ action: "state", address: addr })) as { seqno?: unknown; syncUtime?: unknown } | null;
      if (typeof r?.seqno !== "number" || !Number.isSafeInteger(r.seqno) || r.seqno < 0) return null;
      return { seqno: r.seqno, syncUtime: typeof r.syncUtime === "number" && Number.isSafeInteger(r.syncUtime) && r.syncUtime > 0 ? r.syncUtime : null };
    },
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    gate: gate.current,
  };
  const [stored, dispatch] = useReducer(sendReducer, undefined, () => initialSendState(from, "GRAM", lockOpen(tonSendLocks.read(from))));
  useEffect(() => { dispatch({ type: "wallet", from, locked: lockOpen(tonSendLocks.read(from)) }); }, [from]);
  const s = stored.from === from ? stored : initialSendState(from, "GRAM", lockOpen(tonSendLocks.read(from)));
  useEffect(() => { onBusyChange?.(Boolean(s.busy)); }, [s.busy, onBusyChange]);

  const balances: SendBalances = { gramNano: balanceToBaseUnits(gramBalance, 9), usdtUnits: null };
  const recipient = recipientState(s.to, from);
  const amt = amountState("GRAM", s.amount, balances);
  const max = sendMax("GRAM", balances);
  const block = sendBlock(s, tonTransferInFlight());

  if (s.result) {
    return (
      <div className="mt-4 rounded-[28px] border border-[#e0b86a]/30 bg-[#12100d] p-5" data-testid="web-gram-send-result">
        <p className="text-lg font-black text-[#f7f1e3]">{s.result}</p>
        {s.error ? <p role="alert" className="mt-3 text-sm text-danger">{s.error}</p> : null}
        {s.unknown && s.corrupt ? (
          <div className="mt-4 space-y-3">
            <a href={`https://tonviewer.com/${from}`} target="_blank" rel="noreferrer" onClick={() => runCheckActivity(s, from, dispatch, onDone)}
              className="flex h-12 items-center justify-center rounded-2xl border border-[#e0b86a]/45 text-sm font-bold text-[#f3e3bd]">Check TON activity</a>
            <label className="flex gap-3 text-sm text-[#f3e3bd]">
              <input type="checkbox" className="mt-0.5 size-4 shrink-0" disabled={!s.activityChecked || Boolean(s.busy)} checked={s.duplicateAck}
                onChange={(e) => dispatch({ type: "duplicate_ack", from, value: e.target.checked })} />
              <span>{DUPLICATE_ACK_TEXT}</span>
            </label>
            <button type="button" disabled={Boolean(s.busy) || !s.activityChecked || !s.duplicateAck}
              onClick={() => void runRecover(s, from, deps, dispatch, onDone)}
              className="h-12 w-full rounded-2xl bg-[#e0b86a] text-sm font-black text-black disabled:opacity-40">
              {s.busy ?? "Clear this wallet's send record"}
            </button>
          </div>
        ) : s.unknown ? (
          <button type="button" disabled={Boolean(s.busy)} onClick={() => void runRefresh(s, from, deps, dispatch, onDone)}
            className="mt-4 h-12 w-full rounded-2xl bg-[#e0b86a] text-sm font-black text-black disabled:opacity-40">
            {s.busy ?? "Refresh TON activity"}
          </button>
        ) : null}
        <button type="button" disabled={!canClose(s)} onClick={onClose}
          className="mt-3 h-12 w-full rounded-2xl border border-white/10 text-sm font-bold disabled:opacity-40">Close</button>
      </div>
    );
  }

  if (s.step === "review" && s.review?.asset === "GRAM") {
    const p = s.review.p;
    const amountLabel = `${formatTon(p.amountNano.toString())} GRAM`;
    const left = BigInt(p.state.balanceNano) - p.amountNano;
    return (
      <div className="mt-4" data-testid="web-gram-send-review">
        <SendReviewTemplate
          coin={COIN}
          amountLabel={amountLabel}
          amountUsdLabel={null}
          rows={[
            { label: "Network", value: "TON" },
            { label: "Recipient (full)", value: p.to, mono: true },
            ...(p.comment ? [{ label: "Comment (public)", value: p.comment }] : []),
            { label: "Recipient gets", value: amountLabel },
            { label: "Network fee", value: "On top · refused if estimate over 0.05 GRAM" },
            { label: "Beta cap", value: "75 GRAM per send" },
            { label: "Left in wallet", value: `${formatTon((left > 0n ? left : 0n).toString())} GRAM before fee` },
            { label: "SolPortal fee", value: "$0" },
          ]}
          finality="Sends on TON are final. Check the full recipient address character by character. Never send GRAM to a Solana address."
          error={s.error ?? block}
          onBack={() => dispatch({ type: "back" })}
          swipe={<SwipeToConfirm label={`Swipe to send ${amountLabel} on TON`} disabled={Boolean(s.busy) || block !== null}
            onConfirm={() => void runSend(s, from, deps, dispatch, onDone)} />}
        />
        {s.busy ? <p role="status" className="mt-3 text-center text-sm text-[#f3e3bd]">{s.busy}</p> : null}
      </div>
    );
  }

  const reviewDisabled = !recipient.ok || amt.kind !== "ok" || !checkTonComment(s.comment).ok || Boolean(s.busy) || block !== null;
  return (
    <div className="mt-4" data-testid="web-gram-send">
      <SendAmountTemplate
        coin={COIN}
        balanceLabel={balances.gramNano === null ? "— GRAM" : `${fromBaseUnits(balances.gramNano, 9)} GRAM`}
        balanceUsdLabel={null}
        amount={s.amount}
        onAmount={(v) => dispatch({ type: "amount", value: v })}
        amountUsdLabel={null}
        percentDisabled={max === null || max <= 0n}
        onPercent={(pct) => { if (max !== null && max > 0n) dispatch({ type: "amount", value: fromBaseUnits((max * BigInt(pct)) / 100n, 9) }); }}
        recipient={s.to}
        onRecipient={(v) => dispatch({ type: "to", value: v })}
        recipientPlaceholder="Destination TON address (UQ… or EQ…)"
        warning="GRAM on TON only. Never send GRAM to a Solana address. Check any exchange memo carefully."
        capLine="Beta cap: 75 GRAM per send, network fee on top. SolPortal fee: $0."
        error={s.error ?? block ?? (!recipient.ok && recipient.error ? recipient.error : null)}
        reviewDisabled={reviewDisabled}
        reviewLabel={s.busy ?? "Review send"}
        onReview={() => void runPrepare(s, from, balances, deps, dispatch)}
        onCancel={onClose}
      >
        <label className="mt-4 block text-sm font-medium text-[#f7f1e3]" htmlFor="web-gram-comment">Comment / memo (optional, public)</label>
        <input id="web-gram-comment" autoComplete="off" value={s.comment}
          onChange={(e) => dispatch({ type: "comment", value: e.target.value })}
          className="mt-2 h-12 w-full rounded-2xl border border-[#e0b86a]/35 bg-black/50 px-4 text-[15px] text-[#f7f1e3] outline-none focus:border-[#e0b86a]/80" />
      </SendAmountTemplate>
    </div>
  );
}
