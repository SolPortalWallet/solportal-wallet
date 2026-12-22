// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram GRAM claim links (mainnet, beta cap 10 GRAM placed), Sealed
 * Dispatch reskin: Sender amount → Review exact → Sealed, 1 Copy DM →
 * 2 Send in Telegram private message → 3 Paste private DM. Old testnet
 * dispatches stay listed and act on testnet; new seals are mainnet.
 * Presentation/state-display only: display values come from the pure
 * ton-claim-view view-model; money logic, signer, store and engine are
 * untouched. Bearer link never rendered; copy is its only exit. No Share
 * on claim/sealed (Share is public request links only), no share-intent,
 * no prefill — the DM redirect opens t.me/<username> payload-free.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, RefreshCw } from "lucide-react";
import { PageBar } from "@/components/vela/more-ui";
import { useVerifiedTelegramLaunch } from "@/lib/telegram/mode";
import { GhostButton } from "@/components/vela/ui";
import { CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/claim-envelope-asset";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import {
  TON_CLAIM_PRESETS_GRAM,
  buildTonClaimUrl, decodeTonClaimFragment, newTonClaimSeed, planTonClaimFunding, tonClaimAddress,
} from "@/lib/vela/ton-claim-link";
import { deriveTonClaimStatus, executeTonClaimSweep, readTonClaimSwitches, tonClaimApi, type TonClaimState } from "@/lib/vela/ton-claim-engine";
import { createTgClaimLink, formatGram, parseGramAmount, tgClaimDmText, tgClaimRefreshOutcome } from "@/lib/vela/ton-claim-sender";
import {
  TG_CLAIM_SAVED_DISCLOSURE, checkTgHandle, isReservedTgHandle, markTgFundingConfirmed, markTgFundingFailed, markTgTakenBack, readTgClaimState, type TgClaimRecord,
} from "@/lib/vela/ton-claim-store";
import { tgClaimDispatchView, tgClaimReviewView, tgClaimSealedView, tgClaimSenderView, type TgClaimCopyState } from "@/lib/vela/ton-claim-view";
import { openClaimFragmentDevice, sealClaimFragmentDevice } from "@/lib/vela/claim-device-seal";
import { copyTextLater, copyTextNow } from "@/lib/vela/copy-text";
import {
  cleanTonRequestNote, takeTonClaimRequestIntent, tonClaimRequestMessage, tonClaimRequestUrl,
  validateTonClaimRequest, type TonClaimRequest,
} from "@/lib/vela/ton-claim-request";

const panel = "rounded-card border-2 border-[#e0b86a]/55 bg-[linear-gradient(135deg,#1d1a14_0%,#15130f_55%,#262014_100%)] p-4";
const SERIF = { fontFamily: "Georgia, 'Times New Roman', serif" } as const;
const STAGE = "rounded-card border border-[#e0b86a]/25 bg-[radial-gradient(ellipse_at_50%_0%,#1a1409_0%,#000_75%)] px-4 py-5 text-[#f3ead8] [color-scheme:dark]";
const inputCls = "h-12 w-full border-0 border-b border-[#e0b86a]/40 bg-transparent px-1 text-base text-[#f3ead8] outline-none placeholder:text-[#b3a78d]/60 focus:border-[#e0b86a]";

function GoldButton({ children, disabled, onClick }: { children: ReactNode; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick}
      className="flex min-h-14 w-full items-center justify-center rounded-2xl bg-[linear-gradient(180deg,#f0d49a,#e0b86a)] px-4 text-base font-bold text-[#241a08] disabled:opacity-40">
      {children}
    </button>
  );
}
function OutlineButton({ children, disabled, onClick }: { children: ReactNode; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick}
      className="flex min-h-14 w-full items-center justify-center rounded-2xl border border-[#e0b86a]/70 px-4 text-base font-bold text-[#e0b86a] disabled:opacity-40">
      {children}
    </button>
  );
}

/** Envelope plate with ink stamps. Stamps are real DOM text (screenshot-safe,
 * readable at thumbnail); the photo itself carries no amount/handle/secret. */
function EnvelopeBand({ denomination, tall = false, collapsed = false }: { denomination: string; tall?: boolean; collapsed?: boolean }) {
  return (
    <div className={`relative overflow-hidden rounded-xl transition-[height] duration-200 ${collapsed ? "h-20" : tall ? "h-60" : "h-44"}`} data-testid="tg-claim-envelope">
      <img src={CLAIM_ENVELOPE_DATA_URL} alt="Black envelope with a gold flame wax seal" draggable={false}
        className="absolute inset-0 h-full w-full object-cover object-center" />
      <span className="absolute top-3 left-3 -rotate-2 border border-[#e0b86a] bg-black/70 px-2 py-1 font-mono text-[11px] font-bold tracking-[0.18em] text-[#f3e3bd]">
        REAL GRAM · BETA
      </span>
      <span aria-hidden className="absolute bottom-3 left-3 border border-dashed border-[#e0b86a]/80 bg-black/60 px-2 py-1 text-right font-mono text-[10px] font-bold tracking-widest text-[#f3e3bd]">
        {denomination}
      </span>
      {!collapsed ? (
        <span aria-hidden className="absolute right-3 bottom-3 bg-black/60 px-2 py-1 text-right font-mono text-[10px] tracking-widest text-[#e0b86a]">
          10 GRAM MAX / PLACED<br />incl. 0.05 reserve
        </span>
      ) : null}
    </div>
  );
}

