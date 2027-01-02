// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * More > Claim links (beta): send SOL, USDC, BONK or PUMP as a link, see "My claim links", take back unclaimed.
 * More > Invite friends: the wallet's referral link (InviteCard, also shown on this page). Only with
 * VITE_REFERRAL_LINKS=true; off by default, so no referral UI shows.
 *
 * MAINNET-ONLY SENDER. New links are mainnet beta only (VITE_CLAIM_LINKS_MAINNET gates creation;
 * claim-link.ts also refuses mainnet in code when it is off): unlocked SolPortal wallet,
 * 0.5 SOL of value per link, simulation before signing, and the
 * funding guard in claim-link.ts re-checks the exact bytes before the key signs. Already-saved
 * devnet rows and already-shared devnet receiver links keep working; nothing stored is deleted.
 * The link secret stays in this tab's memory and, sealed, in this device's storage.
 * Optional wallet-save sends only AES-GCM ciphertext to the recall index; the
 * key-derivation signature never leaves the device (claim-recall-index.ts).
 *
 * The bearer URL is never rendered — no text, attribute, toast, Share sheet or reveal. The
 * per-claim take-back backup code is the one deliberate exception: bearer-equivalent, shown
 * only on the create card and behind an explicit tap in the detail sheet, always with its
 * warning, copied sensitive, never shared, logged or sent anywhere. The
 * ready card is sealed (amount, network, handle) and every claim copy path is sensitive
 * (copy-fallback.tsx). A saved-links store that cannot be read pauses creation before any
 * funding, with the raw bytes preserved; a new record is funding-pending until its funding
 * transaction is confirmed.
 */
