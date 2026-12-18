// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * More > Claim links (beta): send SOL or USDC as a link, see "My claim links", take back unclaimed.
 * More > Invite friends: the wallet's referral link (InviteCard, also shown on this page). Only with
 * VITE_REFERRAL_LINKS=true; off by default, so no referral UI shows.
 *
 * MAINNET-ONLY SENDER. New links are mainnet beta only (VITE_CLAIM_LINKS_MAINNET gates creation;
 * claim-link.ts also refuses mainnet in code when it is off): unlocked SolPortal wallet,
 * 0.5 SOL of value per link, simulation before signing, and the
 * funding guard in claim-link.ts re-checks the exact bytes before the key signs. Already-saved
 * devnet rows and already-shared devnet receiver links keep working; nothing stored is deleted.
 * The link secret stays in this tab's memory and,
 * sealed, in this device's storage. It is never sent to a server.
 *
 * The bearer URL is never rendered — no text, attribute, toast, Share sheet or reveal. The
 * ready card is sealed (amount, network, handle) and every claim copy path is sensitive
 * (copy-fallback.tsx). A saved-links store that cannot be read pauses creation before any
 * funding, with the raw bytes preserved; a new record is funding-pending until its funding
 * transaction is confirmed.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TransactionMessage, VersionedTransaction, type Connection, type Keypair } from "@solana/web3.js";
import { Copy, Link2, RefreshCw, Share2, Undo2 } from "lucide-react";
import { PageBar } from "@/components/vela/more-ui";
import { GhostButton, engravedGhostButton, engravedGoldButton, engravedGoldCard, engravedInsetTray, engravedKicker } from "@/components/vela/ui";
import { MainnetBadge, MainnetUnlock } from "@/components/vela/mainnet-ui";
import { useVela } from "@/lib/vela/store";
import { useMarket } from "@/lib/vela/use-market";
import { capPriceFresh, capSolPriceUsd } from "@/lib/vela/market";
import { useWalletNetwork } from "@/lib/vela/network";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import {
  CLAIM_DEVNET_ONLY_MESSAGE,
  assertClaimNetworkAllowed,
  buildClaimUrl,
  buildFundTx,
  checkClaimAmount,
  checkFundInstructions,
  claimSimError,
  claimSimUnavailable,
  claimKeypair,
  cleanHandle,
  encodeClaimFragment,
  decodeClaimFragment,
  formatRaw,
  fundPlan,
  fundingReview,
  newClaimSeed,
  parseAmountRaw,
  tokenDecimals,
  type ClaimNetwork,
  type ClaimToken,
  type FundPlan,
  type Priority,
} from "@/lib/vela/claim-link";
import { prepareSweep, readClaimHoldings } from "@/lib/vela/claim-client";
import { FUNDING_RECHECK_MS, checkClaimLinkStatus, claimRowActions, claimRowLabel, type ClaimRowStatus } from "@/lib/vela/claim-status";
import { addClaimLink, assertClaimStoreWritable, markFundingConfirmed, markTakenBack, readClaimLinksState, type ClaimLinkRecord, type StoredClaimSecret } from "@/lib/vela/claim-store";
import { readWalletRef, referralLink, referralShareOnX, walletRefCode } from "@/lib/vela/wallet-ref";
import { pickPriorityMicroLamports } from "@/lib/vela/priority-fee";
import { claimLinksMainnetEnabled, referralLinksEnabled } from "@/lib/vela/claim-flags";
import { useCopy } from "@/components/vela/copy-fallback";
import { claimCopyMessage, claimPresets, claimRowAge, claimTakeBackReminder } from "@/lib/vela/claim-design";
import { useTelegramMode } from "@/lib/telegram/mode";
import { connectWallet, disconnectWallet, walletSigner, watchWallets, type ConnectedWallet, type DetectedWallet } from "@/lib/vela/external-wallets";
import { ExternalTermsGate } from "@/components/vela/external-terms-gate";
import { useExternalTerms } from "@/lib/vela/use-external-terms";
import { externalFunded, verifyExternalFundSigned } from "@/lib/vela/claim-external";
import { walletBrowseLinks } from "@/lib/vela/claim-wallet-links";
import { openClaimFragmentDevice, sealClaimFragmentDevice } from "@/lib/vela/claim-device-seal";
import { base58Encode } from "@/lib/vela/crypto";

type Mainnet = Awaited<ReturnType<typeof loadMainnet>>;

async function devnetLib() {
  return import("@/lib/vela/devnet");
}

async function connFor(network: ClaimNetwork): Promise<Connection> {
  assertClaimNetworkAllowed(network);
  return network === "mainnet" ? (await loadMainnet()).mainnetConnection() : (await devnetLib()).devnetConnection();
}

function solFromLamports(lamports: number | bigint): string {
  return formatRaw(BigInt(lamports), 9);
}

function explorer(network: ClaimNetwork, sig: string): string {
  return network === "mainnet" ? `https://solscan.io/tx/${sig}` : `https://solscan.io/tx/${sig}?cluster=devnet`;
}

