// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Native TON sending in Telegram (PR B). Form -> fresh-state review -> one signed broadcast ->
 * poll for the landed transaction. An ambiguous broadcast is never retried or rebuilt: the
 * signed message expires in 120 seconds, and only then can a person start again.
 * Beta cap 75 TON of transfer amount per send; the network fee is on top. No send-all.
 */
import { useState } from "react";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { validateTonAddress } from "@/lib/vela/xchain";
import { formatTon } from "@/lib/vela/ton-parse";
import {
  TON_FEE_RESERVE_NANO, TON_SEND_CAP_TON, TON_VALID_SECONDS, checkTonComment, parseTonAmount,
  tonBalanceCheck, tonBounceFlag, tonConfirmation, tonMatchingTx,
  type TonAccountState, type TonLandedTx,
} from "@/lib/vela/ton-send";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";

type State = { state: TonAccountState; balanceNano: string; seqno: number; lastLt: string; syncUtime: number | null; destinationState: TonAccountState | null };
async function api<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/ton-send", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !j) throw new Error(j?.error ?? "TON service didn't answer. Nothing was sent.");
  return j;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let inFlight = false; // one send at a time, across remounts and double taps

export function TonSendPanel({ from, onDone }: { from: string; onDone: () => void }) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [review, setReview] = useState<{ to: string; bounceable: boolean; nano: bigint; comment: string | null; state: State } | null>(null);
  const [result, setResult] = useState<string | null>(null);
  // Set when a send could not be confirmed: this panel starts no new send until the
  // user refreshes TON activity, because the send may have gone through.
  const [sendUnknown, setSendUnknown] = useState(false);

  async function prepare() {
    if (busy || sendUnknown) return;
    setError(null);
    const check = validateTonAddress(to);
    if (!check.ok) return setError(check.error);
    if (check.bounceable === null || check.address.length !== 48) return setError("Use the full TON wallet address (EQ… or UQ…), not the raw form.");
    if (check.address === from) return setError("That's this wallet's own TON address.");
    const nano = parseTonAmount(amount);
    if (!nano) return setError("Enter an amount in TON, up to 9 decimals.");
    if (nano > 75_000_000_000n) return setError(`Beta cap: up to ${TON_SEND_CAP_TON} TON per send.`);
    const c = checkTonComment(comment);
    if (!c.ok) return setError(c.error);
    setBusy("Checking the wallet…");
    try {
      const state = await api<State>({ action: "state", address: from, destination: check.address });
      if (state.state === "frozen") throw new Error("This TON account is frozen, so it can't send.");
      const bal = tonBalanceCheck(nano, BigInt(state.balanceNano));
      if (!bal.ok) throw new Error(bal.error);
      setReview({ to: check.address, bounceable: check.bounceable, nano, comment: c.comment, state });
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn't check the wallet."); }
    finally { setBusy(null); }
  }

  async function send() {
    if (!review || busy || inFlight || sendUnknown) return;
    inFlight = true;
    setError(null);
    setBusy("Signing on this device…");
    try {
      // Fresh state again: a seqno that moved since review means another send happened.
      const state = await api<State>({ action: "state", address: from, destination: review.to });
      if (state.seqno !== review.state.seqno || state.state !== review.state.state)
        throw new Error("The wallet changed since review. Nothing was sent — check activity and try again.");
      const bal = tonBalanceCheck(review.nano, BigInt(state.balanceNano));
      if (!bal.ok) throw new Error(bal.error);
      const validUntil = (state.syncUtime ?? Math.floor(Date.now() / 1000)) + TON_VALID_SECONDS;
      const signed = await (await loadMainnet()).signTonTransfer({
        destination: review.to, amountNano: review.nano,
        bounce: tonBounceFlag(review.bounceable, state.destinationState ?? "uninitialized"),
        comment: review.comment, seqno: state.seqno, validUntil,
        deploy: state.state === "uninitialized",
      });
      if (signed.from !== from) throw new Error("Wallet mismatch. Nothing was sent.");
      const fee = await api<{ feeNano: string | null }>({ action: "fee", address: from, body: signed.body, initCode: signed.initCode, initData: signed.initData }).catch(() => ({ feeNano: null }));
      if (fee.feeNano !== null && BigInt(fee.feeNano) > TON_FEE_RESERVE_NANO)
        throw new Error("The estimated network fee is unusually high, so nothing was sent.");
      setBusy("Sending…");
      const { outcome } = await api<{ outcome: string }>({ action: "broadcast", boc: signed.boc })
        .catch(() => ({ outcome: "unknown" })); // a lost answer may still have landed: poll, never resend
      if (outcome === "rejected") throw new Error("TON refused the message. Nothing was sent.");
      setBusy(outcome === "accepted" ? "Waiting for TON to confirm…" : "Answer lost — checking whether it landed. Don't send again…");
      for (;;) {
        const c = await api<{ seqno: number | null; txs: TonLandedTx[] }>({ action: "confirm", address: from })
          .catch(() => ({ seqno: null, txs: [] as TonLandedTx[] }));
        const matched = tonMatchingTx(c.txs, state.lastLt, review.to, review.nano);
        const status = tonConfirmation({ signedSeqno: state.seqno, currentSeqno: c.seqno, matched: Boolean(matched), validUntil, nowSeconds: Math.floor(Date.now() / 1000) });
        if (status === "confirmed") { setResult(`Sent ${formatTon(review.nano.toString())} TON. Transaction ${matched!.hash.slice(0, 12)}…`); onDone(); break; }
        if (status === "failed") { setResult("The wallet processed the message but the transfer didn't go out. Check activity before trying again."); onDone(); break; }
        if (status === "expired") { setResult("The signed message expired without landing. Check activity, then you can try again."); onDone(); break; }
        // No onDone here: activity is refreshed only by the user's own tap below, which
        // is also what unblocks this panel. Never a try-again message on no evidence.
        if (status === "unknown") { setSendUnknown(true); setResult("Couldn't confirm this send. It may have gone through. Check your TON activity before sending again."); break; }
        await sleep(4_000); // pending, including the extra minute while the seqno read keeps failing
      }
    } catch (e) { setError(await mainnetErrText(e)); }
    finally { inFlight = false; setBusy(null); }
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
      <h2 className="text-lg font-semibold">Review TON send</h2>
      <dl className="mt-3 space-y-2 text-sm">
        <div><dt className="text-xs text-muted">To</dt><dd className="font-mono text-xs break-all">{review.to}</dd></div>
        <div><dt className="text-xs text-muted">Amount</dt><dd className="font-semibold">{formatTon(review.nano.toString())} TON</dd></div>
        {review.comment ? <div><dt className="text-xs text-muted">Comment (public)</dt><dd className="break-words">{review.comment}</dd></div> : null}
        <div><dt className="text-xs text-muted">Network fee</dt><dd>Paid on top of the amount. Exact fee is checked before broadcast; the send is refused if the estimate is over 0.05 TON.</dd></div>
        <div><dt className="text-xs text-muted">Beta cap</dt><dd>Up to {TON_SEND_CAP_TON} TON per send, fee on top. {review.state.state === "uninitialized" ? "This first send also deploys your TON wallet." : ""}</dd></div>
      </dl>
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      <PrimaryButton className="mt-4" disabled={Boolean(busy)} onClick={() => void send()}>{busy ?? "Send TON"}</PrimaryButton>
      <GhostButton className="mt-2" disabled={Boolean(busy)} onClick={() => setReview(null)}>Back</GhostButton>
    </div>
  );
  return (
    <div className="pb-2" data-testid="ton-send-form">
      <h2 className="text-lg font-semibold">Send TON</h2>
      <p className="mt-1 text-xs text-muted">Beta cap {TON_SEND_CAP_TON} TON per send, network fee on top. Check the address and any exchange memo carefully.</p>
      <label className="mt-4 block text-xs text-muted" htmlFor="ton-to">TON address</label>
      <input id="ton-to" autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} placeholder="UQ… or EQ…" className="mt-1 h-11 w-full rounded-control border border-line bg-bg px-3 font-mono text-xs" />
      <label className="mt-3 block text-xs text-muted" htmlFor="ton-amount">Amount (TON)</label>
      <input id="ton-amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.1" className="mt-1 h-12 w-full rounded-control border border-line bg-bg px-3 text-lg tabular-nums" />
      <label className="mt-3 block text-xs text-muted" htmlFor="ton-comment">Comment / memo (optional, public)</label>
      <input id="ton-comment" autoComplete="off" value={comment} onChange={(e) => setComment(e.target.value)} className="mt-1 h-11 w-full rounded-control border border-line bg-bg px-3" />
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      <PrimaryButton className="mt-4" disabled={Boolean(busy)} onClick={() => void prepare()}>{busy ?? "Review"}</PrimaryButton>
    </div>
  );
}
