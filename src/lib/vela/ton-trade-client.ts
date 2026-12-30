// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Executing one DeDust TON <-> pinned jetton trade (id only) from the browser (Telegram
 * ONLY, Joe 2026-12-12: prepare and execute both require the server-verified
 * Telegram launch, mini-app.ts — not the spoofable hash UI hint — the entry
 * button mounts only on that verified launch, the session signer in mainnet.ts
 * re-checks it, TON Connect DEX opcodes stay refused, and the extension does
 * not import this or the signer). Residual: initData is replayable inside its
 * accepted hour, and a person replaying their own genuine launch still needs
 * unlock and review; the gate proves a genuine Telegram launch, not a device. Same rules as every TON send here: one
 * signed broadcast, an ambiguous broadcast is never retried or rebuilt, throws
 * are pre-broadcast (nothing sent), and a landed outer message alone is NEVER
 * success — send mode 3 ignores action errors and the pool can reject/refund,
 * so "confirmed" also needs the settlement proof below (jetton -> TON: the
 * native vault's payout for this trade's query id, never a TON balance move).
 * A rejected trade can look
 * exactly like no change, so that outcome is unknown ("check activity"), never
 * failed-and-retry.
 *
 * Before signing the quote is taken AGAIN, fresh: if the new minimum is below
 * the reviewed minimum the trade refuses and the user reviews the new price.
 * The signer is given the reviewed estimate, so the on-chain limit is exactly
 * the reviewed minimum even when the re-quote improved.
 */
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { telegramLaunch, telegramSigningAllowed, type TelegramLaunchResult } from "@/lib/telegram/mini-app";
import { QUOTE_FRESH_MS, dedustQuoteSanity, type DedustQuote } from "@/lib/vela/dedust-quote";
import { evaluateStonfiQuote, type StonfiQuote } from "@/lib/vela/stonfi-quote";
import { formatTon, tonAddressIdentity } from "@/lib/vela/ton-parse";
import { formatPinnedUnits } from "@/lib/vela/ton-jetton-registry";
import {
  DEDUST_FACTORY, DEDUST_JETTON_ATTACH_NANO, DEDUST_NATIVE_GAS_NANO, DEDUST_NATIVE_VAULT,
  DEDUST_TRADE_CAP_TON, STONFI_BUY_GAS_NANO, STONFI_JETTON_ATTACH_NANO,
  assertDedustTradeCap, dedustMinimumOut, marketSellOverCap, tradableJetton,
  type DedustDirection, type TradableJetton, type TradableJettonId,
} from "@/lib/vela/mainnet-core";
import {
  TON_FEE_RESERVE_NANO, tonConfirmation, tonMatchingTx, tonValidUntil, type TonLandedTx,
} from "@/lib/vela/ton-send";
import { fetchPinnedJettonWallet, type UsdtWallet } from "@/lib/vela/ton-jetton-client";
import {
  TON_NOT_SENT_MESSAGE, TON_REJECTED_MESSAGE, beginTonSend, broadcastTonBoc, checkedTonFeeNano, endTonSend, tonSendApi,
  type SignedTonMessage, type TonSendApi, type TonTransferPhase, type TonWalletState,
} from "@/lib/vela/ton-send-client";
import {
  TON_LOCK_EXPIRY_RECHECK_MS, sendLockExpiryCandidate, sendLockResolved, sendLockSeqnoAdvanced,
  tonSendLocks, type SendLocks, type UnknownSendLock,
} from "@/lib/vela/ton-send-lock";

export type TradeQuote = (DedustQuote & { pool: string; vault: string; factory: string }) | (StonfiQuote & { pool: string; router: string });
export type QuoteApi = (body: Record<string, unknown>) => Promise<unknown>;
export type SignedTrade = SignedTonMessage & { destination: string; valueNano: string; minimumOut: string };

const quoteApiFor = (venue: "dedust" | "stonfi"): QuoteApi => async (body) => {
  const res = await fetch(venue === "stonfi" ? "/api/stonfi-quote" : "/api/dedust-quote", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok || !j) throw new Error(j?.error ?? `Couldn't get a ${venue === "stonfi" ? "STON.fi" : "DeDust"} quote right now. Nothing was sent.`);
  return j;
};

const digits = (v: unknown): v is string => typeof v === "string" && /^\d{1,40}$/.test(v);

