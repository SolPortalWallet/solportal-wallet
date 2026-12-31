// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim Links > Ethereum: seal ETH in a bearer link, take it back
 * until claimed. Two-leg funding (pinned 0.5% fee + envelope with
 * gas reserve), link revealed only after both legs confirm.
 * Record saved sealed + funding-pending BEFORE broadcast; a
 * partial/unknown outcome keeps the dispatch row as recovery
 * (check envelope / take back), never a revealed link.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, RefreshCw, Undo2 } from "lucide-react";
import { ed25519 } from "@noble/curves/ed25519.js";
import { engravedGhostButton, engravedGoldButton, engravedGoldCard, engravedInsetTray } from "@/components/vela/ui";
import { ClaimEnvelope } from "@/components/vela/claim-envelope";
import { claimRowAge } from "@/lib/vela/claim-design";
import { ETH_CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/eth-claim-envelope-asset";
import { useCopy } from "@/components/vela/copy-fallback";
import { useWalletNetwork } from "@/lib/vela/network";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import {
  ETH_CLAIM_EXPIRY_COPY, ETH_CLAIM_EXPIRY_DAYS, encodeEthClaimFragment,
  ethClaimExpiryMs, newEthClaimKey,
} from "@/lib/vela/eth-claim-link";
import { ETH_CLAIM_FEE_WALLET, formatEth, parseEth } from "@/lib/vela/eth-send";
import { buildEthClaimUrl, ethEnvelopeAddress, readEthEnvelope, resumeEthClaimFunding, sweepEthEnvelope } from "@/lib/vela/eth-claim-client";
import { decodeEthClaimFragment } from "@/lib/vela/eth-claim-link";
import {
  addEthClaimRecord, addEthClaimRecordsBatch, assertEthClaimStoreWritable,
  readEthClaimState, updateEthClaimRecord, validEthClaimRecord,
  type EthClaimRecord, type EthClaimSecret,
} from "@/lib/vela/eth-claim-store";
import { openClaimFragmentDevice, sealClaimFragmentDevice } from "@/lib/vela/claim-device-seal";
import {
  decryptEthRecallEntry, encryptEthRecallEntry, recallAuthMessage, recallB64,
  recallKeyMessage, validRecallEntry,
} from "@/lib/vela/claim-recall-index";
import {
  buildEthClaimRequestUrl, ethClaimRequestMessage, ethClaimRequestPostOnXUrl,
  validateEthClaimRequest, type EthClaimRequest,
} from "@/lib/vela/eth-claim-request";

const stampedPrimary = `flex h-12 w-full items-center justify-center rounded-control px-4 text-base ${engravedGoldButton}`;
const SERIF = { fontFamily: "Georgia, 'Times New Roman', serif" } as const;
const ETH_HONESTY =
  "Anyone with the link can claim it \u00b7 0.04 ETH + 0.5 SOL value cap \u00b7 0.5% fee on top \u00b7 Private DM only.";
const ETH_PRESETS = ["0.001", "0.005", "0.01"] as const;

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

/** ETH variant of the Sealed Dispatch envelope: same mail art, ETH stamp, amount stamps on after a tap. */
function EthEnvelopePhoto({ amountLabel, className = "" }: { amountLabel?: string | null; className?: string }) {
  return (
    <div className={`relative ${className}`} data-testid="eth-claim-envelope-photo">
      <img
        src={ETH_CLAIM_ENVELOPE_DATA_URL}
        alt="Black envelope sealed with a gold flame wax seal"
        className="w-full [mask-image:radial-gradient(ellipse_88%_88%_at_50%_50%,black_60%,transparent_98%)]"
        draggable={false}
      />
      <span aria-hidden className="absolute top-[5%] right-[4%] flex flex-col items-center border border-[#e0b86a] bg-black/70 px-2.5 py-1.5 font-mono text-[11px] font-bold tracking-[0.18em] text-[#f3e3bd]">
        <span className="text-[8px]">{"\u25c6"}</span>ETH
      </span>
      {amountLabel ? (
        <span aria-hidden className="absolute bottom-[13%] left-[6%] -rotate-6 border border-dashed border-[#e0b86a]/80 bg-black/55 px-2.5 py-1.5 font-mono text-xs font-bold tracking-widest text-[#f3e3bd]">
          {amountLabel}
        </span>
      ) : null}
    </div>
  );
}

type Prepared = Awaited<ReturnType<Awaited<ReturnType<typeof loadMainnet>>["prepareEthClaimFund"]>>;

async function sealFragment(fragment: string, envelopeAddress: string): Promise<EthClaimSecret> {
  const m = await loadMainnet();
  if (m.deviceSealReady()) return { kind: "sealed", blob: await m.sealDeviceData(fragment) };
  return { kind: "device", blob: await sealClaimFragmentDevice(fragment, envelopeAddress) };
}
async function openFragment(secret: EthClaimSecret, envelopeAddress: string): Promise<string> {
  if (secret.kind === "device") return openClaimFragmentDevice(secret.blob, envelopeAddress);
  const m = await loadMainnet();
  if (!m.deviceSealReady()) throw new Error("Unlock SolPortal to open this link.");
  return m.openDeviceData(secret.blob);
}

export function EthClaimSender({ requestFrom = null, requestPreviewMismatch = false }: {
  requestFrom?: EthClaimRequest | null;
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
  const [ownEth, setOwnEth] = useState<string | null>(null);
  const [directReview, setDirectReview] = useState<Awaited<ReturnType<Awaited<ReturnType<typeof loadMainnet>>["prepareEthSend"]>> | null>(null);
  const [directPaid, setDirectPaid] = useState<string | null>(null);
  const [expiryDays, setExpiryDays] = useState<number>(7);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const pendingRef = useRef<{ fragment: string; record: EthClaimRecord } | null>(null);
  const [made, setMade] = useState<{ amount: string; record: EthClaimRecord; fragment: string } | null>(null);
  const [records, setRecords] = useState<EthClaimRecord[]>([]);
  const [corrupt, setCorrupt] = useState(false);
  const [status, setStatus] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [backReview, setBackReview] = useState<{ record: EthClaimRecord; balanceWei: bigint; gasMaxWei: bigint } | null>(null);
  const sender = keypair?.publicKey.toBase58() ?? null;

  const load = useCallback(() => {
    const state = readEthClaimState(localStorage);
    setCorrupt(state.kind === "corrupt");
    const recs = state.kind === "corrupt" ? [] : state.records;
    setRecords(recs);
    return recs;
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!vault || !keypair) { setOwnEth(null); return; }
    let live = true;
    void loadMainnet().then((m) => m.getMultichainAddresses()).then((r) => {
      if (live) setOwnEth(r.kind === "ok" ? r.addresses.evm : null);
    }).catch(() => { if (live) setOwnEth(null); });
    return () => { live = false; };
  }, [vault, keypair]);

  async function review() {
    if (busy) return;
    setError(null); setMsg(null);
    const amountWei = parseEth(amount);
    if (amountWei === null) return setError("Enter an ETH amount like 0.001. Nothing was sent.");
    setBusy("review");
    try {
      assertEthClaimStoreWritable(localStorage);
      const key = newEthClaimKey();
      try {
        const envelopeAddress = await ethEnvelopeAddress(key);
        const fragment = encodeEthClaimFragment(key);
        const m = await loadMainnet();
        const p = await m.prepareEthClaimFund({
          envelopeAddress, feeDestination: ETH_CLAIM_FEE_WALLET,
          amountWei, reviewExpiresAtMs: Date.now() + 10 * 60_000,
        });
        const createdAt = Date.now();
        const expiresAt = ethClaimExpiryMs(createdAt, expiryDays);
        if (!expiresAt) throw new Error("Pick an expiry reminder. Nothing was sent.");
        const record: EthClaimRecord = {
          v: 1, id: envelopeAddress, chain: "ethereum",
          amountWei: amountWei.toString(), senderAddress: p.from,
          createdAt, expiresAt, funding: "pending", takenBack: false,
          secret: await sealFragment(fragment, envelopeAddress),
        };
        if (!validEthClaimRecord(record)) throw new Error("This ETH claim link record could not be saved. Nothing was sent.");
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
      addEthClaimRecord(localStorage, pending.record);
      load();
      const m = await loadMainnet();
      const hashes = await m.signAndSendEthClaimFund(prepared, (h) => {
        try { updateEthClaimRecord(localStorage, pending.record.id, h); } catch { /* row stays pending */ }
      });
      updateEthClaimRecord(localStorage, pending.record.id, { funding: "confirmed", ...hashes });
      const record = { ...pending.record, funding: "confirmed" as const, ...hashes };
      setDirectReview(null);
      setMade({ amount: formatEth(BigInt(record.amountWei)), record, fragment: pending.fragment });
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

  function copyRecord(r: EthClaimRecord) {
    void copyLater(async () => buildEthClaimUrl(await openFragment(r.secret, r.id)),
      "Your ETH claim link", "ETH claim link copied", { sensitive: true });
  }

  async function check(r: EthClaimRecord) {
    setBusy(`check:${r.id}`);
    try {
      const state = await readEthEnvelope(r.id);
      setStatus((s) => ({
        ...s,
        [r.id]: state.balanceWei === 0n
          ? (r.takenBack ? "Taken back" : "Empty — claimed or taken back")
          : `${formatEth(state.balanceWei)} ETH in envelope · waiting`,
      }));
    } catch (e) {
      setStatus((s) => ({ ...s, [r.id]: e instanceof Error ? e.message : "Couldn't read Ethereum." }));
    } finally { setBusy(null); }
  }

  async function reviewTakeBack(r: EthClaimRecord) {
    setBusy(`back:${r.id}`); setError(null);
    try {
      const state = await readEthEnvelope(r.id);
      if (state.balanceWei === 0n) throw new Error("This envelope is already empty — claimed or taken back.");
      setBackReview({ record: r, balanceWei: state.balanceWei, gasMaxWei: 21_000n * state.maxFeePerGas });
    } catch (e) {
      setError(await mainnetErrText(e));
    } finally { setBusy(null); }
  }

  async function takeBack(r: EthClaimRecord) {
    setBusy(`back:${r.id}`); setError(null);
    try {
      const fragment = await openFragment(r.secret, r.id);
      const state = await readEthEnvelope(r.id);
      if (state.balanceWei === 0n) throw new Error("This envelope is already empty — claimed or taken back.");
      const result = await sweepEthEnvelope({ fragment, destination: r.senderAddress, reviewed: state });
      updateEthClaimRecord(localStorage, r.id, { takenBack: result.remainderWei === 0n, sweepHash: result.hash });
      setMsg(result.remainderWei > 0n
        ? `Took back ${formatEth(result.valueWei)} ETH. ${formatEth(result.remainderWei)} ETH remains — take back again for the rest.`
        : `Took back ${formatEth(result.valueWei)} ETH to your Ethereum address.`);
      setBackReview(null);
      load();
      void check(r);
    } catch (e) {
      setError(await mainnetErrText(e));
    } finally { setBusy(null); }
  }

  async function startDirectPay() {
    if (!requestFrom?.address || busy) return;
    if (ownEth && ownEth.toLowerCase() === requestFrom.address.toLowerCase())
      return setError("That's your own Ethereum address — nothing to pay.");
    setBusy("direct-review"); setError(null);
    try {
      const amountWei = parseEth(requestFrom.amount);
      if (amountWei === null) throw new Error("That request amount isn't valid. Nothing was sent.");
      const m = await loadMainnet();
      setDirectReview(await m.prepareEthSend({
        destination: requestFrom.address, amountWei, expiresAtMs: Date.now() + 10 * 60_000,
      }));
    } catch (e) { setError(await mainnetErrText(e)); } finally { setBusy(null); }
  }
  async function confirmDirectPay() {
    if (!directReview || busy) return;
    setBusy("direct-send"); setError(null);
    try {
      const m = await loadMainnet();
      setDirectPaid(await m.signAndSendEth(directReview));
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
    const key = decodeEthClaimFragment(fragment);
    if (!key) throw new Error("That ETH claim link is damaged. Nothing was saved.");
    try {
      const derived = await ethEnvelopeAddress(key);
      if (derived.toLowerCase() !== envelopeId.toLowerCase())
        throw new Error("That saved copy doesn't match its envelope. Nothing was saved.");
    } finally { key.fill(0); }
  }

  async function resume(r: EthClaimRecord) {
    if (!r.feeRaw || !r.envelopeRaw || !r.feeHash || !r.envelopeHash) return;
    setBusy(`resume:${r.id}`); setError(null);
    try {
      const ok = await resumeEthClaimFunding({
        feeRaw: r.feeRaw, envelopeRaw: r.envelopeRaw, feeHash: r.feeHash, envelopeHash: r.envelopeHash,
        senderAddress: r.senderAddress, envelopeAddress: r.id, feeDestination: ETH_CLAIM_FEE_WALLET,
      });
      if (ok) {
        updateEthClaimRecord(localStorage, r.id, { funding: "confirmed" });
        setMsg("Funding confirmed. Your ETH claim link is ready to copy below.");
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
      const entry = await encryptEthRecallEntry(sender, record, made.fragment, signRecall(recallKeyMessage(sender)));
      await recallApi("save", entry);
      setMsg("Saved to your wallet. On a new phone, unlock this same wallet and tap Restore with my wallet. SolPortal only holds the encrypted copy — it cannot open it.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "That save failed.");
    } finally { setBusy(null); }
  }

  async function restoreWithWallet() {
    setMsg(null);
    try {
      assertEthClaimStoreWritable(localStorage);
      if (!sender) return setMsg("Unlock the wallet that made your links first.");
      const { entries } = await recallApi("list");
      const ethEntries = (entries ?? []).filter(validRecallEntry).filter((e) => e.network === "ethereum");
      if (!ethEntries.length) return setMsg("No saved ETH take-back copies for this wallet yet.");
      const keySignature = signRecall(recallKeyMessage(sender));
      const sealed: EthClaimRecord[] = [];
      for (const entry of ethEntries) {
        const payload = await decryptEthRecallEntry(sender, entry, keySignature);
        const { fragment, ...rest } = payload;
        await assertFragmentBinds(fragment, payload.id);
        const rec = { ...rest, secret: await sealFragment(fragment, payload.id) };
        if (!validEthClaimRecord(rec)) throw new Error("A saved ETH take-back copy could not be read. Nothing was restored.");
        sealed.push(rec);
      }
      const added = addEthClaimRecordsBatch(localStorage, sealed);
      load();
      setMsg(added ? `ETH take-back restored for ${added} link${added === 1 ? "" : "s"}.` : "Those ETH links are already saved here. Nothing changed.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Restore failed. Nothing was restored.");
    }
  }

  const amountValid = parseEth(amount) !== null;
  return (
    <div>
      <section className="pt-2" data-testid="eth-claim-hero">
        <p className="text-center font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">SolPortal Dispatch · Ethereum</p>
        <h2 style={SERIF} className="mt-2 text-center text-[34px] leading-[1.08] font-normal text-balance text-[#f3ead8]">
          Seal <em className="text-[#e0b86a]">ETH</em> in a link.
        </h2>
        <p className="mx-auto mt-2 max-w-72 text-center text-sm text-pretty text-muted">
          DM it to one person. Anyone with the link can claim it.
        </p>
        <EthEnvelopePhoto amountLabel={amountValid ? `${amount.trim()} ETH` : null} className="mx-auto mt-1 w-full max-w-[248px]" />
      </section>
      {!prepared && !made && !requestFrom ? (
        <div className="mx-auto mt-1 grid max-w-72 grid-cols-2 rounded-full border border-[#e0b86a]/40 p-1" role="tablist" aria-label="Send or request ETH">
          {(["send", "request"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
              className={`h-10 rounded-full text-sm capitalize ${tab === t ? engravedGoldButton : "text-muted"}`}>{t}</button>
          ))}
        </div>
      ) : null}
      {requestFrom && !prepared && !made ? (
        <section className="pt-2 text-center" data-testid="eth-claim-request-from">
          <p className="font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">Open request · Ethereum</p>
          <h3 style={SERIF} className="mt-3 text-[32px] leading-[1.1] font-normal text-balance text-[#f3ead8]">
            {requestFrom.handle ? `${requestFrom.handle} asks for ${requestFrom.amount} ETH` : `Someone asks for ${requestFrom.amount} ETH`}
          </h3>
          {requestPreviewMismatch ? <p className="mx-auto mt-3 max-w-80 rounded-control border border-danger/60 p-3 text-sm text-pretty" role="alert">The link preview didn't match this request. Trust this screen, not the preview.</p> : null}
          {requestFrom.note ? <p className="mt-2 text-sm text-pretty text-muted">“{requestFrom.note}”</p> : null}
          {requestFrom.address ? (<>
            <p className="mx-auto mt-2 max-w-80 text-sm text-pretty text-muted">Handle isn't verified — anyone can type it. Check this Ethereum address is who you mean to pay. Payment is final, no take-back. No SolPortal fee on direct pay; network gas applies. Direct cap 0.04 ETH and 1 SOL of value.</p>
            <p className="mx-auto mt-2 max-w-80 font-mono text-xs break-all text-[#f3e3bd]">{requestFrom.address}</p>
            {directPaid ? <p className="mt-3 text-sm" role="status">Paid. Transaction {directPaid}</p>
            : directReview ? (
              <div className={`${engravedGoldCard} mt-4 p-5 text-left`}>
                <h4 style={SERIF} className="text-2xl text-[#f3ead8]">Pay {formatEth(directReview.intent.amountWei)} ETH directly?</h4>
                <p className="mt-2 text-sm">To this Ethereum address:</p>
                <p className="font-mono text-xs break-all text-muted">{directReview.intent.destination}</p>
                <dl className="mt-3 space-y-1 text-sm">
                  <div className="flex justify-between gap-3"><dt className="text-muted">Network fee maximum</dt><dd className="tabular-nums">{formatEth(directReview.feeMaxWei)} ETH</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted">SolPortal fee</dt><dd>$0</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted">Beta cap</dt><dd>0.04 ETH · 1 SOL of value</dd></div>
                </dl>
                <p className="mt-2 text-xs text-pretty text-muted">Final once mined. No take-back on direct pay.</p>
                <button type="button" disabled={busy === "direct-send"} className={`${stampedPrimary} mt-4 disabled:opacity-40`} onClick={() => void confirmDirectPay()}>
                  {busy === "direct-send" ? "Paying…" : `Confirm pay ${formatEth(directReview.intent.amountWei)} ETH`}
                </button>
                <button type="button" disabled={busy === "direct-send"} className="mt-2 w-full text-sm font-semibold text-muted underline" onClick={() => setDirectReview(null)}>Cancel — nothing sent</button>
              </div>
            ) : vault && keypair ? (
              <button type="button" disabled={busy !== null} onClick={() => void startDirectPay()} className={`${stampedPrimary} mt-4 disabled:opacity-40`}>
                {busy === "direct-review" ? "Checking Ethereum…" : `Pay ${requestFrom.amount} ETH directly`}
              </button>
            ) : <p className="mt-3 text-sm text-muted">Unlock your wallet below to pay.</p>}
            <p className="mt-3 text-xs text-muted">Or seal a claim link below and DM it back instead. Seal cap 0.04 ETH and 0.5 SOL of value, 0.5% fee kept on take-back.</p>
          </>) : <p className="mx-auto mt-2 max-w-80 text-sm text-pretty text-muted">Handle isn't verified — match it to who messaged you. Seal it below, DM the claim link back yourself. Nothing sends on its own. Seal cap 0.04 ETH and 0.5 SOL of value, 0.5% fee kept on take-back.</p>}
        </section>
      ) : null}
      {tab === "request" && !requestFrom && !prepared && !made ? (() => {
        const req = validateEthClaimRequest({ amount: reqAmount, handle: reqHandle, note: reqNote, address: reqDirect ? reqAddress : null });
        const reqUrl = req ? buildEthClaimRequestUrl(req) : null;
        return (
          <section className="pt-2" data-testid="eth-claim-request">
            <p className="text-center text-sm text-pretty text-muted">{reqDirect ? "They tap Pay. It goes straight to your Ethereum address." : "They seal it and DM the claim link back."}</p>
            <LedgerRule left="Amount" right={<span className="text-sm font-semibold text-[#f3e3bd]">ETH · Ethereum</span>} />
            <div className="mt-3 grid grid-cols-4 gap-2" aria-label="ETH request presets">
              {ETH_PRESETS.map((v) => (
                <button key={v} type="button" aria-pressed={reqAmount === v} onClick={() => setReqAmount(v)}
                  className={`h-12 rounded-control text-sm tabular-nums ${reqAmount === v ? engravedGoldButton : engravedGhostButton}`}>{v}</button>
              ))}
              <button type="button" aria-pressed={reqAmount !== "" && !(ETH_PRESETS as readonly string[]).includes(reqAmount)} onClick={() => setReqAmount("")}
                className={`h-12 rounded-control text-sm ${reqAmount !== "" && !(ETH_PRESETS as readonly string[]).includes(reqAmount) ? engravedGoldButton : engravedGhostButton}`}>Custom</button>
            </div>
            <label className="mt-3 block text-xs text-muted" htmlFor="eth-request-amount">Custom amount (ETH, 0.001–0.04)</label>
            <input id="eth-request-amount" inputMode="decimal" autoComplete="off" value={reqAmount}
              onChange={(e) => setReqAmount(e.target.value.replace(",", "."))} placeholder="0.001"
              className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-lg tabular-nums`} />
            <label className="mt-4 flex items-start gap-3 text-sm">
              <input type="checkbox" checked={reqDirect} className="mt-0.5 size-5 accent-[#e0b86a]"
                onChange={(e) => { setReqDirect(e.target.checked); if (e.target.checked && !reqAddress && ownEth) setReqAddress(ownEth); }} />
              <span>Let them pay me directly<span className="block text-xs text-muted">Your address goes in the link. Anyone with the link can see it, forever if you post it.</span></span>
            </label>
            {reqDirect ? (<>
              <label className="mt-3 block text-xs text-muted" htmlFor="eth-request-address">Your Ethereum address</label>
              <input id="eth-request-address" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={reqAddress}
                onChange={(e) => setReqAddress(e.target.value.trim())} placeholder="0x…"
                className={`${engravedInsetTray} mt-1 h-12 w-full px-3 font-mono text-xs`} />
              {reqAddress && ownEth && reqAddress.toLowerCase() !== ownEth.toLowerCase()
                ? <p className="mt-2 text-xs text-danger" role="alert">That is not your SolPortal Ethereum address. Direct pay would go there, final.</p> : null}
              {!ownEth ? <p className="mt-2 text-xs text-muted">Unlock to prefill your own address, or paste it carefully.</p> : null}
            </>) : null}
            <label className="mt-3 block text-xs text-muted" htmlFor="eth-request-handle">Your X handle (optional, shows on the request)</label>
            <input id="eth-request-handle" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={reqHandle}
              onChange={(e) => setReqHandle(e.target.value)} placeholder="@you"
              className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-base`} />
            <label className="mt-3 block text-xs text-muted" htmlFor="eth-request-note">Note (optional, plain words, no links)</label>
            <input id="eth-request-note" autoComplete="off" maxLength={80} value={reqNote} onChange={(e) => setReqNote(e.target.value)}
              className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-base`} />
            {reqAmount && !req ? <p className="mt-2 text-xs text-danger">Check the amount (0.001–0.04 ETH), address, handle and note.</p> : null}
            <div className="mt-4 grid gap-2">
              <button type="button" disabled={!reqUrl} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => { if (reqUrl) void copy(reqUrl, "Your ETH request link", "ETH request link copied"); }}>
                <Copy className="mr-1.5 size-4" aria-hidden /> Copy request link
              </button>
              <button type="button" disabled={!req || !reqUrl} className={`${stampedPrimary} disabled:opacity-40`}
                onClick={() => {
                  if (!req || !reqUrl) return;
                  const message = ethClaimRequestMessage(req, reqUrl);
                  if (navigator.share) void navigator.share({ title: "SolPortal request", text: message }).catch((e: unknown) => {
                    if (!(e instanceof DOMException && e.name === "AbortError")) void copy(message, "Your request message", "Message copied — paste it in a private DM");
                  });
                  else void copy(message, "Your request message", "Message copied — paste it in a private DM");
                }}>Send privately</button>
              <a href={req && reqUrl ? ethClaimRequestPostOnXUrl(req, reqUrl) : undefined} target="_blank" rel="noreferrer" aria-disabled={!req || !reqUrl}
                className={`${stampedPrimary} ${!req || !reqUrl ? "pointer-events-none opacity-40" : ""}`}>Post on X</a>
            </div>
            <p className="mt-3 text-center text-xs text-pretty text-muted">{reqDirect ? "Safe to post — no secret in it, but your address is in it. No SolPortal fee on direct pay." : "Safe to post — no secret in it. You get paid only when they DM the sealed claim link back and you claim it."}</p>
          </section>
        );
      })() : null}
      {tab === "request" && !requestFrom ? null : directReview || directPaid ? null : !vault || !keypair ? (
        <p className="mt-4 text-sm text-pretty">Unlock your SolPortal wallet first. ETH links send from your Ethereum address; companion addresses are in Security.</p>
      ) : made ? (
        <section className={`${engravedGoldCard} mt-5 p-5`}>
          <EthEnvelopePhoto amountLabel={`${made.amount} ETH`} className="mx-auto w-full max-w-[240px]" />
          <h3 style={SERIF} className="text-center text-2xl text-[#f3ead8]">Sealed. This link is the money.</h3>
          <p className="mt-2 text-sm text-pretty text-muted">{made.amount} ETH on Ethereum. DM it privately — anyone with it can claim it. Take it back until it's claimed.</p>
          <button type="button" className={`${stampedPrimary} mt-4`}
            onClick={() => void copy(buildEthClaimUrl(made.fragment), "Your ETH claim link", "ETH claim link copied", { sensitive: true })}>
            <Copy className="mr-1.5 size-4" aria-hidden /> Copy ETH claim link
          </button>
          <button type="button" disabled={busy === "wallet-save"} className={`${stampedPrimary} mt-2 disabled:opacity-40`} onClick={() => void saveMadeToWallet()}>
            {busy === "wallet-save" ? "Saving…" : "Save take-back to my wallet"}
          </button>
          <p className="mt-2 text-xs text-pretty text-muted">Encrypted copy only — SolPortal cannot open it. A code alone can never take it back; your wallet signature is still required.</p>
          <button type="button" className="mt-3 text-sm font-semibold text-[#e0b86a] underline" onClick={() => { setMade(null); setAmount(""); }}>Seal another ETH link</button>
        </section>
      ) : prepared ? (
        <section className={`${engravedGoldCard} mt-5 p-5`}>
          <h3 style={SERIF} className="text-2xl text-[#f3ead8]">Before you seal {formatEth(prepared.intent.amountWei)} ETH shut.</h3>
          <dl className="mt-3 space-y-1 text-sm">
            <div className="flex justify-between gap-3"><dt className="text-muted">Receiver gets</dt><dd className="tabular-nums">{formatEth(prepared.intent.amountWei)} ETH + unused gas reserve</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Fee (0.5%, kept on take-back)</dt><dd className="tabular-nums">{formatEth(prepared.plan.feeWei)} ETH</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Gas reserve in envelope</dt><dd className="tabular-nums">{formatEth(prepared.plan.reserveWei)} ETH</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Maximum total</dt><dd className="tabular-nums">{formatEth(prepared.plan.totalDebitWei)} ETH</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Beta cap</dt><dd>0.04 ETH · 0.5 SOL of value</dd></div>
          </dl>
          <p className="mt-3 font-mono text-xs break-all text-muted">Envelope {prepared.intent.envelopeAddress}</p>
          <p className="mt-2 text-xs text-pretty text-muted">{ETH_CLAIM_EXPIRY_COPY}</p>
          <button type="button" disabled={busy === "seal"} className={`${stampedPrimary} mt-4 disabled:opacity-40`} onClick={() => void seal()}>
            {busy === "seal" ? "Sealing — both legs must confirm…" : `Seal ${formatEth(prepared.intent.amountWei)} ETH`}
          </button>
          <button type="button" disabled={busy === "seal"} className="mt-2 w-full text-sm font-semibold text-muted underline" onClick={() => { setPrepared(null); pendingRef.current = null; }}>Cancel — nothing sent</button>
        </section>
      ) : (
        <section>
          <LedgerRule left="Amount" right={<span className="text-sm font-semibold text-[#f3e3bd]">ETH</span>} />
          <p className="mt-3 text-sm text-muted">From: SolPortal Ethereum address</p>
          <p className="mt-1 text-xs text-pretty text-muted">0.001 ETH minimum · cap includes the gas reserve · fee kept on take-back.</p>
          <div className="mt-3 grid grid-cols-4 gap-2" aria-label="ETH amount presets">
            {ETH_PRESETS.map((v) => (
              <button key={v} type="button" aria-pressed={amount === v && !custom}
                onClick={() => { setAmount(v); setCustom(false); }}
                className={`h-12 rounded-control text-sm tabular-nums ${amount === v && !custom ? engravedGoldButton : engravedGhostButton}`}>
                {v}
              </button>
            ))}
            <button type="button" aria-pressed={custom}
              onClick={() => { setCustom(true); setAmount(""); }}
              className={`h-12 rounded-control text-sm ${custom ? engravedGoldButton : engravedGhostButton}`}>
              Custom
            </button>
          </div>
          {custom ? (
            <>
              <label className="mt-3 block text-xs text-muted" htmlFor="eth-claim-amount">Amount (ETH)</label>
              <input id="eth-claim-amount" value={amount} onChange={(e) => setAmount(e.target.value.replace(",", "."))}
                inputMode="decimal" placeholder="0.001" autoComplete="off" autoFocus
                className={`${engravedInsetTray} mt-1 h-12 w-full px-3 text-lg tabular-nums`} />
            </>
          ) : null}
          {amount && !amountValid ? <p className="mt-2 text-xs text-danger">Enter an ETH amount like 0.001. Nothing was sent.</p> : null}
          <LedgerRule left="Take-back reminder" />
          <div className="mt-3 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Take-back reminder">
            {ETH_CLAIM_EXPIRY_DAYS.map((d) => (
              <button key={d} type="button" role="radio" aria-checked={expiryDays === d} onClick={() => setExpiryDays(d)}
                className={`h-11 rounded-control text-sm ${expiryDays === d ? engravedGoldButton : engravedGhostButton}`}>
                {d} day{d === 1 ? "" : "s"}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-pretty text-muted">After that, it shows Take back now first. It never returns by itself — you tap take-back.</p>
          <button type="button" disabled={busy !== null || corrupt || !amountValid}
            className={`${stampedPrimary} mt-4 ${!amountValid ? "grayscale opacity-40 saturate-0" : ""} disabled:opacity-40`}
            onClick={() => void review()}>
            {busy === "review" ? "Checking Ethereum\u2026" : amountValid ? `Seal ${amount.trim()} ETH` : "Choose an amount"}
          </button>
          <p className="mt-3 text-center text-xs text-muted">{ETH_HONESTY}</p>
        </section>
      )}
      {error ? <p className="mt-3 text-sm text-red-300" role="alert">{error}</p> : null}
      {msg ? <p className="mt-3 text-sm" role="status">{msg}</p> : null}

      {backReview ? (
        <section className={`${engravedGoldCard} mt-5 p-5`} role="alertdialog" aria-label="Review take-back">
          <h3 style={SERIF} className="text-2xl text-[#f3ead8]">Take this ETH back?</h3>
          <p className="mt-2 text-sm tabular-nums">Envelope holds {formatEth(backReview.balanceWei)} ETH. Network fee maximum {formatEth(backReview.gasMaxWei)} ETH.</p>
          <p className="mt-2 text-sm">Goes to your Ethereum address:</p>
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
          <div className={`${engravedGoldCard} flex items-center gap-4 p-5`} data-testid="eth-claim-dispatches-empty">
            <ClaimEnvelope state="open" className="w-20 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-semibold">{corrupt ? "Saved ETH links can't be shown yet" : "No dispatches yet"}</p>
              <p className="mt-1 text-sm text-pretty text-muted">
                {corrupt ? "The saved data was left exactly as it is. Nothing was deleted." : "Links you make show up here, on this device."}
              </p>
            </div>
          </div>
        )
          : records.map((r) => (
            <div key={r.id} className={`${engravedGoldCard} mb-2 p-4`}>
              <p className="font-semibold tabular-nums">{formatEth(BigInt(r.amountWei))} ETH · Ethereum</p>
              <p className="mt-0.5 text-xs text-muted">
                {r.takenBack ? "Taken back" : r.funding === "pending" ? "Funding unconfirmed — link not revealed" : "Waiting to be claimed"}
                {" · "}{claimRowAge(r.createdAt, Date.now())}
                {Date.now() >= r.expiresAt && !r.takenBack ? " · Take back now" : ""}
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
        </div>
      </section>
      {fallbackUi}
    </div>
  );
}