function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="text-center font-mono text-[11px] tracking-[0.32em] text-[#e0b86a] uppercase">{children}</p>;
}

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

/** Open the labelled chat only — payload-free, never marks anything sent. */
function openDmChat(redirect: string) {
  const tg = (window as unknown as { Telegram?: { WebApp?: { openTelegramLink?: (url: string) => void } } }).Telegram?.WebApp;
  if (tg?.openTelegramLink) tg.openTelegramLink(redirect);
  else window.open(redirect, "_blank", "noopener,noreferrer");
}

type Status = "Pending" | "Waiting" | "Claimed" | "Taken back" | "Check failed" | "Not sent";

export default function TonClaimGramPage() {
  const [sender, setSender] = useState<string | null>(null);
  const [senderBalance, setSenderBalance] = useState<string | null>(null);
  const [sealPaused, setSealPaused] = useState(false);
  const [senderNote, setSenderNote] = useState("Reading your TON wallet…");
  const [amount, setAmount] = useState("");
  const [handle, setHandle] = useState("");
  const [note, setNote] = useState("");
  const [step, setStep] = useState<"send" | "review" | "sealed">("send");
  const [tab, setTab] = useState<"send" | "request">("send");
  const [reqAmount, setReqAmount] = useState("");
  const [reqHandle, setReqHandle] = useState("");
  const [reqNote, setReqNote] = useState("");
  const [reqCopy, setReqCopy] = useState<"idle" | "post" | "link" | "failed">("idle");
  const [requestBanner, setRequestBanner] = useState<TonClaimRequest | "invalid" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [faucetCopy, setFaucetCopy] = useState<"idle" | "copied" | "failed">("idle");
  const [sealed, setSealed] = useState<{ id: string; url: string; amountNano: bigint; handle: string | null; confirmed: boolean } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const copied = copyState === "copied";
  const [typing, setTyping] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
  const [records, setRecords] = useState<TgClaimRecord[]>([]);
  const [corrupt, setCorrupt] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, Status>>({});
  const [dispatchCopy, setDispatchCopy] = useState<Record<string, TgClaimCopyState>>({});
  const seedRef = useRef<Uint8Array | null>(null);
  const sealedRef = useRef<typeof sealed>(null);
  const copyGenRef = useRef(0);
  // Server-verified launch username only (never initDataUnsafe): releases
  // a reserved name for its real owner and prefills Request once.
  const verifiedUsername = useVerifiedTelegramLaunch()?.user?.username ?? null;
  const reqPrefilledRef = useRef(false);
  useEffect(() => {
    if (reqPrefilledRef.current || !verifiedUsername) return;
    reqPrefilledRef.current = true;
    if (typeof verifiedUsername === "string" && checkTgHandle(verifiedUsername, { verifiedUsername }).ok) if (typeof verifiedUsername === "string" && checkTgHandle(verifiedUsername, { verifiedUsername }).ok) setReqHandle((cur) => cur || `@${verifiedUsername.replace(/^@/, "")}`);
  }, [verifiedUsername]);
  useEffect(() => { sealedRef.current = sealed; }, [sealed]);
  // Clear the sealed card only if it is still the live one (stale async
  // completions must never wipe a newer dispatch or yank the step).
  const clearSealedIf = useCallback((id: string) => {
    if (sealedRef.current?.id !== id) return false;
    sealedRef.current = null;
    copyGenRef.current++;
    setSealed(null); setCopyState("idle"); setStep("send");
    setAmount(""); setHandle(""); setNote("");
    return true;
  }, []);
  const refreshingRef = useRef(false);
  const allowReservedHandle = requestBanner && requestBanner !== "invalid" && requestBanner.handle &&
    handle.trim().replace(/^@/, "").toLowerCase() === requestBanner.handle.slice(1).toLowerCase() ? requestBanner.handle : null;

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
        const addr = await m.tonClaimSenderAddress("mainnet");
        setSender(addr); setSenderNote("");
        // Real balance or honest unknown — never a fake 0.
        try {
          const state = (await tonClaimApi("mainnet")({ action: "state", address: addr })) as TonClaimState;
          if (/^\d{1,40}$/.test(state.balanceNano)) setSenderBalance(formatGram(BigInt(state.balanceNano)));
        } catch { /* stays unknown */ }
        try { setSealPaused((await readTonClaimSwitches("mainnet")).sealPaused); } catch { /* server still enforces */ }
      } catch { setSenderNote("Unlock your wallet first, then come back here."); }
    })();
  }, [refreshRecords]);

  // Payer prefill from a public request link (app.tsx verified the signed
  // launch; intent is memory-only, consume-once). Prefill only — Review
  // and Seal stay the payer's taps, exact total shown as always.
  const intentTakenRef = useRef(false);
  useEffect(() => {
    if (intentTakenRef.current) return;
    intentTakenRef.current = true;
    const intent = takeTonClaimRequestIntent();
    if (intent.kind === "ok") {
      setTab("send"); setStep("send");
      setAmount(formatGram(intent.request.amountNano));
      setHandle(intent.request.handle ?? "");
      setRequestBanner(intent.request);
    } else if (intent.kind === "invalid") {
      setRequestBanner("invalid");
    }
  }, []);

  // Auto-refresh once on open so a claimed row flips without a tap
  // (Joe 2026-12-18: claimed 6:31 row still said Waiting). Sequential chain
  // reads reuse the tap path; terminal rows label locally, no read.
  const autoRefreshedRef = useRef(false);
  useEffect(() => {
    if (autoRefreshedRef.current || !records.length) return;
    autoRefreshedRef.current = true;
    void refreshStatuses(records);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records]);

  const amountNano = parseGramAmount(amount);
  const plan = (() => {
    if (!amountNano || !sender) return null;
    try { return planTonClaimFunding(seedRef.current ?? new Uint8Array(32), "mainnet", amountNano, { from: sender, mainnetEnabled: true }); }
    catch { return null; }
  })();

  function toReview() {
    setError(null);
    if (!sender) return setError(senderNote || "Unlock your wallet first.");
    if (!amountNano) return setError("Pick an amount first.");
    const checked = checkTgHandle(handle, { verifiedUsername, allowReservedHandle });
    if (!checked.ok) return setError(checked.error);
    try { planTonClaimFunding(new Uint8Array(32), "mainnet", amountNano, { from: sender, mainnetEnabled: true }); }
    catch (e) { return setError(e instanceof Error ? e.message : "Pick an amount first."); }
    seedRef.current = newTonClaimSeed();
    setStep("review");
  }

  async function seal() {
    if (!sender || !amountNano || busy) return;
    setBusy(true); setError(null);
    try {
      const result = await createTgClaimLink(
        { amountNano, handle, note, senderAddress: sender, network: "mainnet", verifiedUsername, allowReservedHandle },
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
      setCopyState("idle"); setStep("sealed"); refreshRecords();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Nothing was sent.");
      refreshRecords();
    } finally { setBusy(false); }
  }

  async function refreshStatuses(list: TgClaimRecord[] = records) {
    // Sequential, on tap or once on open, with visible feedback: Checking…
    // while running, then a result notice. A failed/429 read never fakes a
    // status and never marks a record failed. Pending + funded confirms;
    // pending + empty + expired marks Not sent (see tgClaimRefreshOutcome).
    if (refreshingRef.current || busy) return;
    if (!list.length) { setRefreshNotice("No dispatches to check."); return; }
    refreshingRef.current = true;
    setRefreshing(true); setRefreshNotice(null);
    let changed = false, checkFailed = 0, stillPending = 0, waiting = 0, notSent = 0, claimedCleared = false;
    try {
      for (const rec of list) {
        if (rec.takenBack) { setStatuses((s) => ({ ...s, [rec.id]: "Taken back" })); continue; }
        if (rec.funding === "failed") { setStatuses((s) => ({ ...s, [rec.id]: "Not sent" })); continue; }
        try {
          const state = (await tonClaimApi(rec.network)({ action: "state", address: rec.claimAddress })) as TonClaimState;
          const outcome = tgClaimRefreshOutcome(rec, deriveTonClaimStatus(state));
          if (outcome.confirm && markTgFundingConfirmed(localStorage, rec.id)) {
            changed = true;
            setSealed((cur) => (cur && cur.id === rec.id ? { ...cur, confirmed: true } : cur));
          }
          if (outcome.fail && markTgFundingFailed(localStorage, rec.id)) { changed = true; notSent++; }
          if (outcome.label === "Pending") stillPending++;
          if (outcome.label === "Waiting") waiting++;
          if (outcome.label === "Check failed") checkFailed++;
          const label: Status = outcome.label;
          if ((label === "Claimed" || label === "Not sent") && clearSealedIf(rec.id) && label === "Claimed") claimedCleared = true;
          setStatuses((s) => ({ ...s, [rec.id]: label }));
        } catch { checkFailed++; setStatuses((s) => ({ ...s, [rec.id]: "Check failed" })); }
      }
      if (changed) refreshRecords();
      const parts = [
        claimedCleared ? "that link was claimed — sealed card closed" : null,
        notSent ? "that seal didn't land — marked Not sent, seal it again" : null,
        waiting && !notSent ? "funded and Waiting" : null,
        stillPending ? "still pending, wait a minute and tap Refresh again" : null,
        checkFailed ? "some checks failed — try again in a minute" : null,
      ].filter(Boolean);
      setRefreshNotice(parts.length ? `Checked just now — ${parts.join("; ")}.` : "Checked just now.");
    } finally { refreshingRef.current = false; setRefreshing(false); }
  }

  function copyAgain(rec: TgClaimRecord) {
    // Terminal rows are dead links: refuse before touching the clipboard.
    if (tgClaimDispatchView(rec, statuses[rec.id]).terminal) {
      setNotice(null); setError("That link is finished, so there is nothing to copy."); return;
    }
    const gen = ++copyGenRef.current; setCopyState("idle"); // clipboard is about to hold a different DM — re-lock Send
    setError(null);
    // copyTextLater must start synchronously in the tap (iOS/Telegram webview
    // clipboard window); unsealing happens inside the pending ClipboardItem.
    const pending = copyTextLater(async () => {
      if (rec.funding !== "confirmed") throw new Error("This link was not confirmed funded, so it can't be copied.");
      const fragment = await openSecret(rec);
      const secret = decodeTonClaimFragment(fragment);
      if (!secret || secret.network !== rec.network || tonClaimAddress(secret.seed, rec.network) !== rec.claimAddress)
        throw new Error("This saved link could not be opened.");
      return tgClaimDmText(BigInt(rec.amountNano), buildTonClaimUrl(fragment), rec.network);
    });
    void pending.then((result) => {
      if (copyGenRef.current !== gen) return; // a newer copy owns the clipboard
      if (result.ok) { setFaucetCopy("idle"); setDispatchCopy({ [rec.id]: "copied" }); setNotice("Copied. Paste it in a private DM only."); return; }
      setDispatchCopy({ [rec.id]: "failed" });
      setNotice(null);
      if (result.text === null) setError(result.error instanceof Error ? result.error.message : "Copy failed.");
      else setError("Copy failed. Tap Copy DM again.");
    });
  }

  async function takeBack(rec: TgClaimRecord) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      if (rec.funding !== "confirmed") throw new Error("This link was not confirmed funded, so there is nothing to take back.");
      const secret = decodeTonClaimFragment(await openSecret(rec));
      if (!secret || secret.network !== rec.network || tonClaimAddress(secret.seed, rec.network) !== rec.claimAddress)
        throw new Error("This saved link could not be opened.");
      // Take back to the record's snapshot sender, on the record's network.
      // No kill switch ever blocks this.
      const result = await executeTonClaimSweep({ seed: secret.seed, recipient: rec.senderAddress, network: rec.network, purpose: "takeback" });
      clearSealedIf(rec.id);
      if (result.status === "confirmed") { markTgTakenBack(localStorage, rec.id); setStatuses((s) => ({ ...s, [rec.id]: "Taken back" })); setNotice(rec.network === "testnet" ? "Taken back. Testnet GRAM is back in your wallet." : "Taken back. GRAM is back in your claim sender."); }
      else setNotice("Take-back sent, not confirmed yet. Tap Refresh status in a minute — don't tap take-back again.");
      refreshRecords();
    } catch (e) { setError(e instanceof Error ? e.message : "Nothing was sent."); }
    finally { setBusy(false); }
  }

  const reqAmountNano = parseGramAmount(reqAmount);
  const reqChecked = checkTgHandle(reqHandle, { verifiedUsername });
  const reqNoteClean = cleanTonRequestNote(reqNote);
  const request = reqAmountNano ? validateTonClaimRequest({ amountNano: reqAmountNano, handle: reqHandle, note: reqNote, verifiedUsername }) : null;
  const reqError = !reqAmount ? null
    : !reqAmountNano ? "Pick an amount first."
    : reqAmountNano < 100_000_000n ? "Requests start at 0.1 GRAM."
    : reqAmountNano > 9_950_000_000n ? "Over the beta limit for claim links (10 GRAM per link)."
    : !reqChecked.ok ? reqChecked.error
    : reqNoteClean === "invalid" ? "Note must be plain words, 80 characters max, no links."
    : !request ? "That request is too long. Shorten the note."
    : null;
  function copyRequest(kind: "post" | "link") {
    if (!request) return;
    const url = tonClaimRequestUrl(request);
    const text = kind === "post" ? tonClaimRequestMessage(request, url) : url;
    const gen = ++copyGenRef.current; setCopyState("idle");
    const pending = copyTextNow(text); // synchronous start, inside the tap
    void pending.then((ok) => {
      if (copyGenRef.current !== gen) return;
      setReqCopy(ok ? kind : "failed");
      if (ok) { setError(null); setNotice("Copied. Post it anywhere — a request link is public and safe to share."); }
    });
  }

  const senderView = tgClaimSenderView(amountNano, Boolean(sender) && !sealPaused, "mainnet");
  const reviewView = plan ? tgClaimReviewView(plan) : null;
  const sealedView = sealed ? tgClaimSealedView({ amountNano: sealed.amountNano, handle: sealed.handle, confirmed: sealed.confirmed, copied, copyState, network: "mainnet", verifiedUsername }) : null;
  const checkedHandle = checkTgHandle(handle, { verifiedUsername, allowReservedHandle });
  const reviewHandle = checkedHandle.ok ? checkedHandle.handle : null;
  const customActive = amount !== "" && !TON_CLAIM_PRESETS_GRAM.some((p) => amount === String(p));

  return (
    <>
      <PageBar title={step === "review" ? "Review" : "Claim GRAM"} backDisabled={busy}
        right={<span className="font-mono text-[10px] tracking-widest whitespace-nowrap text-muted uppercase">Beta</span>} />
      <div className="px-4 pb-10" data-testid="tg-claim-gram-page">
        {step === "send" ? (
          <div className="mx-auto mt-4 grid max-w-72 grid-cols-2 rounded-full border border-[#e0b86a]/40 p-1" role="tablist" aria-label="Send or request GRAM">
            {(["send", "request"] as const).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t}
                onClick={() => { setTab(t); setError(null); }}
                className={`h-11 rounded-full text-sm font-bold capitalize ${tab === t ? "bg-[linear-gradient(180deg,#f0d49a,#e0b86a)] text-[#241a08]" : "text-[#b3a78d]"}`}>
                {t === "send" ? "Send" : "Request"}
              </button>
            ))}
          </div>
        ) : null}
        {step === "send" && tab === "send" ? (
          <section className={`${STAGE} mt-4`}>
            <Eyebrow>SolPortal Dispatch</Eyebrow>
            <h2 style={SERIF} className="mt-2 text-center text-[32px] leading-[1.1] font-normal text-balance">
              Seal <em className="text-[#e0b86a]">GRAM</em> in a DM.
            </h2>
            <p className="mx-auto mt-2 max-w-72 text-center text-sm text-pretty text-[#b3a78d]">
              DM it to one person. No address needed from you — they paste their TON address to claim. Real GRAM, beta cap 10 per link.
            </p>
            {requestBanner === "invalid" ? (
              <p className="mt-4 border border-dashed border-[#e0b86a]/60 px-3 py-2 text-center text-sm" role="alert">
                That request link could not be read, so nothing was filled in. Seal a GRAM link below like normal.
              </p>
            ) : requestBanner ? (
              <p className="mt-4 border border-dashed border-[#e0b86a]/60 px-3 py-2 text-center text-sm" role="status">
                Request{requestBanner.handle ? <> naming <strong className="text-[#e0b86a]">{requestBanner.handle}</strong></> : null}: {formatGram(requestBanner.amountNano)} GRAM
                {requestBanner.note ? <> — {requestBanner.note}</> : null}. Label only — anyone can make a request naming any @username.
                {isReservedTgHandle(requestBanner.handle) ? "That name looks official — make sure this request really came from them before you seal. " : "Check it&apos;s really them before you seal. "}Then DM the claim link back privately.
              </p>
            ) : null}
            <div className="mt-4"><EnvelopeBand denomination={senderView.denomination} collapsed={typing} /></div>

            <div className="mt-4 grid grid-cols-5 gap-2" role="group" aria-label="Amount in GRAM">
              {TON_CLAIM_PRESETS_GRAM.map((p) => (
                <button key={p} type="button" aria-pressed={amount === String(p)}
                  onClick={() => { setAmount(String(p)); setError(null); }}
                  className={`min-h-12 rounded-xl border text-base font-bold ${amount === String(p) ? "border-[#e0b86a] bg-[linear-gradient(180deg,#f0d49a,#e0b86a)] text-[#241a08]" : "border-[#e0b86a]/40 text-[#f3ead8]"}`}>
                  {p}
                </button>
              ))}
              <button type="button" aria-pressed={customActive}
                onClick={() => { amountRef.current?.focus(); amountRef.current?.select(); }}
                className={`min-h-12 rounded-xl border text-sm font-bold ${customActive ? "border-[#e0b86a] bg-[linear-gradient(180deg,#f0d49a,#e0b86a)] text-[#241a08]" : "border-[#e0b86a]/40 text-[#f3ead8]"}`}>
                Custom
              </button>
            </div>
            {senderView.mathLine ? (
              <p className="mt-3 text-center text-sm font-semibold" role="status">{senderView.mathLine}</p>
            ) : null}

            <label className="mt-4 block text-xs font-bold text-[#b3a78d]" htmlFor="tg-claim-amount">Custom amount (0.1–9.95 GRAM)</label>
            <input id="tg-claim-amount" ref={amountRef} inputMode="decimal" autoComplete="off" value={amount}
              onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
              onChange={(e) => { setAmount(e.target.value); setError(null); }} placeholder="1" className={inputCls} />
            <label className="mt-4 block text-xs font-bold text-[#b3a78d]" htmlFor="tg-claim-handle">@username</label>
            <input id="tg-claim-handle" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={handle}
              onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
              onChange={(e) => { setHandle(e.target.value); setError(null); }} placeholder="@username" className={inputCls} />
            <p className="mt-1 text-xs text-[#b3a78d]">Label only — anyone with the link can claim it.</p>
            <label className="mt-4 block text-xs font-bold text-[#b3a78d]" htmlFor="tg-claim-note">Note to yourself (optional, stays on this phone)</label>
            <input id="tg-claim-note" autoComplete="off" maxLength={80} value={note}
              onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
              onChange={(e) => { setNote(e.target.value); setError(null); }} className={inputCls} />

            <div className="mt-4 flex items-center justify-between gap-3 text-sm">
              <span className="text-[#b3a78d]">Claim sender balance</span>
              {senderBalance !== null
                ? <span className="font-bold">{senderBalance} GRAM</span>
                : <span aria-label="unknown">—</span>}
            </div>
            {sender ? (
              <div className="mt-2 flex items-center justify-between gap-3 text-xs text-[#b3a78d]">
                <span className="min-w-0 truncate">Claim sender <span className="font-mono">{sender.slice(0, 6)}…{sender.slice(-6)}</span></span>
                <button type="button" className="min-h-11 shrink-0 font-bold text-[#e0b86a]"
                  onClick={() => {
                    const gen = ++copyGenRef.current; setCopyState("idle");
                    const pending = copyTextNow(sender); // synchronous start, inside the tap
                    void pending.then((ok) => {
                      if (copyGenRef.current !== gen) return; // a newer copy owns the clipboard
                      setFaucetCopy(ok ? "copied" : "failed"); if (ok) setDispatchCopy({});
                      if (ok) { setError(null); setNotice("Claim sender address copied. Send only what you plan to seal (link + fee + a little network) from your main TON account — extra GRAM sits in the claim sender."); } else setNotice(null);
                    });
                  }}>
                  <Copy className="mr-1 inline size-4" aria-hidden />
                  {faucetCopy === "copied" ? "Copied — send GRAM to it" : "Copy to fund it"}
                </button>
              </div>
            ) : <p className="mt-2 text-sm text-[#b3a78d]">{senderNote}</p>}
            {faucetCopy === "failed" && sender ? (
              <p className="mt-1 text-xs break-all text-[#b3a78d]">Copy failed — long-press the address above: <span className="font-mono select-all">{sender}</span></p>
            ) : null}

            {sealPaused ? <p className="mt-4 text-center text-sm font-bold text-[#e0b86a]" role="status">Sealing is paused right now. Your dispatches below can still be taken back.</p> : null}
            <div className="mt-5"><GoldButton disabled={!senderView.ctaEnabled} onClick={toReview}>{sealPaused ? "Sealing paused" : senderView.ctaLabel}</GoldButton></div>
            <p className="mt-3 text-center text-xs text-pretty text-[#b3a78d]">Anyone with the link can claim it · Real GRAM · Private DM only.</p>
          </section>
        ) : null}

        {step === "send" && tab === "request" ? (
          <section className={`${STAGE} mt-4`}>
            <Eyebrow>SolPortal Dispatch</Eyebrow>
            <h2 style={SERIF} className="mt-2 text-center text-[32px] leading-[1.1] font-normal text-balance">
              Ask for <em className="text-[#e0b86a]">GRAM</em> in public.
            </h2>
            <p className="mx-auto mt-2 max-w-72 text-center text-sm text-pretty text-[#b3a78d]">
              Post the request link anywhere. Whoever pays seals GRAM in a claim link and DMs it back to you — no address posted.
            </p>
            <div className="mt-4"><EnvelopeBand denomination={reqAmountNano ? `${formatGram(reqAmountNano)} GRAM` : "REQUEST"} collapsed={typing} /></div>

            <div className="mt-4 grid grid-cols-5 gap-2" role="group" aria-label="Request amount in GRAM">
              {TON_CLAIM_PRESETS_GRAM.map((preset) => (
                <button key={preset} type="button" aria-pressed={reqAmount === String(preset)}
                  onClick={() => { setReqAmount(String(preset)); setReqCopy("idle"); setError(null); }}
                  className={`min-h-12 rounded-xl border text-base font-bold ${reqAmount === String(preset) ? "border-[#e0b86a] bg-[linear-gradient(180deg,#f0d49a,#e0b86a)] text-[#241a08]" : "border-[#e0b86a]/40 text-[#f3ead8]"}`}>
                  {preset}
                </button>
              ))}
              <button type="button" aria-pressed={reqAmount !== "" && !TON_CLAIM_PRESETS_GRAM.some((preset) => reqAmount === String(preset))}
                onClick={() => document.getElementById("tg-request-amount")?.focus()}
                className="min-h-12 rounded-xl border border-[#e0b86a]/40 text-sm font-bold text-[#f3ead8]">
                Custom
              </button>
            </div>

            <label className="mt-4 block text-xs font-bold text-[#b3a78d]" htmlFor="tg-request-amount">Custom amount (0.1–9.95 GRAM)</label>
            <input id="tg-request-amount" inputMode="decimal" autoComplete="off" value={reqAmount}
              onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
              onChange={(e) => { setReqAmount(e.target.value); setReqCopy("idle"); setError(null); }} placeholder="1" className={inputCls} />
            <label className="mt-4 block text-xs font-bold text-[#b3a78d]" htmlFor="tg-request-handle">Your @username</label>
            <input id="tg-request-handle" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={reqHandle}
              onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
              onChange={(e) => { setReqHandle(e.target.value); setReqCopy("idle"); setError(null); }} placeholder="@username" className={inputCls} />
            <p className="mt-1 text-xs text-[#b3a78d]">Label only — double-check the spelling: they will DM the claim link to this exact name.</p>
            <label className="mt-4 block text-xs font-bold text-[#b3a78d]" htmlFor="tg-request-note">Note (optional, public — anyone with the link sees it)</label>
            <input id="tg-request-note" autoComplete="off" maxLength={80} value={reqNote}
              onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
              onChange={(e) => { setReqNote(e.target.value); setReqCopy("idle"); setError(null); }} className={inputCls} />

            {request ? (
              <p className="mt-4 text-center text-sm font-semibold" role="status">
                Request {formatGram(request.amountNano)} GRAM{request.handle ? ` · ${request.handle}` : ""} — payer seals it, you claim it.
              </p>
            ) : null}
            {reqError ? <p className="mt-3 text-center text-sm text-danger" role="alert">{reqError}</p> : null}
            <div className="mt-5">
              <GoldButton disabled={!request} onClick={() => copyRequest("post")}>
                {reqCopy === "post" ? "Copied ✓ — post it anywhere" : reqCopy === "failed" ? "Copy failed — tap again" : "Copy request post"}
              </GoldButton>
            </div>
            <div className="mt-2">
              <OutlineButton disabled={!request} onClick={() => copyRequest("link")}>
                {reqCopy === "link" ? "Link copied ✓" : "Copy link only"}
              </OutlineButton>
            </div>
            <p className="mt-3 text-center text-xs text-pretty text-[#b3a78d]">
              Request links are public and safe to post. Claim links are the opposite — private DM only, anyone with one can claim it.
            </p>
          </section>
        ) : null}

        {step === "review" && plan && reviewView ? (
          <section className={`${STAGE} mt-4`}>
            <Eyebrow>Before you sew</Eyebrow>
            <h2 style={SERIF} className="mt-2 text-center text-[32px] leading-[1.1] font-normal">
              Check it <em className="text-[#e0b86a]">once.</em>
            </h2>
            <div className="mt-4"><EnvelopeBand denomination={`${formatGram(plan.amountNano)} GRAM`} /></div>

            <p className="mt-5 text-center font-mono text-[11px] tracking-[0.32em] text-[#b3a78d] uppercase">They get</p>
            <p style={SERIF} className="mt-1 text-center text-5xl font-normal">{reviewView.theyGet}</p>
            <p className="mt-1 text-center text-sm text-[#b3a78d]">full amount — the fee rides on top, not taken out</p>

            <div aria-hidden className="mx-auto mt-4 flex max-w-64 items-center gap-2">
              <span className="size-1.5 rounded-full bg-[#e0b86a]" /><span className="h-px flex-1 bg-[#e0b86a]/50" />
              <span className="text-[8px] text-[#e0b86a]">◆</span>
              <span className="h-px flex-1 bg-[#e0b86a]/50" /><span className="size-1.5 rounded-full bg-[#e0b86a]" />
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div className="border-r border-[#e0b86a]/25 px-1">
                <dd className="text-lg font-bold">{reviewView.fee}</dd>
                <dt className="mt-0.5 font-mono text-[10px] tracking-widest text-[#b3a78d] uppercase">Fee 0.5% on top</dt>
                <p className="mt-0.5 text-[11px] text-[#b3a78d]">kept on take-back</p>
              </div>
              <div className="border-r border-[#e0b86a]/25 px-1">
                <dd className="text-lg font-bold">{reviewView.reserve}</dd>
                <dt className="mt-0.5 font-mono text-[10px] tracking-widest text-[#b3a78d] uppercase">Reserve</dt>
                <p className="mt-0.5 text-[11px] text-[#b3a78d]">pays claim-side costs</p>
              </div>
              <div className="px-1">
                <dd className="text-lg font-bold">+ network</dd>
                <dt className="mt-0.5 font-mono text-[10px] tracking-widest text-[#b3a78d] uppercase">Network fee</dt>
                <p className="mt-0.5 text-[11px] text-[#b3a78d]">charged by TON, not in total</p>
              </div>
            </dl>

            <p className="mt-5 text-center font-mono text-[11px] tracking-[0.32em] text-[#b3a78d] uppercase">You send</p>
            <p style={SERIF} className="mt-1 text-center text-[26px] text-[#e0b86a]">{reviewView.youSend}</p>
            <div className="mt-3 flex items-center justify-between text-xs text-[#b3a78d]">
              <span>Placed in the link {reviewView.placed}</span><span>cap 10 incl. reserve</span>
            </div>
            <div aria-hidden className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#e0b86a]/20">
              <div className="h-full rounded-full bg-[#e0b86a]" style={{ width: `${reviewView.placedPct}%` }} />
            </div>

            {reviewHandle ? (
              <p className="mt-4 text-center text-sm">For <strong className="text-[#e0b86a]">{reviewHandle}</strong> · label only</p>
            ) : null}
            <p className="mt-4 text-center text-sm text-pretty">
              Anyone with the link can claim it. {TG_CLAIM_SAVED_DISCLOSURE} Real GRAM — check the amount once.
            </p>
            <div className="mt-5">
              <GoldButton disabled={busy} onClick={() => void seal()}>{busy ? "Sealing… wallet approval + confirming, usually under a minute" : "Seal it"}
              </GoldButton>
            </div>
            <button type="button" disabled={busy} className="mt-2 min-h-11 w-full text-sm font-bold text-[#b3a78d] disabled:opacity-40" onClick={() => { setStep("send"); setError(null); }}>Back</button>
            <p className="text-center text-xs text-[#b3a78d]">Beta caps on · not independently audited</p>
          </section>
        ) : null}

        {step === "sealed" && sealed && sealedView ? (
          <section className={`${STAGE} mt-4`}>
            <Eyebrow>Sewn &amp; waxed</Eyebrow>
            <h2 style={SERIF} className="mt-2 text-center text-[30px] leading-[1.1] font-normal text-balance">
              {formatGram(sealed.amountNano)} GRAM <em className="text-[#e0b86a]">sealed.</em>
            </h2>
            <div className="mt-4"><EnvelopeBand denomination={sealedView.denomination} tall /></div>
            <p className="mt-3 border border-dashed border-[#e0b86a]/50 px-3 py-2 text-center font-mono text-[11px] tracking-[0.18em] text-[#e0b86a]">
              {formatGram(sealed.amountNano)} GRAM · {sealedView.stamp}
            </p>
            {sealed.handle ? (
              <>
                <p className="mt-3 text-sm">For <strong className="text-[#e0b86a]">{sealed.handle}</strong> · t.me/{sealed.handle.slice(1)}</p>
                <p className="mt-0.5 text-xs text-[#b3a78d]">Label only — check it&apos;s the right person before you paste.</p>
              </>
            ) : null}
            <ol className="mt-4 space-y-2.5 text-sm">
              <li className="flex items-center gap-3"><span className="grid size-7 shrink-0 place-items-center rounded-full bg-[#e0b86a] font-bold text-[#241a08]">1</span> Copy DM</li>
              <li className="flex items-center gap-3"><span className="grid size-7 shrink-0 place-items-center rounded-full border border-[#e0b86a]/60 font-bold text-[#e0b86a]">2</span> {sealed.handle && sealedView.redirect ? "Tap Send in Telegram private message" : sealed.handle ? `Open ${sealed.handle} chat yourself` : "Open their chat"}</li>
              <li className="flex items-center gap-3"><span className="grid size-7 shrink-0 place-items-center rounded-full border border-[#e0b86a]/60 font-bold text-[#e0b86a]">3</span> Paste in private DM only</li>
            </ol>
            <div className="mt-5">
              <GoldButton disabled={!sealedView.copyEnabled} onClick={() => {
                const gen = ++copyGenRef.current;
                const pending = copyTextNow(tgClaimDmText(sealed.amountNano, sealed.url, "mainnet")); // synchronous start, inside the tap
                void pending.then((ok) => {
                  if (ok && copyGenRef.current === gen) { setCopyState("copied"); setFaucetCopy("idle"); setDispatchCopy({}); setError(null); setNotice("Copied. Paste it in a private DM only."); }
                  else if (!ok && copyGenRef.current === gen) { setCopyState("failed"); setNotice(null); setError("Copy failed. Tap the Copy DM button again."); }
                  // A stale failure must not re-lock Send or overwrite a newer copy.
                  // ok but a newer copy owns the clipboard: stay locked, no error.
                });
              }}>{sealedView.copyLabel}</GoldButton>
            </div>
            {sealedView.redirect ? (
              <div className="mt-2">
                <OutlineButton disabled={!sealedView.sendEnabled} onClick={() => openDmChat(sealedView.redirect!)}>
                  2 · Send in Telegram private message
                </OutlineButton>
                <p className="mt-2 text-center text-xs text-pretty text-[#b3a78d]">
                  Check it&apos;s a private chat with the right person, then paste. Opens {sealed.handle} chat only — claim link stays copied, never in the link. Anyone with the link can claim it.
                </p>
              </div>
            ) : null}
            {!sealed.confirmed ? <p className="mt-2 text-center text-xs text-[#b3a78d]">Copy opens once funding confirms. Check Your Dispatches in a minute.</p> : null}
            <button type="button" onClick={() => { copyGenRef.current++; setStep("send"); setSealed(null); setCopyState("idle"); seedRef.current = null; setError(null); }}
              className="mt-3 min-h-11 w-full text-sm font-bold text-[#b3a78d]">Make another · Your dispatches ↓</button>
          </section>
        ) : null}

        {error ? <p className="mt-3 text-sm text-danger" role="alert">{error}</p> : null}
        {notice ? <p className="mt-3 text-sm text-[#e0b86a]" role="status">{notice}</p> : null}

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
              {records.map((rec) => {
                const row = tgClaimDispatchView(rec, statuses[rec.id], dispatchCopy[rec.id] ?? "idle");
                return (
                <li key={rec.id} className="py-3">
                  <p className="text-sm font-bold">{formatGram(BigInt(rec.amountNano))} {rec.network === "testnet" ? "testnet GRAM" : "GRAM"}{rec.handle ? ` · ${rec.handle}` : ""}</p>
                  <p className="mt-0.5 text-xs text-muted">{row.label} · made {new Date(rec.createdAt).toLocaleString()}{rec.note ? ` · ${rec.note}` : ""}</p>
                  {row.showCopy || row.showTakeBack ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {row.showCopy ? <GhostButton className="min-h-11 px-3 text-sm" onClick={() => copyAgain(rec)}>{row.copyLabel}</GhostButton> : null}
                    {row.showTakeBack ? <GhostButton className="min-h-11 px-3 text-sm" disabled={busy} onClick={() => void takeBack(rec)}>Take back</GhostButton> : null}
                  </div>) : null}
                </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}