/**
 * A quote answer is untrusted until it matches the request and the pins
 * exactly: same direction/input/slippage, pinned factory/pool/vault, minimum
 * recomputed locally, caps, fee/impact/reserve consistency recomputed locally
 * (dedustQuoteSanity — a server or RPC understating the output against its
 * own reserves refuses here too, not only on the server), and — when nowMs is
 * given — fresh (30 s, with 5 s of device/server clock skew). Anything else
 * refuses before signing.
 */
export function checkedTradeQuote(raw: unknown, request: { jettonId: TradableJettonId; direction: DedustDirection; amountIn: bigint; slippageBps: number }, nowMs: number | null): TradeQuote {
  const q = raw as (DedustQuote & { pool: string; vault: string; factory: string }) | null;
  const entry = tradableJetton(request.jettonId);
  if (!entry) throw new Error("That token isn't tradable here. Nothing was sent.");
  if (entry.venue === "stonfi") {
    const sq = raw as (StonfiQuote & { pool: string; router: string }) | null;
    // Recompute the whole quote from its own reserves and the pins: a server
    // understating output, changing fees, or naming another pool refuses.
    const local = sq && digits(sq.reserveIn) && digits(sq.reserveOut) && Number.isFinite(sq.quotedAtMs)
      ? evaluateStonfiQuote({ request, reserveIn: BigInt(sq.reserveIn), reserveOut: BigInt(sq.reserveOut), lpFeeBps: entry.lpFeeBps, protocolFeeBps: entry.protocolFeeBps, quotedAtMs: sq.quotedAtMs, nowMs: sq.quotedAtMs })
      : null;
    if (!sq || !local || sq.pool !== entry.pool || sq.router !== entry.router ||
      (nowMs !== null && (nowMs - sq.quotedAtMs > QUOTE_FRESH_MS || sq.quotedAtMs - nowMs > 5_000)) ||
      Object.entries(local).some(([k, v]) => JSON.stringify((sq as unknown as Record<string, unknown>)[k]) !== JSON.stringify(v)))
      throw new Error("That quote didn't check out. Nothing was sent — try again.");
    return sq;
  }
  const vault = request.direction === "TON_TO_JETTON" ? DEDUST_NATIVE_VAULT : entry.jettonVault;
  if (
    !q || q.kind !== "given_in" || q.hops !== 1 || q.jettonId !== entry.id || q.direction !== request.direction ||
    q.amountIn !== request.amountIn.toString() || q.slippageBps !== request.slippageBps ||
    q.factory !== DEDUST_FACTORY || q.pool !== entry.pool || q.vault !== vault ||
    !digits(q.amountOut) || !digits(q.minimumOut) || !digits(q.tradeFee) ||
    !digits(q.reserveIn) || !digits(q.reserveOut) || !digits(q.priceImpactBps) || !digits(q.inputReserveBps) ||
    q.caps?.ton !== DEDUST_TRADE_CAP_TON || q.caps?.jettonUnits !== entry.jettonCapUnits.toString() || BigInt(q.amountOut ?? "0") >= 2n ** 64n ||
    !Number.isFinite(q.quotedAtMs) || q.expiresAtMs !== q.quotedAtMs + QUOTE_FRESH_MS ||
    (nowMs !== null && (nowMs - q.quotedAtMs > QUOTE_FRESH_MS || q.quotedAtMs - nowMs > 5_000)) ||
    dedustMinimumOut(BigInt(q.amountOut), request.slippageBps)?.toString() !== q.minimumOut
  ) throw new Error("That quote didn't check out. Nothing was sent — try again.");
  const sanity = dedustQuoteSanity({
    amountIn: request.amountIn, amountOut: BigInt(q.amountOut), tradeFee: BigInt(q.tradeFee),
    reserveIn: BigInt(q.reserveIn), reserveOut: BigInt(q.reserveOut),
  });
  if (marketSellOverCap(request.direction, BigInt(q.amountOut))) throw new Error("That quote didn't check out. Nothing was sent — try again.");
  if (!sanity || sanity.priceImpactBps !== q.priceImpactBps || sanity.inputReserveBps !== q.inputReserveBps)
    throw new Error("That quote didn't check out. Nothing was sent — try again.");
  return q;
}

