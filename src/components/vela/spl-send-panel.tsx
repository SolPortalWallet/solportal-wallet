// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * PR1 Solana coin send panel + Home Send picker (network groups).
 * Review ledger is the PR0 contract ledger: full recipient, mint,
 * recipient-gets, fee estimate + maximum, SolPortal fee $0, cap.
 */
import { useRef, useState, type ReactNode } from "react";
import { PublicKey } from "@solana/web3.js";
import { prepareSplSend, signAndSendSpl, errText, splSendLockState, recoverSplSendLock, type PreparedSplSend } from "@/lib/vela/mainnet";
import { SwipeToConfirm } from "@/components/vela/mainnet-ui";
import { formatUnits, parseUnits, splSendAsset, type SplSendAsset } from "@/lib/vela/spl-send";
import { TOKENS } from "@/lib/vela/tokens";

const REGISTRY = TOKENS.map((t) => splSendAsset(t.mint)).filter((a): a is SplSendAsset => a !== null);
const GATED_NETWORKS = [
  { network: "Ethereum", note: "Send coming · tap why", reason: "Ethereum sending lands after Solana coins, with its own signer and proof. Receive works today." },
  { network: "BNB Chain", note: "Send coming · tap why", reason: "BNB Chain sending lands after Ethereum, with its own signer and proof. Receive works today." },
  { network: "Bitcoin", note: "Send coming · tap why", reason: "Bitcoin sending lands last, with its own signer and proof. Receive and Sell work today." },
  { network: "TON (GRAM)", note: "Send in Telegram", reason: "GRAM sending lives in Telegram today. Open SolPortal in Telegram to send GRAM." },
];

type Stage =
  | { kind: "pick" }
  | { kind: "sol" }
  | { kind: "form"; asset: SplSendAsset }
  | { kind: "preparing"; asset: SplSendAsset }
  | { kind: "review"; asset: SplSendAsset; prepared: PreparedSplSend }
  | { kind: "sending"; asset: SplSendAsset; sig: string | null }
  | { kind: "done"; asset: SplSendAsset; sig: string };

