// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Handlers behind /api/xchain/{quote,swap,status,webhook,admin}. Kept out of the route files so the
 * unit tests can call them with a fake fetch. Nothing here signs or sends a transaction: the client
 * sends SOL to the deposit address through the normal mainnet Send path.
 *
 * Instaswap walletless API v1.15 (base https://walletlessapi.instaswap.com):
 *   `to` is a big native only (ton.gram default; eth.eth, bsc.bnb, btc.btc, plus
 *   Telegram's ton.usdt). recipientAddress is checked for that
 *   network (validateXchainRecipient + strictRecipientCheck); anything else is 400 bad_target.
 *   POST /quote-lite  {affiliateId, from, to, amount, recipientAddress?, minMaxInfo}
 *   POST /swap-lite   {affiliateId, from, to, amount, recipientAddress, refundAddress, endUserIp?}
 *                     -> txid, ownerToken (shown once; stored server-side), depositAddress,
 *                        depositAmountExact, depositMemo, expiresAt
 *   GET  /swap/{txid}/status-lite   header X-Swap-Token: ownerToken
 *   Sub-affiliate swaps carry X-Sub-Affiliate-Id on quote, swap AND status (status 403s without it).
 *
 * Direction: no `direction` (or "sol_to_other") is that legacy route. "ton_to_sol" is the one
 * reverse route, fixed ton.ton -> sol.sol (routeDirection, handleTonSwap): native only, a
 * jetton source is refused, and the created order is proven by an owner-token status read
 * before its deposit address is handed out. Status and the webhook serve both directions
 * from the same ledger record.
 */
import {
  TON_TO_SOL_FROM_ID,
  TON_TO_SOL_TO_ID,
  XCHAIN_FROM,
  XCHAIN_MAX_TON,
  chainForXchainId,
  classifyOtherQuoteFailure,
  classifyTonQuoteFailure,
  classifyXchainQuoteFailure,
  formatXchainMinimum,
  formatXchainMinimumSol,
  isBusyUpstream,
  isFinalState,
  isMonthKey,
  isSwapId,
  monthKey,
  normalizeState,
  parseRefCode,
  parseXchainDirection,
  isOtherToSolFromId,
  otherQuoteSolEquivalent,
  parseXchainOtherAmount,
  parseXchainTonAmount,
  parseXchainAmount,
  parseXchainToId,
  resolveXchainTo,
  summarizeMonth,
  trimQuote,
  trimOtherQuote,
  trimOtherSwap,
  trimTonQuote,
  trimTonSwap,
  trimStatus,
  toNum,
  trimSwap,
  upstreamError,
  validateTonAddress,
  validateXchainRecipient,
  verifyForwardStatus,
  verifyOtherToSolStatus,
  verifyTonToSolStatus,
  PARTNER_SHARE,
  type XchainDirection,
  type XchainQuote,
  type OtherToSolFromId,
  type XchainOtherQuote,
  type XchainTonQuote,
  type XchainStatus,
} from "@/lib/vela/xchain";
import {
  NOT_CONFIGURED,
  NO_STORE,
  adminAuthorized,
  adminConfigured,
  affiliateId,
  clearInstaswapTokenIds,
  clientIp,
  endUserIp,
  failStatus,
  getLedger,
  guardXchain,
  instaswap,
  readJsonBody,
  spendInstaswap,
  subAffiliateFor,
  verifyWebhookSignature,
  type Upstream,
} from "@/lib/vela/xchain.server";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getRateStore } from "@/lib/rate-store";
import { readBoundedBodyBytes } from "@/lib/vela/bounded-body.server";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { XCHAIN_MAX_SERVICE_FEE, XCHAIN_OUT_TOLERANCE, checkOtherToSolOrder, checkTonToSolOrder, checkXchainOrder, serviceFeeFraction } from "@/lib/vela/xchain-guard";
import { validateRecipient } from "@/lib/vela/mainnet-core";
import { strictRecipientCheck } from "@/lib/vela/chain-address.server";

export type Deps = {
  fetch?: typeof fetch;
  now?: number;
  env?: NodeJS.Dict<string>;
  /** Wait between busy-quote retries. Tests pass a no-op so they don't sleep. */
  sleep?: (ms: number) => Promise<void>;
};

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...extra } });

function upstreamFail(u: Upstream, fallback: string): Response {
  const status = failStatus(u);
  const extra: Record<string, string> = {};
  if ((status === 429 || status === 503) && u.retryAfter && /^\d{1,5}$/.test(u.retryAfter)) extra["retry-after"] = u.retryAfter;
  return json(upstreamError(u.json, fallback), status, extra);
}

const BUSY = () => json({ error: "Swaps are busy right now. Try again in a minute.", reason: "rate_limited" }, 429, { "retry-after": "20" });

/** L35: status is no longer readable by swap id alone for new swaps. */
function mintStatusToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: createHash("sha256").update(token).digest("hex") };
}
function statusTokenOk(request: Request, hash: string | null | undefined): boolean {
  if (!hash) return true; // legacy record created before status tokens
  const given = request.headers.get("x-swap-status-token") ?? "";
  if (!given || given.length > 128) return false;
  const a = createHash("sha256").update(given).digest();
  const b = Buffer.from(hash, "hex");
  return b.length === a.length && timingSafeEqual(a, b);
}

/* ---------------- quote ---------------- */

const QUOTE_TTL_MS = 15_000;
/** Waits before each extra quote-lite try when Instaswap says the route is busy (two extra tries at most). */
export const QUOTE_BUSY_BACKOFF_MS = [1_500, 3_000] as const;
const quoteCache = new Map<string, { at: number; quote: XchainQuote }>();
/** Reverse quotes cache apart from forward ones, and their keys name the direction too: 1 SOL and 1 GRAM must never meet. */
const tonQuoteCache = new Map<string, { at: number; quote: XchainTonQuote }>();
const otherQuoteCache = new Map<string, { at: number; quote: XchainOtherQuote }>();

