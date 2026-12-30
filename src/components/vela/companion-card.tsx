// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Opt-in companion other-chain addresses for private-key wallets. Backup gate before addresses show. */
import { useEffect, useState } from "react";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { shortAddr } from "@/lib/vela/format";
import { GhostButton, PrimaryButton, SectionLabel } from "@/components/vela/ui";

type Addresses = { evm: string; btc: string; ton: string };

export function CompanionCard() {
  const [attached, setAttached] = useState<boolean | null>(null);
  const [phrase, setPhrase] = useState<string | null>(null);
  const [existing, setExisting] = useState("");
  const [confirmWord, setConfirmWord] = useState("");
  const [checked, setChecked] = useState(false);
  const [addresses, setAddresses] = useState<Addresses | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void loadMainnet().then((m) => setAttached(m.companionStatus().attached)).catch(() => setAttached(false)); }, []);
  const words = phrase?.split(" ") ?? [];
  const quizIndex = words.length ? 3 : 0;

  async function begin() {
    setError(null); setBusy(true);
    try { setPhrase((await loadMainnet()).beginCompanionSetup()); }
    catch (e) { setError(e instanceof Error ? e.message : "Unlock your wallet first."); }
    finally { setBusy(false); }
  }
  async function attach(value: string, verified: boolean) {
    setError(null); setBusy(true);
    try {
      const out = await (await loadMainnet()).attachCompanionAddresses(value, verified);
      setAddresses(out); setAttached(true); setPhrase(null); setExisting("");
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn't save companion addresses."); }
    finally { setBusy(false); }
  }

  return (
    <div className="mt-4 rounded-card border border-line bg-surface p-4" data-testid="companion-card">
      <SectionLabel>Other-chain addresses</SectionLabel>
      <p className="mt-2 text-sm text-pretty text-muted">
        Your Solana private key covers Solana only. Add companion BTC, BNB, ETH and GRAM addresses with a fresh phrase.
        Your Solana key will not restore these. Back up the companion phrase before receiving.
      </p>
      {attached && !addresses ? <p className="mt-2 text-sm text-[#e0b86a]">Companion addresses are on. See them on Home and Receive.</p> : null}
      {addresses ? (
        <ul className="mt-3 space-y-1 text-sm">
          <li>ETH / BNB: {shortAddr(addresses.evm)}</li>
          <li>BTC: {shortAddr(addresses.btc)}</li>
          <li>GRAM: {shortAddr(addresses.ton)}</li>
        </ul>
      ) : null}
      {!attached && !phrase ? (
        <div className="mt-3 grid gap-2">
          <PrimaryButton disabled={busy || attached === null} onClick={() => void begin()}>Add other-chain addresses</PrimaryButton>
          <label className="text-xs text-muted">Already have a companion phrase?
            <textarea value={existing} onChange={(e) => setExisting(e.target.value)} rows={2} className="mt-1 w-full rounded-control border border-line bg-background px-3 py-2 text-sm" placeholder="Paste companion phrase" autoComplete="off" />
          </label>
          <label className="flex gap-2 text-xs text-muted"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> I backed up this phrase. My Solana key will not restore these addresses.</label>
          <GhostButton disabled={busy || !existing.trim() || !checked} onClick={() => void attach(existing, checked)}>Attach companion phrase</GhostButton>
        </div>
      ) : null}
      {phrase ? (
        <div className="mt-3">
          <ol className="grid grid-cols-3 gap-2 text-sm">
            {words.map((w, i) => <li key={i} className="rounded-control border border-line px-2 py-1.5">{i + 1}. {w}</li>)}
          </ol>
          <label className="mt-3 block text-xs text-muted">Type word {quizIndex + 1} to prove backup
            <input value={confirmWord} onChange={(e) => setConfirmWord(e.target.value)} className="mt-1 w-full rounded-control border border-line bg-background px-3 py-2 text-sm" autoComplete="off" />
          </label>
          <label className="mt-2 flex gap-2 text-xs text-muted"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> I wrote it down. My Solana key will not restore these addresses.</label>
          <div className="mt-3 grid gap-2">
            <PrimaryButton disabled={busy || !checked || confirmWord.trim().toLowerCase() !== words[quizIndex]} onClick={() => void attach(phrase, checked && confirmWord.trim().toLowerCase() === words[quizIndex])}>Backup verified — show addresses</PrimaryButton>
            <GhostButton disabled={busy} onClick={() => { setPhrase(null); setConfirmWord(""); setChecked(false); }}>Solana only for now</GhostButton>
          </div>
        </div>
      ) : null}
      {error ? <p className="mt-2 text-sm text-danger" role="alert">{error}</p> : null}
    </div>
  );
}
