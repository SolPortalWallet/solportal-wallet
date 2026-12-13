// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * More > Security: "Post-quantum vault (devnet beta)". EXPERIMENTAL, UNAUDITED, DEVNET ONLY.
 *
 * Hidden unless VITE_QUANTUM_VAULT_DEVNET=true. Acts only on the Devnet wallet, and every send goes
 * through the devnet gate in lib/vela/quantum-vault.ts (cluster name + RPC genesis hash). The Falcon
 * library and devnet code load only when the card is shown.
 */
import { useCallback, useEffect, useState } from "react";
import type { Keypair } from "@solana/web3.js";
import { AlertTriangle, ExternalLink, RefreshCw } from "lucide-react";
import { quantumVaultEnabled, quantumVaultProgramId } from "@/lib/vela/quantum-vault-flag";
import { useVela } from "@/lib/vela/store";
import { DangerButton, GhostButton, PrimaryButton, SectionLabel } from "@/components/vela/ui";

const CLUSTER = "devnet" as const;

type Mods = {
  vault: typeof import("@/lib/vela/quantum-vault");
  devnet: typeof import("@/lib/vela/devnet");
};

async function loadMods(): Promise<Mods> {
  const [vault, devnet] = await Promise.all([import("@/lib/vela/quantum-vault"), import("@/lib/vela/devnet")]);
  return { vault, devnet };
}

function errText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/devnet only/i.test(m)) return m;
  if (/insufficient|0x1\b/i.test(m)) return "Not enough devnet SOL in your Devnet wallet.";
  return m.length > 160 ? `${m.slice(0, 160)}…` : m;
}

export function QuantumVaultCard() {
  if (!quantumVaultEnabled()) return null;
  return <QuantumVaultCardInner />;
}

