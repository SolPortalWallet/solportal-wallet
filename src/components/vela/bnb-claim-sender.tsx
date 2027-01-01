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
  buildBnbClaimRequestUrl, bnbClaimRequestMessage, bnbClaimRequestPostOnXUrl,
  validateBnbClaimRequest, type BnbClaimRequest,
} from "@/lib/vela/bnb-claim-request";
import {
  bnbClaimBackupCodeFromFragment, isBtcClaimBackupCodeText, isEthClaimBackupCodeText, isSolanaClaimBackupCodeText,
  parseBnbClaimBackupCode, restoredBnbClaimRecord,
} from "@/lib/vela/bnb-claim-backup-code";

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

  const load = useCallback(() => {
    const state = readBnbClaimState(localStorage);
    setCorrupt(state.kind === "corrupt");
    const recs = state.kind === "corrupt" ? [] : state.records;
    setRecords(recs);
    return recs;
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!vault || !keypair) { setOwnBnb(null); return; }
    let live = true;
    void loadMainnet().then((m) => m.getMultichainAddresses()).then((r) => {
      if (live) setOwnBnb(r.kind === "ok" ? r.addresses.evm : null);
    }).catch(() => { if (live) setOwnBnb(null); });
    return () => { live = false; };
  }, [vault, keypair]);

  async function review() {
    if (busy) return;
    setError(null); setMsg(null);
    const amountWei = parseBnb(amount);
    if (amountWei === null) return setError("Enter an BNB amount like 0.001. Nothing was sent.");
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
    setBusy("seal"); setError(null);
    try {
      // Saved sealed + pending before any money moves.
      addBnbClaimRecord(localStorage, pending.record);
      load();
      const m = await loadMainnet();
      const hashes = await m.signAndSendBnbClaimFund(prepared, (h) => {
        try { updateBnbClaimRecord(localStorage, pending.record.id, h); } catch { /* row stays pending */ }
      });
      updateBnbClaimRecord(localStorage, pending.record.id, { funding: "confirmed", ...hashes });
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
    if (ownBnb && ownBnb.toLowerCase() === requestFrom.address.toLowerCase())
      return setError("That's your own BNB Chain address — nothing to pay.");
    setBusy("direct-review"); setError(null);
    try {
      const amountWei = parseBnb(requestFrom.amount);
      if (amountWei === null) throw new Error("That request amount isn't valid. Nothing was sent.");
      const m = await loadMainnet();
      setDirectReview(await m.prepareBnbSend({
        destination: requestFrom.address, amountWei, expiresAtMs: Date.now() + 10 * 60_000,
      }));
    } catch (e) { setError(await mainnetErrText(e)); } finally { setBusy(null); }
  }
  async function confirmDirectPay() {
    if (!directReview || busy) return;
    setBusy("direct-send"); setError(null);
    try {
      const m = await loadMainnet();
      setDirectPaid(await m.signAndSendBnb(directReview));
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
          {requestFrom.address ? (<>
            <p className="mx-auto mt-2 max-w-80 text-sm text-pretty text-muted">Handle isn't verified — anyone can type it. Check this BNB Chain address is who you mean to pay — it pays on BNB Chain only, not Ethereum, even though the 0x format matches. Payment is final, no take-back. No SolPortal fee on direct pay; network gas applies. Direct cap 0.2 BNB and 1 SOL of value.</p>
            <p className="mx-auto mt-2 max-w-80 font-mono text-xs break-all text-[#f3e3bd]">{requestFrom.address}</p>
            {directPaid ? <p className="mt-3 text-sm" role="status">Paid. Transaction {directPaid}</p>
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
                <button type="button" disabled={busy === "direct-send"} className={`${stampedPrimary} mt-4 disabled:opacity-40`} onClick={() => void confirmDirectPay()}>
                  {busy === "direct-send" ? "Paying…" : `Confirm pay ${formatBnb(directReview.intent.amountWei)} BNB`}
                </button>
                <button type="button" disabled={busy === "direct-send"} className="mt-2 w-full text-sm font-semibold text-muted underline" onClick={() => setDirectReview(null)}>Cancel — nothing sent</button>
              </div>
            ) : vault && keypair ? (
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
        const reqUrl = req ? buildBnbClaimRequestUrl(req) : null;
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
              <button type="button" disabled={!reqUrl} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => { if (reqUrl) void copy(reqUrl, "Your BNB request link", "BNB request link copied"); }}>
                <Copy className="mr-1.5 size-4" aria-hidden /> Copy request link
              </button>
              <button type="button" disabled={!req || !reqUrl} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => {
                  if (!req || !reqUrl) return;
                  const message = bnbClaimRequestMessage(req, reqUrl);
                  if (navigator.share) void navigator.share({ title: "SolPortal request", text: message }).catch((e: unknown) => {
                    if (!(e instanceof DOMException && e.name === "AbortError")) void copy(message, "Your request message", "Message copied — paste it in a private DM");
                  });
                  else void copy(message, "Your request message", "Message copied — paste it in a private DM");
                }}>Send privately</button>
              <a href={req && reqUrl ? bnbClaimRequestPostOnXUrl(req, reqUrl) : undefined} target="_blank" rel="noreferrer" aria-disabled={!req || !reqUrl}
                className={`${stampedPrimary} ${!req || !reqUrl ? "pointer-events-none opacity-40" : ""}`}>Post on X</a>
            </div>
            <p className="mt-3 text-center text-xs text-pretty text-muted">{reqDirect ? "Safe to post — no secret in it, but your address is in it. No SolPortal fee on direct pay." : "Safe to post — no secret in it. You get paid only when they DM the sealed claim link back and you claim it."}</p>
          </section>
        );
      })() : null}
      {tab === "request" && !requestFrom ? null : directReview || directPaid ? null : !vault || !keypair ? (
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
          <button type="button" className="mt-3 text-sm font-semibold text-[#e0b86a] underline" onClick={() => { setMade(null); setAmount(""); }}>Seal another BNB link</button>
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
