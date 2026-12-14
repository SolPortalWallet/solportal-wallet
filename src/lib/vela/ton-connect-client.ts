// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * TON Connect in the browser: the sealed session store, the official bridge, the manifest
 * call, and executing one approved transaction.
 *
 * Sessions are sealed under the master key (mainnet.ts sealTonConnectData), so they are
 * readable only while SolPortal is unlocked and the per-session secrets never sit in plain
 * storage. A locked wallet has no bridge connections at all. The bridge
 * (https://connect.ton.org/bridge, the one host added to CSP connect-src) sees ciphertext
 * and client ids only. No tracking, no analytics, nothing logged.
 *
 * Executing follows the plain-send rules: fresh state, the shared one-send lock, one
 * broadcast, never a resend. An accepted OR unknown broadcast returns the signed BoC to
 * the app (the protocol's success shape); unknown may have gone through and the sheet says
 * so. Only a clear upstream refusal, or the server's structured pre-broadcast
 * budget denial (provably not sent), is an RPC error.
 */
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import {
  TON_CONNECT_BRIDGE, TON_CONNECT_MANIFEST_CONTENT, TON_CONNECT_MANIFEST_NOT_FOUND, TON_CONNECT_MANIFEST_WIRE_MESSAGES,
  TonConnectError, isTonConnectClientId, pruneTonConnectSessions, signedValidUntil,
  validateTonConnectManifest, type TonConnectManifest, type TonConnectSession, type TonConnectTxRequest,
} from "@/lib/vela/ton-connect";
import { bytesOfB64, decryptTonConnectMessage, encryptTonConnectMessage } from "@/lib/vela/ton-connect-crypto";
import { TON_FEE_RESERVE_NANO } from "@/lib/vela/ton-send";
import { TON_NOT_SENT_MESSAGE, beginTonSend, broadcastTonBoc, checkedTonFeeNano, endTonSend, tonSendApi, type SignedTonMessage, type TonSendApi, type TonWalletState } from "@/lib/vela/ton-send-client";
import type { DecodedTonConnectMessage } from "@/lib/vela/mainnet";

export const TON_CONNECT_SESSIONS_KEY = "solportal.ton-connect.sessions.v1";
export const TON_CONNECT_SESSIONS_EVENT = "solportal:ton-connect-sessions";
/** A fee estimate above this is refused before broadcast, not guessed at (4 messages cost far less). */
export const TON_CONNECT_MAX_FEE_NANO = 100_000_000n; // 0.1 GRAM

function parseSessions(json: unknown): TonConnectSession[] {
  if (!Array.isArray(json)) return [];
  return json.filter((s): s is TonConnectSession => {
    const v = s as Partial<TonConnectSession> | null;
    if (!v || v.v !== 1 || !isTonConnectClientId(v.walletClientId) || !isTonConnectClientId(v.dAppId)) return false;
    if (typeof v.sessionSecretB64 !== "string" || bytesOfB64(v.sessionSecretB64)?.length !== 32) return false;
    if (typeof v.manifestUrl !== "string" || typeof v.solAddress !== "string" || typeof v.tonAddress !== "string") return false;
    if (v.manifestFinalUrl !== undefined && typeof v.manifestFinalUrl !== "string") return false;
    if (typeof v.nextEventId !== "number" || typeof v.createdAt !== "number" || typeof v.lastUsedAt !== "number") return false;
    try { validateTonConnectManifest(v.manifest); } catch { return false; }
    return true;
  });
}

/** Sessions for the unlocked wallet, expired ones dropped. Locked or unreadable reads as none. */
export async function loadTonConnectSessions(now = Date.now()): Promise<TonConnectSession[]> {
  try {
    const raw = localStorage.getItem(TON_CONNECT_SESSIONS_KEY);
    if (!raw) return [];
    const blob = JSON.parse(raw) as { iv?: unknown; ct?: unknown };
    if (typeof blob.iv !== "string" || typeof blob.ct !== "string") return [];
    const plain = await (await loadMainnet()).openTonConnectData({ iv: blob.iv, ct: blob.ct });
    return pruneTonConnectSessions(parseSessions(JSON.parse(plain)), now);
  } catch {
    return [];
  }
}

export async function saveTonConnectSessions(sessions: TonConnectSession[], now = Date.now()): Promise<TonConnectSession[]> {
  const kept = pruneTonConnectSessions(sessions, now);
  if (!kept.length) localStorage.removeItem(TON_CONNECT_SESSIONS_KEY);
  else localStorage.setItem(TON_CONNECT_SESSIONS_KEY, JSON.stringify(await (await loadMainnet()).sealTonConnectData(JSON.stringify(kept))));
  window.dispatchEvent(new Event(TON_CONNECT_SESSIONS_EVENT));
  return kept;
}

/* ---------------- bridge ---------------- */

/**
 * POST one encrypted protocol value. Body is standard base64 ciphertext, not JSON.
 *
 * A lost reply is not a lost transaction: launch 1443's [Mobile Browser] Send was
 * approved on the phone and Test Runner never received the answer, and the old code
 * made exactly one bridge attempt and swallowed the failure. So the REPLY (same
 * ciphertext, same id, same BoC — never a rebroadcast) is retried a bounded three
 * times on a network throw or a 5xx. A 4xx, 429 included, is never retried. A
 * duplicate delivery is harmless protocol-side: the SDK resolves a pending request
 * once and rejects an event id it has already processed.
 */
export async function postTonConnectMessage(args: {
  walletClientId: string;
  secretKey: Uint8Array;
  dAppId: string;
  value: unknown;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}): Promise<void> {
  // The bridge is the only destination, and only for two real client ids:
  // a hostile or malformed id never becomes a URL this wallet posts to.
  if (!isTonConnectClientId(args.walletClientId) || !isTonConnectClientId(args.dAppId))
    throw new Error("The TON Connect bridge didn't answer.");
  const f = args.fetch ?? fetch;
  const sleep = args.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const url = `${TON_CONNECT_BRIDGE}/message?client_id=${args.walletClientId}&to=${args.dAppId}&ttl=300`;
  const body = encryptTonConnectMessage(args.value, args.secretKey, args.dAppId);
  for (let attempt = 0; ; attempt++) {
    let retryable = false;
    try {
      const res = await f(url, { method: "POST", headers: { "content-type": "text/plain" }, body });
      if (res.ok) return;
      retryable = res.status >= 500;
    } catch { retryable = true; }
    if (!retryable || attempt >= 2) throw new Error("The TON Connect bridge didn't answer.");
    await sleep(300 * (attempt + 1));
  }
}

export const sessionSecret = (s: TonConnectSession): Uint8Array => bytesOfB64(s.sessionSecretB64)!;

export function postSessionMessage(s: TonConnectSession, value: unknown): Promise<void> {
  return postTonConnectMessage({ walletClientId: s.walletClientId, secretKey: sessionSecret(s), dAppId: s.dAppId, value });
}

/**
 * One SSE subscription per session. Heartbeats and anything that does not decrypt from
 * exactly this session's peer are ignored. Returns the close function.
 */
export function subscribeTonConnectSession(
  s: TonConnectSession,
  onMessage: (value: unknown, lastEventId: string | null) => void,
): () => void {
  const last = s.lastEventId ? `&last_event_id=${encodeURIComponent(s.lastEventId)}` : "";
  const source = new EventSource(`${TON_CONNECT_BRIDGE}/events?client_id=${s.walletClientId}${last}`);
  source.onmessage = (e) => {
    let envelope: unknown;
    try { envelope = JSON.parse(e.data as string); } catch { return; } // heartbeat
    const value = decryptTonConnectMessage(envelope, sessionSecret(s), s.dAppId);
    if (value !== null) onMessage(value, e.lastEventId || null);
  };
  return () => source.close();
}

/**
 * The dApp manifest, through SolPortal's guarded route (never a direct arbitrary fetch),
 * plus the final URL that served it. No usable final URL = no manifest: identity must
 * never fall back to the claimed URL inside the file.
 */
export async function fetchManifest(manifestUrl: string): Promise<{ manifest: TonConnectManifest; finalUrl: string }> {
  const res = await fetch("/api/ton-connect-manifest", {
    method: "POST", cache: "no-store", headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: manifestUrl }),
  });
  const j = (await res.json().catch(() => null)) as { manifest?: unknown; finalUrl?: unknown; error?: string; code?: number; wire?: unknown } | null;
  if (!res.ok || !j?.manifest) {
    const code = typeof j?.code === "number" ? j.code : 2;
    // Only a canonical protocol string may reach the bridge; anything else the
    // route (or a spoofed answer) says falls back by code, with no request detail.
    const wire = (TON_CONNECT_MANIFEST_WIRE_MESSAGES as readonly string[]).includes(j?.wire as string)
      ? (j!.wire as string)
      : code === 3 ? TON_CONNECT_MANIFEST_CONTENT : TON_CONNECT_MANIFEST_NOT_FOUND;
    throw new TonConnectError(code, j?.error ?? "That app's manifest couldn't be loaded.", wire);
  }
  let final: URL | null = null;
  try { final = typeof j.finalUrl === "string" && j.finalUrl.length <= 1024 ? new URL(j.finalUrl) : null; } catch { /* refused below */ }
  if (!final || final.protocol !== "https:" || (final.port !== "" && final.port !== "443") || final.username || final.password)
    throw new TonConnectError(2, "That app's manifest couldn't be loaded.", TON_CONNECT_MANIFEST_NOT_FOUND);
  return { manifest: validateTonConnectManifest(j.manifest), finalUrl: final.toString() };
}