export function SplSendPanel({ address, initialMint, solPanel, onClose, onFinished, onBusyChange }: {
  address: string;
  initialMint: string | null;
  solPanel: ReactNode;
  onClose: () => void;
  onFinished: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const initial = initialMint ? splSendAsset(initialMint) : null;
  const [stage, setStage] = useState<Stage>(initial ? { kind: "form", asset: initial } : { kind: "pick" });
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const [offCurveAck, setOffCurveAck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gatedReason, setGatedReason] = useState<string | null>(null);
  const sendingRef = useRef(false);
  const [lock, setLock] = useState(() => splSendLockState());
  const [activityChecked, setActivityChecked] = useState(false);
  const [duplicateAck, setDuplicateAck] = useState(false);

  const offCurve = (() => {
    try { return to.trim().length >= 32 && !PublicKey.isOnCurve(new PublicKey(to.trim()).toBuffer()); }
    catch { return false; }
  })();

  async function review(asset: SplSendAsset) {
    const units = parseUnits(amount, asset.decimals);
    if (units === null) { setError(`Enter an amount with at most ${asset.decimals} decimal places.`); return; }
    setError(null);
    setStage({ kind: "preparing", asset });
    try {
      const prepared = await prepareSplSend({
        asset, from: address, destination: to.trim(), amountUnits: units,
        offCurveAck, expiresAtMs: Date.now() + 5 * 60_000,
      });
      setStage({ kind: "review", asset, prepared });
    } catch (e) {
      setError(errText(e));
      setStage({ kind: "form", asset });
    }
  }

  async function send(asset: SplSendAsset, prepared: PreparedSplSend) {
    if (sendingRef.current) return;
    sendingRef.current = true;
    onBusyChange?.(true);
    setError(null);
    setStage({ kind: "sending", asset, sig: null });
    try {
      const sig = await signAndSendSpl(prepared, (s) => setStage({ kind: "sending", asset, sig: s }));
      setStage({ kind: "done", asset, sig });
    } catch (e) {
      setError(errText(e));
      setStage({ kind: "form", asset });
    } finally { sendingRef.current = false; onBusyChange?.(false); setLock(splSendLockState()); }
  }

  if (stage.kind === "pick") {
    return (
      <div className="mt-4 rounded-[28px] border border-[#e0b86a]/25 bg-[#12100d] p-5">
        <h3 className="font-serif text-[28px] font-semibold text-[#f7f1e3]">Send</h3>
        <p className="mt-1 text-xs text-muted">Pick a coin. Network is part of its name.</p>
        <p className="mt-4 font-mono text-[11px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">Solana</p>
        <div className="mt-2 grid gap-2">
          <button type="button" className="flex min-h-14 items-center justify-between rounded-2xl border border-[#e0b86a]/35 bg-black/35 px-4 text-left" onClick={() => setStage({ kind: "sol" })}>
            <span><span className="font-bold text-[#f7f1e3]">SOL</span> <span className="text-sm text-muted">on Solana</span></span>
            <span className="text-xs text-muted">cap 1 SOL</span>
          </button>
          {REGISTRY.map((asset) => (
            <button key={asset.mint} type="button" className="flex min-h-14 items-center justify-between rounded-2xl border border-white/10 bg-black/35 px-4 text-left"
              onClick={() => { setError(null); setStage({ kind: "form", asset }); }}>
              <span><span className="font-bold text-[#f7f1e3]">{asset.symbol}</span> <span className="text-sm text-muted">on Solana</span></span>
              <span className="text-xs text-muted">cap ≈1 SOL value</span>
            </button>
          ))}
        </div>
        {GATED_NETWORKS.map((g) => (
          <div key={g.network}>
            <p className="mt-4 font-mono text-[11px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">{g.network}</p>
            <button type="button" aria-disabled="true" className="mt-2 flex min-h-14 w-full items-center justify-between rounded-2xl border border-white/10 bg-black/35 px-4 text-left opacity-80"
              onClick={() => setGatedReason(g.reason)}>
              <span className="text-sm text-muted">{g.note}</span>
            </button>
          </div>
        ))}
        {gatedReason ? <p role="status" className="mt-3 rounded-control border border-[#e0b86a]/40 px-3 py-2 text-sm text-[#f3e3bd]">{gatedReason}</p> : null}
        <button type="button" className="mt-4 h-12 w-full rounded-2xl border border-white/10 text-sm font-bold" onClick={onClose}>Cancel</button>
      </div>
    );
  }

  // SOL picked from the picker: existing SOL panel, untouched.
  if (stage.kind === "sol") return <>{solPanel}</>;

  const asset = stage.asset;
  return (
    <div className="mt-4 rounded-[28px] border border-[#e0b86a]/25 bg-[#12100d] p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-serif text-[28px] font-semibold text-[#f7f1e3]">Send {asset.symbol}</h3>
        <span className="rounded-full border border-[#e0b86a]/55 bg-[#e0b86a]/10 px-3 py-1.5 font-mono text-[10px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">Solana · Mainnet</span>
      </div>
      <p className="mt-1 break-all font-mono text-[11px] text-muted">Mint {asset.mint}</p>
      {error ? <p role="alert" className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}
      {lock.kind !== "idle" ? (
        <div className="mt-3 rounded-control border border-[#e0b86a]/40 px-3 py-3 text-sm text-[#f3e3bd]">
          <p>A previous coin send is unconfirmed, so coin sending is locked. {lock.sig ? <>Signature <span className="break-all font-mono">{lock.sig}</span></> : "No signature was stored."}</p>
          <label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={activityChecked} onChange={(e) => setActivityChecked(e.target.checked)} className="mt-1" /> I checked my activity / Solscan for that send.</label>
          <label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={duplicateAck} disabled={!activityChecked} onChange={(e) => setDuplicateAck(e.target.checked)} className="mt-1" /> I understand sending again could duplicate it if it landed.</label>
          <button type="button" disabled={!activityChecked || !duplicateAck} className="mt-3 h-11 w-full rounded-2xl bg-[#e0b86a] font-bold text-black disabled:opacity-40"
            onClick={() => { if (recoverSplSendLock()) { setLock({ kind: "idle" }); setError(null); } }}>Unlock coin sending</button>
        </div>
      ) : null}


      {(stage.kind === "form" || stage.kind === "preparing") && (
        <>
          <label htmlFor="spl-send-amount" className="mt-5 block font-mono text-[11px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">Amount ({asset.symbol})</label>
          <input id="spl-send-amount" inputMode="decimal" value={amount} placeholder="0.00"
            onChange={(e) => setAmount(e.target.value)}
            className="mt-2 h-16 w-full rounded-2xl border border-[#e0b86a]/35 bg-black/50 px-4 text-center text-4xl font-semibold text-[#fffaf0] outline-none" />
          <p className="mt-2 text-xs text-muted">Beta cap: up to {formatUnits(asset.unitCeiling, asset.decimals)} {asset.symbol} and 1 SOL of value per send, lower wins. SolPortal fee: $0.</p>
          <label htmlFor="spl-send-to" className="mt-4 block text-sm font-medium text-[#f7f1e3]">Recipient wallet address</label>
          <input id="spl-send-to" value={to} placeholder="Destination Solana address" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            onChange={(e) => { setTo(e.target.value); setOffCurveAck(false); }}
            className="mt-2 h-14 w-full rounded-2xl border border-[#e0b86a]/35 bg-black/50 px-4 font-mono text-[14px] text-[#f7f1e3] outline-none" />
          {offCurve ? (
            <label className="mt-3 flex items-start gap-2 text-sm text-[#f3e3bd]">
              <input type="checkbox" checked={offCurveAck} onChange={(e) => setOffCurveAck(e.target.checked)} className="mt-1" />
              This is an off-curve program-derived address. I confirm it can receive {asset.symbol}.
            </label>
          ) : null}
          <div className="mt-5 grid grid-cols-2 gap-3">
            <button type="button" className="h-14 rounded-2xl border border-white/10 text-[15px] font-bold" onClick={onClose}>Cancel</button>
            <button type="button" disabled={stage.kind === "preparing" || !amount || !to.trim() || (offCurve && !offCurveAck)}
              className="h-14 rounded-2xl bg-[#e0b86a] text-[15px] font-bold text-black disabled:opacity-40"
              onClick={() => void review(asset)}>
              {stage.kind === "preparing" ? "Checking…" : "Review send"}
            </button>
          </div>
        </>
      )}

      {stage.kind === "review" && (
        <>
          <dl className="mt-5 grid gap-2 text-sm">
            {([
              ["You send", stage.prepared.ledger.youSend],
              ["Network", stage.prepared.ledger.network],
              ["Mint", stage.prepared.ledger.assetIdentity],
              ["To", stage.prepared.ledger.to],
              ["Recipient gets", stage.prepared.ledger.recipientGets],
              ["Network fee + rent", stage.prepared.ledger.feeEstimate],
              ["Fee maximum", stage.prepared.ledger.feeMaximum],
              ["SolPortal fee", stage.prepared.ledger.solportalFee],
              ["Beta cap", stage.prepared.ledger.betaCap],
              ["Left in wallet", stage.prepared.ledger.leftInWallet],
              ["Check", stage.prepared.ledger.checkResult],
            ] as const).map(([k, v]) => (
              <div key={k} className="flex items-start justify-between gap-4 rounded-xl bg-black/35 px-3 py-2">
                <dt className="shrink-0 text-muted">{k}</dt>
                <dd className="break-all text-right font-mono text-[13px] text-[#f7f1e3]">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-sm text-[#f3e3bd]">{stage.prepared.ledger.finality}</p>
          <button type="button" className="mt-5 h-12 w-full rounded-2xl border border-white/10 text-[15px] font-bold" onClick={() => setStage({ kind: "form", asset })}>Back</button>
          <div className="mt-3">
            <SwipeToConfirm label={stage.prepared.ledger.swipeLabel} disabled={false} onConfirm={() => void send(asset, stage.prepared)} />
          </div>
        </>
      )}

      {stage.kind === "sending" && (
        <p role="status" className="mt-5 text-sm text-[#f3e3bd]">
          Sending…{stage.sig ? <> Signature <span className="break-all font-mono">{stage.sig}</span>. Don&apos;t send again while this confirms.</> : null}
        </p>
      )}
      {stage.kind === "done" && (
        <>
          <p role="status" className="mt-5 text-sm text-[#f3e3bd]">Sent. Signature <span className="break-all font-mono">{stage.sig}</span></p>
          <button type="button" className="mt-4 h-14 w-full rounded-2xl bg-[#e0b86a] text-[15px] font-bold text-black" onClick={onFinished}>Done</button>
        </>
      )}
    </div>
  );
}