function QuantumVaultCardInner() {
  const setMore = useVela((s) => s.setMore);
  const setToast = useVela((s) => s.setToast);
  const [programId] = useState(() => quantumVaultProgramId());
  const [mods, setMods] = useState<Mods | null>(null);
  const [wallet, setWallet] = useState<Keypair | null | undefined>(undefined);
  const [vaultSol, setVaultSol] = useState<number | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  /** Everything in the vault account, rent deposit included: what Close sends back. */
  const [totalSol, setTotalSol] = useState<number | null>(null);
  const [vaultExists, setVaultExists] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState<null | "move" | "withdraw" | "close" | "load">(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSig, setLastSig] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void loadMods().then((m) => {
      if (!live) return;
      setMods(m);
      setWallet(m.devnet.loadKeypair());
    });
    return () => {
      live = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!mods || !wallet || !programId) return;
    setBusy("load");
    setError(null);
    try {
      const keys = mods.vault.keysForDevnetWallet(wallet);
      const info = await mods.vault.readVault(CLUSTER, mods.devnet.devnetConnection(), programId, keys);
      setAddress(info.address.toBase58());
      setVaultSol(info.withdrawableLamports / 1e9);
      setTotalSol(info.lamports / 1e9);
      setVaultExists(info.exists);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  }, [mods, wallet, programId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function act(kind: "move" | "withdraw") {
    if (!mods || !wallet || !programId) return;
    const sol = Number(amount);
    if (!Number.isFinite(sol) || sol <= 0) {
      setError("Enter an amount above 0");
      return;
    }
    setBusy(kind);
    setError(null);
    try {
      const conn = mods.devnet.devnetConnection();
      const sig =
        kind === "move"
          ? await mods.vault.moveToVault(CLUSTER, conn, programId, wallet, sol)
          : await mods.vault.withdrawFromVault(CLUSTER, conn, programId, wallet, sol);
      await mods.devnet.confirmDevnet(sig);
      setLastSig(sig);
      setAmount("");
      setToast(kind === "move" ? "Moved to the vault (devnet)" : "Withdrawn from the vault (devnet)");
      await refresh();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  }

  async function closeVaultNow() {
    if (!mods || !wallet || !programId) return;
    setBusy("close");
    setError(null);
    try {
      const sig = await mods.vault.closeVault(CLUSTER, mods.devnet.devnetConnection(), programId, wallet);
      await mods.devnet.confirmDevnet(sig);
      setLastSig(sig);
      setConfirmClose(false);
      setToast("Vault closed. Everything went back to your Devnet wallet (devnet)");
      await refresh();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  }

  const disabled = !mods || !wallet || !programId || busy !== null;

  return (
    <div className="mt-4 rounded-card border border-[#e0b86a]/50 bg-surface p-4" data-testid="quantum-vault-card">
      <SectionLabel>Post-quantum vault (devnet beta)</SectionLabel>
      <div role="alert" className="mt-2 flex items-start gap-2 rounded-control border border-danger/50 px-3 py-2 text-sm font-semibold text-danger">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>Experimental, unaudited, devnet only. Play money only: never real SOL.</span>
      </div>
      <p className="mt-3 text-sm text-pretty text-muted">
        Moves devnet SOL into a vault that only releases it with a Falcon-512 post-quantum signature. The vault key comes from your Devnet
        wallet, so there is nothing new to back up.
      </p>

      {wallet === null ? (
        <div className="mt-3">
          <p className="text-sm text-muted">You need a Devnet wallet first.</p>
          <GhostButton className="mt-2" onClick={() => setMore("devnet")}>
            Open Devnet
          </GhostButton>
        </div>
      ) : !programId ? (
        <p className="mt-3 rounded-control border border-line px-3 py-2 text-sm text-muted">The vault program isn&apos;t on devnet yet. Coming soon.</p>
      ) : (
        <>
          <div className="mt-3 flex items-center justify-between rounded-control border border-line px-3 py-3">
            <span className="text-sm">Vault balance</span>
            <span className="flex items-center gap-2 font-mono text-base font-semibold">
              {vaultSol === null ? "…" : `${vaultSol.toFixed(4)} SOL`}
              <button aria-label="Refresh vault balance" disabled={busy !== null} onClick={() => void refresh()} className="text-muted">
                <RefreshCw className={`size-4 ${busy === "load" ? "animate-spin" : ""}`} aria-hidden />
              </button>
            </span>
          </div>
          <label className="mt-3 block text-sm">
            Amount (devnet SOL)
            <input
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
              placeholder="0.1"
              className="mt-1 h-11 w-full rounded-control border border-line bg-transparent px-3 font-mono text-base"
            />
          </label>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <PrimaryButton disabled={disabled} onClick={() => void act("move")}>
              {busy === "move" ? "Moving…" : "Move to vault"}
            </PrimaryButton>
            <GhostButton disabled={disabled} onClick={() => void act("withdraw")}>
              {busy === "withdraw" ? "Signing…" : "Withdraw"}
            </GhostButton>
          </div>
          {vaultExists ? (
            confirmClose ? (
              <div role="alertdialog" aria-labelledby="qv-close-title" aria-describedby="qv-close-body" className="mt-3 rounded-control border border-danger/50 px-3 py-3" data-testid="quantum-vault-close-confirm">
                <p id="qv-close-title" className="text-sm font-semibold text-danger">
                  Close the vault?
                </p>
                <p id="qv-close-body" className="mt-1 text-sm text-pretty text-muted">
                  This sweeps everything back to your Devnet wallet: the full vault balance plus its rent deposit
                  {totalSol === null ? "" : ` (${totalSol.toFixed(4)} SOL in total)`}, signed with your Falcon-512 key. The vault is then closed. You can
                  open a new one later by moving devnet SOL in again.
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <GhostButton disabled={busy !== null} onClick={() => setConfirmClose(false)}>
                    Cancel
                  </GhostButton>
                  <DangerButton disabled={disabled} onClick={() => void closeVaultNow()}>
                    {busy === "close" ? "Closing…" : "Close vault"}
                  </DangerButton>
                </div>
              </div>
            ) : (
              <DangerButton className="mt-2" disabled={disabled} onClick={() => setConfirmClose(true)}>
                Close vault
              </DangerButton>
            )
          ) : null}
          {address && mods ? (
            <a className="mt-3 inline-flex items-center gap-1 text-xs text-accent" href={mods.devnet.explorerAccount(address)} target="_blank" rel="noreferrer">
              Vault on Solscan (devnet) <ExternalLink className="size-3" aria-hidden />
            </a>
          ) : null}
          {lastSig && mods ? (
            <a className="mt-1 block text-xs text-accent" href={mods.devnet.explorerTx(lastSig)} target="_blank" rel="noreferrer">
              Last transaction
            </a>
          ) : null}
        </>
      )}
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      <p className="mt-3 text-xs text-pretty text-muted">
        Your transaction fee is still paid with your normal devnet key. The first deposit also pays Solana&apos;s current rent deposits for the vault and its generation marker.
      </p>
    </div>
  );
}
