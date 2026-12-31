// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * Solomon Pass Bronze wiring — server handler (gated off by default).
 *
 * One POST endpoint, five actions:
 * - status: badge read for Home. Boolean only; record details never leave
 *   the server.
 * - claim: earn Bronze from a finalized mainnet reclaim/swap. The client
 *   sends only wallet + transaction signature + kind + a wallet-signed
 *   intent. The server fetches the finalized transaction itself, runs the
 *   PR #481 earn verifier (exact fee leg to the pinned fee wallet, floors,
 *   sole signer), and only then constructs VerifiedEarnProof. Client
 *   fields are a request, never proof.
 * - reserve / commit / release: the month's one free reclaim transaction.
 *   Wallet-signed; badge existence is checked atomically inside the
 *   Bronze store. Commit additionally requires the server to verify the
 *   landed fee-free reclaim transaction before the slot is settled.
 *
 * Gate: unless SOLOMON_PASS_BRONZE_BADGE is exactly "1", every action
 * returns gated_off before any RPC or Redis spend. Shipping this code
 * enables nothing; turning the flag on is a separate Joe decision.
 *
 * Earn also fails closed unless SOLOMON_PASS_BRONZE_EARN_NOT_BEFORE_SEC
 * is set (season-start bound; retroactive-vs-season is Joe's enablement
 * decision) and unless the configured fee wallet / Incinerator fee bps
 * still match the verifier pins exactly.
 *
 * Fail closed always means no badge / normal fee. A reclaim is never
 * blocked by this endpoint.
 */

import { isFirstPartyBrowserRequest, limitPerIp } from "@/lib/api-guard.server";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { feeWalletAddress } from "@/lib/vela/fee-wallet";
import { fetchJupiterPrices, heliusRpc } from "@/lib/vela/helius.server";
import { incineratorFeeBps } from "@/lib/vela/incinerator";
import { findAssociatedTokenAddress } from "@/lib/vela/pda";
import {
  bronzeAllowanceMessage,
  bronzeClaimMessage,
  CLAIM_INTENT_TTL_MS,
  BRONZE_CLOCK_SKEW_MS,
  isCanonicalPubkey,
  isCanonicalSignature,
  MAX_FEE_WAIVED_LAMPORTS,
  validateAllowanceRequest,
  type BronzeAllowanceRequest,
  type VerifiedEarnProof,
} from "@/lib/vela/solomon-pass-bronze";
import {
  getBronzeBadgeStore,
  verifyBronzeSignature,
  type BronzeBadgeStore,
} from "@/lib/vela/solomon-pass-bronze.server";
import {
  EARN_FEE_WALLET,
  EARN_RECLAIM_FEE_BPS,
  EARN_TOKEN_2022_PROGRAM,
  EARN_TOKEN_PROGRAM,
  verifyEarnTx,
} from "@/lib/vela/solomon-pass-earn";

export const BRONZE_WIRING_MAX_BODY_BYTES = 8 * 1024;
export const BRONZE_EARN_NOT_BEFORE_ENV = "SOLOMON_PASS_BRONZE_EARN_NOT_BEFORE_SEC";

const WSOL_MINT = "So11111111111111111111111111111111111111112";
const TREASURY_MINTS = [
  WSOL_MINT,
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
] as const;
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";

export type BronzeWiringDeps = {
  env?: NodeJS.Dict<string>;
  store?: BronzeBadgeStore;
  now?: () => number;
  /** Fetch one finalized jsonParsed getTransaction result (unwrapped). */
  fetchTx?: (signature: string) => Promise<unknown | null>;
  /** Micro-USD per SOL for valuing a stablecoin swap side; null = refuse. */
  solUsdPriceMicro?: () => Promise<bigint | null>;
  feeWallet?: string;
  incineratorFeeBps?: number;
  pinnedFeeAccounts?: readonly string[];
  /** Bounded finalized-fetch retry delays (attempt count = length). */
  fetchTxRetryDelaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  /** Tests only: skip first-party + per-IP guards (never set in routes). */
  skipGuards?: boolean;
};