export async function fetchTradeQuote(
  request: { jettonId: TradableJettonId; direction: DedustDirection; amountIn: bigint; slippageBps: number },
  deps: { quoteApi?: QuoteApi; nowMs?: () => number } = {},
): Promise<TradeQuote> {
  let raw: unknown;
  try {
    raw = await (deps.quoteApi ?? quoteApiFor(tradableJetton(request.jettonId)?.venue ?? "dedust"))({
      jettonId: request.jettonId, direction: request.direction, amountUnits: request.amountIn.toString(), slippageBps: request.slippageBps,
    });
  } catch (e) {
    // A dropped fetch is a TypeError (iOS: "Load failed"), never shown raw.
    // A server answer is a plain Error and keeps its own words.
    if (e instanceof TypeError) throw new Error("Couldn't get a quote — connection dropped. Nothing sent. Try again.");
    throw e;
  }
  return checkedTradeQuote(raw, request, deps.nowMs?.() ?? Date.now());
}

/**
 * Why these balances cannot fund the trade, or null. Pure, and every figure
 * is computed from the gas/reserve constants the signer path actually uses
 * (STON.fi 0.31 buy / 0.30 sell, DeDust 0.25 / 0.30, plus the 0.05 outer
 * network-fee reserve) — gas is not lowered to make a small balance fit.
 * This is a value, not a throw, so prepare can still show the real quote
 * as quote-only; execute re-reads balances and refuses on it before any
 * re-quote or signing, so a tampered review object buys nothing.
 */
export function tradeBalanceError(entry: TradableJetton, direction: DedustDirection, amountIn: bigint, tonNano: bigint, jetton: UsdtWallet): string | null {
  const venue = entry.venue === "stonfi" ? "STON.fi" : "DeDust";
  const gram = (n: bigint) => `${formatTon(n.toString())} GRAM`;
  if (direction === "TON_TO_JETTON") {
    const gas = entry.venue === "stonfi" ? STONFI_BUY_GAS_NANO : DEDUST_NATIVE_GAS_NANO;
    const total = amountIn + gas + TON_FEE_RESERVE_NANO;
    return tonNano < total
      ? `Not enough GRAM. You need ${gram(total)} in total (${formatTon(amountIn.toString())} trade + ${formatTon(gas.toString())} ${venue} gas + ${formatTon(TON_FEE_RESERVE_NANO.toString())} network-fee reserve); you have ${gram(tonNano)}. Nothing was sent.`
      : null;
  }
  // Sell: name the coin shortfall and the gas shortfall together, so fixing
  // one does not just reveal the other on the next tap.
  const parts: string[] = [];
  const held = jetton.deployed ? BigInt(jetton.units) : 0n;
  if (held < amountIn)
    parts.push(`Not enough ${entry.symbol}: you need ${formatPinnedUnits(amountIn.toString(), entry.decimals)} ${entry.symbol}; you have ${formatPinnedUnits(held.toString(), entry.decimals)} ${entry.symbol}.`);
  const gas = entry.venue === "stonfi" ? STONFI_JETTON_ATTACH_NANO : DEDUST_JETTON_ATTACH_NANO;
  const total = gas + TON_FEE_RESERVE_NANO;
  if (tonNano < total)
    parts.push(`Not enough GRAM for gas. You need ${gram(total)} in total (${formatTon(gas.toString())} ${venue} gas + ${formatTon(TON_FEE_RESERVE_NANO.toString())} network-fee reserve); you have ${gram(tonNano)}.`);
  return parts.length ? `${parts.join(" ")} Nothing was sent.` : null;
}

/** DeDust TL-B payout#474f86cf query_id:uint64 payload:(Maybe ^Cell) (official docs). */
export const DEDUST_PAYOUT_OPCODE = 0x474f86cf;

/**
 * The native vault's payout for THIS trade, or null. Semantics verified
 * 2026-12-12 against live mainnet DeDust traffic (read-only Toncenter, no
 * funds), not assumed: in 42 pinned-pool payouts the pool's instruction to
 * the pinned native vault carried the swap's query id and output amount, and
 * the vault's single outgoing payout#474f86cf carried the SAME query id with
 * value = output + leftover gas (always above the output, never below); the
 * query id traced unchanged transfer_notification -> USDT vault -> pool ->
 * native vault -> recipient (46/46 and 42/42), and TEP-74 makes the
 * notification's query id the transfer's — the one this client signed. The
 * rejected shape was in the same traffic (5 USDT-in pool transactions with no
 * swap event): the pool's only outgoing message paid the input back through
 * the USDT vault, the native vault never touched. So confirmation requires a transaction
 * after the outer message landed whose incoming message is that payout —
 * pinned native vault, payout opcode, this trade's random query id, value at
 * least the signed minimum (the pool itself enforces the minimum on the
 * output; the value check guards a mismatched or lying answer). Gas refunds,
 * excesses, bounces and concurrent transfers carry none of that together.
 */
