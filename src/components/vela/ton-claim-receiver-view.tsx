// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * /claim-ton: the receiver's side of a GRAM claim link. The fragment's
 * network letter decides everything: t1m mainnet (real GRAM), t1t testnet.
 *
 * The secret arrives in the URL fragment; the head guard (claim-scrub.ts)
 * lifts it out of the address bar before analytics or the app load, and this
 * page takes it once into a ref — memory only, never state that could be
 * logged, never storage, never sent to a server. No amount shows before the
 * pull; the amount truth is read from chain, never from the link.
 *
 * Paste-address everywhere in v1 (no claim-to-my-wallet: that would pull the
 * keystore onto the bearer page). Address forms are never converted
 * between networks. Empty ≠ not checked: a failed/429 read says
 * NOT CHECKED and never calls the link empty or invalid.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/claim-envelope-asset";
import { takeClaimFragment } from "@/lib/vela/claim-scrub";
// Engine + address derivation load on pull/claim only: statically importing
// them would drag ton-v4r2 (keystore chunk) into this startup route.
import {
  CLAIM_UNKNOWN_SENTENCE,
  EMPTY_SENTENCE,
  FROZEN_SENTENCE,
  MALFORMED_REFUSAL,
  checkTonClaimReceiverAddress,
  classifyTonClaimFragment,
  classifyTonClaimReadError,
  formatAboutGram,
  makeSingleFlight,
  parseLifeboatPaste,
  tonClaimExplorerUrl,
  truncateTonAddress,
} from "@/lib/vela/ton-claim-receiver";

const SERIF = { fontFamily: "Georgia, 'Times New Roman', serif" } as const;
const GOLD_BTN =
  "flex min-h-14 w-full items-center justify-center rounded-2xl bg-[linear-gradient(180deg,#f0d49a,#e0b86a)] px-4 text-base font-bold text-[#241a08] disabled:opacity-40";
const OUTLINE_BTN =
  "flex min-h-14 w-full items-center justify-center rounded-2xl border border-[#e0b86a]/70 px-4 text-base font-bold text-[#e0b86a] disabled:opacity-40";
const INPUT =
  "h-12 w-full border-0 border-b border-[#e0b86a]/40 bg-transparent px-1 text-base text-[#f3ead8] outline-none placeholder:text-[#b3a78d]/60 focus:border-[#e0b86a]";

type Phase =
  | { kind: "gate" }
  | { kind: "checking" }
  | { kind: "notchecked"; sentence: string }
  | { kind: "empty" }
  | { kind: "frozen" }
  | { kind: "ready"; balanceNano: bigint }
  | { kind: "confirm"; balanceNano: bigint; address: string }
  | { kind: "claiming"; balanceNano: bigint; address: string }
  | { kind: "unknown"; address: string }
  | { kind: "claimed"; address: string; hash: string }
  | { kind: "malformed" }
  | { kind: "bare" };

function EnvelopePlate({ stamp, collapsed = false, network = "mainnet" }: { stamp: string; collapsed?: boolean; network?: "mainnet" | "testnet" }) {
  return (
    <div className={`relative overflow-hidden rounded-xl transition-[height] duration-200 ${collapsed ? "h-20" : "h-56"}`} data-testid="tg-claim-receiver-envelope">
      <img src={CLAIM_ENVELOPE_DATA_URL} alt="Black envelope with a gold flame wax seal" draggable={false}
        className="absolute inset-0 h-full w-full origin-[26%_50%] scale-[1.5] object-cover object-center" />
      <span className="absolute top-3 left-3 -rotate-2 border border-[#e0b86a] bg-black/70 px-2 py-1 font-mono text-[11px] font-bold tracking-[0.18em] text-[#f3e3bd]">
        {network === "testnet" ? "TESTNET · NOT REAL GRAM" : "REAL GRAM · BETA"}
      </span>
      <span aria-hidden className="absolute bottom-3 left-3 border border-dashed border-[#e0b86a]/80 bg-black/60 px-2 py-1 font-mono text-[10px] font-bold tracking-widest text-[#f3e3bd]">
        {stamp}
      </span>
      <span aria-hidden className="absolute right-3 bottom-3 bg-black/60 px-2 py-1 text-right font-mono text-[10px] tracking-widest text-[#e0b86a]">
        10 GRAM MAX / PLACED
        <br />
        incl. 0.05 reserve
      </span>
    </div>
  );
}