export function clearXchainCaches(): void {
  quoteCache.clear();
  tonQuoteCache.clear();
  otherQuoteCache.clear();
  statusCache.clear();
  clearInstaswapTokenIds();
}

type QuoteResult<T = XchainQuote> = { quote: T } | { fail: Response };

async function fetchQuoteCached<T>(args: {
  cache: Map<string, { at: number; quote: T }>;
  key: string;
  aff: string;
  from: string;
  to: string;
  amount: string;
  sub: string | null;
  deps: Deps;
  recipientAddress?: string;
  trim: (amount: string, raw: unknown) => T | null;
  classify: (amount: string, status: number, raw: unknown) => unknown;
}): Promise<QuoteResult<T>> {
  const { cache, key, aff, from, to, amount, sub, deps, recipientAddress } = args;
  const now = deps.now ?? Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < QUOTE_TTL_MS) return { quote: hit.quote };
  if (!(await spendInstaswap(now, deps.env))) return { fail: BUSY() };
  const call = () =>
    instaswap(
      "/quote-lite",
      {
        method: "POST",
        body: { affiliateId: aff, from, to, amount, minMaxInfo: true, ...(recipientAddress ? { recipientAddress } : {}) },
        headers: { "X-Sub-Affiliate-Id": sub },
      },
      deps.fetch,
    );
  let u = await call();
  // Instaswap's "Route is temporarily busy" usually clears within seconds. quote-lite is read-only (it creates
  // no order), so it is safe to ask again: up to QUOTE_BUSY_BACKOFF_MS.length more times, each paid for out of
  // the same shared upstream budget. Out of budget: stop and pass the busy answer on as it was.
  const sleep = deps.sleep ?? realSleep;
  for (const wait of QUOTE_BUSY_BACKOFF_MS) {
    if (u.ok || !isBusyUpstream(u.status, u.json, u.retryAfter)) break;
    await sleep(wait);
    if (!(await spendInstaswap(deps.now ?? Date.now(), deps.env))) break;
    u = await call();
  }
  const quote = u.ok ? args.trim(amount, u.json) : null;
  if (!quote) {
    // An amount under the route minimum (or with no route) is the user's amount, not a connection or
    // upstream failure: answer 422 in plain words, with the minimum when this answer carried one. The
    // estimate a too-small amount gets back may be missing entirely, which is why the trim alone
    // cannot tell. Anything the classifier doesn't claim keeps its own status and error below.
    const amountFailure = args.classify(amount, u.status, u.json);
    if (amountFailure) return { fail: json(amountFailure, 422) };
    return { fail: u.ok ? json({ error: "Quote unavailable. Try again shortly." }, 502) : upstreamFail(u, "Quote unavailable. Try again shortly.") };
  }
  cache.set(key, { at: now, quote });
  if (cache.size > 300) cache.delete(cache.keys().next().value!);
  return { quote };
}

function fetchQuote(aff: string, to: string, amount: string, sub: string | null, deps: Deps, recipientAddress?: string): Promise<QuoteResult> {
  return fetchQuoteCached({
    cache: quoteCache, key: `sol_to_other|${XCHAIN_FROM}|${to}|${amount}|${sub ?? ""}`,
    aff, from: XCHAIN_FROM, to, amount, sub, deps, recipientAddress,
    trim: trimQuote, classify: classifyXchainQuoteFailure,
  });
}

function fetchTonQuote(aff: string, amount: string, sub: string | null, deps: Deps): Promise<QuoteResult<XchainTonQuote>> {
  return fetchQuoteCached({
    cache: tonQuoteCache, key: `ton_to_sol|${TON_TO_SOL_FROM_ID}|${TON_TO_SOL_TO_ID}|${amount}|${sub ?? ""}`,
    aff, from: TON_TO_SOL_FROM_ID, to: TON_TO_SOL_TO_ID, amount, sub, deps,
    trim: trimTonQuote, classify: classifyTonQuoteFailure,
  });
}

/**
 * The route whitelist, by explicit direction. Forward is the legacy sol.sol -> validated target
 * (an explicit `from`, when a client sends one, must say sol.sol). Reverse is fixed at
 * ton.ton -> sol.sol: a `from` or `to` naming anything else — ton.usdt above all, whose order
 * reply carries no jetton contract to deposit to — is refused, never quietly rewritten.
 */
function fetchOtherQuote(aff:string,from:OtherToSolFromId,amount:string,sub:string|null,deps:Deps):Promise<QuoteResult<XchainOtherQuote>>{
 return fetchQuoteCached({cache:otherQuoteCache,key:`other_to_sol|${from}|sol.sol|${amount}|${sub??""}`,aff,from,to:"sol.sol",amount,sub,deps,trim:(a,raw)=>trimOtherQuote(from,a,raw),classify:(a,st,raw)=>classifyOtherQuoteFailure(from,a,st,raw)});
}
function routeDirection(body: Record<string, unknown> | null): XchainDirection | null {
  const direction = parseXchainDirection(body?.direction);
  if (!direction) return null;
  const id = (v: unknown) => (v === undefined || v === null || v === "" ? null : typeof v === "string" ? v.trim().toLowerCase() : "!bad");
  const from = id(body?.from);
  if (direction === "ton_to_sol") {
    const to = id(body?.to);
    return (from === null || from === TON_TO_SOL_FROM_ID) && (to === null || to === TON_TO_SOL_TO_ID) ? direction : null;
  }
  if (direction === "other_to_sol") {
    const to = id(body?.to);
    return isOtherToSolFromId(from) && (to === null || to === TON_TO_SOL_TO_ID) ? direction : null;
  }
  return from === null || from === XCHAIN_FROM ? direction : null;
}

