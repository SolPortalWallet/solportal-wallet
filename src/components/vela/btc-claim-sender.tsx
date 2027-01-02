// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim Links > Bitcoin: seal BTC in a claim link, take it back
 * until claimed. Fee-free v1 (a 0.5% fee output is below dust at
 * the beta value cap): ONE funding transaction, envelope holds
 * amount + miner-fee reserve, link revealed after broadcast is
 * accepted; receiver stays "sealing" until 1 confirmation.
 * Record saved sealed + funding-pending BEFORE broadcast, signed
 * public bytes saved before broadcast for rebroadcast-identical
 * recovery; an unknown outcome keeps the dispatch row as recovery,
 * never a revealed link.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, RefreshCw, Undo2 } from "lucide-react";
import { ed25519 } from "@noble/curves/ed25519.js";
import { engravedGoldButton, engravedGoldCard, engravedInsetTray } from "@/components/vela/ui";
import { ClaimEnvelope } from "@/components/vela/claim-envelope";
import { ClaimTicketButton } from "@/components/vela/claim-stamp-controls";
import { claimRowAge } from "@/lib/vela/claim-design";
import { BTC_CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/btc-claim-envelope-asset";
import { useCopy } from "@/components/vela/copy-fallback";
import { useWalletNetwork } from "@/lib/vela/network";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import {
  BTC_CLAIM_CONFIRMATION_COPY, BTC_CLAIM_EXPIRY_COPY, BTC_CLAIM_EXPIRY_DAYS,
  BTC_CLAIM_RACE_COPY, encodeBtcClaimFragment,
  btcClaimExpiryMs, newBtcClaimKey,
} from "@/lib/vela/btc-claim-link";
import { formatBtc, parseBtc, planBtcClaimSweep } from "@/lib/vela/btc-send";
import { buildBtcClaimUrl, btcEnvelopeAddress, readBtcEnvelope, resumeBtcClaimFunding, sweepBtcEnvelope, type BtcEnvelopeState } from "@/lib/vela/btc-claim-client";
import { decodeBtcClaimFragment } from "@/lib/vela/btc-claim-link";
import {
  BTC_CLAIM_LINKS_KEY,
  addBtcClaimRecord, addBtcClaimRecordsBatch, assertBtcClaimStoreWritable,
  readBtcClaimState, updateBtcClaimRecord, validBtcClaimRecord,
  type BtcClaimRecord, type BtcClaimSecret,
} from "@/lib/vela/btc-claim-store";
import { openClaimFragmentDevice, sealClaimFragmentDevice } from "@/lib/vela/claim-device-seal";
import {
  decryptBtcRecallEntry, encryptBtcRecallEntry, recallAuthMessage, recallB64,
  recallKeyMessage, validRecallEntry,
} from "@/lib/vela/claim-recall-index";
import {
  buildBtcClaimRequestUrl, btcClaimRequestMessage, btcClaimRequestPostOnXUrl,
  directReviewConfirmable, validateBtcClaimRequest, type BtcClaimRequest,
} from "@/lib/vela/btc-claim-request";
import {
  REQUEST_OUTGOING_KEY, REQUEST_RECEIPTS_KEY,
  addOutgoingRequest, addPreparedReceipt, captureSignedReceiptTx, ensureMintedRequest, formatReceiptText,
  matchReceiptText, mintedFromOutgoing, mintedRequestUsable, newReceiptId, oldRequestFingerprint,
  parseReceiptText, readOutgoingRequests, readRequestReceipts, receiptFailureStatus,
  receiptForDirect, receiptForSeal, receiptTextFields, reconcileBtcSealReceipts, removeActiveReceiptsForReference,
  removeOutgoingRequest, requestAddressEqual, requestDoorGuard, requestExpired,
  shortRequestReference, updateReceiptStatus,
  type MintedRequest, type OutgoingRequest, type ReceiptAttemptStage,
  type ReceiptMatch, type ReceiptStatus, type RequestReceipt,
} from "@/lib/vela/request-reference";
import {
  btcClaimBackupCodeFromFragment, isBnbClaimBackupCodeTextForBtc, isEthClaimBackupCodeTextForBtc,
  isSolanaClaimBackupCodeTextForBtc, parseBtcClaimBackupCode, restoredBtcClaimRecord,
} from "@/lib/vela/btc-claim-backup-code";

const stampedPrimary = `flex h-12 w-full items-center justify-center rounded-control px-4 text-base ${engravedGoldButton}`;
const SERIF = { fontFamily: "Georgia, 'Times New Roman', serif" } as const;
const BTC_HONESTY =
  "Anyone with the link can claim it \u00b7 0.002 BTC + 0.5 SOL value cap \u00b7 No SolPortal fee \u00b7 Private DM only.";
const BTC_PRESETS = ["0.00005", "0.0001", "0.00025"] as const;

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

/** BTC Sealed Dispatch envelope: gold BTC stamp + 0.002 BTC CAP postmark baked into the art; amount stamps on after a tap. */
function BtcEnvelopePhoto({ amountLabel, className = "" }: { amountLabel?: string | null; className?: string }) {
  return (
    <div className={`relative ${className}`} data-testid="btc-claim-envelope-photo">
      <img
        src={BTC_CLAIM_ENVELOPE_DATA_URL}
        alt="Black envelope with a gold BTC stamp and wax seal"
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

type Prepared = Awaited<ReturnType<Awaited<ReturnType<typeof loadMainnet>>["prepareBtcClaimFund"]>>;

async function sealFragment(fragment: string, envelopeAddress: string): Promise<BtcClaimSecret> {
  const m = await loadMainnet();
  if (m.deviceSealReady()) return { kind: "sealed", blob: await m.sealDeviceData(fragment) };
  return { kind: "device", blob: await sealClaimFragmentDevice(fragment, envelopeAddress) };
}
async function openFragment(secret: BtcClaimSecret, envelopeAddress: string): Promise<string> {
  if (secret.kind === "device") return openClaimFragmentDevice(secret.blob, envelopeAddress);
  const m = await loadMainnet();
  if (!m.deviceSealReady()) throw new Error("Unlock SolPortal to open this link.");
  return m.openDeviceData(secret.blob);
}

/** Payer receipt card: public facts only, copy/download as plain text. Separate tap from any claim link. */
function BtcReceiptCard({ receipt, copy, sealNote = false }: {
  receipt: RequestReceipt;
  copy: (text: string, label: string, done?: string) => Promise<boolean>;
  sealNote?: boolean;
}) {
  const text = formatReceiptText(receiptTextFields(receipt));
  return (
    <div className="mt-4 rounded-control border border-[#e0b86a]/50 p-4 text-left" data-testid="btc-request-receipt">
      <p className="font-mono text-[11px] tracking-[0.22em] text-[#e0b86a] uppercase">Request receipt</p>
      <p className="mt-2 text-sm text-pretty text-muted">
        {receipt.reference
          ? <>Reference <span className="font-mono text-[#f3e3bd]">{shortRequestReference(receipt.reference)}</span> · {receipt.amount} {receipt.asset} · {receipt.status}</>
          : <>No reference — old request link · {receipt.amount} {receipt.asset} · {receipt.status}</>}
      </p>
      {receipt.status === "broadcast" ? (
        <p className="mt-1 text-xs text-pretty text-muted">Broadcast accepted — waiting for Bitcoin confirmation. That is not confirmed yet.</p>
      ) : receipt.status === "confirmed" ? (
        <p className="mt-1 text-xs text-pretty text-muted">Confirmed on Bitcoin.</p>
      ) : null}
      {receipt.tx ? (
        <a href={`https://mempool.space/tx/${receipt.tx}`} target="_blank" rel="noreferrer" className="mt-1 block text-sm text-accent underline">View on mempool.space</a>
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

export function BtcClaimSender({ requestFrom = null, requestPreviewMismatch = false }: {
  requestFrom?: BtcClaimRequest | null;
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
  const [ownBtc, setOwnBtc] = useState<string | null>(null);
  const [directReview, setDirectReview] = useState<Awaited<ReturnType<Awaited<ReturnType<typeof loadMainnet>>["prepareBtcSend"]>> | null>(null);
  const [directPaid, setDirectPaid] = useState<{ txid: string; confirmed: boolean } | null>(null);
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
  const pendingRef = useRef<{ fragment: string; record: BtcClaimRecord } | null>(null);
  const [made, setMade] = useState<{ amount: string; record: BtcClaimRecord; fragment: string; backupCode: string | null } | null>(null);
  const [restoreCode, setRestoreCode] = useState("");
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null);
  const [detailCode, setDetailCode] = useState<{ id: string; code: string } | null>(null);
  const detailCodeSeq = useRef(0);
  const [records, setRecords] = useState<BtcClaimRecord[]>([]);
  const [corrupt, setCorrupt] = useState(false);
  const [status, setStatus] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [backReview, setBackReview] = useState<{ record: BtcClaimRecord; state: BtcEnvelopeState; confirmedSats: bigint; feeSats: bigint; outputSats: bigint } | null>(null);
  const sender = keypair?.publicKey.toBase58() ?? null;

  /** Reads device-only outgoing requests + payer receipts; corrupt reads as corrupt, never empty. */
  const loadRequestRecords = useCallback((claimRecs: BtcClaimRecord[]): { outgoing: OutgoingRequest[]; receipts: RequestReceipt[] } => {
    // A seal receipt left prepared/ambiguous by a closed tab reconciles
    // from its claim record once funding is CONFIRMED, on every load.
    // Funding broadcast alone never upgrades it: broadcast-accepted is
    // not confirmed on Bitcoin.
    try { reconcileBtcSealReceipts(localStorage, claimRecs); } catch { /* corrupt receipt store reads as corrupt below */ }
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
    const state = readBtcClaimState(localStorage);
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
      if (!e.key || e.key === REQUEST_RECEIPTS_KEY || e.key === REQUEST_OUTGOING_KEY || e.key === BTC_CLAIM_LINKS_KEY) refresh();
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
    if (!vault || !keypair) { setOwnBtc(null); return; }
    let live = true;
    void loadMainnet().then((m) => m.getMultichainAddresses()).then((r) => {
      if (live) setOwnBtc(r.kind === "ok" ? r.addresses.btc : null);
    }).catch(() => { if (live) setOwnBtc(null); });
    return () => { live = false; };
  }, [vault, keypair]);

  // Payer guards for the opened BTC request. The already-paid guard is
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
        chain: "bitcoin", asset: "BTC", amount: requestFrom.amount, address: requestFrom.address,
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
        v: 1, id: newReceiptId(), reference: requestFrom.reference, chain: "bitcoin",
        asset: "BTC", amount: requestFrom.amount, mode: fields.mode,
        from: fields.from, to: fields.to, envelope: fields.envelope,
        claimRecordId: fields.claimRecordId, tx: null, status: "prepared",
        fingerprint: requestFrom.reference ? null : oldRequestFingerprint({
          chain: "bitcoin", asset: "BTC", amount: requestFrom.amount, address: requestFrom.address,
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
    const amountSats = parseBtc(amount);
    if (amountSats === null) return setError("Enter a BTC amount like 0.0001. Nothing was sent.");
    // A seal that does not match the referenced request can never become
    // its receipt: refuse before any Bitcoin read or broadcast.
    if (requestFrom?.reference && amountSats !== parseBtc(requestFrom.amount))
      return setError(`This seal does not match the request (${requestFrom.amount} BTC), so nothing was sent. Seal the requested amount, or make your own link from Send.`);
    setBusy("review");
    try {
      assertBtcClaimStoreWritable(localStorage);
      const key = newBtcClaimKey();
      try {
        const envelopeAddress = await btcEnvelopeAddress(key);
        const fragment = encodeBtcClaimFragment(key);
        const m = await loadMainnet();
        const p = await m.prepareBtcClaimFund({
          envelopeAddress, amountSats, reviewExpiresAtMs: Date.now() + 10 * 60_000,
        });
        const createdAt = Date.now();
        const expiresAt = btcClaimExpiryMs(createdAt, expiryDays);
        if (!expiresAt) throw new Error("Pick an expiry reminder. Nothing was sent.");
        const record: BtcClaimRecord = {
          v: 1, id: envelopeAddress, chain: "bitcoin",
          amountSats: amountSats.toString(), senderAddress: p.from,
          createdAt, expiresAt, funding: "pending", takenBack: false,
          secret: await sealFragment(fragment, envelopeAddress),
        };
        if (!validBtcClaimRecord(record)) throw new Error("This BTC claim link record could not be saved. Nothing was sent.");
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
    // funding callback is that boundary — before it (including a
    // referenced receipt-capture failure inside it), nothing was
    // broadcast; after it, the funding may land.
    let stage: ReceiptAttemptStage = "pre-broadcast";
    let fundingTxid: string | null = null;
    try {
      if (requestFrom && doorsBlocked)
        throw new Error("Check the request warning first — go Back to see it and confirm there. Nothing was sent.");
      const requestMismatch = requestFrom !== null &&
        prepared.intent.amountSats !== parseBtc(requestFrom.amount);
      if (requestMismatch && requestFrom?.reference)
        throw new Error(`This seal does not match the request (${requestFrom.amount} BTC), so nothing was sent. Seal the requested amount, or make your own link from Send.`);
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
      addBtcClaimRecord(localStorage, pending.record);
      load();
      const m = await loadMainnet();
      let signedInfo: { fundingRaw: string; fundingTxid: string } | null = null;
      const result = await m.signAndSendBtcClaimFund(prepared, (h) => {
        if (receiptRec) {
          // Referenced: a capture failure throws inside this callback, the
          // signer aborts before broadcast, and this attempt is
          // failed-known below. Old link: warn and proceed.
          const captured = captureSignedReceiptTx(localStorage, receiptRec, h.fundingTxid, {
            referenced: Boolean(requestFrom?.reference),
          });
          if (captured) setActiveReceipt(captured);
          else setReceiptWarn("This old request link's receipt could not save the transaction on this device. Keep the transaction link yourself.");
          load();
        }
        signedInfo = h;
        fundingTxid = h.fundingTxid;
        stage = "broadcast-unknown";
        try { updateBtcClaimRecord(localStorage, pending.record.id, h); } catch { /* row stays pending */ }
      });
      const fundingInfo = signedInfo ?? { fundingTxid: result.txid };
      updateBtcClaimRecord(localStorage, pending.record.id, { funding: "broadcast", ...fundingInfo });
      // Broadcast-accepted is NOT confirmed on Bitcoin: the receipt says
      // broadcast until a confirmed funding read reconciles it.
      moveReceipt(receiptRec, "broadcast", result.txid);
      const record = { ...pending.record, funding: "broadcast" as const, ...fundingInfo };
      setDirectReview(null);
      setMade({
        amount: formatBtc(BigInt(record.amountSats)), record, fragment: pending.fragment,
        backupCode: btcClaimBackupCodeFromFragment(pending.fragment, record),
      });
      setPrepared(null);
      pendingRef.current = null;
      load();
    } catch (e) {
      // Failed-known only on structural proof of non-broadcast; a seal that
      // may have landed stays ambiguous with its txid.
      if (receiptRec) {
        const failure = receiptFailureStatus(stage, fundingTxid);
        moveReceipt(receiptRec, failure.status, failure.tx);
      }
      // Link NOT revealed. Pending row is the recovery path.
      setError(`${await mainnetErrText(e)} The link was not revealed — check the dispatch below, or take the envelope back.`);
      setPrepared(null);
      pendingRef.current = null;
      load();
    } finally { setBusy(null); }
  }

  function copyRecord(r: BtcClaimRecord) {
    void copyLater(async () => buildBtcClaimUrl(await openFragment(r.secret, r.id)),
      "Your BTC claim link", "BTC claim link copied", { sensitive: true });
  }

  async function check(r: BtcClaimRecord) {
    setBusy(`check:${r.id}`);
    try {
      const state = await readBtcEnvelope(r.id);
      if (state.confirmedSats > 0n && r.funding !== "confirmed") {
        try { updateBtcClaimRecord(localStorage, r.id, { funding: "confirmed" }); load(); } catch { /* status still shows */ }
      }
      setStatus((s) => ({
        ...s,
        [r.id]: state.confirmedSats > 0n
          ? `${formatBtc(state.confirmedSats)} BTC in envelope · waiting to be claimed`
          : state.unconfirmedSats > 0n
            ? "Sealing — waiting for Bitcoin confirmation (usually about 10 minutes)"
            : (r.takenBack ? "Taken back" : "Empty — claimed or taken back"),
      }));
    } catch (e) {
      setStatus((s) => ({ ...s, [r.id]: e instanceof Error ? e.message : "Couldn't read Bitcoin." }));
    } finally { setBusy(null); }
  }

  async function reviewTakeBack(r: BtcClaimRecord) {
    setBusy(`back:${r.id}`); setError(null);
    try {
      const state = await readBtcEnvelope(r.id);
      if (state.confirmedSats === 0n) throw new Error(state.unconfirmedSats > 0n
        ? "Sealing — waiting for Bitcoin confirmation. Take-back opens after it confirms."
        : "This envelope is already empty — claimed or taken back.");
      const sweep = planBtcClaimSweep({
        envelopeAddress: r.id, destination: r.senderAddress,
        utxos: state.utxos, feeRateSatVb: state.feeRateSatVb,
      });
      if (!sweep.ok) throw new Error(sweep.reason);
      setBackReview({ record: r, state, confirmedSats: state.confirmedSats, feeSats: sweep.value.feeSats, outputSats: sweep.value.outputSats });
    } catch (e) {
      setError(await mainnetErrText(e));
    } finally { setBusy(null); }
  }

  async function takeBack(r: BtcClaimRecord) {
    const review = backReview;
    if (!review || review.record.id !== r.id || review.state.envelopeAddress !== r.id)
      return setError("Review the take-back again. Nothing was sent.");
    setBusy(`back:${r.id}`); setError(null);
    try {
      const fragment = await openFragment(r.secret, r.id);
      // Bind to the exact reviewed state: sweepBtcEnvelope re-reads
      // and refuses a changed UTXO set or a fee above the reviewed
      // rate, so confirm can never sign different numbers.
      const result = await sweepBtcEnvelope({ fragment, destination: r.senderAddress, reviewed: review.state });
      updateBtcClaimRecord(localStorage, r.id, { takenBack: result.leftoverSats === 0n, sweepTxid: result.txid });
      setMsg(result.leftoverSats > 0n
        ? `Take-back of ${formatBtc(result.outputSats)} BTC broadcast — first to confirm lands. ${formatBtc(result.leftoverSats)} BTC remains in the envelope.`
        : `Take-back of ${formatBtc(result.outputSats)} BTC broadcast to your Bitcoin address — first to confirm lands.`);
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
    if (ownBtc && ownBtc.toLowerCase() === requestFrom.address.toLowerCase())
      return setError("That's your own Bitcoin address — nothing to pay.");
    setBusy("direct-review"); setError(null);
    try {
      const amountSats = parseBtc(requestFrom.amount);
      if (amountSats === null) throw new Error("That request amount isn't valid. Nothing was sent.");
      const m = await loadMainnet();
      const review = await m.prepareBtcSend({
        destination: requestFrom.address, amountSats, expiresAtMs: Date.now() + 10 * 60_000,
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
    // or its outcome may be unknown, with the txid already on the receipt.
    let stage: ReceiptAttemptStage = "pre-broadcast";
    let signedTxid: string | null = null;
    const onSigned = (txid: string) => {
      if (receiptRec) {
        // Referenced: a capture failure throws, the signer aborts before
        // broadcast, and this attempt is failed-known below. Old link:
        // warn and proceed, keeping the txid in memory for the card.
        const captured = captureSignedReceiptTx(localStorage, receiptRec, txid, {
          referenced: Boolean(requestFrom.reference),
        });
        if (captured) setActiveReceipt(captured);
        else setReceiptWarn("This old request link's receipt could not save the transaction on this device. Keep the transaction link yourself.");
        load();
      }
      signedTxid = txid;
      stage = "broadcast-unknown";
    };
    const onSent = (txid: string) => { stage = "sent"; moveReceipt(receiptRec, "broadcast", txid); };
    try {
      if (doorsBlocked) throw new Error("Check the request warning first — go Back to see it and confirm there. Nothing was sent.");
      // Reviewed intent must still be the request: amount + destination bound.
      if (!requestAddressEqual("bitcoin", directReview.intent.destination, requestFrom.address) ||
          directReview.intent.amountSats !== parseBtc(requestFrom.amount))
        throw new Error("This payment does not match the request, so nothing was sent. Open the request link again.");
      // Prepared receipt saved before broadcast; referenced refusal happens here.
      receiptRec = prepareReceipt({ mode: "direct", from: directReview.from, to: directReview.intent.destination, envelope: null, claimRecordId: null });
      const m = await loadMainnet();
      // This review confirms once: spent before the signer attempt, so a
      // pay-again goes through a fresh review instead of a used intent.
      setDirectReviewSpent(true);
      const result = await m.signAndSendBtc(directReview, onSent, onSigned);
      // Broadcast-accepted is not confirmed: only the signer's two-source
      // confirmation read earns the confirmed receipt.
      moveReceipt(receiptRec, result.confirmed ? "confirmed" : "broadcast", result.txid);
      setDirectPaid(result);
      setDirectReview(null);
      setDirectReviewSpent(false);
    } catch (e) {
      if (signedTxid) setDirectAmbiguous(signedTxid);
      if (receiptRec) {
        const failure = receiptFailureStatus(stage, signedTxid);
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
    const key = decodeBtcClaimFragment(fragment);
    if (!key) throw new Error("That BTC claim link is damaged. Nothing was saved.");
    try {
      const derived = await btcEnvelopeAddress(key);
      if (derived.toLowerCase() !== envelopeId.toLowerCase())
        throw new Error("That saved copy doesn't match its envelope. Nothing was saved.");
    } finally { key.fill(0); }
  }

  async function resume(r: BtcClaimRecord) {
    if (!r.fundingRaw || !r.fundingTxid) return;
    setBusy(`resume:${r.id}`); setError(null);
    try {
      const ok = await resumeBtcClaimFunding({ fundingRaw: r.fundingRaw, fundingTxid: r.fundingTxid });
      const m = await loadMainnet();
      await m.recheckBtcSendLock().catch(() => false);
      if (ok) {
        updateBtcClaimRecord(localStorage, r.id, { funding: "confirmed" });
        setMsg("Funding confirmed. Your BTC claim link is ready to copy below.");
        load();
      } else {
        updateBtcClaimRecord(localStorage, r.id, { funding: "broadcast" });
        setMsg("Funding broadcast accepted — sealing until Bitcoin confirms (usually about 10 minutes). Your link is ready to copy below; do not seal a second link for this envelope.");
        load();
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
      const entry = await encryptBtcRecallEntry(sender, record, made.fragment, signRecall(recallKeyMessage(sender)));
      await recallApi("save", entry);
      setMsg("Saved to your wallet. On a new phone, unlock this same wallet and tap Restore with my wallet. SolPortal only holds the encrypted copy — it cannot open it.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "That save failed.");
    } finally { setBusy(null); }
  }

  async function restoreWithWallet() {
    setMsg(null);
    try {
      assertBtcClaimStoreWritable(localStorage);
      if (!sender) return setMsg("Unlock the wallet that made your links first.");
      const { entries } = await recallApi("list");
      const btcEntries = (entries ?? []).filter(validRecallEntry).filter((e) => e.network === "bitcoin");
      if (!btcEntries.length) return setMsg("No saved BTC take-back copies for this wallet yet.");
      const keySignature = signRecall(recallKeyMessage(sender));
      const sealed: BtcClaimRecord[] = [];
      for (const entry of btcEntries) {
        const payload = await decryptBtcRecallEntry(sender, entry, keySignature);
        const { fragment, ...rest } = payload;
        await assertFragmentBinds(fragment, payload.id);
        const rec = { ...rest, secret: await sealFragment(fragment, payload.id) };
        if (!validBtcClaimRecord(rec)) throw new Error("A saved BTC take-back copy could not be read. Nothing was restored.");
        sealed.push(rec);
      }
      const added = addBtcClaimRecordsBatch(localStorage, sealed);
      load();
      setMsg(added ? `BTC take-back restored for ${added} link${added === 1 ? "" : "s"}.` : "Those BTC links are already saved here. Nothing changed.");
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
  async function showDetailCode(r: BtcClaimRecord) {
    const seq = ++detailCodeSeq.current;
    setDetailCode(null);
    setError(null);
    try {
      const code = btcClaimBackupCodeFromFragment(await openFragment(r.secret, r.id), r);
      if (detailCodeSeq.current !== seq) return;
      if (!code) throw new Error("This saved BTC link is damaged.");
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
   * Paste-restore one BTC take-back code. Parsed and sealed locally;
   * the code never reaches a server, log, analytics or URL, and the
   * textarea clears on success and failure alike.
   */
  async function restoreBackupCode() {
    setRestoreMsg(null);
    try {
      assertBtcClaimStoreWritable(localStorage);
      if (isSolanaClaimBackupCodeTextForBtc(restoreCode))
        return setRestoreMsg("That's a Solana take-back code — use the Solana tab above. Nothing was restored.");
      if (isEthClaimBackupCodeTextForBtc(restoreCode))
        return setRestoreMsg("That's an Ethereum take-back code — use the Ethereum tab above. Nothing was restored.");
      if (isBnbClaimBackupCodeTextForBtc(restoreCode))
        return setRestoreMsg("That's a BNB take-back code — use the BNB tab above. Nothing was restored.");
      const parsed = parseBtcClaimBackupCode(restoreCode);
      if (!parsed) return setRestoreMsg("That code could not be read. Check every group and try again. Nothing was restored.");
      try {
        if (records.some((r) => r.id.toLowerCase() === parsed.envelopeAddress.toLowerCase()))
          return setRestoreMsg("That link is already saved here. Nothing changed.");
        const fragment = encodeBtcClaimFragment(parsed.privateKey);
        const rec = restoredBtcClaimRecord(parsed, await sealFragment(fragment, parsed.envelopeAddress), Date.now());
        if (!validBtcClaimRecord(rec)) throw new Error("That code could not be restored safely. Nothing was restored.");
        const added = addBtcClaimRecordsBatch(localStorage, [rec]);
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

  const amountValid = parseBtc(amount) !== null;
  return (
    <div>
      <section className="pt-2" data-testid="btc-claim-hero">
        <p className="text-center font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">SolPortal Dispatch · Bitcoin</p>
        <h2 style={SERIF} className="mt-2 text-center text-[34px] leading-[1.08] font-normal text-balance text-[#f3ead8]">
          Seal <em className="text-[#e0b86a]">BTC</em> in a link.
        </h2>
        <p className="mx-auto mt-2 max-w-72 text-center text-sm text-pretty text-muted">
          DM it to one person. Anyone with the link can claim it.
        </p>
        <p className="mx-auto mt-1 max-w-80 text-center text-xs text-pretty text-muted">
          Pays BTC on Bitcoin only. No SolPortal fee. The link opens after Bitcoin confirms the funding, usually about 10 minutes.
        </p>
        <BtcEnvelopePhoto amountLabel={amountValid ? `${amount.trim()} BTC` : null} className="mx-auto mt-1 w-full max-w-[248px]" />
      </section>
      {!prepared && !made && !requestFrom ? (
        <div className="mx-auto mt-1 grid max-w-72 grid-cols-2 rounded-full border border-[#e0b86a]/40 p-1" role="tablist" aria-label="Send or request BTC">
          {(["send", "request"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
              className={`h-10 rounded-full text-sm capitalize ${tab === t ? engravedGoldButton : "text-muted"}`}>{t}</button>
          ))}
        </div>
      ) : null}
      {requestFrom && !prepared && !made ? (
        <section className="pt-2 text-center" data-testid="btc-claim-request-from">
          <p className="font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">Open request · Bitcoin</p>
          <h3 style={SERIF} className="mt-3 text-[32px] leading-[1.1] font-normal text-balance text-[#f3ead8]">
            {requestFrom.handle ? `${requestFrom.handle} asks for ${requestFrom.amount} BTC` : `Someone asks for ${requestFrom.amount} BTC`}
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
            <div className="mx-auto mt-3 max-w-96 rounded-control border border-[#e0b86a]/60 p-4" role="alert" data-testid="btc-request-already-paid">
              <p className="text-base font-semibold text-[#f3ead8]">{payerReceipts[0]?.status === "prepared" ? "A payment for this request was prepared on this device." : payerReceipts[0]?.status === "broadcast" ? "You already broadcast a payment for this request on this device." : "You already paid this request on this device."}</p>
              {payerReceipts[0]?.status === "prepared" ? <p className="mt-1 text-sm text-pretty text-muted">It may not have gone through — check your wallet activity before paying again.</p> : null}
              {payerReceipts[0]?.status === "broadcast" ? <p className="mt-1 text-sm text-pretty text-muted">Broadcast accepted is not confirmed yet — Bitcoin confirmation usually takes about 10 minutes. Check the transaction before paying again.</p> : null}
              <p className="mt-1 text-sm text-pretty text-muted">
                Both pay doors are hidden so you do not pay twice by accident. This check is this device only —
                another device or person can still pay it. Requests are not single-use.
              </p>
              {payerReceipts[0] && !directAmbiguous ? <BtcReceiptCard receipt={payerReceipts[0]} copy={copy} sealNote={payerReceipts[0].mode === "seal"} /> : null}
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
            <div className="mx-auto mt-3 max-w-96 rounded-control border border-[#e0b86a]/60 p-4" role="alert" data-testid="btc-request-expired">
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
            <p className="mx-auto mt-2 max-w-80 text-sm text-pretty text-muted">Handle isn't verified — anyone can type it. Check this Bitcoin address is who you mean to pay. Payment is final once it confirms, no take-back. No SolPortal fee on direct pay; the miner fee applies. Direct cap 0.002 BTC and 1 SOL of value.</p>
            <p className="mx-auto mt-2 max-w-80 font-mono text-xs break-all text-[#f3e3bd]">{requestFrom.address}</p>
            {directPaid ? (<div className="mt-3">
              <p className="text-sm" role="status">{directPaid.confirmed ? "Paid and confirmed on Bitcoin." : "Broadcast accepted — waiting for Bitcoin confirmation, usually about 10 minutes. That is not confirmed yet."} <a href={`https://mempool.space/tx/${directPaid.txid}`} target="_blank" rel="noreferrer" className="text-accent underline">View on mempool.space</a></p>
              {(() => { const r = receiptForDirect(activeReceipt, directPaid.txid, requestFrom.reference); return r ? <BtcReceiptCard receipt={r} copy={copy} /> : null; })()}
              <button type="button" className="mt-3 text-sm font-semibold text-[#e0b86a] underline" onClick={() => { setDirectPaid(null); setActiveReceipt(null); setDirectReviewSpent(false); }}>Back to the request</button>
            </div>)
            : directReview ? (
              <div className={`${engravedGoldCard} mt-4 p-5 text-left`}>
                <h4 style={SERIF} className="text-2xl text-[#f3ead8]">Pay {formatBtc(directReview.intent.amountSats)} BTC directly?</h4>
                <p className="mt-2 text-sm">To this Bitcoin address:</p>
                <p className="font-mono text-xs break-all text-muted">{directReview.intent.destination}</p>
                <dl className="mt-3 space-y-1 text-sm">
                  <div className="flex justify-between gap-3"><dt className="text-muted">Miner fee</dt><dd className="tabular-nums">{formatBtc(directReview.feeSats)} BTC</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted">SolPortal fee</dt><dd>$0</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted">Beta cap</dt><dd>0.002 BTC · 1 SOL of value</dd></div>
                </dl>
                <p className="mt-2 text-xs text-pretty text-muted">Final once confirmed. No take-back on direct pay.</p>
                {directAmbiguous ? (<div className="mt-3 rounded-control border border-[#e0b86a]/50 p-3">
                  <p className="text-sm text-pretty">This payment may already be on its way — check it before paying again.</p>
                  <a href={`https://mempool.space/tx/${directAmbiguous}`} target="_blank" rel="noreferrer" className="mt-2 block text-sm text-accent underline">View on mempool.space</a>
                  {(() => { const r = receiptForDirect(activeReceipt, directAmbiguous, requestFrom.reference); return r ? <BtcReceiptCard receipt={r} copy={copy} /> : null; })()}
                </div>) : null}
                {directReviewSpent && busy !== "direct-send" ? (
                  <p className="mt-3 text-sm text-pretty text-muted">
                    That review was used. Check the request warning above, then review again before paying — a fresh review keeps the signer intent fresh.
                  </p>
                ) : null}
                <button type="button" disabled={!directReviewConfirmable({ busy, ambiguousTxid: directAmbiguous, reviewSpent: directReviewSpent })} className={`${stampedPrimary} mt-4 disabled:opacity-40`} onClick={() => void confirmDirectPay()}>
                  {busy === "direct-send" ? "Paying…" : `Confirm pay ${formatBtc(directReview.intent.amountSats)} BTC`}
                </button>
                {directReviewSpent && busy !== "direct-send" ? (
                  <button type="button" className="mt-2 w-full text-sm font-semibold text-[#e0b86a] underline" onClick={() => { setDirectReview(null); setDirectAmbiguous(null); setActiveReceipt(null); setDirectReviewSpent(false); }}>Review again</button>
                ) : null}
                <button type="button" disabled={busy === "direct-send"} className="mt-2 w-full text-sm font-semibold text-muted underline" onClick={() => { setDirectReview(null); setDirectAmbiguous(null); setActiveReceipt(null); setDirectReviewSpent(false); }}>Back</button>
              </div>
            ) : doorsBlocked ? <p className="mt-3 text-sm text-muted">Pay doors are hidden until you confirm above.</p>
            : vault && keypair ? (
              <button type="button" disabled={busy !== null} onClick={() => void startDirectPay()} className={`${stampedPrimary} mt-4 disabled:opacity-40`}>
                {busy === "direct-review" ? "Checking Bitcoin…" : `Pay ${requestFrom.amount} BTC directly`}
              </button>
            ) : <p className="mt-3 text-sm text-muted">Unlock your wallet below to pay.</p>}
            <p className="mt-3 text-xs text-muted">Or seal a claim link below and DM it back instead. Seal cap 0.002 BTC and 0.5 SOL of value, no SolPortal fee.</p>
          </>) : <p className="mx-auto mt-2 max-w-80 text-sm text-pretty text-muted">Handle isn't verified — match it to who messaged you. Seal it below, DM the claim link back yourself. Nothing sends on its own. Seal cap 0.002 BTC and 0.5 SOL of value, no SolPortal fee.</p>}
        </section>
      ) : null}
      {tab === "request" && !requestFrom && !prepared && !made ? (() => {
        const req = validateBtcClaimRequest({ amount: reqAmount, handle: reqHandle, note: reqNote, address: reqDirect ? reqAddress : null });
        // Mint-on-share: no reference exists until the first share/copy/post
        // tap. That tap mints + saves + shows the short reference; the next
        // tap shares that exact frozen link. Any field change is a new
        // snapshot and mints a fresh reference on the next tap. Shareable
        // only while the outgoing record is still saved and unexpired.
        const mintedForReq = Boolean(req && mintedRequestUsable(minted, {
          asset: "BTC", amount: req.amount, handle: req.handle, note: req.note, address: req.address,
        }, outgoing, Date.now()));
        // After a reload the minted state is gone but the outgoing record
        // is not: exact same fields adopt the saved reference instead of
        // minting a second record for one ask.
        const activeMinted = mintedForReq && minted ? minted
          : req ? mintedFromOutgoing(outgoing, {
              asset: "BTC", amount: req.amount, handle: req.handle, note: req.note, address: req.address,
            }, Date.now())
          : null;
        const reqWithRef = req && activeMinted
          ? validateBtcClaimRequest({ amount: req.amount, handle: req.handle, note: req.note, address: req.address, reference: activeMinted.reference, expiresAt: activeMinted.expiresAt })
          : null;
        const btcOutgoing = outgoing.filter((o) => o.chain === "bitcoin");
        const mintThen = (share: (r: BtcClaimRequest, url: string) => void) => {
          if (!req) return;
          if (reqWithRef && activeMinted) return share(reqWithRef, buildBtcClaimRequestUrl(reqWithRef));
          try {
            const fresh = ensureMintedRequest(mintedForReq ? minted : null, {
              asset: "BTC", amount: req.amount, handle: req.handle, note: req.note, address: req.address,
            }, { nowMs: Date.now(), takenReferences: new Set(outgoing.map((o) => o.reference)) });
            addOutgoingRequest(localStorage, {
              v: 1, reference: fresh.reference, chain: "bitcoin", asset: "BTC", amount: req.amount,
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
          <section className="pt-2" data-testid="btc-claim-request">
            <p className="text-center text-sm text-pretty text-muted">{reqDirect ? "They tap Pay. It goes straight to your Bitcoin address." : "They seal it and DM the claim link back."}</p>
            <LedgerRule left="Amount" right={<span className="text-sm font-semibold text-[#f3e3bd]">BTC · Bitcoin</span>} />
            <div className="mt-3 grid grid-cols-4 gap-2" aria-label="BTC request presets">
              {BTC_PRESETS.map((v) => (
                <ClaimTicketButton key={v} label={`${v} BTC`} primary={v} secondary="BTC"
                  selected={reqAmount === v} onClick={() => setReqAmount(v)} />
              ))}
              <ClaimTicketButton label="Custom BTC amount" primary="Custom" secondary="Enter"
                selected={reqAmount !== "" && !(BTC_PRESETS as readonly string[]).includes(reqAmount)}
                onClick={() => setReqAmount("")} />
            </div>
            <label className="mt-3 block text-xs text-muted" htmlFor="btc-request-amount">Custom amount (BTC, 0.00005–0.002)</label>
            <input id="btc-request-amount" inputMode="decimal" autoComplete="off" value={reqAmount}
              onChange={(e) => setReqAmount(e.target.value.replace(",", "."))} placeholder="0.00005"
              className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-lg tabular-nums`} />
            <label className="mt-4 flex items-start gap-3 text-sm">
              <input type="checkbox" checked={reqDirect} className="mt-0.5 size-5 accent-[#e0b86a]"
                onChange={(e) => { setReqDirect(e.target.checked); if (e.target.checked && !reqAddress && ownBtc) setReqAddress(ownBtc); }} />
              <span>Let them pay me directly<span className="block text-xs text-muted">Your address goes in the link. Anyone with the link can see it, forever if you post it.</span></span>
            </label>
            {reqDirect ? (<>
              <label className="mt-3 block text-xs text-muted" htmlFor="btc-request-address">Your Bitcoin address</label>
              <input id="btc-request-address" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={reqAddress}
                onChange={(e) => setReqAddress(e.target.value.trim())} placeholder="bc1q…"
                className={`${engravedInsetTray} mt-1 h-12 w-full px-3 font-mono text-xs`} />
              {reqAddress && ownBtc && reqAddress.toLowerCase() !== ownBtc.toLowerCase()
                ? <p className="mt-2 text-xs text-danger" role="alert">That is not your SolPortal Bitcoin address. Direct pay would go there, final.</p> : null}
              {!ownBtc ? <p className="mt-2 text-xs text-muted">Unlock to prefill your own address, or paste it carefully.</p> : null}
            </>) : null}
            <label className="mt-3 block text-xs text-muted" htmlFor="btc-request-handle">Your X handle (optional, shows on the request)</label>
            <input id="btc-request-handle" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={reqHandle}
              onChange={(e) => setReqHandle(e.target.value)} placeholder="@you"
              className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-base`} />
            <label className="mt-3 block text-xs text-muted" htmlFor="btc-request-note">Note (optional, plain words, no links)</label>
            <input id="btc-request-note" autoComplete="off" maxLength={80} value={reqNote} onChange={(e) => setReqNote(e.target.value)}
              className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-base`} />
            {reqAmount && !req ? <p className="mt-2 text-xs text-danger">Check the amount (0.00005–0.002 BTC), address, handle and note.</p> : null}
            <div className="mt-4 grid gap-2">
              <button type="button" disabled={!req} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => mintThen((_r, url) => void copy(url, "Your BTC request link", "BTC request link copied"))}>
                <Copy className="mr-1.5 size-4" aria-hidden /> Copy request link
              </button>
              <button type="button" disabled={!req} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => mintThen((r, url) => {
                  const message = btcClaimRequestMessage(r, url);
                  if (navigator.share) void navigator.share({ title: "SolPortal request", text: message }).catch((e: unknown) => {
                    if (!(e instanceof DOMException && e.name === "AbortError")) void copy(message, "Your request message", "Message copied — paste it in a private DM");
                  });
                  else void copy(message, "Your request message", "Message copied — paste it in a private DM");
                })}>Send privately</button>
              <button type="button" disabled={!req} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => mintThen((r, url) => window.open(btcClaimRequestPostOnXUrl(r, url), "_blank", "noopener,noreferrer"))}>Post on X</button>
            </div>
            <p className="mt-2 text-center text-xs text-pretty text-muted" aria-live="polite">
              {activeMinted
                ? `Reference ${shortRequestReference(activeMinted.reference)} · expires ${new Date(activeMinted.expiresAt).toLocaleDateString()} · saved on this device only, so a payer receipt can match this request. Changing any field makes a new reference.`
                : "First tap adds a reference inside the link only (never the preview), so a payer receipt can match this exact request. It expires in 7 days."}
            </p>
            {mintMsg ? <p className="mt-2 text-center text-xs text-pretty text-[#f3e3bd]" aria-live="polite">{mintMsg}</p> : null}
            <p className="mt-3 text-center text-xs text-pretty text-muted">{reqDirect ? "Safe to post — no secret in it, but your address is in it. No SolPortal fee on direct pay." : "Safe to post — no secret in it. You get paid only when they DM the sealed claim link back and you claim it."}</p>
            <div className="mt-6 border-t border-[#e0b86a]/25 pt-4" data-testid="btc-request-outgoing">
              <h3 className="text-base font-semibold text-[#f3ead8]">Your BTC requests on this device</h3>
              <p className="mt-1 text-xs text-pretty text-muted">
                Saved on this device only — never sent to SolPortal. Clearing browser data loses this list and receipt matching with it.
              </p>
              {outgoingCorrupt ? (
                <p className="mt-2 text-sm text-danger" role="alert">Your saved requests could not be read, so nothing was changed. The saved data was left exactly as it is.</p>
              ) : btcOutgoing.length === 0 ? (
                <p className="mt-2 text-sm text-muted">No saved BTC requests yet. Sharing a request above saves it here.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {btcOutgoing.map((o) => (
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
              {btcOutgoing.length > 10 ? <p className="mt-2 text-xs text-muted">{btcOutgoing.length} saved BTC requests on this device. Delete any of them here.</p> : null}
              <label className="mt-5 block text-sm font-semibold text-[#f3ead8]" htmlFor="btc-paste-receipt">Check a payer receipt</label>
              <p className="mt-1 text-xs text-pretty text-muted">Paste the receipt text they sent you. This checks it against your saved BTC requests on this device — then check the transaction itself.</p>
              <textarea id="btc-paste-receipt" value={pasteReceipt} onChange={(e) => { setPasteReceipt(e.target.value); setMatchResult(null); setMatchTx(null); }}
                rows={5} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                placeholder="Paste receipt text here"
                className={`${engravedInsetTray} mt-2 w-full px-3 py-2 font-mono text-xs`} />
              <button type="button" className={`${stampedPrimary} mt-2`}
                onClick={() => {
                  setMatchResult(matchReceiptText(pasteReceipt, btcOutgoing));
                  const parsed = parseReceiptText(pasteReceipt);
                  setMatchTx(parsed && parsed.chain === "bitcoin" ? parsed.tx : null);
                }}>
                Check receipt
              </button>
              {matchResult ? (
                <div className="mt-3 rounded-control border border-[#e0b86a]/50 p-3" aria-live="polite" data-testid="btc-receipt-match">
                  <p className="text-sm text-pretty">
                    {matchResult.kind === "matches" && matchResult.status === "broadcast"
                      ? `This receipt matches your saved request (${matchResult.outgoing.amount} ${matchResult.outgoing.asset}, ${shortRequestReference(matchResult.outgoing.reference)}), and it shows the payment was broadcast — not yet confirmed on Bitcoin. Wait for confirmation and check the transaction before treating this as paid.`
                      : matchResult.kind === "matches"
                        ? `This receipt matches your saved request (${matchResult.outgoing.amount} ${matchResult.outgoing.asset}, ${shortRequestReference(matchResult.outgoing.reference)}), and it says the payment confirmed. Check the transaction before trusting it — receipt text alone is not proof.`
                      : matchResult.kind === "prepared"
                        ? `The reference is one of yours (${matchResult.outgoing.amount} ${matchResult.outgoing.asset}), but this receipt only shows a payment was prepared — not that it was sent. Ask them for the broadcast or confirmed receipt.`
                        : matchResult.kind === "ambiguous"
                          ? `The reference is one of yours (${matchResult.outgoing.amount} ${matchResult.outgoing.asset}), but the payment outcome is unconfirmed. Check the transaction before treating this as paid.`
                          : matchResult.kind === "failed-known"
                            ? `The reference is one of yours (${matchResult.outgoing.amount} ${matchResult.outgoing.asset}), but this receipt shows that payment did not go through. Do not treat this as payment.`
                            : matchResult.kind === "fields-mismatch"
                        ? `The reference is one of yours, but the fields do not match your saved request (${matchResult.outgoing.amount} ${matchResult.outgoing.asset}). Do not treat this as payment for that request.`
                        : matchResult.kind === "no-saved"
                          ? "No saved BTC request on this device matches this receipt. It may belong to another device, or be an old link with no reference."
                          : "That receipt text could not be read. Ask them to copy the whole receipt again."}
                  </p>
                  {matchTx ? <a href={`https://mempool.space/tx/${matchTx}`} target="_blank" rel="noreferrer" className="mt-2 block text-sm text-accent underline">View on mempool.space</a> : null}
                </div>
              ) : null}
            </div>
          </section>
        );
      })() : null}
      {tab === "request" && !requestFrom ? null : directReview || directPaid ? null : requestFrom && doorsBlocked && !made && !prepared ? (
        <section className="pt-2 text-center" data-testid="btc-request-doors-blocked">
          <p className="text-sm text-pretty text-muted">Sealing is hidden too — confirm in the request warning above if you still mean to pay.</p>
        </section>
      ) : !vault || !keypair ? (
        <p className="mt-4 text-sm text-pretty">Unlock your SolPortal wallet first. BTC links send from your Bitcoin address; companion addresses are in Security.</p>
      ) : made ? (
        <section className={`${engravedGoldCard} mt-5 p-5`}>
          <BtcEnvelopePhoto amountLabel={`${made.amount} BTC`} className="mx-auto w-full max-w-[240px]" />
          <h3 style={SERIF} className="text-center text-2xl text-[#f3ead8]">Sealed. This link is the money.</h3>
          <p className="mt-2 text-sm text-pretty text-muted">{made.amount} BTC on Bitcoin. DM it privately — anyone with it can claim it. It opens after Bitcoin confirms the funding, usually about 10 minutes. Take it back until it's claimed.</p>
          <button type="button" className={`${stampedPrimary} mt-4`}
            onClick={() => void copy(buildBtcClaimUrl(made.fragment), "Your BTC claim link", "BTC claim link copied", { sensitive: true })}>
            <Copy className="mr-1.5 size-4" aria-hidden /> Copy BTC claim link
          </button>
          <button type="button" disabled={busy === "wallet-save"} className={`${stampedPrimary} mt-2 disabled:opacity-40`} onClick={() => void saveMadeToWallet()}>
            {busy === "wallet-save" ? "Saving…" : "Save take-back to my wallet"}
          </button>
          <p className="mt-2 text-xs text-pretty text-muted">Encrypted copy only — SolPortal cannot open it. Your wallet signature is still required to restore it.</p>
          <div className="mt-5 border border-[#e0b86a]/50 p-4" data-testid="btc-claim-backup-code">
            <h4 className="text-base font-semibold text-[#f3ead8]">Save your take-back code</h4>
            <p className="mt-1 text-sm text-pretty text-muted">Keep this code private. Anyone with it can take back or claim this BTC link. If you lose it and clear browser data, take-back is gone.</p>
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
          {(() => { const r = receiptForSeal(activeReceipt, made.record.id, requestFrom?.reference ?? null); return r ? <BtcReceiptCard receipt={r} copy={copy} sealNote /> : null; })()}
          <button type="button" className="mt-3 text-sm font-semibold text-[#e0b86a] underline" onClick={() => { setMade(null); setAmount(""); setActiveReceipt(null); }}>Seal another BTC link</button>
        </section>
      ) : prepared ? (
        <section className={`${engravedGoldCard} mt-5 p-5`}>
          <h3 style={SERIF} className="text-2xl text-[#f3ead8]">Before you seal {formatBtc(prepared.intent.amountSats)} BTC shut.</h3>
          <dl className="mt-3 space-y-1 text-sm">
            <div className="flex justify-between gap-3"><dt className="text-muted">Receiver gets</dt><dd className="tabular-nums">{formatBtc(prepared.intent.amountSats)} BTC + unused miner-fee reserve</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">SolPortal fee</dt><dd>$0</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Miner-fee reserve in envelope</dt><dd className="tabular-nums">{formatBtc(prepared.plan.reserveSats)} BTC</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Total debit (incl. miner fee {formatBtc(prepared.plan.minerFeeSats)} BTC)</dt><dd className="tabular-nums">{formatBtc(prepared.plan.totalDebitSats)} BTC</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Beta cap</dt><dd>0.002 BTC · 0.5 SOL of value</dd></div>
          </dl>
          <p className="mt-3 font-mono text-xs break-all text-muted">Envelope {prepared.intent.envelopeAddress}</p>
          <p className="mt-2 text-xs text-pretty text-muted">{BTC_CLAIM_EXPIRY_COPY} {BTC_CLAIM_CONFIRMATION_COPY} {BTC_CLAIM_RACE_COPY}</p>
          <button type="button" disabled={busy === "seal"} className={`${stampedPrimary} mt-4 disabled:opacity-40`} onClick={() => void seal()}>
            {busy === "seal" ? "Sealing — broadcasting funding…" : `Seal ${formatBtc(prepared.intent.amountSats)} BTC`}
          </button>
          <button type="button" disabled={busy === "seal"} className="mt-2 w-full text-sm font-semibold text-muted underline" onClick={() => { setPrepared(null); pendingRef.current = null; }}>Cancel — nothing sent</button>
        </section>
      ) : (
        <section>
          <LedgerRule left="Amount" right={<span className="text-sm font-semibold text-[#f3e3bd]">BTC</span>} />
          <p className="mt-3 text-sm text-muted">From: SolPortal Bitcoin address</p>
          <p className="mt-1 text-xs text-pretty text-muted">0.00005 BTC minimum · cap includes the miner-fee reserve · no SolPortal fee.</p>
          <div className="mt-3 grid grid-cols-4 gap-2" aria-label="BTC amount presets">
            {BTC_PRESETS.map((v) => (
              <ClaimTicketButton key={v} label={`${v} BTC`} primary={v} secondary="BTC"
                selected={amount === v && !custom}
                onClick={() => { setAmount(v); setCustom(false); }} />
            ))}
            <ClaimTicketButton label="Custom BTC amount" primary="Custom" secondary="Enter"
              selected={custom} onClick={() => { setCustom(true); setAmount(""); }} />
          </div>
          {custom ? (
            <>
              <label className="mt-3 block text-xs text-muted" htmlFor="btc-claim-amount">Amount (BTC)</label>
              <input id="btc-claim-amount" value={amount} onChange={(e) => setAmount(e.target.value.replace(",", "."))}
                inputMode="decimal" placeholder="0.00005" autoComplete="off" autoFocus
                className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-lg tabular-nums`} />
            </>
          ) : null}
          {amount && !amountValid ? <p className="mt-2 text-xs text-danger">Enter a BTC amount like 0.0001. Nothing was sent.</p> : null}
          <LedgerRule left="Take-back reminder" />
          <div className="mt-3 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Take-back reminder">
            {BTC_CLAIM_EXPIRY_DAYS.map((d) => (
              <ClaimTicketButton key={d} radio label={`${d} day${d === 1 ? "" : "s"}`}
                primary={String(d)} secondary={d === 1 ? "Day" : "Days"}
                selected={expiryDays === d} onClick={() => setExpiryDays(d)} />
            ))}
          </div>
          <p className="mt-2 text-xs text-pretty text-muted">After that, it shows Take back now first. It never returns by itself — you tap take-back.</p>
          <button type="button" disabled={busy !== null || corrupt || !amountValid}
            className={`${stampedPrimary} mt-4 ${!amountValid ? "grayscale opacity-40 saturate-0" : ""} disabled:opacity-40`}
            onClick={() => void review()}>
            {busy === "review" ? "Checking Bitcoin\u2026" : amountValid ? `Seal ${amount.trim()} BTC` : "Choose an amount"}
          </button>
          <p className="mt-3 text-center text-xs text-muted">{BTC_HONESTY}</p>
        </section>
      )}
      {error ? <p className="mt-3 text-sm text-red-300" role="alert">{error}</p> : null}
      {msg ? <p className="mt-3 text-sm" role="status">{msg}</p> : null}

      {backReview ? (
        <section className={`${engravedGoldCard} mt-5 p-5`} role="alertdialog" aria-label="Review take-back">
          <h3 style={SERIF} className="text-2xl text-[#f3ead8]">Take this BTC back?</h3>
          <p className="mt-2 text-sm tabular-nums">Envelope holds {formatBtc(backReview.confirmedSats)} BTC. You get back {formatBtc(backReview.outputSats)} BTC after the {formatBtc(backReview.feeSats)} BTC miner fee.</p>
          <p className="mt-2 text-sm">Goes to your Bitcoin address:</p>
          <p className="font-mono text-xs break-all text-muted">{backReview.record.senderAddress}</p>
          <p className="mt-2 text-xs text-pretty text-muted">First to confirm lands: if the receiver claims first and confirms first, this take-back cannot land.</p>
          <button type="button" disabled={busy === `back:${backReview.record.id}`} className={`${stampedPrimary} mt-4 disabled:opacity-40`} onClick={() => void takeBack(backReview.record)}>
            {busy === `back:${backReview.record.id}` ? "Taking back…" : "Confirm take-back"}
          </button>
          <button type="button" className="mt-2 w-full text-sm font-semibold text-muted underline" onClick={() => setBackReview(null)}>Cancel — nothing sent</button>
        </section>
      ) : null}
      <section className="mt-6">
        <h3 className="mb-2 px-1 font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Your dispatches</h3>
        {corrupt || records.length === 0 ? (
          <div className={`${engravedGoldCard} flex items-center gap-4 p-5`} data-testid="btc-claim-dispatches-empty">
            <ClaimEnvelope state="open" className="w-20 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-semibold">{corrupt ? "Saved BTC links can't be shown yet" : "No dispatches yet"}</p>
              <p className="mt-1 text-sm text-pretty text-muted">
                {corrupt ? "The saved data was left exactly as it is. Nothing was deleted." : "Links you make show up here, on this device."}
              </p>
            </div>
          </div>
        )
          : records.map((r) => (
            <div key={r.id} className={`${engravedGoldCard} mb-2 p-4`}>
              <p className="font-semibold tabular-nums">{formatBtc(BigInt(r.amountSats))} BTC · Bitcoin</p>
              <p className="mt-0.5 text-xs text-muted">
                {r.takenBack ? "Taken back" : r.funding === "pending" ? "Funding unconfirmed — link not revealed" : r.funding === "broadcast" ? "Sealing — waiting for Bitcoin confirmation" : "Waiting to be claimed"}
                {" · "}{claimRowAge(r.createdAt, Date.now())}
                {Date.now() >= r.expiresAt && !r.takenBack ? " · Take back now" : ""}
                {r.restored ? " · Restored from a take-back code" : ""}
              </p>
              {status[r.id] ? <p className="mt-1 text-xs text-muted" role="status">{status[r.id]}</p> : null}
              <div className="mt-3 flex flex-wrap gap-2">
                {r.funding !== "pending" && !r.takenBack ? (
                  <button type="button" onClick={() => copyRecord(r)} className="flex h-9 items-center rounded-full border border-[#e0b86a]/60 px-3 text-sm font-semibold text-[#e0b86a]">
                    <Copy className="mr-1 size-3.5" aria-hidden /> Copy link
                  </button>
                ) : null}
                <button type="button" disabled={busy === `check:${r.id}`} onClick={() => void check(r)} className="flex h-9 items-center rounded-full border border-line px-3 text-sm font-semibold">
                  <RefreshCw className="mr-1 size-3.5" aria-hidden /> Check
                </button>
                {r.funding !== "confirmed" && r.fundingRaw && r.fundingTxid ? (
                  <button type="button" disabled={busy === `resume:${r.id}`} onClick={() => void resume(r)} className="flex h-9 items-center rounded-full border border-[#e0b86a]/60 px-3 text-sm font-semibold text-[#e0b86a]">
                    <RefreshCw className="mr-1 size-3.5" aria-hidden /> {busy === `resume:${r.id}` ? "Checking…" : r.funding === "pending" ? "Resume funding" : "Check confirmation"}
                  </button>
                ) : null}
                {!r.takenBack ? (
                  <button type="button" disabled={busy === `back:${r.id}`} onClick={() => void reviewTakeBack(r)} className="flex h-9 items-center rounded-full border border-line px-3 text-sm font-semibold">
                    <Undo2 className="mr-1 size-3.5" aria-hidden /> Take back
                  </button>
                ) : null}
              </div>
              {r.funding !== "pending" && !r.takenBack ? (
                detailCode?.id === r.id ? (
                  <div className="mt-3 border-t border-line/60 pt-3">
                    <h4 className="text-base font-semibold text-[#f3ead8]">Your take-back code</h4>
                    <p className="mt-1 text-sm text-pretty text-muted">Keep this code private. Anyone with it can take back or claim this BTC link. If you lose it and clear browser data, take-back is gone.</p>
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
          <p className="mt-4 text-sm text-pretty text-muted">No wallet save? Paste that link&apos;s take-back code instead. Keep it private — anyone with it can take back or claim the BTC link.</p>
          <label className="mt-3 block text-xs text-muted" htmlFor="btc-claim-restore-code">Take-back code</label>
          <textarea id="btc-claim-restore-code" value={restoreCode} onChange={(e) => setRestoreCode(e.target.value)} placeholder="SPT1-XXXX-XXXX-…" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} rows={3} className={`${engravedInsetTray} mt-1 w-full px-3 py-2 font-mono text-sm break-all`} />
          <button type="button" disabled={!restoreCode.trim() || corrupt} onClick={() => void restoreBackupCode()} className={`${stampedPrimary} mt-3 disabled:opacity-40`}>Restore take-back</button>
          {restoreMsg ? <p className="mt-3 text-sm text-pretty text-muted" aria-live="polite">{restoreMsg}</p> : null}
          <div className="mt-5 border-t border-line/60 pt-4" data-testid="btc-claim-delivery-doors">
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