function Stamp({ children }: { children: ReactNode }) {
  return (
    <p className="inline-block -rotate-2 border-2 border-[#e0b86a] px-3 py-1 font-mono text-sm font-bold tracking-[0.22em] text-[#f3e3bd]">
      {children}
    </p>
  );
}

function hapticSuccess() {
  try {
    const tg = (window as unknown as { Telegram?: { WebApp?: { HapticFeedback?: { notificationOccurred?: (t: string) => void } } } }).Telegram?.WebApp;
    tg?.HapticFeedback?.notificationOccurred?.("success");
  } catch {
    /* haptic is decoration; never block a claim on it */
  }
}

export function TonClaimReceiverView() {
  const seedRef = useRef<Uint8Array | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "bare" });
  const [address, setAddress] = useState("");
  const [addrError, setAddrError] = useState<string | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [lifeboat, setLifeboat] = useState("");
  const [lifeboatError, setLifeboatError] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [network, setNetwork] = useState<"mainnet" | "testnet">("mainnet");
  const [claimPaused, setClaimPaused] = useState(false);
  const unit = network === "testnet" ? "testnet GRAM" : "GRAM";
  const claimOnceRef = useRef<(() => Promise<void>) | null>(null);
  const unknownToRef = useRef<string | null>(null);
  const claimAddressRef = useRef<string>("");

  useEffect(() => {
    // Scrub first (head guard already did; takeClaimFragment is the fallback),
    // classify in memory, no network until the receiver pulls the thread.
    const fragment = takeClaimFragment(window as unknown as Parameters<typeof takeClaimFragment>[0]);
    const cls = classifyTonClaimFragment(fragment);
    if (cls.kind === "testnet" || cls.kind === "mainnet") {
      seedRef.current = cls.seed;
      setNetwork(cls.kind);
      setPhase({ kind: "gate" });
    }
    else if (cls.kind === "malformed") setPhase({ kind: "malformed" });
    else setPhase({ kind: "bare" });
  }, []);

  async function pull() {
    const seed = seedRef.current;
    if (!seed || phase.kind === "checking") return;
    setPhase({ kind: "checking" });
    setClaimError(null);
    try {
      const [{ readTonClaimStatus, readTonClaimSwitches }, { tonClaimAddress }] = await Promise.all([
        import("@/lib/vela/ton-claim-engine"),
        import("@/lib/vela/ton-claim-link"),
      ]);
      claimAddressRef.current = tonClaimAddress(seed, network);
      try { setClaimPaused((await readTonClaimSwitches(network)).claimPaused); } catch { /* server still enforces */ }
      const { status } = await readTonClaimStatus(seed, {}, network);
      // After an unconfirmed claim, "still waiting" may mean it hasn't landed
      // yet — never bounce back to a fresh claim form (no rebroadcast).
      if (status.kind === "waiting" && unknownToRef.current) setPhase({ kind: "unknown", address: unknownToRef.current });
      else if (status.kind === "waiting") setPhase({ kind: "ready", balanceNano: status.balanceNano });
      else if (status.kind === "frozen") setPhase({ kind: "frozen" });
      else setPhase({ kind: "empty" });
    } catch (e) {
      setPhase({ kind: "notchecked", sentence: classifyTonClaimReadError(e).sentence });
    }
  }

  function toConfirm(balanceNano: bigint) {
    if (!seedRef.current) return;
    const check = checkTonClaimReceiverAddress(address, claimAddressRef.current, network);
    if (!check.ok) {
      setAddrError(check.error);
      if (/seed phrase/i.test(check.error)) setAddress("");
      return;
    }
    setAddrError(null);
    setClaimError(null);
    setPhase({ kind: "confirm", balanceNano, address: check.address });
  }

  function claim(balanceNano: bigint, to: string) {
    // Double-tap joins the one running sweep; the engine guard is lock two.
    if (!claimOnceRef.current) {
      claimOnceRef.current = makeSingleFlight(async () => {
        const seed = seedRef.current;
        if (!seed) return;
        setPhase({ kind: "claiming", balanceNano, address: to });
        setClaimError(null);
        try {
          const { executeTonClaimSweep } = await import("@/lib/vela/ton-claim-engine");
          const result = await executeTonClaimSweep({ seed, recipient: to, network, purpose: "claim" });
          if (result.status === "confirmed") {
            hapticSuccess();
            setPhase({ kind: "claimed", address: to, hash: result.hash });
          } else {
            unknownToRef.current = to;
            setPhase({ kind: "unknown", address: to });
          }
        } catch (e) {
          // Engine throws only pre-broadcast / explicit not-sent: nothing was sent.
          setClaimError(e instanceof Error ? e.message : "Nothing was sent. Try again.");
          setPhase({ kind: "confirm", balanceNano, address: to });
        } finally {
          claimOnceRef.current = null;
        }
      });
    }
    void claimOnceRef.current();
  }

  function submitLifeboat() {
    const pasted = lifeboat;
    setLifeboat(""); // cleared on every submit; never echoed back
    const result = parseLifeboatPaste(pasted);
    if (!result.ok) {
      setLifeboatError(result.error);
      return;
    }
    setLifeboatError(null);
    seedRef.current = result.seed;
    setNetwork(result.network);
    setPhase({ kind: "gate" });
  }

  const showLifeboat = phase.kind === "bare" || phase.kind === "malformed";

  return (
    <main className="min-h-dvh bg-[radial-gradient(ellipse_at_50%_0%,#1a1409_0%,#000_75%)] px-4 pt-4 pb-8 text-[#f3ead8] [color-scheme:dark]">
      <div className="mx-auto w-full max-w-[430px]">
        <header className="flex items-center justify-between border-b border-[#e0b86a]/25 pb-3">
          <span className="text-base font-bold tracking-wide">SolPortal</span>
          <span className="font-mono text-xs font-bold tracking-[0.28em] text-[#e0b86a]">{network === "testnet" ? "TESTNET" : "BETA · 10 MAX"}</span>
        </header>

        {phase.kind === "gate" || phase.kind === "checking" || phase.kind === "notchecked" ? (
          <section className="pt-6 text-center">
            <p className="font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">GRAM inside</p>
            <h1 style={SERIF} className="mt-3 text-4xl leading-tight">
              Someone sealed
              <br />
              <em className="text-[#e0b86a]">GRAM for you.</em>
            </h1>
            <p className="mx-auto mt-3 max-w-[320px] text-sm text-[#b3a78d]">
              {network === "testnet" ? "Testnet — no real value. " : "Real GRAM. "}No GRAM, signing or connect needed to claim — just your TON address.
            </p>
            <div className="mt-5 text-left">
              <EnvelopePlate stamp="GRAM INSIDE" network={network} />
            </div>
            {phase.kind === "notchecked" ? (
              <div className="mt-5" role="alert">
                <Stamp>NOT CHECKED</Stamp>
                <p className="mx-auto mt-3 max-w-[340px] text-sm text-[#b3a78d]">{phase.sentence}</p>
              </div>
            ) : (
              <p className="mt-5 text-sm text-[#b3a78d]">
                Amount shows after the chain check.
                <br />
                Never trust an amount in a link.
              </p>
            )}
            <button type="button" data-testid="tg-claim-pull" disabled={phase.kind === "checking"}
              onClick={() => void pull()} className={`${GOLD_BTN} mt-6`}>
              {phase.kind === "checking" ? "Checking the chain…" : phase.kind === "notchecked" ? "Pull the thread again" : "Pull the thread"}
            </button>
            <p className="mt-3 text-xs text-[#b3a78d]">
              Anyone with this link can claim it — keep it in your private DM.
            </p>
          </section>
        ) : null}

        {phase.kind === "ready" ? (
          <section className="pt-6">
            <div className="text-center">
              <p className="font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">Chain checked</p>
              <h1 style={SERIF} className="mt-3 text-3xl leading-tight">
                About {formatAboutGram(phase.balanceNano)} {unit} inside
              </h1>
              <p className="mx-auto mt-3 max-w-[340px] text-sm text-[#b3a78d]">
                {network === "testnet" ? "Testnet — no real value. " : ""}Paste your TON {network} address and it lands there.
                No GRAM, signing or connect needed.
              </p>
            </div>
            <div className="mt-5">
              <EnvelopePlate stamp="WAITING" collapsed={typing} network={network} />
            </div>
            <label className="mt-6 block text-sm font-semibold" htmlFor="tg-claim-address">
              Your TON {network} address ({network === "testnet" ? "kQ… or 0Q…" : "EQ… or UQ…"})
            </label>
            <input id="tg-claim-address" data-testid="tg-claim-address" className={INPUT} value={address}
              onChange={(e) => { setAddress(e.target.value); setAddrError(null); }}
              onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
              placeholder={network === "testnet" ? "0Q…" : "UQ…"} autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
            {addrError ? <p role="alert" className="mt-2 text-sm text-[#d98a7a]">{addrError}</p> : null}
            <button type="button" data-testid="tg-claim-to-confirm" onClick={() => toConfirm(phase.balanceNano)} className={`${GOLD_BTN} mt-5`}>
              Check where it lands
            </button>
            <p className="mt-3 text-center text-xs text-[#b3a78d]">
              {network === "testnet" ? "Mainnet" : "Testnet"} addresses are refused, never converted.
            </p>
          </section>
        ) : null}

        {phase.kind === "confirm" || phase.kind === "claiming" ? (
          <section className="pt-6 text-center">
            <p className="font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">Before you claim</p>
            <h1 style={SERIF} className="mt-3 text-3xl leading-tight">
              About {formatAboutGram(phase.balanceNano)} {unit}
            </h1>
            <p className="mt-4 text-sm text-[#b3a78d]">Lands at</p>
            <p className="mt-1 font-mono text-lg font-bold text-[#f3e3bd]" data-testid="tg-claim-landing">
              {truncateTonAddress(phase.address)}
            </p>
            <p className="mx-auto mt-2 max-w-[320px] text-sm text-[#b3a78d]">
              Check that's your {network} wallet. Once claimed, this link is empty.
            </p>
            <div className="mt-5 text-left">
              <EnvelopePlate stamp={phase.kind === "claiming" ? "CLAIMING" : "WAITING"} network={network} />
            </div>
            {claimPaused ? <p role="status" className="mt-4 text-sm font-bold text-[#e0b86a]">Claiming is paused right now. Your link still holds the GRAM — try again later, or ask the sender to take it back.</p> : null}
            {claimError ? <p role="alert" className="mt-4 text-sm text-[#d98a7a]">{claimError}</p> : null}
            <button type="button" data-testid="tg-claim-claim" disabled={phase.kind === "claiming" || claimPaused}
              onClick={() => phase.kind === "confirm" && claim(phase.balanceNano, phase.address)} className={`${GOLD_BTN} mt-6`}>
              {phase.kind === "claiming" ? "Claiming — submitted, waiting to land…" : claimPaused ? "Claiming paused" : "Claim it"}
            </button>
            {phase.kind === "claiming" ? (
              <p className="mt-3 text-xs text-[#b3a78d]">Submitted is not landed. Keep this page open.</p>
            ) : (
              <button type="button" onClick={() => setPhase({ kind: "ready", balanceNano: phase.balanceNano })}
                className="mt-3 min-h-11 w-full text-sm font-semibold text-[#e0b86a]">
                Use a different address
              </button>
            )}
          </section>
        ) : null}

        {phase.kind === "claimed" ? (
          <section className="pt-6 text-center">
            <p className="font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">{network} · claimed</p>
            <h1 style={SERIF} className="mt-3 text-4xl leading-tight">
              It's <em className="text-[#e0b86a]">yours.</em>
            </h1>
            <p className="mt-4 text-sm text-[#b3a78d]">
              Landed at <span className="font-mono font-bold text-[#f3e3bd]">{truncateTonAddress(phase.address)}</span> on {network}.
              This link is empty now.
            </p>
            <div className="mt-5 text-left">
              <EnvelopePlate stamp="CLAIMED" network={network} />
            </div>
            {tonClaimExplorerUrl(phase.hash, network) ? (
              <a href={tonClaimExplorerUrl(phase.hash, network)!} target="_blank" rel="noreferrer"
                className={`${OUTLINE_BTN} mt-6`} data-testid="tg-claim-explorer">
                View on explorer ↗
              </a>
            ) : null}
            <a href="https://t.me/SolPortalWalletbot" target="_blank" rel="noreferrer" className={`${GOLD_BTN} mt-3`}>
              Send one back
            </a>
            <p className="mt-3 text-xs text-[#b3a78d]">Opens SolPortal in Telegram. Seal GRAM in a DM, one person claims it.</p>
          </section>
        ) : null}

        {phase.kind === "unknown" ? (
          <section className="pt-6 text-center">
            <Stamp>STILL CLAIMING</Stamp>
            <h1 style={SERIF} className="mt-4 text-3xl leading-tight">Not confirmed yet.</h1>
            <p className="mx-auto mt-3 max-w-[340px] text-sm text-[#b3a78d]" role="alert">{CLAIM_UNKNOWN_SENTENCE}</p>
            <p className="mt-3 text-sm text-[#b3a78d]">
              Landing at <span className="font-mono font-bold text-[#f3e3bd]">{truncateTonAddress(phase.address)}</span> if it lands.
            </p>
            <button type="button" data-testid="tg-claim-check-status" onClick={() => void pull()} className={`${GOLD_BTN} mt-6`}>
              Check link status
            </button>
          </section>
        ) : null}

        {phase.kind === "empty" || phase.kind === "frozen" ? (
          <section className="pt-6 text-center">
            <Stamp>{phase.kind === "empty" ? "EMPTY" : "FROZEN"}</Stamp>
            <h1 style={SERIF} className="mt-4 text-3xl leading-tight">
              {phase.kind === "empty" ? "Nothing left in this link." : "This link can't be claimed."}
            </h1>
            <p className="mx-auto mt-3 max-w-[340px] text-sm text-[#b3a78d]">
              {phase.kind === "empty" ? EMPTY_SENTENCE : FROZEN_SENTENCE}
            </p>
            <div className="mt-5 text-left">
              <EnvelopePlate stamp={phase.kind === "empty" ? "EMPTY" : "FROZEN"} network={network} />
            </div>
            <a href="https://t.me/SolPortalWalletbot" target="_blank" rel="noreferrer" className={`${GOLD_BTN} mt-6`}>
              Send one back
            </a>
          </section>
        ) : null}

        {phase.kind === "malformed" || phase.kind === "bare" ? (
          <section className="pt-6 text-center">
            <p className="font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">GRAM claim link</p>
            <h1 style={SERIF} className="mt-3 text-3xl leading-tight">
              {phase.kind === "bare" ? "Paste your claim link." : "This link can't be opened."}
            </h1>
            <p className="mx-auto mt-3 max-w-[340px] text-sm text-[#b3a78d]" role={phase.kind === "bare" ? undefined : "alert"}>
              {phase.kind === "malformed"
                ? MALFORMED_REFUSAL
                : "Someone sealed GRAM for you in a DM link. Copy the whole link and paste it here — it stays on this phone, never sent to a server."}
            </p>
            <div className="mt-5 text-left">
              <EnvelopePlate stamp="GRAM INSIDE" collapsed={typing} network={network} />
            </div>
          </section>
        ) : null}

        {showLifeboat ? (
          <section className="mt-6" aria-label="Paste your claim link">
            <label className="block text-sm font-semibold" htmlFor="tg-claim-lifeboat">
              Paste the whole claim link
            </label>
            <input id="tg-claim-lifeboat" data-testid="tg-claim-lifeboat" className={INPUT} value={lifeboat}
              onChange={(e) => { setLifeboat(e.target.value); setLifeboatError(null); }}
              onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
              placeholder="https://app.solportalwallet.com/claim-ton#…" autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
            {lifeboatError ? <p role="alert" className="mt-2 text-sm text-[#d98a7a]">{lifeboatError}</p> : null}
            <button type="button" data-testid="tg-claim-lifeboat-open" onClick={submitLifeboat} className={`${GOLD_BTN} mt-5`}>
              Open my link
            </button>
            <p className="mt-3 text-center text-xs text-[#b3a78d]">
              Never paste a seed phrase or private key — SolPortal never asks for one.
            </p>
          </section>
        ) : null}

        <footer className="mt-8 text-center text-xs text-[#b3a78d]">
          18+ · beta caps on · not independently audited ·{" "}
          <a href="/terms.html" className="underline">Terms</a> ·{" "}
          <a href="/privacy.html" className="underline">Privacy</a>
          {network === "testnet" ? <><br />Testnet GRAM has no real value.</> : null}
        </footer>
      </div>
    </main>
  );
}