const BAD_TARGET = () => json({ error: "That coin isn't supported for this swap.", reason: "bad_target" }, 400);

/**
 * Format gate, then big coins only: the big natives and Telegram's ton.usdt are
 * always valid (no list fetch, outage-proof); anything else — random tokens and
 * web stablecoins alike — refuses here, before any quote or order is created.
 */
function resolveTo(v: unknown): string | null {
  const raw = parseXchainToId(v);
  if (!raw) return null;
  return resolveXchainTo(raw, null);
}

/**
 * POST /api/xchain/quote {amount, to?, ref?}: live SOL -> target-coin estimate (GRAM when `to` is omitted) with fees, ETA and the route minimum.
 * With {direction:"ton_to_sol", from:"ton.ton", to:"sol.sol"} the one reverse route instead: amount in
 * TON (<= 75), estimatedOut in SOL, minAmountTon. See routeDirection for the whitelist.
 */
export async function handleQuote(request: Request, deps: Deps = {}): Promise<Response> {
  const aff = affiliateId(deps.env);
  if (!aff) return json(NOT_CONFIGURED, 503);
  const denied = await guardXchain(request, "quote", deps.now);
  if (denied) return denied;
  const body = await readJsonBody(request);
  const direction = routeDirection(body);
  if (!direction) return BAD_TARGET();
  if (direction === "ton_to_sol") {
    const amount = parseXchainTonAmount(body?.amount);
    if (!amount) return json({ error: `Enter an amount in GRAM, up to the ${XCHAIN_MAX_TON} GRAM beta limit.`, reason: "bad_amount" }, 400);
    const r = await fetchTonQuote(aff, amount, subAffiliateFor(parseRefCode(body?.ref), deps.env), deps);
    if ("fail" in r) return r.fail;
    return json({ quote: r.quote, at: deps.now ?? Date.now(), direction, from: TON_TO_SOL_FROM_ID, to: TON_TO_SOL_TO_ID });
  }
  if (direction === "other_to_sol") {
    const from = String(body?.from).trim().toLowerCase() as OtherToSolFromId;
    const amount = parseXchainOtherAmount(body?.amount, from);
    if (!amount) return json({ error: "Enter a valid amount. Beta limit is 1 SOL worth.", reason: "bad_amount" }, 400);
    const r = await fetchOtherQuote(aff, from, amount, subAffiliateFor(parseRefCode(body?.ref), deps.env), deps);
    if ("fail" in r) return r.fail;
    const equiv = otherQuoteSolEquivalent(r.quote);
    if (equiv === null) return json({ error: "The quote doesn't price this route, so SolPortal can't check the beta limit.", reason: "fees_unpriced" }, 422);
    if (equiv > 1 + 1e-9 || r.quote.estimatedOut > 1 + 1e-9) return json({ error: "Over SolPortal's 1 SOL-equivalent beta limit. Try a smaller amount.", reason: "over_cap" }, 422);
    const qfee = serviceFeeFraction(r.quote);
    if (qfee === null) return json({ error: "The quote doesn't price this route's fees, so SolPortal can't check them.", reason: "fees_unpriced" }, 422);
    if (qfee > XCHAIN_MAX_SERVICE_FEE) return json({ error: `Fees on this route are about ${(qfee * 100).toFixed(1)}%, over SolPortal's ${XCHAIN_MAX_SERVICE_FEE * 100}% limit.`, reason: "fee_too_high" }, 422);
    return json({ quote: r.quote, at: deps.now ?? Date.now(), direction, from, to: TON_TO_SOL_TO_ID });
  }
  const to = resolveTo(body?.to);
  if (!to) return BAD_TARGET();
  const amount = parseXchainAmount(body?.amount);
  if (!amount) return json({ error: "Enter an amount up to the beta send limit." }, 400);
  const sub = subAffiliateFor(parseRefCode(body?.ref), deps.env);
  const r = await fetchQuote(aff, to, amount, sub, deps);
  if ("fail" in r) return r.fail;
  return json({ quote: r.quote, at: deps.now ?? Date.now() });
}

/* ---------------- swap ---------------- */

/**
 * POST /api/xchain/swap {amount, to?, recipientAddress (on the target's network), refundAddress (the user's SOL address), ref?, expectedOut}
 * Creates the Instaswap order and returns its id, deposit address, exact deposit amount, memo and expiry.
 * The ownerToken is stored server-side with the swap log entry and never returned.
 *
 * Order check (audit M8 + B-M2/B-M3/B-M4/B-M6): expectedOut, the estimate the user approved, is
 * required. Before creating the order the server's own quote must be within XCHAIN_OUT_TOLERANCE
 * of it, priced, and under the XCHAIN_MAX_SERVICE_FEE cap (else 409/422, no order). After
 * swap-lite answers, the strict trimSwap and checkXchainOrder compare the created order with the
 * higher of the approved and fresh quotes, then one owner-token status-lite read proves the
 * recipient and route swap-lite may never echo (verifyForwardStatus), and the ledger write must
 * land — it holds the ownerToken later status reads need. Any refusal hands out no deposit
 * address and the unfunded order expires. The browser runs the same guard again before it
 * prepares the SOL send, and again at signing. The floor is an estimate check only: Instaswap
 * takes no min-out, holds the deposit, and delivery can still come in under it.
 */
