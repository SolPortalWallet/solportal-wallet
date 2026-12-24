// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links mainnet sender (More > Solana Tools, mainnet only).
 * Status-gated by the server: while the feature is flag-off this page
 * plainly says not live yet and nothing can be sealed or signed. When
 * enabled, the sender seals prize + pinned payout reserve (fee 0, no
 * third leg), signs exactly that transfer from their own wallet, and
 * the server verifies the landed transaction before entries open.
 * Disclosed encrypted server-held envelope. Practice sender/page are
 * separate and unchanged.
 */
import { useCallback, useEffect, useState } from "react";
import { TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { PageBar } from "@/components/vela/more-ui";
import { MainnetUnlock } from "@/components/vela/mainnet-ui";
import { GiveawayEntryTrack, GiveawayFlameMedallion, GiveawayOddsTable } from "@/components/vela/giveaway-emblem";
import {
  GIVEAWAY_FG as FG,
  GIVEAWAY_GOLD as GOLD,
  GIVEAWAY_MUTED as MUTED,
  GIVEAWAY_SERIF,
  giveawayPlaqueStyle,
  giveawayStampedButtonStyle,
} from "@/components/vela/giveaway-emblem-style";
import { useWalletNetwork } from "@/lib/vela/network";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { formatGiveawaySol, parseGiveawayPrizeSol } from "@/lib/vela/giveaway-practice";
import { GIVEAWAY_MAINNET_RULES, giveawaySenderTotals } from "@/lib/vela/giveaway-mainnet";
import {
  GIVEAWAY_RULES_VERSION_LEGACY,
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  GIVEAWAY_WEIGHTED_HEADLINE,
  giveawayEntryWeight,
  type GiveawayRulesVersion,
} from "@/lib/vela/giveaway-odds";
import { buildGiveawayFundingTx, checkGiveawayFundingInstructions } from "@/lib/vela/giveaway-mainnet-tx";
import { pickPriorityMicroLamports } from "@/lib/vela/priority-fee";

type Status = { enabled: boolean; paused: boolean; siteKey: string | null };
type Sealed = { id: string; entryUrl: string; prizeLamports: number };
/** Pending seal persisted locally (id + signature only, never a secret) so
 * a reload after the transfer landed can resume fund-confirm. */
type PendingSeal = {
  id: string;
  entryUrl: string;
  prizeLamports: number;
  signature: string | null;
  intentExpiresAt?: number;
};
const PENDING_KEY = "sp-giveaway-pending-v1";
/** Entry links only ever point at SolPortal giveaway pages for this drop. */
function validEntryUrl(id: string, entryUrl: string): boolean {
  try {
    const url = new URL(entryUrl);
    const allowedHost =
      url.hostname === "app.solportalwallet.com" || url.hostname === "giveaway.solportalwallet.com";
    return (
      url.protocol === "https:" &&
      allowedHost &&
      !url.port &&
      !url.username &&
      !url.password &&
      url.pathname === `/giveaway/${id}` &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}
const SEALED_KEY = "sp-giveaway-live-v2";
const SEALED_KEY_V1 = "sp-giveaway-live-v1";
/** Server entry URL if it validates, else the canonical app link for this drop. */
function entryUrlFor(id: string, entryUrl: string | null | undefined): string {
  return entryUrl && validEntryUrl(id, entryUrl) ? entryUrl : `https://app.solportalwallet.com/giveaway/${id}`;
}
function parseSealed(value: unknown): Sealed | null {
  if (!value || typeof value !== "object") return null;
  const parsed = value as Sealed;
  if (typeof parsed.id !== "string" || typeof parsed.entryUrl !== "string") return null;
  if (!Number.isInteger(parsed.prizeLamports) || parsed.prizeLamports <= 0) return null;
  return validEntryUrl(parsed.id, parsed.entryUrl) ? parsed : null;
}
/** Sealed-drop links (beta concurrent cap is two live; last four kept); sealing a second must
 * never clobber the first drop's stored link. v1 stored a single drop. */
function loadSealedList(): Sealed[] {
  try {
    const raw = window.localStorage.getItem(SEALED_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const list = parsed.map(parseSealed).filter((x): x is Sealed => x !== null);
        const deduped = [...new Map(list.map((x) => [x.id, x])).values()].slice(-4);
        if (deduped.length) return deduped;
      }
    }
    const legacy = parseSealed(JSON.parse(window.localStorage.getItem(SEALED_KEY_V1) ?? "null"));
    return legacy ? [legacy] : [];
  } catch { return []; }
}
function saveSealedList(list: Sealed[]) {
  try {
    if (list.length) window.localStorage.setItem(SEALED_KEY, JSON.stringify(list.slice(-4)));
    else window.localStorage.removeItem(SEALED_KEY);
    window.localStorage.removeItem(SEALED_KEY_V1);
  } catch { /* storage-partitioned webview */ }
}
function loadPending(): PendingSeal | null {
  try {
    const raw = window.localStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingSeal;
    if (typeof parsed.id !== "string" || typeof parsed.entryUrl !== "string") return null;
    if (!Number.isInteger(parsed.prizeLamports) || parsed.prizeLamports <= 0) return null;
    return validEntryUrl(parsed.id, parsed.entryUrl) ? parsed : null;
  } catch { return null; }
}
function savePending(pending: PendingSeal | null) {
  try {
    if (pending) window.localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
    else window.localStorage.removeItem(PENDING_KEY);
  } catch { /* storage-partitioned webview: server state still holds */ }
}

async function postJson(path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: response.status, body: parsed ?? {} };
}

const FUND_RETRYABLE = new Set(["tx-not-confirmed", "rate-limited", "unavailable", "giveaway-unavailable"]);

/**
 * Poll fund-confirm until entries open or the rescue deadline passes.
 * Finalized confirmation can lag the send by far more than a few seconds,
 * so this runs to intent expiry plus a rescue grace window with backoff
 * that stays under the server fund rate limit (20/min per IP). Retryable
 * errors and network drops keep polling; anything else surfaces at once.
 */
async function pollFundUntilOpen(args: {
  id: string;
  signature: string;
  intentExpiresAt?: number;
  isCancelled?: () => boolean;
}): Promise<{ ok: true; entryUrl: string | null } | { ok: false; error: string }> {
  const deadline = (args.intentExpiresAt ?? Date.now() + 15 * 60_000) + 10 * 60_000;
  let delayMs = 3_000;
  let lastError = "tx-not-confirmed";
  for (;;) {
    if (args.isCancelled?.()) return { ok: false, error: "cancelled" };
    const fund = await postJson(`/api/giveaway/${encodeURIComponent(args.id)}/fund`, {
      signature: args.signature,
    }).catch(() => null);
    if (fund?.status === 200) {
      return { ok: true, entryUrl: typeof fund.body.entryUrl === "string" ? fund.body.entryUrl : null };
    }
    lastError = fund ? String(fund.body.error ?? "unavailable") : "unavailable";
    if (!FUND_RETRYABLE.has(lastError)) return { ok: false, error: lastError };
    if (Date.now() + delayMs > deadline) return { ok: false, error: lastError };
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    delayMs = Math.min(delayMs * 1.6, 15_000);
  }
}

function fundErrorText(error: string): string {
  if (error === "tx-mismatch") return "The landed transfer does not match this seal exactly, so entries stay closed. Do not seal again.";
  if (error === "intent-closed") return "This seal closed before entries could open. The prize stays sealed and shown on the entry page. Do not seal again.";
  if (error === "already-funded" || error === "signature-reused") return "This seal was already funded by another transfer. Do not seal again.";
  return `Entries could not be opened yet (${error}). Your transfer is recorded — reopen this page shortly. Do not seal again.`;
}

export default function GiveawayMainnetSenderPage() {
  const { vault, keypair, ready } = useWalletNetwork();
  const [status, setStatus] = useState<Status | null>(null);
  const [prizeText, setPrizeText] = useState("0.001");
  const [reviewed, setReviewed] = useState(false);
  const [pending, setPending] = useState<PendingSeal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const [dropState, setDropState] = useState<string | null>(null);
  const [sealedList, setSealedList] = useState<Sealed[]>([]);
  const [activeSealedId, setActiveSealedId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const sealed = sealedList.find((x) => x.id === activeSealedId) ?? sealedList[sealedList.length - 1] ?? null;
  const upsertSealed = useCallback((next: Sealed) => {
    setSealedList((prev) => {
      const list = [...prev.filter((x) => x.id !== next.id), next].slice(-4);
      saveSealedList(list);
      return list;
    });
    setActiveSealedId(next.id);
    setShowForm(false);
    setCount(null);
    setDropState(null);
    setCopied(false);
    setCopyFailed(false);
    setSealedRulesVersion(GIVEAWAY_RULES_VERSION_LEGACY);
  }, []);
  const removeSealed = useCallback((id: string) => {
    setSealedList((prev) => {
      const list = prev.filter((x) => x.id !== id);
      saveSealedList(list);
      return list;
    });
    setActiveSealedId(null);
    setCount(null);
    setDropState(null);
    setCopied(false);
    setCopyFailed(false);
  }, []);
  const [resumeError, setResumeError] = useState<string | null>(null);
  // Sealed drop's rules version from the counter snapshot. Defaults to
  // legacy so Post-on-X copy can never claim weighted odds for an old
  // drop before the server has named its version.
  const [sealedRulesVersion, setSealedRulesVersion] =
    useState<GiveawayRulesVersion>(GIVEAWAY_RULES_VERSION_LEGACY);

  const prizeLamports = parseGiveawayPrizeSol(prizeText);
  const totals = prizeLamports !== null ? giveawaySenderTotals(prizeLamports) : null;
  const sender = keypair?.publicKey.toBase58() ?? null;

  useEffect(() => {
    let cancelled = false;
    fetch("/api/giveaway/status", { headers: { accept: "application/json" } })
      .then((r) => r.json())
      .then((body: Status) => {
        if (!cancelled) setStatus(body);
      })
      .catch(() => {
        if (!cancelled) setStatus({ enabled: false, paused: false, siteKey: null });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const storedSealed = loadSealedList();
    if (storedSealed.length) {
      setSealedList(storedSealed);
      setActiveSealedId(storedSealed[storedSealed.length - 1].id);
    }
    const stored = loadPending();
    if (!stored) return;
    // Unsigned intent past expiry: nothing was taken, clear the trap.
    if (!stored.signature && stored.intentExpiresAt && Date.now() > stored.intentExpiresAt) {
      savePending(null);
      return;
    }
    setPending(stored);
    const storedSignature = stored.signature;
    if (!storedSignature) return;
    let cancelled = false;
    void (async () => {
      const result = await pollFundUntilOpen({
        id: stored.id,
        signature: storedSignature,
        intentExpiresAt: stored.intentExpiresAt,
        isCancelled: () => cancelled,
      });
      if (cancelled) return;
      if (result.ok) {
        savePending(null);
        setPending(null);
        upsertSealed({ id: stored.id, entryUrl: entryUrlFor(stored.id, result.entryUrl ?? stored.entryUrl), prizeLamports: stored.prizeLamports });
      } else if (result.error !== "cancelled") {
        setResumeError(fundErrorText(result.error));
      }
    })();
    return () => { cancelled = true; };
  }, [upsertSealed]);

  useEffect(() => {
    if (!sealed) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const response = await fetch(`/api/giveaway/${encodeURIComponent(sealed.id)}/counter`, {
          headers: { accept: "application/json" },
        });
        const body = (await response.json().catch(() => null)) as {
          snapshot?: { count?: number; state?: string; rulesVersion?: number };
        } | null;
        if (cancelled) return;
        const nextCount = body?.snapshot?.count;
        if (typeof nextCount === "number" && Number.isInteger(nextCount) && nextCount >= 0 && nextCount <= 50) {
          setCount(nextCount);
        }
        if (typeof body?.snapshot?.state === "string") setDropState(body.snapshot.state);
        if (body?.snapshot?.rulesVersion === GIVEAWAY_RULES_VERSION_WEIGHTED) {
          setSealedRulesVersion(GIVEAWAY_RULES_VERSION_WEIGHTED);
        } else if (body?.snapshot?.rulesVersion === GIVEAWAY_RULES_VERSION_LEGACY) {
          setSealedRulesVersion(GIVEAWAY_RULES_VERSION_LEGACY);
        }
      } catch {
        /* counter is display only */
      }
    };
    void tick();
    const timer = setInterval(tick, 5_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sealed]);

  const seal = useCallback(async () => {
    if (!sender || prizeLamports === null || busy) return;
    setBusy(true);
    setError(null);
    let signed = false;
    try {
      const intent = await postJson("/api/giveaway/intent", {
        sender,
        prizeSol: prizeText.trim(),
      });
      if (intent.status !== 201) {
        throw new Error(
          intent.body.error === "too-many-drops"
            ? "Two giveaways are already running. Only two run at a time in this beta."
            : intent.body.error === "above-max-usd"
              ? "That prize is over the $25 beta limit at the current SOL price."
              : "The seal could not be created. Nothing was signed or sent.",
        );
      }
      const pendingSeal: PendingSeal = {
        id: String(intent.body.id),
        entryUrl: String(intent.body.entryUrl ?? ""),
        prizeLamports: Number(prizeLamports),
        signature: null,
        intentExpiresAt: typeof intent.body.intentExpiresAt === "number" ? intent.body.intentExpiresAt : undefined,
      };
      savePending(pendingSeal);
      setPending(pendingSeal);
      const plan = {
        sender,
        envelope: String(intent.body.envelope),
        transferLamports: Number(intent.body.transferLamports),
      };
      if (plan.transferLamports !== Number(giveawaySenderTotals(prizeLamports).transferLamports)) {
        throw new Error("Seal total does not match the review. Nothing was signed or sent.");
      }
      const m = await loadMainnet();
      const conn = m.mainnetConnection();
      const units = 12_000;
      const priority = {
        units,
        microLamports: pickPriorityMicroLamports(await m.recentPriorityFees([sender, plan.envelope]), units),
      };
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const tx = buildGiveawayFundingTx(plan, priority, blockhash, lastValidBlockHeight);
      checkGiveawayFundingInstructions(tx.instructions, plan);
      const sim = await conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), {
        sigVerify: false,
        commitment: "confirmed",
      });
      if (sim.value.err) {
        throw new Error("Simulation failed — check your SOL balance covers the total plus network fee. Nothing was sent.");
      }
      const vtx = new VersionedTransaction(tx.compileMessage());
      const signature = await m.signAndSendVersioned(vtx, lastValidBlockHeight, (v) =>
        checkGiveawayFundingInstructions(TransactionMessage.decompile(v.message).instructions, plan),
      );
      signed = true;
      savePending({ ...pendingSeal, signature });
      setPending({ ...pendingSeal, signature });
      // Server verifies the landed transaction before entries open.
      // Poll to intent expiry + rescue grace: finalized lag outran the
      // old 16-second window and stranded a funded drop unopened.
      const result = await pollFundUntilOpen({
        id: String(intent.body.id),
        signature,
        intentExpiresAt: pendingSeal.intentExpiresAt,
      });
      if (!result.ok) {
        throw new Error(fundErrorText(result.error));
      }
      const entryUrl = entryUrlFor(String(intent.body.id), result.entryUrl ?? String(intent.body.entryUrl ?? ""));
      savePending(null);
      setPending(null);
      upsertSealed({ id: String(intent.body.id), entryUrl, prizeLamports: Number(prizeLamports) });
    } catch (e) {
      // Failure before signing: nothing landed, release the pending panel.
      if (!signed) {
        savePending(null);
        setPending(null);
      }
      setError(await mainnetErrText(e));
    } finally {
      setBusy(false);
    }
  }, [sender, prizeLamports, prizeText, busy, upsertSealed]);

  const showingSealed = Boolean(sealed && !showForm);
  const live = Boolean(showingSealed && status?.enabled && !status.paused && dropState === "open");
  const sealedDisplayUrl = sealed
    ? `${entryUrlFor(sealed.id, sealed.entryUrl).split("/")[2]}/giveaway/…${sealed.id.slice(-6)}`
    : "";

  return (
    <div>
      <PageBar title="Giveaway Links" />
      <div className="px-5 pt-4 pb-8">
        <section
          style={{
            ...giveawayPlaqueStyle,
            color: FG,
            ...(showingSealed
              ? {
                  background:
                    "repeating-radial-gradient(circle at 50% 118px, rgba(224,184,106,0.13) 0 1px, transparent 1px 34px), radial-gradient(circle at 50% 118px, rgba(224,184,106,0.16), rgba(0,0,0,0.42) 62%)",
                }
              : null),
          }}
          aria-label="Mainnet giveaway sender"
        >
          <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
            {showingSealed ? (
              <img
                src="/more-art/giveaway.svg"
                alt=""
                aria-hidden
                draggable={false}
                width={132}
                height={132}
                style={{
                  width: 132,
                  height: 132,
                  borderRadius: "50%",
                  border: `2px solid ${GOLD}`,
                  boxShadow: "0 0 0 5px rgba(0,0,0,0.55), 0 0 0 6px rgba(224,184,106,0.45), 0 18px 44px rgba(0,0,0,0.6)",
                  objectFit: "cover",
                  display: "block",
                }}
              />
            ) : (
              <GiveawayFlameMedallion size={104} />
            )}
          </div>
          {showingSealed ? null : (
            <p style={{ color: GOLD, letterSpacing: 3, fontWeight: 800, margin: "0 0 6px", fontSize: 12, textAlign: "center" }}>
              SENDER · CREATE
            </p>
          )}
          <h2 style={{ ...GIVEAWAY_SERIF, fontSize: 34, lineHeight: 1.05, margin: "0 0 8px", textAlign: "center", fontWeight: 600 }}>
            {live ? "Your giveaway is live" : showingSealed ? "Your giveaway" : "Seal a giveaway"}
          </h2>
          {showingSealed && sealedList.length > 1 ? (
            <div style={{ display: "flex", gap: 8, justifyContent: "center", marginBottom: 14, flexWrap: "wrap" }} aria-label="Your giveaways">
              {sealedList.map((drop) => (
                <button
                  key={drop.id}
                  type="button"
                  aria-pressed={sealed?.id === drop.id}
                  onClick={() => {
                    setActiveSealedId(drop.id);
                    setCount(null);
                    setDropState(null);
                    setCopied(false);
                    setCopyFailed(false);
                    setSealedRulesVersion(GIVEAWAY_RULES_VERSION_LEGACY);
                  }}
                  style={{
                    minHeight: 44, borderRadius: 999, padding: "0 16px", cursor: "pointer",
                    border: `1px solid ${GOLD}`, fontWeight: 800,
                    background: sealed?.id === drop.id ? GOLD : "rgba(0,0,0,0.35)",
                    color: sealed?.id === drop.id ? "#1a1206" : GOLD,
                  }}
                >
                  {formatGiveawaySol(BigInt(drop.prizeLamports))} SOL · …{drop.id.slice(-6)}
                </button>
              ))}
            </div>
          ) : null}

          {status === null ? (
            <p style={{ color: MUTED, textAlign: "center", lineHeight: 1.5 }}>Checking giveaway status…</p>
          ) : !status.enabled ? (
            <>
              <p style={{ color: FG, lineHeight: 1.5, textAlign: "center", fontWeight: 700 }}>
                Mainnet giveaways are not live yet.
              </p>
              <p style={{ color: MUTED, lineHeight: 1.5, textAlign: "center" }}>
                Nothing can be sealed or signed here yet. Practice mode has the full preview with practice funds.
                SolPortal fee: 0 — no fee.
              </p>
              {sealed ? (
                <button
                  type="button"
                  style={giveawayStampedButtonStyle(false)}
                  onClick={() => {
                    if (sealed) removeSealed(sealed.id);
                  }}
                >
                  Done — seal another
                </button>
              ) : null}
            </>
          ) : showingSealed && dropState === null ? (
            <>
              <p style={{ color: MUTED, textAlign: "center", lineHeight: 1.5 }}>Checking your giveaway…</p>
              <button
                type="button"
                style={giveawayStampedButtonStyle(false)}
                onClick={() => {
                  if (sealed) removeSealed(sealed.id);
                }}
              >
                Done — seal another
              </button>
            </>
          ) : showingSealed && sealed && !live ? (
            <>
              <p style={{ color: FG, lineHeight: 1.5, textAlign: "center", fontWeight: 700 }}>
                This giveaway is no longer open for entries.
              </p>
              <p style={{ color: MUTED, lineHeight: 1.5, textAlign: "center" }}>
                {count !== null ? `Entries: ${count} / 50. ` : ""}The entry page shows the final state.
              </p>
              <button
                type="button"
                style={giveawayStampedButtonStyle(false)}
                onClick={() => {
                  if (sealed) removeSealed(sealed.id);
                }}
              >
                Done — seal another
              </button>
            </>
          ) : showingSealed && sealed ? (
            <>
              <p style={{ color: GOLD, lineHeight: 1.5, textAlign: "center", fontWeight: 800, margin: "0 0 16px" }}>
                {formatGiveawaySol(BigInt(sealed.prizeLamports))} SOL sealed · fee 0
              </p>
              <div
                aria-label={count !== null ? `Entries ${count} of 50` : "Entries loading"}
                style={{
                  border: "1px solid rgba(224,184,106,0.4)",
                  borderRadius: 14,
                  background: "rgba(0,0,0,0.35)",
                  padding: "12px 14px",
                  marginBottom: 12,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 10 }}>
                  <span style={{ color: MUTED, letterSpacing: 2, fontWeight: 800, fontSize: 12 }}>ENTRIES</span>
                  <span style={{ color: FG, fontWeight: 900, fontSize: 18 }}>
                    {count !== null ? count : "—"} / 50
                  </span>
                </div>
                <div aria-hidden="true" style={{ display: "flex", gap: 3 }}>
                  {Array.from({ length: 50 }, (_, i) => {
                    const spot = i + 1;
                    const entered = count !== null && spot <= count;
                    return (
                      <span
                        key={spot}
                        style={{
                          flex: 1,
                          height: 6,
                          borderRadius: 3,
                          background: entered
                            ? FG
                            : sealedRulesVersion === GIVEAWAY_RULES_VERSION_WEIGHTED
                              ? `rgba(224,184,106,${(0.16 + 0.72 * (giveawayEntryWeight(spot) / 35)).toFixed(2)})`
                              : spot >= 30
                                ? "rgba(224,184,106,0.85)"
                                : "rgba(224,184,106,0.28)",
                        }}
                      />
                    );
                  })}
                </div>
              </div>
              <p
                title={sealed.entryUrl}
                style={{
                  overflowWrap: "anywhere",
                  border: "1px solid rgba(224,184,106,0.4)",
                  borderRadius: 14,
                  background: "rgba(0,0,0,0.35)",
                  padding: "12px 14px",
                  textAlign: "center",
                  fontWeight: 700,
                  margin: "0 0 14px",
                }}
              >
                {sealedDisplayUrl}
              </p>
              <a
                href={`https://x.com/intent/post?${new URLSearchParams({
                  text:
                    sealedRulesVersion === GIVEAWAY_RULES_VERSION_WEIGHTED
                      ? `50 entries. One sealed spot. ${GIVEAWAY_WEIGHTED_HEADLINE} Free entry, fee 0, winner gets the full prize.`
                      : "50 entries. One sealed spot 30–50. Free entry, fee 0, winner gets the full prize.",
                  url: sealed.entryUrl,
                }).toString()}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  ...giveawayStampedButtonStyle(false),
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 10,
                  textDecoration: "none",
                }}
              >
                <span aria-hidden="true" style={{ fontWeight: 900 }}>𝕏</span> Post on X
              </a>
              <p style={{ color: MUTED, fontSize: 13, lineHeight: 1.5, textAlign: "center", margin: "8px 0 12px" }}>
                Opens X with your link ready — you tap Post.
              </p>
              <button
                type="button"
                style={{
                  width: "100%",
                  minHeight: 56,
                  borderRadius: 16,
                  border: `1px solid ${GOLD}`,
                  background: "rgba(0,0,0,0.35)",
                  color: GOLD,
                  fontSize: 18,
                  fontWeight: 900,
                  cursor: "pointer",
                  boxSizing: "border-box",
                }}
                onClick={() => {
                  if (!navigator.clipboard?.writeText) {
                    setCopied(false);
                    setCopyFailed(true);
                    return;
                  }
                  void navigator.clipboard.writeText(sealed.entryUrl)
                    .then(() => { setCopied(true); setCopyFailed(false); })
                    .catch(() => { setCopied(false); setCopyFailed(true); });
                }}
              >
                {copied ? "Link copied" : "Copy entry link"}
              </button>
              {copyFailed ? (
                <p style={{ color: MUTED, lineHeight: 1.5, textAlign: "center", overflowWrap: "anywhere", userSelect: "all" }}>
                  Copy did not work — press and hold to copy: {sealed.entryUrl}
                </p>
              ) : null}
              <button
                type="button"
                style={{
                  width: "100%",
                  minHeight: 48,
                  marginTop: 6,
                  border: "none",
                  background: "transparent",
                  color: MUTED,
                  fontSize: 16,
                  fontWeight: 800,
                  cursor: "pointer",
                }}
                onClick={() => {
                  if (sealedList.length < 2) {
                    setShowForm(true);
                    setReviewed(false);
                    setError(null);
                  } else if (sealed) removeSealed(sealed.id);
                }}
              >
                {sealedList.length < 2 ? "Seal another giveaway" : "Done — seal another"}
              </button>
            </>
          ) : (
            <>
              {showForm && sealedList.length ? (
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  style={{ width: "100%", minHeight: 48, marginBottom: 10, border: "none", background: "transparent", color: GOLD, fontSize: 16, fontWeight: 800, cursor: "pointer" }}
                >
                  ← Back to your giveaway
                </button>
              ) : null}
              <p style={{ color: FG, lineHeight: 1.5, margin: "0 0 2px", textAlign: "center", fontWeight: 700 }}>
                Real SOL, mainnet beta. Fee 0.
              </p>
              <p style={{ color: MUTED, lineHeight: 1.5, margin: "0 0 18px", textAlign: "center" }}>
                The prize sits in a sealed envelope until one secret spot opens it. {GIVEAWAY_WEIGHTED_HEADLINE}
              </p>
              {pending ? (
                <p role="alert" style={{ color: "#ffcf87", textAlign: "center", lineHeight: 1.5 }}>
                  {pending.signature
                    ? "A seal transfer already landed. Finishing opening entries — do not seal again."
                    : "A seal was started on this device. Do not seal again until it expires (15 minutes) or entries open."}
                </p>
              ) : null}
              {pending ? (
                <>
                  <p style={{ color: MUTED, textAlign: "center", lineHeight: 1.5 }}>
                    {pending.signature
                      ? "Your transfer landed and is recorded. This page keeps checking until entries open — keep it open, or reopen it any time on this device."
                      : "A seal was started on this device. If you already signed, reopen this page on this device so entries can finish opening."}
                  </p>
                  {resumeError ? (
                    <p role="alert" style={{ color: "#ff9d8a", textAlign: "center", lineHeight: 1.5 }}>{resumeError}</p>
                  ) : null}
                  {error ? (
                    <p role="alert" style={{ color: "#ff9d8a", textAlign: "center", lineHeight: 1.5 }}>{error}</p>
                  ) : null}
                  <p style={{ color: MUTED, textAlign: "center", lineHeight: 1.5, marginBottom: 8 }}>
                    Your entry link (share it once entries open):
                  </p>
                  <p
                    style={{
                      overflowWrap: "anywhere",
                      border: "1px solid rgba(224,184,106,0.4)",
                      borderRadius: 14,
                      background: "rgba(0,0,0,0.35)",
                      padding: "10px 14px",
                      textAlign: "center",
                      fontWeight: 700,
                    }}
                  >
                    {pending.entryUrl}
                  </p>
                  <button
                    type="button"
                    style={giveawayStampedButtonStyle(false)}
                    onClick={() => {
                      void navigator.clipboard?.writeText(pending.entryUrl).then(() => setCopied(true)).catch(() => setCopied(false));
                    }}
                  >
                    {copied ? "Link copied" : "Copy entry link"}
                  </button>
                </>
              ) : status.paused ? (
                <p role="alert" style={{ color: "#ff9d8a", textAlign: "center", lineHeight: 1.5 }}>
                  New giveaways are paused right now. Nothing can be sealed.
                </p>
              ) : !ready ? (
                <p style={{ color: MUTED, textAlign: "center" }}>Loading wallet…</p>
              ) : !vault ? (
                <p style={{ color: MUTED, textAlign: "center", lineHeight: 1.5 }}>
                  Create or import your Mainnet Wallet first, then seal from here.
                </p>
              ) : !sender ? (
                <MainnetUnlock purpose="seal a giveaway" />
              ) : (
                <>
                  <label htmlFor="giveaway-mainnet-prize" style={{ display: "block", fontWeight: 800, marginBottom: 8, color: GOLD, letterSpacing: 2, fontSize: 12 }}>
                    PRIZE AMOUNT (SOL)
                  </label>
                  <div style={{ position: "relative", marginBottom: 8 }}>
                    <input
                      id="giveaway-mainnet-prize"
                      value={prizeText}
                      onChange={(event) => {
                        setPrizeText(event.target.value);
                        setReviewed(false);
                      }}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0.001"
                      style={{
                        width: "100%", minHeight: 60, borderRadius: 14,
                        border: "1px solid rgba(224,184,106,0.65)", background: "rgba(0,0,0,0.55)",
                        color: FG, padding: "0 64px 0 16px", fontSize: 26, fontWeight: 800, boxSizing: "border-box",
                      }}
                    />
                    <span aria-hidden="true" style={{ position: "absolute", right: 16, top: "50%", transform: "translateY(-50%)", color: GOLD, fontWeight: 800 }}>
                      SOL
                    </span>
                  </div>
                  <p style={{ color: MUTED, textAlign: "center", margin: "0 0 16px", fontSize: 14 }}>0.001 – 0.1 SOL · max $25</p>
                  {totals === null ? (
                    <p role="alert" style={{ color: "#ff9d8a", textAlign: "center", lineHeight: 1.45 }}>
                      Enter 0.001 to 0.1 SOL.
                    </p>
                  ) : (
                    <div
                      aria-label={`Prize ${formatGiveawaySol(totals.prizeLamports)} SOL, SolPortal fee 0`}
                      style={{ border: "1px solid rgba(224,184,106,0.4)", borderRadius: 14, background: "rgba(0,0,0,0.35)", padding: "6px 14px", marginBottom: 16 }}
                    >
                      {[
                        ["Prize", `${formatGiveawaySol(totals.prizeLamports)} SOL`],
                        ["Payout network reserve", `${formatGiveawaySol(totals.reserveLamports)} SOL`],
                        ["You transfer", `${formatGiveawaySol(totals.transferLamports)} SOL`],
                        ["SolPortal fee", "0 — no fee"],
                        ["Winner gets", "Full prize · pays $0"],
                        ["Network fee", "Paid by your wallet, on top"],
                        ["Opens by", "Entry 50 · one sealed spot"],
                        ["Claim window", "48 hours"],
                        ["After entry 1", "No cancel, no take-back"],
                      ].map(([label, value], i, all) => (
                        <div
                          key={label}
                          style={{
                            display: "flex", justifyContent: "space-between", gap: 16, padding: "8px 0",
                            borderBottom: i < all.length - 1 ? "1px solid rgba(224,184,106,0.16)" : "none", lineHeight: 1.4,
                          }}
                        >
                          <span style={{ color: MUTED }}>{label}</span>
                          <span style={{ color: FG, fontWeight: 700, textAlign: "right" }}>{value}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div style={{ marginBottom: 18 }}>
                    <GiveawayEntryTrack />
                    <div style={{ marginTop: 16 }}>
                      <GiveawayOddsTable />
                    </div>
                    <p style={{ color: MUTED, lineHeight: 1.5, margin: "12px 0 0", fontSize: 14 }}>
                      50 entries · one secret spot, locked before entry 1 · entry is free.
                    </p>
                  </div>
                  {!reviewed ? (
                    <button
                      type="button"
                      disabled={totals === null}
                      onClick={() => setReviewed(true)}
                      style={giveawayStampedButtonStyle(totals === null)}
                    >
                      Review seal
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={busy || totals === null}
                        onClick={() => void seal()}
                        style={giveawayStampedButtonStyle(busy || totals === null)}
                      >
                        {busy ? "Sealing…" : `Seal ${totals ? formatGiveawaySol(totals.transferLamports) : ""} SOL`}
                      </button>
                      <p style={{ color: MUTED, fontSize: 13, lineHeight: 1.5, textAlign: "center" }}>
                        Sign within 15 minutes or the seal expires and nothing is taken.
                      </p>
                    </>
                  )}
                  {error ? (
                    <p role="alert" style={{ color: "#ff9d8a", lineHeight: 1.5, textAlign: "center" }}>{error}</p>
                  ) : null}
                </>
              )}
            </>
          )}
        </section>

        {live ? (
          <section
            aria-label="Giveaway summary"
            style={{
              marginTop: 16, borderRadius: 18, border: "1px solid rgba(224,184,106,0.4)",
              background: "rgba(0,0,0,0.35)", padding: "16px 16px",
            }}
          >
            <p style={{ color: FG, lineHeight: 1.55, margin: 0, fontWeight: 700 }}>
              {sealedRulesVersion === GIVEAWAY_RULES_VERSION_WEIGHTED
                ? `One sealed spot · ${GIVEAWAY_WEIGHTED_HEADLINE} Winner gets the full prize`
                : "One sealed spot 30–50 · entries 1–29 cannot win · winner gets the full prize"}
            </p>
            <p style={{ color: MUTED, lineHeight: 1.55, margin: "8px 0 0", fontSize: 14 }}>
              18+ US invited · winner claim window 48 hours · no take-back after entry 1.
            </p>
          </section>
        ) : null}

        {!live ? (
        <section
          aria-label="Giveaway rules"
          style={{
            marginTop: 16, borderRadius: 18, border: "1px solid rgba(224,184,106,0.4)",
            background: "rgba(0,0,0,0.35)", padding: "16px 16px",
          }}
        >
          <p style={{ color: GOLD, letterSpacing: 3, fontWeight: 800, margin: "0 0 6px", fontSize: 12 }}>RULES · ODDS</p>
          <h3 style={{ ...GIVEAWAY_SERIF, fontSize: 24, margin: "0 0 10px", color: FG }}>Read before you seal</h3>
          <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
            {GIVEAWAY_MAINNET_RULES.map((rule) => (
              <li key={rule} style={{ display: "flex", gap: 8, color: MUTED, lineHeight: 1.55, marginBottom: 6, fontSize: 14 }}>
                <span aria-hidden="true" style={{ color: GOLD }}>◆</span>
                <span>{rule}</span>
              </li>
            ))}
          </ul>
        </section>
        ) : null}
      </div>
    </div>
  );
}
