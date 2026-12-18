// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram GRAM claim links, slice 3 sender (TESTNET only). Mirror of the
 * Solana Sealed Dispatch: amount → Review exact → seal → 1 Copy link
 * 2 Open their chat 3 Paste private DM. Receiver is slice 4.
 * Bearer link never rendered; copy actions only. No share picker/startapp.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, RefreshCw } from "lucide-react";
import { PageBar } from "@/components/vela/more-ui";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";
import { ClaimEnvelope } from "@/components/vela/claim-envelope";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import {
  TON_CLAIM_CAP_GRAM, TON_CLAIM_PRESETS_GRAM,
  buildTonClaimUrl, decodeTonClaimFragment, newTonClaimSeed, planTonClaimFunding, tonClaimAddress,
} from "@/lib/vela/ton-claim-link";
import { deriveTonClaimStatus, executeTonClaimSweep, tonClaimTestnetApi, type TonClaimState } from "@/lib/vela/ton-claim-engine";
import { createTgClaimLink, formatGram, parseGramAmount, tgClaimDmText, tgClaimRefreshOutcome } from "@/lib/vela/ton-claim-sender";
import {
  TG_CLAIM_SAVED_DISCLOSURE, markTgFundingConfirmed, markTgFundingFailed, markTgTakenBack, readTgClaimState, type TgClaimRecord,
} from "@/lib/vela/ton-claim-store";
import { openClaimFragmentDevice, sealClaimFragmentDevice } from "@/lib/vela/claim-device-seal";
import { copyTextLater, copyTextNow } from "@/lib/vela/copy-text";

const panel = "rounded-card border-2 border-[#e0b86a]/55 bg-[linear-gradient(135deg,#1d1a14_0%,#15130f_55%,#262014_100%)] p-4";
const inputCls = "mt-1 h-12 w-full rounded-control border border-line bg-bg px-3 text-base";

async function sealSecret(fragment: string, claimAddress: string) {
  const m = await loadMainnet();
  if (m.deviceSealReady()) return { kind: "sealed" as const, blob: await m.sealDeviceData(fragment) };
  return { kind: "device" as const, blob: await sealClaimFragmentDevice(fragment, claimAddress) };
}
async function openSecret(rec: TgClaimRecord): Promise<string> {
  if (rec.secret.kind === "device") return openClaimFragmentDevice(rec.secret.blob, rec.claimAddress);
  const m = await loadMainnet();
  if (!m.deviceSealReady()) throw new Error("Unlock SolPortal to open this link.");
  return m.openDeviceData(rec.secret.blob);
}

type Status = "Pending" | "Waiting" | "Claimed" | "Taken back" | "Check failed" | "Not sent";