export function dedustTonPayout(txs: TonLandedTx[], afterLt: string, queryId: bigint, minimumOut: bigint): TonLandedTx | null {
  const vault = tonAddressIdentity(DEDUST_NATIVE_VAULT);
  if (!vault || !/^\d{1,30}$/.test(afterLt)) return null;
  return txs.find((t) =>
    /^\d{1,30}$/.test(t.lt) && BigInt(t.lt) > BigInt(afterLt) &&
    t.inMsg?.source !== null && t.inMsg?.source !== undefined && tonAddressIdentity(t.inMsg.source) === vault &&
    t.inMsg.opcode === DEDUST_PAYOUT_OPCODE && t.inMsg.queryId === queryId.toString() &&
    digits(t.inMsg.valueNano) && BigInt(t.inMsg.valueNano) >= minimumOut,
  ) ?? null;
}

/**
 * STON.fi sell payout, live-traffic proven 2026-12-13 (one real sell trace
 * per pinned pool, read-only): the router's pTON wallet pays the user a
 * pTON transfer#01f3835d carrying THIS trade's query id, value = output +
 * leftover gas (never below the output the pool enforced min_out on). A
 * sell refund returns the jetton, never this; excesses/bounces carry other
 * opcodes/sources. Router ignores pay_to exit code and the final transfer
 * has no swap_ok, so this bound payout + jetton drop is the proof — TON
 * balance movement alone never is.
 */
export function stonfiTonPayout(txs: TonLandedTx[], afterLt: string, queryId: bigint, minimumOut: bigint, routerPtonWallet: string): TonLandedTx | null {
  const wallet = tonAddressIdentity(routerPtonWallet);
  if (!wallet || !/^\d{1,30}$/.test(afterLt)) return null;
  return txs.find((t) =>
    /^\d{1,30}$/.test(t.lt) && BigInt(t.lt) > BigInt(afterLt) &&
    t.inMsg?.source !== null && t.inMsg?.source !== undefined && tonAddressIdentity(t.inMsg.source) === wallet &&
    t.inMsg.opcode === 0x01f3835d && t.inMsg.queryId === queryId.toString() &&
    digits(t.inMsg.valueNano) && BigInt(t.inMsg.valueNano) >= minimumOut,
  ) ?? null;
}

/**
 * Settlement proof, outer message landed first. TON -> jetton: the jetton up by at
 * least the on-chain minimum (residual, plainly: a concurrent incoming
 * transfer (likelier for airdropped memes than USDT) can satisfy that leg while the pool rejected — it proves the
 * wallet ended where a filled trade leaves it, not which contract paid).
 * Jetton -> TON: the jetton drop AND the native vault's payout for this trade's
 * query id (dedustTonPayout). A TON balance leg is deliberately NOT proof
 * here (adversarial review 2026-12-12, blocking): the fee reserve slack plus
 * gas/excess refunds credit enough TON that a small or rejected trade read as
 * settled. No proof by the deadline is unknown, never a retry invite.
 */
export function tradeConfirmation(args: {
  outer: "confirmed" | "failed" | "pending" | "expired" | "unknown";
  direction: DedustDirection;
  amountIn: bigint;
  minimumOut: bigint;
  beforeJettonUnits: bigint;
  currentJettonUnits: bigint | null;
  /** Jetton -> TON only: dedustTonPayout found this trade's payout. */
  payout: boolean;
  deadlineSeconds: number;
  nowSeconds: number;
}): "confirmed" | "failed" | "pending" | "expired" | "unknown" {
  if (args.outer === "confirmed" && args.currentJettonUnits !== null) {
    if (args.direction === "TON_TO_JETTON" && args.currentJettonUnits - args.beforeJettonUnits >= args.minimumOut) return "confirmed";
    if (args.direction === "JETTON_TO_TON" && args.payout && args.beforeJettonUnits - args.currentJettonUnits >= args.amountIn)
      return "confirmed";
  }
  if (args.outer === "expired" || args.outer === "failed") return args.outer;
  if (args.nowSeconds > args.deadlineSeconds) return "unknown";
  return "pending";
}

