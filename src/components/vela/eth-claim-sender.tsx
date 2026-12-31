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
import { engravedGoldButton, engravedGoldCard, engravedKicker } from "@/components/vela/ui";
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

const stampedPrimary = `flex h-12 w-full items-center justify-center rounded-control px-4 text-base ${engravedGoldButton}`;
const SERIF = { fontFamily: "Georgia, 'Times New Roman', serif" } as const;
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

export function EthClaimSender() {
  const { keypair, vault } = useWalletNetwork();
  const { copy, copyLater, fallbackUi } = useCopy();
  const [amount, setAmount] = useState("");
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

  async function review() {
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

  return (
    <div>
      <p className={engravedKicker}>SolPortal Dispatch · Ethereum</p>
      <h2 style={SERIF} className="mt-2 text-[32px] leading-[1.08] font-normal text-[#f3ead8]">
        Seal <em className="text-[#e0b86a]">ETH</em> in a link.
      </h2>
      <p className="mt-2 text-sm text-pretty text-muted">
        Anyone with the link can claim it · 0.001 ETH minimum · up to 0.04 ETH including gas reserve · 0.5 SOL of value beta cap · 0.5% fee on top, kept on take-back · private DM only.
      </p>
      {!vault || !keypair ? (
        <p className="mt-4 text-sm text-pretty">Unlock your SolPortal wallet first. ETH links send from your Ethereum address; companion addresses are in Security.</p>
      ) : made ? (
        <section className={`${engravedGoldCard} mt-5 p-5`}>
          <h3 style={SERIF} className="text-2xl text-[#f3ead8]">Sealed. This link is the money.</h3>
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
        <section className={`${engravedGoldCard} mt-5 p-5`}>
          <label className="block text-sm font-semibold" htmlFor="eth-claim-amount">Amount (ETH)</label>
          <input id="eth-claim-amount" value={amount} onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal" placeholder="0.001" autoComplete="off"
            className="mt-1 h-12 w-full rounded-control border border-line bg-black/40 px-3 text-base tabular-nums" />
          <div className="mt-3 flex gap-2">
            {["0.001", "0.005", "0.01"].map((v) => (
              <button key={v} type="button" onClick={() => setAmount(v)}
                className="h-9 rounded-full border border-[#e0b86a]/50 px-3 text-sm font-semibold text-[#e0b86a]">{v} ETH</button>
            ))}
          </div>
          <p className="mt-4 text-sm font-semibold">Take-back reminder</p>
          <div className="mt-1 flex gap-2" role="group" aria-label="Expiry reminder days">
            {ETH_CLAIM_EXPIRY_DAYS.map((d) => (
              <button key={d} type="button" aria-pressed={expiryDays === d} onClick={() => setExpiryDays(d)}
                className={`h-9 rounded-full px-3 text-sm ${expiryDays === d ? engravedGoldButton : "border border-line text-muted"}`}>{d}d</button>
            ))}
          </div>
          <p className="mt-2 text-xs text-pretty text-muted">{ETH_CLAIM_EXPIRY_COPY}</p>
          <button type="button" disabled={busy === "review" || corrupt} className={`${stampedPrimary} mt-4 disabled:opacity-40`} onClick={() => void review()}>
            {busy === "review" ? "Checking Ethereum…" : "Review ETH claim link"}
          </button>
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
        <h3 className="mb-2 px-1 font-mono text-[11px] tracking-[0.14em] text-muted uppercase">Your ETH dispatches</h3>
        {corrupt ? <p className="text-sm">Saved ETH links can't be shown yet. The saved data was left exactly as it is.</p>
          : records.length === 0 ? <p className="px-1 text-sm text-muted">No ETH dispatches yet.</p>
          : records.map((r) => (
            <div key={r.id} className={`${engravedGoldCard} mb-2 p-4`}>
              <p className="font-semibold tabular-nums">{formatEth(BigInt(r.amountWei))} ETH · Ethereum</p>
              <p className="mt-0.5 text-xs text-muted">
                {r.takenBack ? "Taken back" : r.funding === "pending" ? "Funding unconfirmed — link not revealed" : "Waiting to be claimed"}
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
        <button type="button" disabled={corrupt || !sender} onClick={() => void restoreWithWallet()} className={`${stampedPrimary} mt-3 disabled:opacity-40`}>
          Restore ETH take-back with my wallet
        </button>
        <p className="mt-2 text-xs text-pretty text-muted">Same wallet on a new phone re-derives the key locally. SolPortal only holds the encrypted copy.</p>
      </section>
      {fallbackUi}
    </div>
  );
}
