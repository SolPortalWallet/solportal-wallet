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
 * No wallet browse deep link (audit A-M2): the bearer secret never rides in a third-party URL
 * path or query. An uninstalled wallet gets its official download page; pasting an address works.
 *
 * Devnet-only for now: a mainnet link (c1m…) is refused before any RPC call unless
 * VITE_CLAIM_LINKS_MAINNET=true (claim-flags.ts); claim-client.ts refuses it again in code.
 *
 * Where mainnet is offered, the holdings may be read and shown first, but the current
 * Terms/18+ clickwrap (the one ack in terms-ack.ts) stands before connecting, pasting a
 * destination, the create-wallet door and claiming — and connectTo, the paste handler and
 * claimTo assert it in code too, so screen state cannot wave a receiver through. Devnet is
 * never prompted. The sweep is prepared against the exact holdings shown; if they changed,
 * nothing signs and the fresh amount is shown for a new tap.
 */
import { useEffect, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import type { Wallet } from "@wallet-standard/base";
import type { ReactNode } from "react";
import { BrandBadge, GhostButton, engravedGhostButton, engravedGoldButton, engravedGoldCard, engravedKicker } from "@/components/vela/ui";
import { ExternalTermsGate } from "@/components/vela/external-terms-gate";
import { ClaimEnvelope } from "@/components/vela/claim-envelope";
import { CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/claim-envelope-asset";
import { useCopy } from "@/components/vela/copy-fallback";
import { claimReturnSlipMessage } from "@/lib/vela/claim-presentation";
import { assertExternalTerms } from "@/lib/vela/terms-ack";
import { useExternalTerms } from "@/lib/vela/use-external-terms";
import { takeClaimFragment } from "@/lib/vela/claim-scrub";
import { CLAIM_DEVNET_ONLY_MESSAGE, claimDust, claimKeypair, claimNetworkAllowed, claimSplAsset, claimSummary, decodeClaimFragment, formatRaw, type ClaimHoldings, type ClaimNetwork, type ClaimSecret, type ClaimToken } from "@/lib/vela/claim-link";
import { checkPastedDestination, prepareSweep, readClaimHoldings } from "@/lib/vela/claim-client";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import {
  WALLET_DOWNLOAD_URLS,
  connectForAddress,
  devnetWalletHint,
  disconnectQuietly,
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
  | { kind: "dust"; holdings: ClaimHoldings }
  | { kind: "empty" }
  | { kind: "done"; signature: string; to: string; own: boolean }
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

/** Mainnet receiver choke point: the exact current Terms/18+ ack, in code. Devnet never prompts. */
function assertClaimTerms(network: ClaimNetwork): void {
  if (network === "mainnet") assertExternalTerms();
}

const CHROME_STORE_URL = "https://chromewebstore.google.com/detail/ecolbgkaipjfnpoecelagapcodnmkcmi";
const TELEGRAM_BOT_URL = "https://t.me/SolPortalWalletbot";

const stampedPrimary = `flex h-12 w-full items-center justify-center rounded-control px-4 text-base ${engravedGoldButton}`;

/** Finished engraved state: one plain title, one next step, never a flat paragraph. */
function ClaimState({ title, children, testId, plate }: { title: string; children: ReactNode; testId?: string; plate?: "empty" | "recalled" | "undeliverable" }) {
  return (
    <section className={`${engravedGoldCard} mt-6 p-5`} data-testid={testId}>
      {plate ? <ClaimEnvelope state={plate} className="mx-auto w-full max-w-[320px]" /> : null}
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <p className={engravedKicker}>Sealed claim link</p>
          <p className="mt-2 text-base font-semibold">{title}</p>
          <div className="mt-1 text-sm text-pretty text-muted">{children}</div>
        </div>
        {plate ? null : <ClaimArt />}
      </div>
    </section>
  );
}

/** No dead end: ask again (Return Slip, secret-free), seal your own, or request. */
function DeadEndDoors() {
  const { copy, fallbackUi } = useCopy();
  return (
    <div className="mt-4">
      <button type="button" className={stampedPrimary} data-testid="claim-ask-another"
        onClick={() => void copy(claimReturnSlipMessage(), "Ask for another", "Copied — paste it back to the sender")}>
        Ask for another
      </button>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <a href="/claim-links" className="flex h-11 items-center justify-center rounded-control border border-[#e0b86a]/70 px-3 text-sm font-semibold text-[#e0b86a]">Seal your own</a>
        <a href="/claim-links#request" className="flex h-11 items-center justify-center rounded-control border border-line px-3 text-sm font-semibold">Request SOL</a>
      </div>
      {fallbackUi}
    </div>
  );
}

/** Owned claim art, still and decorative. If it fails to load the text card stands on its own. */
function ClaimArt() {
  return <ClaimEnvelope state="opened" className="w-20 shrink-0" />;
}

/** Photo envelope hero with a state stamp. Generic art only — no amount/secret. */
function EnvelopeHero({ stamp, token }: { stamp: string; token?: ClaimToken }) {
  const stampLogo = token ? claimSplAsset(token)?.logoPath : null;
  return (
    <div className="relative mt-6" data-testid="claim-receiver-hero">
      <img src={CLAIM_ENVELOPE_DATA_URL} alt="Black envelope sealed with a gold flame wax seal" className="w-full [mask-image:radial-gradient(ellipse_88%_88%_at_50%_50%,black_60%,transparent_98%)]" draggable={false} />
      <span aria-hidden className="absolute bottom-[13%] left-[6%] -rotate-6 border border-dashed border-[#e0b86a]/80 bg-black/55 px-2.5 py-1.5 font-mono text-xs font-bold tracking-widest text-[#f3e3bd]">{stamp}</span>
      {stampLogo ? (
        <span aria-hidden data-testid="claim-coin-stamp" className="absolute top-[10%] right-[7%] flex rotate-6 items-center gap-1.5 border border-dashed border-[#e0b86a]/80 bg-black/55 px-2 py-1.5 font-mono text-xs font-bold tracking-widest text-[#f3e3bd]">
          <img src={stampLogo} alt="" className="size-5 rounded-full" draggable={false} />
          {token}
        </span>
      ) : null}
    </div>
  );
}

export function ClaimView() {
  const secretRef = useRef<ClaimSecret | null>(null);
  const [network, setNetwork] = useState<ClaimNetwork | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [mine, setMine] = useState<{ address: string; label: string } | null>(null);
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wallets, setWallets] = useState<ClaimWallets>(NO_WALLETS);
  const [dest, setDest] = useState<Destination | null>(null);
  const [connecting, setConnecting] = useState<ClaimWalletName | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [pulled, setPulled] = useState(false);
  const terms = useExternalTerms();
  // A pasted off-curve address (a smart wallet can be one): warned about, never blocked outright.
  const [offCurvePaste, setOffCurvePaste] = useState<string | null>(null);
  const [pasteBusy, setPasteBusy] = useState(false);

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

  useEffect(() => { if (mine) setShowCreate(false); }, [mine]);

  async function load(secret: ClaimSecret) {
    try {
      const h = await readClaimHoldings(await connFor(secret.network), secret.network, claimKeypair(secret.seed).publicKey.toBase58());
      // Dust first: too little to pay its own fee is never "ready" and never falsely empty.
      setPhase(claimDust(h) ? { kind: "dust", holdings: h } : claimSummary(h) ? { kind: "ready", holdings: h } : { kind: "empty" });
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
    const onStorage = () => { if (!document.hidden) void readMine(secret.network); };
    window.addEventListener("storage", onStorage);
    // Create-wallet return: re-read on focus/visibility so coming back needs zero taps.
    window.addEventListener("focus", onStorage);
    document.addEventListener("visibilitychange", onStorage);
    const stopWatching = watchClaimWallets(setWallets);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onStorage);
      document.removeEventListener("visibilitychange", onStorage);
      stopWatching();
    };
  }, []);

  /** Only reads the wallet's public address (standard:connect). Never asks it to sign. */
  async function connectTo(name: ClaimWalletName) {
    if (busy || connecting) return;
    setErr(null);
    try {
      assertClaimTerms(secretRef.current?.network ?? "mainnet");
    } catch (e) {
      return setErr(e instanceof Error ? e.message : "Accept the current Terms of Service first.");
    }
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
    // Not installed here: official download page only. Never a browse deep link —
    // that put the bearer secret in a third-party URL path (audit A-M2).
    window.open(WALLET_DOWNLOAD_URLS[name], "_blank", "noopener,noreferrer");
  }

  function changeDest() {
    const prev = dest;
    setDest(null);
    setErr(null);
    if (prev?.wallet) void disconnectQuietly(prev.wallet);
  }

  /**
   * A pasted destination is checked before it is accepted: canonical, not the claim account
   * itself, not a token account (claim-client refuses those), and an off-curve address gets
   * a plain warning with a deliberate second tap rather than a block.
   */
  async function acceptPastedAddress() {
    const secret = secretRef.current;
    const address = other.trim();
    if (!secret || busy || pasteBusy || !validAddress(address)) return;
    setErr(null);
    try {
      assertClaimTerms(secret.network);
    } catch (e) {
      return setErr(e instanceof Error ? e.message : "Accept the current Terms of Service first.");
    }
    setPasteBusy(true);
    try {
      const claimAddress = claimKeypair(secret.seed).publicKey.toBase58();
      const { offCurve } = await checkPastedDestination(await connFor(secret.network), address, claimAddress);
      if (offCurve) setOffCurvePaste(address);
      else setDest({ address, label: "this address", source: "paste", wallet: null });
    } catch (e) {
      setErr(await mainnetErrText(e));
    } finally {
      setPasteBusy(false);
    }
  }

  async function claimTo(to: string) {
    const secret = secretRef.current;
    if (!secret || busy) return;
    if (!claimNetworkAllowed(secret.network)) return setErr(CLAIM_DEVNET_ONLY_MESSAGE);
    try {
      assertClaimTerms(secret.network);
    } catch (e) {
      return setErr(e instanceof Error ? e.message : "Accept the current Terms of Service first.");
    }
    // The exact holdings on screen: preparation refuses if the chain no longer matches them.
    const expected = phase.kind === "ready" ? phase.holdings : undefined;
    setBusy(true);
    setErr(null);
    try {
      const conn = await connFor(secret.network);
      const prepared = await prepareSweep(conn, secret.network, secret.seed, to.trim(), undefined, expected);
      if (!prepared.sim.ok) throw new Error(prepared.sim.error);
      let signature: string;
      if (secret.network === "mainnet") signature = await (await loadMainnet()).landSigned(prepared.raw, prepared.lastValidBlockHeight);
      else {
        signature = await conn.sendRawTransaction(prepared.raw, { skipPreflight: false, maxRetries: 3 });
        await (await import("@/lib/vela/devnet")).confirmDevnet(signature);
      }
      setPhase({ kind: "done", signature, to: to.trim(), own: dest !== null && dest.source !== "paste" });
    } catch (e) {
      const raw = e instanceof Error ? e.message : "";
      if (/This link changed/.test(raw)) {
        // Nothing signed. Show the fresh holdings and make the receiver tap again.
        await load(secret);
        setErr("This link changed while you were looking at it. Nothing was sent — check the fresh amount, then claim again.");
      } else setErr(await mainnetErrText(e));
    } finally {
      setBusy(false);
    }
  }

  const summary = phase.kind === "ready" ? claimSummary(phase.holdings) : null;
  const solscan = (sig: string) => `https://solscan.io/tx/${sig}${network === "devnet" ? "?cluster=devnet" : ""}`;
  const net: ClaimNetwork = network ?? "devnet";

  return (
    <main className="safe-page-top mx-auto min-h-dvh max-w-md px-5 pb-8" style={{ background: "radial-gradient(circle at 50% 18%, #1a1409 0%, #000 72%)", color: "#f5ead2", minHeight: "100dvh" }} data-testid="claim-lifeboat">
      <BrandBadge label />
      <h1 className="mt-6 font-serif text-3xl font-semibold tracking-tight">{phase.kind === "empty" ? "This envelope is empty." : phase.kind === "invalid" ? "This link didn't arrive whole." : `Someone sealed ${summary?.token ?? "SOL"} for you.`}</h1>
      <p className="mt-1 text-sm text-muted">
        {phase.kind === "invalid" || network === null ? "Solana · claim links are in beta." : phase.kind === "blocked" ? "Claim links are devnet test only right now." : network === "mainnet" ? `Solana mainnet · real ${summary?.token ?? "SOL"} · beta.` : "Solana devnet · test SOL with no value."}
      </p>

      {phase.kind === "loading" ? <><EnvelopeHero stamp="SOL INSIDE" /><ClaimState title="Checking the seal…">Reading what this link holds from the chain.</ClaimState></> : null}
      {phase.kind === "invalid" ? (
        <><EnvelopeHero stamp="UNDELIVERABLE" /><ClaimState title="This link is missing its claim code">
          <p>Ask the sender for the full link.</p>
          <DeadEndDoors />
        </ClaimState></>
      ) : null}
      {phase.kind === "blocked" ? (
        <ClaimState title="Not available here yet">{CLAIM_DEVNET_ONLY_MESSAGE} This link can&apos;t be claimed here yet.<DeadEndDoors /></ClaimState>
      ) : null}
      {phase.kind === "empty" ? (
        <><EnvelopeHero stamp="EMPTY" /><ClaimState title="Already claimed, or taken back">The sender took this back before it was claimed, or someone already opened it. Nothing is left in this envelope.<DeadEndDoors /></ClaimState></>
      ) : null}
      {phase.kind === "dust" ? (
        <ClaimState title="Too little left to claim" testId="claim-dust">
          This link holds {formatRaw(BigInt(phase.holdings.lamports), 9)} SOL — too little to pay its own network fee, so there is nothing that
          can be sent from it.
        </ClaimState>
      ) : null}
      {phase.kind === "error" ? (
        <ClaimState title="Couldn't check this link">
          <p>{phase.message}</p>
          <GhostButton type="button" className="mt-3" onClick={() => secretRef.current && void load(secretRef.current)}>
            Try again
          </GhostButton>
        </ClaimState>
      ) : null}

      {phase.kind === "ready" && summary ? (
        <section className={`${engravedGoldCard} mt-6 p-5`}>
          <div className="relative -mx-5 -mt-5 mb-5 flex h-44 items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_50%_42%,rgba(224,184,106,0.34),rgba(64,45,18,0.55)_42%,#100e0a_78%)]">
            <div aria-hidden className="absolute size-56 rounded-full border border-[#e0b86a]/25" />
            <div aria-hidden className="absolute size-40 rounded-full border border-[#e0b86a]/35" />
<img src={CLAIM_ENVELOPE_DATA_URL} alt="Black envelope sealed with a gold flame wax seal" className="relative w-80 max-w-[92%] [mask-image:radial-gradient(ellipse_88%_88%_at_50%_50%,black_60%,transparent_98%)]" draggable={false} />
            {claimSplAsset(summary.token)?.logoPath ? (
              <span aria-hidden data-testid="claim-coin-stamp" className="absolute top-3 right-3 flex rotate-6 items-center gap-1.5 border border-dashed border-[#e0b86a]/80 bg-black/55 px-2 py-1.5 font-mono text-xs font-bold tracking-widest text-[#f3e3bd]">
                <img src={claimSplAsset(summary.token)!.logoPath!} alt="" className="size-5 rounded-full" draggable={false} />
                {summary.token}
              </span>
            ) : null}
          </div>
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <p className={engravedKicker}>Sealed claim link</p>
              <p className="mt-2 text-sm text-muted">Someone sealed this for you</p>
              <p className="mt-1 text-3xl font-semibold tabular-nums">
                {summary.amount.includes(" + ") ? summary.amount : `${summary.amount} ${summary.token}`}
              </p>
              <p className="mt-1 text-xs text-pretty text-muted">{summary.detail}</p>
              <p className="mt-2 text-sm text-pretty">You need a Solana wallet to claim into — make one free here, connect one, or paste an address.</p>
              <p className="mt-2 text-xs text-pretty text-muted">The sender will see the address that claimed and may save it under a name on their device. Claim to a fresh address if you do not want this one tied to your name.</p>
            </div>
            <ClaimArt />
          </div>
          {!pulled ? (
            <>
              <p className="mt-5 text-sm text-pretty text-muted">Anyone with this link can claim it. Pull the thread when you are ready — wallet choices come after.</p>
              <button type="button" className={`${stampedPrimary} mt-4`} onClick={() => setPulled(true)} data-testid="claim-pull-thread">
                Pull the thread
              </button>
            </>
          ) : net === "mainnet" && terms.acked !== true ? (
            terms.acked === null ? (
              <p className="mt-5 text-sm text-muted">Checking…</p>
            ) : (
              <ExternalTermsGate
                onAccept={terms.accept}
                title="Before you claim"
                body="SolPortal asks once for the current Terms before a mainnet claim link connects a wallet, takes a destination address or claims. Seeing what the link holds stays free."
                declinedTitle="Nothing claimed"
                declinedBody="The link still holds what it holds. Review the current Terms whenever you are ready to claim it."
                saveError="SolPortal couldn't save that on this device. Nothing was claimed."
              />
            )
          ) : dest ? (
            <>
              <div className="mt-5 flex items-center justify-between gap-3 rounded-control border border-line bg-bg px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs text-muted">Sending to {dest.label}</p>
                  <p className="font-mono text-sm" title={dest.address}>
                    {shortAddress(dest.address)}
                  </p>
                </div>
                <button type="button" className="h-11 shrink-0 rounded-control border border-line px-4 text-sm text-fg disabled:opacity-40" disabled={busy} onClick={changeDest}>
                  Change
                </button>
              </div>
              {net === "devnet" && (dest.source === "Phantom" || dest.source === "Solflare" || (dest.source === "SolPortal" && dest.wallet)) ? (
                <p className="mt-2 text-xs text-muted">{devnetWalletHint(dest.source)}</p>
              ) : null}
              <button type="button" className={`${stampedPrimary} mt-4`} disabled={busy} onClick={() => void claimTo(dest.address)}>
                {busy ? "Claiming…" : `Claim to ${dest.label}`}
              </button>
            </>
          ) : (
            <>
              <p className="mt-5 text-sm text-muted">Where should it go?</p>
              {net === "devnet" ? <p className="mt-1 text-xs text-muted">This is devnet test SOL. Your wallet must be set to devnet to see it.</p> : null}
              {([...(["SolPortal", "Phantom", "Solflare"] as const)].sort((x, y) => Number(Boolean(wallets[y]) || (y === "SolPortal" && Boolean(mine))) - Number(Boolean(wallets[x]) || (x === "SolPortal" && Boolean(mine))))).map((name) => {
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
                      : "Not installed · get it";
                return (
                  <button
                    key={name}
                    type="button"
                    className={`mt-3 flex min-h-12 w-full items-center justify-between gap-3 rounded-control px-4 py-2 text-left text-base ${engravedGhostButton}`}
                    disabled={busy || connecting !== null}
                    onClick={() => void connectTo(name)}
                  >
                    <span className="min-w-0">{connecting === name ? `Connecting ${name}…` : `Connect ${name}`}</span>
                    {note ? <span className="shrink-0 text-right text-xs font-medium text-muted">{note}</span> : null}
                  </button>
                );
              })}
              {showCreate || !mine ? (
                <div className="mt-4">
                  {showCreate ? <p className="mb-2 text-xs text-muted">No SolPortal wallet on this device yet.</p> : null}
                  <button type="button" className={stampedPrimary} onClick={() => window.open("/", "_blank", "noopener")}>
                    Create a SolPortal wallet
                  </button>
                  <p className="mt-2 text-xs text-muted">It opens in a new tab. Keep this tab open — this link is the key. Come back and your wallet will be ready here.</p>
                  <GhostButton type="button" className="mt-2" onClick={() => void readMine(net)}>
                    I made my wallet
                  </GhostButton>
                </div>
              ) : null}
              <details className="mt-4">
                <summary className="cursor-pointer py-3 text-sm text-muted">Paste your Solana address</summary>
                <input
                  value={other}
                  onChange={(e) => {
                    setOther(e.target.value);
                    setOffCurvePaste(null);
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Solana address"
                  className="mt-2 h-11 w-full rounded-control border border-line bg-bg px-3 font-mono text-xs"
                />
                {offCurvePaste ? (
                  <div className="mt-3 rounded-control border border-[#e0b86a]/45 px-3 py-3" data-testid="claim-off-curve">
                    <p className="text-sm text-pretty">
                      This is not a regular wallet address. A smart wallet can look like this, but so can a mistake — funds sent to the wrong
                      address cannot be brought back.
                    </p>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        className="h-11 rounded-control border border-line px-3 text-sm font-semibold"
                        onClick={() => setOffCurvePaste(null)}
                      >
                        Go back
                      </button>
                      <button
                        type="button"
                        className="h-11 rounded-control border border-[#e0b86a]/70 px-3 text-sm font-semibold text-[#e0b86a]"
                        onClick={() => {
                          setDest({ address: offCurvePaste, label: "this address", source: "paste", wallet: null });
                          setOffCurvePaste(null);
                        }}
                      >
                        Use it anyway
                      </button>
                    </div>
                  </div>
                ) : (
                  <GhostButton type="button" className="mt-3" disabled={busy || pasteBusy || !validAddress(other)} onClick={() => void acceptPastedAddress()}>
                    {pasteBusy ? "Checking address…" : "Use this address"}
                  </GhostButton>
                )}
              </details>
              <p className="mt-3 text-xs text-pretty text-muted">Wallet app not opening? Copy your address and paste it here — no need to leave X.</p>
            </>
          )}
          {err ? <p className="mt-3 text-sm text-danger">{err}</p> : null}
        </section>
      ) : null}

      {phase.kind === "done" ? (
        <section className={`${engravedGoldCard} mt-6 p-5`}>
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <p className={engravedKicker}>Sealed claim link</p>
              <p className="mt-2 text-lg font-semibold">It&apos;s yours.</p>
            </div>
            <ClaimArt />
          </div>
          <p className="mt-1 text-sm text-muted break-all">Sent to {phase.to}</p>
          <a href={solscan(phase.signature)} target="_blank" rel="noreferrer" className="mt-3 block text-sm text-accent underline">
            View on Solscan
          </a>
          <a href={phase.own ? `/xray?address=${phase.to}` : "/xray"} className={`${stampedPrimary} mt-4`} data-testid="claim-done-xray">Check this wallet free — Wallet X-ray</a>
          <div className="mt-2 grid grid-cols-1 gap-2">
            <a href="/burn" className="flex h-11 items-center justify-center rounded-control border border-line px-3 text-sm font-semibold">Clean dead tokens — Incinerator</a>
            <a href={CHROME_STORE_URL} target="_blank" rel="noreferrer" className="flex h-11 items-center justify-center rounded-control border border-line px-3 text-sm font-semibold">Get SolPortal in Chrome</a>
            <a href={TELEGRAM_BOT_URL} target="_blank" rel="noreferrer" className="flex h-11 items-center justify-center rounded-control border border-line px-3 text-sm font-semibold">Open in Telegram</a>
          </div>
          <a href="/claim-links" className={`${stampedPrimary} mt-3`} data-testid="claim-seal-one-back">Seal one back</a>
          <button type="button" className="mt-2 flex h-11 w-full items-center justify-center rounded-control border border-line text-sm font-semibold" onClick={() => window.location.assign("/")}>
            Open SolPortal
          </button>
        </section>
      ) : null}

      <p className="mt-8 text-xs text-muted">
        {phase.kind === "ready" || phase.kind === "loading" || phase.kind === "error" ? "The link is the key: whoever has it can claim. SolPortal never sees it. " : "SolPortal never sees the link. "}
        <a href="/terms.html" className="underline">Terms</a> · <a href="/privacy.html" className="underline">Privacy</a>
      </p>
    </main>
  );
}