export type TradeInput = { from: string; jettonId: TradableJettonId; direction: DedustDirection; amountIn: bigint; slippageBps: number };
/** balanceError non-null is quote-only: the quote is real, Confirm must stay disabled. Execute never trusts this copy — it re-reads. */
export type PreparedTrade = TradeInput & { quote: TradeQuote; state: TonWalletState; jetton: UsdtWallet; balanceError: string | null };
export type TradeDeps = {
  api?: TonSendApi;
  quoteApi?: QuoteApi;
  sign?: (args: {
    jettonId: TradableJettonId; direction: DedustDirection; amountIn: bigint; estimatedOut: bigint; slippageBps: number;
    queryId: bigint; seqno: number; validUntil: number; deadline: number; deploy: boolean;
  }) => Promise<SignedTrade>;
  sleep?: (ms: number) => Promise<void>;
  nowSeconds?: () => number;
  nowMs?: () => number;
  queryId?: () => bigint;
  /** Injectable for tests; the app always uses the server-verified launch. */
  launch?: () => Promise<TelegramLaunchResult>;
  /** Persistent send lock (audit M14); defaults to the shared tonSendLocks book. */
  locks?: SendLocks;
};

export const TRADE_LOCKED_MESSAGE =
  "An earlier TON message is still unconfirmed. Refresh TON activity first. Nothing was sent.";

/** Telegram only: a verified launch or nothing happens — web, spoofed hash, latched reload and outage all refuse. */
async function assertVerifiedTelegram(deps: TradeDeps): Promise<void> {
  const launch = await (deps.launch ?? telegramLaunch)().catch(() => null);
  if (!launch || !telegramSigningAllowed(launch.state))
    throw new Error("GRAM jetton trading is inside Telegram only. Open SolPortal in Telegram. Nothing was sent.");
}

function checkedInput(input: TradeInput): TradableJetton {
  const entry = tradableJetton(input.jettonId);
  if (!entry || (input.direction !== "TON_TO_JETTON" && input.direction !== "JETTON_TO_TON"))
    throw new Error("Only GRAM with a coin SolPortal trades is available. Nothing was sent.");
  assertDedustTradeCap(entry, input.direction, input.amountIn);
  if (dedustMinimumOut(10_000n, input.slippageBps) === null) throw new Error("Slippage must be between 0% and 1%.");
  return entry;
}

async function fresh(api: TonSendApi, input: TradeInput, entry: TradableJetton) {
  let state: TonWalletState;
  try {
    state = (await api({ action: "state", address: input.from })) as TonWalletState;
  } catch (e) {
    // Dropped fetch (iOS TypeError "Load failed") in plain words; a server
    // Error keeps its own message.
    if (e instanceof TypeError) throw new Error("Couldn't read your GRAM balance — connection dropped. Nothing sent. Try again.");
    throw e;
  }
  if (state.state === "frozen") throw new Error("This TON account is frozen, so it can't trade.");
  // Selected asset only, sequential and paced server-side (#216) — never all
  // pinned balances at once. This read also re-proves the local derivation
  // against the master before the signer derives the same wallet.
  const jetton = await fetchPinnedJettonWallet(entry.id, input.from, api);
  if (!jetton) throw new Error(`Couldn't read the ${entry.symbol} balance. Nothing was sent.`);
  // Frozen/unreadable above still refuse outright — no quote is shown for a
  // wallet we could not read. A readable short balance is returned instead.
  return { state, jetton, balanceError: tradeBalanceError(entry, input.direction, input.amountIn, BigInt(state.balanceNano), jetton) };
}

/** Fresh quote + wallet state for the review screen. Signs nothing. The quote is fetched even when the balance is short (quote-only review); only frozen/unreadable wallets refuse before it. */
export async function prepareDedustTrade(input: TradeInput, deps: TradeDeps = {}): Promise<PreparedTrade> {
  await assertVerifiedTelegram(deps);
  if ((deps.locks ?? tonSendLocks).read(input.from).locked) throw new Error(TRADE_LOCKED_MESSAGE);
  const entry = checkedInput(input);
  const { state, jetton, balanceError } = await fresh(deps.api ?? tonSendApi, input, entry);
  const quote = await fetchTradeQuote(input, deps);
  return { ...input, quote, state, jetton, balanceError };
}

export type TradeResult = { status: "confirmed"; hash: string } | { status: "failed" | "expired" | "unknown" };

