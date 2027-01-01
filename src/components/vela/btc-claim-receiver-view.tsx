// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * /claim-btc: receiver side of a BTC claim link. Secret fragment
 * is lifted by the head guard, taken once into a ref, never stored
 * or sent to SolPortal servers. Receiver pastes a Bitcoin
 * address, reviews the full address + exact sweep amount, claims.
 * No claim button before the funding has 1 confirmation
 * ("sealing"). Terms/18+ gate stands before destination entry and
 * claiming, asserted in code too.
 */
import { useEffect, useRef, useState } from "react";
import { BrandBadge, engravedGoldButton, engravedGoldCard, engravedKicker } from "@/components/vela/ui";
import { ExternalTermsGate } from "@/components/vela/external-terms-gate";
import { ClaimEnvelope } from "@/components/vela/claim-envelope";
import { takeClaimFragment } from "@/lib/vela/claim-scrub";
import { decodeBtcClaimFragment } from "@/lib/vela/btc-claim-link";
import { formatBtc, planBtcClaimSweep, validateBtcDestination } from "@/lib/vela/btc-send";
import { btcEnvelopeAddress, readBtcEnvelope, sweepBtcEnvelope, type BtcEnvelopeState } from "@/lib/vela/btc-claim-client";
import { assertExternalTerms } from "@/lib/vela/terms-ack";
import { useExternalTerms } from "@/lib/vela/use-external-terms";

const stampedPrimary = `flex h-12 w-full items-center justify-center rounded-control px-4 text-base ${engravedGoldButton}`;

type Phase =
  | { kind: "loading" }
  | { kind: "invalid" }
  | { kind: "ready"; state: BtcEnvelopeState }
  | { kind: "empty"; state: BtcEnvelopeState }
  | { kind: "sealing"; state: BtcEnvelopeState }
  | { kind: "done"; txid: string; to: string; outputSats: bigint; leftoverSats: bigint }
  | { kind: "error"; message: string };

