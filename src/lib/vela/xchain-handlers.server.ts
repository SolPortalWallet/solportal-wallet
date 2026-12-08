// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Handlers behind /api/xchain/{quote,swap,status,webhook,admin}. Kept out of the route files so the
 * unit tests can call them with a fake fetch. Nothing here signs or sends a transaction: the client
 * sends SOL to the deposit address through the normal mainnet Send path.
 *
 * Instaswap walletless API v1.15 (base https://walletlessapi.instaswap.com):
 *   `to` is any Instaswap token id (ton.gram default; any id from GET /tokens-lite on a network the
 *   sheet supports — TON, Ethereum, BNB Chain, Bitcoin, Base). recipientAddress is checked for that
 *   network (validateXchainRecipient + strictRecipientCheck); anything else is 400 bad_target.
 *   POST /quote-lite  {affiliateId, from, to, amount, recipientAddress?, minMaxInfo}
 *   POST /swap-lite   {affiliateId, from, to, amount, recipientAddress, refundAddress, endUserIp?}
 *                     -> txid, ownerToken (shown once; stored server-side), depositAddress,
 *                        depositAmountExact, depositMemo, expiresAt
 *   GET  /swap/{txid}/status-lite   header X-Swap-Token: ownerToken
 *   Sub-affiliate swaps carry X-Sub-Affiliate-Id on quote, swap AND status (status 403s without it).
 */
import {
  XCHAIN_FROM,
  chainForXchainId,
  isBusyUpstream,
  isFinalState,
  isMonthKey,
  isSwapId,
  isXchainTarget,
  monthKey,
  normalizeState,
  parseRefCode,
  parseXchainAmount,
  parseXchainToId,
  resolveXchainTo,
  summarizeMonth,
  trimQuote,
  trimStatus,
  trimSwap,
  upstreamError,
  validateXchainRecipient,
  PARTNER_SHARE,
  type XchainQuote,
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
  loadInstaswapTokenIds,
  readJsonBody,
  spendInstaswap,
  subAffiliateFor,
  verifyWebhookSignature,
  type Upstream,
} from "@/lib/vela/xchain.server";
import { getRateStore } from "@/lib/rate-store";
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

/* ---------------- quote ---------------- */

const QUOTE_TTL_MS = 15_000;
/** Waits before each extra quote-lite try when Instaswap says the route is busy (two extra tries at most). */
export const QUOTE_BUSY_BACKOFF_MS = [1_500, 3_000] as const;
const quoteCache = new Map<string, { at: number; quote: XchainQuote }>();

export function clearXchainCaches(): void {
  quoteCache.clear();
  statusCache.clear();
  clearInstaswapTokenIds();
}

type QuoteResult = { quote: XchainQuote } | { fail: Response };

async function fetchQuote(aff: string, to: string, amount: string, sub: string | null, deps: Deps, recipientAddress?: string): Promise<QuoteResult> {
  const now = deps.now ?? Date.now();
  const key = `${to}|${amount}|${sub ?? ""}`;
  const hit = quoteCache.get(key);
  if (hit && now - hit.at < QUOTE_TTL_MS) return { quote: hit.quote };
  if (!(await spendInstaswap(now, deps.env))) return { fail: BUSY() };
  const call = () =>
    instaswap(
      "/quote-lite",
      {
        method: "POST",
        body: { affiliateId: aff, from: XCHAIN_FROM, to, amount, minMaxInfo: true, ...(recipientAddress ? { recipientAddress } : {}) },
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
  const quote = u.ok ? trimQuote(amount, u.json) : null;
  if (!quote) return { fail: u.ok ? json({ error: "Quote unavailable. Try again shortly." }, 502) : upstreamFail(u, "Quote unavailable. Try again shortly.") };
  quoteCache.set(key, { at: now, quote });
  if (quoteCache.size > 300) quoteCache.delete(quoteCache.keys().next().value!);
  return { quote };
}

const BAD_TARGET = () => json({ error: "That coin isn't supported for this swap.", reason: "bad_target" }, 400);

/** Format gate, then the cached token list — skipped for the curated targets, which are always valid. */
async function resolveTo(v: unknown, deps: Deps): Promise<string | null> {
  const raw = parseXchainToId(v);
  if (!raw) return null;
  if (isXchainTarget(raw)) return raw;
  return resolveXchainTo(raw, await loadInstaswapTokenIds(deps.fetch, deps.now));
}

/** POST /api/xchain/quote {amount, to?, ref?}: live SOL -> target-coin estimate (GRAM when `to` is omitted) with fees, ETA and the route minimum. */
export async function handleQuote(request: Request, deps: Deps = {}): Promise<Response> {
  const aff = affiliateId(deps.env);
  if (!aff) return json(NOT_CONFIGURED, 503);
  const denied = await guardXchain(request, "quote", deps.now);
  if (denied) return denied;
  const body = await readJsonBody(request);
  const to = await resolveTo(body?.to, deps);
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
 * POST /api/xchain/swap {amount, to?, recipientAddress (on the target's network), refundAddress (the user's SOL address), ref?}
 * Creates the Instaswap order and returns its id, deposit address, exact deposit amount, memo and expiry.
 * The ownerToken is stored server-side with the swap log entry and never returned.
 */
export async function handleSwap(request: Request, deps: Deps = {}): Promise<Response> {
  const aff = affiliateId(deps.env);
  if (!aff) return json(NOT_CONFIGURED, 503);
  const denied = await guardXchain(request, "swap", deps.now);
  if (denied) return denied;
  const body = await readJsonBody(request);
  if (!body) return json({ error: "Bad request." }, 400);
  const to = await resolveTo(body.to, deps);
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

  // Quote first (cached up to 15 s): the log's fee/affiliate figures come from the server's own quote, never the client.
  const q = await fetchQuote(aff, to, amount, sub, deps);
  if ("fail" in q) return q.fail;
  if (q.quote.minAmountSol !== null && Number(amount) < q.quote.minAmountSol) {
    return json({ error: `Minimum for this route is about ${q.quote.minAmountSol.toFixed(4)} SOL.`, reason: "minimum" }, 422);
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
  const t = trimSwap(amount, u.json);
  if (!t.ok) return json({ error: t.error }, 502);

  try {
    await getLedger().put({
      id: t.swap.id,
      ref,
      amountSol: Number(t.swap.depositAmount),
      depositUsd: q.quote.depositAmountUsd,
      feeUsd: q.quote.feeUsd,
      affiliateUsd: q.quote.affiliateUsd,
      subFeeUsd: sub ? q.quote.subFeeUsd : null,
      estimatedOut: t.swap.estimatedOut ?? q.quote.estimatedOut,
      createdAt: now,
      state: "awaiting_deposit",
      updatedAt: now,
      ownerToken: t.ownerToken,
      subAffiliateId: sub,
      stateSource: "poll",
      to,
    });
  } catch {
    // Logging must never block a user's swap; the Instaswap Partners Dashboard is the source of truth for payouts.
    console.warn("[xchain] ledger write failed");
  }
  return json({
    swap: { ...t.swap, estimatedOut: t.swap.estimatedOut ?? q.quote.estimatedOut, etaSeconds: t.swap.etaSeconds ?? q.quote.etaSeconds },
    quote: q.quote,
    ref,
    to,
  });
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
  const hit = statusCache.get(id);
  if (hit && now - hit.at < (isFinalState(hit.status.state) ? 300_000 : STATUS_TTL_MS)) return json({ status: hit.status });
  const denied = await guardXchain(request, "status", deps.now);
  if (denied) return denied;
  const rec = await getLedger()
    .get(id)
    .catch(() => null);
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
  const raw = await request.text().catch(() => "");
  if (!raw || raw.length > WEBHOOK_MAX_BODY) return json({ error: "Bad request" }, 400);
  if (!verifyWebhookSignature(raw, request.headers.get("x-instaswap-signature"), secret)) return json({ error: "Bad signature" }, 401);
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
 * 404 when XCHAIN_ADMIN_TOKEN is unset. 5 wrong tokens per IP per 10 minutes, then 429. Never returns tokens.
 */
export async function handleAdmin(request: Request, deps: Deps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  if (!adminConfigured(env)) return json({ error: "Not found" }, 404);
  const now = deps.now ?? Date.now();
  const ip = clientIp(request);
  const gate = await getRateStore().peek(now, [{ key: `xchain:admin:fail:${ip}`, limit: 5, windowMs: 600_000 }]);
  if (!gate.ok) return json({ error: "Too many attempts." }, 429, { "retry-after": String(gate.retryAfterSec) });
  if (!adminAuthorized(request, env)) {
    await getRateStore().consume(now, [{ key: `xchain:admin:fail:${ip}`, limit: 5, windowMs: 600_000 }]);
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