import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from "react";
import { PublicKey, TransactionMessage, VersionedTransaction, type Connection, type Keypair } from "@solana/web3.js";
import { ChevronRight, Copy, ExternalLink, Link2, Lock, MessageCircle, RefreshCw, Search, Send, Share2, Undo2, X } from "lucide-react";
import { PageBar } from "@/components/vela/more-ui";
import { GhostButton, engravedGoldButton, engravedGoldCard, engravedInsetTray, } from "@/components/vela/ui";
import { MainnetUnlock } from "@/components/vela/mainnet-ui";
import { useVela } from "@/lib/vela/store";
import { useMarket } from "@/lib/vela/use-market";
import { capPriceFresh, capSolPriceUsd } from "@/lib/vela/market";
import { useWalletNetwork } from "@/lib/vela/network";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import {
  CLAIM_DEVNET_ONLY_MESSAGE,
  CLAIM_TOKENS,
  assertClaimNetworkAllowed,
  buildClaimUrl,
  buildFundTx,
  checkClaimAmount,
  checkClaimMintState,
  checkFundInstructions,
  claimCoinQuotes,
  claimMint,
  claimSplAsset,
  claimSimError,
  claimSimUnavailable,
  claimKeypair,
  encodeClaimFragment,
  decodeClaimFragment,
  formatRaw,
  fundPlan,
  fundingLamports,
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
import { CLAIM_LINKS_KEY, addClaimLink, addClaimLinksBatch, assertClaimStoreWritable, validClaimLink, markFundingConfirmed, markTakenBack, readClaimLinksState, type ClaimLinkRecord, type StoredClaimSecret } from "@/lib/vela/claim-store";
import { readWalletRef, referralLink, referralShareOnX, walletRefCode } from "@/lib/vela/wallet-ref";
import { readPartnerRef } from "@/lib/vela/partner-ref";
import { postClaimFeeStats } from "@/lib/vela/claim-fee-stats-client";
import { pickPriorityMicroLamports } from "@/lib/vela/priority-fee";
import { claimLinksMainnetEnabled, referralLinksEnabled } from "@/lib/vela/claim-flags";
import { useCopy } from "@/components/vela/copy-fallback";
import { claimCopyMessage, claimLinksInitialChain, claimPresets, claimRowAge, claimTakeBackReminder, type ClaimLinksChain } from "@/lib/vela/claim-design";
import {
  CLAIM_RECENT_HANDLES_KEY,
  addRecentHandle,
  parseRecentHandles,
  parseXHandle,
  recentHandleSuggestions,
  xProfileUrl,
} from "@/lib/vela/claim-x-handle";
import { buildClaimRequestUrl, claimRequestMessage, claimRequestPostOnXUrl, decodeClaimRequestHash, validateClaimRequest, type ClaimRequest } from "@/lib/vela/claim-request";
import {
  REQUEST_OUTGOING_KEY,
  REQUEST_RECEIPTS_KEY,
  addOutgoingRequest,
  addPreparedReceipt,
  ensureMintedRequest,
  formatReceiptText,
  matchReceiptText,
  mintedRequestUsable,
  newReceiptId,
  oldRequestFingerprint,
  parseReceiptText,
  readOutgoingRequests,
  readRequestReceipts,
  receiptFailureStatus,
  receiptTextFields,
  reconcileSealReceipts,
  removeActiveReceiptsForReference,
  removeOutgoingRequest,
  requestDoorGuard,
  requestExpired,
  shortRequestReference,
  updateReceiptStatus,
  type MintedRequest,
  type OutgoingRequest,
  type ReceiptAttemptStage,
  type ReceiptMatch,
  type ReceiptStatus,
  type RequestReceipt,
} from "@/lib/vela/request-reference";
import { bnbClaimRequestCardFromRequest, btcClaimRequestCardFromRequest, claimRequestCardFromRequest, encodeClaimRequestCard, ethClaimRequestCardFromRequest, parseClaimRequestCard } from "@/lib/vela/claim-request-og";
import { decodeEthClaimRequestHash, type EthClaimRequest } from "@/lib/vela/eth-claim-request";
import { decodeBnbClaimRequestHash, type BnbClaimRequest } from "@/lib/vela/bnb-claim-request";
import { decodeBtcClaimRequestHash, type BtcClaimRequest } from "@/lib/vela/btc-claim-request";
import { claimAskHeadline, claimBrowserRoom } from "@/lib/vela/claim-presentation";
import { ClaimStampRail, ClaimTicketButton } from "@/components/vela/claim-stamp-controls";
import { claimProofText, classifyClaimTxs, solscanTxUrl, type ClaimAccountTx } from "@/lib/vela/claim-proof";
import { formatFollowers, normalizeXSearchQuery, type XUserSuggestion } from "@/lib/vela/x-user-search";
import { privateImageSrc } from "@/lib/vela/private-image";
import { useTelegramMode } from "@/lib/telegram/mode";
import { connectWallet, disconnectWallet, walletSigner, watchWallets, type ConnectedWallet, type DetectedWallet } from "@/lib/vela/external-wallets";
import { ExternalTermsGate } from "@/components/vela/external-terms-gate";
import { useExternalTerms } from "@/lib/vela/use-external-terms";
import { externalFunded, verifyExternalFundSigned, verifyExternalTransferSigned, verifyFundedTxMessage, verifyTransferMessage } from "@/lib/vela/claim-external";
import { walletBrowseLinks } from "@/lib/vela/claim-wallet-links";
import { ClaimEnvelope } from "@/components/vela/claim-envelope";
import { PasswordField } from "@/components/vela/password-field";
import { openClaimFragmentDevice, sealClaimFragmentDevice } from "@/lib/vela/claim-device-seal";
import { decryptRecallBackup, encryptRecallBackup, requestStoragePersist } from "@/lib/vela/claim-recall-backup";
import { claimBackupCodeFromFragment, encodeClaimBackupCode, isBnbClaimBackupCodeText, isBtcClaimBackupCodeText, isEthClaimBackupCodeText, parseClaimBackupCode, restoredClaimRecord } from "@/lib/vela/claim-backup-code";
import { base58Encode } from "@/lib/vela/crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { RECALL_DEFAULT_EXPIRY_DAYS, RECALL_EXPIRY_DAYS, decryptRecallEntry, encryptRecallEntry, recallAuthMessage, recallB64, recallKeyMessage, sortRecallFirst, validRecallEntry } from "@/lib/vela/claim-recall-index";
import { CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/claim-envelope-asset";
// Lazy: ETH/BNB/BTC senders pull signer rules (keystore chunk); startup must not.
const EthClaimSender = lazy(() => import("@/components/vela/eth-claim-sender").then((m) => ({ default: m.EthClaimSender })));
const BnbClaimSender = lazy(() => import("@/components/vela/bnb-claim-sender").then((m) => ({ default: m.BnbClaimSender })));
const BtcClaimSender = lazy(() => import("@/components/vela/btc-claim-sender").then((m) => ({ default: m.BtcClaimSender })));
import { openGramClaimEnvelope } from "@/lib/telegram/gram-claim-link";
import type { PriceQuote } from "@/lib/vela/send-contract";
import { addPendingContact, claimSmsHref, claimTextMessage, claimedToFromSweep, cleanContactName, contactSaveDecision, dropPendingContact, readClaimContacts, settlePendingContact, type PendingContact } from "@/lib/vela/claim-contacts";
import { onAddressBookChange, readAddressBook, removeFromAddressBook, saveToAddressBook, type SavedAddress } from "@/lib/vela/address-book";
import { isSolanaAddress } from "@/lib/vela/address";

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

const SERIF = { fontFamily: "Georgia, 'Times New Roman', serif" } as const;
const HONESTY = "Anyone with the link can claim it \u00b7 0.5 SOL beta cap \u00b7 0.5% fee on top \u00b7 Private DM only.";

function Honesty() {
  return <p className="mt-3 text-center text-xs text-muted">{HONESTY}</p>;
}

function LedgerRule({ left, right }: { left: string; right?: React.ReactNode }) {
  return (
    <div className="mt-5 flex items-center gap-3">
      <span className="font-mono text-[11px] tracking-[0.18em] text-[#e0b86a] uppercase">{left}</span>
      <span aria-hidden className="h-px flex-1 bg-gradient-to-r from-[#e0b86a]/50 via-[#e0b86a]/20 to-transparent" />
      <span aria-hidden className="text-[8px] text-[#e0b86a]">{"\u25c6"}</span>
      {right}
    </div>
  );
}

/** The Sealed Dispatch envelope: photo, flame seal center, cap postmark baked in. Amount stamps on after a tap. */
function EnvelopePhoto({ amountLabel, request = false, className = "", token }: { amountLabel?: string | null; request?: boolean; className?: string; token?: ClaimToken }) {
  const stampLogo = token ? claimSplAsset(token)?.logoPath : null;
  return (
    <div className={`relative ${className}`} data-testid="claim-envelope-photo">
      <img
        src={CLAIM_ENVELOPE_DATA_URL}
        alt={request ? "Black envelope with a gold flame seal and a request stamp" : "Black envelope sealed with a gold flame wax seal"}
        className="w-full [mask-image:radial-gradient(ellipse_88%_88%_at_50%_50%,black_60%,transparent_98%)]"
        draggable={false}
      />
      {request ? (
        <span aria-hidden className="absolute top-[46%] left-1/2 -translate-x-1/2 -rotate-6 border-2 border-dashed border-[#e0b86a] bg-black/70 px-3 py-1 font-mono text-sm font-bold tracking-[0.28em] text-[#f3e3bd]">REQUEST</span>
      ) : null}
      {amountLabel ? (
        <span
          aria-hidden
          className="absolute bottom-[13%] left-[6%] -rotate-6 border border-dashed border-[#e0b86a]/80 bg-black/55 px-2.5 py-1.5 font-mono text-xs font-bold tracking-widest text-[#f3e3bd]"
        >
          {amountLabel}
        </span>
      ) : null}
      {stampLogo ? (
        <span
          aria-hidden
          data-testid="claim-coin-stamp"
          className="absolute top-[10%] right-[7%] flex rotate-6 items-center gap-1.5 border border-dashed border-[#e0b86a]/80 bg-black/55 px-2 py-1.5 font-mono text-xs font-bold tracking-widest text-[#f3e3bd]"
        >
          <img src={stampLogo} alt="" className="size-5 rounded-full" draggable={false} />
          {token}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The Sealed Dispatch first screen: photo envelope on a warm charcoal stage,
 * serif headline, no cards. Sender is mainnet beta only.
 */
function ClaimHero({ token, amountLabel }: { token: ClaimToken; amountLabel: string | null }) {
  return (
    <section className="pt-2" data-testid="claim-hero">
      <p className="text-center font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">SolPortal Dispatch</p>
      <h2 style={SERIF} className="mt-2 text-center text-[34px] leading-[1.08] font-normal text-balance text-[#f3ead8]">
        Seal <em className="text-[#e0b86a]">{token}</em> in a link.
      </h2>
      <p className="mx-auto mt-2 max-w-72 text-center text-sm text-pretty text-muted">
        DM it to one person. Anyone with the link can claim it.
      </p>
      <EnvelopePhoto amountLabel={amountLabel} token={token} className="mx-auto mt-1 w-full max-w-[248px]" />
    </section>
  );
}

/** Share the picture, not the link: a safe card with no link, amount or secret. */
async function sharePicture() {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const grad = ctx.createRadialGradient(540, 560, 120, 540, 675, 900);
  grad.addColorStop(0, "#1a1409");
  grad.addColorStop(1, "#000000");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1080, 1350);
  const img = new Image();
  img.src = CLAIM_ENVELOPE_DATA_URL;
  await img.decode().catch(() => undefined);
  if (img.naturalWidth) ctx.drawImage(img, 40, 330, 1000, 1022);
  ctx.textAlign = "center";
  ctx.fillStyle = "#f3ead8";
  ctx.font = "92px Georgia, serif";
  ctx.fillText("Send SOL by DM.", 540, 170);
  ctx.fillStyle = "#e0b86a";
  ctx.font = "44px Georgia, serif";
  ctx.fillText("Seal it. DM it. They pull the thread.", 540, 248);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return;
  const file = new File([blob], "solportal-claim-links.png", { type: "image/png" });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => undefined);
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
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
  /** BONK/PUMP two-source quotes this review used; signing re-fetches fresh ones. */
  coinQuotes: [PriceQuote | null, PriceQuote | null];
  /** Validated @handle snapshot, or null. A label only — never a recipient lock. */
  handle: string | null;
};

/** url lives only for the Copy tap. It is never rendered anywhere on the sealed ready card. */
type Made = { url: string; backupCode: string; amount: string; token: ClaimToken; handle: string | null; contactName: string | null; network: ClaimNetwork; signature: string; record: ClaimLinkRecord; fragment: string };


/** Search X name: live suggestions (house account), shared by Send + Request.
 * Debounced, abort-stale, silent on failure — typed handles always work. */
function XHandleSearchField({ id, label, value, onChange, placeholder, invalid, plaque = false }: {
  id: string; label: string; value: string; onChange: (v: string) => void; placeholder: string; invalid?: boolean;
  /** Designer 4 seal-form plaque: silver/black X row, wording unchanged. */
  plaque?: boolean;
}) {
  const [liveUsers, setLiveUsers] = useState<XUserSuggestion[]>([]);
  const picked = useRef<string | null>(null);
  useEffect(() => {
    const q = normalizeXSearchQuery(value);
    if (!q || picked.current === value) { setLiveUsers([]); return; }
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch("/api/x/user-search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: q }),
        signal: ctl.signal,
      })
        .then((r) => (r.ok ? r.json() : { users: [] }))
        .then((body: { users?: XUserSuggestion[] }) => setLiveUsers(Array.isArray(body.users) ? body.users : []))
        .catch(() => { /* aborted or offline: keep whatever is shown */ });
    }, 600);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [value]);
  return (
    <>
      {plaque ? (
        <label className="block" htmlFor={id}>
          <span className="flex items-center gap-2 text-[15px] font-semibold text-[#f3ead8]"><span aria-hidden className="h-4 w-[3px] rounded bg-[#c9ccd4]" />{label.split(" (")[0]}</span>
          <span className="mt-0.5 block pl-[11px] text-xs text-muted">({label.split(" (").slice(1).join(" (")}</span>
        </label>
      ) : (
        <label className="mt-3 block text-xs text-muted" htmlFor={id}>{label}</label>
      )}
      <div className={plaque ? "relative mt-2" : undefined}>
        {plaque ? (
          <span aria-hidden className="absolute top-1/2 left-2 grid size-8 -translate-y-1/2 place-items-center rounded-lg border border-[#c9ccd4]/40 bg-black/60 text-sm font-bold text-[#e8eaef]">X</span>
        ) : null}
        <input id={id} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => { const parsed = parseXHandle(value); if (parsed.kind === "ok") onChange(parsed.handle); }}
          placeholder={placeholder} aria-invalid={invalid}
          className={plaque
            ? "h-12 w-full rounded-control border border-[#c9ccd4]/35 bg-[linear-gradient(180deg,#14161c,#0a0b0f)] pr-10 pl-12 text-base text-[#e8eaef] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] outline-none placeholder:text-[#8b8f9a] focus:border-[#c9ccd4]/70"
            : `${engravedInsetTray} mt-1 h-11 w-full px-3`} />
        {plaque ? <Search aria-hidden className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-[#9aa0ad]" /> : null}
      </div>
      {liveUsers.length ? (
        <ul className="mt-2 overflow-hidden rounded-control border border-line/70" aria-label="X suggestions">
          {liveUsers.map((u) => (
            <li key={u.handle}>
              <button type="button"
                onClick={() => { picked.current = u.handle; onChange(u.handle); setLiveUsers([]); }}
                className="flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left active:bg-surface-2">
                {privateImageSrc(u.avatar) ? (
                  <img src={privateImageSrc(u.avatar)!} referrerPolicy="no-referrer" alt="" width={32} height={32} className="size-8 shrink-0 rounded-full" loading="lazy" />
                ) : (
                  <span className="grid size-8 shrink-0 place-items-center rounded-full border border-[#e0b86a]/50 text-sm text-[#f3e3bd]">@</span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-[#f3e3bd]">
                    {u.handle}{u.verified ? <span className="text-sky-400"> ✓</span> : ""}
                  </span>
                  <span className="block truncate text-xs text-muted">
                    {u.name}{formatFollowers(u.followers) ? ` · ${formatFollowers(u.followers)}` : ""}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** Payer receipt card: public facts only, copy/download as plain text. Separate tap from any claim link. */
function ReceiptCard({ receipt, copy, sealNote = false }: {
  receipt: RequestReceipt;
  copy: (text: string, label: string, done?: string) => Promise<boolean>;
  sealNote?: boolean;
}) {
  const text = formatReceiptText(receiptTextFields(receipt));
  return (
    <div className="mt-4 rounded-control border border-[#e0b86a]/50 p-4 text-left" data-testid="request-receipt">
      <p className="font-mono text-[11px] tracking-[0.22em] text-[#e0b86a] uppercase">Request receipt</p>
      <p className="mt-2 text-sm text-pretty text-muted">
        {receipt.reference
          ? <>Reference <span className="font-mono text-[#f3e3bd]">{shortRequestReference(receipt.reference)}</span> · {receipt.amount} {receipt.asset} · {receipt.status}</>
          : <>No reference — old request link · {receipt.amount} {receipt.asset} · {receipt.status}</>}
      </p>
      {receipt.tx ? (
        <a href={receipt.chain === "ethereum" ? `https://etherscan.io/tx/${receipt.tx}` : receipt.chain === "bnb-chain" ? `https://bscscan.com/tx/${receipt.tx}` : explorer("mainnet", receipt.tx)} target="_blank" rel="noreferrer" className="mt-1 block text-sm text-accent underline">View the transaction</a>
      ) : null}
      <p className="mt-2 text-xs text-pretty text-muted">
        Saved on this device only. {sealNote ? "DM this receipt with the sealed claim link, never instead of it. " : ""}
        It pairs this payment with the request — check the transaction before trusting it.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button type="button" className={`${stampedPrimary} !w-auto px-2 !text-sm whitespace-nowrap`} onClick={() => void copy(text, "Your request receipt", "Receipt copied")}>
          <Copy className="mr-2 size-4" aria-hidden /> Copy receipt
        </button>
        <button type="button" className={`${stampedPrimary} !w-auto px-2 !text-sm whitespace-nowrap !bg-none border border-[#e0b86a]/70 !text-[#f3e3bd]`}
          onClick={() => {
            const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
            const a = document.createElement("a");
            a.href = url; a.download = "solportal-request-receipt.txt";
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
          }}>
          Download .txt
        </button>
      </div>
    </div>
  );
}

function ClaimLinksSender({ initialChain }: { initialChain?: ClaimLinksChain }) {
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
  const [tab, setTab] = useState<"send" | "request">("send");
  const [requestFrom, setRequestFrom] = useState<ClaimRequest | null>(null);
  const [ethRequestFrom, setEthRequestFrom] = useState<EthClaimRequest | null>(null);
  const [ethRequestPreviewMismatch, setEthRequestPreviewMismatch] = useState(false);
  const [bnbRequestFrom, setBnbRequestFrom] = useState<BnbClaimRequest | null>(null);
  const [bnbRequestPreviewMismatch, setBnbRequestPreviewMismatch] = useState(false);
  const [btcRequestFrom, setBtcRequestFrom] = useState<BtcClaimRequest | null>(null);
  const [btcRequestPreviewMismatch, setBtcRequestPreviewMismatch] = useState(false);
  const [requestPreviewMismatch, setRequestPreviewMismatch] = useState(false);
  const [reqToken, setReqToken] = useState<ClaimToken>("SOL");
  const [reqAmount, setReqAmount] = useState("");
  const [reqHandle, setReqHandle] = useState("");
  const [reqNote, setReqNote] = useState("");
  const [reqNudge, setReqNudge] = useState(false);
  const [reqDirect, setReqDirect] = useState(false);
  const [reqAddress, setReqAddress] = useState("");
  const [directReview, setDirectReview] = useState<Awaited<ReturnType<Mainnet["prepareTransfer"]>> | null>(null);
  const [directPaid, setDirectPaid] = useState<string | null>(null);
  const [directAmbiguous, setDirectAmbiguous] = useState<string | null>(null);
  // Request references/receipts (device-only): minted outgoing requests and payer receipts.
  const [minted, setMinted] = useState<MintedRequest | null>(null);
  const [mintMsg, setMintMsg] = useState<string | null>(null);
  const [outgoing, setOutgoing] = useState<OutgoingRequest[]>([]);
  const [outgoingCorrupt, setOutgoingCorrupt] = useState(false);
  const [receipts, setReceipts] = useState<RequestReceipt[]>([]);
  const [receiptCorrupt, setReceiptCorrupt] = useState(false);
  const [activeReceipt, setActiveReceipt] = useState<RequestReceipt | null>(null);
  const [payAgainAck, setPayAgainAck] = useState(false);
  const [expiredAck, setExpiredAck] = useState(false);
  const [confirmDeleteReceipt, setConfirmDeleteReceipt] = useState(false);
  const [receiptWarn, setReceiptWarn] = useState<string | null>(null);
  const [pasteReceipt, setPasteReceipt] = useState("");
  const [matchResult, setMatchResult] = useState<ReceiptMatch | null>(null);
  const [matchTx, setMatchTx] = useState<string | null>(null);
  const [copyChecked, setCopyChecked] = useState<null | boolean>(null);
  // Coin-detail Send by link preselects its exact token (USDC/BONK/PUMP
  // door must not default to SOL); consumed once so a later plain
  // visit starts at SOL again.
  const claimLinkToken = useVela((state) => state.claimLinkToken);
  const clearClaimLinkToken = useVela((state) => state.clearClaimLinkToken);
  const [token, setToken] = useState<ClaimToken>(() => claimLinkToken === "USDC" ? "USDC" : claimLinkToken === "BONK" ? "BONK" : claimLinkToken === "PUMP" ? "PUMP" : "SOL");
  // chain=eth/bnb/btc deep link opens that tab; otherwise the coin-detail door token decides.
  const [claimChain, setClaimChain] = useState<ClaimLinksChain>(() => claimLinksInitialChain(initialChain === "ethereum" ? "eth" : initialChain === "bnb" ? "bnb" : initialChain === "btc" ? "btc" : undefined, claimLinkToken));
  useEffect(() => {
    if (claimLinkToken) clearClaimLinkToken();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [amount, setAmount] = useState("");
  const [custom, setCustom] = useState(false);
  // BONK/PUMP cap price: two-source quotes from /api/send-price (exact pinned
  // mint), kept per coin so one coin's quotes never price another's cap.
  // Fetched when a unit-ceiling coin is selected and refreshed while it stays
  // selected; review and signing each re-fetch, so a stale snapshot never signs.
  const [coinQuoteState, setCoinQuoteState] = useState<{ token: ClaimToken; quotes: [PriceQuote | null, PriceQuote | null] } | null>(null);
  const fetchCoinQuotes = useCallback(async (t: ClaimToken): Promise<[PriceQuote | null, PriceQuote | null]> => {
    try {
      const mint = claimMint(t, "mainnet");
      if (!mint) return [null, null];
      const res = await fetch(`/api/send-price?mint=${encodeURIComponent(mint)}`, { cache: "no-store" });
      if (!res.ok) return [null, null];
      return claimCoinQuotes(await res.json().catch(() => null));
    } catch {
      return [null, null];
    }
  }, []);
  const pricedToken = claimSplAsset(token)?.unitCeilingRaw != null ? token : claimSplAsset(reqToken)?.unitCeilingRaw != null ? reqToken : null;
  useEffect(() => {
    if (!pricedToken) return;
    let live = true;
    const load = () => { void fetchCoinQuotes(pricedToken).then((q) => { if (live) setCoinQuoteState({ token: pricedToken, quotes: q }); }); };
    load();
    const t = setInterval(load, 60_000);
    return () => { live = false; clearInterval(t); };
  }, [pricedToken, fetchCoinQuotes]);
  const coinQuotesFor = (t: ClaimToken): [PriceQuote | null, PriceQuote | null] =>
    coinQuoteState?.token === t ? coinQuoteState.quotes : [null, null];
  const [handle, setHandle] = useState("");
  const [recentHandles, setRecentHandles] = useState<string[]>([]);
  // Claim Link Contacts: optional name at seal, pending on this device only,
  // save prompt after a proved claim — never a silent save.
  const [contactName, setContactName] = useState("");
  const [pendingContacts, setPendingContacts] = useState<PendingContact[]>([]);
  const [contactsCorrupt, setContactsCorrupt] = useState(false);
  const [book, setBook] = useState<SavedAddress[]>([]);
  const [saveCards, setSaveCards] = useState<{ pending: PendingContact; address: string }[]>([]);
  const saveCardSeq = useRef<Record<string, number>>({});
  const loadContacts = useCallback(() => {
    const state = readClaimContacts(localStorage);
    setContactsCorrupt(state === "corrupt");
    setPendingContacts(state === "corrupt" ? [] : state.pending);
    setBook(readAddressBook(isSolanaAddress));
    return state === "corrupt" ? [] : state.pending;
  }, []);
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [devnetKp, setDevnetKp] = useState<Keypair | null>(null);
  const [links, setLinks] = useState<ClaimLinkRecord[]>([]);
  const [detail, setDetail] = useState<ClaimLinkRecord | null>(null);
  const [proof, setProof] = useState<
    | { kind: "loading" }
    | { kind: "ready"; funding: string | null; sweep: string | null }
    // Lookup failed but a stored signature is already proved on-device: show it, name the gap.
    | { kind: "partial"; funding: string | null; sweep: string | null }
    | { kind: "error" }
  >({ kind: "loading" });
  const detailSeq = useRef(0);
  // Id of the record whose detail sheet is open right now; async detail work checks
  // it (with detailSeq) before writing, so a late result cannot land in another sheet.
  const detailIdRef = useRef<string | null>(null);
  const [storeCorrupt, setStoreCorrupt] = useState(false);
  const [backupPass, setBackupPass] = useState("");
  const [backupPass2, setBackupPass2] = useState("");
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [showAdvancedBackup, setShowAdvancedBackup] = useState(false);
  const [expiryDays, setExpiryDays] = useState<number>(RECALL_DEFAULT_EXPIRY_DAYS);
  const [walletSaveMsg, setWalletSaveMsg] = useState<string | null>(null);
  const [restoreCode, setRestoreCode] = useState("");
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null);
  const [detailCode, setDetailCode] = useState<string | null>(null);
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
  /** Reads device-only outgoing requests + payer receipts; corrupt reads as corrupt, never empty. */
  const loadRequestRecords = useCallback((): { outgoing: OutgoingRequest[]; receipts: RequestReceipt[] } => {
    // A seal receipt left prepared/ambiguous by a closed tab reconciles
    // from its claim record's confirmed funding signature, on every load.
    const claimState = readClaimLinksState(localStorage);
    if (claimState.kind !== "corrupt") {
      try { reconcileSealReceipts(localStorage, claimState.records); } catch { /* corrupt receipt store reads as corrupt below */ }
    }
    const out = readOutgoingRequests(localStorage);
    setOutgoingCorrupt(out.kind === "corrupt");
    const outRecords = out.kind === "corrupt" ? [] : out.records;
    setOutgoing(outRecords);
    const rec = readRequestReceipts(localStorage);
    setReceiptCorrupt(rec.kind === "corrupt");
    const recRecords = rec.kind === "corrupt" ? [] : rec.records;
    setReceipts(recRecords);
    setActiveReceipt((prev) => (prev ? recRecords.find((r) => r.id === prev.id) ?? prev : prev));
    return { outgoing: outRecords, receipts: recRecords };
  }, []);
  // Another tab paying (or deleting) must re-arm this tab's guard: refresh
  // receipts/outgoing on storage events, focus, and becoming visible again.
  useEffect(() => {
    const refresh = () => { loadLinks(); loadRequestRecords(); loadContacts(); };
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === REQUEST_RECEIPTS_KEY || e.key === REQUEST_OUTGOING_KEY || e.key === CLAIM_LINKS_KEY) refresh();
    };
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadLinks, loadRequestRecords, loadContacts]);
  useEffect(() => onAddressBookChange(loadContacts), [loadContacts]);
  async function exportRecallBackup() {
    setBackupMsg(null);
    if (backupPass !== backupPass2) return setBackupMsg("Passphrases do not match. Nothing was exported.");
    void requestStoragePersist();
    try {
      const records = [];
      for (const r of links) { const { secret, ...rest } = r; records.push({ ...rest, fragment: await openSecret(secret, r.claimAddress) }); }
      const file = await encryptRecallBackup(records, backupPass);
      const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }));
      const a = document.createElement("a"); a.href = url; a.download = "solportal-claim-recall-backup.json"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
      setBackupPass(""); setBackupPass2(""); setBackupMsg(`Download started for ${records.length} link${records.length === 1 ? "" : "s"} — check the file exists. Snapshot only: export again after making new links. Keep file and passphrase separate and private; SolPortal cannot recover the passphrase.`);
    } catch (e) { setBackupMsg(e instanceof Error ? e.message : "Backup failed. Nothing was exported."); }
  }
  async function importRecallBackup(file: File) {
    setBackupMsg(null);
    try {
      assertClaimStoreWritable(localStorage);
      if (file.size > 1_000_000) throw new Error("That backup file is too large. Nothing was imported.");
      void requestStoragePersist();
      const records = await decryptRecallBackup(await file.text(), backupPass);
      const sealed = [];
      for (const r of records) {
        const { fragment, ...rest } = r;
        const rec = { ...rest, secret: await sealSecret(r.network, fragment, r.claimAddress) };
        if (!validClaimLink(rec)) throw new Error("That backup file could not be read. Nothing was imported.");
        sealed.push(rec);
      }
      const added = addClaimLinksBatch(localStorage, sealed);
      loadLinks(); setBackupPass(""); setBackupPass2("");
      setBackupMsg(added ? `Imported ${added} recall link${added === 1 ? "" : "s"} and re-sealed on this device.` : "Those links are already saved here. Nothing changed.");
    } catch (e) { setBackupMsg(e instanceof Error ? e.message : "Import failed. Nothing was imported."); }
  }


  useEffect(() => {
    let live = true;
    // Legacy only: an existing devnet wallet can still receive take-backs from saved devnet rows.
    void devnetLib().then((d) => {
      if (live) setDevnetKp(d.loadKeypair());
    });
    loadLinks();
    loadRequestRecords();
    loadContacts();
    if (window.location.hash === "#request") setTab("request");
    // Request hash beats the chain= deep link: a BTC request opens BTC
    // even on a chain=eth URL, and vice versa.
    const btcDecoded = decodeBtcClaimRequestHash(window.location.hash);
    if (btcDecoded.kind === "ok") {
      const preview = parseClaimRequestCard(new URLSearchParams({ v: "1", card: new URLSearchParams(window.location.search).get("card") ?? "" }));
      setBtcRequestPreviewMismatch(Boolean(preview && encodeClaimRequestCard(preview) !== encodeClaimRequestCard(btcClaimRequestCardFromRequest(btcDecoded.request))));
      setBtcRequestFrom(btcDecoded.request);
      setClaimChain("btc");
    } else if (btcDecoded.kind === "invalid") {
      setClaimChain("btc");
      setError("That BTC request link isn't valid. Nothing was filled in — check it with the person who sent it.");
    }
    const bnbDecoded = decodeBnbClaimRequestHash(window.location.hash);
    if (bnbDecoded.kind === "ok") {
      const preview = parseClaimRequestCard(new URLSearchParams({ v: "1", card: new URLSearchParams(window.location.search).get("card") ?? "" }));
      setBnbRequestPreviewMismatch(Boolean(preview && encodeClaimRequestCard(preview) !== encodeClaimRequestCard(bnbClaimRequestCardFromRequest(bnbDecoded.request))));
      setBnbRequestFrom(bnbDecoded.request);
      setClaimChain("bnb");
    } else if (bnbDecoded.kind === "invalid") {
      setClaimChain("bnb");
      setError("That BNB request link isn't valid. Nothing was filled in — check it with the person who sent it.");
    }
    const ethDecoded = decodeEthClaimRequestHash(window.location.hash);
    if (ethDecoded.kind === "ok") {
      const preview = parseClaimRequestCard(new URLSearchParams({ v: "1", card: new URLSearchParams(window.location.search).get("card") ?? "" }));
      setEthRequestPreviewMismatch(Boolean(preview && encodeClaimRequestCard(preview) !== encodeClaimRequestCard(ethClaimRequestCardFromRequest(ethDecoded.request))));
      setEthRequestFrom(ethDecoded.request);
      setClaimChain("ethereum");
    } else if (ethDecoded.kind === "invalid") {
      setClaimChain("ethereum");
      setError("That ETH request link isn't valid. Nothing was filled in — check it with the person who sent it.");
    }
    const decoded = window.location.hash === "#request" ? { kind: "none" as const } : decodeClaimRequestHash(window.location.hash);
    if (decoded.kind === "ok") {
      const preview = parseClaimRequestCard(new URLSearchParams({ v: "1", card: new URLSearchParams(window.location.search).get("card") ?? "" }));
      setRequestPreviewMismatch(Boolean(preview && encodeClaimRequestCard(preview) !== encodeClaimRequestCard(claimRequestCardFromRequest(decoded.request))));
      setRequestFrom(decoded.request);
      setClaimChain("solana");
      setToken(decoded.request.token);
      setAmount(decoded.request.amount);
      setCustom(true);
      if (decoded.request.handle) setHandle(decoded.request.handle);
    } else if (decoded.kind === "invalid") {
      setClaimChain("solana");
      setError("That request link isn't valid. Nothing was filled in — check it with the person who sent it.");
    }
    // Address-bar hygiene: the Solana/ETH/BNB/BTC request fragment (note,
    // address, reference) leaves the bar once decoded, same as claim
    // receivers. Invalid fragments scrub too: the prefix check runs
    // whether or not the request decoded.
    if (window.location.hash.startsWith("#request&") || window.location.hash.startsWith("#request-eth&") || window.location.hash.startsWith("#request-bnb&") || window.location.hash.startsWith("#request-btc&")) {
      try {
        window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      } catch {
        /* the page still works; the fragment stays in the address bar */
      }
    }
    try {
      setRecentHandles(parseRecentHandles(localStorage.getItem(CLAIM_RECENT_HANDLES_KEY)));
    } catch {
      /* recents are a convenience; a blocked store just shows none */
    }
    return () => {
      live = false;
    };
  }, [loadLinks, loadRequestRecords, loadContacts]);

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

  // Save-card detection: a named link that reads Claimed (empty, not taken
  // back) gets its sweep read once; the claimed-to address comes from that
  // transaction alone. Ambiguous or sender-address sweeps show no card.
  const pendingById = useMemo(() => new Map(pendingContacts.map((pc) => [pc.recordId, pc])), [pendingContacts]);
  useEffect(() => {
    for (const pc of pendingContacts) {
      const r = links.find((l) => l.id === pc.recordId);
      if (!r || r.takenBack || r.network !== "mainnet" || status[r.id]?.kind !== "empty") continue;
      if (saveCards.some((c) => c.pending.recordId === pc.recordId)) continue;
      const seq = (saveCardSeq.current[pc.recordId] ?? 0) + 1;
      saveCardSeq.current[pc.recordId] = seq;
      void (async () => {
        try {
          const conn = await connFor(r.network);
          const sigs = await conn.getSignaturesForAddress(new PublicKey(r.claimAddress), { limit: 10 }, "confirmed");
          for (const info of [...sigs].reverse()) {
            if (info.err) continue;
            const landed = await conn.getTransaction(info.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
            if (!landed?.meta || landed.meta.err) continue;
            const message = landed.transaction.message;
            const keys = [
              ...message.staticAccountKeys.map((k) => k.toBase58()),
              ...(landed.meta.loadedAddresses?.writable.map((k) => k.toBase58()) ?? []),
              ...(landed.meta.loadedAddresses?.readonly.map((k) => k.toBase58()) ?? []),
            ];
            const at = keys.indexOf(r.claimAddress);
            if (at < 0 || at >= message.header.numRequiredSignatures) continue;
            if ((landed.meta.postBalances[at] ?? 0) !== 0) continue;
            const to = claimedToFromSweep({
              keys,
              preLamports: landed.meta.preBalances,
              postLamports: landed.meta.postBalances,
              tokenPre: (landed.meta.preTokenBalances ?? []).map((b) => ({ accountIndex: b.accountIndex, mint: b.mint, owner: b.owner, amountRaw: b.uiTokenAmount.amount })),
              tokenPost: (landed.meta.postTokenBalances ?? []).map((b) => ({ accountIndex: b.accountIndex, mint: b.mint, owner: b.owner, amountRaw: b.uiTokenAmount.amount })),
            }, r.claimAddress, claimMint(r.token, r.network));
            if (saveCardSeq.current[pc.recordId] !== seq) return;
            // Claimed back to the sender's own wallet is a take-back in
            // effect: no contact earned, settle quietly.
            const own = new Set([vault?.address, external?.address].filter(Boolean));
            if (!to || own.has(to)) { settlePendingContact(localStorage, pc.recordId); loadContacts(); return; }
            setSaveCards((prev) => prev.some((c) => c.pending.recordId === pc.recordId) ? prev : [...prev, { pending: pc, address: to }]);
            return;
          }
        } catch { /* no card on a failed read; next status refresh retries */ }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingContacts, links, status]);

  function answerSaveCard(card: { pending: PendingContact; address: string }, action: "save" | "replace" | "not-them") {
    if (action === "save" || action === "replace") {
      if (action === "replace") {
        const decision = contactSaveDecision(book, card.pending.name, card.address);
        if (decision.kind === "conflict") removeFromAddressBook(decision.existing.address, isSolanaAddress);
      }
      saveToAddressBook(card.address, card.pending.name, isSolanaAddress);
      setToast(`${card.pending.name} saved to Claim Link Contacts`);
    }
    settlePendingContact(localStorage, card.pending.recordId);
    setSaveCards((prev) => prev.filter((c) => c.pending.recordId !== card.pending.recordId));
    loadContacts();
  }

  const amountRaw = useMemo(() => parseAmountRaw(amount, tokenDecimals(token)), [amount, token]);
  const limit = checkClaimAmount({ network, token, amountRaw, solPriceUsd: solPrice, mainnetEnabled: mainnetOn, coinQuotes: coinQuotesFor(token) });
  const sender = keypair?.publicKey.toBase58() ?? external?.address ?? null;
  const handleParsed = parseXHandle(handle);
  const handleInvalid = handleParsed.kind === "invalid";
  const handleSuggestions = recentHandleSuggestions(recentHandles, handle);

  function reset() {
    setReview(null);
    setError(null);
    setActiveReceipt(null);
  }

  // Payer guards for the opened Solana request. The already-paid guard is
  // this-device only: another device or payer can still pay, and the copy
  // must never claim the request is single-use.
  const requestIsExpired = requestFrom ? requestExpired(requestFrom.expiresAt, Date.now()) : false;
  // Own receipt exempts the guard only while its attempt is in flight; when
  // the attempt ends the guard re-arms (Back / Make another / reload).
  const attemptInFlight = busy === "send" || busy === "direct-send";
  const { payerReceipts, alreadyPaidGuard, expiredGuard, doorsBlocked } = requestDoorGuard({
    receipts, reference: requestFrom?.reference ?? null, expired: requestIsExpired,
    payAgainAck, expiredAck, attemptInFlight, attemptReceiptId: activeReceipt?.id ?? null,
  });
  const oldWarnReceipt = requestFrom && !requestFrom.reference
    ? receipts.find((r) => r.status !== "failed-known" && r.fingerprint === oldRequestFingerprint({
        asset: requestFrom.token, amount: requestFrom.amount, address: requestFrom.address,
        handle: requestFrom.handle, note: requestFrom.note,
      })) ?? null
    : null;

  /**
   * Saves the prepared receipt BEFORE broadcast. A referenced payment whose
   * receipt cannot be saved refuses here, before any signing; an old
   * no-reference link warns and may proceed (compatibility).
   */
  function prepareReceipt(fields: {
    mode: "direct" | "seal"; from: string | null; to: string | null;
    envelope: string | null; claimRecordId: string | null;
  }): RequestReceipt | null {
    if (!requestFrom) return null;
    try {
      const now = Date.now();
      const rec: RequestReceipt = {
        v: 1, id: newReceiptId(), reference: requestFrom.reference, chain: "solana",
        asset: requestFrom.token, amount: requestFrom.amount, mode: fields.mode,
        from: fields.from, to: fields.to, envelope: fields.envelope,
        claimRecordId: fields.claimRecordId, tx: null, status: "prepared",
        fingerprint: requestFrom.reference ? null : oldRequestFingerprint({
          asset: requestFrom.token, amount: requestFrom.amount, address: requestFrom.address,
          handle: requestFrom.handle, note: requestFrom.note,
        }),
        createdAt: now, updatedAt: now,
      };
      addPreparedReceipt(localStorage, rec, { allowSecond: payAgainAck });
      // Acknowledgements authorize exactly one payment: consumed here, so
      // the guard re-arms when this attempt ends.
      setPayAgainAck(false);
      setExpiredAck(false);
      setConfirmDeleteReceipt(false);
      setActiveReceipt(rec);
      loadRequestRecords();
      return rec;
    } catch (e) {
      if (requestFrom.reference) {
        throw new Error("Your receipt for this request could not be saved on this device, so nothing was sent. " +
          (e instanceof Error ? e.message : ""));
      }
      setReceiptWarn("This old request link has no reference and its receipt could not be saved on this device. The payment can still go ahead — keep the transaction link yourself.");
      return null;
    }
  }

  /** Receipt status moves only on existing evidence; a failed update is named, never hidden. */
  function moveReceipt(rec: RequestReceipt | null, status: ReceiptStatus, tx?: string): void {
    if (!rec) return;
    try {
      const updated = updateReceiptStatus(localStorage, rec.id, status, { tx });
      if (updated) setActiveReceipt(updated);
      loadRequestRecords();
    } catch {
      setReceiptWarn("The payment evidence stands, but its receipt on this device could not be updated. Keep the transaction link yourself.");
    }
  }

  async function startReview() {
    if (!limit.ok || !amountRaw || !sender || handleInvalid) return;
    if (requestFrom && doorsBlocked) return setError("Check the request warning above first. Nothing was sent.");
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
      // Snapshot the first-touch partner ref at Review; the plan carries the split
      // (or none) from here and signing never re-reads it.
      const plan = fundPlan({ network, token, from: sender, claimAddress, amountRaw, partnerRef: readPartnerRef()?.code ?? null });
      const conn = await connFor(network);
      // BONK/PUMP cap price is re-fetched fresh for this review; stale/
      // divergent/missing quotes refuse in the guard below, never a guessed cap.
      const coinQuotes = claimSplAsset(token)?.unitCeilingRaw != null ? await fetchCoinQuotes(token) : coinQuotesFor(token);
      if (claimSplAsset(token)?.unitCeilingRaw != null) setCoinQuoteState({ token, quotes: coinQuotes });
      // Seal-time mint-state recheck: the pinned mint must still be exactly
      // the descriptor (program, decimals, shape/extensions; no live freeze).
      const mintAddress = claimMint(token, network);
      if (mintAddress) {
        const mintInfo = await conn.getAccountInfo(new PublicKey(mintAddress), "confirmed");
        if (!mintInfo) throw new Error(`This coin's mint couldn't be read, so ${token} claim links are paused for it. Nothing was sent.`);
        const mintState = checkClaimMintState(token, network, mintInfo.owner.toBase58(), mintInfo.data);
        if (!mintState.ok) throw new Error(mintState.reason);
      }
      const m = await loadMainnet();
      const units = token === "SOL" ? 12_000 : plan.partner ? 120_000 : 90_000;
      const priority: Priority = { units, microLamports: pickPriorityMicroLamports(await m.recentPriorityFees([sender, claimAddress]), units) };
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const tx = buildFundTx(plan, priority, blockhash, lastValidBlockHeight);
      checkFundInstructions(tx.instructions, plan, solPriceUsd, mainnetOn, undefined, { quotes: coinQuotes });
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
      setReview({ plan, seed, priority, feeLamports, sim, solPriceUsd, priceUpdatedAt, coinQuotes, handle: handleParsed.kind === "ok" ? handleParsed.handle : null });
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
    let receiptRec: RequestReceipt | null = null;
    // Structural stage, never error text: failed-known requires proof the
    // payment was never broadcast (see receiptFailureStatus).
    let stage: ReceiptAttemptStage = "pre-broadcast";
    let signedSig: string | null = null;
    let sentSig: string | null = null;
    const onSent = (sig: string) => { sentSig = sig; stage = "sent"; moveReceipt(receiptRec, "broadcast", sig); };
    try {
      if (requestFrom && doorsBlocked) throw new Error("Check the request warning first — go Back to see it and confirm there. Nothing was sent.");
      // A seal that does not match the request can never become its receipt:
      // referenced requests refuse before broadcast; old links warn and seal
      // without a receipt rather than pairing the wrong amount.
      const requestMismatch = requestFrom !== null &&
        (plan.token !== requestFrom.token || plan.amountRaw !== parseAmountRaw(requestFrom.amount, tokenDecimals(requestFrom.token)));
      if (requestMismatch && requestFrom?.reference)
        throw new Error(`This seal does not match the request (${requestFrom.amount} ${requestFrom.token}), so nothing was sent. Seal the requested amount, or make your own link from Send.`);
      if (requestMismatch)
        setReceiptWarn("This seal does not match the old request link, so no receipt will pair them. The sealed link still works on its own.");
      assertClaimStoreWritable(localStorage);
      assertClaimNetworkAllowed(plan.network, mainnetOn);
      // A review priced on an old snapshot never signs: fresh review, or nothing.
      if (plan.token === "USDC" && !capPriceFresh(review.priceUpdatedAt))
        throw new Error("The SOL price behind this review is too old. Nothing was sent — go back and review again.");
      // BONK/PUMP signing re-fetches the two-source cap price and re-checks
      // the pinned mint state; the exact guard below refuses stale/divergent
      // quotes, an over-cap total debit, or a changed mint.
      const coinQuotes = claimSplAsset(plan.token)?.unitCeilingRaw != null ? await fetchCoinQuotes(plan.token) : review.coinQuotes;
      if (claimSplAsset(plan.token)?.unitCeilingRaw != null) setCoinQuoteState({ token: plan.token, quotes: coinQuotes });
      const mintAddress = claimMint(plan.token, plan.network);
      if (mintAddress) {
        const mintConn = await connFor(plan.network);
        const mintInfo = await mintConn.getAccountInfo(new PublicKey(mintAddress), "confirmed");
        if (!mintInfo) throw new Error(`This coin's mint couldn't be read, so ${plan.token} claim links are paused for it. Nothing was sent.`);
        const mintState = checkClaimMintState(plan.token, plan.network, mintInfo.owner.toBase58(), mintInfo.data);
        if (!mintState.ok) throw new Error(mintState.reason);
      }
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
        handle: review.handle,
        note: null,
        createdAt: Date.now(),
        expiresAt: Date.now() + expiryDays * 86_400_000,
        claimAddress: plan.claimAddress,
        ref,
        takenBack: false,
        funding: "pending",
        secret: await sealSecret(plan.network, fragment, plan.claimAddress),
      };
      // Prepared receipt BEFORE the claim record: a referenced refusal here
      // leaves no orphan claim record, and the receipt is saved before any
      // funding broadcast. Public envelope + claim record id only, never
      // the claim link or secret.
      if (requestFrom && !requestMismatch) {
        receiptRec = prepareReceipt({ mode: "seal", from: plan.from, to: null, envelope: plan.claimAddress, claimRecordId: rec.id });
      }
      addClaimLink(localStorage, rec);
      loadLinks();
      const pendingName = cleanContactName(contactName);
      if (pendingName && !requestFrom) {
        addPendingContact(localStorage, { recordId: rec.id, name: pendingName, chain: "solana", createdAt: Date.now() });
        loadContacts();
      }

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
          stage = "signing-only";
          const signed = await signer.signTransaction(wire);
          const verified = verifyExternalFundSigned(signed, plan, review.solPriceUsd, blockhash, mainnetOn, undefined, { quotes: coinQuotes });
          // Capture the signature as soon as it exists, before broadcast.
          signedSig = base58Encode(verified.signatures[0]!);
          moveReceipt(receiptRec, "prepared", signedSig);
          stage = "broadcast-unknown";
          signature = await m.landSigned(verified.serialize(), lastValidBlockHeight, onSent);
        } else if (signer.signAndSend) {
          stage = "broadcast-unknown";
          const raw = await signer.signAndSend(wire);
          sentSig = base58Encode(raw);
          stage = "sent";
          moveReceipt(receiptRec, "broadcast", sentSig);
          signature = await m.awaitWalletSent(sentSig, lastValidBlockHeight, onSent);
          // Acceptance gate: the confirmed tx itself must match review exactly, fee leg included.
          let landed = null;
          for (let i = 0; i < 8 && !landed; i++) {
            landed = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
            if (!landed) await new Promise((r) => setTimeout(r, 1500));
          }
          if (!landed || landed.meta?.err) throw new Error("Funding couldn't be verified yet. Your saved link is kept below — check its status before sending it.");
          verifyFundedTxMessage(landed.transaction.message, plan, review.solPriceUsd, mainnetOn, undefined, { quotes: coinQuotes });
          const holdings = await readClaimHoldings(conn, plan.network, plan.claimAddress, mainnetOn);
          if (!externalFunded(holdings, plan)) throw new Error("Funding couldn't be verified yet. Your saved link is kept below — check its status before sending it.");
        } else throw new Error("This wallet can't sign Solana transactions here. Nothing was sent.");
      } else if (keypair) {
        const vtx = new VersionedTransaction(tx.compileMessage());
        stage = "broadcast-unknown";
        signature = await m.signAndSendVersioned(vtx, lastValidBlockHeight, (v) => checkFundInstructions(TransactionMessage.decompile(v.message).instructions, plan, review.solPriceUsd, mainnetOn, undefined, { quotes: coinQuotes }), onSent);
      } else throw new Error("Unlock or connect a wallet first. Nothing was sent.");
      // Only a confirmed funding marks the record confirmed; a send error above stays pending,
      // because landing can be ambiguous. A failed mark never hides the link just made.
      try {
        markFundingConfirmed(localStorage, rec.id, signature);
      } catch {
        /* the record stays pending; its row re-reads the chain */
      }
      moveReceipt(receiptRec, "confirmed", signature);
      // Partner stats only: the server verifies the split on-chain. Never blocks the link.
      void postClaimFeeStats(plan, signature);
      if (rec.handle) {
        const next = addRecentHandle(recentHandles, rec.handle);
        setRecentHandles(next);
        try {
          localStorage.setItem(CLAIM_RECENT_HANDLES_KEY, JSON.stringify(next));
        } catch {
          /* device-only convenience; failing to remember never blocks the link */
        }
      }
      setWalletSaveMsg(null);
      setMade({ url: buildClaimUrl(fragment, ref, undefined, referralsOn), backupCode: encodeClaimBackupCode({ network: plan.network, seed, claimAddress: plan.claimAddress }), amount: rec.amount, token: plan.token, handle: rec.handle, contactName: cleanContactName(contactName), network: plan.network, signature, record: { ...rec, funding: "confirmed", fundingSignature: signature }, fragment });
      setReview(null);
      setAmount("");
      setHandle("");
      setContactName("");
      void refreshStatus(loadLinks());
    } catch (e) {
      // Failed-known only on structural proof of non-broadcast; a send that
      // may have landed stays ambiguous with its signature captured.
      if (receiptRec) {
        const failure = receiptFailureStatus(stage, sentSig ?? signedSig);
        moveReceipt(receiptRec, failure.status, failure.tx);
      }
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


  /** Signs a recall message with the SolPortal keypair, or the connected wallet's signMessage. */
  async function signRecallMessage(message: string): Promise<Uint8Array> {
    const bytes = new TextEncoder().encode(message);
    if (keypair) return ed25519.sign(bytes, keypair.secretKey.slice(0, 32));
    const feature = external?.wallet.features["solana:signMessage"] as
      | { signMessage: (input: { account: unknown; message: Uint8Array }) => Promise<readonly { signature: Uint8Array }[]> }
      | undefined;
    const account = external?.wallet.accounts.find((a) => a.address === external.address);
    if (!feature || !account) throw new Error("This wallet can't sign messages here. Save your take-back code instead.");
    const [signed] = await feature.signMessage({ account, message: bytes });
    if (!signed || signed.signature.length !== 64) throw new Error("That wallet signature could not be used. Nothing was saved or restored.");
    return signed.signature;
  }

  async function recallApi(action: "save" | "list", entry?: unknown): Promise<{ entries?: unknown[] }> {
    if (!sender) throw new Error("Unlock or connect the wallet that made the link first.");
    const issuedAt = Date.now();
    const signature = await signRecallMessage(recallAuthMessage(sender, action, issuedAt));
    const res = await fetch("/api/claim-recall", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sender, action, issuedAt, signature: recallB64(signature), ...(entry ? { entry } : {}) }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; entries?: unknown[] };
    if (!res.ok) throw new Error(body.error ?? "Wallet restore is not available right now. Save your take-back code instead.");
    return body;
  }

  /** Obvious at creation: save an encrypted take-back copy only this wallet can unlock. */
  async function saveMadeToWallet() {
    if (!made || !sender) return;
    setBusy("wallet-save"); setWalletSaveMsg(null);
    try {
      const { secret: _secret, ...record } = made.record;
      const keySignature = await signRecallMessage(recallKeyMessage(sender));
      const entry = await encryptRecallEntry(sender, record, made.fragment, keySignature);
      await recallApi("save", entry);
      setWalletSaveMsg("Saved to your wallet. On a new phone, unlock this same wallet and tap Restore with my wallet. SolPortal only holds the encrypted copy — it cannot open it.");
    } catch (e) {
      setWalletSaveMsg(e instanceof Error ? e.message : "That save failed. Save your take-back code instead.");
    } finally { setBusy(null); }
  }

  /** Wallet-signed restore: same wallet on a new phone re-derives the key locally. */
  async function restoreWithWallet() {
    setRestoreMsg(null);
    try {
      assertClaimStoreWritable(localStorage);
      if (!sender) return setRestoreMsg("Unlock or connect the wallet that made your links first.");
      const { entries } = await recallApi("list");
      const valid = (entries ?? []).filter(validRecallEntry).filter((e) => e.network !== "ethereum" && e.network !== "bnb-chain" && e.network !== "bitcoin");
      if (!valid.length) return setRestoreMsg("No saved take-back copies for this wallet yet. Links saved with Save to my wallet will show here.");
      const keySignature = await signRecallMessage(recallKeyMessage(sender));
      const sealed: ClaimLinkRecord[] = [];
      for (const entry of valid) {
        const payload = await decryptRecallEntry(sender, entry, keySignature);
        const { fragment, ...rest } = payload;
        const rec = { ...rest, secret: await sealSecret(payload.network, fragment, payload.claimAddress) };
        if (!validClaimLink(rec)) throw new Error("A saved take-back copy could not be read. Nothing was restored.");
        sealed.push(rec);
      }
      const added = addClaimLinksBatch(localStorage, sealed);
      loadLinks();
      setRestoreMsg(added ? `Take-back restored for ${added} link${added === 1 ? "" : "s"} and re-sealed on this device.` : "Those links are already saved here. Nothing changed.");
    } catch (e) {
      setRestoreMsg(e instanceof Error ? e.message : "Restore failed. Nothing was restored.");
    }
  }

  /**
   * Restore take-back from a per-claim backup code: parse strictly, re-seal locally
   * (SolPortal seal, or device seal for an outside-wallet sender; mainnet never plain),
   * and batch-add so a duplicate restore changes nothing. The code itself is never
   * logged or sent anywhere, and leaves the input once it has done its job.
   */
  async function restoreBackupCode() {
    setRestoreMsg(null);
    try {
      assertClaimStoreWritable(localStorage);
      if (isEthClaimBackupCodeText(restoreCode)) {
        setRestoreCode("");
        return setRestoreMsg("That's an Ethereum take-back code — use the Ethereum tab above. Nothing was restored.");
      }
      if (isBnbClaimBackupCodeText(restoreCode)) {
        setRestoreCode("");
        return setRestoreMsg("That's a BNB take-back code — use the BNB tab above. Nothing was restored.");
      }
      if (isBtcClaimBackupCodeText(restoreCode)) {
        setRestoreCode("");
        return setRestoreMsg("That's a BTC take-back code — use the BTC tab above. Nothing was restored.");
      }
      const parsed = parseClaimBackupCode(restoreCode);
      if (!parsed) return setRestoreMsg("That code could not be read. Check every group and try again. Nothing was restored.");
      if (!claimNetworkAllowedHere(parsed.network)) return setRestoreMsg(CLAIM_DEVNET_ONLY_MESSAGE);
      if (links.some((r) => r.id === parsed.claimAddress)) {
        setRestoreCode("");
        return setRestoreMsg("That link is already saved here. Nothing changed.");
      }
      void requestStoragePersist();
      const fragment = encodeClaimFragment({ network: parsed.network, seed: parsed.seed }, mainnetOn);
      const rec = restoredClaimRecord(parsed, await sealSecret(parsed.network, fragment, parsed.claimAddress), Date.now());
      if (!validClaimLink(rec)) throw new Error("That code could not be restored safely. Nothing was restored.");
      const added = addClaimLinksBatch(localStorage, [rec]);
      setRestoreCode("");
      void refreshStatus(loadLinks());
      setRestoreMsg(added ? "Take-back restored for that link. It is saved sealed on this browser — find it in your dispatches above." : "That link is already saved here. Nothing changed.");
    } catch (e) {
      setRestoreMsg(e instanceof Error ? e.message : "Restore failed. Nothing was restored.");
    }
  }

  /** Closing the sheet invalidates any in-flight detail work and drops the shown code. */
  function closeDetail() {
    detailSeq.current++;
    detailIdRef.current = null;
    setDetail(null);
    setDetailCode(null);
  }

  /** Re-show a saved link's take-back code, only from the explicit detail-sheet tap. */
  async function showDetailCode(r: ClaimLinkRecord) {
    // Capture sheet identity before the await: if the user closes this sheet and
    // opens another record before openSecret resolves, this bearer code must not
    // render in that other sheet.
    const seq = detailSeq.current;
    const id = r.id;
    try {
      const code = claimBackupCodeFromFragment(await openSecret(r.secret, r.claimAddress), r.claimAddress);
      if (detailSeq.current !== seq || detailIdRef.current !== id) return;
      if (!code) throw new Error("This saved link is damaged.");
      setDetailCode(code);
    } catch (e) {
      if (detailSeq.current !== seq || detailIdRef.current !== id) return;
      setToast(await mainnetErrText(e));
    }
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
      markTakenBack(localStorage, r.id, sig);
      dropPendingContact(localStorage, r.id);
      loadLinks();
      loadContacts();
      setToast("Taken back to your wallet");
      void sig;
    } catch (e) {
      setToast(await mainnetErrText(e));
    } finally {
      setBusy(null);
    }
  }

  /**
   * Detail sheet proof: saved signatures first; older records look the claim account's
   * transactions up on-chain (public address only, secret never leaves the device) and
   * classify them in claim-proof.ts before anything is labelled funding or claim.
   */
  async function openDetail(r: ClaimLinkRecord) {
    const seq = ++detailSeq.current;
    detailIdRef.current = r.id;
    setDetailCode(null);
    setDetail(r);
    const stored = { funding: r.fundingSignature ?? null, sweep: r.sweepSignature ?? null };
    const swept = r.takenBack || status[r.id]?.kind === "empty" || !status[r.id] || status[r.id]?.kind === "checking" || status[r.id]?.kind === "error";
    if (stored.funding && (stored.sweep || !swept)) {
      setProof({ kind: "ready", ...stored });
      return;
    }
    setProof({ kind: "loading" });
    try {
      const conn = await connFor(r.network);
      const sigs = await conn.getSignaturesForAddress(new PublicKey(r.claimAddress), { limit: 10 }, "confirmed");
      const oldestFirst = [...sigs].reverse();
      const txs: ClaimAccountTx[] = await Promise.all(
        oldestFirst.map(async (info) => {
          const base: ClaimAccountTx = { signature: info.signature, failed: info.err != null, claimSigned: false, preLamports: null, postLamports: null };
          if (base.failed) return base;
          // A null/error read is unknown, never "failed": retry once, then fail the whole
          // lookup honestly instead of letting a later dust tx take the funding label.
          let landed = await conn.getTransaction(info.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
          if (!landed?.meta) landed = await conn.getTransaction(info.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
          if (!landed?.meta) throw new Error("transaction lookup failed");
          const message = landed.transaction.message;
          const keys = [
            ...message.staticAccountKeys.map((k) => k.toBase58()),
            ...(landed.meta.loadedAddresses?.writable.map((k) => k.toBase58()) ?? []),
            ...(landed.meta.loadedAddresses?.readonly.map((k) => k.toBase58()) ?? []),
          ];
          const at = keys.indexOf(r.claimAddress);
          if (at < 0) return { ...base, failed: true };
          return {
            ...base,
            failed: landed.meta.err != null,
            claimSigned: at < message.header.numRequiredSignatures,
            preLamports: landed.meta.preBalances[at] ?? null,
            postLamports: landed.meta.postBalances[at] ?? null,
          };
        }),
      );
      if (detailSeq.current !== seq) return;
      const amountRaw = parseAmountRaw(r.amount, tokenDecimals(r.token));
      const found = classifyClaimTxs(txs, amountRaw ? fundingLamports(r.token, amountRaw) : 0);
      setProof({ kind: "ready", funding: stored.funding ?? found.funding, sweep: stored.sweep ?? found.sweep });
    } catch {
      if (detailSeq.current !== seq) return;
      // Never hide a signature already saved on this device behind a lookup failure.
      if (stored.funding || stored.sweep) setProof({ kind: "partial", ...stored });
      else setProof({ kind: "error" });
    }
  }

  async function connectExternal(w: DetectedWallet) {
    setConnecting(w.name); setError(null);
    try { setExternal(await connectWallet(w)); }
    catch (e) { setError(e instanceof Error ? `${e.message} If no wallet opens here, open this page in Safari or Chrome.` : "Couldn't connect that wallet."); }
    finally { setConnecting(null); }
  }
  // Node SSR defines navigator but not window; guard both or server render throws.
  const browserRoom = typeof window !== "undefined" && typeof navigator !== "undefined" ? claimBrowserRoom(navigator.userAgent, Boolean((window as { Telegram?: unknown }).Telegram)) : "this browser";
  async function startDirectPay() {
    if (!requestFrom?.address || !sender || !mainnetOn) return;
    if (doorsBlocked) return setError("Check the request warning above first. Nothing was sent.");
    if (sender === requestFrom.address) return setError("That's your own wallet — nothing to pay.");
    setBusy("direct-review"); setError(null);
    try {
      const raw = parseAmountRaw(requestFrom.amount, 9);
      if (!raw || raw > 500_000_000n) throw new Error("That request is over the beta cap. Nothing was sent.");
      const m = await loadMainnet();
      setDirectReview(await m.prepareTransfer(sender, requestFrom.address, Number(raw)));
    } catch (e) { setError(await mainnetErrText(e)); } finally { setBusy(null); }
  }
  async function confirmDirectPay() {
    if (!directReview || !directReview.sim.ok || !requestFrom?.address) return;
    setBusy("direct-send"); setError(null);
    let sentSig: string | null = null;
    let signedSig: string | null = null;
    let receiptRec: RequestReceipt | null = null;
    let stage: ReceiptAttemptStage = "pre-broadcast";
    const onSent = (sig: string) => { sentSig = sig; stage = "sent"; moveReceipt(receiptRec, "broadcast", sig); };
    try {
      if (doorsBlocked) throw new Error("Check the request warning above first. Nothing was sent.");
      // Reviewed intent must still be the request: amount + destination bound.
      if (directReview.to !== requestFrom.address || BigInt(directReview.lamports) !== parseAmountRaw(requestFrom.amount, 9))
        throw new Error("This payment does not match the request, so nothing was sent. Open the request link again.");
      // Prepared receipt saved before broadcast; referenced refusal happens here.
      receiptRec = prepareReceipt({ mode: "direct", from: directReview.from, to: directReview.to, envelope: null, claimRecordId: null });
      const m = await loadMainnet();
      let signature: string;
      if (!keypair && external) {
        if (directReview.from !== external.address) throw new Error("Your connected wallet changed since review. Nothing was sent — review again.");
        const signer = walletSigner(external);
        const wire = directReview.tx.serialize({ requireAllSignatures: false, verifySignatures: false });
        const want = { from: directReview.from, to: directReview.to, lamports: directReview.lamports };
        if (signer.signTransaction) {
          stage = "signing-only";
          const signed = await signer.signTransaction(wire);
          const verified = verifyExternalTransferSigned(signed, want, directReview.tx.recentBlockhash!);
          signedSig = base58Encode(verified.signatures[0]!);
          moveReceipt(receiptRec, "prepared", signedSig);
          stage = "broadcast-unknown";
          signature = await m.landSigned(verified.serialize(), directReview.lastValidBlockHeight, onSent);
        } else if (signer.signAndSend) {
          stage = "broadcast-unknown";
          const raw = await signer.signAndSend(wire);
          sentSig = base58Encode(raw);
          stage = "sent";
          moveReceipt(receiptRec, "broadcast", sentSig);
          signature = await m.awaitWalletSent(sentSig, directReview.lastValidBlockHeight, onSent);
          const conn = await connFor("mainnet");
          let landed = null;
          for (let i = 0; i < 8 && !landed; i++) { landed = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null); if (!landed) await new Promise((r) => setTimeout(r, 1500)); }
          if (!landed || landed.meta?.err) throw new Error("Payment sent but couldn't be verified yet — check the transaction before paying again.");
          verifyTransferMessage(landed.transaction.message, want, directReview.tx.recentBlockhash!);
        } else throw new Error("This wallet can't sign Solana transactions here. Nothing was sent.");
      } else if (keypair) {
        stage = "broadcast-unknown";
        signature = await m.signAndSend(directReview, onSent);
      } else throw new Error("Unlock or connect a wallet first. Nothing was sent.");
      moveReceipt(receiptRec, "confirmed", signature);
      setDirectPaid(signature); setDirectReview(null);
    } catch (e) {
      // Only a signature that may have been broadcast is ambiguous; a
      // signing-only failure provably did not pay.
      if (sentSig) setDirectAmbiguous(sentSig);
      if (receiptRec) {
        const failure = receiptFailureStatus(stage, sentSig ?? signedSig);
        moveReceipt(receiptRec, failure.status, failure.tx);
      }
      setError(await mainnetErrText(e));
    } finally { setBusy(null); }
  }
  const externalConnect = (
    <section className="mt-2" data-testid="claim-connect-wallet">
      <LedgerRule left="Fund it from" />
      <p className="mt-3 text-sm text-pretty text-muted">Seal it from a wallet you already have.</p>
      <p className="mt-1 text-xs text-pretty text-muted">You can take a link back anytime before it is claimed, if this browser still has your saved copy. Clearing browser data, Safari storage cleanup, or switching devices can destroy take-back. Save your take-back code when you make a link, or use the advanced encrypted recall backup below.</p>
      {terms.acked === false ? <ExternalTermsGate onAccept={terms.accept} /> : terms.acked ? (
        detected.length ? <div className="mt-3 grid gap-2">{detected.map((w) => (
          <button key={w.name} type="button" disabled={connecting !== null} onClick={() => void connectExternal(w)} className={`${stampedPrimary} disabled:opacity-40`}>
            {connecting === w.name ? "Connecting\u2026" : `Connect ${w.name}`}
          </button>))}</div>
        : <div className="mt-3 grid gap-2">
            {walletBrowseLinks().map((w) => (
              <a key={w.name} href={w.href} className={`${stampedPrimary} !bg-none border border-[#e0b86a]/70 !text-[#f3e3bd]`}>Open in {w.name}</a>
            ))}
          </div>
      ) : <p className="mt-3 text-sm text-muted">Checking\u2026</p>}
      <Honesty />
    </section>
  );
  const chainSelector = (
    <ClaimStampRail selected={claimChain} onSelect={setClaimChain}
      onGram={() => openGramClaimEnvelope({ practice: false, toast: setToast })} />
  );
  if (claimChain === "ethereum" || claimChain === "bnb" || claimChain === "btc") {
    const isBnb = claimChain === "bnb";
    const isBtc = claimChain === "btc";
    return (
      <div className="pb-10">
        <PageBar title="Claim links" right={<span className="font-mono text-[10px] tracking-widest text-muted uppercase">Beta</span>} />
        <div className="px-4">
          {chainSelector}
          {error ? <p className="mt-3 text-sm text-red-300" role="alert">{error}</p> : null}
          <div className="mt-4"><Suspense fallback={<p className="text-sm text-muted">Loading {isBtc ? "Bitcoin" : isBnb ? "BNB Chain" : "Ethereum"}…</p>}>{isBtc
            ? <BtcClaimSender requestFrom={btcRequestFrom} requestPreviewMismatch={btcRequestPreviewMismatch} />
            : isBnb
              ? <BnbClaimSender requestFrom={bnbRequestFrom} requestPreviewMismatch={bnbRequestPreviewMismatch} />
              : <EthClaimSender requestFrom={ethRequestFrom} requestPreviewMismatch={ethRequestPreviewMismatch} />}</Suspense></div>
        </div>
      </div>
    );
  }
  const madeClaimText = made ? claimTextMessage(made.contactName, made.url) : "";
  const needsUnlock = mainnetOn && !keypair && !external;
  const reviewTotals = review ? fundingReview(review.plan, review.feeLamports) : null;
  return (
    <div className="pb-10">
      <PageBar title="Claim links" backDisabled={busy !== null} right={<span className="font-mono text-[10px] tracking-widest text-muted uppercase">Beta</span>} />
      <div className="px-4">
        {!review && !made ? chainSelector : null}
        {!review && !made && tab === "send" && !requestFrom ? <ClaimHero token={token} amountLabel={amountRaw ? `${formatRaw(amountRaw, tokenDecimals(token))} ${token}` : null} /> : null}
        {!review && !made && !(requestFrom && tab === "send") ? (
          <div className="mx-auto mt-1 grid max-w-72 grid-cols-2 rounded-full border border-[#e0b86a]/40 p-1" role="tablist" aria-label="Send or request">
            {(["send", "request"] as const).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                className={`h-10 rounded-full text-sm capitalize ${tab === t ? engravedGoldButton : "text-muted"}`}>{t}</button>
            ))}
          </div>
        ) : null}
        {tab === "request" && !review && !made ? (() => {
          const req = validateClaimRequest({ token: reqToken, amount: reqAmount, handle: reqHandle, note: reqNote, address: reqDirect && reqToken === "SOL" ? reqAddress : null });
          // Mint-on-share: no reference exists until the first share/copy/post
          // tap. That tap mints + saves + shows the short reference; the next
          // tap shares that exact frozen link. Any field change is a new
          // snapshot and mints a fresh reference on the next tap.
          // Shareable only while the outgoing record is still saved and
          // unexpired; after a delete or past expiry the next tap mints fresh.
          const mintedForReq = Boolean(req && mintedRequestUsable(minted, {
            asset: req.token, amount: req.amount, handle: req.handle, note: req.note, address: req.address,
          }, outgoing, Date.now()));
          const solanaOutgoing = outgoing.filter((o) => o.chain === "solana");
          const reqWithRef = req && mintedForReq && minted
            ? validateClaimRequest({ token: req.token, amount: req.amount, handle: req.handle, note: req.note, address: req.address, reference: minted.reference, expiresAt: minted.expiresAt })
            : null;
          const mintThen = (share: (r: ClaimRequest, url: string) => void) => {
            if (!req) return setReqNudge(true);
            setReqNudge(false);
            if (reqWithRef && minted) return share(reqWithRef, buildClaimRequestUrl(reqWithRef));
            try {
              const fresh = ensureMintedRequest(mintedForReq ? minted : null, {
                asset: req.token, amount: req.amount, handle: req.handle, note: req.note, address: req.address,
              }, { nowMs: Date.now(), takenReferences: new Set(outgoing.map((o) => o.reference)) });
              addOutgoingRequest(localStorage, {
                v: 1, reference: fresh.reference, chain: "solana", asset: req.token, amount: req.amount,
                handle: req.handle, note: req.note, address: req.address,
                mode: req.address ? "direct" : "seal", createdAt: Date.now(), expiresAt: fresh.expiresAt,
              });
              setMinted(fresh);
              loadRequestRecords();
              setMintMsg(`Reference ${shortRequestReference(fresh.reference)} added and saved on this device only. Tap again to share this exact link.`);
            } catch (e) {
              setMintMsg(e instanceof Error ? e.message : "A request reference could not be made. Nothing was shared.");
            }
          };
          return (
            <section className="pt-2" data-testid="claim-request">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-[10px] tracking-[0.22em] whitespace-nowrap text-[#e0b86a] uppercase">SolPortal Dispatch</p>
                  <h2 style={SERIF} className="mt-2 text-[32px] leading-[1.08] font-normal text-[#f3ead8]">Ask for <em className="text-[#e0b86a]">{reqToken}</em>.</h2>
                  <p className="mt-2 text-sm text-pretty text-muted">{reqDirect ? "They tap Pay. It goes straight to your address." : "They seal it and DM the claim link back."}</p>
                </div>
                <EnvelopePhoto request token={reqToken} amountLabel={req ? `${req.amount} ${req.token}` : null} className="w-[168px] shrink-0" />
              </div>
              <LedgerRule left="Amount" right={<span className="flex items-center gap-2 text-sm" role="radiogroup" aria-label="Request token">
                {CLAIM_TOKENS.map((t) => (
                  <button key={t} type="button" role="radio" aria-checked={reqToken === t} onClick={() => { setReqToken(t); setReqAmount(""); if (t !== "SOL") setReqDirect(false); }}
                    className={reqToken === t ? "font-semibold text-[#f3e3bd] underline decoration-[#e0b86a] underline-offset-4" : "text-muted"}>{t}</button>
                ))}</span>} />
              <div className="mt-3 grid grid-cols-4 gap-2" aria-label={`${reqToken} request presets`}>
                {claimPresets(reqToken).map((preset) => (
                  <ClaimTicketButton key={preset.label} label={preset.label}
                    primary={preset.label.replace(` ${reqToken}`, "")} secondary={reqToken}
                    selected={reqAmount === preset.value}
                    onClick={() => { setReqAmount(preset.value); setReqNudge(false); }} />
                ))}
              </div>
              <label className="sr-only" htmlFor="request-amount">Custom amount ({reqToken})</label>
              <input id="request-amount" inputMode="decimal" autoComplete="off" value={reqAmount}
                onChange={(e) => { setReqAmount(e.target.value.replace(",", ".")); setReqNudge(false); }} placeholder={`Custom ${reqToken} amount`}
                className={`${engravedInsetTray} mt-2 h-11 w-full px-3 text-base tabular-nums`} />
              {reqToken === "SOL" ? (
                <div className="mt-3 rounded-control border border-[#e0b86a]/40 p-3">
                  <label className="flex items-center gap-3 text-sm font-semibold text-[#f3ead8]">
                    <input type="checkbox" checked={reqDirect} className="size-5 accent-[#e0b86a]"
                      onChange={(e) => { setReqDirect(e.target.checked); if (e.target.checked && !reqAddress) setReqAddress(vault?.address ?? keypair?.publicKey.toBase58() ?? external?.address ?? ""); }} />
                    Let them pay me directly
                  </label>
                  {reqDirect ? (<>
                    <p className="mt-2 text-xs text-pretty text-muted">Anyone with this link can see your address and pay it. Your @handle is just a label — not verified. If you post this link, your address is public forever.</p>
                    <label className="mt-3 block text-xs text-muted" htmlFor="request-address">Your Solana address</label>
                    <input id="request-address" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={reqAddress}
                      onChange={(e) => setReqAddress(e.target.value.trim())} placeholder="Paste your address"
                      className={`${engravedInsetTray} mt-1 h-11 w-full px-3 font-mono text-xs`} />
                    {reqAddress && vault?.address && reqAddress !== vault.address ? <p className="mt-1 text-xs text-[#e0b86a]">This isn&apos;t your SolPortal wallet address — check it before sharing.</p> : null}
                  </>) : null}
                </div>
              ) : null}
              <XHandleSearchField id="request-handle" label="Search X name — your handle (optional, shows on the request; search sends what you type to X)"
                value={reqHandle} onChange={setReqHandle} placeholder="@you" />
              <label className="sr-only" htmlFor="request-note">Note (optional, plain words, no links)</label>
              <input id="request-note" autoComplete="off" maxLength={80} value={reqNote} onChange={(e) => setReqNote(e.target.value)}
                placeholder="Note (optional) — e.g. Bar tab" className={`${engravedInsetTray} mt-2 h-11 w-full px-3`} />
              {(reqAmount && !req) || reqNudge ? <p className="mt-2 text-xs text-danger">{reqAmount ? reqDirect ? "Check the amount (0.5 SOL beta cap), address, handle and note." : "Check the amount (0.5 SOL beta cap), handle and note." : "Pick an amount first."}</p> : null}
              <div className="mt-4 grid grid-cols-2 gap-2">
                <button type="button" aria-disabled={!req} className={`${stampedPrimary} !w-auto`}
                  onClick={() => mintThen((r, url) => window.open(claimRequestPostOnXUrl(r, url), "_blank", "noopener,noreferrer"))}>
                  Post on X
                </button>
                <button type="button" aria-disabled={!req} className={`${stampedPrimary} !w-auto !bg-none border border-[#e0b86a]/70 !text-[#f3e3bd]`}
                  onClick={() => mintThen((r, url) => {
                    const message = claimRequestMessage(r, url);
                    if (navigator.share) void navigator.share({ title: "SolPortal request", text: message }).catch((e: unknown) => {
                      if (!(e instanceof DOMException && e.name === "AbortError")) void copy(message, "Your request message", "Message copied — paste it in a private DM");
                    });
                    else void copy(message, "Your request message", "Message copied — paste it in a private DM");
                  })}>
                  <Send className="mr-2 size-4" aria-hidden /> Send privately
                </button>
              </div>
              <button type="button" aria-disabled={!req} className="mx-auto mt-2 flex items-center gap-1.5 px-3 py-2 text-sm text-muted underline underline-offset-4"
                onClick={() => mintThen((_r, url) => void copy(url, "Your request link", "Request link copied"))}>
                <Copy className="size-3.5" aria-hidden /> Copy link
              </button>
              <p className="mt-2 text-center text-xs text-pretty text-muted" aria-live="polite">
                {mintedForReq && minted
                  ? `Reference ${shortRequestReference(minted.reference)} · expires ${new Date(minted.expiresAt).toLocaleDateString()} · saved on this device only, so a payer receipt can match this request. Changing any field makes a new reference.`
                  : "First tap adds a reference inside the link only (never the preview), so a payer receipt can match this exact request. It expires in 7 days."}
              </p>
              {mintMsg ? <p className="mt-2 text-center text-xs text-pretty text-[#f3e3bd]" aria-live="polite">{mintMsg}</p> : null}
              <p className="mt-3 text-center text-xs text-pretty text-muted">{reqDirect ? "Safe to post — no secret in it, but your address is in it. No SolPortal fee on direct pay." : "Safe to post — no secret in it. You get paid only when they DM the sealed claim link back and you claim it."}</p>
              <div className="mt-6 border-t border-[#e0b86a]/25 pt-4" data-testid="request-outgoing">
                <h3 className="text-base font-semibold text-[#f3ead8]">Your requests on this device</h3>
                <p className="mt-1 text-xs text-pretty text-muted">
                  Saved on this device only — never sent to SolPortal. Clearing browser data loses this list and receipt matching with it.
                </p>
                {outgoingCorrupt ? (
                  <p className="mt-2 text-sm text-danger" role="alert">Your saved requests could not be read, so nothing was changed. The saved data was left exactly as it is.</p>
                ) : solanaOutgoing.length === 0 ? (
                  <p className="mt-2 text-sm text-muted">No saved requests yet. Sharing a request above saves it here.</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {solanaOutgoing.map((o) => (
                      <li key={o.reference} className="flex items-center gap-3 rounded-control border border-line/70 px-3 py-2">
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm tabular-nums">{o.amount} {o.asset} · {o.mode === "direct" ? "direct pay" : "seal back"}{o.handle ? ` · ${o.handle}` : ""}</span>
                          <span className="block truncate font-mono text-[11px] text-muted">{shortRequestReference(o.reference)} · expires {new Date(o.expiresAt).toLocaleDateString()}</span>
                        </span>
                        <button type="button" className="shrink-0 px-2 py-2 text-sm text-muted underline"
                          aria-label={`Delete saved request ${shortRequestReference(o.reference)}`}
                          onClick={() => { try { removeOutgoingRequest(localStorage, o.reference); loadRequestRecords(); } catch (e) { setMintMsg(e instanceof Error ? e.message : "That request could not be deleted."); } }}>
                          Delete
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {solanaOutgoing.length > 10 ? <p className="mt-2 text-xs text-muted">{solanaOutgoing.length} saved requests on this device. Delete any of them here.</p> : null}
                <label className="mt-5 block text-sm font-semibold text-[#f3ead8]" htmlFor="paste-receipt">Check a payer receipt</label>
                <p className="mt-1 text-xs text-pretty text-muted">Paste the receipt text they sent you. This checks it against your saved requests on this device — then check the transaction itself.</p>
                <textarea id="paste-receipt" value={pasteReceipt} onChange={(e) => { setPasteReceipt(e.target.value); setMatchResult(null); setMatchTx(null); }}
                  rows={5} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  placeholder="Paste receipt text here"
                  className={`${engravedInsetTray} mt-2 w-full px-3 py-2 font-mono text-xs`} />
                <button type="button" className={`${stampedPrimary} mt-2`}
                  onClick={() => {
                    setMatchResult(matchReceiptText(pasteReceipt, solanaOutgoing));
                    const parsedReceipt = parseReceiptText(pasteReceipt);
                    setMatchTx(parsedReceipt && parsedReceipt.chain === "solana" ? parsedReceipt.tx : null);
                  }}>
                  Check receipt
                </button>
                {matchResult ? (
                  <div className="mt-3 rounded-control border border-[#e0b86a]/50 p-3" aria-live="polite" data-testid="receipt-match">
                    <p className="text-sm text-pretty">
                      {matchResult.kind === "matches"
                        ? `This receipt matches your saved request (${matchResult.outgoing.amount} ${matchResult.outgoing.asset}, ${shortRequestReference(matchResult.outgoing.reference)}). Check the transaction before trusting it — receipt text alone is not proof.`
                        : matchResult.kind === "prepared"
                          ? `The reference is one of yours (${matchResult.outgoing.amount} ${matchResult.outgoing.asset}), but this receipt only shows a payment was prepared — not that it was sent. Ask them for the confirmed receipt.`
                          : matchResult.kind === "ambiguous"
                            ? `The reference is one of yours (${matchResult.outgoing.amount} ${matchResult.outgoing.asset}), but the payment outcome is unconfirmed. Check the transaction before treating this as paid.`
                            : matchResult.kind === "failed-known"
                              ? `The reference is one of yours (${matchResult.outgoing.amount} ${matchResult.outgoing.asset}), but this receipt shows that payment did not go through. Do not treat this as payment.`
                              : matchResult.kind === "fields-mismatch"
                          ? `The reference is one of yours, but the fields do not match your saved request (${matchResult.outgoing.amount} ${matchResult.outgoing.asset}). Do not treat this as payment for that request.`
                          : matchResult.kind === "no-saved"
                            ? "No saved request on this device matches this receipt. It may belong to another device, or be an old link with no reference."
                            : "That receipt text could not be read. Ask them to copy the whole receipt again."}
                    </p>
                    {matchTx ? <a href={explorer("mainnet", matchTx)} target="_blank" rel="noreferrer" className="mt-2 block text-sm text-accent underline">View the transaction</a> : null}
                  </div>
                ) : null}
              </div>
            </section>
          );
        })() : null}
        {requestFrom && tab === "send" && !review && !made ? (
          <section className="pt-2 text-center" data-testid="claim-request-from">
            <p className="font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">Open request</p>
            <h2 style={SERIF} className="mt-3 text-[36px] leading-[1.1] font-normal text-balance text-[#f3ead8]">{claimAskHeadline(requestFrom.handle, requestFrom.amount, requestFrom.token)}</h2>
            {requestPreviewMismatch ? <p className="mx-auto mt-3 max-w-80 rounded-control border border-danger/60 p-3 text-sm text-pretty" role="alert">The link preview didn't match this request. Trust this screen, not the preview.</p> : null}
            {requestFrom.note ? <p className="mt-2 text-sm text-pretty text-muted">“{requestFrom.note}”</p> : null}
            <p className="mt-2 text-xs text-pretty text-muted">
              {requestFrom.reference && requestFrom.expiresAt
                ? <>Reference <span className="font-mono text-[#f3e3bd]">{shortRequestReference(requestFrom.reference)}</span> · {requestIsExpired ? "expired" : `expires ${new Date(requestFrom.expiresAt).toLocaleDateString()}`} · your receipt will carry it so they can match your payment.</>
                : "Old request link — it has no reference, so a receipt cannot pair this payment with one exact request."}
            </p>
            {receiptCorrupt ? (
              <p className="mx-auto mt-3 max-w-80 rounded-control border border-danger/60 p-3 text-sm text-pretty" role="alert">
                Saved receipts on this device could not be read, so a referenced payment will refuse rather than pay without a receipt. The saved data was left exactly as it is.
              </p>
            ) : null}
            {alreadyPaidGuard && !made && !directPaid ? (
              <div className="mx-auto mt-3 max-w-96 rounded-control border border-[#e0b86a]/60 p-4" role="alert" data-testid="request-already-paid">
                <p className="text-base font-semibold text-[#f3ead8]">{payerReceipts[0]?.status === "prepared" ? "A payment for this request was prepared on this device." : "You already paid this request on this device."}</p>
                {payerReceipts[0]?.status === "prepared" ? <p className="mt-1 text-sm text-pretty text-muted">It may not have gone through — check your wallet activity before paying again.</p> : null}
                <p className="mt-1 text-sm text-pretty text-muted">
                  Both pay doors are hidden so you do not pay twice by accident. This check is this device only —
                  another device or person can still pay it. Requests are not single-use.
                </p>
                {payerReceipts[0] ? <ReceiptCard receipt={payerReceipts[0]} copy={copy} sealNote={payerReceipts[0].mode === "seal"} /> : null}
                <button type="button" className="mt-3 text-sm text-accent underline" onClick={() => setPayAgainAck(true)}>
                  I understand — pay again anyway
                </button>
                <p className="mt-1 text-xs text-muted">Paying again writes a second receipt under the same reference.</p>
                {confirmDeleteReceipt ? (
                  <div className="mt-3">
                    <p className="text-sm text-pretty text-muted">
                      Delete {payerReceipts.length === 1 ? "this receipt" : `all ${payerReceipts.length} receipts for this request`}?
                      The already-paid warning for this request will go away on this device.
                    </p>
                    <button type="button" className="mt-2 text-sm text-danger underline" onClick={() => {
                      try {
                        if (requestFrom.reference) removeActiveReceiptsForReference(localStorage, requestFrom.reference);
                        setConfirmDeleteReceipt(false);
                        loadRequestRecords();
                      } catch (e) {
                        setReceiptWarn(e instanceof Error ? e.message : "That receipt could not be deleted.");
                      }
                    }}>Yes, delete {payerReceipts.length === 1 ? "receipt" : "receipts"}</button>
                    <button type="button" className="mt-2 ml-4 text-sm text-accent underline" onClick={() => setConfirmDeleteReceipt(false)}>Keep it</button>
                  </div>
                ) : (
                  <button type="button" className="mt-2 text-xs text-muted underline" onClick={() => setConfirmDeleteReceipt(true)}>
                    Delete this receipt
                  </button>
                )}
              </div>
            ) : null}
            {expiredGuard && !made && !directPaid ? (
              <div className="mx-auto mt-3 max-w-96 rounded-control border border-[#e0b86a]/60 p-4" role="alert" data-testid="request-expired">
                <p className="text-base font-semibold text-[#f3ead8]">This request expired.</p>
                <p className="mt-1 text-sm text-pretty text-muted">Check with the person who sent it that they still want this payment, then confirm to proceed. Your device clock decides this date.</p>
                <button type="button" className="mt-3 text-sm text-accent underline" onClick={() => setExpiredAck(true)}>
                  I checked — proceed anyway
                </button>
              </div>
            ) : null}
            {oldWarnReceipt && !directPaid && !made ? (
              <p className="mx-auto mt-3 max-w-96 rounded-control border border-[#e0b86a]/50 p-3 text-sm text-pretty" role="alert">
                You may have paid a request like this before on this device ({oldWarnReceipt.amount} {oldWarnReceipt.asset}, {oldWarnReceipt.status}).
                Old links carry no reference, so this cannot be told apart from a new identical ask. Check before paying again.
              </p>
            ) : null}
            {receiptWarn ? <p className="mx-auto mt-3 max-w-96 rounded-control border border-[#e0b86a]/50 p-3 text-sm text-pretty" role="alert">{receiptWarn}</p> : null}
            <EnvelopePhoto request token={requestFrom.token} amountLabel={`${requestFrom.amount} ${requestFrom.token}`} className="mx-auto mt-1 w-full max-w-[248px]" />
            {requestFrom.address ? (<>
              <p className="mx-auto max-w-80 text-sm text-pretty text-muted">Handle isn&apos;t verified — anyone can type it. Check the address is who you mean to pay. Payment is final. No SolPortal fee on direct pay. Network fee applies.</p>
              <p className="mx-auto mt-2 max-w-80 font-mono text-xs break-all text-[#f3e3bd]">{requestFrom.address}</p>
              {mainnetOn && sender && sender !== requestFrom.address && !directReview && !directPaid && !doorsBlocked ? (
                <button type="button" disabled={busy !== null} onClick={() => void startDirectPay()} className={`${stampedPrimary} mt-4 disabled:opacity-40`}>
                  {busy === "direct-review" ? "Checking…" : `Pay ${requestFrom.amount} SOL directly`}
                </button>
              ) : sender === requestFrom.address ? <p className="mt-3 text-sm text-muted">This is your own request.</p>
              : doorsBlocked ? <p className="mt-3 text-sm text-muted">Pay doors are hidden until you confirm above.</p>
              : !directReview && !directPaid ? <p className="mt-3 text-sm text-muted">Unlock or connect a wallet below to pay.</p> : null}
              <p className="mt-3 text-xs text-muted">Or seal a claim link below and DM it back instead.</p>
            </>) : <p className="mx-auto max-w-80 text-sm text-pretty text-muted">Handle isn't verified — match it to who messaged you. Seal it below, DM the claim link back yourself. Nothing sends on its own.</p>}
            <button type="button" className="mt-2 text-sm text-accent underline" onClick={() => setTab("request")}>Make your own request instead</button>
          </section>
        ) : null}

        {storeCorrupt ? (
          <div className={`${engravedGoldCard} mt-4 border-danger/50 p-5`} role="alert" data-testid="claim-store-corrupt">
            <p className="text-base font-semibold">Your saved claim links couldn&apos;t be read</p>
            <p className="mt-1 text-sm text-pretty text-muted">
              Nothing was deleted or overwritten — what is on this device is being kept exactly as it is. New claim links are paused until this
              is sorted, so a link can never be funded without being saved first. Contact SolPortal support before clearing any browser data.
            </p>
          </div>
        ) : null}

        {!mainnetOn && tab === "send" ? (
          <section className="mt-4" data-testid="claim-mainnet-unavailable">
            <h2 style={SERIF} className="text-xl text-[#f3ead8]">Claim links aren&apos;t available yet</h2>
            <p className="mt-1 text-sm text-pretty text-muted">New mainnet claim links are paused right now. Links you already saved below are untouched.</p>
          </section>
        ) : null}

        {tab === "request" && !made && !review ? null : made ? (
          <section className="pt-2" data-testid="claim-sealed-ready">
            <p className="text-center font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">Sealed claim link</p>
            <h2 style={SERIF} className="mt-3 text-center text-[34px] leading-tight font-normal text-[#f3ead8]">Sealed. This link is the money.</h2>
            <EnvelopePhoto token={made.token} amountLabel={`${made.amount} ${made.token}`} className="mx-auto w-full max-w-[380px]" />
            <div className="flex items-center justify-between gap-3 border-y border-dashed border-[#e0b86a]/40 py-2.5 font-mono text-[11px] tracking-wider whitespace-nowrap text-[#f3e3bd] uppercase">
              <span className="shrink-0">{made.amount} {made.token}</span>
              <span className="min-w-0 truncate text-center">Solana mainnet · beta{made.handle ? ` · for ${made.handle}` : ""}</span>
              <span className="shrink-0">Waiting</span>
            </div>
            {/* Designer 4 send area: Text it gold, grouped rows, Copy link
                its own button, private-DM warning card. Handlers unchanged. */}
            <div className="mt-4" data-testid="claim-send-area">
              <a href={claimSmsHref(madeClaimText)} data-testid="claim-text-it"
                className={`${stampedPrimary} !h-14 !justify-between !px-3`}>
                <span className="flex min-w-0 items-center gap-3">
                  <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full border border-[#5c430f]/60 bg-black/25 text-sm font-bold text-[#2a1c05]">
                    {made.contactName ? made.contactName.trim().slice(0, 1).toUpperCase() : <Send className="size-4" aria-hidden />}
                  </span>
                  <span className="truncate">Text it{made.contactName ? ` to ${made.contactName}` : ""}</span>
                </span>
                <MessageCircle className="size-5 shrink-0" aria-hidden />
              </a>
              <div aria-hidden className="my-3 flex items-center gap-3">
                <span className="h-px flex-1 bg-[#e0b86a]/30" />
                <span className="text-xs text-muted">or</span>
                <span className="h-px flex-1 bg-[#e0b86a]/30" />
              </div>
              <div className="overflow-hidden rounded-[14px] border border-[#e0b86a]/45 bg-[linear-gradient(180deg,#1c1408,#100b04)] shadow-[inset_0_1px_0_rgba(255,226,160,0.14)]">
                <button
                  type="button"
                  className="flex h-14 w-full items-center gap-3 px-3 text-left text-base font-medium text-[#f3ead8] active:bg-[#e0b86a]/10"
                  onClick={() => void copy(claimCopyMessage(made.amount, made.token, made.url), "Your claim message", "Message copied", { sensitive: true })}
                >
                  <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full border border-[#e0b86a]/60 bg-black/40 text-[#e0b86a]"><Copy className="size-4" aria-hidden /></span>
                  <span className="flex-1">Copy DM message</span>
                  <ChevronRight className="size-4 shrink-0 text-[#e0b86a]/80" aria-hidden />
                </button>
                <button
                  type="button"
                  className="flex h-14 w-full items-center gap-3 border-t border-[#e0b86a]/25 px-3 text-left text-base font-medium text-[#f3ead8] active:bg-[#e0b86a]/10"
                  onClick={() => {
                    // Never silent (Joe iPhone 2027-01-02): a share refusal falls back to
                    // sensitive copy with feedback, like the request-share twins. Only a
                    // user cancel (AbortError) stays quiet — they chose to stop.
                    if (navigator.share) void navigator.share({ title: "SolPortal claim link", text: madeClaimText }).catch((e: unknown) => {
                      if (!(e instanceof DOMException && e.name === "AbortError")) void copy(madeClaimText, "Your claim message", "Message copied — paste it in a private DM", { sensitive: true });
                    });
                    else void copy(madeClaimText, "Your claim message", "Message copied — paste it in a private DM", { sensitive: true });
                  }}
                >
                  <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full border border-[#c9ccd4]/40 bg-black/40 text-[#d7dae1]"><Share2 className="size-4" aria-hidden /></span>
                  <span className="flex-1">Share another way</span>
                  <ChevronRight className="size-4 shrink-0 text-[#e0b86a]/80" aria-hidden />
                </button>
                {xProfileUrl(made.handle) ? (
                  <a
                    href={xProfileUrl(made.handle)!}
                    target="_blank"
                    rel="noreferrer"
                    className="flex h-14 w-full items-center gap-3 border-t border-[#e0b86a]/25 px-3 text-left text-base font-medium text-[#f3ead8] active:bg-[#e0b86a]/10"
                  >
                    <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full border border-[#c9ccd4]/40 bg-black/40 text-sm font-bold text-[#e8eaef]">X</span>
                    <span className="min-w-0 flex-1 truncate">Open {made.handle} on X</span>
                    <ChevronRight className="size-4 shrink-0 text-[#e0b86a]/80" aria-hidden />
                  </a>
                ) : null}
              </div>
              <button type="button"
                className="mt-3 flex h-12 w-full items-center gap-3 rounded-[14px] border border-[#e0b86a]/70 bg-[#e0b86a]/5 px-3 text-left text-base font-medium text-[#f3e3bd] active:bg-[#e0b86a]/10"
                onClick={() => void copy(made.url, "Your claim link", "Claim link copied", { sensitive: true })}>
                <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full border border-[#e0b86a]/60 bg-black/40 text-[#e0b86a]"><Link2 className="size-4" aria-hidden /></span>
                <span className="flex-1 underline decoration-[#e0b86a]/70 underline-offset-4">Copy link only</span>
                <Copy className="size-4 shrink-0 text-[#e0b86a]/80" aria-hidden />
              </button>
              <div className="mt-3 flex gap-3 rounded-[14px] border border-[#e0b86a]/40 border-l-4 border-l-[#e0b86a] bg-[linear-gradient(180deg,#201606,#120d04)] p-3.5">
                <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full border border-[#e0b86a]/60 bg-black/40 text-[#e0b86a]"><Lock className="size-4" aria-hidden /></span>
                <div className="min-w-0">
                  <p className="text-base font-semibold text-[#f3ead8]">Paste in a private DM{made.handle ? ` to ${made.handle}` : ""}</p>
                  <p className="mt-0.5 text-[13px] leading-relaxed text-pretty text-[#d8c9a8]">Anyone with the link can claim it. Private DM only — group DMs count as public. Text it one-to-one from your own number; SolPortal never sees their number.</p>
                </div>
              </div>
            </div>
            <div className="mt-5 border border-[#e0b86a]/50 p-4" data-testid="claim-wallet-save">
              <h3 className="text-base font-semibold text-[#f3ead8]">Save take-back to your wallet</h3>
              <p className="mt-1 text-sm text-pretty text-muted">Best option. SolPortal holds only an encrypted copy. On a new phone, unlock this same wallet to restore take-back. Signing does not move money.</p>
              <button type="button" disabled={busy !== null} onClick={() => void saveMadeToWallet()} className={`${stampedPrimary} mt-3 disabled:opacity-40`}>
                {busy === "wallet-save" ? "Saving…" : "Save to my wallet"}
              </button>
              {walletSaveMsg ? <p className="mt-2 text-xs text-pretty text-muted" aria-live="polite">{walletSaveMsg}</p> : null}
            </div>
            <div className="mt-5 border border-[#e0b86a]/50 p-4" data-testid="claim-backup-code">
              <h3 className="text-base font-semibold text-[#f3ead8]">Save your take-back code</h3>
              <p className="mt-1 text-sm text-pretty text-muted">Keep this code private. Anyone with it can take back or claim this link. If you lose it and clear browser data, take-back is gone.</p>
              <p className="mt-3 font-mono text-[13px] leading-relaxed break-all text-[#f3e3bd] select-all">{made.backupCode}</p>
              <button type="button" className={`${stampedPrimary} mt-3`} onClick={() => void copy(made.backupCode, "Your take-back code", "Take-back code copied", { sensitive: true })}>
                <Copy className="mr-2 size-4" aria-hidden /> Copy take-back code
              </button>
              <p className="mt-2 text-xs text-pretty text-muted">Paste it somewhere private that survives this browser. On a new device, restore take-back with it below your dispatches.</p>
            </div>
            <div className="mt-5 border-t border-line/60 pt-4">
              <button type="button" className="flex h-11 w-full items-center justify-center rounded-control border border-line text-sm text-muted" onClick={() => void sharePicture()}>
                <Share2 className="mr-2 size-4" aria-hidden /> Share the picture
              </button>
              <p className="mt-2 text-center text-xs text-muted">Public picture — safe to post. The private link above stays in one DM.</p>
            </div>
            <a href={explorer(made.network, made.signature)} target="_blank" rel="noreferrer" className="mt-3 block text-xs text-accent underline">
              View the funding transaction
            </a>
            {activeReceipt && activeReceipt.mode === "seal" ? <ReceiptCard receipt={activeReceipt} copy={copy} sealNote /> : null}
            <GhostButton type="button" plain className="mt-3" onClick={() => { setMade(null); setActiveReceipt(null); }}>
              Make another
            </GhostButton>
          </section>
        ) : directPaid ? (
          <section className="pt-2 text-center" data-testid="claim-direct-paid">
            <ClaimEnvelope state="opened" className="mx-auto w-full max-w-[300px]" />
            <h2 style={SERIF} className="mt-2 text-[32px] font-normal text-[#f3ead8]">Paid.</h2>
            <p className="mt-2 text-sm text-muted">{requestFrom?.amount} SOL sent directly. No SolPortal fee.</p>
            <a href={explorer("mainnet", directPaid)} target="_blank" rel="noreferrer" className="mt-3 block text-sm text-accent underline">View the transaction</a>
            {activeReceipt && activeReceipt.mode === "direct" ? <ReceiptCard receipt={activeReceipt} copy={copy} /> : null}
            <GhostButton type="button" plain className="mt-3" onClick={() => { setDirectPaid(null); setActiveReceipt(null); }}>
              Back to the request
            </GhostButton>
          </section>
        ) : directReview ? (
          <section className="pt-2" data-testid="claim-direct-review">
            <EnvelopePhoto request className="mx-auto w-full max-w-[220px]" />
            <h2 style={SERIF} className="mt-1 text-[32px] font-normal text-[#f3ead8]">Pay {solFromLamports(directReview.lamports)} SOL?</h2>
            <dl className="mt-3 space-y-2 border-t border-[#e0b86a]/25 pt-3 text-sm">
              <div><dt className="text-muted">To</dt><dd className="mt-1 font-mono text-xs break-all text-[#f3e3bd]">{directReview.to}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted">Amount</dt><dd className="tabular-nums">{solFromLamports(directReview.lamports)} SOL</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted">Network fee</dt><dd className="tabular-nums">{solFromLamports(directReview.feeLamports)} SOL</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted">SolPortal fee</dt><dd>None</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted">From</dt><dd className="tabular-nums">{directReview.from.slice(0,4)}…{directReview.from.slice(-4)}</dd></div>
              <div className="flex justify-between gap-3 border-t border-line/70 pt-2 font-semibold"><dt>Total from your wallet</dt><dd className="tabular-nums">{solFromLamports(directReview.lamports + directReview.feeLamports)} SOL</dd></div>
            </dl>
            <p className="mt-3 text-sm text-pretty text-[#f3e3bd]">Handle isn&apos;t verified. Payment is final — check the full address above.</p>
            <p className={`mt-2 text-xs ${directReview.sim.ok ? "text-muted" : "text-danger"}`}>{directReview.sim.ok ? "Simulation passed." : directReview.sim.error}</p>
            {directAmbiguous ? (<div className="mt-3 rounded-control border border-[#e0b86a]/50 p-3">
              <p className="text-sm text-pretty">This payment may already be on its way — check it before paying again.</p>
              <a href={explorer("mainnet", directAmbiguous)} target="_blank" rel="noreferrer" className="mt-2 block text-sm text-accent underline">View the transaction</a>
              {activeReceipt ? <ReceiptCard receipt={activeReceipt} copy={copy} /> : null}
            </div>) : null}
            <button type="button" disabled={!directReview.sim.ok || busy !== null || directAmbiguous !== null} onClick={() => void confirmDirectPay()} className={`${stampedPrimary} mt-3 disabled:opacity-40`}>
              {busy === "direct-send" ? "Paying…" : `Pay ${solFromLamports(directReview.lamports)} SOL`}
            </button>
            <GhostButton type="button" plain className="mt-2" onClick={() => { setDirectReview(null); setDirectAmbiguous(null); setActiveReceipt(null); }} disabled={busy !== null}>Back</GhostButton>
          </section>
        ) : requestFrom && doorsBlocked && tab === "send" ? (
          <section className="pt-2 text-center" data-testid="request-doors-blocked">
            <p className="text-sm text-pretty text-muted">Sealing is hidden too — confirm in the request warning above if you still mean to pay.</p>
          </section>
        ) : !mainnetOn ? null : needsUnlock ? (
          <div>
            {!ready ? (
              <p className="py-4 text-center text-sm text-muted">Checking your wallet…</p>
            ) : !vault ? (
              <section data-testid="claim-no-wallet">
                <LedgerRule left="Your wallet" />
                <p className="mt-3 text-sm text-pretty text-muted">No wallet in this browser yet. Create a free SolPortal wallet, then come back here to seal your first link.</p>
                <a href="/" className={`${stampedPrimary} mt-4`}>Create my wallet</a>
                <a href="/" className="mt-3 block text-center text-sm text-accent underline">I already have a wallet</a>
              </section>
            ) : (
              <MainnetUnlock purpose="make a claim link" />
            )}
            {externalConnect}
          </div>
        ) : review ? (
          <section className="pt-2">
            <EnvelopePhoto token={review.plan.token} amountLabel={`${formatRaw(review.plan.amountRaw, tokenDecimals(review.plan.token))} ${review.plan.token}`} className="mx-auto w-full max-w-[240px]" />
            <h2 style={SERIF} className="mt-1 text-[32px] font-normal text-[#f3ead8]">Before you sew {formatRaw(review.plan.amountRaw, tokenDecimals(review.plan.token))} {review.plan.token} shut.</h2>
            <dl className="mt-3 space-y-2 border-t border-[#e0b86a]/25 pt-3 text-sm">
              <div className="flex justify-between gap-3"><dt className="text-muted">From</dt><dd className="min-w-0 truncate tabular-nums">{external && !keypair ? `${external.name} · ` : "SolPortal wallet · "}{review.plan.from.slice(0,4)}…{review.plan.from.slice(-4)}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted">Link holds</dt><dd className="tabular-nums">{formatRaw(review.plan.amountRaw, tokenDecimals(review.plan.token))} {review.plan.token}</dd></div>
              {reviewTotals ? (
                <>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">SolPortal fee 0.5%</dt>
                    <dd className="shrink-0 tabular-nums">{formatRaw(reviewTotals.feeRaw, tokenDecimals(review.plan.token))} {review.plan.token}</dd>
                  </div>
                  {reviewTotals.partnerSplit ? (
                    <p className="text-xs text-muted">Shared with your referral partner</p>
                  ) : null}
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">SOL placed in the link</dt>
                    <dd className="shrink-0 tabular-nums">{solFromLamports(reviewTotals.linkSolLamports)} SOL</dd>
                  </div>
                  {reviewTotals.claimTokenRentLamports > 0 ? (
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted">Token-account rent</dt>
                      <dd className="shrink-0 tabular-nums">{solFromLamports(reviewTotals.claimTokenRentLamports + reviewTotals.feeTokenRentLamports + reviewTotals.partnerTokenRentLamports)} SOL</dd>
                    </div>
                  ) : null}
                  <div className="flex justify-between gap-3"><dt className="text-muted">Network fee</dt><dd className="tabular-nums">{solFromLamports(reviewTotals.networkFeeLamports)} SOL</dd></div>
                  <div className="flex justify-between gap-3 border-t border-line/70 pt-2 font-semibold">
                    <dt>Total SOL from your wallet</dt>
                    <dd className="tabular-nums">{solFromLamports(reviewTotals.totalSenderSolLamports)} SOL</dd>
                  </div>
                  {review.plan.token !== "SOL" ? (
                    <div className="flex justify-between gap-3 font-semibold">
                      <dt>Total {review.plan.token} from your wallet</dt>
                      <dd className="tabular-nums">{formatRaw(review.plan.amountRaw + reviewTotals.feeRaw, tokenDecimals(review.plan.token))} {review.plan.token}</dd>
                    </div>
                  ) : null}
                </>
              ) : null}
            </dl>
            <p className="mt-3 text-sm text-pretty text-[#f3e3bd]">{review.handle ? `For ${review.handle} — check spelling. ` : ""}Anyone with the link can claim it. Fee kept if you take it back.</p>
            <button type="button" className="mt-3 text-sm text-accent underline" data-testid="claim-copy-check"
              onClick={() => void copy("SolPortal copy check", "Copy check").then((ok) => setCopyChecked(ok))}>
              Test copy in {browserRoom}
            </button>
            {copyChecked === true ? <p className="mt-1 text-xs text-muted">Copy works here — the sealed link will copy after you sew.</p> : null}
            {copyChecked === false ? <p className="mt-1 text-xs text-danger">Copy is blocked here. Open this page in Safari or Chrome before sealing, so the link is not trapped.</p> : null}
            {external && !keypair ? <p className="mt-1 text-xs text-pretty text-muted">You can take a link back anytime before it is claimed, if this browser still has your saved copy. Clearing browser data, Safari storage cleanup, or switching devices can destroy take-back. Save your take-back code when you make a link, or use the advanced encrypted recall backup below.</p> : null}
            <p className={`mt-3 text-xs ${review.sim.ok ? "text-muted" : "text-danger"}`}>{review.sim.ok ? "Simulation passed." : review.sim.error}</p>
            {busy === "send" ? <p className="mt-2 animate-pulse text-sm text-muted" role="status">Sewing the stitches — approve in your wallet if asked, then confirming on Solana, usually under a minute. Nothing is sealed until it lands.</p> : null}
            <button
              type="button"
              className={`${stampedPrimary} mt-3 ${!review.sim.ok ? "grayscale opacity-40 saturate-0" : ""}`}
              disabled={!review.sim.ok || busy !== null}
              aria-disabled={!review.sim.ok || busy !== null}
              onClick={() => void confirm()}
            >
              {busy === "send" ? "Sewing…" : !review.sim.ok ? (review.sim.funds ? "Add SOL to continue" : "Create link unavailable") : `Sew ${formatRaw(review.plan.amountRaw, tokenDecimals(review.plan.token))} ${review.plan.token} shut`}
            </button>
            <p className="mt-3 text-center text-xs text-muted">0.5 SOL beta cap · Private DM only.</p>
            <GhostButton type="button" plain className="mt-2" onClick={reset} disabled={busy !== null}>
              Back
            </GhostButton>
          </section>
        ) : (
          <section>
            <LedgerRule
              left="Amount"
              right={
                <span className="flex items-center gap-2 text-sm" role="radiogroup" aria-label="Token">
                  {CLAIM_TOKENS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      role="radio"
                      aria-checked={token === t}
                      onClick={() => { setToken(t); setAmount(""); setCustom(false); }}
                      className={token === t ? "font-semibold text-[#f3e3bd] underline decoration-[#e0b86a] underline-offset-4" : "text-muted"}
                    >
                      {t}
                    </button>
                  ))}
                </span>
              }
            />
            {external && !keypair ? (
              <div className="mt-3 flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">From: {external.name} · {external.address.slice(0,4)}…{external.address.slice(-4)}</span>
                <button type="button" className="shrink-0 text-accent underline" onClick={() => { void disconnectWallet(external); setExternal(null); reset(); }}>Disconnect</button>
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted">From: SolPortal wallet</p>
            )}
            <div className="mt-3 grid grid-cols-4 gap-2" aria-label={`${token} amount presets`}>
              {claimPresets(token).map((preset) => (
                <ClaimTicketButton key={preset.label} label={preset.label}
                  primary={preset.label.replace(` ${token}`, "")} secondary={token}
                  selected={amount === preset.value && !custom}
                  onClick={() => { setAmount(preset.value); setCustom(false); }} />
              ))}
            </div>
            {custom ? (
              <>
                <label className="mt-3 block text-xs text-muted" htmlFor="claim-amount">Amount ({token})</label>
                <input
                  id="claim-amount"
                  inputMode="decimal"
                  autoComplete="off"
                  autoFocus
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(",", "."))}
                  placeholder="0.00"
                  className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-lg tabular-nums`}
                />
              </>
            ) : (
              <button type="button" className="mt-2 text-sm text-accent underline" onClick={() => { setCustom(true); setAmount(""); }}>
                Custom amount
              </button>
            )}
            {/* Designer 4 Premium Gold + Color plaque (Joe pick 2027-01-02):
                gold texting row, silver/black X row, wording unchanged. */}
            <div className="relative mt-4 rounded-[18px] border border-[#e0b86a]/55 bg-[linear-gradient(165deg,#2a1f0e_0%,#171106_45%,#0d0a05_100%)] p-4 shadow-[inset_0_1px_0_rgba(255,226,160,0.22),0_10px_28px_rgba(0,0,0,0.45)]" data-testid="claim-x-text-plaque">
              <span aria-hidden className="absolute top-1.5 left-1.5 h-3.5 w-3.5 rounded-tl-[10px] border-t border-l border-[#e0b86a]/70" />
              <span aria-hidden className="absolute top-1.5 right-1.5 h-3.5 w-3.5 rounded-tr-[10px] border-t border-r border-[#e0b86a]/70" />
              <span aria-hidden className="absolute bottom-1.5 left-1.5 h-3.5 w-3.5 rounded-bl-[10px] border-b border-l border-[#e0b86a]/70" />
              <span aria-hidden className="absolute right-1.5 bottom-1.5 h-3.5 w-3.5 rounded-br-[10px] border-r border-b border-[#e0b86a]/70" />
              <span aria-hidden className="absolute -top-[7px] left-1/2 -translate-x-1/2 bg-[#171106] px-2 text-[9px] text-[#e0b86a]">{"\u25c6"}</span>
              <label className="block" htmlFor="claim-contact-name">
                <span className="flex items-center gap-2 text-[15px] font-semibold text-[#f3ead8]"><span aria-hidden className="h-4 w-[3px] rounded bg-[#e0b86a]" />Who&apos;s this for?</span>
                <span className="mt-0.5 block pl-[11px] text-xs text-muted">(optional — Claim Link Contacts, stays on this device)</span>
              </label>
              <div className="relative mt-2">
                <span aria-hidden data-testid="claim-contact-medallion"
                  className={`absolute top-1/2 left-2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-sm font-bold ${contactName.trim()
                    ? "border border-[#8a6420] bg-[radial-gradient(circle_at_35%_30%,#ffe9b8,#e0b86a_55%,#a97e35)] text-[#2a1c05] shadow-[0_2px_8px_rgba(224,184,106,0.45)]"
                    : "border border-[#e0b86a]/50 bg-black/50 text-[#e0b86a]"}`}>
                  {contactName.trim() ? contactName.trim().slice(0, 1).toUpperCase() : "?"}
                </span>
                <input id="claim-contact-name" autoComplete="off" maxLength={32} value={contactName} onChange={(e) => setContactName(e.target.value)} placeholder="Mike"
                  className="h-12 w-full rounded-control border border-[#e0b86a]/60 bg-[linear-gradient(180deg,#241a0a,#120d05)] pr-3 pl-14 text-base text-[#f3ead8] shadow-[inset_0_1px_0_rgba(255,226,160,0.18)] outline-none placeholder:text-[#9a8a68] focus:border-[#e0b86a]" data-testid="claim-contact-name" />
              </div>
              <p className="mt-2.5 border-l-2 border-[#e0b86a]/70 pl-2.5 text-[13px] leading-relaxed text-pretty text-[#d8c9a8]"><strong className="text-[#f3e3bd]">Text them money.</strong> SolPortal remembers them — after they claim, you choose whether to save their address under this name. <strong className="text-[#f3e3bd]">Nothing saves silently.</strong></p>
              <div aria-hidden className="my-3.5 flex items-center gap-2.5">
                <span className="h-px flex-1 bg-gradient-to-r from-transparent via-[#e0b86a]/45 to-[#e0b86a]/45" />
                <span className="text-[8px] text-[#e0b86a]">{"\u25c6"}</span>
                <span className="h-px flex-1 bg-gradient-to-l from-transparent via-[#e0b86a]/45 to-[#e0b86a]/45" />
              </div>
              <XHandleSearchField plaque id="claim-handle" label="Search X name (optional — search sends what you type to X; recents stay on your phone)"
                value={handle} onChange={setHandle} placeholder="@friend" invalid={handleInvalid} />
              {handleInvalid ? <p className="mt-1 text-xs text-danger">Use an X handle like @friend.</p> : null}
              {handle && handleSuggestions.length ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {handleSuggestions.map((h) => (
                    <button
                      key={h}
                      type="button"
                      onClick={() => setHandle(h)}
                      className="flex h-9 items-center rounded-full border border-[#e0b86a]/50 px-3 text-sm text-[#f3e3bd]"
                    >
                      {h}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setRecentHandles([]);
                      try {
                        localStorage.removeItem(CLAIM_RECENT_HANDLES_KEY);
                      } catch {
                        /* already gone from the screen either way */
                      }
                    }}
                    className="h-9 px-1 text-xs text-muted underline"
                  >
                    Clear recent handles
                  </button>
                </div>
              ) : null}
            </div>
              <LedgerRule left="Take-back reminder" />
              <div className="mt-3 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Take-back reminder">
                {RECALL_EXPIRY_DAYS.map((d) => (
                  <ClaimTicketButton key={d} radio label={`${d} day${d === 1 ? "" : "s"}`}
                    primary={String(d)} secondary={d === 1 ? "Day" : "Days"}
                    selected={expiryDays === d} onClick={() => setExpiryDays(d)} />
                ))}
              </div>
              <p className="mt-2 text-xs text-pretty text-muted">After that, the link shows Take back now first when you open SolPortal. It does not return by itself — you tap take-back.</p>
            {amount && !limit.ok ? <p className="mt-2 text-xs text-danger">{limit.reason}</p> : null}
            <button
              type="button"
              className={`${stampedPrimary} mt-4 ${!amountRaw || handleInvalid ? "grayscale opacity-40 saturate-0" : ""}`}
              disabled={storeCorrupt || !limit.ok || !sender || busy !== null || handleInvalid}
              onClick={() => void startReview()}
            >
              {busy === "review" ? "Checking…" : amountRaw ? `Seal ${formatRaw(amountRaw, tokenDecimals(token))} ${token}` : "Choose an amount"}
            </button>
            <Honesty />
          </section>
        )}
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}

        {tab === "send" && saveCards.length ? (
          <section className="mt-6" data-testid="claim-contact-save-cards">
            {saveCards.map((card) => {
              const decision = contactSaveDecision(book, card.pending.name, card.address);
              return (
                <div key={card.pending.recordId} className={`${engravedGoldCard} mb-3 border border-[#e0b86a]/60 p-5`}>
                  <p className="font-mono text-[11px] tracking-[0.18em] text-[#e0b86a] uppercase">Claim Link Contacts</p>
                  <h2 style={SERIF} className="mt-2 text-[26px] leading-tight text-[#f3ead8]">{card.pending.name} claimed your Solana link.</h2>
                  <p className="mt-2 text-sm text-pretty text-muted">Address ending …{card.address.slice(-4)}. Save it under {card.pending.name} so next time you tap their name instead of pasting? A saved name only means that address claimed once — it is not proof of who they are.</p>
                  <p className="mt-2 font-mono text-[11px] break-all text-[#f3e3bd]">{card.address}</p>
                  {decision.kind === "conflict" ? (
                    <p className="mt-2 text-sm text-pretty text-[#f3e3bd]">You already have a {card.pending.name} saved, ending …{decision.existing.address.slice(-4)}. This claim came from a different address. Replace only if {card.pending.name} changed wallets.</p>
                  ) : null}
                  {decision.kind === "already" ? (
                    <p className="mt-2 text-sm text-pretty text-muted">That address is already saved{decision.existing.name ? ` as ${decision.existing.name}` : ""}.</p>
                  ) : null}
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    {decision.kind === "conflict" ? (
                      <button type="button" className={stampedPrimary} onClick={() => answerSaveCard(card, "replace")}>Replace {card.pending.name}</button>
                    ) : (
                      <button type="button" className={stampedPrimary} onClick={() => answerSaveCard(card, "save")}>Save contact</button>
                    )}
                    <button type="button" className="flex h-12 items-center justify-center rounded-control border border-line px-4 text-base text-muted" onClick={() => answerSaveCard(card, "not-them")}>Not them</button>
                  </div>
                </div>
              );
            })}
          </section>
        ) : null}

        {tab === "send" ? (
          <section className="mt-6" data-testid="claim-link-contacts">
            <h2 className="mb-2 px-1 font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Claim Link Contacts</h2>
            {contactsCorrupt ? (
              <div className={`${engravedGoldCard} p-5`}><p className="text-sm text-pretty text-muted">Saved contact names on this device could not be read, so nothing was changed. The saved data was left exactly as it is.</p></div>
            ) : book.filter((e) => e.name).length === 0 ? (
              <div className={`${engravedGoldCard} p-5`}>
                <p className="text-sm font-semibold">No contacts yet</p>
                <p className="mt-1 text-sm text-pretty text-muted">Add a name when you seal a link. After they claim, you choose whether to save them here. Contacts live on this device only — a new phone means contacts gone.</p>
              </div>
            ) : (
              <ul className={`${engravedGoldCard} overflow-hidden`}>
                {book.filter((e) => e.name).map((e) => (
                  <li key={e.address} className="flex items-center gap-2 border-b border-line/70 px-3.5 py-2.5 last:border-b-0">
                    <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full border border-[#e0b86a]/70 font-mono text-sm font-bold text-[#e0b86a]">{e.name!.slice(0, 1).toUpperCase()}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium">{e.name}</span>
                      <span className="block truncate font-mono text-xs text-muted">Solana · …{e.address.slice(-4)}</span>
                    </span>
                    <a href="/" className="flex h-9 shrink-0 items-center rounded-full border border-[#e0b86a]/60 px-3 text-xs font-semibold text-[#f3e3bd]">Send again</a>
                    <button type="button" aria-label={`Delete ${e.name}`} className="grid size-10 shrink-0 place-items-center rounded-full text-muted active:bg-surface-2" onClick={() => { removeFromAddressBook(e.address, isSolanaAddress); loadContacts(); setToast(`${e.name} deleted from Claim Link Contacts`); }}>
                      <X className="size-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 px-1 text-xs text-pretty text-muted">Send again opens Send — tap Saved and their name. A direct send has no take-back, unlike a claim link. Seal a fresh link instead when you want that window.</p>
          </section>
        ) : null}

        {tab === "send" ? (<section className="mt-6">
          <h2 className="mb-2 px-1 font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Your dispatches</h2>
          {links.length === 0 ? (
            <div className={`${engravedGoldCard} flex items-center gap-4 p-5`} data-testid="claim-links-empty">
<ClaimEnvelope state="open" className="w-20 shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-semibold">{storeCorrupt ? "Saved links can't be shown yet" : "No dispatches yet"}</p>
                <p className="mt-1 text-sm text-pretty text-muted">
                  {storeCorrupt ? "Until the store above is sorted. Nothing was deleted." : "Links you make show up here, on this device."}
                </p>
              </div>
            </div>
          ) : (
            <ul className={`${engravedGoldCard} overflow-hidden`}>
              {sortRecallFirst(links).map((r) => {
                const s = status[r.id];
                const label = claimRowLabel(s, r.takenBack);
                const actions = claimRowActions(s);
                const reminder = claimTakeBackReminder(r.createdAt, Date.now(), s?.kind === "unclaimed");
                return (
                  <li key={r.id} className="flex items-center gap-1 border-b border-line/70 px-3.5 py-2 last:border-b-0">
                    <button
                      type="button"
                      aria-label={`Details and proof for ${r.restored ? "a restored link" : `${r.amount} ${r.token}`}, ${label}`}
                      className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left"
                      onClick={() => void openDetail(r)}
                    >
                    <Link2 className="size-5 shrink-0 text-muted" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-medium">
                        {r.restored ? "Restored link" : `${r.amount} ${r.token}`}
                        {r.network === "devnet" ? <span className="ml-2 text-xs text-muted">devnet</span> : <span className="ml-2 text-xs text-[#e0b86a]">mainnet beta</span>}
                      </span>
                      <span className={`block truncate text-xs ${s?.kind === "error" ? "text-danger" : "text-muted"}`} aria-live="polite" data-testid="claim-row-status">
                        {r.takenBack ? "RECALLED · " : ""}{label} · {claimRowAge(r.createdAt, Date.now())}
                        {pendingById.get(r.id) ? ` · For ${pendingById.get(r.id)!.name} · waiting to claim` : ""}
                        {r.handle ? ` · ${r.handle}` : ""}
                        {r.note ? ` · ${r.note}` : ""}
                      </span>
                      {r.expiresAt !== undefined && Date.now() >= r.expiresAt && !r.takenBack ? <span className="mt-0.5 block text-xs font-semibold text-[#e0b86a]">Expired — take back now. It does not return by itself.</span> : reminder ? <span className="mt-0.5 block text-xs font-medium text-[#e0b86a]">{reminder}</span> : null}
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
                    </button>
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
        </section>) : null}

        {tab === "send" ? (<section className="mt-6">
          <h2 className="mb-2 px-1 font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Restore take-back</h2>
          <div className={`${engravedGoldCard} p-5`}>
            <p className="text-sm text-pretty text-muted">Switched devices or cleared browser data? Unlock the same wallet you made the links with, then restore. Signing does not move money.</p>
            <button type="button" disabled={storeCorrupt || !sender} onClick={() => void restoreWithWallet()} className={`${stampedPrimary} mt-3 disabled:opacity-40`}>Restore with my wallet</button>
            <p className="mt-4 text-sm text-pretty text-muted">No wallet save? Paste that link&apos;s take-back code instead. Keep it private — anyone with it can take back or claim the link.</p>
            <label className="mt-3 block text-xs text-muted" htmlFor="claim-restore-code">Take-back code</label>
            <textarea id="claim-restore-code" value={restoreCode} onChange={(e) => setRestoreCode(e.target.value)} placeholder="SPB1-XXXX-XXXX-…" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} rows={3} className={`${engravedInsetTray} mt-1 w-full px-3 py-2 font-mono text-sm break-all`} />
            <button type="button" disabled={!restoreCode.trim() || storeCorrupt} onClick={() => void restoreBackupCode()} className={`${stampedPrimary} mt-3 disabled:opacity-40`}>Restore take-back</button>
            {restoreMsg ? <p className="mt-3 text-sm text-pretty text-muted" aria-live="polite">{restoreMsg}</p> : null}
            <div className="mt-5 border-t border-line/60 pt-4" data-testid="claim-delivery-doors">
              <p className="text-sm font-semibold text-[#f3ead8]">Other ways to get your encrypted copy back</p>
              <p className="mt-1 text-xs text-pretty text-muted">Coming later. These only deliver the encrypted copy — a code or message alone can never take back or claim a link. Your wallet signature is still required.</p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                {["Passkey", "Email", "Telegram", "Text message"].map((door) => (
                  <button key={door} type="button" disabled aria-disabled="true" className="h-11 rounded-control border border-line text-sm text-muted opacity-60">{door} · coming</button>
                ))}
              </div>
            </div>
          </div>
        </section>) : null}

        {tab === "send" ? (<section className="mt-6">
          <button type="button" aria-expanded={showAdvancedBackup} onClick={() => setShowAdvancedBackup((v) => !v)} className="flex min-h-11 w-full items-center justify-between px-1 font-mono text-[11px] tracking-[0.14em] text-muted uppercase">
            <span>Advanced: backup all links</span>
            <span aria-hidden>{showAdvancedBackup ? "−" : "+"}</span>
          </button>
          {showAdvancedBackup ? (<div className={`${engravedGoldCard} p-5`}>
            <p className="text-sm text-pretty text-muted">One encrypted file for all your links, for moving take-back to a new device. Anyone with the file and passphrase can claim these links — keep both private.</p>
            <PasswordField name="backup-passphrase" value={backupPass} onChange={(e) => setBackupPass(e.target.value)} placeholder="Backup passphrase (16+ characters to export)" aria-label="Backup passphrase" autoComplete="new-password" className="mt-3 h-12 w-full rounded-control border border-line bg-transparent px-3 text-base" />
            <PasswordField name="backup-passphrase-confirm" value={backupPass2} onChange={(e) => setBackupPass2(e.target.value)} placeholder="Confirm passphrase to export" aria-label="Confirm backup passphrase" autoComplete="new-password" className="mt-3 h-12 w-full rounded-control border border-line bg-transparent px-3 text-base" />
            <button type="button" disabled={!links.length || backupPass.length < 16 || backupPass !== backupPass2} onClick={() => void exportRecallBackup()} className={`${stampedPrimary} mt-3 disabled:opacity-40`}>Export encrypted recall backup</button>
            <label className="mt-3 flex h-12 cursor-pointer items-center justify-center rounded-control border border-[#e0b86a]/70 px-4 text-base text-[#f3e3bd]">
              Import recall backup
              <input type="file" accept="application/json,.json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importRecallBackup(f); e.target.value = ""; }} />
            </label>
            {backupMsg ? <p className="mt-3 text-sm text-pretty text-muted" aria-live="polite">{backupMsg}</p> : null}
          </div>) : null}
        </section>) : null}
        {referralsOn ? <InviteCard address={referralAddress} /> : null}
      </div>

      {detail ? (
        <div className="fixed inset-0 z-50 flex items-end bg-black/60" role="dialog" aria-modal="true" aria-label="Dispatch details and proof" onClick={closeDetail}>
          <div className={`${engravedGoldCard} max-h-[88dvh] w-full overflow-y-auto rounded-b-none p-5 pb-[max(env(safe-area-inset-bottom),1.25rem)]`} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-mono text-[11px] tracking-[0.18em] text-[#e0b86a] uppercase">Dispatch proof</p>
                <p className="mt-1 text-xl font-semibold" style={SERIF}>{detail.restored ? "Restored link" : `${detail.amount} ${detail.token}`}</p>
                <p className="mt-0.5 text-sm text-muted">
                  {detail.takenBack ? "RECALLED · " : ""}{claimRowLabel(status[detail.id], detail.takenBack)}
                  {detail.network === "devnet" ? " · devnet" : " · mainnet beta"}
                </p>
                {detail.handle ? <p className="mt-0.5 truncate text-sm text-muted">Labelled for {detail.handle}</p> : null}
                {detail.note ? <p className="mt-0.5 truncate text-sm text-muted">{detail.note}</p> : null}
                <p className="mt-0.5 text-xs text-muted">Made {new Date(detail.createdAt).toLocaleString()}</p>
              </div>
              <button type="button" aria-label="Close details" className="-m-1 grid size-11 shrink-0 place-items-center text-muted" onClick={closeDetail}>
                <X className="size-5" aria-hidden />
              </button>
            </div>
            {proof.kind === "loading" ? <p className="mt-4 text-sm text-muted" aria-live="polite">Finding transactions…</p> : null}
            {proof.kind === "error" ? <p className="mt-4 text-sm text-danger">Couldn&apos;t load transactions. Check your connection and tap the row again.</p> : null}
            {proof.kind === "ready" || proof.kind === "partial" ? (
              <div className="mt-4 space-y-3">
                {proof.kind === "partial" ? (
                  <p className="text-sm text-danger">Couldn&apos;t load every transaction. What&apos;s saved on this device is below — tap the row again to retry.</p>
                ) : null}
                {([
                  {
                    label: "Sealed (funding) transaction",
                    sig: proof.funding,
                    missing: proof.kind === "partial" ? "Sealed transaction couldn't load — tap the row again." : "Sealed transaction not found yet.",
                  },
                  {
                    label: detail.takenBack ? "Taken-back transaction" : "Claim transaction",
                    sig: proof.sweep,
                    missing:
                      proof.kind === "partial"
                        ? `${detail.takenBack ? "Taken-back" : "Claim"} transaction couldn't load — tap the row again.`
                        : detail.takenBack || status[detail.id]?.kind === "empty"
                          ? "Claim transaction not found yet."
                          : "Not claimed yet.",
                  },
                ] as const).map((row) => {
                  const url = solscanTxUrl(detail.network, row.sig);
                  return (
                    <div key={row.label} className={`${engravedInsetTray} p-3`}>
                      <p className="text-xs font-medium tracking-wide text-muted uppercase">{row.label}</p>
                      {url ? (
                        <div className="mt-2 flex gap-2">
                          <a href={url} target="_blank" rel="noreferrer" className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-control border border-[#e0b86a]/70 text-sm font-semibold text-[#e0b86a]">
                            View on Solscan <ExternalLink className="size-4" aria-hidden />
                          </a>
                          <button type="button" className="flex h-11 items-center gap-1.5 rounded-control border border-line px-3 text-sm" onClick={() => void copy(url, "Solscan link", "Solscan link copied")}>
                            <Copy className="size-4" aria-hidden /> Copy link
                          </button>
                        </div>
                      ) : (
                        <p className="mt-1 text-sm text-muted">{row.missing}</p>
                      )}
                    </div>
                  );
                })}
                {(() => {
                  const text = claimProofText({
                    amount: detail.amount,
                    token: detail.token,
                    network: detail.network,
                    statusLabel: detail.takenBack ? "Taken back" : proof.sweep || status[detail.id]?.kind === "empty" ? "Claimed" : status[detail.id]?.kind === "unclaimed" ? "Waiting to be claimed" : "Sealed",
                    handle: detail.handle,
                    fundingSignature: proof.funding,
                    sweepSignature: proof.sweep,
                    sweepLabel: detail.takenBack ? "Taken-back transaction" : "Claim transaction",
                  });
                  return text ? (
                    <button type="button" className={stampedPrimary} onClick={() => void copy(text, "Proof", "Proof copied")}>
                      <Copy className="mr-2 size-4" aria-hidden /> Copy proof
                    </button>
                  ) : null;
                })()}
                {detail.restored ? <p className="text-xs text-pretty text-muted">Restored from a take-back code. The amount is not in the code, so none is shown — the status above reads from Solana.</p> : null}
                <p className="text-center text-xs text-muted">Proof shows the money moved. The label is not identity proof — anyone holding the private link could claim it.</p>
              </div>
            ) : null}
            {!detail.takenBack ? (
              <div className="mt-4 border-t border-line/60 pt-4">
                {detailCode ? (
                  <>
                    <h3 className="text-base font-semibold text-[#f3ead8]">Your take-back code</h3>
                    <p className="mt-1 text-sm text-pretty text-muted">Keep this code private. Anyone with it can take back or claim this link. If you lose it and clear browser data, take-back is gone.</p>
                    <p className="mt-3 font-mono text-[13px] leading-relaxed break-all text-[#f3e3bd] select-all">{detailCode}</p>
                    <button type="button" className={`${stampedPrimary} mt-3`} onClick={() => void copy(detailCode, "Your take-back code", "Take-back code copied", { sensitive: true })}>
                      <Copy className="mr-2 size-4" aria-hidden /> Copy take-back code
                    </button>
                  </>
                ) : (
                  <button type="button" className="flex h-11 w-full items-center justify-center rounded-control border border-line text-sm text-muted" onClick={() => void showDetailCode(detail)}>
                    Show take-back code
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {fallbackUi}
    </div>
  );
}

/**
 * Telegram guard: claim links are a Solana extra (solanaExtras: false in Telegram, TON-first policy),
 * so the sender refuses inside the Mini App however it was reached — More allowlist or the direct
 * /claim-links route. Hiding the door is not excluding it; the inner sender never mounts in Telegram.
 */
export default function ClaimLinksPage({ initialChain }: { initialChain?: ClaimLinksChain } = {}) {
  const telegram = useTelegramMode();
  if (!telegram) return <ClaimLinksSender initialChain={initialChain} />;
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="text-base text-pretty text-fg">Claim links aren&apos;t available in Telegram.</p>
      <p className="text-sm text-pretty text-muted">Open SolPortal in your browser to send SOL, USDC, BONK, PUMP, ETH, BNB or BTC with a sealed link. GRAM claim links live in Telegram.</p>
      <a href="/" className="flex h-12 items-center justify-center rounded-control bg-accent px-6 text-base font-bold text-on-accent">
        Back to wallet
      </a>
    </main>
  );
}
