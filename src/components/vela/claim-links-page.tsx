// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * More > Claim links (beta): send SOL or USDC as a link, see "My claim links", take back unclaimed.
 * More > Invite friends: the wallet's referral link (InviteCard, also shown on this page). Only with
 * VITE_REFERRAL_LINKS=true; off by default, so no referral UI shows.
 *
 * DEVNET-ONLY FOR NOW. Mainnet is unreachable unless VITE_CLAIM_LINKS_MAINNET=true (off by default);
 * claim-link.ts also refuses mainnet in code. With the flag on, mainnet goes through the mainnet beta
 * path: unlocked SolPortal wallet, 0.5 SOL of value per link, simulation before signing, and the
 * funding guard in claim-link.ts re-checks the exact bytes before the key signs. The link secret stays in this tab's memory and,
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
import { Copy, Droplets, Link2, RefreshCw, Share2, Undo2, WalletCards } from "lucide-react";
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
import {
  DEVNET_SETUP_COPY,
  PUBLIC_FAUCET,
  balanceRefreshNote,
  devnetSetupStep,
  faucetErrorText,
  readBalance,
  startBalancePoll,
  type BalanceRead,
} from "@/lib/vela/claim-devnet-setup";
import { AddressCopyRow, useCopy } from "@/components/vela/copy-fallback";
import { claimPresets, claimRowAge, claimTakeBackReminder } from "@/lib/vela/claim-design";

type Mainnet = Awaited<ReturnType<typeof loadMainnet>>;
type DevnetLib = Awaited<ReturnType<typeof devnetLib>>;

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
async function openSecret(secret: StoredClaimSecret): Promise<string> {
  if (secret.kind === "plain") return secret.fragment;
  const m = await loadMainnet();
  if (!m.deviceSealReady()) throw new Error("Unlock SolPortal to open this link.");
  return m.openDeviceData(secret.blob);
}

async function sealSecret(network: ClaimNetwork, fragment: string): Promise<StoredClaimSecret> {
  const m = await loadMainnet();
  if (m.deviceSealReady()) return { kind: "sealed", blob: await m.sealDeviceData(fragment) };
  if (network === "mainnet") throw new Error("Unlock SolPortal to continue.");
  return { kind: "plain", fragment };
}

const stampedPrimary = `flex h-12 w-full items-center justify-center rounded-control px-4 text-base ${engravedGoldButton}`;

/**
 * The sealed dragon envelope first screen. Still owned art under a hard dark
 * overlay, wording first; if the art fails the engraved card stands alone.
 * The chip and cap fact follow the network actually selected, so devnet is
 * never dressed as mainnet and the beta cap never rides test tokens.
 */