/** Opens a stored link's fragment: sealed ones need the SolPortal password unlocked. */
async function openSecret(secret: StoredClaimSecret, claimAddress = ""): Promise<string> {
  if (secret.kind === "plain") return secret.fragment;
  if (secret.kind === "device") return openClaimFragmentDevice(secret.blob, claimAddress);
  const m = await loadMainnet();
  if (!m.deviceSealReady()) throw new Error("Unlock SolPortal to open this link.");
  return m.openDeviceData(secret.blob);
}

async function sealSecret(network: ClaimNetwork, fragment: string, claimAddress = ""): Promise<StoredClaimSecret> {
  const m = await loadMainnet();
  if (m.deviceSealReady()) return { kind: "sealed", blob: await m.sealDeviceData(fragment) };
  // Outside-wallet sender: no SolPortal password exists. Device-key seal, never plaintext.
  if (network === "mainnet") return { kind: "device", blob: await sealClaimFragmentDevice(fragment, claimAddress) };
  return { kind: "plain", fragment };
}

const stampedPrimary = `flex h-12 w-full items-center justify-center rounded-control px-4 text-base ${engravedGoldButton}`;

/**
 * The sealed gold envelope first screen. Owned envelope art on an engraved
 * gold field; if the art fails the engraved card stands alone. Sender is
 * mainnet beta only, so the chip and cap fact never dress test tokens.
 */