/** This wallet's verified USDT jetton wallet + balance, or null when it couldn't be read. */
export async function readUsdt(tonAddress: string, api: TonSendApi = tonSendApi): Promise<{ jettonWallet: string; units: string } | null> {
  try {
    const w = (await api({ action: "usdt", address: tonAddress })) as { jettonWallet?: unknown; units?: unknown };
    return typeof w.jettonWallet === "string" && typeof w.units === "string" && /^\d+$/.test(w.units)
      ? { jettonWallet: w.jettonWallet, units: w.units } : null;
  } catch { return null; }
}

/* ---------------- executing one approved transaction ---------------- */

export type TonConnectExecuteDeps = {
  api?: TonSendApi;
  nowSeconds?: () => number;
  sleep?: (ms: number) => Promise<void>;
  sign?: (args: {
    messages: TonConnectTxRequest["messages"];
    usdtJettonWallet: string | null;
    seqno: number;
    validUntil: number;
    deploy: boolean;
  }) => Promise<SignedTonMessage>;
};

/**
 * Fresh state, balance, one signed broadcast. A throw before broadcast (or a clear
 * refusal) means nothing was sent; "unknown" means it may have landed and must never be
 * resent on this evidence. The signer re-runs the whole payload policy and caps.
 */
export async function executeTonConnectTx(
  args: { tonAddress: string; request: TonConnectTxRequest; decoded: DecodedTonConnectMessage[] },
  deps: TonConnectExecuteDeps = {},
): Promise<{ boc: string; outcome: "accepted" | "unknown" }> {
  const api = deps.api ?? tonSendApi;
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  // Approval-time expiry first, before the lock, state or balance: a request that expired
  // while the sheet was open is code 1 and never reaches the signer.
  let validUntil = signedValidUntil(args.request.validUntil, nowSeconds());
  if (!beginTonSend()) throw new TonConnectError(0, "A TON send is already in progress. Nothing was sent.");
  try {
    const total = args.decoded.reduce((n, m) => n + m.amountNano, 0n);
    const state = (await api({ action: "state", address: args.tonAddress })) as TonWalletState;
    if (state.state === "frozen") throw new TonConnectError(0, "This TON account is frozen, so it can't send.");
    const balance = BigInt(state.balanceNano);
    if (balance < total + TON_FEE_RESERVE_NANO)
      throw new TonConnectError(1, "Not enough GRAM to cover this transaction and the network fee. Nothing was sent.");
    let usdtJettonWallet: string | null = null;
    const usdtTotal = args.decoded.reduce((n, m) => n + (m.usdt?.units ?? 0n), 0n);
    if (usdtTotal > 0n) {
      const usdt = await readUsdt(args.tonAddress, api);
      if (!usdt) throw new TonConnectError(0, "Couldn't read the USDT balance. Nothing was sent.");
      if (BigInt(usdt.units) < usdtTotal) throw new TonConnectError(1, "Not enough USDT for this transaction. Nothing was sent.");
      usdtJettonWallet = usdt.jettonWallet;
    }
    // State/balance reads can take time; re-check the same expiry (never extend a null
    // request's first deadline) immediately before signing.
    validUntil = signedValidUntil(validUntil, nowSeconds());
    const sign = deps.sign ?? (async (a) => (await loadMainnet()).signTonConnect(a));
    const signed = await sign({
      messages: args.request.messages,
      usdtJettonWallet,
      seqno: state.seqno,
      validUntil,
      deploy: state.state === "uninitialized",
    });
    if (signed.from !== args.tonAddress) throw new TonConnectError(0, "Wallet mismatch. Nothing was sent.");
    // Zero-signature estimate only, fail-closed: no estimate, no broadcast.
    const feeNano = await checkedTonFeeNano(api, args.tonAddress, signed, deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))
      .catch((e: unknown) => { throw new TonConnectError(0, e instanceof Error ? e.message : "Couldn't check the TON network fee, so nothing was sent."); });
    if (feeNano > TON_CONNECT_MAX_FEE_NANO)
      throw new TonConnectError(0, "The estimated network fee is unusually high, so nothing was sent.");
    if (balance < total + feeNano)
      throw new TonConnectError(1, "Not enough GRAM to cover this transaction and the network fee. Nothing was sent.");
    // Signing and the fee estimate take time too: an expiry that passed meanwhile is
    // code 1 and the signed BoC never leaves this function.
    if (nowSeconds() >= validUntil)
      throw new TonConnectError(1, "That transaction request has expired. Ask the app for a new one.");
    const outcome = await broadcastTonBoc(api, signed.boc);
    // Provably not sent (server budget denied it before Toncenter): an RPC
    // error, never the success BoC an accepted/unknown broadcast returns.
    if (outcome === "not_sent") throw new TonConnectError(0, TON_NOT_SENT_MESSAGE);
    if (outcome === "rejected") throw new TonConnectError(0, "TON refused the message. Nothing was sent.");
    return { boc: signed.boc, outcome: outcome === "accepted" ? "accepted" : "unknown" };
  } finally {
    endTonSend();
  }
}
