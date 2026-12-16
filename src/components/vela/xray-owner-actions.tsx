// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * X-ray owner actions (loaded on demand): connect the scanned wallet, then review, simulate and sign
 * Revoke / Withdraw stake / Claim ticket transactions. The scan itself stays read-only; nothing here runs
 * unless the user connects a wallet, and every action is only offered when that wallet IS the scanned address.
 */
import { privateImageSrc } from "@/lib/vela/private-image";
import { useEffect, useRef, useState } from "react";
import { Check, LogOut, Wallet as WalletIcon, X } from "lucide-react";
import {
  connectWallet,
  disconnectWallet,
  walletSigner,
  watchWallets,
  type ConnectedWallet,
  type DetectedWallet,
} from "@/lib/vela/external-wallets";
import { chunkErrorText, importFresh, runCritical } from "@/lib/vela/chunk-reload";
import { actionsFoundLamports, REVOKE_LIMIT_NOTE, type XrayAction } from "@/lib/vela/xray-action-rules";
import type { PreparedActions } from "@/lib/vela/xray-actions-client";
import { truncateAddress } from "@/lib/vela/xray";
import { SwipeToConfirm } from "@/components/vela/mainnet-ui";
import { ExternalTermsGate } from "@/components/vela/external-terms-gate";
import { useExternalTerms } from "@/lib/vela/use-external-terms";

function sol(lamports: number): string {
  const v = lamports / 1e9;
  return `${v === 0 ? "0" : v < 0.0001 ? v.toFixed(6) : v.toFixed(4)} SOL`;
}