export async function handleSwap(request: Request, deps: Deps = {}): Promise<Response> {
  const aff = affiliateId(deps.env);
  if (!aff) return json(NOT_CONFIGURED, 503);
  const denied = await guardXchain(request, "swap", deps.now);
  if (denied) return denied;
  const body = await readJsonBody(request);
  if (!body) return json({ error: "Bad request." }, 400);
  const direction = routeDirection(body);
  if (!direction) return BAD_TARGET();
  if (direction === "ton_to_sol") return handleTonSwap(request, aff, body, deps);
  if (direction === "other_to_sol") return handleOtherSwap(request, aff, body, deps);
  const to = resolveTo(body.to);
  if (!to) return BAD_TARGET();
  const chain = chainForXchainId(to);
  if (!chain) return BAD_TARGET();
  const amount = parseXchainAmount(body.amount);
  if (!amount) return json({ error: "Enter an amount up to the beta send limit." }, 400);
  const recipient = validateXchainRecipient(chain, body.recipientAddress);
  if (!recipient.ok) return json({ error: recipient.error, reason: "bad_recipient" }, 400);
  if (recipient.needsServerCheck) {
    const strict = await strictRecipientCheck(chain, recipient.address);
    if (!strict.ok) return json({ error: strict.error, reason: "bad_recipient" }, 400);
  }
  const refund = validateRecipient(typeof body.refundAddress === "string" ? body.refundAddress : "");
  if (!refund.ok) return json({ error: "Refund address must be your Solana wallet address." }, 400);
  const ref = parseRefCode(body.ref);
  const sub = subAffiliateFor(ref, deps.env);

  const approvedOut = toNum(body.expectedOut);
  if (approvedOut === null || !(approvedOut > 0)) return json({ error: "Bad quote. Get a fresh quote.", reason: "bad_quote" }, 400);

  // Quote first (cached up to 15 s): the log's fee/affiliate figures come from the server's own quote, never the client.
  const q = await fetchQuote(aff, to, amount, sub, deps);
  if ("fail" in q) return q.fail;
  if (q.quote.minAmountSol !== null && Number(amount) < q.quote.minAmountSol) {
    return json({ error: `Minimum for this route is about ${formatXchainMinimumSol(q.quote.minAmountSol)} SOL.`, reason: "minimum" }, 422);
  }
  // Refuse before creating any order when the price already moved past the tolerance or the fees are over the cap.
  if (q.quote.estimatedOut < approvedOut * (1 - XCHAIN_OUT_TOLERANCE)) {
    return json({ error: "The price moved since your quote. Review the new quote. Nothing was sent.", reason: "quote_moved" }, 409);
  }
  const fee = serviceFeeFraction(q.quote);
  if (fee === null) {
    return json({ error: "The quote doesn't price this route's fees, so SolPortal can't check them. Get a fresh quote. Nothing was sent.", reason: "fees_unpriced" }, 422);
  }
  if (fee > XCHAIN_MAX_SERVICE_FEE) {
    return json({ error: `Fees on this route are about ${(fee * 100).toFixed(1)}% of your SOL, over SolPortal's ${XCHAIN_MAX_SERVICE_FEE * 100}% limit. Nothing was sent.`, reason: "fee_too_high" }, 422);
  }

  const now = deps.now ?? Date.now();
  if (!(await spendInstaswap(now, deps.env))) return BUSY();
  const ip = endUserIp(request);
  const u = await instaswap(
    "/swap-lite",
    {
      method: "POST",
      body: { affiliateId: aff, from: XCHAIN_FROM, to, amount, recipientAddress: recipient.address, refundAddress: refund.address, ...(ip ? { endUserIp: ip } : {}) },
      headers: { "X-Sub-Affiliate-Id": sub },
    },
    deps.fetch,
  );
  if (!u.ok) return upstreamFail(u, "Couldn't create the swap. Nothing was sent.");
  const t = trimSwap(amount, u.json, now, { to, recipientAddress: recipient.address, refundAddress: refund.address });
  if (!t.ok) return json({ error: `${t.error} The unfunded order expires on its own.`, reason: "order_refused" }, 502);
  const guard = checkXchainOrder(
    { amountSol: amount, to, recipientAddress: recipient.address, estimatedOut: approvedOut, quote: q.quote },
    { swap: t.swap, to, recipientAddress: recipient.address, quote: q.quote },
    now,
  );
  if (!guard.ok) {
    console.warn(`[xchain] order refused by order-check guard: ${guard.reason}`);
    return json({ error: `${guard.error} The unfunded order expires on its own.`, reason: guard.reason }, 409);
  }

  // swap-lite may echo neither the recipient nor the route, so the order is not handed out until
  // this one owner-token status read proves both (the guard above only had our own request values
  // for those two fields). No retry: an unproven order simply expires.
  const unverified = () => json({ error: "The swap order couldn't be verified. Nothing was sent. The unfunded order expires on its own.", reason: "order_unverified" }, 502);
  if (!(await spendInstaswap(deps.now ?? Date.now(), deps.env))) return unverified();
  const st = await instaswap(
    `/swap/${encodeURIComponent(t.swap.id)}/status-lite`,
    { method: "GET", headers: { "X-Swap-Token": t.ownerToken, "X-Sub-Affiliate-Id": sub } },
    deps.fetch,
  );
  if (!st.ok) return unverified();
  const verified = verifyForwardStatus(
    { swap: t.swap, to, recipientAddress: recipient.address, refundAddress: refund.address, minReceived: guard.minReceived },
    st.json,
    deps.now ?? Date.now(),
  );
  if (!verified.ok) return json({ error: `${verified.error} The unfunded order expires on its own.`, reason: "order_unverified" }, 502);
  const swap = { ...t.swap, expiresAt: verified.expiresAt };

  const statusToken = mintStatusToken();
  try {
    await getLedger().put({
      id: swap.id,
      ref,
      statusTokenHash: statusToken.hash,
      amountSol: Number(swap.depositAmount),
      depositUsd: q.quote.depositAmountUsd,
      feeUsd: q.quote.feeUsd,
      affiliateUsd: q.quote.affiliateUsd,
      subFeeUsd: sub ? q.quote.subFeeUsd : null,
      estimatedOut: guard.expectedOut,
      createdAt: now,
      state: "awaiting_deposit",
      updatedAt: now,
      ownerToken: t.ownerToken,
      subAffiliateId: sub,
      stateSource: "poll",
      to,
    });
  } catch {
    // This cannot be waved through (audit B-M6): without the stored ownerToken a funded swap
    // could not be tracked or proven in-app, so the deposit address is never handed out.
    console.warn("[xchain] ledger write failed");
    return unverified();
  }
  // estimatedOut is the created order's own figure (the guard refused a reply without one), never the quote's.
  return json({
    swap: { ...swap, estimatedOut: guard.expectedOut, etaSeconds: swap.etaSeconds ?? q.quote.etaSeconds },
    quote: q.quote,
    ref,
    to,
    recipientAddress: recipient.address,
    // Recipient/route above were proven by the status read, not echoed from the request. The
    // refund is the address sent (and checked against any provider echo), for the external screen.
    refundAddress: refund.address,
    minReceived: guard.minReceived,
    statusToken: statusToken.token,
  });
}

