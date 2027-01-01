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
  validateBtcClaimRequest, type BtcClaimRequest,
} from "@/lib/vela/btc-claim-request";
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
  const [directPaid, setDirectPaid] = useState<string | null>(null);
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

  const load = useCallback(() => {
    const state = readBtcClaimState(localStorage);
    setCorrupt(state.kind === "corrupt");
    const recs = state.kind === "corrupt" ? [] : state.records;
    setRecords(recs);
    return recs;
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!vault || !keypair) { setOwnBtc(null); return; }
    let live = true;
    void loadMainnet().then((m) => m.getMultichainAddresses()).then((r) => {
      if (live) setOwnBtc(r.kind === "ok" ? r.addresses.btc : null);
    }).catch(() => { if (live) setOwnBtc(null); });
    return () => { live = false; };
  }, [vault, keypair]);

  async function review() {
    if (busy) return;
    setError(null); setMsg(null);
    const amountSats = parseBtc(amount);
    if (amountSats === null) return setError("Enter a BTC amount like 0.0001. Nothing was sent.");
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
    setBusy("seal"); setError(null);
    try {
      // Saved sealed + pending before any money moves.
      addBtcClaimRecord(localStorage, pending.record);
      load();
      const m = await loadMainnet();
      let signedInfo: { fundingRaw: string; fundingTxid: string } | null = null;
      const result = await m.signAndSendBtcClaimFund(prepared, (h) => {
        signedInfo = h;
        try { updateBtcClaimRecord(localStorage, pending.record.id, h); } catch { /* row stays pending */ }
      });
      const fundingInfo = signedInfo ?? { fundingTxid: result.txid };
      updateBtcClaimRecord(localStorage, pending.record.id, { funding: "broadcast", ...fundingInfo });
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
    if (ownBtc && ownBtc.toLowerCase() === requestFrom.address.toLowerCase())
      return setError("That's your own Bitcoin address — nothing to pay.");
    setBusy("direct-review"); setError(null);
    try {
      const amountSats = parseBtc(requestFrom.amount);
      if (amountSats === null) throw new Error("That request amount isn't valid. Nothing was sent.");
      const m = await loadMainnet();
      setDirectReview(await m.prepareBtcSend({
        destination: requestFrom.address, amountSats, expiresAtMs: Date.now() + 10 * 60_000,
      }));
    } catch (e) { setError(await mainnetErrText(e)); } finally { setBusy(null); }
  }
  async function confirmDirectPay() {
    if (!directReview || busy) return;
    setBusy("direct-send"); setError(null);
    try {
      const m = await loadMainnet();
      setDirectPaid((await m.signAndSendBtc(directReview)).txid);
      setDirectReview(null);
    } catch (e) { setError(await mainnetErrText(e)); } finally { setBusy(null); }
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
          {requestFrom.address ? (<>
            <p className="mx-auto mt-2 max-w-80 text-sm text-pretty text-muted">Handle isn't verified — anyone can type it. Check this Bitcoin address is who you mean to pay. Payment is final once it confirms, no take-back. No SolPortal fee on direct pay; the miner fee applies. Direct cap 0.002 BTC and 1 SOL of value.</p>
            <p className="mx-auto mt-2 max-w-80 font-mono text-xs break-all text-[#f3e3bd]">{requestFrom.address}</p>
            {directPaid ? <p className="mt-3 text-sm" role="status">Paid. Transaction {directPaid}</p>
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
                <button type="button" disabled={busy === "direct-send"} className={`${stampedPrimary} mt-4 disabled:opacity-40`} onClick={() => void confirmDirectPay()}>
                  {busy === "direct-send" ? "Paying…" : `Confirm pay ${formatBtc(directReview.intent.amountSats)} BTC`}
                </button>
                <button type="button" disabled={busy === "direct-send"} className="mt-2 w-full text-sm font-semibold text-muted underline" onClick={() => setDirectReview(null)}>Cancel — nothing sent</button>
              </div>
            ) : vault && keypair ? (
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
        const reqUrl = req ? buildBtcClaimRequestUrl(req) : null;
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
              <button type="button" disabled={!reqUrl} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => { if (reqUrl) void copy(reqUrl, "Your BTC request link", "BTC request link copied"); }}>
                <Copy className="mr-1.5 size-4" aria-hidden /> Copy request link
              </button>
              <button type="button" disabled={!req || !reqUrl} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => {
                  if (!req || !reqUrl) return;
                  const message = btcClaimRequestMessage(req, reqUrl);
                  if (navigator.share) void navigator.share({ title: "SolPortal request", text: message }).catch((e: unknown) => {
                    if (!(e instanceof DOMException && e.name === "AbortError")) void copy(message, "Your request message", "Message copied — paste it in a private DM");
                  });
                  else void copy(message, "Your request message", "Message copied — paste it in a private DM");
                }}>Send privately</button>
              <a href={req && reqUrl ? btcClaimRequestPostOnXUrl(req, reqUrl) : undefined} target="_blank" rel="noreferrer" aria-disabled={!req || !reqUrl}
                className={`${stampedPrimary} ${!req || !reqUrl ? "pointer-events-none opacity-40" : ""}`}>Post on X</a>
            </div>
            <p className="mt-3 text-center text-xs text-pretty text-muted">{reqDirect ? "Safe to post — no secret in it, but your address is in it. No SolPortal fee on direct pay." : "Safe to post — no secret in it. You get paid only when they DM the sealed claim link back and you claim it."}</p>
          </section>
        );
      })() : null}
      {tab === "request" && !requestFrom ? null : directReview || directPaid ? null : !vault || !keypair ? (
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
          <button type="button" className="mt-3 text-sm font-semibold text-[#e0b86a] underline" onClick={() => { setMade(null); setAmount(""); }}>Seal another BTC link</button>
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