function json(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function unwrapRpc(value: unknown): unknown {
  if (value && typeof value === "object" && "result" in value) {
    return (value as { result?: unknown }).result ?? null;
  }
  return value ?? null;
}

async function defaultFetchTx(signature: string): Promise<unknown | null> {
  try {
    const rpc = await heliusRpc("getTransaction", [
      signature,
      { commitment: "finalized", encoding: "jsonParsed", maxSupportedTransactionVersion: 0 },
    ]);
    return unwrapRpc(rpc);
  } catch {
    return null;
  }
}

export const BRONZE_FETCH_TX_RETRY_DELAYS_MS = [0, 750, 1_500, 3_000] as const;

/**
 * Bounded finalized-fetch retry. A just-landed transaction can be
 * confirmed client-side before a finalized getTransaction sees it;
 * one-shot fetch silently lost earn/commit settles. Retry only the
 * not-yet-visible (null) outcome, never a definitive transaction.
 */
async function fetchTxWithRetry(
  fetchTx: (signature: string) => Promise<unknown | null>,
  signature: string,
  deps: BronzeWiringDeps,
): Promise<unknown | null> {
  const delays = deps.fetchTxRetryDelaysMs ?? BRONZE_FETCH_TX_RETRY_DELAYS_MS;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let result: unknown | null = null;
  for (const delay of delays) {
    if (delay > 0) await sleep(delay);
    result = await fetchTx(signature);
    if (result) return result;
  }
  return result;
}

async function defaultSolUsdPriceMicro(): Promise<bigint | null> {
  try {
    const quotes = await fetchJupiterPrices([WSOL_MINT]);
    const sol = quotes.find((q) => q.mint === WSOL_MINT);
    if (!sol || !(sol.priceUsd > 0) || !Number.isFinite(sol.priceUsd)) return null;
    return BigInt(Math.round(sol.priceUsd * 1_000_000));
  } catch {
    return null;
  }
}

type Rec = Record<string, unknown>;
const asRec = (v: unknown): Rec | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * Verify a landed fee-free reclaim for allowance commit. Finalized fetch
 * is the caller's job; here the shape must be exactly the free batch:
 * sole signer = badge wallet (also fee payer), 1-10 top-level
 * closeAccount legs owned by and paying the wallet, burnChecked/burn
 * companions only for those same accounts, compute-budget companions
 * only otherwise. Any System Program instruction is a fee leg (or other
 * money move) and refuses — that transaction was not the free reclaim.
 */
export function verifyFreeReclaimTx(
  rpcResult: unknown,
  wallet: string,
  signature: string,
  month?: string,
):
  | { ok: true; accounts: number; closedAccounts: string[]; grossLamports: number; waivedFeeLamports: number }
  | { ok: false; reason: string; accounts?: number; waivedFeeLamports?: number } {
  const root = asRec(unwrapRpc(rpcResult));
  const meta = asRec(root?.meta);
  const tx = asRec(root?.transaction);
  const message = asRec(tx?.message);
  if (month !== undefined) {
    // The landed reclaim must belong to the allowance month it settles;
    // an old fee-free close cannot consume (or settle) another month.
    const blockTime = root?.blockTime;
    const [y, m] = month.split("-").map(Number);
    const startSec = Date.UTC(y!, m! - 1, 1) / 1000;
    const endSec = Date.UTC(y!, m!, 1) / 1000;
    if (typeof blockTime !== "number" || blockTime < startSec || blockTime >= endSec) {
      return { ok: false, reason: "wrong_month" };
    }
  }
  if (!root || !meta || !tx || !message) return { ok: false, reason: "malformed" };
  if (meta.err !== null && meta.err !== undefined) return { ok: false, reason: "tx_failed" };
  if (asArr(tx.signatures)[0] !== signature) return { ok: false, reason: "signature_mismatch" };
  if (asArr(meta.innerInstructions).length > 0) return { ok: false, reason: "inner_instructions" };

  const keys = asArr(message.accountKeys).map(asRec);
  if (!keys.length || keys.some((k) => !k || typeof k.pubkey !== "string")) {
    return { ok: false, reason: "malformed" };
  }
  const signers = keys.filter((k) => k!.signer === true).map((k) => k!.pubkey as string);
  if (keys[0]!.pubkey !== wallet || signers.length !== 1 || signers[0] !== wallet) {
    return { ok: false, reason: "not_signer_bound" };
  }

  const closes = new Set<string>();
  const burns = new Set<string>();
  for (const rawIx of asArr(message.instructions)) {
    const ix = asRec(rawIx);
    if (!ix || typeof ix.programId !== "string") return { ok: false, reason: "malformed" };
    if (ix.programId === COMPUTE_BUDGET_PROGRAM) continue;
    if (ix.programId !== EARN_TOKEN_PROGRAM && ix.programId !== EARN_TOKEN_2022_PROGRAM) {
      return { ok: false, reason: "unknown_program" };
    }
    const parsed = asRec(ix.parsed);
    const info = asRec(parsed?.info);
    if (!parsed || !info || typeof parsed.type !== "string") return { ok: false, reason: "unparsed" };
    if (parsed.type === "closeAccount") {
      if (info.owner !== wallet || info.destination !== wallet) return { ok: false, reason: "wrong_destination" };
      if (typeof info.account !== "string" || info.account === wallet) return { ok: false, reason: "malformed" };
      if (closes.has(info.account)) return { ok: false, reason: "duplicate_close" };
      closes.add(info.account);
    } else if (parsed.type === "burn" || parsed.type === "burnChecked") {
      if (info.authority !== wallet) return { ok: false, reason: "wrong_authority" };
      if (typeof info.account !== "string" || burns.has(info.account)) return { ok: false, reason: "malformed" };
      burns.add(info.account);
    } else {
      return { ok: false, reason: "unknown_instruction" };
    }
  }
  if (closes.size < 1 || closes.size > 10) return { ok: false, reason: "close_count" };
  for (const account of burns) {
    if (!closes.has(account)) return { ok: false, reason: "burn_without_close" };
  }
  // Server-measured waived fee: gross rent is the closed accounts'
  // pre-balances (each must drain to zero), the waived fee is the exact
  // Incinerator 2% of gross, and the wallet balance delta must reconcile
  // as gross minus the network fee with no hidden leg either way.
  const pre = asArr(meta.preBalances);
  const post = asArr(meta.postBalances);
  const networkFee = meta.fee;
  if (
    pre.length !== keys.length ||
    post.length !== keys.length ||
    typeof networkFee !== "number" ||
    !Number.isSafeInteger(networkFee) ||
    networkFee < 0 ||
    !pre.every((v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0) ||
    !post.every((v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0)
  ) {
    return { ok: false, reason: "malformed" };
  }
  const keyIndex = new Map(keys.map((k, i) => [k!.pubkey as string, i]));
  if (keyIndex.size !== keys.length) return { ok: false, reason: "malformed" };
  let gross = 0n;
  for (const account of closes) {
    const idx = keyIndex.get(account);
    if (idx === undefined) return { ok: false, reason: "malformed" };
    if ((pre[idx] as number) < 1 || post[idx] !== 0) return { ok: false, reason: "gross_unproven" };
    gross += BigInt(pre[idx] as number);
  }
  const waived = (gross * EARN_RECLAIM_FEE_BPS) / 10_000n;
  if (waived < 1n) return { ok: false, reason: "waived_over_cap" };
  const walletDelta = BigInt(post[0] as number) - BigInt(pre[0] as number);
  if (walletDelta !== gross - BigInt(networkFee)) return { ok: false, reason: "balance_mismatch" };
  if (waived > BigInt(MAX_FEE_WAIVED_LAMPORTS)) {
    // Verified landed fee-free close over the waiver cap: report the
    // landed terms so the store holds the month used instead of
    // leaving the reservation releasable for a second waiver.
    return {
      ok: false,
      reason: "waived_over_cap",
      accounts: closes.size,
      waivedFeeLamports: Number(waived),
    };
  }
  if (gross > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, reason: "malformed" };
  return {
    ok: true,
    accounts: closes.size,
    closedAccounts: [...closes],
    grossLamports: Number(gross),
    waivedFeeLamports: Number(waived),
  };
}

export async function handleBronzePost(request: Request, deps: BronzeWiringDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => Date.now());
  const nowMs = now();

  // Gate first: no guard Redis, no RPC, no store spend while gated off.
  if (env.SOLOMON_PASS_BRONZE_BADGE !== "1") {
    return json({ code: "gated_off", badge: false, waiveFee: false, blockReclaim: false });
  }

  if (!deps.skipGuards) {
    if (!isFirstPartyBrowserRequest(request)) {
      return json({ code: "invalid", badge: false, waiveFee: false, blockReclaim: false }, 403);
    }
    const limited = await limitPerIp(request, "solomon-pass-bronze", 20, 200, nowMs, { shared: true });
    if (limited) return limited;
  }

  const bounded = await readBoundedBody(request, BRONZE_WIRING_MAX_BODY_BYTES);
  if (!bounded.ok) {
    return json(
      { code: "invalid", badge: false, waiveFee: false, blockReclaim: false },
      bounded.reason === "too-large" ? 413 : 400,
    );
  }
  let body: Rec | null = null;
  try {
    body = asRec(JSON.parse(bounded.text));
  } catch {
    body = null;
  }
  if (!body || typeof body.action !== "string") {
    return json({ code: "invalid", badge: false, waiveFee: false, blockReclaim: false }, 400);
  }

  const store = deps.store ?? getBronzeBadgeStore();
  const fetchTx = deps.fetchTx ?? defaultFetchTx;

  if (body.action === "status") {
    if (!isCanonicalPubkey(body.wallet)) return json({ code: "invalid", badge: false }, 400);
    if (store.backend === "unavailable") return json({ code: "unavailable", badge: false }, 503);
    const record = await store.readBadge(body.wallet);
    // Boolean only: earn signature / fee / date never leave the server.
    return record ? json({ code: "earned", badge: true }) : json({ code: "not_earned", badge: false });
  }

  if (body.action === "claim") {
    const wallet = body.wallet;
    const txSignature = body.txSignature;
    const kind = body.kind;
    const expiresAtMs = body.expiresAtMs;
    const intentSignature = body.intentSignature;
    if (
      !isCanonicalPubkey(wallet) ||
      !isCanonicalSignature(txSignature) ||
      (kind !== "reclaim" && kind !== "swap") ||
      typeof expiresAtMs !== "number" ||
      !Number.isFinite(expiresAtMs) ||
      expiresAtMs < nowMs - BRONZE_CLOCK_SKEW_MS ||
      expiresAtMs > nowMs + CLAIM_INTENT_TTL_MS + BRONZE_CLOCK_SKEW_MS ||
      !isCanonicalSignature(intentSignature)
    ) {
      return json({ code: "invalid", badge: false }, 400);
    }
    // Wallet-signed intent verified before any RPC spend, so a stranger
    // cannot grief-consume someone else's public earn transaction.
    const intentMessage = bronzeClaimMessage({
      proof: { wallet, signature: txSignature, kind, network: "mainnet", feeLamports: 1, verifiedAtMs: nowMs },
      expiresAtMs,
    });
    if (!verifyBronzeSignature(wallet, intentMessage, intentSignature)) {
      return json({ code: "invalid", badge: false }, 400);
    }

    const notBeforeRaw = env[BRONZE_EARN_NOT_BEFORE_ENV];
    const notBeforeSec = notBeforeRaw === undefined ? NaN : Number(notBeforeRaw);
    if (!Number.isSafeInteger(notBeforeSec) || notBeforeSec <= 0) {
      return json({ code: "unavailable", badge: false }, 503);
    }
    // Fee-config drift refuses: earn proof is pinned to the exact fee
    // wallet and 2% Incinerator fee the verifier checks.
    const configuredFeeWallet = deps.feeWallet ?? feeWalletAddress();
    const configuredBps = deps.incineratorFeeBps ?? incineratorFeeBps();
    if (configuredFeeWallet !== EARN_FEE_WALLET || BigInt(configuredBps) !== EARN_RECLAIM_FEE_BPS) {
      return json({ code: "unavailable", badge: false }, 503);
    }

    // Persist the signed intent before settle: if the finalized fetch
    // races landing, the pending record (plus the client mirror) drives
    // a later retry instead of silently losing the earn.
    const pending = await store.recordPendingClaim(
      { wallet, txSignature, kind, expiresAtMs, signature: intentSignature },
      nowMs,
    );
    if (pending.code === "already_earned_same") return json({ code: pending.code, badge: true });
    if (pending.code === "invalid") return json({ code: "invalid", badge: false }, 400);
    if (pending.code !== "pending_claim") return json({ code: "unavailable", badge: false }, 503);

    const rpcResult = await fetchTxWithRetry(fetchTx, txSignature, deps);
    if (!rpcResult) return json({ code: "pending_claim", badge: false }, 503);
    const pinnedFeeAccounts =
      deps.pinnedFeeAccounts ?? TREASURY_MINTS.map((mint) => findAssociatedTokenAddress(EARN_FEE_WALLET, mint));
    const solUsdPriceMicro =
      kind === "swap" ? ((await (deps.solUsdPriceMicro ?? defaultSolUsdPriceMicro)()) ?? undefined) : undefined;
    if (kind === "swap" && solUsdPriceMicro === undefined) {
      // Price outage is transient, not a dead earn: keep pending for retry.
      return json({ code: "pending_claim", badge: false }, 503);
    }
    const verified = verifyEarnTx(
      rpcResult,
      { wallet, signature: txSignature, kind },
      {
        finalized: true,
        network: "mainnet",
        now: nowMs,
        minBlockTime: notBeforeSec,
        pinnedFeeAccounts,
        solUsdPriceMicro,
      },
    );
    if (!verified.ok) {
      if (kind === "swap" && (verified.reason === "below_floor" || verified.reason === "unproven")) {
        // Price-dependent refusal: the fee was paid and a later price
        // may prove the floor, so keep the pending earn for retry.
        return json({ code: "pending_claim", badge: false }, 503);
      }
      // Definitive refusal (zero fee, wrong signer, below floor): clear
      // the pending record so retry does not loop on a dead earn.
      await store.clearPendingClaim(wallet, txSignature);
      return json({ code: "invalid", badge: false }, 400);
    }
    const record = verified.record;
    if (record.wallet !== wallet || record.signature !== txSignature || record.kind !== kind) {
      return json({ code: "invalid", badge: false }, 400);
    }
    const feeLamports = Number(BigInt(record.feeLegLamports));
    if (!Number.isSafeInteger(feeLamports) || feeLamports < 1) {
      // Stablecoin-fee swap: the badge record stores SOL lamports and we
      // do not invent a conversion. Refuse until Joe picks the
      // representation at enablement; reclaim and SOL-fee swaps earn.
      return json({ code: "unavailable", badge: false }, 503);
    }
    const proof: VerifiedEarnProof = {
      wallet,
      signature: txSignature,
      kind,
      network: "mainnet",
      feeLamports,
      verifiedAtMs: nowMs,
    };
    const decision = await store.claim({ proof, expiresAtMs, signature: intentSignature }, nowMs);
    const status =
      decision.code === "earned" || decision.code === "already_earned_same"
        ? 200
        : decision.code === "earn_signature_replayed"
          ? 409
          : decision.code === "invalid"
            ? 400
            : 503;
    return json({ code: decision.code, badge: decision.badge }, status);
  }

  if (body.action === "reserve" || body.action === "hold" || body.action === "commit" || body.action === "release") {
    const req: BronzeAllowanceRequest = {
      action: body.action,
      wallet: body.wallet as string,
      month: body.month as string,
      reservationId: body.reservationId as string,
      accounts: typeof body.accounts === "number" ? body.accounts : undefined,
      feeLamports: typeof body.feeLamports === "number" ? body.feeLamports : undefined,
      expiresAtMs: typeof body.expiresAtMs === "number" ? body.expiresAtMs : undefined,
      txSignature: typeof body.txSignature === "string" ? body.txSignature : undefined,
      signature: body.signature as string,
    };
    let verifiedCommit: { waivedFeeLamports: number; landedAccounts: number } | undefined;
    if (req.action === "commit") {
      // Signature + signed terms first, RPC second; settle only on a
      // verified landed fee-free reclaim whose batch size equals the
      // signed accounts and whose server-derived waived fee fits the
      // signed fee. The store then binds both to the stored reservation.
      if (
        validateAllowanceRequest(req, nowMs) ||
        !isCanonicalSignature(req.txSignature) ||
        !verifyBronzeSignature(req.wallet, bronzeAllowanceMessage(req), req.signature)
      ) {
        return json({ code: "invalid", waiveFee: false, blockReclaim: false, month: req.month ?? "" }, 400);
      }
      const configuredBps = deps.incineratorFeeBps ?? incineratorFeeBps();
      if (BigInt(configuredBps) !== EARN_RECLAIM_FEE_BPS) {
        const held = await store.markPendingCommit(req, nowMs);
        return json(
          { code: held.code === "pending_commit" ? "pending_commit" : "unavailable", waiveFee: false, blockReclaim: false, month: req.month },
          503,
        );
      }
      const rpcResult = await fetchTxWithRetry(fetchTx, req.txSignature, deps);
      if (!rpcResult) {
        // Finalized fetch race: persist pending-commit so the month is
        // held against a second waiver until settle retry verifies.
        const held = await store.markPendingCommit(req, nowMs);
        const status = held.code === "pending_commit" || held.code === "already_committed_same" ? 503 : 400;
        return json({ code: held.code, waiveFee: false, blockReclaim: false, month: req.month }, status);
      }
      const free = verifyFreeReclaimTx(rpcResult, req.wallet, req.txSignature, req.month);
      if (!free.ok && free.reason !== "waived_over_cap") {
        return json({ code: "mismatch", waiveFee: false, blockReclaim: false, month: req.month }, 400);
      }
      if (!free.ok) {
        verifiedCommit = { waivedFeeLamports: free.waivedFeeLamports!, landedAccounts: free.accounts! };
        const heldDecision = await store.applyAllowance(req, nowMs, verifiedCommit);
        return json(
          { code: heldDecision.code, waiveFee: false, blockReclaim: false, month: req.month },
          heldDecision.code === "pending_commit" ? 503 : 400,
        );
      }
      // Landed terms go to the store even on drift from the signed /
      // stored reservation: a verified fee-free close consumed the
      // waiver, so the store settles the month used with landed terms
      // instead of leaving the reservation releasable.
      verifiedCommit = { waivedFeeLamports: free.waivedFeeLamports, landedAccounts: free.accounts };
    }
    const decision = await store.applyAllowance(req, nowMs, verifiedCommit);
    const status =
      decision.code === "invalid" || decision.code === "mismatch" || decision.code === "not_found"
        ? 400
        : decision.code === "unavailable" || decision.code === "gated_off" || decision.code === "pending_commit"
          ? 503
          : 200;
    return json(
      { code: decision.code, waiveFee: decision.waiveFee, blockReclaim: false, month: decision.month },
      status,
    );
  }

  return json({ code: "invalid", badge: false, waiveFee: false, blockReclaim: false }, 400);
}