/**
 * Re-quote, sign once, broadcast once, then poll for the balance proof.
 * A throw means nothing was sent (moved price/wallet, fee, explicit refusal);
 * "unknown" may have filled, rejected or refunded and must never be resent.
 */
export async function executeDedustTrade(
  input: PreparedTrade & { onPhase?: (p: TonTransferPhase) => void },
  deps: TradeDeps = {},
): Promise<TradeResult> {
  if (!beginTonSend()) throw new Error("A TON send is already in progress. Nothing was sent.");
  const locks = deps.locks ?? tonSendLocks;
  let armed: UnknownSendLock | null = null;
  const api = deps.api ?? tonSendApi;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  try {
    await assertVerifiedTelegram(deps);
    if (locks.read(input.from).locked) throw new Error(TRADE_LOCKED_MESSAGE);
    const entry = checkedInput(input);
    // The reviewed quote must be the one for this exact trade, pins included.
    checkedTradeQuote(input.quote, input, null); // age is settled by the fresh re-quote below
    input.onPhase?.("signing");
    const { state, jetton, balanceError } = await fresh(api, input, entry);
    // The fresh re-read decides, never input.balanceError (a tampered or
    // stale review can claim null): refuse before the seqno check, the
    // re-quote and any signing.
    if (balanceError) throw new Error(balanceError);
    if (state.seqno !== input.state.seqno || state.state !== input.state.state)
      throw new Error("The wallet changed since review. Nothing was sent — check activity and try again.");
    const requote = await fetchTradeQuote(input, deps);
    if (BigInt(requote.minimumOut) < BigInt(input.quote.minimumOut))
      throw new Error("The price moved since review. Nothing was sent — review the new quote.");
    const validUntil = tonValidUntil(state.syncUtime, nowSeconds());
    const deadline = validUntil + 120; // pool may settle after the outer lands; signer re-bounds
    // Full random 64-bit query id: jetton -> TON confirmation binds the native
    // vault's payout to it, so it must not be guessable or collidable with
    // another app's scheme. Zero is re-rolled (other senders use 0 freely).
    const queryId = deps.queryId?.() ?? (() => {
      let id = 0n;
      while (id === 0n) id = crypto.getRandomValues(new BigUint64Array(1))[0]!;
      return entry.venue === "stonfi" ? (id & (2n ** 63n - 1n)) || 1n : id; // STON.fi API query_id is int64
    })();
    const sign = deps.sign ?? (async (args) => { const m = await loadMainnet(); return entry.venue === "stonfi" ? m.signStonfiTrade(args) : m.signDedustTrade(args); });
    const signed = await sign({
      jettonId: entry.id, direction: input.direction, amountIn: input.amountIn, estimatedOut: BigInt(input.quote.amountOut),
      slippageBps: input.slippageBps, queryId, seqno: state.seqno, validUntil, deadline,
      deploy: state.state === "uninitialized",
    });
    const destination = input.direction !== "TON_TO_JETTON" ? jetton.jettonWallet
      : entry.venue === "stonfi" ? entry.routerPtonWallet : DEDUST_NATIVE_VAULT;
    const value = input.direction === "TON_TO_JETTON"
      ? input.amountIn + (entry.venue === "stonfi" ? STONFI_BUY_GAS_NANO : DEDUST_NATIVE_GAS_NANO)
      : entry.venue === "stonfi" ? STONFI_JETTON_ATTACH_NANO : DEDUST_JETTON_ATTACH_NANO;
    if (signed.from !== input.from || signed.destination !== destination || signed.valueNano !== value.toString() || signed.minimumOut !== input.quote.minimumOut)
      throw new Error("Trade mismatch. Nothing was sent.");
    if ((await checkedTonFeeNano(api, input.from, signed, sleep)) > TON_FEE_RESERVE_NANO)
      throw new Error("The estimated network fee is unusually high, so nothing was sent.");
    // Audit M14: persistent lock BEFORE the one broadcast, same book/rules as GRAM
    // sends and staking (same wallet seqno). A reload after an ambiguous broadcast
    // finds the lock and cannot duplicate the trade; a refused write aborts.
    if (locks.read(input.from).locked) throw new Error(TRADE_LOCKED_MESSAGE);
    const record: UnknownSendLock = { v: 2, from: input.from, asset: "GRAM", seqno: state.seqno, validUntil };
    if (!locks.set({ from: input.from, asset: "GRAM", seqno: state.seqno, validUntil })) {
      locks.clearIfSame(input.from, record);
      throw new Error("Couldn't save the safety lock on this device. Nothing was sent.");
    }
    armed = record;
    input.onPhase?.("sending");
    const outcome = await broadcastTonBoc(api, signed.boc);
    // Provably not sent (server budget denied it before Toncenter): a clean
    // refusal, never the ambiguous unknown a lost/upstream answer gets.
    if (outcome === "not_sent" || outcome === "rejected") {
      locks.clearIfSame(input.from, armed); armed = null;
      throw new Error(outcome === "not_sent" ? TON_NOT_SENT_MESSAGE : TON_REJECTED_MESSAGE);
    }
    input.onPhase?.(outcome === "accepted" ? "confirming" : "confirming_unknown");
    // Pool settlement is asynchronous and the deadline runs past outer expiry:
    // allow 3 minutes beyond it before unknown. 8 s polls keep one trade inside
    // the shared Toncenter budget (confirm 3 + jetton 3 units a poll).
    const pollUntil = deadline + 180;
    for (;;) {
      const c = (await api({ action: "confirm", address: input.from, baselineLt: state.lastLt }).catch(() => ({ seqno: null, txs: [], windowComplete: false, balanceNano: null }))) as { seqno: number | null; txs: TonLandedTx[]; windowComplete?: boolean; balanceNano?: string | null };
      const matched = tonMatchingTx(c.txs, state.lastLt, destination, value, signed.bodyHash);
      const outer = tonConfirmation({ signedSeqno: state.seqno, currentSeqno: c.seqno, matched: Boolean(matched), validUntil, nowSeconds: nowSeconds(), windowComplete: c.windowComplete === true });
      const current = matched ? await fetchPinnedJettonWallet(entry.id, input.from, api) : null;
      const status = tradeConfirmation({
        outer, direction: input.direction, amountIn: input.amountIn, minimumOut: BigInt(input.quote.minimumOut),
        beforeJettonUnits: BigInt(jetton.units),
        currentJettonUnits: current ? BigInt(current.units) : null,
        // After the outer message's own lt: the payout cannot precede it.
        payout: matched !== null && input.direction === "JETTON_TO_TON" &&
          (entry.venue === "stonfi"
            ? stonfiTonPayout(c.txs, matched.lt, queryId, BigInt(input.quote.minimumOut), entry.routerPtonWallet)
            : dedustTonPayout(c.txs, matched.lt, queryId, BigInt(input.quote.minimumOut))) !== null,
        deadlineSeconds: pollUntil, nowSeconds: nowSeconds(),
      });
      if (status === "confirmed") {
        locks.clearIfSame(input.from, armed); armed = null;
        return { status, hash: matched!.hash };
      }
      if (status === "failed") {
        locks.clearIfSame(input.from, armed); armed = null;
        return { status };
      }
      // "expired" (device clock) and "unknown" keep the lock: only chain proof clears it.
      if (status !== "pending") return { status };
      await sleep(8_000);
    }
  } finally {
    void armed; // a kept lock is intentional on unknown/expired/throw-after-arm
    endTonSend();
  }
}

/** Chain-proof Refresh for a kept trade lock, same two-read expiry rule as Send/staking. */
export async function refreshTradeLock(from: string, deps: TradeDeps = {}): Promise<"cleared" | "locked" | "corrupt"> {
  const api = deps.api ?? tonSendApi;
  const locks = deps.locks ?? tonSendLocks;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const held = locks.read(from);
  if (!held.locked) return "cleared";
  if (!held.lock) return "corrupt";
  const readState = async () => {
    const st = (await api({ action: "state", address: from }).catch(() => null)) as TonWalletState | null;
    return st && Number.isSafeInteger(st.seqno) ? { seqno: st.seqno, syncUtime: st.syncUtime } : null;
  };
  const first = await readState();
  if (!first) return "locked";
  if (!sendLockSeqnoAdvanced(held.lock, first)) {
    if (!sendLockExpiryCandidate(held.lock, first)) return "locked";
    await sleep(TON_LOCK_EXPIRY_RECHECK_MS);
    const second = await readState();
    if (!sendLockResolved(held.lock, first, second)) return "locked";
  }
  return locks.clearIfSame(from, held.lock) === "cleared" ? "cleared" : "locked";
}