/**
 * POST /api/xchain/swap {direction:"ton_to_sol", from:"ton.ton", to:"sol.sol", amount (TON),
 * recipientAddress (the user's Solana address), refundAddress (their TON address), ref?, expectedOut}
 *
 * Fail-closed, in order: fixed route (routeDirection), amount <= 75 GRAM in nanotons, Solana
 * recipient and friendly TON refund, the approved estimate required, the server's own re-quote
 * checked for the route minimum, 1% output and the 5% service-fee cap, then swap-lite, the
 * strict trimTonSwap, checkTonToSolOrder, and one owner-token status-lite read proving the
 * recipient and route swap-lite never echoes (verifyTonToSolStatus). The ledger write must
 * land too — it holds the ownerToken later status reads need, and the token itself never
 * reaches the client. Any refusal leaves an unfunded order to expire; nothing is signed here.
 */
async function handleTonSwap(request: Request, aff: string, body: Record<string, unknown>, deps: Deps): Promise<Response> {
  const amount = parseXchainTonAmount(body.amount);
  if (!amount) return json({ error: `Enter an amount in GRAM, up to the ${XCHAIN_MAX_TON} GRAM beta limit.`, reason: "bad_amount" }, 400);
  const recipient = validateRecipient(typeof body.recipientAddress === "string" ? body.recipientAddress : "");
  if (!recipient.ok) return json({ error: recipient.error, reason: "bad_recipient" }, 400);
  const refund = validateTonAddress(body.refundAddress);
  if (!refund.ok || refund.bounceable === null || refund.address.length !== 48)
    return json({ error: "Refund address must be your full TON wallet address (EQ… or UQ…).", reason: "bad_refund" }, 400);
  const approvedOut = toNum(body.expectedOut);
  if (approvedOut === null || !(approvedOut > 0)) return json({ error: "Bad quote. Get a fresh quote.", reason: "bad_quote" }, 400);
  const ref = parseRefCode(body.ref);
  const sub = subAffiliateFor(ref, deps.env);

  const q = await fetchTonQuote(aff, amount, sub, deps);
  if ("fail" in q) return q.fail;
  if (q.quote.minAmountTon !== null && Number(amount) < q.quote.minAmountTon) {
    return json(
      { error: `Minimum for this route is about ${formatXchainMinimum(q.quote.minAmountTon)} GRAM.`, reason: "minimum", minAmountTon: q.quote.minAmountTon, minAmountUsd: q.quote.minAmountUsd },
      422,
    );
  }
  if (q.quote.estimatedOut < approvedOut * (1 - XCHAIN_OUT_TOLERANCE)) {
    return json({ error: "The price moved since your quote. Review the new quote. Nothing was sent.", reason: "quote_moved" }, 409);
  }
  const fee = serviceFeeFraction(q.quote);
  if (fee === null) {
    // M12: unpriced fees refuse like the forward route; no order/deposit.
    return json({ error: "The quote doesn't price this route's fees, so SolPortal can't check them. Get a fresh quote. Nothing was sent.", reason: "fees_unpriced" }, 422);
  }
  if (fee > XCHAIN_MAX_SERVICE_FEE) {
    return json({ error: `Fees on this route are about ${(fee * 100).toFixed(1)}% of your GRAM, over SolPortal's ${XCHAIN_MAX_SERVICE_FEE * 100}% limit. Nothing was sent.`, reason: "fee_too_high" }, 422);
  }

  const now = deps.now ?? Date.now();
  if (!(await spendInstaswap(now, deps.env))) return BUSY();
  const ip = endUserIp(request);
  const u = await instaswap(
    "/swap-lite",
    {
      method: "POST",
      body: { affiliateId: aff, from: TON_TO_SOL_FROM_ID, to: TON_TO_SOL_TO_ID, amount, recipientAddress: recipient.address, refundAddress: refund.address, ...(ip ? { endUserIp: ip } : {}) },
      headers: { "X-Sub-Affiliate-Id": sub },
    },
    deps.fetch,
  );
  if (!u.ok) return upstreamFail(u, "Couldn't create the swap. Nothing was sent.");
  const t = trimTonSwap({ amountTon: amount, recipientAddress: recipient.address, refundAddress: refund.address }, u.json, now);
  if (!t.ok) return json({ error: `${t.error} The unfunded order expires on its own.`, reason: "order_refused" }, 502);
  const guard = checkTonToSolOrder(
    { amountTon: amount, recipientAddress: recipient.address, estimatedOut: approvedOut, quote: q.quote },
    { swap: t.swap, direction: "ton_to_sol", from: TON_TO_SOL_FROM_ID, to: TON_TO_SOL_TO_ID, recipientAddress: recipient.address, quote: q.quote },
    now,
  );
  if (!guard.ok) {
    console.warn(`[xchain] reverse order refused by min-received guard: ${guard.reason}`);
    return json({ error: `${guard.error} The unfunded order expires on its own.`, reason: guard.reason }, 409);
  }

  // swap-lite echoes neither the recipient nor the route, so the order is not handed out until
  // this one owner-token status read proves both. No retry: an unproven order simply expires.
  const unverified = () => json({ error: "The swap order couldn't be verified. Nothing was sent. The unfunded order expires on its own.", reason: "order_unverified" }, 502);
  if (!(await spendInstaswap(deps.now ?? Date.now(), deps.env))) return unverified();
  const st = await instaswap(
    `/swap/${encodeURIComponent(t.swap.id)}/status-lite`,
    { method: "GET", headers: { "X-Swap-Token": t.ownerToken, "X-Sub-Affiliate-Id": sub } },
    deps.fetch,
  );
  if (!st.ok) return unverified();
  const verified = verifyTonToSolStatus({ swap: t.swap, recipientAddress: recipient.address, minReceived: guard.minReceived }, st.json, deps.now ?? Date.now());
  if (!verified.ok) return json({ error: `${verified.error} The unfunded order expires on its own.`, reason: "order_unverified" }, 502);
  const swap = { ...t.swap, expiresAt: verified.expiresAt, etaSeconds: t.swap.etaSeconds ?? q.quote.etaSeconds };

  const statusToken = mintStatusToken();
  try {
    await getLedger().put({
      id: swap.id,
      ref,
      statusTokenHash: statusToken.hash,
      amountSol: 0,
      amountTon: Number(swap.depositAmount),
      direction: "ton_to_sol",
      from: TON_TO_SOL_FROM_ID,
      depositUsd: q.quote.depositAmountUsd,
      feeUsd: q.quote.feeUsd,
      affiliateUsd: q.quote.affiliateUsd,
      subFeeUsd: sub ? q.quote.subFeeUsd : null,
      estimatedOut: guard.expectedOut,
      createdAt: now,
      state: "awaiting_deposit",
      updatedAt: now,
      ownerToken: t.ownerToken,
      subAffiliateId: sub,
      stateSource: "poll",
      to: TON_TO_SOL_TO_ID,
    });
  } catch {
    // Unlike the forward route this cannot be waved through: without the stored ownerToken the
    // swap could not be tracked, so the deposit address is never handed out.
    console.warn("[xchain] reverse ledger write failed");
    return unverified();
  }
  return json({
    swap,
    quote: q.quote,
    ref,
    direction: "ton_to_sol",
    from: TON_TO_SOL_FROM_ID,
    to: TON_TO_SOL_TO_ID,
    recipientAddress: recipient.address,
    refundAddress: refund.address,
    minReceived: guard.minReceived,
    statusToken: statusToken.token,
  });
}