export default function TonClaimGramPage() {
  const [sender, setSender] = useState<string | null>(null);
  const [senderNote, setSenderNote] = useState("Reading your TON wallet…");
  const [amount, setAmount] = useState("");
  const [handle, setHandle] = useState("");
  const [note, setNote] = useState("");
  const [step, setStep] = useState<"send" | "review" | "sealed">("send");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [faucetCopy, setFaucetCopy] = useState<"idle" | "copied" | "failed">("idle");
  const [sealed, setSealed] = useState<{ id: string; url: string; amountNano: bigint; handle: string | null; confirmed: boolean } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
  const [records, setRecords] = useState<TgClaimRecord[]>([]);
  const [corrupt, setCorrupt] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, Status>>({});
  const seedRef = useRef<Uint8Array | null>(null);
  const refreshingRef = useRef(false);

  const refreshRecords = useCallback(() => {
    const s = readTgClaimState(localStorage);
    if (s.kind === "corrupt") { setCorrupt(true); setRecords([]); return; }
    setCorrupt(false); setRecords(s.records);
  }, []);

  useEffect(() => {
    refreshRecords();
    void (async () => {
      try {
        const m = await loadMainnet();
        setSender(await m.tonClaimTestnetSenderAddress()); setSenderNote("");
      } catch { setSenderNote("Unlock your wallet first, then come back here."); }
    })();
  }, [refreshRecords]);

  const amountNano = parseGramAmount(amount);
  const plan = (() => {
    if (!amountNano || !sender) return null;
    try { return planTonClaimFunding(seedRef.current ?? new Uint8Array(32), "testnet", amountNano, { from: sender }); }
    catch { return null; }
  })();

  function toReview() {
    setError(null);
    if (!sender) return setError(senderNote || "Unlock your wallet first.");
    if (!amountNano) return setError("Pick an amount first.");
    try { planTonClaimFunding(new Uint8Array(32), "testnet", amountNano, { from: sender }); }
    catch (e) { return setError(e instanceof Error ? e.message : "Pick an amount first."); }
    seedRef.current = newTonClaimSeed();
    setStep("review");
  }

  async function seal() {
    if (!sender || !amountNano || busy) return;
    setBusy(true); setError(null);
    try {
      const result = await createTgClaimLink(
        { amountNano, handle, note, senderAddress: sender },
        {
          store: localStorage, seal: sealSecret, seed: seedRef.current ?? undefined,
          signFunding: async (args) => (await loadMainnet()).signTonClaimFunding(args),
        },
      );
      setSealed({ id: result.record.id, url: result.url, amountNano, handle: result.record.handle, confirmed: result.status === "confirmed" });
      setNotice(result.status === "unknown"
        ? result.reason === "rate_limited"
          ? "TON rate-limited that seal, so it may not have landed. Wait a minute, tap Refresh status — don't seal it again yet."
          : "Sent, but not confirmed yet. Check Your Dispatches in a minute — don't seal it again."
        : null);
      setStep("sealed"); refreshRecords();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nothing was sent.");
      refreshRecords();
    } finally { setBusy(false); }
  }

  async function refreshStatuses() {
    // Sequential, on tap only, with visible feedback every tap: Checking…
    // while running, then a result notice. A failed/429 read never fakes a
    // status and never marks a record failed. Pending + funded confirms;
    // pending + empty + expired marks Not sent (see tgClaimRefreshOutcome).
    if (refreshingRef.current || busy) return;
    if (!records.length) { setRefreshNotice("No dispatches to check."); return; }
    refreshingRef.current = true;
    setRefreshing(true); setRefreshNotice(null);
    let changed = false, checkFailed = 0, stillPending = 0, waiting = 0, notSent = 0;
    try {
      for (const rec of records) {
        if (rec.takenBack) { setStatuses((s) => ({ ...s, [rec.id]: "Taken back" })); continue; }
        if (rec.funding === "failed") { setStatuses((s) => ({ ...s, [rec.id]: "Not sent" })); continue; }
        try {
          const state = (await tonClaimTestnetApi({ action: "state", address: rec.claimAddress })) as TonClaimState;
          const outcome = tgClaimRefreshOutcome(rec, deriveTonClaimStatus(state));
          if (outcome.confirm && markTgFundingConfirmed(localStorage, rec.id)) {
            changed = true;
            setSealed((cur) => (cur && cur.id === rec.id ? { ...cur, confirmed: true } : cur));
          }
          if (outcome.fail && markTgFundingFailed(localStorage, rec.id)) { changed = true; notSent++; }
          if (outcome.label === "Pending") stillPending++;
          if (outcome.label === "Waiting") waiting++;
          const label: Status = outcome.label;
          setStatuses((s) => ({ ...s, [rec.id]: label }));
        } catch { checkFailed++; setStatuses((s) => ({ ...s, [rec.id]: "Check failed" })); }
      }
      if (changed) refreshRecords();
      const parts = [
        notSent ? "that seal didn't land — marked Not sent, seal it again" : null,
        waiting && !notSent ? "funded and Waiting" : null,
        stillPending ? "still pending, wait a minute and tap Refresh again" : null,
        checkFailed ? "some checks failed — try again in a minute" : null,
      ].filter(Boolean);
      setRefreshNotice(parts.length ? `Checked just now — ${parts.join("; ")}.` : "Checked just now.");
    } finally { refreshingRef.current = false; setRefreshing(false); }
  }

  function copyAgain(rec: TgClaimRecord) {
    setError(null);
    // copyTextLater must start synchronously in the tap (iOS/Telegram webview
    // clipboard window); unsealing happens inside the pending ClipboardItem.
    const pending = copyTextLater(async () => {
      if (rec.network !== "testnet" || rec.funding !== "confirmed") throw new Error("This link was not confirmed funded, so it can't be copied.");
      const fragment = await openSecret(rec);
      const secret = decodeTonClaimFragment(fragment);
      if (!secret || secret.network !== "testnet" || tonClaimAddress(secret.seed, "testnet") !== rec.claimAddress)
        throw new Error("This saved link could not be opened.");
      return tgClaimDmText(BigInt(rec.amountNano), buildTonClaimUrl(fragment));
    });
    void pending.then((result) => {
      if (result.ok) { setFaucetCopy("idle"); setNotice("Copied. Paste it in a private DM only."); return; }
      setNotice(null);
      if (result.text === null) setError(result.error instanceof Error ? result.error.message : "Copy failed.");
      else setError("Copy failed. Tap Copy DM again.");
    });
  }

  async function takeBack(rec: TgClaimRecord) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      if (rec.network !== "testnet" || rec.funding !== "confirmed") throw new Error("This link was not confirmed funded, so there is nothing to take back.");
      if (!sender) throw new Error("Unlock your wallet first. Nothing was sent.");
      const secret = decodeTonClaimFragment(await openSecret(rec));
      if (!secret || secret.network !== "testnet" || tonClaimAddress(secret.seed, "testnet") !== rec.claimAddress)
        throw new Error("This saved link could not be opened.");
      const result = await executeTonClaimSweep({ seed: secret.seed, recipient: sender });
      if (result.status === "confirmed") { markTgTakenBack(localStorage, rec.id); setNotice("Taken back. Testnet GRAM is back in your wallet."); }
      else setNotice("Take-back sent, not confirmed yet. Tap Refresh status in a minute — don't tap take-back again.");
      refreshRecords();
    } catch (e) { setError(e instanceof Error ? e.message : "Nothing was sent."); }
    finally { setBusy(false); }
  }

  return (
    <>
      <PageBar title="Claim GRAM" />
      <div className="px-4 pb-10" data-testid="tg-claim-gram-page">
        <div className={`${panel} mt-4`}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-extrabold">Seal GRAM in a link</h2>
              <p className="mt-1 text-sm text-pretty text-muted">DM it to one person. They claim it to their wallet.</p>
            </div>
            <span className="shrink-0 rounded-full border border-[#e0b86a]/60 bg-[#e0b86a]/10 px-2.5 py-1 font-mono text-[10px] font-bold tracking-widest text-[#e0b86a]">TESTNET</span>
          </div>
          <ClaimEnvelope state={step === "sealed" ? "sealed" : "open"} className="mx-auto mt-2 w-full max-w-65" />
          <p className="text-center text-xs text-muted">Testnet GRAM has no value. Mainnet is not open yet.</p>
          {sender ? (
            <>
              <p className="mt-3 text-xs break-all text-muted">Your testnet sender: <span className="font-mono select-all">{sender}</span></p>
              <button type="button" className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-control border border-[#e0b86a]/60 bg-[#e0b86a]/10 px-3 text-sm font-bold text-[#e0b86a]"
                onClick={() => {
                  const pending = copyTextNow(sender); // synchronous start, inside the tap
                  void pending.then((ok) => {
                    setFaucetCopy(ok ? "copied" : "failed");
                    if (ok) { setError(null); setNotice("Testnet address copied. Get faucet GRAM to it."); } else setNotice(null);
                  });
                }}>
                <Copy className="size-4" aria-hidden />
                {faucetCopy === "copied" ? "Copied — paste it in the faucet" : faucetCopy === "failed" ? "Copy failed — long-press the address above" : "Copy for faucet"}
              </button>
            </>
          ) : <p className="mt-3 text-sm text-muted">{senderNote}</p>}
        </div>

        {step === "send" ? (
          <div className={`${panel} mt-4`}>
            <p className="text-xs font-bold tracking-wide text-muted uppercase">Amount · testnet GRAM</p>
            <div className="mt-2 grid grid-cols-4 gap-2">
              {TON_CLAIM_PRESETS_GRAM.map((p) => (
                <button key={p} type="button" onClick={() => { setAmount(String(p)); setError(null); }}
                  className={`min-h-12 rounded-control border px-1 text-sm font-bold ${amount === String(p) ? "border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "border-line"}`}>{p} GRAM</button>
              ))}
            </div>
            <label className="mt-3 block text-xs font-bold text-muted" htmlFor="tg-claim-amount">Custom amount (0.1–24.95)</label>
            <input id="tg-claim-amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => { setAmount(e.target.value); setError(null); }} placeholder="1" className={inputCls} />
            <label className="mt-3 block text-xs font-bold text-muted" htmlFor="tg-claim-handle">Telegram @username (optional, label only)</label>
            <input id="tg-claim-handle" autoComplete="off" autoCapitalize="none" spellCheck={false} value={handle} onChange={(e) => { setHandle(e.target.value); setError(null); }} placeholder="@username" className={inputCls} />
            <label className="mt-3 block text-xs font-bold text-muted" htmlFor="tg-claim-note">Note to yourself (optional, stays on this phone)</label>
            <input id="tg-claim-note" autoComplete="off" maxLength={80} value={note} onChange={(e) => { setNote(e.target.value); setError(null); }} className={inputCls} />
            <p className="mt-3 text-xs text-pretty text-muted">Anyone with the link can claim it · {TON_CLAIM_CAP_GRAM} GRAM beta cap · 0.5% fee on top · Private DM only.</p>
            <PrimaryButton className="mt-4 w-full" onClick={toReview}>Review</PrimaryButton>
          </div>
        ) : null}

        {step === "review" && plan ? (
          <div className={`${panel} mt-4`}>
            <h3 className="text-base font-extrabold">Before you seal</h3>
            <dl className="mt-3 space-y-2 text-sm">
              <div className="flex justify-between gap-3"><dt className="text-muted">They claim</dt><dd className="font-bold">{formatGram(plan.amountNano)} testnet GRAM</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted">Claim reserve (network fee)</dt><dd>{formatGram(plan.feeReserveNano)} GRAM</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-muted">SolPortal fee 0.5% on top</dt><dd>{formatGram(plan.feeNano)} GRAM</dd></div>
              <div className="flex justify-between gap-3 border-t border-line pt-2"><dt className="font-bold">You pay</dt><dd className="font-bold">{formatGram(plan.totalNano)} GRAM + network fee</dd></div>
            </dl>
            <p className="mt-3 text-sm text-pretty">Anyone with this link can claim it. The @username is only a label. Fee is kept if you take it back.</p>
            <p className="mt-2 text-xs text-pretty text-muted">{TG_CLAIM_SAVED_DISCLOSURE}</p>
            <PrimaryButton className="mt-4 w-full" disabled={busy} onClick={() => void seal()}>{busy ? "Sealing… wallet approval + confirming, usually under a minute" : "Seal it"}</PrimaryButton>
            <GhostButton className="mt-2 w-full" disabled={busy} onClick={() => { setStep("send"); setError(null); }}>Back</GhostButton>
          </div>
        ) : null}

        {step === "sealed" && sealed ? (
          <div className={`${panel} mt-4`}>
            <h3 className="text-base font-extrabold">{formatGram(sealed.amountNano)} testnet GRAM sealed{sealed.handle ? ` for ${sealed.handle}` : ""}</h3>
            <ol className="mt-3 space-y-2 text-sm">
              <li><strong>1</strong> Copy the DM message</li>
              <li><strong>2</strong> Open their chat{sealed.handle ? ` (${sealed.handle})` : ""}</li>
              <li><strong>3</strong> Paste in a private DM</li>
            </ol>
            <PrimaryButton className="mt-4 w-full" disabled={!sealed.confirmed} onClick={() => {
              const pending = copyTextNow(tgClaimDmText(sealed.amountNano, sealed.url)); // synchronous start, inside the tap
              void pending.then((ok) => { if (ok) { setFaucetCopy("idle"); setError(null); setNotice("Copied. Paste it in a private DM only."); } else { setNotice(null); setError("Copy failed. Tap 1 · Copy DM message again."); } });
            }}>
              <Copy className="mr-2 inline size-4" aria-hidden />1 · Copy DM message
            </PrimaryButton>
            {!sealed.confirmed ? <p className="mt-2 text-xs text-muted">Copy opens once funding confirms. Check Your Dispatches in a minute.</p> : null}
            <GhostButton className="mt-2 w-full" onClick={() => { setStep("send"); setSealed(null); seedRef.current = null; setError(null); }}>Make another</GhostButton>
          </div>
        ) : null}

        {error ? <p className="mt-3 text-sm text-danger" role="alert">{error}</p> : null}
        {notice ? <p className="mt-3 text-sm text-[#e0b86a]">{notice}</p> : null}

        <div className={`${panel} mt-4`}>
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-base font-extrabold">Your Dispatches</h3>
            <button type="button" disabled={refreshing || busy} aria-busy={refreshing} className="flex min-h-11 items-center gap-1 text-sm font-bold text-[#e0b86a] disabled:opacity-60" onClick={() => void refreshStatuses()}>
              <RefreshCw className="size-4" aria-hidden /> {refreshing ? "Checking…" : "Refresh status"}
            </button>
          </div>
          {refreshNotice ? <p className="mt-2 text-sm text-[#e0b86a]" role="status">{refreshNotice}</p> : null}
          {corrupt ? <p className="mt-2 text-sm text-danger">Saved GRAM claim links in this Telegram could not be read. They were left exactly as they are.</p>
          : !records.length ? <p className="mt-2 text-sm text-muted">No GRAM dispatches yet.</p>
          : (
            <ul className="mt-2 divide-y divide-line">
              {records.map((rec) => (
                <li key={rec.id} className="py-3">
                  <p className="text-sm font-bold">{formatGram(BigInt(rec.amountNano))} testnet GRAM{rec.handle ? ` · ${rec.handle}` : ""}</p>
                  <p className="mt-0.5 text-xs text-muted">{statuses[rec.id] ?? (rec.takenBack ? "Taken back" : rec.funding === "failed" ? "Not sent" : rec.funding === "pending" ? "Pending" : "Waiting")} · made {new Date(rec.createdAt).toLocaleString()}{rec.note ? ` · ${rec.note}` : ""}</p>
                  {rec.funding === "confirmed" ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <GhostButton className="min-h-11 px-3 text-sm" onClick={() => copyAgain(rec)}>Copy DM again</GhostButton>
                    {!rec.takenBack ? <GhostButton className="min-h-11 px-3 text-sm" disabled={busy} onClick={() => void takeBack(rec)}>Take back to your testnet sender</GhostButton> : null}
                  </div>) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}