/** Connect panel shown under the report. Lists Wallet Standard wallets (Phantom, Solflare, Backpack, SolPortal extension). */
export function XrayOwnerConnect({
  address,
  connected,
  onConnected,
  onDisconnected,
}: {
  address: string;
  connected: ConnectedWallet | null;
  onConnected: (c: ConnectedWallet) => void;
  onDisconnected: () => void;
}) {
  const [wallets, setWallets] = useState<DetectedWallet[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const terms = useExternalTerms();

  useEffect(() => watchWallets(setWallets), []);

  const connect = async (w: DetectedWallet) => {
    setError(null);
    setBusy(w.name);
    try {
      onConnected(await connectWallet(w));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/reject|denied|declin|cancel/i.test(msg) ? `${w.name} connection was declined.` : `Couldn't connect ${w.name}: ${msg}`);
    } finally {
      setBusy(null);
    }
  };

  if (connected) {
    const match = connected.address === address;
    return (
      <div className="xray-glass rounded-card p-4" aria-label="Connected wallet">
        <div className="flex items-center gap-3">
          {privateImageSrc(connected.icon) ? <img src={privateImageSrc(connected.icon)!} referrerPolicy="no-referrer" alt="" className="size-8 rounded-lg" /> : <WalletIcon className="size-7 text-accent" aria-hidden />}
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold">{connected.name} connected</p>
            <p className="font-mono text-xs text-muted">{truncateAddress(connected.address)}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              void disconnectWallet(connected);
              onDisconnected();
            }}
            className="flex h-9 items-center gap-1.5 rounded-full border border-white/15 px-3 text-xs font-semibold"
          >
            <LogOut className="size-3.5" aria-hidden /> Disconnect
          </button>
        </div>
        <p className={`mt-2 text-xs ${match ? "text-[#14f195]" : "text-[#ff9a4a]"}`}>
          {match ? "This is the scanned wallet. Actions below need your approval in the wallet." : "This isn't the scanned wallet, so the report stays read-only. Connect the wallet you scanned."}
        </p>
      </div>
    );
  }

  return (
    <div className="xray-glass rounded-card p-4" aria-label="Connect this wallet">
      <p className="text-[15px] font-semibold">Connect this wallet to act on it</p>
      <p className="mt-0.5 text-sm text-muted">Revoke approvals, withdraw found stake or claim tickets. Your wallet asks you to approve every transaction.</p>
      {terms.acked === null ? (
        <p className="mt-3 text-xs text-muted">Looking for wallets…</p>
      ) : terms.acked === false ? (
        <ExternalTermsGate onAccept={terms.accept} />
      ) : wallets && wallets.length ? (
        <ul className="mt-3 grid gap-2">
          {wallets.map((w) => (
            <li key={w.name}>
              <button
                type="button"
                disabled={!!busy}
                onClick={() => void connect(w)}
                className="flex h-11 w-full items-center gap-3 rounded-control border border-white/12 bg-black/30 px-3 text-left text-sm font-semibold transition hover:border-accent/50 disabled:opacity-50"
              >
                {privateImageSrc(w.icon) ? <img src={privateImageSrc(w.icon)!} referrerPolicy="no-referrer" alt="" className="size-6 rounded-md" /> : <WalletIcon className="size-5 text-accent" aria-hidden />}
                <span className="flex-1">{w.name}</span>
                <span className="text-xs text-accent">{busy === w.name ? "Connecting…" : "Connect"}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-muted">{wallets === null ? "Looking for wallets…" : "No Solana wallet found in this browser. Open this page in Phantom, Solflare or Backpack."}</p>
      )}
      {error ? (
        <p className="mt-2 text-xs text-[#ff9a4a]" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

type Run =
  | { kind: "preparing" }
  | { kind: "confirm"; prepared: PreparedActions }
  | { kind: "sending"; prepared: PreparedActions; progress: Array<{ sig?: string; done?: boolean; error?: string }> }
  | { kind: "done"; prepared: PreparedActions; sigs: string[] }
  | { kind: "error"; message: string };

function verb(a: XrayAction): string {
  if (a.kind === "revoke") return "Revoke approval";
  if (a.kind === "withdraw-stake") return `Withdraw ${sol(a.lamports)}`;
  return `Claim ${sol(a.lamports)}`;
}

/** Review sheet: re-checks on chain, simulates, then signs each batch with the connected wallet after the swipe. */
export function XrayActionSheet({
  owner,
  actions,
  onClose,
  onDone,
}: {
  owner: ConnectedWallet;
  actions: XrayAction[];
  onClose: () => void;
  onDone: (accounts: string[]) => void;
}) {
  const [run, setRun] = useState<Run>({ kind: "preparing" });
  const fired = useRef(false);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const { prepareActions } = await importFresh(() => import("@/lib/vela/xray-actions-client"));
        const prepared = await prepareActions(owner.address, actions);
        if (live) setRun({ kind: "confirm", prepared });
      } catch (e) {
        if (live) setRun({ kind: "error", message: chunkErrorText(e) ?? (e instanceof Error ? e.message : "Couldn't simulate.") });
      }
    })();
    return () => {
      live = false;
    };
  }, [owner.address, actions]);

  const send = async (prepared: PreparedActions) => {
    if (fired.current) return;
    fired.current = true;
    setRun({ kind: "sending", prepared, progress: prepared.batches.map(() => ({})) });
    try {
      const sigs = await runCritical(async () => {
        const { sendActions } = await importFresh(() => import("@/lib/vela/xray-actions-client"));
        return sendActions(owner.address, prepared, { kind: "external", signer: walletSigner(owner) }, (i, state) =>
          setRun((r) => (r.kind === "sending" ? { ...r, progress: r.progress.map((p, j) => (j === i ? { ...p, ...state } : p)) } : r)),
        );
      });
      setRun({ kind: "done", prepared, sigs });
      onDone(prepared.batches.flatMap((b) => b.actions.map((a) => a.account)));
    } catch (e) {
      const friendly = chunkErrorText(e);
      if (friendly) setRun({ kind: "error", message: friendly });
    }
  };

  const prepared = run.kind === "confirm" || run.kind === "sending" || run.kind === "done" ? run.prepared : null;
  const all = prepared ? prepared.batches.flatMap((b) => b.actions) : [];
  const found = actionsFoundLamports(all);
  const hasRevoke = all.some((a) => a.kind === "revoke") || actions.some((a) => a.kind === "revoke");
  const failedAt = run.kind === "sending" ? run.progress.findIndex((p) => p.error) : -1;

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/75" role="dialog" aria-modal="true" aria-label="Review before you sign">
      <div className="mx-auto max-h-[92%] w-full max-w-xl overflow-y-auto rounded-t-[28px] border-t-2 border-accent/50 bg-bg px-5 pt-4 pb-8">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold">{run.kind === "done" ? "Done" : "Review before you sign"}</h2>
          {run.kind !== "sending" || failedAt >= 0 ? (
            <button type="button" aria-label="Close" onClick={onClose} className="grid size-11 place-items-center text-fg">
              <X className="size-6" />
            </button>
          ) : null}
        </div>

        {run.kind === "preparing" ? <p className="mt-4 text-base font-semibold">Checking on chain and simulating…</p> : null}
        {run.kind === "error" ? (
          <p className="mt-4 rounded-control border border-danger px-3 py-2 text-sm font-semibold text-danger" role="alert">
            {run.message}
          </p>
        ) : null}

        {prepared ? (
          <>
            <ul className="mt-3 max-h-56 space-y-1 overflow-y-auto rounded-control border border-white/10 bg-surface px-3 py-3 text-sm">
              {all.map((a) => (
                <li key={a.account} className="flex justify-between gap-3">
                  <span className="truncate font-semibold">{a.label}</span>
                  <span className="shrink-0 font-semibold tabular-nums">{verb(a)}</span>
                </li>
              ))}
              {!all.length ? <li className="font-semibold text-muted">Nothing left to do.</li> : null}
            </ul>
            {prepared.excluded.length ? (
              <div className="mt-2 rounded-control border border-amber-400/60 px-3 py-2 text-sm font-semibold text-amber-200">
                Left out:
                {prepared.excluded.map((x) => (
                  <p key={x.action.account}>
                    • {x.action.label} ({truncateAddress(x.action.account)}): {x.reason}
                  </p>
                ))}
              </div>
            ) : null}
            <dl className="mt-3 space-y-2 rounded-control border border-accent/30 bg-surface px-3 py-3 text-sm">
              {found > 0 ? <Row k="SOL found, back to this wallet" v={sol(found)} /> : null}
              <Row k="Network fees (max)" v={sol(prepared.networkFeeLamports)} />
              <Row k="Wallet change after fees" v={`${prepared.simulatedNetLamports < 0 ? "-" : "+"}${sol(Math.abs(prepared.simulatedNetLamports))}`} />
              <Row k="Transactions to approve" v={String(prepared.batches.length)} />
              <Row k="SolPortal fee" v="None" />
              <div className="flex items-start justify-between gap-4">
                <dt className="font-semibold text-fg/90">Simulation</dt>
                <dd className={`font-bold ${prepared.ok ? "text-emerald-300" : "text-danger"}`}>{prepared.ok ? "Will succeed" : "Would fail"}</dd>
              </div>
            </dl>
            {hasRevoke ? <p className="mt-2 text-xs text-muted">{REVOKE_LIMIT_NOTE}</p> : null}
            <p className="mt-1 text-xs text-muted">Funds only ever go to this wallet. SolPortal never deactivates stake.</p>
          </>
        ) : null}

        {run.kind === "confirm" ? (
          <div className="mt-4">
            <SwipeToConfirm
              label="Swipe to approve"
              idleText="Swipe to approve"
              busyText="Waiting for your wallet…"
              disabled={!run.prepared.ok || fired.current}
              onConfirm={() => void send(run.prepared)}
            />
          </div>
        ) : null}

        {run.kind === "sending" ? (
          <ol className="mt-4 space-y-1 text-sm">
            {run.progress.map((p, i) => (
              <li key={i} className={p.error ? "font-semibold text-danger" : "font-semibold"}>
                Transaction {i + 1}: {p.error ? p.error : p.done ? "Confirmed" : p.sig ? "Sent, confirming…" : i === run.progress.findIndex((x) => !x.done) ? "Approve in your wallet…" : "Waiting"}
              </li>
            ))}
          </ol>
        ) : null}

        {run.kind === "done" ? (
          <div className="mt-4 space-y-2 text-sm">
            <p className="flex items-center gap-2 text-base font-bold text-[#14f195]">
              <Check className="size-5" aria-hidden /> All {run.sigs.length} transaction{run.sigs.length === 1 ? "" : "s"} confirmed
            </p>
            {run.sigs.map((sig) => (
              <a key={sig} href={`https://solscan.io/tx/${sig}`} target="_blank" rel="noreferrer" className="block truncate font-mono text-xs text-accent underline">
                {sig}
              </a>
            ))}
            <p className="text-xs text-muted">The report updates on your next scan.</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="shrink-0 font-semibold text-fg/90">{k}</dt>
      <dd className="text-right font-bold tabular-nums">{v}</dd>
    </div>
  );
}
