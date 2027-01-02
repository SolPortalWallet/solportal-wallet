// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim Links > BNB Chain: seal BNB in a bearer link, take it back
 * until claimed. Two-leg funding (pinned 0.5% fee + envelope with
 * gas reserve), link revealed only after both legs confirm.
 * Record saved sealed + funding-pending BEFORE broadcast; a
 * partial/unknown outcome keeps the dispatch row as recovery
 * (check envelope / take back), never a revealed link.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, RefreshCw, Undo2 } from "lucide-react";
import { ed25519 } from "@noble/curves/ed25519.js";
import { engravedGoldButton, engravedGoldCard, engravedInsetTray } from "@/components/vela/ui";
import { ClaimEnvelope } from "@/components/vela/claim-envelope";
import { ClaimTicketButton } from "@/components/vela/claim-stamp-controls";
import { claimRowAge } from "@/lib/vela/claim-design";
import { BNB_CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/bnb-claim-envelope-asset";
import { useCopy } from "@/components/vela/copy-fallback";
import { useWalletNetwork } from "@/lib/vela/network";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import {
  BNB_CLAIM_EXPIRY_COPY, BNB_CLAIM_EXPIRY_DAYS, encodeBnbClaimFragment,
  bnbClaimExpiryMs, newBnbClaimKey,
} from "@/lib/vela/bnb-claim-link";
import { BNB_CLAIM_FEE_WALLET, formatBnb, parseBnb } from "@/lib/vela/eth-send";
import { buildBnbClaimUrl, bnbEnvelopeAddress, readBnbEnvelope, resumeBnbClaimFunding, sweepBnbEnvelope } from "@/lib/vela/bnb-claim-client";
import { decodeBnbClaimFragment } from "@/lib/vela/bnb-claim-link";
import {
  BNB_CLAIM_LINKS_KEY,
  addBnbClaimRecord, addBnbClaimRecordsBatch, assertBnbClaimStoreWritable,
  readBnbClaimState, updateBnbClaimRecord, validBnbClaimRecord,
  type BnbClaimRecord, type BnbClaimSecret,
} from "@/lib/vela/bnb-claim-store";
import { openClaimFragmentDevice, sealClaimFragmentDevice } from "@/lib/vela/claim-device-seal";
import {
  decryptBnbRecallEntry, encryptBnbRecallEntry, recallAuthMessage, recallB64,
  recallKeyMessage, validRecallEntry,
} from "@/lib/vela/claim-recall-index";
import {
  buildBnbClaimRequestUrl, directReviewConfirmable, bnbClaimRequestMessage, bnbClaimRequestPostOnXUrl,
  validateBnbClaimRequest, type BnbClaimRequest,
} from "@/lib/vela/bnb-claim-request";
import {
  bnbClaimBackupCodeFromFragment, isBtcClaimBackupCodeText, isEthClaimBackupCodeText, isSolanaClaimBackupCodeText,
  parseBnbClaimBackupCode, restoredBnbClaimRecord,
} from "@/lib/vela/bnb-claim-backup-code";
import {
  REQUEST_OUTGOING_KEY, REQUEST_RECEIPTS_KEY,
  addOutgoingRequest, addPreparedReceipt, captureSignedReceiptTx, ensureMintedRequest, formatReceiptText,
  matchReceiptText, mintedFromOutgoing, mintedRequestUsable, newReceiptId, oldRequestFingerprint,
  parseReceiptText, readOutgoingRequests, readRequestReceipts, receiptFailureStatus,
  receiptForDirect, receiptForSeal, receiptTextFields, reconcileBnbSealReceipts, removeActiveReceiptsForReference,
  removeOutgoingRequest, requestAddressEqual, requestDoorGuard, requestExpired,
  shortRequestReference, updateReceiptStatus,
  type MintedRequest, type OutgoingRequest, type ReceiptAttemptStage,
  type ReceiptMatch, type ReceiptStatus, type RequestReceipt,
} from "@/lib/vela/request-reference";

const stampedPrimary = `flex h-12 w-full items-center justify-center rounded-control px-4 text-base ${engravedGoldButton}`;
const SERIF = { fontFamily: "Georgia, 'Times New Roman', serif" } as const;
const BNB_HONESTY =
  "Anyone with the link can claim it \u00b7 0.2 BNB + 0.5 SOL value cap \u00b7 0.5% fee on top \u00b7 Private DM only.";
const BNB_PRESETS = ["0.001", "0.005", "0.01"] as const;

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

/** BNB Sealed Dispatch envelope: gold BNB stamp + 0.2 BNB CAP postmark baked into the art; amount stamps on after a tap. */
function BnbEnvelopePhoto({ amountLabel, className = "" }: { amountLabel?: string | null; className?: string }) {
  return (
    <div className={`relative ${className}`} data-testid="bnb-claim-envelope-photo">
      <img
        src={BNB_CLAIM_ENVELOPE_DATA_URL}
        alt="Black envelope with a gold BNB stamp and flame wax seal"
        className="w-full [mask-image:radial-gradient(ellipse_88%_88%_at_50%_50%,black_60%,transparent_98%)]"
        draggable={false}
      />
      {amountLabel ? (
        <span aria-hidden className="absolute bottom-[13%] left-[6%] -rotate-6 border border-dashed border-[#e0b86a]/80 bg-black/55 px-2.5 py-1.5 font-mono text-xs font-bold tracking-widest text-[#f3e3bd]">
          {amountLabel}
        </span>
      ) : null}
    </div>
  );
}

type Prepared = Awaited<ReturnType<Awaited<ReturnType<typeof loadMainnet>>["prepareBnbClaimFund"]>>;

async function sealFragment(fragment: string, envelopeAddress: string): Promise<BnbClaimSecret> {
  const m = await loadMainnet();
  if (m.deviceSealReady()) return { kind: "sealed", blob: await m.sealDeviceData(fragment) };
  return { kind: "device", blob: await sealClaimFragmentDevice(fragment, envelopeAddress) };
}
async function openFragment(secret: BnbClaimSecret, envelopeAddress: string): Promise<string> {
  if (secret.kind === "device") return openClaimFragmentDevice(secret.blob, envelopeAddress);
  const m = await loadMainnet();
  if (!m.deviceSealReady()) throw new Error("Unlock SolPortal to open this link.");
  return m.openDeviceData(secret.blob);
}

/** Payer receipt card: public facts only, copy/download as plain text. Separate tap from any claim link. */
function BnbReceiptCard({ receipt, copy, sealNote = false }: {
  receipt: RequestReceipt;
  copy: (text: string, label: string, done?: string) => Promise<boolean>;
  sealNote?: boolean;
}) {
  const text = formatReceiptText(receiptTextFields(receipt));
  return (
    <div className="mt-4 rounded-control border border-[#e0b86a]/50 p-4 text-left" data-testid="bnb-request-receipt">
      <p className="font-mono text-[11px] tracking-[0.22em] text-[#e0b86a] uppercase">Request receipt</p>
      <p className="mt-2 text-sm text-pretty text-muted">
        {receipt.reference
          ? <>Reference <span className="font-mono text-[#f3e3bd]">{shortRequestReference(receipt.reference)}</span> · {receipt.amount} {receipt.asset} · {receipt.status}</>
          : <>No reference — old request link · {receipt.amount} {receipt.asset} · {receipt.status}</>}
      </p>
      {receipt.tx ? (
        <a href={`https://bscscan.com/tx/${receipt.tx}`} target="_blank" rel="noreferrer" className="mt-1 block text-sm text-accent underline">View on BscScan</a>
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

export function BnbClaimSender({ requestFrom = null, requestPreviewMismatch = false }: {
  requestFrom?: BnbClaimRequest | null;
  requestPreviewMismatch?: boolean;
} = {}) {
  const { keypair, vault } = useWalletNetwork();
  const { copy, copyLater, fallbackUi } = useCopy();
  const [tab, setTab] = useState<"send" | "request">("send");
  const [amount, setAmount] = useState(requestFrom?.amount ?? "");
  const [custom, setCustom] = useState(Boolean(requestFrom));
  const [reqAmount, setReqAmount] = useState("");
  const [reqHandle, setReqHandle] = useState("");
  const [reqNote, setReqNote] = useState("");
  const [reqDirect, setReqDirect] = useState(false);
  const [reqAddress, setReqAddress] = useState("");
  const [ownBnb, setOwnBnb] = useState<string | null>(null);
  const [directReview, setDirectReview] = useState<Awaited<ReturnType<Awaited<ReturnType<typeof loadMainnet>>["prepareBnbSend"]>> | null>(null);
  const [directPaid, setDirectPaid] = useState<string | null>(null);
  const [directAmbiguous, setDirectAmbiguous] = useState<string | null>(null);
  // A direct review confirms once: after its signer attempt starts, a
  // pay-again needs a fresh review (fresh signer intent), never the same one.
  const [directReviewSpent, setDirectReviewSpent] = useState(false);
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
  const [expiryDays, setExpiryDays] = useState<number>(7);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const pendingRef = useRef<{ fragment: string; record: BnbClaimRecord } | null>(null);
  const [made, setMade] = useState<{ amount: string; record: BnbClaimRecord; fragment: string; backupCode: string | null } | null>(null);
  const [restoreCode, setRestoreCode] = useState("");
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null);
  const [detailCode, setDetailCode] = useState<{ id: string; code: string } | null>(null);
  const detailCodeSeq = useRef(0);
  const [records, setRecords] = useState<BnbClaimRecord[]>([]);
  const [corrupt, setCorrupt] = useState(false);
  const [status, setStatus] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [backReview, setBackReview] = useState<{ record: BnbClaimRecord; balanceWei: bigint; gasMaxWei: bigint } | null>(null);
  const sender = keypair?.publicKey.toBase58() ?? null;

  /** Reads device-only outgoing requests + payer receipts; corrupt reads as corrupt, never empty. */
  const loadRequestRecords = useCallback((claimRecs: BnbClaimRecord[]): { outgoing: OutgoingRequest[]; receipts: RequestReceipt[] } => {
    // A seal receipt left prepared/ambiguous by a closed tab reconciles
    // from its claim record once funding is confirmed, on every load.
    try { reconcileBnbSealReceipts(localStorage, claimRecs); } catch { /* corrupt receipt store reads as corrupt below */ }
    const out = readOutgoingRequests(localStorage);
    setOutgoingCorrupt(out.kind === "corrupt");
    const outRecords = out.kind === "corrupt" ? [] : out.records;
    setOutgoing(outRecords);
    const rec = readRequestReceipts(localStorage);
    setReceiptCorrupt(rec.kind === "corrupt");
    const recRecords = rec.kind === "corrupt" ? [] : rec.records;
    setReceipts(recRecords);
    // A receipt deleted (here or in another tab) stops being the active one.
    setActiveReceipt((prev) => (prev ? recRecords.find((r) => r.id === prev.id) ?? null : prev));
    return { outgoing: outRecords, receipts: recRecords };
  }, []);
  const load = useCallback(() => {
    const state = readBnbClaimState(localStorage);
    setCorrupt(state.kind === "corrupt");
    const recs = state.kind === "corrupt" ? [] : state.records;
    setRecords(recs);
    loadRequestRecords(recs);
    return recs;
  }, [loadRequestRecords]);
  useEffect(() => { load(); }, [load]);
  // Another tab paying (or deleting) must re-arm this tab's guard: refresh
  // on storage events, focus, and becoming visible again.
  useEffect(() => {
    const refresh = () => { load(); };
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === REQUEST_RECEIPTS_KEY || e.key === REQUEST_OUTGOING_KEY || e.key === BNB_CLAIM_LINKS_KEY) refresh();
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
  }, [load]);
  useEffect(() => {
    if (!vault || !keypair) { setOwnBnb(null); return; }
    let live = true;
    void loadMainnet().then((m) => m.getMultichainAddresses()).then((r) => {
      if (live) setOwnBnb(r.kind === "ok" ? r.addresses.evm : null);
    }).catch(() => { if (live) setOwnBnb(null); });
    return () => { live = false; };
  }, [vault, keypair]);

  // Payer guards for the opened BNB request. The already-paid guard is
  // this-device only: another device or payer can still pay, and the copy
  // must never claim the request is single-use. Own receipt exempts the
  // guard only while its attempt is in flight; when the attempt ends
  // (paid, ambiguous, back, seal another, reload) the guard re-arms.
  const requestIsExpired = requestFrom ? requestExpired(requestFrom.expiresAt, Date.now()) : false;
  const attemptInFlight = busy === "seal" || busy === "direct-send";
  const { payerReceipts, alreadyPaidGuard, expiredGuard, doorsBlocked } = requestDoorGuard({
    receipts, reference: requestFrom?.reference ?? null, expired: requestIsExpired,
    payAgainAck, expiredAck, attemptInFlight, attemptReceiptId: activeReceipt?.id ?? null,
  });
  const oldWarnReceipt = requestFrom && !requestFrom.reference
    ? receipts.find((r) => r.status !== "failed-known" && r.fingerprint === oldRequestFingerprint({
        chain: "bnb-chain", asset: "BNB", amount: requestFrom.amount, address: requestFrom.address,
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
        v: 1, id: newReceiptId(), reference: requestFrom.reference, chain: "bnb-chain",
        asset: "BNB", amount: requestFrom.amount, mode: fields.mode,
        from: fields.from, to: fields.to, envelope: fields.envelope,
        claimRecordId: fields.claimRecordId, tx: null, status: "prepared",
        fingerprint: requestFrom.reference ? null : oldRequestFingerprint({
          chain: "bnb-chain", asset: "BNB", amount: requestFrom.amount, address: requestFrom.address,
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
      load();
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
      load();
    } catch {
      setReceiptWarn("The payment evidence stands, but its receipt on this device could not be updated. Keep the transaction link yourself.");
    }
  }

  async function review() {
    if (busy) return;
    setError(null); setMsg(null); setActiveReceipt(null);
    if (requestFrom && doorsBlocked) return setError("Check the request warning above first. Nothing was sent.");
    const amountWei = parseBnb(amount);
    if (amountWei === null) return setError("Enter an BNB amount like 0.001. Nothing was sent.");
    // A seal that does not match the referenced request can never become
    // its receipt: refuse before any BNB Chain read or broadcast.
    if (requestFrom?.reference && amountWei !== parseBnb(requestFrom.amount))
      return setError(`This seal does not match the request (${requestFrom.amount} BNB), so nothing was sent. Seal the requested amount, or make your own link from Send.`);
    setBusy("review");
    try {
      assertBnbClaimStoreWritable(localStorage);
      const key = newBnbClaimKey();
      try {
        const envelopeAddress = await bnbEnvelopeAddress(key);
        const fragment = encodeBnbClaimFragment(key);
        const m = await loadMainnet();
        const p = await m.prepareBnbClaimFund({
          envelopeAddress, feeDestination: BNB_CLAIM_FEE_WALLET,
          amountWei, reviewExpiresAtMs: Date.now() + 10 * 60_000,
        });
        const createdAt = Date.now();
        const expiresAt = bnbClaimExpiryMs(createdAt, expiryDays);
        if (!expiresAt) throw new Error("Pick an expiry reminder. Nothing was sent.");
        const record: BnbClaimRecord = {
          v: 1, id: envelopeAddress, chain: "bnb-chain",
          amountWei: amountWei.toString(), senderAddress: p.from,
          createdAt, expiresAt, funding: "pending", takenBack: false,
          secret: await sealFragment(fragment, envelopeAddress),
        };
        if (!validBnbClaimRecord(record)) throw new Error("This BNB claim link record could not be saved. Nothing was sent.");
        pendingRef.current = { fragment, record };
        setPrepared(p);
      } finally {
        key.fill(0);
      }
    } catch (e) {
      pendingRef.current = null;
      setError(await mainnetErrText(e));
    } finally { setBusy(null); }
  }

  async function seal() {
    const pending = pendingRef.current;
    if (!prepared || !pending || busy) return;
    // No stale receipt rides into this attempt: a mismatch seal prepares
    // none, and the made screen binds its receipt to this envelope anyway.
    setBusy("seal"); setError(null); setActiveReceipt(null);
    let receiptRec: RequestReceipt | null = null;
    // Structural stage, never error text: failed-known requires proof the
    // payment was never broadcast (see receiptFailureStatus). The signed
    // legs callback is that boundary — before it, nothing was broadcast;
    // after it, the envelope leg may land or be resumed.
    let stage: ReceiptAttemptStage = "pre-broadcast";
    let envelopeHash: string | null = null;
    try {
      if (requestFrom && doorsBlocked)
        throw new Error("Check the request warning first — go Back to see it and confirm there. Nothing was sent.");
      const requestMismatch = requestFrom !== null &&
        prepared.intent.amountWei !== parseBnb(requestFrom.amount);
      if (requestMismatch && requestFrom?.reference)
        throw new Error(`This seal does not match the request (${requestFrom.amount} BNB), so nothing was sent. Seal the requested amount, or make your own link from Send.`);
      if (requestMismatch)
        setReceiptWarn("This seal does not match the old request link, so no receipt will pair them. The sealed link still works on its own.");
      // Prepared receipt BEFORE the claim record: a referenced refusal here
      // leaves no orphan claim record, and the receipt is saved before any
      // funding broadcast. Public envelope + claim record id only, never
      // the claim link or secret.
      if (requestFrom && !requestMismatch) {
        receiptRec = prepareReceipt({ mode: "seal", from: prepared.from, to: null, envelope: pending.record.id, claimRecordId: pending.record.id });
      }
      // Saved sealed + pending before any money moves.
      addBnbClaimRecord(localStorage, pending.record);
      load();
      const m = await loadMainnet();
      const hashes = await m.signAndSendBnbClaimFund(prepared, (h) => {
        stage = "broadcast-unknown";
        envelopeHash = h.envelopeHash;
        // Capture the envelope hash as soon as the signed legs exist,
        // before broadcast, so a closed tab never loses it.
        moveReceipt(receiptRec, "prepared", h.envelopeHash);
        try { updateBnbClaimRecord(localStorage, pending.record.id, h); } catch { /* row stays pending */ }
      });
      updateBnbClaimRecord(localStorage, pending.record.id, { funding: "confirmed", ...hashes });
      moveReceipt(receiptRec, "confirmed", hashes.envelopeHash);
      const record = { ...pending.record, funding: "confirmed" as const, ...hashes };
      setDirectReview(null);
      setMade({
        amount: formatBnb(BigInt(record.amountWei)), record, fragment: pending.fragment,
        backupCode: bnbClaimBackupCodeFromFragment(pending.fragment, record),
      });
      setPrepared(null);
      pendingRef.current = null;
      load();
    } catch (e) {
      // Failed-known only on structural proof of non-broadcast; a seal that
      // may have landed (or can be resumed) stays ambiguous with its hash.
      if (receiptRec) {
        const failure = receiptFailureStatus(stage, envelopeHash);
        moveReceipt(receiptRec, failure.status, failure.tx);
      }
      // Link NOT revealed. Pending row is the recovery path.
      setError(`${await mainnetErrText(e)} The link was not revealed — check the dispatch below, or take the envelope back.`);
      setPrepared(null);
      pendingRef.current = null;
      load();
    } finally { setBusy(null); }
  }

  function copyRecord(r: BnbClaimRecord) {
    void copyLater(async () => buildBnbClaimUrl(await openFragment(r.secret, r.id)),
      "Your BNB claim link", "BNB claim link copied", { sensitive: true });
  }

  async function check(r: BnbClaimRecord) {
    setBusy(`check:${r.id}`);
    try {
      const state = await readBnbEnvelope(r.id);
      setStatus((s) => ({
        ...s,
        [r.id]: state.balanceWei === 0n
          ? (r.takenBack ? "Taken back" : "Empty — claimed or taken back")
          : `${formatBnb(state.balanceWei)} BNB in envelope · waiting`,
      }));
    } catch (e) {
      setStatus((s) => ({ ...s, [r.id]: e instanceof Error ? e.message : "Couldn't read BNB Chain." }));
    } finally { setBusy(null); }
  }

  async function reviewTakeBack(r: BnbClaimRecord) {
    setBusy(`back:${r.id}`); setError(null);
    try {
      const state = await readBnbEnvelope(r.id);
      if (state.balanceWei === 0n) throw new Error("This envelope is already empty — claimed or taken back.");
      setBackReview({ record: r, balanceWei: state.balanceWei, gasMaxWei: 21_000n * state.maxFeePerGas });
    } catch (e) {
      setError(await mainnetErrText(e));
    } finally { setBusy(null); }
  }

  async function takeBack(r: BnbClaimRecord) {
    setBusy(`back:${r.id}`); setError(null);
    try {
      const fragment = await openFragment(r.secret, r.id);
      const state = await readBnbEnvelope(r.id);
      if (state.balanceWei === 0n) throw new Error("This envelope is already empty — claimed or taken back.");
      const result = await sweepBnbEnvelope({ fragment, destination: r.senderAddress, reviewed: state });
      updateBnbClaimRecord(localStorage, r.id, { takenBack: result.remainderWei === 0n, sweepHash: result.hash });
      setMsg(result.remainderWei > 0n
        ? `Took back ${formatBnb(result.valueWei)} BNB. ${formatBnb(result.remainderWei)} BNB remains — take back again for the rest.`
        : `Took back ${formatBnb(result.valueWei)} BNB to your BNB Chain address.`);
      setBackReview(null);
      load();
      void check(r);
    } catch (e) {
      setError(await mainnetErrText(e));
    } finally { setBusy(null); }
  }

  async function startDirectPay() {
    if (!requestFrom?.address || busy) return;
    if (doorsBlocked) return setError("Check the request warning above first. Nothing was sent.");
    if (ownBnb && ownBnb.toLowerCase() === requestFrom.address.toLowerCase())
      return setError("That's your own BNB Chain address — nothing to pay.");
    setBusy("direct-review"); setError(null);
    try {
      const amountWei = parseBnb(requestFrom.amount);
      if (amountWei === null) throw new Error("That request amount isn't valid. Nothing was sent.");
      const m = await loadMainnet();
      const review = await m.prepareBnbSend({
        destination: requestFrom.address, amountWei, expiresAtMs: Date.now() + 10 * 60_000,
      });
      // Fresh review, fresh signer intent: the prior attempt's ambiguous
      // card and receipt no longer gate this one (the guard receipt above
      // still shows until the pay-again acknowledgement).
      setDirectAmbiguous(null);
      setActiveReceipt(null);
      setDirectReviewSpent(false);
      setDirectReview(review);
    } catch (e) { setError(await mainnetErrText(e)); } finally { setBusy(null); }
  }
  async function confirmDirectPay() {
    if (!directReview || busy || !requestFrom?.address) return;
    if (directReviewSpent) return setError("That review was already used. Review again before paying — nothing was sent.");
    setBusy("direct-send"); setError(null);
    let receiptRec: RequestReceipt | null = null;
    // Structural stage: the signer's onSigned callback is the boundary.
    // Before it, nothing was broadcast (signer refusals and a receipt
    // capture failure abort pre-broadcast); after it, broadcast may land
    // or its outcome may be unknown, with the hash already on the receipt.
    let stage: ReceiptAttemptStage = "pre-broadcast";
    let signedHash: string | null = null;
    const onSigned = (hash: string) => {
      if (receiptRec) {
        // Referenced: a capture failure throws, the signer aborts before
        // broadcast, and this attempt is failed-known below. Old link:
        // warn and proceed, keeping the hash in memory for the card.
        const captured = captureSignedReceiptTx(localStorage, receiptRec, hash, {
          referenced: Boolean(requestFrom.reference),
        });
        if (captured) setActiveReceipt(captured);
        else setReceiptWarn("This old request link's receipt could not save the transaction on this device. Keep the transaction link yourself.");
        load();
      }
      signedHash = hash;
      stage = "broadcast-unknown";
    };
    const onSent = (hash: string) => { stage = "sent"; moveReceipt(receiptRec, "broadcast", hash); };
    try {
      if (doorsBlocked) throw new Error("Check the request warning first — go Back to see it and confirm there. Nothing was sent.");
      // Reviewed intent must still be the request: amount + destination bound.
      if (!requestAddressEqual("bnb-chain", directReview.intent.destination, requestFrom.address) ||
          directReview.intent.amountWei !== parseBnb(requestFrom.amount))
        throw new Error("This payment does not match the request, so nothing was sent. Open the request link again.");
      // Prepared receipt saved before broadcast; referenced refusal happens here.
      receiptRec = prepareReceipt({ mode: "direct", from: directReview.from, to: directReview.intent.destination, envelope: null, claimRecordId: null });
      const m = await loadMainnet();
      // This review confirms once: spent before the signer attempt, so a
      // pay-again goes through a fresh review instead of a used intent.
      setDirectReviewSpent(true);
      const hash = await m.signAndSendBnb(directReview, onSent, onSigned);
      moveReceipt(receiptRec, "confirmed", hash);
      setDirectPaid(hash);
      setDirectReview(null);
      setDirectReviewSpent(false);
    } catch (e) {
      if (signedHash) setDirectAmbiguous(signedHash);
      if (receiptRec) {
        const failure = receiptFailureStatus(stage, signedHash);
        moveReceipt(receiptRec, failure.status, failure.tx);
      }
      setError(await mainnetErrText(e));
    } finally { setBusy(null); }
  }

  function signRecall(message: string): Uint8Array {
    if (!keypair) throw new Error("Unlock the wallet that made the link first.");
    return ed25519.sign(new TextEncoder().encode(message), keypair.secretKey.slice(0, 32));
  }
  async function recallApi(action: "save" | "list", entry?: unknown): Promise<{ entries?: unknown[] }> {
    if (!sender) throw new Error("Unlock the wallet that made the link first.");
    const issuedAt = Date.now();
    const signature = signRecall(recallAuthMessage(sender, action, issuedAt));
    const res = await fetch("/api/claim-recall", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sender, action, issuedAt, signature: recallB64(signature), ...(entry ? { entry } : {}) }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; entries?: unknown[] };
    if (!res.ok) throw new Error(body.error ?? "Wallet restore is not available right now.");
    return body;
  }

  async function assertFragmentBinds(fragment: string, envelopeId: string) {
    const key = decodeBnbClaimFragment(fragment);
    if (!key) throw new Error("That BNB claim link is damaged. Nothing was saved.");
    try {
      const derived = await bnbEnvelopeAddress(key);
      if (derived.toLowerCase() !== envelopeId.toLowerCase())
        throw new Error("That saved copy doesn't match its envelope. Nothing was saved.");
    } finally { key.fill(0); }
  }

  async function resume(r: BnbClaimRecord) {
    if (!r.feeRaw || !r.envelopeRaw || !r.feeHash || !r.envelopeHash) return;
    setBusy(`resume:${r.id}`); setError(null);
    try {
      const ok = await resumeBnbClaimFunding({
        feeRaw: r.feeRaw, envelopeRaw: r.envelopeRaw, feeHash: r.feeHash, envelopeHash: r.envelopeHash,
        senderAddress: r.senderAddress, envelopeAddress: r.id, feeDestination: BNB_CLAIM_FEE_WALLET,
      });
      if (ok) {
        updateBnbClaimRecord(localStorage, r.id, { funding: "confirmed" });
        setMsg("Funding confirmed. Your BNB claim link is ready to copy below.");
        // load() reconciles any seal receipt for this dispatch to confirmed.
        load();
      } else {
        setMsg("Still unconfirmed. Wait a moment, then Resume again — do not seal a second link for this envelope.");
      }
    } catch (e) {
      setError(await mainnetErrText(e));
    } finally { setBusy(null); }
  }

  async function saveMadeToWallet() {
    if (!made || !sender) return;
    setBusy("wallet-save"); setMsg(null);
    try {
      await assertFragmentBinds(made.fragment, made.record.id);
      const { secret: _secret, ...record } = made.record;
      const entry = await encryptBnbRecallEntry(sender, record, made.fragment, signRecall(recallKeyMessage(sender)));
      await recallApi("save", entry);
      setMsg("Saved to your wallet. On a new phone, unlock this same wallet and tap Restore with my wallet. SolPortal only holds the encrypted copy — it cannot open it.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "That save failed.");
    } finally { setBusy(null); }
  }

  async function restoreWithWallet() {
    setMsg(null);
    try {
      assertBnbClaimStoreWritable(localStorage);
      if (!sender) return setMsg("Unlock the wallet that made your links first.");
      const { entries } = await recallApi("list");
      const bnbEntries = (entries ?? []).filter(validRecallEntry).filter((e) => e.network === "bnb-chain");
      if (!bnbEntries.length) return setMsg("No saved BNB take-back copies for this wallet yet.");
      const keySignature = signRecall(recallKeyMessage(sender));
      const sealed: BnbClaimRecord[] = [];
      for (const entry of bnbEntries) {
        const payload = await decryptBnbRecallEntry(sender, entry, keySignature);
        const { fragment, ...rest } = payload;
        await assertFragmentBinds(fragment, payload.id);
        const rec = { ...rest, secret: await sealFragment(fragment, payload.id) };
        if (!validBnbClaimRecord(rec)) throw new Error("A saved BNB take-back copy could not be read. Nothing was restored.");
        sealed.push(rec);
      }
      const added = addBnbClaimRecordsBatch(localStorage, sealed);
      load();
      setMsg(added ? `BNB take-back restored for ${added} link${added === 1 ? "" : "s"}.` : "Those BNB links are already saved here. Nothing changed.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Restore failed. Nothing was restored.");
    }
  }

  /**
   * Re-show a dispatch's take-back code, only from the explicit tap.
   * Capture row identity before the await: if the user switches rows
   * before openFragment resolves, this bearer code must not render
   * under another dispatch.
   */
  async function showDetailCode(r: BnbClaimRecord) {
    const seq = ++detailCodeSeq.current;
    setDetailCode(null);
    setError(null);
    try {
      const code = bnbClaimBackupCodeFromFragment(await openFragment(r.secret, r.id), r);
      if (detailCodeSeq.current !== seq) return;
      if (!code) throw new Error("This saved BNB link is damaged.");
      setDetailCode({ id: r.id, code });
    } catch (e) {
      if (detailCodeSeq.current !== seq) return;
      setError(await mainnetErrText(e));
    }
  }
  function hideDetailCode() {
    detailCodeSeq.current++;
    setDetailCode(null);
  }

  /**
   * Paste-restore one BNB take-back code. Parsed and sealed locally;
   * the code never reaches a server, log, analytics or URL, and the
   * textarea clears on success and failure alike.
   */
  async function restoreBackupCode() {
    setRestoreMsg(null);
    try {
      assertBnbClaimStoreWritable(localStorage);
      if (isSolanaClaimBackupCodeText(restoreCode))
        return setRestoreMsg("That's a Solana take-back code — use the Solana tab above. Nothing was restored.");
      if (isEthClaimBackupCodeText(restoreCode))
        return setRestoreMsg("That's an Ethereum take-back code — use the Ethereum tab above. Nothing was restored.");
      if (isBtcClaimBackupCodeText(restoreCode))
        return setRestoreMsg("That's a BTC take-back code — use the BTC tab above. Nothing was restored.");
      const parsed = parseBnbClaimBackupCode(restoreCode);
      if (!parsed) return setRestoreMsg("That code could not be read. Check every group and try again. Nothing was restored.");
      try {
        if (records.some((r) => r.id.toLowerCase() === parsed.envelopeAddress.toLowerCase()))
          return setRestoreMsg("That link is already saved here. Nothing changed.");
        const fragment = encodeBnbClaimFragment(parsed.privateKey);
        const rec = restoredBnbClaimRecord(parsed, await sealFragment(fragment, parsed.envelopeAddress), Date.now());
        if (!validBnbClaimRecord(rec)) throw new Error("That code could not be restored safely. Nothing was restored.");
        const added = addBnbClaimRecordsBatch(localStorage, [rec]);
        load();
        setRestoreMsg(added
          ? "Take-back restored for that link. It is saved sealed on this browser — find it in your dispatches above."
          : "That link is already saved here. Nothing changed.");
      } finally {
        parsed.privateKey.fill(0);
      }
    } catch (e) {
      setRestoreMsg(e instanceof Error ? e.message : "Restore failed. Nothing was restored.");
    } finally {
      setRestoreCode("");
    }
  }

  const amountValid = parseBnb(amount) !== null;
  return (
    <div>
      <section className="pt-2" data-testid="bnb-claim-hero">
        <p className="text-center font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">SolPortal Dispatch · BNB Chain</p>
        <h2 style={SERIF} className="mt-2 text-center text-[34px] leading-[1.08] font-normal text-balance text-[#f3ead8]">
          Seal <em className="text-[#e0b86a]">BNB</em> in a link.
        </h2>
        <p className="mx-auto mt-2 max-w-72 text-center text-sm text-pretty text-muted">
          DM it to one person. Anyone with the link can claim it.
        </p>
        <p className="mx-auto mt-1 max-w-80 text-center text-xs text-pretty text-muted">
          Pays BNB on BNB Chain only. The address format matches Ethereum — the network does not.
        </p>
        <BnbEnvelopePhoto amountLabel={amountValid ? `${amount.trim()} BNB` : null} className="mx-auto mt-1 w-full max-w-[248px]" />
      </section>
      {!prepared && !made && !requestFrom ? (
        <div className="mx-auto mt-1 grid max-w-72 grid-cols-2 rounded-full border border-[#e0b86a]/40 p-1" role="tablist" aria-label="Send or request BNB">
          {(["send", "request"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
              className={`h-10 rounded-full text-sm capitalize ${tab === t ? engravedGoldButton : "text-muted"}`}>{t}</button>
          ))}
        </div>
      ) : null}
      {requestFrom && !prepared && !made ? (
        <section className="pt-2 text-center" data-testid="bnb-claim-request-from">
          <p className="font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">Open request · BNB Chain</p>
          <h3 style={SERIF} className="mt-3 text-[32px] leading-[1.1] font-normal text-balance text-[#f3ead8]">
            {requestFrom.handle ? `${requestFrom.handle} asks for ${requestFrom.amount} BNB` : `Someone asks for ${requestFrom.amount} BNB`}
          </h3>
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
            <div className="mx-auto mt-3 max-w-96 rounded-control border border-[#e0b86a]/60 p-4" role="alert" data-testid="bnb-request-already-paid">
              <p className="text-base font-semibold text-[#f3ead8]">{payerReceipts[0]?.status === "prepared" ? "A payment for this request was prepared on this device." : "You already paid this request on this device."}</p>
              {payerReceipts[0]?.status === "prepared" ? <p className="mt-1 text-sm text-pretty text-muted">It may not have gone through — check your wallet activity before paying again.</p> : null}
              <p className="mt-1 text-sm text-pretty text-muted">
                Both pay doors are hidden so you do not pay twice by accident. This check is this device only —
                another device or person can still pay it. Requests are not single-use.
              </p>
              {payerReceipts[0] && !directAmbiguous ? <BnbReceiptCard receipt={payerReceipts[0]} copy={copy} sealNote={payerReceipts[0].mode === "seal"} /> : null}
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
                      load();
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
            <div className="mx-auto mt-3 max-w-96 rounded-control border border-[#e0b86a]/60 p-4" role="alert" data-testid="bnb-request-expired">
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
          {requestFrom.address ? (<>
            <p className="mx-auto mt-2 max-w-80 text-sm text-pretty text-muted">Handle isn't verified — anyone can type it. Check this BNB Chain address is who you mean to pay — it pays on BNB Chain only, not Ethereum, even though the 0x format matches. Payment is final, no take-back. No SolPortal fee on direct pay; network gas applies. Direct cap 0.2 BNB and 1 SOL of value.</p>
            <p className="mx-auto mt-2 max-w-80 font-mono text-xs break-all text-[#f3e3bd]">{requestFrom.address}</p>
            {directPaid ? (<div className="mt-3">
              <p className="text-sm" role="status">Paid. <a href={`https://bscscan.com/tx/${directPaid}`} target="_blank" rel="noreferrer" className="text-accent underline">View on BscScan</a></p>
              {(() => { const r = receiptForDirect(activeReceipt, directPaid, requestFrom.reference); return r ? <BnbReceiptCard receipt={r} copy={copy} /> : null; })()}
              <button type="button" className="mt-3 text-sm font-semibold text-[#e0b86a] underline" onClick={() => { setDirectPaid(null); setActiveReceipt(null); setDirectReviewSpent(false); }}>Back to the request</button>
            </div>)
            : directReview ? (
              <div className={`${engravedGoldCard} mt-4 p-5 text-left`}>
                <h4 style={SERIF} className="text-2xl text-[#f3ead8]">Pay {formatBnb(directReview.intent.amountWei)} BNB directly?</h4>
                <p className="mt-2 text-sm">To this BNB Chain address:</p>
                <p className="font-mono text-xs break-all text-muted">{directReview.intent.destination}</p>
                <dl className="mt-3 space-y-1 text-sm">
                  <div className="flex justify-between gap-3"><dt className="text-muted">Network fee maximum</dt><dd className="tabular-nums">{formatBnb(directReview.feeMaxWei)} BNB</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted">SolPortal fee</dt><dd>$0</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted">Beta cap</dt><dd>0.2 BNB · 1 SOL of value</dd></div>
                </dl>
                <p className="mt-2 text-xs text-pretty text-muted">Final once mined. No take-back on direct pay.</p>
                {directAmbiguous ? (<div className="mt-3 rounded-control border border-[#e0b86a]/50 p-3">
                  <p className="text-sm text-pretty">This payment may already be on its way — check it before paying again.</p>
                  <a href={`https://bscscan.com/tx/${directAmbiguous}`} target="_blank" rel="noreferrer" className="mt-2 block text-sm text-accent underline">View on BscScan</a>
                  {(() => { const r = receiptForDirect(activeReceipt, directAmbiguous, requestFrom.reference); return r ? <BnbReceiptCard receipt={r} copy={copy} /> : null; })()}
                </div>) : null}
                {directReviewSpent && busy !== "direct-send" ? (
                  <p className="mt-3 text-sm text-pretty text-muted">
                    That review was used. Check the request warning above, then review again before paying — a fresh review keeps the signer intent fresh.
                  </p>
                ) : null}
                <button type="button" disabled={!directReviewConfirmable({ busy, ambiguousHash: directAmbiguous, reviewSpent: directReviewSpent })} className={`${stampedPrimary} mt-4 disabled:opacity-40`} onClick={() => void confirmDirectPay()}>
                  {busy === "direct-send" ? "Paying…" : `Confirm pay ${formatBnb(directReview.intent.amountWei)} BNB`}
                </button>
                {directReviewSpent && busy !== "direct-send" ? (
                  <button type="button" className="mt-2 w-full text-sm font-semibold text-[#e0b86a] underline" onClick={() => { setDirectReview(null); setDirectAmbiguous(null); setActiveReceipt(null); setDirectReviewSpent(false); }}>Review again</button>
                ) : null}
                <button type="button" disabled={busy === "direct-send"} className="mt-2 w-full text-sm font-semibold text-muted underline" onClick={() => { setDirectReview(null); setDirectAmbiguous(null); setActiveReceipt(null); setDirectReviewSpent(false); }}>Back</button>
              </div>
            ) : doorsBlocked ? <p className="mt-3 text-sm text-muted">Pay doors are hidden until you confirm above.</p>
            : vault && keypair ? (
              <button type="button" disabled={busy !== null} onClick={() => void startDirectPay()} className={`${stampedPrimary} mt-4 disabled:opacity-40`}>
                {busy === "direct-review" ? "Checking BNB Chain…" : `Pay ${requestFrom.amount} BNB directly`}
              </button>
            ) : <p className="mt-3 text-sm text-muted">Unlock your wallet below to pay.</p>}
            <p className="mt-3 text-xs text-muted">Or seal a claim link below and DM it back instead. Seal cap 0.2 BNB and 0.5 SOL of value, 0.5% fee kept on take-back.</p>
          </>) : <p className="mx-auto mt-2 max-w-80 text-sm text-pretty text-muted">Handle isn't verified — match it to who messaged you. Seal it below, DM the claim link back yourself. Nothing sends on its own. Seal cap 0.2 BNB and 0.5 SOL of value, 0.5% fee kept on take-back.</p>}
        </section>
      ) : null}
      {tab === "request" && !requestFrom && !prepared && !made ? (() => {
        const req = validateBnbClaimRequest({ amount: reqAmount, handle: reqHandle, note: reqNote, address: reqDirect ? reqAddress : null });
        // Mint-on-share: no reference exists until the first share/copy/post
        // tap. That tap mints + saves + shows the short reference; the next
        // tap shares that exact frozen link. Any field change is a new
        // snapshot and mints a fresh reference on the next tap. Shareable
        // only while the outgoing record is still saved and unexpired.
        const mintedForReq = Boolean(req && mintedRequestUsable(minted, {
          asset: "BNB", amount: req.amount, handle: req.handle, note: req.note, address: req.address,
        }, outgoing, Date.now()));
        // After a reload the minted state is gone but the outgoing record
        // is not: exact same fields adopt the saved reference instead of
        // minting a second record for one ask.
        const activeMinted = mintedForReq && minted ? minted
          : req ? mintedFromOutgoing(outgoing, {
              asset: "BNB", amount: req.amount, handle: req.handle, note: req.note, address: req.address,
            }, Date.now())
          : null;
        const reqWithRef = req && activeMinted
          ? validateBnbClaimRequest({ amount: req.amount, handle: req.handle, note: req.note, address: req.address, reference: activeMinted.reference, expiresAt: activeMinted.expiresAt })
          : null;
        const bnbOutgoing = outgoing.filter((o) => o.chain === "bnb-chain");
        const mintThen = (share: (r: BnbClaimRequest, url: string) => void) => {
          if (!req) return;
          if (reqWithRef && activeMinted) return share(reqWithRef, buildBnbClaimRequestUrl(reqWithRef));
          try {
            const fresh = ensureMintedRequest(mintedForReq ? minted : null, {
              asset: "BNB", amount: req.amount, handle: req.handle, note: req.note, address: req.address,
            }, { nowMs: Date.now(), takenReferences: new Set(outgoing.map((o) => o.reference)) });
            addOutgoingRequest(localStorage, {
              v: 1, reference: fresh.reference, chain: "bnb-chain", asset: "BNB", amount: req.amount,
              handle: req.handle, note: req.note, address: req.address,
              mode: req.address ? "direct" : "seal", createdAt: Date.now(), expiresAt: fresh.expiresAt,
            });
            setMinted(fresh);
            load();
            setMintMsg(`Reference ${shortRequestReference(fresh.reference)} added and saved on this device only. Tap again to share this exact link.`);
          } catch (e) {
            setMintMsg(e instanceof Error ? e.message : "A request reference could not be made. Nothing was shared.");
          }
        };
        return (
          <section className="pt-2" data-testid="bnb-claim-request">
            <p className="text-center text-sm text-pretty text-muted">{reqDirect ? "They tap Pay. It goes straight to your BNB Chain address." : "They seal it and DM the claim link back."}</p>
            <LedgerRule left="Amount" right={<span className="text-sm font-semibold text-[#f3e3bd]">BNB · BNB Chain</span>} />
            <div className="mt-3 grid grid-cols-4 gap-2" aria-label="BNB request presets">
              {BNB_PRESETS.map((v) => (
                <ClaimTicketButton key={v} label={`${v} BNB`} primary={v} secondary="BNB"
                  selected={reqAmount === v} onClick={() => setReqAmount(v)} />
              ))}
              <ClaimTicketButton label="Custom BNB amount" primary="Custom" secondary="Enter"
                selected={reqAmount !== "" && !(BNB_PRESETS as readonly string[]).includes(reqAmount)}
                onClick={() => setReqAmount("")} />
            </div>
            <label className="mt-3 block text-xs text-muted" htmlFor="bnb-request-amount">Custom amount (BNB, 0.001–0.2)</label>
            <input id="bnb-request-amount" inputMode="decimal" autoComplete="off" value={reqAmount}
              onChange={(e) => setReqAmount(e.target.value.replace(",", "."))} placeholder="0.001"
              className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-lg tabular-nums`} />
            <label className="mt-4 flex items-start gap-3 text-sm">
              <input type="checkbox" checked={reqDirect} className="mt-0.5 size-5 accent-[#e0b86a]"
                onChange={(e) => { setReqDirect(e.target.checked); if (e.target.checked && !reqAddress && ownBnb) setReqAddress(ownBnb); }} />
              <span>Let them pay me directly<span className="block text-xs text-muted">Your address goes in the link. Anyone with the link can see it, forever if you post it.</span></span>
            </label>
            {reqDirect ? (<>
              <label className="mt-3 block text-xs text-muted" htmlFor="bnb-request-address">Your BNB Chain address</label>
              <input id="bnb-request-address" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={reqAddress}
                onChange={(e) => setReqAddress(e.target.value.trim())} placeholder="0x…"
                className={`${engravedInsetTray} mt-1 h-12 w-full px-3 font-mono text-xs`} />
              {reqAddress && ownBnb && reqAddress.toLowerCase() !== ownBnb.toLowerCase()
                ? <p className="mt-2 text-xs text-danger" role="alert">That is not your SolPortal BNB Chain address. Direct pay would go there, final.</p> : null}
              {!ownBnb ? <p className="mt-2 text-xs text-muted">Unlock to prefill your own address, or paste it carefully.</p> : null}
            </>) : null}
            <label className="mt-3 block text-xs text-muted" htmlFor="bnb-request-handle">Your X handle (optional, shows on the request)</label>
            <input id="bnb-request-handle" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={reqHandle}
              onChange={(e) => setReqHandle(e.target.value)} placeholder="@you"
              className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-base`} />
            <label className="mt-3 block text-xs text-muted" htmlFor="bnb-request-note">Note (optional, plain words, no links)</label>
            <input id="bnb-request-note" autoComplete="off" maxLength={80} value={reqNote} onChange={(e) => setReqNote(e.target.value)}
              className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-base`} />
            {reqAmount && !req ? <p className="mt-2 text-xs text-danger">Check the amount (0.001–0.2 BNB), address, handle and note.</p> : null}
            <div className="mt-4 grid gap-2">
              <button type="button" disabled={!req} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => mintThen((_r, url) => void copy(url, "Your BNB request link", "BNB request link copied"))}>
                <Copy className="mr-1.5 size-4" aria-hidden /> Copy request link
              </button>
              <button type="button" disabled={!req} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => mintThen((r, url) => {
                  const message = bnbClaimRequestMessage(r, url);
                  if (navigator.share) void navigator.share({ title: "SolPortal request", text: message }).catch((e: unknown) => {
                    if (!(e instanceof DOMException && e.name === "AbortError")) void copy(message, "Your request message", "Message copied — paste it in a private DM");
                  });
                  else void copy(message, "Your request message", "Message copied — paste it in a private DM");
                })}>Send privately</button>
              <button type="button" disabled={!req} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => mintThen((r, url) => window.open(bnbClaimRequestPostOnXUrl(r, url), "_blank", "noopener,noreferrer"))}>Post on X</button>
            </div>
            <p className="mt-2 text-center text-xs text-pretty text-muted" aria-live="polite">
              {activeMinted
                ? `Reference ${shortRequestReference(activeMinted.reference)} · expires ${new Date(activeMinted.expiresAt).toLocaleDateString()} · saved on this device only, so a payer receipt can match this request. Changing any field makes a new reference.`
                : "First tap adds a reference inside the link only (never the preview), so a payer receipt can match this exact request. It expires in 7 days."}
            </p>
            {mintMsg ? <p className="mt-2 text-center text-xs text-pretty text-[#f3e3bd]" aria-live="polite">{mintMsg}</p> : null}
            <p className="mt-3 text-center text-xs text-pretty text-muted">{reqDirect ? "Safe to post — no secret in it, but your address is in it. No SolPortal fee on direct pay." : "Safe to post — no secret in it. You get paid only when they DM the sealed claim link back and you claim it."}</p>
            <div className="mt-6 border-t border-[#e0b86a]/25 pt-4" data-testid="bnb-request-outgoing">
              <h3 className="text-base font-semibold text-[#f3ead8]">Your BNB requests on this device</h3>
              <p className="mt-1 text-xs text-pretty text-muted">
                Saved on this device only — never sent to SolPortal. Clearing browser data loses this list and receipt matching with it.
              </p>
              {outgoingCorrupt ? (
                <p className="mt-2 text-sm text-danger" role="alert">Your saved requests could not be read, so nothing was changed. The saved data was left exactly as it is.</p>
              ) : bnbOutgoing.length === 0 ? (
                <p className="mt-2 text-sm text-muted">No saved BNB requests yet. Sharing a request above saves it here.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {bnbOutgoing.map((o) => (
                    <li key={o.reference} className="flex items-center gap-3 rounded-control border border-line/70 px-3 py-2">
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm tabular-nums">{o.amount} {o.asset} · {o.mode === "direct" ? "direct pay" : "seal back"}{o.handle ? ` · ${o.handle}` : ""}</span>
                        <span className="block truncate font-mono text-[11px] text-muted">{shortRequestReference(o.reference)} · expires {new Date(o.expiresAt).toLocaleDateString()}</span>
                      </span>
                      <button type="button" className="shrink-0 px-2 py-2 text-sm text-muted underline"
                        aria-label={`Delete saved request ${shortRequestReference(o.reference)}`}
                        onClick={() => { try { removeOutgoingRequest(localStorage, o.reference); load(); } catch (e) { setMintMsg(e instanceof Error ? e.message : "That request could not be deleted."); } }}>
                        Delete
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {bnbOutgoing.length > 10 ? <p className="mt-2 text-xs text-muted">{bnbOutgoing.length} saved BNB requests on this device. Delete any of them here.</p> : null}
              <label className="mt-5 block text-sm font-semibold text-[#f3ead8]" htmlFor="bnb-paste-receipt">Check a payer receipt</label>
              <p className="mt-1 text-xs text-pretty text-muted">Paste the receipt text they sent you. This checks it against your saved BNB requests on this device — then check the transaction itself.</p>
              <textarea id="bnb-paste-receipt" value={pasteReceipt} onChange={(e) => { setPasteReceipt(e.target.value); setMatchResult(null); setMatchTx(null); }}
                rows={5} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                placeholder="Paste receipt text here"
                className={`${engravedInsetTray} mt-2 w-full px-3 py-2 font-mono text-xs`} />
              <button type="button" className={`${stampedPrimary} mt-2`}
                onClick={() => {
                  setMatchResult(matchReceiptText(pasteReceipt, bnbOutgoing));
                  const parsed = parseReceiptText(pasteReceipt);
                  setMatchTx(parsed && parsed.chain === "bnb-chain" ? parsed.tx : null);
                }}>
                Check receipt
              </button>
              {matchResult ? (
                <div className="mt-3 rounded-control border border-[#e0b86a]/50 p-3" aria-live="polite" data-testid="bnb-receipt-match">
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
                          ? "No saved BNB request on this device matches this receipt. It may belong to another device, or be an old link with no reference."
                          : "That receipt text could not be read. Ask them to copy the whole receipt again."}
                  </p>
                  {matchTx ? <a href={`https://bscscan.com/tx/${matchTx}`} target="_blank" rel="noreferrer" className="mt-2 block text-sm text-accent underline">View on BscScan</a> : null}
                </div>
              ) : null}
            </div>
          </section>
        );
      })() : null}
      {tab === "request" && !requestFrom ? null : directReview || directPaid ? null : requestFrom && doorsBlocked && !made && !prepared ? (
        <section className="pt-2 text-center" data-testid="bnb-request-doors-blocked">
          <p className="text-sm text-pretty text-muted">Sealing is hidden too — confirm in the request warning above if you still mean to pay.</p>
        </section>
      ) : !vault || !keypair ? (
        <p className="mt-4 text-sm text-pretty">Unlock your SolPortal wallet first. BNB links send from your BNB Chain address; companion addresses are in Security.</p>
      ) : made ? (
        <section className={`${engravedGoldCard} mt-5 p-5`}>
          <BnbEnvelopePhoto amountLabel={`${made.amount} BNB`} className="mx-auto w-full max-w-[240px]" />
          <h3 style={SERIF} className="text-center text-2xl text-[#f3ead8]">Sealed. This link is the money.</h3>
          <p className="mt-2 text-sm text-pretty text-muted">{made.amount} BNB on BNB Chain. DM it privately — anyone with it can claim it. Take it back until it's claimed.</p>
          <button type="button" className={`${stampedPrimary} mt-4`}
            onClick={() => void copy(buildBnbClaimUrl(made.fragment), "Your BNB claim link", "BNB claim link copied", { sensitive: true })}>
            <Copy className="mr-1.5 size-4" aria-hidden /> Copy BNB claim link
          </button>
          <button type="button" disabled={busy === "wallet-save"} className={`${stampedPrimary} mt-2 disabled:opacity-40`} onClick={() => void saveMadeToWallet()}>
            {busy === "wallet-save" ? "Saving…" : "Save take-back to my wallet"}
          </button>
          <p className="mt-2 text-xs text-pretty text-muted">Encrypted copy only — SolPortal cannot open it. Your wallet signature is still required to restore it.</p>
          <div className="mt-5 border border-[#e0b86a]/50 p-4" data-testid="bnb-claim-backup-code">
            <h4 className="text-base font-semibold text-[#f3ead8]">Save your take-back code</h4>
            <p className="mt-1 text-sm text-pretty text-muted">Keep this code private. Anyone with it can take back or claim this BNB link. If you lose it and clear browser data, take-back is gone.</p>
            {made.backupCode ? (<>
              <p className="mt-3 font-mono text-[13px] leading-relaxed break-all text-[#f3e3bd] select-all">{made.backupCode}</p>
              <button type="button" className={`${stampedPrimary} mt-3`} onClick={() => void copy(made.backupCode!, "Your take-back code", "Take-back code copied", { sensitive: true })}>
                <Copy className="mr-2 size-4" aria-hidden /> Copy take-back code
              </button>
              <p className="mt-2 text-xs text-pretty text-muted">Paste it somewhere private that survives this browser. On a new device, restore take-back with it below your dispatches.</p>
            </>) : (
              <p className="mt-2 text-xs text-pretty text-muted">The take-back code could not be made for this link. Save take-back to your wallet above instead.</p>
            )}
          </div>
          {(() => { const r = receiptForSeal(activeReceipt, made.record.id, requestFrom?.reference ?? null); return r ? <BnbReceiptCard receipt={r} copy={copy} sealNote /> : null; })()}
          <button type="button" className="mt-3 text-sm font-semibold text-[#e0b86a] underline" onClick={() => { setMade(null); setAmount(""); setActiveReceipt(null); }}>Seal another BNB link</button>
        </section>
      ) : prepared ? (
        <section className={`${engravedGoldCard} mt-5 p-5`}>
          <h3 style={SERIF} className="text-2xl text-[#f3ead8]">Before you seal {formatBnb(prepared.intent.amountWei)} BNB shut.</h3>
          <dl className="mt-3 space-y-1 text-sm">
            <div className="flex justify-between gap-3"><dt className="text-muted">Receiver gets</dt><dd className="tabular-nums">{formatBnb(prepared.intent.amountWei)} BNB + unused gas reserve</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Fee (0.5%, kept on take-back)</dt><dd className="tabular-nums">{formatBnb(prepared.plan.feeWei)} BNB</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Gas reserve in envelope</dt><dd className="tabular-nums">{formatBnb(prepared.plan.reserveWei)} BNB</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Maximum total</dt><dd className="tabular-nums">{formatBnb(prepared.plan.totalDebitWei)} BNB</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Beta cap</dt><dd>0.2 BNB · 0.5 SOL of value</dd></div>
          </dl>
          <p className="mt-3 font-mono text-xs break-all text-muted">Envelope {prepared.intent.envelopeAddress}</p>
          <p className="mt-2 text-xs text-pretty text-muted">{BNB_CLAIM_EXPIRY_COPY}</p>
          <button type="button" disabled={busy === "seal"} className={`${stampedPrimary} mt-4 disabled:opacity-40`} onClick={() => void seal()}>
            {busy === "seal" ? "Sealing — both legs must confirm…" : `Seal ${formatBnb(prepared.intent.amountWei)} BNB`}
          </button>
          <button type="button" disabled={busy === "seal"} className="mt-2 w-full text-sm font-semibold text-muted underline" onClick={() => { setPrepared(null); pendingRef.current = null; }}>Cancel — nothing sent</button>
        </section>
      ) : (
        <section>
          <LedgerRule left="Amount" right={<span className="text-sm font-semibold text-[#f3e3bd]">BNB</span>} />
          <p className="mt-3 text-sm text-muted">From: SolPortal BNB Chain address</p>
          <p className="mt-1 text-xs text-pretty text-muted">0.001 BNB minimum · cap includes the gas reserve · fee kept on take-back.</p>
          <div className="mt-3 grid grid-cols-4 gap-2" aria-label="BNB amount presets">
            {BNB_PRESETS.map((v) => (
              <ClaimTicketButton key={v} label={`${v} BNB`} primary={v} secondary="BNB"
                selected={amount === v && !custom}
                onClick={() => { setAmount(v); setCustom(false); }} />
            ))}
            <ClaimTicketButton label="Custom BNB amount" primary="Custom" secondary="Enter"
              selected={custom} onClick={() => { setCustom(true); setAmount(""); }} />
          </div>
          {custom ? (
            <>
              <label className="mt-3 block text-xs text-muted" htmlFor="bnb-claim-amount">Amount (BNB)</label>
              <input id="bnb-claim-amount" value={amount} onChange={(e) => setAmount(e.target.value.replace(",", "."))}
                inputMode="decimal" placeholder="0.001" autoComplete="off" autoFocus
                className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-lg tabular-nums`} />
            </>
          ) : null}
          {amount && !amountValid ? <p className="mt-2 text-xs text-danger">Enter an BNB amount like 0.001. Nothing was sent.</p> : null}
          <LedgerRule left="Take-back reminder" />
          <div className="mt-3 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Take-back reminder">
            {BNB_CLAIM_EXPIRY_DAYS.map((d) => (
              <ClaimTicketButton key={d} radio label={`${d} day${d === 1 ? "" : "s"}`}
                primary={String(d)} secondary={d === 1 ? "Day" : "Days"}
                selected={expiryDays === d} onClick={() => setExpiryDays(d)} />
            ))}
          </div>
          <p className="mt-2 text-xs text-pretty text-muted">After that, it shows Take back now first. It never returns by itself — you tap take-back.</p>
          <button type="button" disabled={busy !== null || corrupt || !amountValid}
            className={`${stampedPrimary} mt-4 ${!amountValid ? "grayscale opacity-40 saturate-0" : ""} disabled:opacity-40`}
            onClick={() => void review()}>
            {busy === "review" ? "Checking BNB Chain\u2026" : amountValid ? `Seal ${amount.trim()} BNB` : "Choose an amount"}
          </button>
          <p className="mt-3 text-center text-xs text-muted">{BNB_HONESTY}</p>
        </section>
      )}
      {error ? <p className="mt-3 text-sm text-red-300" role="alert">{error}</p> : null}
      {msg ? <p className="mt-3 text-sm" role="status">{msg}</p> : null}

      {backReview ? (
        <section className={`${engravedGoldCard} mt-5 p-5`} role="alertdialog" aria-label="Review take-back">
          <h3 style={SERIF} className="text-2xl text-[#f3ead8]">Take this BNB back?</h3>
          <p className="mt-2 text-sm tabular-nums">Envelope holds {formatBnb(backReview.balanceWei)} BNB. Network fee maximum {formatBnb(backReview.gasMaxWei)} BNB.</p>
          <p className="mt-2 text-sm">Goes to your BNB Chain address:</p>
          <p className="font-mono text-xs break-all text-muted">{backReview.record.senderAddress}</p>
          <p className="mt-2 text-xs text-pretty text-muted">First mined wins: if the receiver claims first, this take-back cannot land.</p>
          <button type="button" disabled={busy === `back:${backReview.record.id}`} className={`${stampedPrimary} mt-4 disabled:opacity-40`} onClick={() => void takeBack(backReview.record)}>
            {busy === `back:${backReview.record.id}` ? "Taking back…" : "Confirm take-back"}
          </button>
          <button type="button" className="mt-2 w-full text-sm font-semibold text-muted underline" onClick={() => setBackReview(null)}>Cancel — nothing sent</button>
        </section>
      ) : null}
      <section className="mt-6">
        <h3 className="mb-2 px-1 font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Your dispatches</h3>
        {corrupt || records.length === 0 ? (
          <div className={`${engravedGoldCard} flex items-center gap-4 p-5`} data-testid="bnb-claim-dispatches-empty">
            <ClaimEnvelope state="open" className="w-20 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-semibold">{corrupt ? "Saved BNB links can't be shown yet" : "No dispatches yet"}</p>
              <p className="mt-1 text-sm text-pretty text-muted">
                {corrupt ? "The saved data was left exactly as it is. Nothing was deleted." : "Links you make show up here, on this device."}
              </p>
            </div>
          </div>
        )
          : records.map((r) => (
            <div key={r.id} className={`${engravedGoldCard} mb-2 p-4`}>
              <p className="font-semibold tabular-nums">{formatBnb(BigInt(r.amountWei))} BNB · BNB Chain</p>
              <p className="mt-0.5 text-xs text-muted">
                {r.takenBack ? "Taken back" : r.funding === "pending" ? "Funding unconfirmed — link not revealed" : "Waiting to be claimed"}
                {" · "}{claimRowAge(r.createdAt, Date.now())}
                {Date.now() >= r.expiresAt && !r.takenBack ? " · Take back now" : ""}
                {r.restored ? " · Restored from a take-back code" : ""}
              </p>
              {status[r.id] ? <p className="mt-1 text-xs text-muted" role="status">{status[r.id]}</p> : null}
              <div className="mt-3 flex flex-wrap gap-2">
                {r.funding === "confirmed" && !r.takenBack ? (
                  <button type="button" onClick={() => copyRecord(r)} className="flex h-9 items-center rounded-full border border-[#e0b86a]/60 px-3 text-sm font-semibold text-[#e0b86a]">
                    <Copy className="mr-1 size-3.5" aria-hidden /> Copy link
                  </button>
                ) : null}
                <button type="button" disabled={busy === `check:${r.id}`} onClick={() => void check(r)} className="flex h-9 items-center rounded-full border border-line px-3 text-sm font-semibold">
                  <RefreshCw className="mr-1 size-3.5" aria-hidden /> Check
                </button>
                {r.funding === "pending" && r.feeRaw && r.envelopeRaw ? (
                  <button type="button" disabled={busy === `resume:${r.id}`} onClick={() => void resume(r)} className="flex h-9 items-center rounded-full border border-[#e0b86a]/60 px-3 text-sm font-semibold text-[#e0b86a]">
                    <RefreshCw className="mr-1 size-3.5" aria-hidden /> {busy === `resume:${r.id}` ? "Resuming…" : "Resume funding"}
                  </button>
                ) : null}
                {!r.takenBack ? (
                  <button type="button" disabled={busy === `back:${r.id}`} onClick={() => void reviewTakeBack(r)} className="flex h-9 items-center rounded-full border border-line px-3 text-sm font-semibold">
                    <Undo2 className="mr-1 size-3.5" aria-hidden /> Take back
                  </button>
                ) : null}
              </div>
              {r.funding === "confirmed" && !r.takenBack ? (
                detailCode?.id === r.id ? (
                  <div className="mt-3 border-t border-line/60 pt-3">
                    <h4 className="text-base font-semibold text-[#f3ead8]">Your take-back code</h4>
                    <p className="mt-1 text-sm text-pretty text-muted">Keep this code private. Anyone with it can take back or claim this BNB link. If you lose it and clear browser data, take-back is gone.</p>
                    <p className="mt-3 font-mono text-[13px] leading-relaxed break-all text-[#f3e3bd] select-all">{detailCode.code}</p>
                    <button type="button" className={`${stampedPrimary} mt-3`} onClick={() => void copy(detailCode.code, "Your take-back code", "Take-back code copied", { sensitive: true })}>
                      <Copy className="mr-2 size-4" aria-hidden /> Copy take-back code
                    </button>
                    <button type="button" className="mt-2 w-full text-sm font-semibold text-muted underline" onClick={hideDetailCode}>Hide code</button>
                  </div>
                ) : (
                  <button type="button" className="mt-3 flex h-11 w-full items-center justify-center rounded-control border border-line text-sm text-muted" onClick={() => void showDetailCode(r)}>
                    Show take-back code
                  </button>
                )
              ) : null}
            </div>
          ))}
      </section>
      <section className="mt-6">
        <h3 className="mb-2 px-1 font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Restore take-back</h3>
        <div className={`${engravedGoldCard} p-5`}>
          <p className="text-sm text-pretty text-muted">Switched devices or cleared browser data? Unlock the same wallet you made the links with, then restore. Signing does not move money.</p>
          <button type="button" disabled={corrupt || !sender} onClick={() => void restoreWithWallet()} className={`${stampedPrimary} mt-3 disabled:opacity-40`}>
            Restore with my wallet
          </button>
          <p className="mt-3 text-xs text-pretty text-muted">Encrypted copy only — SolPortal cannot open it. Same wallet on a new phone re-derives the key locally.</p>
          <p className="mt-4 text-sm text-pretty text-muted">No wallet save? Paste that link&apos;s take-back code instead. Keep it private — anyone with it can take back or claim the BNB link.</p>
          <label className="mt-3 block text-xs text-muted" htmlFor="bnb-claim-restore-code">Take-back code</label>
          <textarea id="bnb-claim-restore-code" value={restoreCode} onChange={(e) => setRestoreCode(e.target.value)} placeholder="SPN1-XXXX-XXXX-…" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} rows={3} className={`${engravedInsetTray} mt-1 w-full px-3 py-2 font-mono text-sm break-all`} />
          <button type="button" disabled={!restoreCode.trim() || corrupt} onClick={() => void restoreBackupCode()} className={`${stampedPrimary} mt-3 disabled:opacity-40`}>Restore take-back</button>
          {restoreMsg ? <p className="mt-3 text-sm text-pretty text-muted" aria-live="polite">{restoreMsg}</p> : null}
          <div className="mt-5 border-t border-line/60 pt-4" data-testid="bnb-claim-delivery-doors">
            <p className="text-sm font-semibold text-[#f3ead8]">Other ways to get your encrypted copy back</p>
            <p className="mt-1 text-xs text-pretty text-muted">Coming later. These only deliver the encrypted copy — a code or message alone can never take back or claim a link. Your wallet signature is still required.</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {["Passkey", "Email", "Telegram", "Text message"].map((door) => (
                <button key={door} type="button" disabled aria-disabled="true" className="h-11 rounded-control border border-line text-sm text-muted opacity-60">{door} · coming</button>
              ))}
            </div>
          </div>
        </div>
      </section>
      {fallbackUi}
    </div>
  );
}