async function handleOtherSwap(request: Request, aff: string, body: Record<string, unknown>, deps: Deps): Promise<Response> {
  const from = String(body.from).trim().toLowerCase() as OtherToSolFromId;
  const amount = parseXchainOtherAmount(body.amount, from);
  if (!amount) return json({ error: "Enter a valid amount. Beta limit is 1 SOL worth.", reason: "bad_amount" }, 400);
  const recipient = validateRecipient(typeof body.recipientAddress === "string" ? body.recipientAddress : "");
  if (!recipient.ok) return json({ error: recipient.error, reason: "bad_recipient" }, 400);
  const chain = chainForXchainId(from)!;
  const refund = validateXchainRecipient(chain, body.refundAddress);
  if (!refund.ok) return json({ error: refund.error, reason: "bad_refund" }, 400);
  if (refund.needsServerCheck) {
    const strict = await strictRecipientCheck(chain, refund.address);
    if (!strict.ok) return json({ error: strict.error, reason: "bad_refund" }, 400);
  }
  const approvedOut = toNum(body.expectedOut);
  if (approvedOut === null || !(approvedOut > 0) || approvedOut > 1 + 1e-9) return json({ error: "Bad quote. Get a fresh quote.", reason: "bad_quote" }, 400);
  const ref = parseRefCode(body.ref);
  const sub = subAffiliateFor(ref, deps.env);
  const q = await fetchOtherQuote(aff, from, amount, sub, deps);
  if ("fail" in q) return q.fail;
  if (q.quote.minAmount !== null && Number(amount) < q.quote.minAmount) return json({ error: `Minimum for this route is about ${formatXchainMinimum(q.quote.minAmount)}.`, reason: "minimum", minAmount: q.quote.minAmount, minAmountUsd: q.quote.minAmountUsd }, 422);
  if (q.quote.estimatedOut < approvedOut * (1 - XCHAIN_OUT_TOLERANCE)) return json({ error: "The price moved since your quote. Review the new quote. Nothing was sent.", reason: "quote_moved" }, 409);
  const equiv = otherQuoteSolEquivalent(q.quote);
  if (equiv === null) return json({ error: "The quote doesn't price this route, so SolPortal can't check the beta limit. Nothing was sent.", reason: "fees_unpriced" }, 422);
  if (equiv > 1 + 1e-9 || q.quote.estimatedOut > 1 + 1e-9) return json({ error: "Over SolPortal's 1 SOL-equivalent beta limit. Nothing was sent.", reason: "over_cap" }, 422);
  const fee = serviceFeeFraction(q.quote);
  if (fee === null) return json({ error: "The quote doesn't price this route's fees, so SolPortal can't check them. Nothing was sent.", reason: "fees_unpriced" }, 422);
  if (fee > XCHAIN_MAX_SERVICE_FEE) return json({ error: `Fees on this route are about ${(fee * 100).toFixed(1)}%, over SolPortal's ${XCHAIN_MAX_SERVICE_FEE * 100}% limit. Nothing was sent.`, reason: "fee_too_high" }, 422);
  const now = deps.now ?? Date.now();
  if (!(await spendInstaswap(now, deps.env))) return BUSY();
  const ip = endUserIp(request);
  const u = await instaswap("/swap-lite", { method: "POST", body: { affiliateId: aff, from, to: TON_TO_SOL_TO_ID, amount, recipientAddress: recipient.address, refundAddress: refund.address, ...(ip ? { endUserIp: ip } : {}) }, headers: { "X-Sub-Affiliate-Id": sub } }, deps.fetch);
  if (!u.ok) return upstreamFail(u, "Couldn't create the swap. Nothing was sent.");
  const t = trimOtherSwap({ from, amount, recipientAddress: recipient.address, refundAddress: refund.address }, u.json, now);
  if (!t.ok) return json({ error: `${t.error} The unfunded order expires on its own.`, reason: "order_refused" }, 502);
  const depCheck = validateXchainRecipient(chain, t.swap.depositAddress);
  if (!depCheck.ok) return json({ error: "Swap provider returned an invalid deposit address. Nothing was sent. The unfunded order expires on its own.", reason: "order_refused" }, 502);
  if (depCheck.needsServerCheck) {
    const strictDep = await strictRecipientCheck(chain, depCheck.address);
    if (!strictDep.ok) return json({ error: "Swap provider returned an invalid deposit address. Nothing was sent. The unfunded order expires on its own.", reason: "order_refused" }, 502);
  }
  const guard = checkOtherToSolOrder({ from, amount, recipientAddress: recipient.address, refundAddress: refund.address, estimatedOut: approvedOut, quote: q.quote }, { swap: t.swap, direction: "other_to_sol", from, to: TON_TO_SOL_TO_ID, recipientAddress: recipient.address, refundAddress: refund.address, quote: q.quote }, now);
  if (!guard.ok) return json({ error: `${guard.error} The unfunded order expires on its own.`, reason: guard.reason }, 409);
  const unverified = () => json({ error: "The swap order couldn't be verified. Nothing was sent. The unfunded order expires on its own.", reason: "order_unverified" }, 502);
  if (!(await spendInstaswap(deps.now ?? Date.now(), deps.env))) return unverified();
  const st = await instaswap(`/swap/${encodeURIComponent(t.swap.id)}/status-lite`, { method: "GET", headers: { "X-Swap-Token": t.ownerToken, "X-Sub-Affiliate-Id": sub } }, deps.fetch);
  if (!st.ok) return unverified();
  const verified = verifyOtherToSolStatus({ swap: t.swap, recipientAddress: recipient.address, refundAddress: refund.address, minReceived: guard.minReceived }, st.json, deps.now ?? Date.now());
  if (!verified.ok) return json({ error: `${verified.error} The unfunded order expires on its own.`, reason: "order_unverified" }, 502);
  const swap = { ...t.swap, expiresAt: verified.expiresAt, etaSeconds: t.swap.etaSeconds ?? q.quote.etaSeconds };
  const statusToken = mintStatusToken();
  try {
    await getLedger().put({ id: swap.id, ref, statusTokenHash: statusToken.hash, amountSol: 0, amountDeposit: Number(swap.depositAmount), direction: "other_to_sol", from, depositUsd: q.quote.depositAmountUsd, feeUsd: q.quote.feeUsd, affiliateUsd: q.quote.affiliateUsd, subFeeUsd: sub ? q.quote.subFeeUsd : null, estimatedOut: guard.expectedOut, createdAt: now, state: "awaiting_deposit", updatedAt: now, ownerToken: t.ownerToken, subAffiliateId: sub, stateSource: "poll", to: TON_TO_SOL_TO_ID });
  } catch { console.warn("[xchain] other reverse ledger write failed"); return unverified(); }
  return json({ swap, quote: q.quote, ref, direction: "other_to_sol", from, to: TON_TO_SOL_TO_ID, recipientAddress: recipient.address, refundAddress: refund.address, minReceived: guard.minReceived, statusToken: statusToken.token });
}

