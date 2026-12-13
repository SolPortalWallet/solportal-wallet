// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Native TON sending in Telegram (PR B). Form -> fresh-state review -> one signed broadcast ->
 * poll for the landed transaction. An ambiguous broadcast is never retried or rebuilt: the
 * signed message expires in 120 seconds, and only then can a person start again.
 * Beta cap 75 GRAM of transfer amount per send; the network fee is on top. No send-all.
 */
import { useState } from "react";
import { mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { formatTon } from "@/lib/vela/ton-parse";
import { TON_SEND_CAP_TON, parseTonAmount } from "@/lib/vela/ton-send";
import { executeTonTransfer, prepareTonTransfer, tonTransferInFlight, type PreparedTonTransfer, type TonTransferPhase } from "@/lib/vela/ton-send-client";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";
import { TonContactLabel, TonContactPicker } from "@/components/vela/ton-contacts";

const PHASE_TEXT: Record<TonTransferPhase, string> = {
  signing: "Signing on this device…",
  sending: "Sending…",
  confirming: "Waiting for TON to confirm…",
  confirming_unknown: "Answer lost — checking whether it landed. Don't send again…",
};

export function TonSendPanel({ from, onDone }: { from: string; onDone: () => void }) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [review, setReview] = useState<PreparedTonTransfer | null>(null);
  const [result, setResult] = useState<string | null>(null);
  // Set when a send could not be confirmed: this panel starts no new send until the
  // user refreshes TON activity, because the send may have gone through.
  const [sendUnknown, setSendUnknown] = useState(false);

  async function prepare() {
    if (busy || sendUnknown) return;
    setError(null);
    const nano = parseTonAmount(amount);
    if (!nano) return setError("Enter an amount in GRAM, up to 9 decimals.");
    setBusy("Checking the wallet…");
    try {
      setReview(await prepareTonTransfer({ from, destination: to, amountNano: nano, comment }));
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn't check the wallet."); }
    finally { setBusy(null); }
  }

  async function send() {
    if (!review || busy || tonTransferInFlight() || sendUnknown) return;
    setError(null);
    setBusy("Signing on this device…");
    try {
      const r = await executeTonTransfer({
        from, destination: review.to, amountNano: review.amountNano, comment: review.comment,
        expectedState: review.state, onPhase: (phase) => setBusy(PHASE_TEXT[phase]),
      });
      if (r.status === "confirmed") { setResult(`Sent ${formatTon(review.amountNano.toString())} GRAM. Transaction ${r.hash.slice(0, 12)}…`); onDone(); }
      else if (r.status === "failed") { setResult("The wallet processed the message but the transfer didn't go out. Check activity before trying again."); onDone(); }
      else if (r.status === "expired") { setResult("The signed message expired without landing. Check activity, then you can try again."); onDone(); }
      // No onDone here: activity is refreshed only by the user's own tap below, which
      // is also what unblocks this panel. Never a try-again message on no evidence.
      else { setSendUnknown(true); setResult("Couldn't confirm this send. It may have gone through. Check your TON activity before sending again."); }
    } catch (e) { setError(await mainnetErrText(e)); }
    finally { setBusy(null); }
  }

  function refreshActivity() {
    onDone(); // TON Home refetches balance and recent activity
    setSendUnknown(false);
    setReview(null);
    setAmount(""); // no prefilled resend of a send that may have gone through
    setResult(null);
  }

  if (result) return (
    <div className="pb-2">
      <p className="text-sm text-pretty" data-testid="ton-send-result">{result}</p>
      {sendUnknown ? <PrimaryButton className="mt-4" onClick={refreshActivity}>Refresh TON activity</PrimaryButton> : null}
    </div>
  );
  if (review) return (
    <div className="pb-2" data-testid="ton-send-review">
      <h2 className="text-lg font-semibold">Review GRAM send</h2>
      <dl className="mt-3 space-y-2 text-sm">
        <div><dt className="text-xs text-muted">To</dt><dd><TonContactLabel address={review.to} /><span className="font-mono text-xs break-all">{review.to}</span></dd></div>
        <div><dt className="text-xs text-muted">Amount</dt><dd className="font-semibold">{formatTon(review.amountNano.toString())} GRAM</dd></div>
        {review.comment ? <div><dt className="text-xs text-muted">Comment (public)</dt><dd className="break-words">{review.comment}</dd></div> : null}
        <div><dt className="text-xs text-muted">Network fee</dt><dd>Paid on top of the amount. The fee is estimated before broadcast; the send is refused if the estimate is over 0.05 GRAM or can't be checked.</dd></div>
        <div><dt className="text-xs text-muted">Beta cap</dt><dd>Up to {TON_SEND_CAP_TON} GRAM per send, fee on top. {review.state.state === "uninitialized" ? "This first send also deploys your TON wallet." : ""}</dd></div>
      </dl>
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      <PrimaryButton className="mt-4" disabled={Boolean(busy)} onClick={() => void send()}>{busy ?? "Send GRAM"}</PrimaryButton>
      <GhostButton className="mt-2" disabled={Boolean(busy)} onClick={() => setReview(null)}>Back</GhostButton>
    </div>
  );
  return (
    <div className="pb-2" data-testid="ton-send-form">
      <h2 className="text-lg font-semibold">Send GRAM</h2>
      <p className="mt-1 text-xs text-muted">Beta cap {TON_SEND_CAP_TON} GRAM per send, network fee on top. Check the address and any exchange memo carefully.</p>
      <label className="mt-4 block text-xs text-muted" htmlFor="ton-to">Recipient's TON address</label>
      <input id="ton-to" autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} placeholder="UQ… or EQ…" className="mt-1 h-11 w-full rounded-control border border-line bg-bg px-3 font-mono text-xs" />
      <TonContactPicker onPick={setTo} />
      <label className="mt-3 block text-xs text-muted" htmlFor="ton-amount">Amount (GRAM)</label>
      <input id="ton-amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.1" className="mt-1 h-12 w-full rounded-control border border-line bg-bg px-3 text-lg tabular-nums" />
      <label className="mt-3 block text-xs text-muted" htmlFor="ton-comment">Comment / memo (optional, public)</label>
      <input id="ton-comment" autoComplete="off" value={comment} onChange={(e) => setComment(e.target.value)} className="mt-1 h-11 w-full rounded-control border border-line bg-bg px-3" />
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      <PrimaryButton className="mt-4" disabled={Boolean(busy)} onClick={() => void prepare()}>{busy ?? "Review"}</PrimaryButton>
    </div>
  );
}
