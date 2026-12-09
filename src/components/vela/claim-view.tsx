// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * /claim: the receiver's side of a claim link.
 *
 * The secret arrives in the URL fragment. A <head> script (claim-scrub.ts) lifts it out of the
 * address bar before analytics or the app load; this page takes it once into memory (a ref, never
 * state that could be logged, never storage), reads the amount from chain with the one-time PUBLIC
 * key, and sweeps everything to the address the receiver picks. Nothing about the secret is sent
 * to SolPortal's servers.
 *
 * Destination: the receiver picks SolPortal, Phantom or Solflare (Wallet Standard, public address
 * only, never a signature; see claim-wallets.ts), pastes an address, or creates a SolPortal wallet.
 * On a phone without Phantom/Solflare, the wallet's browse deep link reopens this page inside it;
 * that link is built from the in-memory secret only when tapped.
 *
 * Devnet-only for now: a mainnet link (c1m…) is refused before any RPC call unless
 * VITE_CLAIM_LINKS_MAINNET=true (claim-flags.ts); claim-client.ts refuses it again in code.
 */
import { useEffect, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import type { Wallet } from "@wallet-standard/base";
import { BrandBadge, GhostButton, PrimaryButton } from "@/components/vela/ui";
import { takeClaimFragment } from "@/lib/vela/claim-scrub";
import { CLAIM_DEVNET_ONLY_MESSAGE, claimKeypair, claimNetworkAllowed, claimSummary, decodeClaimFragment, encodeClaimFragment, type ClaimHoldings, type ClaimNetwork, type ClaimSecret } from "@/lib/vela/claim-link";
import { prepareSweep, readClaimHoldings } from "@/lib/vela/claim-client";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { isMobileBrowser } from "@/lib/vela/wallet-browse";
import {
  WALLET_DOWNLOAD_URLS,
  claimBrowseDeepLink,
  connectForAddress,
  devnetWalletHint,
  disconnectQuietly,
  fullClaimUrl,
  shortAddress,
  watchClaimWallets,
  type ClaimWalletName,
  type ClaimWallets,
} from "@/lib/vela/claim-wallets";

type Destination = { address: string; label: string; source: ClaimWalletName | "paste"; wallet: Wallet | null };
const NO_WALLETS: ClaimWallets = { SolPortal: null, Phantom: null, Solflare: null };

type Phase =
  | { kind: "loading" }
  | { kind: "invalid" }
  | { kind: "blocked" }
  | { kind: "ready"; holdings: ClaimHoldings }
  | { kind: "empty" }
  | { kind: "done"; signature: string; to: string }
  | { kind: "error"; message: string };

async function connFor(network: ClaimNetwork) {
  return network === "mainnet" ? (await loadMainnet()).mainnetConnection() : (await import("@/lib/vela/devnet")).devnetConnection();
}

function validAddress(v: string): boolean {
  try {
    const k = new PublicKey(v.trim());
    return k.toBase58() === v.trim();
  } catch {
    return false;
  }
}

export function ClaimView() {
  const secretRef = useRef<ClaimSecret | null>(null);
  const [network, setNetwork] = useState<ClaimNetwork>("devnet");
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [mine, setMine] = useState<{ address: string; label: string } | null>(null);
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wallets, setWallets] = useState<ClaimWallets>(NO_WALLETS);
  const [dest, setDest] = useState<Destination | null>(null);
  const [connecting, setConnecting] = useState<ClaimWalletName | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [mobile, setMobile] = useState(false);

  async function readMine(net: ClaimNetwork) {
    try {
      if (net === "mainnet") {
        const active = (await loadMainnet()).readActiveWallet();
        setMine(active ? { address: active.address, label: active.name } : null);
      } else {
        const kp = (await import("@/lib/vela/devnet")).loadKeypair();
        setMine(kp ? { address: kp.publicKey.toBase58(), label: "Devnet wallet" } : null);
      }
    } catch {
      setMine(null);
    }
  }

  async function load(secret: ClaimSecret) {
    try {
      const h = await readClaimHoldings(await connFor(secret.network), secret.network, claimKeypair(secret.seed).publicKey.toBase58());
      setPhase(claimSummary(h) ? { kind: "ready", holdings: h } : { kind: "empty" });
    } catch (e) {
      setPhase({ kind: "error", message: await mainnetErrText(e) });
    }
  }

  useEffect(() => {
    const fragment = takeClaimFragment(window as unknown as Parameters<typeof takeClaimFragment>[0]);
    const secret = decodeClaimFragment(fragment);
    if (!secret) return setPhase({ kind: "invalid" });
    // Mainnet claim links are off: don't keep the secret, don't touch mainnet.
    if (!claimNetworkAllowed(secret.network)) return setPhase({ kind: "blocked" });
    secretRef.current = secret;
    setNetwork(secret.network);
    void readMine(secret.network);
    void load(secret);
    const onStorage = () => void readMine(secret.network);
    window.addEventListener("storage", onStorage);
    setMobile(isMobileBrowser(navigator.userAgent, navigator.maxTouchPoints ?? 0));
    const stopWatching = watchClaimWallets(setWallets);
    return () => {
      window.removeEventListener("storage", onStorage);
      stopWatching();
    };
  }, []);

  /** Only reads the wallet's public address (standard:connect). Never asks it to sign. */
  async function connectTo(name: ClaimWalletName) {
    if (busy || connecting) return;
    setErr(null);
    const installed = wallets[name];
    if (installed) {
      setConnecting(name);
      try {
        const address = await connectForAddress(installed);
        if (!validAddress(address)) throw new Error(`${name} shared an address that isn't a Solana address.`);
        setDest({ address, label: name, source: name, wallet: installed });
        setShowCreate(false);
      } catch (e) {
        setErr(e instanceof Error && e.message ? `${name}: ${e.message}` : `${name} didn't connect.`);
      } finally {
        setConnecting(null);
      }
      return;
    }
    if (name === "SolPortal") {
      if (mine) {
        setDest({ address: mine.address, label: mine.label, source: "SolPortal", wallet: null });
        setShowCreate(false);
      } else setShowCreate(true);
      return;
    }
    if (!mobile) {
      window.open(WALLET_DOWNLOAD_URLS[name], "_blank", "noopener,noreferrer");
      return;
    }
    // Phone without the wallet's extension: reopen this claim page inside the wallet's in-app browser.
    // The secret is rebuilt from memory right now, only for this navigation. Never logged or sent to us.
    const secret = secretRef.current;
    if (!secret) return;
    const origin = window.location.origin;
    window.location.assign(claimBrowseDeepLink(name, fullClaimUrl(origin, window.location.search, encodeClaimFragment(secret)), origin));
  }

  function changeDest() {
    const prev = dest;
    setDest(null);
    setErr(null);
    if (prev?.wallet) void disconnectQuietly(prev.wallet);
  }

  async function claimTo(to: string) {
    const secret = secretRef.current;
    if (!secret || busy) return;
    if (!claimNetworkAllowed(secret.network)) return setErr(CLAIM_DEVNET_ONLY_MESSAGE);
    setBusy(true);
    setErr(null);
    try {
      const conn = await connFor(secret.network);
      const prepared = await prepareSweep(conn, secret.network, secret.seed, to.trim());
      if (!prepared.sim.ok) throw new Error(prepared.sim.error);
      let signature: string;
      if (secret.network === "mainnet") signature = await (await loadMainnet()).landSigned(prepared.raw, prepared.lastValidBlockHeight);
      else {
        signature = await conn.sendRawTransaction(prepared.raw, { skipPreflight: false, maxRetries: 3 });
        await (await import("@/lib/vela/devnet")).confirmDevnet(signature);
      }
      setPhase({ kind: "done", signature, to: to.trim() });
    } catch (e) {
      setErr(await mainnetErrText(e));
    } finally {
      setBusy(false);
    }
  }

  const summary = phase.kind === "ready" ? claimSummary(phase.holdings) : null;
  const solscan = (sig: string) => `https://solscan.io/tx/${sig}${network === "devnet" ? "?cluster=devnet" : ""}`;

  return (
    <main className="safe-page-top mx-auto min-h-dvh max-w-md px-5 pb-8">
      <BrandBadge label />
      <h1 className="mt-6 text-2xl font-semibold tracking-tight">Claim your crypto</h1>
      <p className="mt-1 text-sm text-muted">
        {phase.kind === "blocked" ? "Claim links are devnet test only right now." : network === "mainnet" ? "Solana mainnet · claim links are in beta." : "Solana devnet · test SOL with no value."}
      </p>

      {phase.kind === "loading" ? <p className="mt-6 text-sm text-muted">Checking the link…</p> : null}
      {phase.kind === "invalid" ? (
        <p className="mt-6 rounded-card border border-line bg-surface p-4 text-sm">This claim link isn't complete. Ask the sender to copy the whole link again.</p>
      ) : null}
      {phase.kind === "blocked" ? (
        <p className="mt-6 rounded-card border border-line bg-surface p-4 text-sm">{CLAIM_DEVNET_ONLY_MESSAGE} This link can't be claimed here yet.</p>
      ) : null}
      {phase.kind === "empty" ? (
        <p className="mt-6 rounded-card border border-line bg-surface p-4 text-sm">This link is empty. It was already claimed, or the sender took it back.</p>
      ) : null}
      {phase.kind === "error" ? (
        <div className="mt-6 rounded-card border border-line bg-surface p-4 text-sm">
          <p>{phase.message}</p>
          <GhostButton type="button" className="mt-3" onClick={() => secretRef.current && void load(secretRef.current)}>
            Try again
          </GhostButton>
        </div>
      ) : null}

      {phase.kind === "ready" && summary ? (
        <section className="mt-6 rounded-card border border-accent/50 bg-surface p-5">
          <p className="text-sm text-muted">Someone sent you</p>
          <p className="mt-1 text-3xl font-semibold tabular-nums">
            {summary.amount} {summary.token}
          </p>
          {dest ? (
            <>
              <div className="mt-5 flex items-center justify-between gap-3 rounded-control border border-line bg-bg px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs text-muted">Sending to {dest.label}</p>
                  <p className="font-mono text-sm" title={dest.address}>
                    {shortAddress(dest.address)}
                  </p>
                </div>
                <button type="button" className="shrink-0 rounded-control border border-line px-3 py-1.5 text-sm text-fg disabled:opacity-40" disabled={busy} onClick={changeDest}>
                  Change
                </button>
              </div>
              {network === "devnet" && (dest.source === "Phantom" || dest.source === "Solflare" || (dest.source === "SolPortal" && dest.wallet)) ? (
                <p className="mt-2 text-xs text-muted">{devnetWalletHint(dest.source)}</p>
              ) : null}
              <PrimaryButton type="button" className="mt-4" disabled={busy} onClick={() => void claimTo(dest.address)}>
                {busy ? "Claiming…" : `Claim to ${dest.label}`}
              </PrimaryButton>
            </>
          ) : (
            <>
              <p className="mt-5 text-sm text-muted">Where should it go?</p>
              {network === "devnet" ? <p className="mt-1 text-xs text-muted">This is devnet test SOL. Your wallet must be set to devnet to see it.</p> : null}
              {(["SolPortal", "Phantom", "Solflare"] as const).map((name) => {
                const installed = Boolean(wallets[name]);
                const note =
                  name === "SolPortal"
                    ? installed
                      ? "Extension"
                      : mine
                        ? mine.label
                        : null
                    : installed
                      ? null
                      : mobile
                        ? `Opens in ${name}`
                        : "Not installed · get it";
                return (
                  <GhostButton key={name} type="button" className="mt-2 w-full justify-between" disabled={busy || connecting !== null} onClick={() => void connectTo(name)}>
                    <span>{connecting === name ? `Connecting ${name}…` : `Connect ${name}`}</span>
                    {note ? <span className="text-xs text-muted">{note}</span> : null}
                  </GhostButton>
                );
              })}
              {showCreate || !mine ? (
                <div className="mt-4">
                  {showCreate ? <p className="mb-2 text-xs text-muted">No SolPortal wallet on this device yet.</p> : null}
                  <PrimaryButton type="button" onClick={() => window.open("/", "_blank", "noopener")}>
                    Create a SolPortal wallet
                  </PrimaryButton>
                  <p className="mt-2 text-xs text-muted">It opens in a new tab. Keep this tab open, then come back and tap below.</p>
                  <GhostButton type="button" className="mt-2" onClick={() => void readMine(network)}>
                    I made my wallet
                  </GhostButton>
                </div>
              ) : null}
              <details className="mt-5">
                <summary className="cursor-pointer text-sm text-muted">Paste another Solana wallet address</summary>
                <input
                  value={other}
                  onChange={(e) => setOther(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Solana address"
                  className="mt-2 h-11 w-full rounded-control border border-line bg-bg px-3 font-mono text-xs"
                />
                <GhostButton
                  type="button"
                  className="mt-2"
                  disabled={busy || !validAddress(other)}
                  onClick={() => setDest({ address: other.trim(), label: "this address", source: "paste", wallet: null })}
                >
                  Use this address
                </GhostButton>
              </details>
            </>
          )}
          {err ? <p className="mt-3 text-sm text-danger">{err}</p> : null}
        </section>
      ) : null}

      {phase.kind === "done" ? (
        <section className="mt-6 rounded-card border border-accent/50 bg-surface p-5">
          <p className="text-lg font-semibold">Claimed</p>
          <p className="mt-1 text-sm text-muted break-all">Sent to {phase.to}</p>
          <a href={solscan(phase.signature)} target="_blank" rel="noreferrer" className="mt-3 block text-sm text-accent underline">
            View on Solscan
          </a>
          <PrimaryButton type="button" className="mt-4" onClick={() => window.location.assign("/")}>
            Open SolPortal
          </PrimaryButton>
          <p className="mt-3 text-xs text-muted">Cash out coming soon.</p>
        </section>
      ) : null}

      <p className="mt-8 text-xs text-muted">
        The link is the key: whoever has it can claim. SolPortal never sees it. <a href="/terms.html" className="underline">Terms</a> ·{" "}
        <a href="/privacy.html" className="underline">Privacy</a>
      </p>
    </main>
  );
}