function ClaimHero({ network }: { network: ClaimNetwork }) {
  const facts =
    network === "mainnet"
      ? ["Anyone with the link can claim it", "0.5 SOL beta cap", "Take it back until claimed"]
      : ["Anyone with the link can claim it", "Test tokens, no value", "Take it back until claimed"];
  return (
    <section className={`${engravedGoldCard} mt-4`} data-testid="claim-hero">
      <div className="relative overflow-hidden bg-[#100e0a]">
        <img
          src="/skins/portal-dragon.webp"
          alt=""
          aria-hidden
          draggable={false}
          onError={(e) => (e.currentTarget.style.display = "none")}
          className="h-44 w-full object-cover object-[78%_38%] scale-[1.35] origin-[78%_40%]"
        />
        <div aria-hidden className="absolute inset-0 bg-[linear-gradient(180deg,rgba(5,4,3,0.22),rgba(5,4,3,0.12)_42%,#100e0a_100%)]" />
        <span className="absolute top-3 right-3 rounded-full border border-[#e0b86a]/70 bg-black/75 px-3 py-1 font-mono text-[10px] font-bold tracking-[0.16em] text-[#f3e3bd] uppercase">
          {network === "mainnet" ? "Mainnet · beta" : "Devnet · test"}
        </span>
      </div>
      <div className="px-5 pt-1 pb-5">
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
  sim: { ok: true } | { ok: false; error: string };
  /** The exact cap price this review used, and when its snapshot was taken. Signing re-checks the age. */
  solPriceUsd: number | null;
  priceUpdatedAt: number;
};

/** url lives only for the Copy tap. It is never rendered anywhere on the sealed ready card. */
type Made = { url: string; amount: string; token: ClaimToken; handle: string | null; network: ClaimNetwork; signature: string };

export default function ClaimLinksPage() {
  const mainnetOn = claimLinksMainnetEnabled();
  const referralsOn = referralLinksEnabled();
  const setToast = useVela((state) => state.setToast);
  const { vault, keypair, ready } = useWalletNetwork();
  const market = useMarket();
  // Audit M5: the claim-link beta cap is only checked against a live SOL price, never the built-in table.
  const solPrice = capSolPriceUsd(market);
  const referralAddress = useReferralAddress();
  const networks: ClaimNetwork[] = mainnetOn ? ["devnet", "mainnet"] : ["devnet"];

  const [network, setNetwork] = useState<ClaimNetwork>("devnet");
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
  const [devnetReady, setDevnetReady] = useState(false);
  const [devnetBalance, setDevnetBalance] = useState<number | null>(null);
  const [devnetBalanceError, setDevnetBalanceError] = useState(false);
  const [faucetHint, setFaucetHint] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  const [pollKey, setPollKey] = useState(0);
  // Resolved on mount so the "Get test SOL" tap can copy and open the faucet with no await first
  // (iOS Safari drops the clipboard write and blocks the window after an await).
  const devnetMod = useRef<DevnetLib | null>(null);
  const [faucetOn, setFaucetOn] = useState<boolean | null>(null);
  const { copy, copyLater, fallbackUi } = useCopy();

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
    void devnetLib().then((d) => {
      if (!live) return;
      devnetMod.current = d;
      setDevnetKp(d.loadKeypair());
      setDevnetReady(true);
      void d.faucetEnabled().then((on) => live && setFaucetOn(on));
    });
    loadLinks();
    return () => {
      live = false;
    };
  }, [loadLinks]);

  /** Applies one balance read. SOL arriving hides the faucet steps. */
  const applyBalance = useCallback((r: BalanceRead, opts: { initial?: boolean } = {}) => {
    if (r.ok) {
      setDevnetBalance(r.sol);
      setDevnetBalanceError(false);
      if (r.sol > 0) {
        setFaucetHint(false);
        setPollKey(0);
      }
    } else if (opts.initial) {
      // First load only: an unreadable balance shouldn't trap the user (the form's simulation still guards).
      setDevnetBalanceError(true);
    }
  }, []);

  const readDevnetBalance = useCallback(
    (kp: Keypair) => readBalance(async () => (devnetMod.current ?? (await devnetLib())).balanceSol(kp.publicKey)),
    [],
  );

  /** Manual refresh: spinner, a fresh 'confirmed' read, and a visible result or error. */
  const refreshDevnetBalance = useCallback(
    async (kp: Keypair) => {
      setRefreshing(true);
      setRefreshNote(null);
      try {
        const r = await readDevnetBalance(kp);
        applyBalance(r);
        setRefreshNote(balanceRefreshNote(r));
        if (r.ok && r.sol > 0) setToast("Test SOL arrived");
      } finally {
        setRefreshing(false);
      }
    },
    [applyBalance, readDevnetBalance, setToast],
  );

  useEffect(() => {
    if (!devnetKp) return;
    let live = true;
    void readDevnetBalance(devnetKp).then((r) => live && applyBalance(r, { initial: true }));
    return () => {
      live = false;
    };
  }, [devnetKp, readDevnetBalance, applyBalance]);

  // After the faucet opens: check every 5 s for up to a minute, until SOL shows up.
  useEffect(() => {
    if (!pollKey || !devnetKp) return;
    return startBalancePoll({
      read: () => readDevnetBalance(devnetKp),
      onResult: (r) => {
        applyBalance(r);
        if (r.ok && r.sol > 0) {
          setRefreshNote(balanceRefreshNote(r));
          setToast("Test SOL arrived");
        }
      },
    });
  }, [pollKey, devnetKp, readDevnetBalance, applyBalance, setToast]);

  // Coming back from the faucet tab: phone browsers pause timers in the background, so check again.
  useEffect(() => {
    if (!faucetHint || !devnetKp) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      void readDevnetBalance(devnetKp).then((r) => applyBalance(r));
      setPollKey((k) => k + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [faucetHint, devnetKp, readDevnetBalance, applyBalance]);

  function copyDevnetAddress() {
    if (devnetKp) void copy(devnetKp.publicKey.toBase58(), "Your test wallet address", "Address copied");
  }

  /** Makes the devnet test wallet in place (same key store as the Devnet page). */
  async function makeTestWallet() {
    setBusy("make-wallet");
    setError(null);
    try {
      const d = await devnetLib();
      const kp = d.loadKeypair() ?? d.createKeypair();
      setDevnetBalance(null);
      setDevnetBalanceError(false);
      setDevnetKp(kp);
      setToast("Test wallet made");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't make the test wallet");
    } finally {
      setBusy(null);
    }
  }

  /**
   * Free test SOL: the in-app faucet when it's on, else copy the address and open faucet.solana.com.
   * Synchronous up to the copy and window.open: both must happen inside the tap for iOS Safari.
   */
  function getTestSol() {
    if (!devnetKp) return;
    const address = devnetKp.publicKey.toBase58();
    const d = devnetMod.current;
    setError(null);
    setRefreshNote(null);
    if (!d || faucetOn !== true) {
      void copy(address, "Your test wallet address", "Address copied. Paste it on the Solana faucet.");
      window.open(PUBLIC_FAUCET, "_blank", "noopener");
      setFaucetHint(true);
      setPollKey((k) => k + 1);
      return;
    }
    void airdropTo(d, devnetKp);
  }

  async function airdropTo(d: DevnetLib, kp: Keypair) {
    setBusy("airdrop");
    try {
      await d.airdrop(kp.publicKey);
      setToast("Free test SOL received");
      setFaucetHint(false);
      await refreshDevnetBalance(kp);
    } catch (e) {
      setError(faucetErrorText(e));
      // The copy can't happen here (after an await); the faucet steps show the address with its own Copy button.
      if (/cooldown|faucet|airdrop|429/i.test(e instanceof Error ? e.message : String(e))) setFaucetHint(true);
    } finally {
      setBusy(null);
    }
  }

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
  const sender = network === "mainnet" ? (keypair?.publicKey.toBase58() ?? null) : (devnetKp?.publicKey.toBase58() ?? null);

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
      let priority: Priority | null = null;
      if (network === "mainnet") {
        const m = await loadMainnet();
        const units = token === "SOL" ? 5_000 : 60_000;
        priority = { units, microLamports: pickPriorityMicroLamports(await m.recentPriorityFees([sender, claimAddress]), units) };
      }
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const tx = buildFundTx(plan, priority, blockhash, lastValidBlockHeight);
      checkFundInstructions(tx.instructions, plan, solPriceUsd);
      let sim: Review["sim"];
      try {
        const res = await conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false, commitment: "confirmed" });
        sim = res.value.err ? { ok: false, error: `Simulation failed: ${JSON.stringify(res.value.err).slice(0, 140)}` } : { ok: true };
      } catch (e) {
        sim = { ok: false, error: `Couldn't simulate: ${await mainnetErrText(e)}` };
      }
      // Fallback if the fee read fails: base fee plus the priority fee already in the plan,
      // so the review total never understates what the sender pays.
      let feeLamports = 5_000 + (priority ? Math.ceil((priority.units * priority.microLamports) / 1_000_000) : 0);
      try {
        const fee = await conn.getFeeForMessage(tx.compileMessage(), "confirmed");
        if (typeof fee.value === "number") feeLamports = fee.value;
      } catch {
        /* base plus planned priority fee shown */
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
      if (plan.network === "mainnet" && plan.token === "USDC" && !capPriceFresh(review.priceUpdatedAt))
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
        secret: await sealSecret(plan.network, fragment),
      };
      addClaimLink(localStorage, rec);
      loadLinks();

      const conn = await connFor(plan.network);
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const tx = buildFundTx(plan, priority, blockhash, lastValidBlockHeight);
      let signature: string;
      if (plan.network === "mainnet") {
        const m: Mainnet = await loadMainnet();
        const vtx = new VersionedTransaction(tx.compileMessage());
        signature = await m.signAndSendVersioned(vtx, lastValidBlockHeight, (v) => checkFundInstructions(TransactionMessage.decompile(v.message).instructions, plan, review.solPriceUsd));
      } else {
        const d = await devnetLib();
        const kp = d.loadKeypair();
        if (!kp || kp.publicKey.toBase58() !== plan.from) throw new Error("Devnet wallet changed. Nothing was sent.");
        checkFundInstructions(tx.instructions, plan, review.solPriceUsd);
        tx.sign(kp);
        signature = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
        await d.confirmDevnet(signature);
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
    void copyLater(async () => buildClaimUrl(await openSecret(r.secret), r.ref, undefined, referralsOn), "Your claim link", "Claim link copied", { sensitive: true });
  }

  async function takeBack(r: ClaimLinkRecord) {
    if (!claimNetworkAllowedHere(r.network)) return setToast(CLAIM_DEVNET_ONLY_MESSAGE);
    const to = r.network === "mainnet" ? vault?.address : devnetKp?.publicKey.toBase58();
    if (!to) return setToast(r.network === "mainnet" ? "Open your Mainnet wallet to take this back" : "Make a test wallet above to take this back");
    setBusy(`back:${r.id}`);
    try {
      const fragment = await openSecret(r.secret);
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

  const needsUnlock = mainnetOn && network === "mainnet" && !keypair;
  const reviewTotals = review ? fundingReview(review.plan, review.feeLamports) : null;
  const setupStep = devnetSetupStep({ hasWallet: Boolean(devnetKp), balanceSol: devnetBalance, balanceError: devnetBalanceError });
  const refreshButtonLabel = refreshing ? "Checking…" : "I've got it, refresh";
  const faucetHelp = faucetHint && devnetKp ? (
    <div className="mt-3 rounded-control border border-line px-3 py-3 text-sm" data-testid="faucet-help">
      <p>{DEVNET_SETUP_COPY.faucetHint}</p>
      {setupStep === "ready" ? <AddressCopyRow label="Your test wallet address (devnet)" address={devnetKp.publicKey.toBase58()} onCopy={copyDevnetAddress} /> : null}
      <div className="mt-2 flex items-center gap-3 text-xs">
        <a href={PUBLIC_FAUCET} target="_blank" rel="noreferrer" className="text-accent">Open faucet</a>
        <button
          type="button"
          className="flex items-center gap-1 text-fg disabled:opacity-60"
          disabled={refreshing}
          aria-busy={refreshing}
          onClick={() => void refreshDevnetBalance(devnetKp)}
        >
          <RefreshCw className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden /> {refreshButtonLabel}
        </button>
      </div>
      {refreshNote ? <p className="mt-2 text-xs text-muted" aria-live="polite">{refreshNote}</p> : null}
    </div>
  ) : null;

  return (
    <div className="pb-10">
      <PageBar title="Claim links" right={<span className="font-mono text-[10px] tracking-widest text-muted uppercase">{mainnetOn ? "Beta" : "Devnet"}</span>} />
      <div className="px-4">
        <ClaimHero network={network} />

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
        <div className="mt-4 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Network">
          {networks.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={network === n}
              disabled={n === "mainnet" && !vault}
              onClick={() => {
                setNetwork(n);
                reset();
              }}
              className={`h-11 rounded-control text-sm ${network === n ? engravedGoldButton : engravedGhostButton}`}
            >
              {n === "devnet" ? "Devnet (test SOL)" : "Mainnet · beta"}
            </button>
          ))}
        </div>
        ) : null}
        {mainnetOn && network === "mainnet" ? (
          <div className="mt-3">
            <MainnetBadge label="Mainnet · claim links beta" />
            <p className="mt-2 text-xs text-muted">Every link is simulated before you sign.</p>
          </div>
        ) : null}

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
                  {made.network === "mainnet" ? "Solana mainnet · beta" : "Solana devnet · test tokens with no value"}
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
            </div>
            <a href={explorer(made.network, made.signature)} target="_blank" rel="noreferrer" className="mt-3 block text-xs text-accent underline">
              View the funding transaction
            </a>
            <GhostButton type="button" plain className="mt-3" onClick={() => setMade(null)}>
              Make another
            </GhostButton>
          </section>
        ) : needsUnlock ? (
          <div className="mt-4">{ready ? <MainnetUnlock purpose="make a claim link" /> : null}</div>
        ) : network === "devnet" && !devnetReady ? null : network === "devnet" && setupStep === "make-wallet" ? (
          <section className={`${engravedGoldCard} mt-4 p-5`} data-testid="claim-make-wallet">
            <h2 className="text-base font-semibold">{DEVNET_SETUP_COPY.makeWalletTitle}</h2>
            <p className="mt-1 text-sm text-pretty text-muted">{DEVNET_SETUP_COPY.makeWalletBody}</p>
            <button type="button" className={`${stampedPrimary} mt-4`} disabled={busy !== null} onClick={() => void makeTestWallet()}>
              <WalletCards className="mr-2 size-4" aria-hidden /> {busy === "make-wallet" ? "Making…" : DEVNET_SETUP_COPY.makeWalletButton}
            </button>
          </section>
        ) : network === "devnet" && setupStep === "checking" ? (
          <p className={`${engravedGoldCard} mt-4 p-5 text-sm text-muted`}>Checking your test wallet…</p>
        ) : network === "devnet" && setupStep === "get-sol" ? (
          <section className={`${engravedGoldCard} mt-4 p-5`} data-testid="claim-get-sol">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-base font-semibold">{DEVNET_SETUP_COPY.getSolTitle}</h2>
              <button
                type="button"
                aria-label="Refresh balance"
                aria-busy={refreshing}
                disabled={refreshing}
                className="grid size-8 place-items-center text-muted"
                onClick={() => devnetKp && void refreshDevnetBalance(devnetKp)}
              >
                <RefreshCw className={`size-4 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
              </button>
            </div>
            <p className="mt-1 text-sm text-pretty text-muted">{DEVNET_SETUP_COPY.getSolBody}</p>
            {devnetKp ? <AddressCopyRow label="Your test wallet address (devnet)" address={devnetKp.publicKey.toBase58()} onCopy={copyDevnetAddress} /> : null}
            <button type="button" className={`${stampedPrimary} mt-4`} disabled={busy !== null} onClick={() => getTestSol()}>
              <Droplets className="mr-2 size-4" aria-hidden /> {busy === "airdrop" ? "Getting test SOL…" : DEVNET_SETUP_COPY.getSolButton}
            </button>
            {faucetHelp}
            {!faucetHelp && refreshNote ? <p className="mt-2 text-xs text-muted" aria-live="polite">{refreshNote}</p> : null}
          </section>
        ) : review ? (
          <section className={`${engravedGoldCard} mt-4 p-5`}>
            <h2 className="text-base font-semibold">Review</h2>
            <dl className="mt-2 space-y-1 text-sm">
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
            <p className={`mt-3 text-xs ${review.sim.ok ? "text-muted" : "text-danger"}`}>{review.sim.ok ? "Simulation passed." : review.sim.error}</p>
            <button type="button" className={`${stampedPrimary} mt-3`} disabled={!review.sim.ok || busy !== null} onClick={() => void confirm()}>
              {busy === "send" ? "Creating…" : "Create link"}
            </button>
            <GhostButton type="button" plain className="mt-2" onClick={reset} disabled={busy !== null}>
              Back
            </GhostButton>
          </section>
        ) : (
          <section className={`${engravedGoldCard} mt-4 p-5`}>
            {network === "devnet" && devnetKp ? (
              <div className="mb-3 flex items-center justify-between text-xs text-muted">
                <span>Test wallet{devnetBalance !== null ? ` · ${formatRaw(BigInt(Math.round(devnetBalance * 1e9)), 9)} SOL` : ""}</span>
                <button type="button" className="text-accent disabled:opacity-40" disabled={busy !== null} onClick={() => getTestSol()}>
                  {busy === "airdrop" ? "Getting…" : DEVNET_SETUP_COPY.getSolButton}
                </button>
              </div>
            ) : null}
            {network === "devnet" && devnetKp && !faucetHelp ? (
              <div className="mb-3 -mt-1">
                <AddressCopyRow label="Your test wallet address (devnet)" address={devnetKp.publicKey.toBase58()} onCopy={copyDevnetAddress} />
              </div>
            ) : null}
            {faucetHelp ? <div className="mb-3">{faucetHelp}</div> : null}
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
            <label className="mt-3 block text-xs text-muted" htmlFor="claim-handle">For (optional @handle)</label>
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