/* ---------------- status ---------------- */

const STATUS_TTL_MS = 10_000;
const statusCache = new Map<string, { at: number; status: XchainStatus }>();

/**
 * GET /api/xchain/status?id=<txid>: trimmed status-lite. Sends the stored ownerToken (X-Swap-Token)
 * and the swap's sub-affiliate header. Polling fallback for the webhook; moves the log's state too.
 */
export async function handleStatus(request: Request, deps: Deps = {}): Promise<Response> {
  if (!affiliateId(deps.env)) return json(NOT_CONFIGURED, 503);
  const id = new URL(request.url).searchParams.get("id");
  if (!isSwapId(id)) return json({ error: "Bad swap id." }, 400);
  const now = deps.now ?? Date.now();
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const rec = await getLedger()
    .get(id)
    .catch(() => null);
  // L35: unknown id, or a new swap without its client-held status token,
  // reads nothing — the server no longer supplies the owner token to
  // whoever presents an id. Legacy records (no hash) keep polling.
  if (!rec || !statusTokenOk(request, rec.statusTokenHash)) return json({ error: "Swap not found." }, 404);
  const hit = statusCache.get(id);
  if (hit && now - hit.at < (isFinalState(hit.status.state) ? 300_000 : STATUS_TTL_MS)) {
    return json({ status: hit.status });
  }
  const denied = await guardXchain(request, "status", deps.now);
  if (denied) return denied;
  if (!(await spendInstaswap(now, deps.env))) {
    // Over the shared budget: answer from the log (kept current by the webhook) rather than calling out.
    if (rec) return json({ status: { id, state: rec.state, depositSeen: rec.state !== "awaiting_deposit", expectedOut: rec.estimatedOut, actualOut: null, expiresAt: null, depositTxUrl: null, payoutTxUrl: null } });
    return BUSY();
  }
  const u = await instaswap(
    `/swap/${encodeURIComponent(id)}/status-lite`,
    { method: "GET", headers: { "X-Swap-Token": rec?.ownerToken ?? null, "X-Sub-Affiliate-Id": rec?.subAffiliateId ?? null } },
    deps.fetch,
  );
  const status = u.ok ? trimStatus(id, u.json) : null;
  if (!status) return u.status === 404 ? json(upstreamError(u.json, "Swap not found."), 404) : upstreamFail(u, "Status unavailable. Try again shortly.");
  statusCache.set(id, { at: now, status });
  if (statusCache.size > 1_000) statusCache.delete(statusCache.keys().next().value!);
  if (status.state !== "unknown" && rec) {
    await getLedger()
      .setState(id, status.state, now, "poll")
      .catch(() => console.warn("[xchain] ledger state update failed"));
  }
  return json({ status });
}

