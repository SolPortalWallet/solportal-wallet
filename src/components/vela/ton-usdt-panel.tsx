// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** USDT (Tether jetton) sending in Telegram. 50 USDT beta cap, 0.1 GRAM gas attached
 * (unused comes back). Trading is ton-trade-panel. Ambiguous broadcasts are never resent. */
import { useState } from "react";
import { mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { USDT_SEND_CAP, formatUsdt, parseUsdtAmount } from "@/lib/vela/ton-jetton";
import { executeUsdtTransfer, prepareUsdtTransfer, type PreparedUsdt } from "@/lib/vela/ton-jetton-client";
import { tonTransferInFlight, type TonTransferPhase } from "@/lib/vela/ton-send-client";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";
import { TonContactLabel, TonContactPicker } from "@/components/vela/ton-contacts";

const PHASE_TEXT: Record<TonTransferPhase, string> = {
  signing: "Signing on this device…",
  sending: "Sending…",
  confirming: "Waiting for the USDT transfer to confirm…",
  confirming_unknown: "Answer lost — checking whether it landed. Don't send again…",
};

export function TonUsdtPanel({ from, onDone }: { from: string; onDone: () => void }) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [review, setReview] = useState<PreparedUsdt | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [sendUnknown, setSendUnknown] = useState(false);

  async function prepare() {
    if (busy || sendUnknown) return;
    setError(null);
    const units = parseUsdtAmount(amount);
    if (!units) return setError("Enter an amount in USDT, up to 6 decimals.");
    setBusy("Checking the wallet…");
    try { setReview(await prepareUsdtTransfer({ from, destination: to, amountUnits: units, comment })); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn't check the wallet."); }
    finally { setBusy(null); }
  }

  async function send() {
    if (!review || busy || tonTransferInFlight() || sendUnknown) return;
    setError(null);
    setBusy("Signing on this device…");
    try {
      const r = await executeUsdtTransfer({
        from, destination: review.to, amountUnits: review.amountUnits, comment: review.comment,
        expectedState: review.state, onPhase: (phase) => setBusy(PHASE_TEXT[phase]),
      });
      if (r.status === "confirmed") { setResult(`Sent ${formatUsdt(review.amountUnits.toString())} USDT. Transaction ${r.hash.slice(0, 12)}…`); onDone(); }
      else if (r.status === "failed") { setResult("The wallet processed the message but the transfer didn't go out. Check activity before trying again."); onDone(); }
      else if (r.status === "expired") { setResult("The signed message expired without landing. Check activity, then you can try again."); onDone(); }
      else { setSendUnknown(true); setResult("Couldn't confirm this send. It may have gone through. Check your TON activity before sending again."); }
    } catch (e) { setError(await mainnetErrText(e)); }
    finally { setBusy(null); }
  }

  if (result) return (
    <div className="pb-2">
      <p className="text-sm text-pretty" data-testid="usdt-send-result">{result}</p>
      {sendUnknown ? <PrimaryButton className="mt-4" onClick={() => { onDone(); setSendUnknown(false); setReview(null); setAmount(""); setResult(null); }}>Refresh TON activity</PrimaryButton> : null}
    </div>
  );
  if (review) return (
    <div className="pb-2" data-testid="usdt-send-review">
      <h2 className="text-lg font-semibold">Review USDT send</h2>
      <dl className="mt-3 space-y-2 text-sm">
        <div><dt className="text-xs text-muted">To</dt><dd><TonContactLabel address={review.to} /><span className="font-mono text-xs break-all">{review.to}</span></dd></div>
        <div><dt className="text-xs text-muted">Amount</dt><dd className="font-semibold">{formatUsdt(review.amountUnits.toString())} USDT on TON</dd></div>
        {review.comment ? <div><dt className="text-xs text-muted">Comment (public)</dt><dd className="break-words">{review.comment}</dd></div> : null}
        <div><dt className="text-xs text-muted">Gas and fee</dt><dd>0.1 GRAM attached for jetton gas, unused gas comes back. The network fee is estimated before broadcast and the send is refused if the estimate is over 0.05 GRAM or can't be checked.</dd></div>
        <div><dt className="text-xs text-muted">Beta cap</dt><dd>Up to {USDT_SEND_CAP} USDT per send.</dd></div>
      </dl>
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      <PrimaryButton className="mt-4" disabled={Boolean(busy)} onClick={() => void send()}>{busy ?? "Send USDT"}</PrimaryButton>
      <GhostButton className="mt-2" disabled={Boolean(busy)} onClick={() => setReview(null)}>Back</GhostButton>
    </div>
  );
  return (
    <div className="pb-2" data-testid="usdt-send-form">
      <h2 className="text-lg font-semibold">Send USDT</h2>
      <p className="mt-1 text-xs text-muted">Tether USD on TON. Beta cap {USDT_SEND_CAP} USDT per send, plus GRAM for gas. Check the address and any exchange memo carefully.</p>
      <label className="mt-4 block text-xs text-muted" htmlFor="usdt-to">Recipient's TON address</label>
      <input id="usdt-to" autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} placeholder="UQ… or EQ…" className="mt-1 h-11 w-full rounded-control border border-line bg-bg px-3 font-mono text-xs" />
      <TonContactPicker onPick={setTo} />
      <label className="mt-3 block text-xs text-muted" htmlFor="usdt-amount">Amount (USDT)</label>
      <input id="usdt-amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="10" className="mt-1 h-12 w-full rounded-control border border-line bg-bg px-3 text-lg tabular-nums" />
      <label className="mt-3 block text-xs text-muted" htmlFor="usdt-comment">Comment / memo (optional, public)</label>
      <input id="usdt-comment" autoComplete="off" value={comment} onChange={(e) => setComment(e.target.value)} className="mt-1 h-11 w-full rounded-control border border-line bg-bg px-3" />
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      <PrimaryButton className="mt-4" disabled={Boolean(busy)} onClick={() => void prepare()}>{busy ?? "Review"}</PrimaryButton>
    </div>
  );
}