function ClaimHero() {
  const facts = ["Anyone with the link can claim it", "0.5 SOL beta cap", "Take it back until claimed"];
  return (
    <section className={`${engravedGoldCard} mt-4`} data-testid="claim-hero">
      <div className="relative flex h-52 items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_50%_42%,rgba(224,184,106,0.34),rgba(64,45,18,0.55)_42%,#100e0a_78%)]">
        <div aria-hidden className="absolute size-64 rounded-full border border-[#e0b86a]/25" />
        <div aria-hidden className="absolute size-44 rounded-full border border-[#e0b86a]/35" />
        <div aria-hidden className="absolute inset-x-8 top-5 h-px bg-[linear-gradient(90deg,transparent,rgba(224,184,106,0.7),transparent)]" />
        <img
          src="/more-art/claimlinks.webp"
          alt=""
          aria-hidden
          draggable={false}
          onError={(e) => (e.currentTarget.style.display = "none")}
          className="relative size-40 rounded-[30px] border border-[#e0b86a]/60 object-cover shadow-[0_18px_50px_rgba(0,0,0,0.65),0_0_42px_rgba(224,184,106,0.28)]"
        />
        <span className="absolute top-3 right-3 rounded-full border border-[#e0b86a]/70 bg-black/75 px-3 py-1 font-mono text-[10px] font-bold tracking-[0.16em] text-[#f3e3bd] uppercase">
          Mainnet · beta
        </span>
      </div>
      <div className="px-5 pt-4 pb-5">
        <p className={engravedKicker}>Claim links</p>
        <h2 className="mt-2 text-[26px] leading-8 font-semibold text-balance">Send SOL or USDC with a sealed link.</h2>
        <p className="mt-2 text-sm text-pretty text-muted">
          They open it, make or pick a wallet, and claim — even if they don&apos;t have a wallet yet.
        </p>
        <ul className="mt-4 grid grid-cols-3 gap-2" aria-label="How claim links work">
          {facts.map((fact) => (
            <li key={fact} className={`${engravedInsetTray} px-2.5 py-2.5 text-[11px] leading-4 font-medium text-[#f3e3bd]`}>
              {fact}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/* ---------------- Invite friends ---------------- */

export function InviteCard({ address }: { address: string | null }) {
  const { copy, fallbackUi } = useCopy();
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (!address) return setCode(null);
    void walletRefCode(address)
      .then((c) => live && setCode(c))
      .catch(() => live && setCode(null));
    return () => {
      live = false;
    };
  }, [address]);
  const link = code ? referralLink(code) : null;
  return (
    <section className={`${engravedGoldCard} mt-4 p-5`}>
      <h2 className="text-base font-semibold">Invite friends</h2>
      <p className="mt-1 text-sm text-pretty text-muted">
        Share your link. Your code comes from your wallet's public address and is kept on your friend's device. No sign-up, nothing sent to SolPortal.
      </p>
      {link ? (
        <>
          <p className="mt-3 rounded-control border border-line bg-bg px-3 py-2 font-mono text-xs break-all">{link}</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <GhostButton type="button" onClick={() => void copy(link, "Your invite link", "Invite link copied")}>
              <Copy className="mr-2 size-4" aria-hidden /> Copy
            </GhostButton>
            <GhostButton type="button" onClick={() => window.open(referralShareOnX(link), "_blank", "noopener,noreferrer")}>
              <Share2 className="mr-2 size-4" aria-hidden /> Share on X
            </GhostButton>
          </div>
        </>
      ) : (
        <p className="mt-3 text-sm text-muted">Make or open a wallet to get your invite link.</p>
      )}
      {fallbackUi}
    </section>
  );
}

export function InvitePage() {
  const address = useReferralAddress();
  if (!referralLinksEnabled()) {
    return (
      <div className="pb-10">
        <PageBar title="Invite friends" />
        <p className="mx-4 mt-4 rounded-card border border-line/70 bg-surface/90 p-4 text-sm text-muted">Referral links are not available yet.</p>
      </div>
    );
  }
  return (
    <div className="pb-10">
      <PageBar title="Invite friends" />
      <div className="px-4">
        <InviteCard address={address} />
      </div>
    </div>
  );
}

/** The address a wallet's invite link is derived from: the active Mainnet wallet, else the devnet / Playground wallet. */
function useReferralAddress(): string | null {
  const { vault } = useWalletNetwork();
  const playground = useVela((state) => state.wallet?.address ?? null);
  const [devnet, setDevnet] = useState<string | null>(null);
  useEffect(() => {
    void devnetLib().then((d) => setDevnet(d.loadKeypair()?.publicKey.toBase58() ?? null));
  }, []);
  return vault?.address ?? devnet ?? playground;
}

/* ---------------- Claim links ---------------- */

type Review = {
  plan: FundPlan;
  seed: Uint8Array;
  priority: Priority | null;
  feeLamports: number;
  sim: { ok: true } | { ok: false; error: string; funds: boolean };
  /** The exact cap price this review used, and when its snapshot was taken. Signing re-checks the age. */
  solPriceUsd: number | null;
  priceUpdatedAt: number;
};

/** url lives only for the Copy tap. It is never rendered anywhere on the sealed ready card. */
type Made = { url: string; amount: string; token: ClaimToken; handle: string | null; network: ClaimNetwork; signature: string };

function ClaimLinksSender() {
  const mainnetOn = claimLinksMainnetEnabled();
  const referralsOn = referralLinksEnabled();
  const setToast = useVela((state) => state.setToast);
  const { vault, keypair, ready } = useWalletNetwork();
  const market = useMarket();
  // Audit M5: the claim-link beta cap is only checked against a live SOL price, never the built-in table.
  const solPrice = capSolPriceUsd(market);
  const referralAddress = useReferralAddress();
  // Sender is mainnet-only; saved devnet rows below keep their own network.
  const network: ClaimNetwork = "mainnet";
  const [token, setToken] = useState<ClaimToken>("SOL");
  const [amount, setAmount] = useState("");
  const [handle, setHandle] = useState("");
  const [note, setNote] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [devnetKp, setDevnetKp] = useState<Keypair | null>(null);
  const [links, setLinks] = useState<ClaimLinkRecord[]>([]);
  const [storeCorrupt, setStoreCorrupt] = useState(false);
  const [status, setStatus] = useState<Record<string, ClaimRowStatus>>({});
  // Per-link check counter: only the newest check of a link may write its row (a check started
  // before funding must not overwrite the one started after funding confirmed).
  const checkSeq = useRef<Record<string, number>>({});
  const { copy, copyLater, fallbackUi } = useCopy();
  const [external, setExternal] = useState<ConnectedWallet | null>(null);
  const [detected, setDetected] = useState<DetectedWallet[]>([]);
  const [connecting, setConnecting] = useState<string | null>(null);
  const terms = useExternalTerms();
  useEffect(() => watchWallets(setDetected), []);

  /** Reads the saved-links store as a state: corrupt is shown and preserved, never read as empty. */
  const loadLinks = useCallback((): ClaimLinkRecord[] => {
    const state = readClaimLinksState(localStorage);
    setStoreCorrupt(state.kind === "corrupt");
    const records = state.kind === "corrupt" ? [] : state.records;
    setLinks(records);
    return records;
  }, []);

  useEffect(() => {
    let live = true;
    // Legacy only: an existing devnet wallet can still receive take-backs from saved devnet rows.
    void devnetLib().then((d) => {
      if (live) setDevnetKp(d.loadKeypair());
    });
    loadLinks();
    return () => {
      live = false;
    };
  }, [loadLinks]);

  const checkLink = useCallback(
    async (r: ClaimLinkRecord) => {
      const seq = (checkSeq.current[r.id] ?? 0) + 1;
      checkSeq.current[r.id] = seq;
      const put = (s: ClaimRowStatus) => {
        if (checkSeq.current[r.id] === seq) setStatus((prev) => ({ ...prev, [r.id]: s }));
      };
      if (r.network === "mainnet" && !mainnetOn) return put({ kind: "blocked" });
      put({ kind: "checking" });
      const result = await checkClaimLinkStatus({
        // Each link reads on its own network: devnet links through the devnet proxy, never mainnet.
        read: async () => readClaimHoldings(await connFor(r.network), r.network, r.claimAddress, mainnetOn),
        createdAt: r.createdAt,
        takenBack: r.takenBack,
        funding: r.funding,
      });
      put(result);
    },
    [mainnetOn],
  );
  const refreshStatus = useCallback(async (list: ClaimLinkRecord[]) => {
    await Promise.all(list.map((r) => checkLink(r)));
  }, [checkLink]);
  useEffect(() => {
    if (links.length) void refreshStatus(links);
  }, [links, refreshStatus]);

  // Links whose funding hasn't shown up yet: look again every few seconds (the grace window ends it).
  const fundingIds = links.filter((r) => status[r.id]?.kind === "funding").map((r) => r.id).join(",");
  useEffect(() => {
    if (!fundingIds) return;
    const t = setTimeout(() => {
      const ids = new Set(fundingIds.split(","));
      for (const r of loadLinks()) if (ids.has(r.id)) void checkLink(r);
    }, FUNDING_RECHECK_MS);
    return () => clearTimeout(t);
  }, [fundingIds, checkLink, loadLinks]);

  const amountRaw = useMemo(() => parseAmountRaw(amount, tokenDecimals(token)), [amount, token]);
  const limit = checkClaimAmount({ network, token, amountRaw, solPriceUsd: solPrice, mainnetEnabled: mainnetOn });
  const sender = keypair?.publicKey.toBase58() ?? external?.address ?? null;

  function reset() {
    setReview(null);
    setError(null);
  }

  async function startReview() {
    if (!limit.ok || !amountRaw || !sender) return;
    setBusy("review");
    setError(null);
    try {
      // Before anything else: a store that cannot be read refuses creation, never after money moves.
      assertClaimStoreWritable(localStorage);
      assertClaimNetworkAllowed(network, mainnetOn);
      const solPriceUsd = solPrice;
      const priceUpdatedAt = market.updatedAt;
      const seed = newClaimSeed();
      const claimAddress = claimKeypair(seed).publicKey.toBase58();
      const plan = fundPlan({ network, token, from: sender, claimAddress, amountRaw });
      const conn = await connFor(network);
      const m = await loadMainnet();
      const units = token === "SOL" ? 5_000 : 60_000;
      const priority: Priority = { units, microLamports: pickPriorityMicroLamports(await m.recentPriorityFees([sender, claimAddress]), units) };
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const tx = buildFundTx(plan, priority, blockhash, lastValidBlockHeight);
      checkFundInstructions(tx.instructions, plan, solPriceUsd);
      // Fee first, so a shortfall error names the exact total the review shows.
      // Fallback if the fee read fails: base fee plus the priority fee already in the plan,
      // so the review total never understates what the sender pays.
      let feeLamports = 5_000 + (priority ? Math.ceil((priority.units * priority.microLamports) / 1_000_000) : 0);
      try {
        const fee = await conn.getFeeForMessage(tx.compileMessage(), "confirmed");
        if (typeof fee.value === "number") feeLamports = fee.value;
      } catch {
        /* base plus planned priority fee shown */
      }
      let sim: Review["sim"];
      try {
        const res = await conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false, commitment: "confirmed" });
        if (res.value.err) {
          const translated = claimSimError(res.value.err, res.value.logs, {
            totalLamports: fundingReview(plan, feeLamports).totalSenderSolLamports,
            action: "create",
          });
          sim = { ok: false, error: translated.message, funds: translated.funds };
        } else sim = { ok: true };
      } catch {
        const unavailable = claimSimUnavailable();
        sim = { ok: false, error: unavailable.message, funds: unavailable.funds };
      }
      setReview({ plan, seed, priority, feeLamports, sim, solPriceUsd, priceUpdatedAt });
    } catch (e) {
      setError(await mainnetErrText(e));
    } finally {
      setBusy(null);
    }
  }

  async function confirm() {
    if (!review || !review.sim.ok) return;
    setBusy("send");
    setError(null);
    const { plan, seed, priority } = review;
    try {
      assertClaimStoreWritable(localStorage);
      assertClaimNetworkAllowed(plan.network, mainnetOn);
      // A review priced on an old snapshot never signs: fresh review, or nothing.
      if (plan.token === "USDC" && !capPriceFresh(review.priceUpdatedAt))
        throw new Error("The SOL price behind this review is too old. Nothing was sent — go back and review again.");
      const fragment = encodeClaimFragment({ network: plan.network, seed }, mainnetOn);
      // Claim links carry no referral code unless referral links are on.
      const ref = referralsOn ? (readWalletRef()?.code ?? null) : null;
      // Keep the link (sealed) BEFORE funding, so closing the tab mid-send can't lose the funds.
      const rec: ClaimLinkRecord = {
        v: 1,
        id: plan.claimAddress,
        network: plan.network,
        token: plan.token,
        amount: formatRaw(plan.amountRaw, tokenDecimals(plan.token)),
        handle: cleanHandle(handle),
        note: note.trim().slice(0, 80) || null,
        createdAt: Date.now(),
        claimAddress: plan.claimAddress,
        ref,
        takenBack: false,
        funding: "pending",
        secret: await sealSecret(plan.network, fragment, plan.claimAddress),
      };
      addClaimLink(localStorage, rec);
      loadLinks();

      const conn = await connFor(plan.network);
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const tx = buildFundTx(plan, priority, blockhash, lastValidBlockHeight);
      const m: Mainnet = await loadMainnet();
      let signature: string;
      if (!keypair && external) {
        if (plan.from !== external.address || !external.wallet.accounts.some((a) => a.address === external.address))
          throw new Error("Your connected wallet changed since review. Nothing was sent — review again.");
        const signer = walletSigner(external);
        const wire = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
        if (signer.signTransaction) {
          const signed = await signer.signTransaction(wire);
          const verified = verifyExternalFundSigned(signed, plan, review.solPriceUsd, blockhash);
          signature = await m.landSigned(verified.serialize(), lastValidBlockHeight);
        } else if (signer.signAndSend) {
          const raw = await signer.signAndSend(wire);
          signature = await m.awaitWalletSent(base58Encode(raw), lastValidBlockHeight);
          const holdings = await readClaimHoldings(conn, plan.network, plan.claimAddress, mainnetOn);
          const funded = externalFunded(holdings, plan);
          if (!funded) throw new Error("Funding couldn't be verified yet. Your saved link is kept below — check its status before sending it.");
        } else throw new Error("This wallet can't sign Solana transactions here. Nothing was sent.");
      } else {
        const vtx = new VersionedTransaction(tx.compileMessage());
        signature = await m.signAndSendVersioned(vtx, lastValidBlockHeight, (v) => checkFundInstructions(TransactionMessage.decompile(v.message).instructions, plan, review.solPriceUsd));
      }
      // Only a confirmed funding marks the record confirmed; a send error above stays pending,
      // because landing can be ambiguous. A failed mark never hides the link just made.
      try {
        markFundingConfirmed(localStorage, rec.id);
      } catch {
        /* the record stays pending; its row re-reads the chain */
      }
      setMade({ url: buildClaimUrl(fragment, ref, undefined, referralsOn), amount: rec.amount, token: plan.token, handle: rec.handle, network: plan.network, signature });
      setReview(null);
      setAmount("");
      setHandle("");
      setNote("");
      void refreshStatus(loadLinks());
    } catch (e) {
      setError(await mainnetErrText(e));
    } finally {
      setBusy(null);
    }
  }

  function claimNetworkAllowedHere(n: ClaimNetwork): boolean {
    return n === "devnet" || mainnetOn;
  }

  /** Synchronous up to the clipboard call: plain links copy directly, sealed ones via a pending ClipboardItem. */
  function copyLink(r: ClaimLinkRecord) {
    if (!claimNetworkAllowedHere(r.network)) return setToast(CLAIM_DEVNET_ONLY_MESSAGE);
    if (r.secret.kind === "plain") {
      void copy(buildClaimUrl(r.secret.fragment, r.ref, undefined, referralsOn), "Your claim link", "Claim link copied", { sensitive: true });
      return;
    }
    void copyLater(async () => buildClaimUrl(await openSecret(r.secret, r.claimAddress), r.ref, undefined, referralsOn), "Your claim link", "Claim link copied", { sensitive: true });
  }

  async function takeBack(r: ClaimLinkRecord) {
    if (!claimNetworkAllowedHere(r.network)) return setToast(CLAIM_DEVNET_ONLY_MESSAGE);
    const to = r.network === "mainnet" ? (vault?.address ?? external?.address) : (devnetKp?.publicKey.toBase58() ?? vault?.address);
    if (!to) return setToast("Open or connect a wallet to take this back");
    setBusy(`back:${r.id}`);
    try {
      const fragment = await openSecret(r.secret, r.claimAddress);
      const secret = decodeClaimFragment(fragment);
      if (!secret) throw new Error("This saved link is damaged.");
      const conn = await connFor(r.network);
      const prepared = await prepareSweep(conn, r.network, secret.seed, to);
      if (!prepared.sim.ok) throw new Error(prepared.sim.error);
      let sig: string;
      if (r.network === "mainnet") sig = await (await loadMainnet()).landSigned(prepared.raw, prepared.lastValidBlockHeight);
      else {
        sig = await conn.sendRawTransaction(prepared.raw, { skipPreflight: false, maxRetries: 3 });
        await (await devnetLib()).confirmDevnet(sig);
      }
      markTakenBack(localStorage, r.id);
      loadLinks();
      setToast("Taken back to your wallet");
      void sig;
    } catch (e) {
      setToast(await mainnetErrText(e));
    } finally {
      setBusy(null);
    }
  }

  async function connectExternal(w: DetectedWallet) {
    setConnecting(w.name); setError(null);
    try { setExternal(await connectWallet(w)); }
    catch (e) { setError(e instanceof Error ? `${e.message} If no wallet opens here, open this page in Safari or Chrome.` : "Couldn't connect that wallet."); }
    finally { setConnecting(null); }
  }
  const externalConnect = (
    <section className={`${engravedGoldCard} mt-4 p-5`} data-testid="claim-connect-wallet">
      <h2 className="text-base font-semibold">Connect another wallet</h2>
      <p className="mt-1 text-sm text-pretty text-muted">Already have Phantom, Solflare or Backpack? Fund the link from there — no SolPortal wallet needed.</p>
      <p className="mt-2 text-xs text-pretty text-muted">Honest trade-off: with no SolPortal password, your saved copy and take-back live only in this browser. Anyone using this browser can copy or take back an unclaimed link, and clearing browser data loses take-back. Send the link promptly, and use a SolPortal wallet for anything you need to guard longer.</p>
      {terms.acked === false ? <ExternalTermsGate onAccept={terms.accept} /> : terms.acked ? (
        detected.length ? <div className="mt-3 grid gap-2">{detected.map((w) => (
          <button key={w.name} type="button" disabled={connecting !== null} onClick={() => void connectExternal(w)} className={`${stampedPrimary} disabled:opacity-40`}>
            {connecting === w.name ? "Connecting…" : `Connect ${w.name}`}
          </button>))}</div>
        : <div className="mt-3 grid gap-2">
            <p className="text-sm text-muted">Tap your wallet to open this page inside it:</p>
            {walletBrowseLinks().map((w) => (
              <a key={w.name} href={w.href} className={stampedPrimary}>Open in {w.name}</a>
            ))}
          </div>
      ) : <p className="mt-3 text-sm text-muted">Checking…</p>}
    </section>
  );
  const needsUnlock = mainnetOn && !keypair && !external;
  const reviewTotals = review ? fundingReview(review.plan, review.feeLamports) : null;
  return (
    <div className="pb-10">
      <PageBar title="Claim links" right={<span className="font-mono text-[10px] tracking-widest text-muted uppercase">Beta</span>} />
      <div className="px-4">
        <ClaimHero />

        {storeCorrupt ? (
          <div className={`${engravedGoldCard} mt-4 border-danger/50 p-5`} role="alert" data-testid="claim-store-corrupt">
            <p className="text-base font-semibold">Your saved claim links couldn&apos;t be read</p>
            <p className="mt-1 text-sm text-pretty text-muted">
              Nothing was deleted or overwritten — what is on this device is being kept exactly as it is. New claim links are paused until this
              is sorted, so a link can never be funded without being saved first. Contact SolPortal support before clearing any browser data.
            </p>
          </div>
        ) : null}

        {mainnetOn ? (
          <div className="mt-3">
            <MainnetBadge label="Mainnet · claim links beta" />
            <p className="mt-2 text-xs text-muted">Every link is simulated before you sign. 0.5 SOL of value per link, maximum.</p>
          </div>
        ) : (
          <section className={`${engravedGoldCard} mt-4 p-5`} data-testid="claim-mainnet-unavailable">
            <h2 className="text-base font-semibold">Claim links aren&apos;t available yet</h2>
            <p className="mt-1 text-sm text-pretty text-muted">New mainnet claim links are paused right now. Links you already saved below are untouched.</p>
          </section>
        )}

        {made ? (
          <section className={`${engravedGoldCard} mt-4 p-5`} data-testid="claim-sealed-ready">
            <div className="flex items-start gap-4">
              <div className="min-w-0 flex-1">
                <p className={engravedKicker}>Sealed claim link</p>
                <h2 className="mt-2 text-base font-semibold">Your claim link is ready</h2>
                <p className="mt-1 text-3xl font-semibold tabular-nums">
                  {made.amount} {made.token}
                </p>
                <p className="mt-1 text-xs text-muted">
                  "Solana mainnet · beta"
                  {made.handle ? ` · for ${made.handle}` : ""}
                </p>
              </div>
              <img
                src="/more-art/claimlinks.webp"
                alt=""
                aria-hidden
                draggable={false}
                onError={(e) => (e.currentTarget.style.display = "none")}
                className="size-16 shrink-0 rounded-2xl border border-[#e0b86a]/35 object-cover"
              />
            </div>
            <p className="mt-3 text-sm text-pretty text-muted">
              Anyone with this link can claim it, so it is never shown on screen. Copy it and send it in a private message to{" "}
              {made.handle ?? "the person you mean"}.
            </p>
            <div className="mt-4">
              <button type="button" className={stampedPrimary} onClick={() => void copy(made.url, "Your claim link", "Claim link copied", { sensitive: true })}>
                <Copy className="mr-2 size-4" aria-hidden /> Copy link
              </button>
              <button
                type="button"
                className={`${stampedPrimary} mt-2`}
                onClick={() => void copy(claimCopyMessage(made.amount, made.token, made.url), "Your claim message", "Message copied", { sensitive: true })}
              >
                <Copy className="mr-2 size-4" aria-hidden /> Copy message for X
              </button>
              <p className="mt-2 text-xs text-pretty text-muted">Send it in a private DM to one person. Never post it publicly — anyone with the link can claim it. Group DMs count as public to everyone in them.</p>
            </div>
            <a href={explorer(made.network, made.signature)} target="_blank" rel="noreferrer" className="mt-3 block text-xs text-accent underline">
              View the funding transaction
            </a>
            <GhostButton type="button" plain className="mt-3" onClick={() => setMade(null)}>
              Make another
            </GhostButton>
          </section>
        ) : !mainnetOn ? null : needsUnlock ? (
          <div className="mt-4">
            {!ready ? (
              <p className={`${engravedGoldCard} p-5 text-sm text-muted`}>Checking your wallet…</p>
            ) : !vault ? (
              <section className={`${engravedGoldCard} p-5`} data-testid="claim-no-wallet">
                <h2 className="text-base font-semibold">No wallet in this browser yet</h2>
                <p className="mt-1 text-sm text-pretty text-muted">Create a free SolPortal wallet, then come back here to seal your first link.</p>
                <a href="/" className={`${stampedPrimary} mt-4`}>Create my wallet</a>
                <a href="/" className="mt-3 block text-center text-sm text-accent underline">I already have a wallet</a>
              </section>
            ) : (
              <MainnetUnlock purpose="make a claim link" />
            )}
            {externalConnect}
          </div>
        ) : review ? (
          <section className={`${engravedGoldCard} mt-4 p-5`}>
            <h2 className="text-base font-semibold">Review</h2>
            <dl className="mt-2 space-y-1 text-sm">
              <div className="flex justify-between gap-3"><dt className="text-muted">From</dt><dd className="min-w-0 truncate tabular-nums">{review.plan.from.slice(0,4)}…{review.plan.from.slice(-4)}{external && !keypair ? ` (${external.name})` : ""}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted">Link holds</dt><dd className="tabular-nums">{formatRaw(review.plan.amountRaw, tokenDecimals(review.plan.token))} {review.plan.token}</dd></div>
              {reviewTotals ? (
                <>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">SOL placed in the link{review.plan.token === "SOL" ? " (the amount plus the claim's fee reserve)" : " (the claim's fees and accounts)"}</dt>
                    <dd className="shrink-0 tabular-nums">{solFromLamports(reviewTotals.linkSolLamports)} SOL</dd>
                  </div>
                  {BigInt(reviewTotals.claimTokenRentLamports) > 0n ? (
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted">Claim token-account rent (recoverable when claimed)</dt>
                      <dd className="shrink-0 tabular-nums">{solFromLamports(reviewTotals.claimTokenRentLamports)} SOL</dd>
                    </div>
                  ) : null}
                  <div className="flex justify-between gap-3"><dt className="text-muted">Network fee</dt><dd className="tabular-nums">{solFromLamports(reviewTotals.networkFeeLamports)} SOL</dd></div>
                  <div className="flex justify-between gap-3 border-t border-line/70 pt-2 font-semibold">
                    <dt>Total SOL from your wallet</dt>
                    <dd className="tabular-nums">{solFromLamports(reviewTotals.totalSenderSolLamports)} SOL</dd>
                  </div>
                </>
              ) : null}
            </dl>
            {external && !keypair ? <p className="mt-3 text-xs text-pretty text-muted">Saved copy and take-back will live only in this browser — clearing browser data loses take-back.</p> : null}
            <p className={`mt-3 text-xs ${review.sim.ok ? "text-muted" : "text-danger"}`}>{review.sim.ok ? "Simulation passed." : review.sim.error}</p>
            <button
              type="button"
              className={`${stampedPrimary} mt-3 ${!review.sim.ok ? "grayscale opacity-40 saturate-0" : ""}`}
              disabled={!review.sim.ok || busy !== null}
              aria-disabled={!review.sim.ok || busy !== null}
              onClick={() => void confirm()}
            >
              {busy === "send" ? "Creating…" : !review.sim.ok ? (review.sim.funds ? "Add SOL to continue" : "Create link unavailable") : "Create link"}
            </button>
            <GhostButton type="button" plain className="mt-2" onClick={reset} disabled={busy !== null}>
              Back
            </GhostButton>
          </section>
        ) : (
          <section className={`${engravedGoldCard} mt-4 p-5`}>
            {external && !keypair ? (
              <div className="mb-3 flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">{external.name} connected · {external.address.slice(0,4)}…{external.address.slice(-4)}</span>
                <button type="button" className="shrink-0 text-accent underline" onClick={() => { void disconnectWallet(external); setExternal(null); reset(); }}>Disconnect</button>
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Token">
              {(["SOL", "USDC"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={token === t}
                  onClick={() => setToken(t)}
                  className={`h-11 rounded-control text-sm ${token === t ? engravedGoldButton : engravedGhostButton}`}
                >
                  {t}
                </button>
              ))}
            </div>
            <label className="mt-3 block text-xs text-muted" htmlFor="claim-amount">Amount ({token})</label>
            <input
              id="claim-amount"
              inputMode="decimal"
              autoComplete="off"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(",", "."))}
              placeholder="0.00"
              className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-lg tabular-nums`}
            />
            <div className="mt-2 grid grid-cols-3 gap-2" aria-label={`${token} amount presets`}>
              {claimPresets(token).map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  aria-pressed={amount === preset.value}
                  onClick={() => setAmount(preset.value)}
                  className={`h-11 rounded-control text-sm tabular-nums ${amount === preset.value ? engravedGoldButton : engravedGhostButton}`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <label className="mt-3 block text-xs text-muted" htmlFor="claim-handle">Who's it for? (optional, stays on your phone)</label>
            <input id="claim-handle" autoComplete="off" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="@friend" className={`${engravedInsetTray} mt-1 h-11 w-full px-3`} />
            <label className="mt-3 block text-xs text-muted" htmlFor="claim-note">Note to yourself (optional, stays on this device)</label>
            <input id="claim-note" autoComplete="off" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} className={`${engravedInsetTray} mt-1 h-11 w-full px-3`} />
            {amount && !limit.ok ? <p className="mt-2 text-xs text-danger">{limit.reason}</p> : null}
            <button type="button" className={`${stampedPrimary} mt-4`} disabled={storeCorrupt || !limit.ok || !sender || busy !== null} onClick={() => void startReview()}>
              {busy === "review" ? "Checking…" : "Review"}
            </button>
          </section>
        )}
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}

        <section className="mt-6">
          <h2 className="mb-2 px-1 font-mono text-[11px] tracking-[0.14em] text-muted uppercase">My claim links</h2>
          {links.length === 0 ? (
            <div className={`${engravedGoldCard} flex items-center gap-4 p-5`} data-testid="claim-links-empty">
              <img
                src="/more-art/claimlinks.webp"
                alt=""
                aria-hidden
                draggable={false}
                onError={(e) => (e.currentTarget.style.display = "none")}
                className="size-14 shrink-0 rounded-2xl border border-[#e0b86a]/35 object-cover"
              />
              <div className="min-w-0">
                <p className="text-sm font-semibold">{storeCorrupt ? "Saved links can't be shown yet" : "No links yet"}</p>
                <p className="mt-1 text-sm text-pretty text-muted">
                  {storeCorrupt ? "Until the store above is sorted. Nothing was deleted." : "Links you make show up here, on this device."}
                </p>
              </div>
            </div>
          ) : (
            <ul className={`${engravedGoldCard} overflow-hidden`}>
              {links.map((r) => {
                const s = status[r.id];
                const label = claimRowLabel(s, r.takenBack);
                const actions = claimRowActions(s);
                const reminder = claimTakeBackReminder(r.createdAt, Date.now(), s?.kind === "unclaimed");
                return (
                  <li key={r.id} className="flex items-center gap-3 border-b border-line/70 px-3.5 py-3 last:border-b-0">
                    <Link2 className="size-5 shrink-0 text-muted" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-medium">
                        {r.amount} {r.token}
                        {r.network === "devnet" ? <span className="ml-2 text-xs text-muted">devnet</span> : <span className="ml-2 text-xs text-[#e0b86a]">mainnet beta</span>}
                      </span>
                      <span className={`block truncate text-xs ${s?.kind === "error" ? "text-danger" : "text-muted"}`} aria-live="polite" data-testid="claim-row-status">
                        {label} · {claimRowAge(r.createdAt, Date.now())}
                        {r.handle ? ` · ${r.handle}` : ""}
                        {r.note ? ` · ${r.note}` : ""}
                      </span>
                      {reminder ? <span className="mt-0.5 block text-xs font-medium text-[#e0b86a]">{reminder}</span> : null}
                    </span>
                    {actions.retry ? (
                      <button
                        type="button"
                        aria-label="Retry status check"
                        className="flex h-9 items-center gap-1 rounded-full border border-line px-3 text-xs"
                        onClick={() => void checkLink(r)}
                      >
                        <RefreshCw className="size-3.5" aria-hidden /> Retry
                      </button>
                    ) : null}
                    {actions.copy ? (
                      <button type="button" aria-label="Copy link" className="grid size-10 place-items-center rounded-full active:bg-surface-2" onClick={() => copyLink(r)}>
                        <Copy className="size-4" aria-hidden />
                      </button>
                    ) : null}
                    {actions.takeBack ? (
                        <button
                          type="button"
                          aria-label="Take back"
                          disabled={busy !== null}
                          className="flex h-9 items-center gap-1 rounded-full border border-line px-3 text-xs disabled:opacity-40"
                          onClick={() => void takeBack(r)}
                        >
                          <Undo2 className="size-3.5" aria-hidden /> {busy === `back:${r.id}` ? "…" : "Take back"}
                        </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {referralsOn ? <InviteCard address={referralAddress} /> : null}
      </div>
      {fallbackUi}
    </div>
  );
}

/**
 * Telegram guard: claim links are a Solana extra (solanaExtras: false in Telegram, TON-first policy),
 * so the sender refuses inside the Mini App however it was reached — More allowlist or the direct
 * /claim-links route. Hiding the door is not excluding it; the inner sender never mounts in Telegram.
 */
export default function ClaimLinksPage() {
  const telegram = useTelegramMode();
  if (!telegram) return <ClaimLinksSender />;
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="text-base text-pretty text-fg">Claim links aren&apos;t available in Telegram.</p>
      <p className="text-sm text-pretty text-muted">Open SolPortal in your browser to send SOL or USDC with a sealed link.</p>
      <a href="/" className="flex h-12 items-center justify-center rounded-control bg-accent px-6 text-base font-bold text-on-accent">
        Back to wallet
      </a>
    </main>
  );
}