/* ---------------- webhook ---------------- */

const WEBHOOK_MAX_BODY = 64 * 1024;

/**
 * POST /api/xchain/webhook: Instaswap swap state changes (register the URL in Partner CMS → Whitelisting →
 * Webhooks). Verifies X-Instaswap-Signature = "sha256=" + HMAC-SHA256(INSTASWAP_WEBHOOK_SECRET, raw body).
 * Updates the swap log's state and drops the status cache so the next poll is fresh. 404 when the secret is unset.
 */
export async function handleWebhook(request: Request, deps: Deps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const secret = env.INSTASWAP_WEBHOOK_SECRET?.trim();
  if (!secret) return json({ error: "Not found" }, 404);
  const now = deps.now ?? Date.now();
  const rate = await getRateStore().consume(now, [{ key: `xchain:webhook:${clientIp(request)}`, limit: 600, windowMs: 60_000 }]);
  if (!rate.ok) return json({ error: "slow down" }, 429);
  // M6: bound before HMAC, verify over the exact raw bytes.
  const read = await readBoundedBodyBytes(request, WEBHOOK_MAX_BODY);
  if (!read.ok) return json({ error: "Bad request" }, read.reason === "too-large" ? 413 : 400);
  const rawBytes = read.bytes;
  if (rawBytes.length === 0) return json({ error: "Bad request" }, 400);
  if (!verifyWebhookSignature(rawBytes, request.headers.get("x-instaswap-signature"), secret)) return json({ error: "Bad signature" }, 401);
  const raw = Buffer.from(rawBytes).toString("utf8");
  let payload: Record<string, unknown>;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object") throw new Error("not an object");
    payload = v as Record<string, unknown>;
  } catch {
    return json({ ok: true, ignored: "unparseable" });
  }
  // Accept the swap fields at the top level or under data/swap.
  const inner = [payload.data, payload.swap].find((x) => x && typeof x === "object") as Record<string, unknown> | undefined;
  const src = inner ?? payload;
  const id = [src.txid, src.id, payload.txid, payload.id].find(isSwapId);
  const state = normalizeState(src.state ?? src.status ?? payload.state ?? payload.status, src.expired ?? payload.expired);
  if (!id || state === "unknown") return json({ ok: true, ignored: "no swap state" });
  statusCache.delete(id);
  await getLedger()
    .setState(id, state, now, "webhook")
    .catch(() => console.warn("[xchain] ledger state update (webhook) failed"));
  return json({ ok: true });
}

/* ---------------- admin ---------------- */

/**
 * GET /api/xchain/admin?month=YYYY-MM  (Authorization: Bearer $XCHAIN_ADMIN_TOKEN)
 * Per-ref monthly totals and the 50% partner share of SolPortal's affiliate fee on completed swaps.
 * 404 when XCHAIN_ADMIN_TOKEN is unset. 20 attempts per IP per 10 minutes (reserved before the token check), then 429. Never returns tokens.
 */
export async function handleAdmin(request: Request, deps: Deps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  if (!adminConfigured(env)) return json({ error: "Not found" }, 404);
  const now = deps.now ?? Date.now();
  const ip = clientIp(request);
  // L17: reserve the attempt atomically BEFORE checking the token.
  // Peek-then-consume let a parallel burst all peek under the limit and
  // each get a guess. Attempts (success included) cap at 20/10min/IP;
  // wrong guesses can never exceed that in a burst.
  const gate = await getRateStore().consume(now, [{ key: `xchain:admin:attempt:${ip}`, limit: 20, windowMs: 600_000 }]);
  if (!gate.ok) return json({ error: "Too many attempts." }, 429, { "retry-after": String(gate.retryAfterSec) });
  if (!adminAuthorized(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const m = new URL(request.url).searchParams.get("month") ?? monthKey(now);
  if (!isMonthKey(m)) return json({ error: "month must be YYYY-MM" }, 400);
  const records = await getLedger().month(m);
  const { refs, totals } = summarizeMonth(records);
  return json({
    month: m,
    partnerShare: PARTNER_SHARE,
    note: "USD figures are the affiliate fee line from Instaswap's quote at swap creation, counted for completed swaps only. Swaps made under a sub-affiliate are also booked per sub-affiliate by Instaswap; reconcile with the Instaswap Partners Dashboard before paying out.",
    refs,
    totals,
  });
}