export function BtcClaimReceiverView() {
  const fragmentRef = useRef<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [destination, setDestination] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const terms = useExternalTerms();

  async function load(fragment: string) {
    const key = decodeBtcClaimFragment(fragment);
    if (!key) return setPhase({ kind: "invalid" });
    try {
      const envelopeAddress = await btcEnvelopeAddress(key);
      const state = await readBtcEnvelope(envelopeAddress);
      setPhase(state.confirmedSats > 0n ? { kind: "ready", state } : state.unconfirmedSats > 0n ? { kind: "sealing", state } : { kind: "empty", state });
    } catch (e) {
      setPhase({ kind: "error", message: e instanceof Error ? e.message : "Bitcoin couldn't be read. Nothing was sent." });
    } finally {
      key.fill(0);
    }
  }

  useEffect(() => {
    const fragment = takeClaimFragment(window as unknown as Parameters<typeof takeClaimFragment>[0]);
    if (!fragment || !decodeBtcClaimFragment(fragment)) {
      setPhase({ kind: "invalid" });
      return;
    }
    fragmentRef.current = fragment;
    void load(fragment);
  }, []);

  const state = phase.kind === "ready" || phase.kind === "empty" || phase.kind === "sealing" ? phase.state : null;
  const destCheck = state && destination.trim()
    ? validateBtcDestination(destination, { from: state.envelopeAddress })
    : null;
  const sweep = state && destCheck?.ok
    ? planBtcClaimSweep({
        envelopeAddress: state.envelopeAddress, destination,
        utxos: state.utxos, feeRateSatVb: state.feeRateSatVb,
      })
    : null;

  async function claim() {
    if (!state || !fragmentRef.current || busy) return;
    setBusy(true); setErr(null);
    try {
      assertExternalTerms();
      const result = await sweepBtcEnvelope({ fragment: fragmentRef.current, destination, reviewed: state });
      fragmentRef.current = null;
      setPhase({ kind: "done", ...result });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The claim failed. Nothing was sent again.");
      if (fragmentRef.current) void load(fragmentRef.current);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="safe-page-top mx-auto min-h-dvh max-w-md px-5 pb-10" style={{ background: "radial-gradient(circle at 50% 18%, #1a1409 0%, #000 72%)", color: "#f5ead2" }}>
      <div className="flex items-center gap-2 pt-4">
        <BrandBadge />
        <p className={engravedKicker}>SolPortal · Claim BTC</p>
      </div>
      <ClaimEnvelope state={phase.kind === "done" ? "opened" : phase.kind === "empty" ? "recalled" : "sealed"} className="mx-auto mt-6 w-full max-w-[320px]" />
      <h1 className="mt-4 text-center text-3xl font-semibold tracking-tight text-balance">
        {phase.kind === "done" ? "Claim broadcast." : phase.kind === "empty" ? "This link is empty." : phase.kind === "sealing" ? "Sealing…" : phase.kind === "invalid" ? "This link can't be opened." : "BTC sealed in a link."}
      </h1>
      <p className="mt-2 text-center text-sm text-pretty text-muted">
        Anyone with this link can claim it — private DM only. Beta: up to 0.002 BTC and 0.5 SOL of value per link, no SolPortal fee. Open beta, not independently audited. Start small.
      </p>
      <p className="mx-auto mt-2 max-w-80 text-center text-sm font-semibold text-pretty text-[#f3e3bd]" role="note">
        This link pays BTC on Bitcoin only. Paste your Bitcoin wallet address — no account, no connect, no signing.
      </p>

      {phase.kind === "loading" ? <p className="mt-6 text-center text-sm text-muted" role="status">Reading the envelope on Bitcoin…</p> : null}
      {phase.kind === "invalid" ? (
        <section className={`${engravedGoldCard} mt-6 p-5`}>
          <p className="text-sm text-pretty">The link is damaged or incomplete. Ask the sender for a fresh private link — never post a claim link in public.</p>
        </section>
      ) : null}
      {phase.kind === "error" ? (
        <section className={`${engravedGoldCard} mt-6 p-5`}>
          <p className="text-sm text-pretty">{phase.message}</p>
          <button type="button" className={`${stampedPrimary} mt-4`} onClick={() => fragmentRef.current && void load(fragmentRef.current)}>Try again</button>
        </section>
      ) : null}
      {phase.kind === "empty" ? (
        <section className={`${engravedGoldCard} mt-6 p-5`}>
          <p className="text-sm text-pretty">Nothing is left in this envelope — it was already claimed or taken back. Ask the sender for a new link if you were expecting BTC.</p>
        </section>
      ) : null}
      {phase.kind === "sealing" ? (
        <section className={`${engravedGoldCard} mt-6 p-5`}>
          <p className="text-sm text-pretty">Sealing — waiting for Bitcoin confirmation. The link opens after the funding transaction confirms, usually about 10 minutes. Nothing to do yet — check again soon.</p>
          <button type="button" className={`${stampedPrimary} mt-4`} onClick={() => fragmentRef.current && void load(fragmentRef.current)}>Check again</button>
        </section>
      ) : null}
      {phase.kind === "done" ? (
        <section className={`${engravedGoldCard} mt-6 p-5`}>
          <p className="text-base font-semibold">{formatBtc(phase.outputSats)} BTC on its way</p>
          <p className="mt-1 font-mono text-xs break-all text-muted">To {phase.to}</p>
          <p className="mt-2 text-sm text-pretty">Broadcast accepted — it lands when Bitcoin confirms it, usually about 10 minutes. First to confirm lands.</p>
          {phase.leftoverSats > 0n ? (
            <p className="mt-2 text-sm text-pretty">{formatBtc(phase.leftoverSats)} BTC stays in the envelope. Open this same link again after confirmation to claim the rest.</p>
          ) : null}
          <a className="mt-3 inline-block text-sm font-semibold text-[#e0b86a] underline" href={`https://mempool.space/tx/${phase.txid}`} target="_blank" rel="noreferrer">View on mempool.space</a>
        </section>
      ) : null}

      {phase.kind === "ready" && state ? (
        <section className={`${engravedGoldCard} mt-6 p-5`}>
          <p className="text-sm text-muted">In the envelope</p>
          <p className="text-2xl font-semibold tabular-nums">{formatBtc(state.confirmedSats)} BTC</p>
          <p className="mt-1 text-xs text-pretty text-muted">That includes the miner-fee reserve. You receive the amount plus unused reserve, minus the claim miner fee.</p>
          {terms.acked === false ? (
            <div className="mt-4"><ExternalTermsGate
                onAccept={terms.accept}
                title="Before you claim"
                body="SolPortal asks once for the current Terms before a mainnet claim link takes a destination address or claims. Seeing what the link holds stays free."
                declinedTitle="Nothing claimed"
                declinedBody="The link still holds what it holds. Review the current Terms whenever you are ready to claim it."
                saveError="SolPortal couldn't save that on this device. Nothing was claimed."
              /></div>
          ) : (
            <>
              <label className="mt-4 block text-sm font-semibold" htmlFor="btc-claim-destination">Your Bitcoin address</label>
              <input
                id="btc-claim-destination"
                value={destination} disabled={busy}
                onChange={(e) => setDestination(e.target.value)}
                placeholder="bc1q…"
                autoComplete="off"
                spellCheck={false}
                className="mt-1 h-12 w-full rounded-control border border-line bg-black/40 px-3 font-mono text-sm break-all"
              />
              {destination.trim() && destCheck && !destCheck.ok ? (
                <p className="mt-2 text-sm text-red-300" role="alert">{destCheck.reason}</p>
              ) : null}
              {sweep && !sweep.ok ? <p className="mt-2 text-sm text-red-300" role="alert">{sweep.reason}</p> : null}
              {sweep?.ok ? (
                <div className="mt-4 rounded-control border border-line bg-black/30 p-3 text-sm">
                  <p className="font-semibold">Review</p>
                  <p className="mt-1 tabular-nums">You receive {formatBtc(sweep.value.outputSats)} BTC on Bitcoin</p>
                  <p className="mt-1 font-mono text-xs break-all text-muted">To {sweep.value.destination}</p>
                  <p className="mt-1 text-xs text-muted">Miner fee {formatBtc(sweep.value.feeSats)} BTC, paid from the envelope. Final once confirmed — first to confirm lands if the sender takes it back.</p>
                  {sweep.value.leftoverSats > 0n ? (
                    <p className="mt-1 text-xs text-muted">{formatBtc(sweep.value.leftoverSats)} BTC stays in the envelope for a second claim after confirmation.</p>
                  ) : null}
                </div>
              ) : null}
              {err ? <p className="mt-3 text-sm text-red-300" role="alert">{err}</p> : null}
              <button type="button" disabled={!sweep?.ok || busy} onClick={() => void claim()} className={`${stampedPrimary} mt-4 disabled:opacity-40`}>
                {busy ? "Claiming…" : sweep?.ok ? `Claim ${formatBtc(sweep.value.outputSats)} BTC` : "Claim BTC"}
              </button>
            </>
          )}
        </section>
      ) : null}
    </main>
  );
}
