// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Executing one DeDust TON <-> official USDT trade from the browser (Telegram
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
 * so "confirmed" also needs the settlement proof below (USDT -> TON: the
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
import { tonAddressIdentity } from "@/lib/vela/ton-parse";
import {
  DEDUST_FACTORY, DEDUST_JETTON_ATTACH_NANO, DEDUST_NATIVE_GAS_NANO, DEDUST_NATIVE_VAULT, DEDUST_POOL,
  DEDUST_TRADE_CAP_NANO, DEDUST_TRADE_CAP_TON, DEDUST_TRADE_CAP_USDT, DEDUST_TRADE_CAP_USDT_UNITS,
  DEDUST_USDT_VAULT, dedustMinimumOut, type DedustDirection,
} from "@/lib/vela/mainnet-core";
import {
  TON_FEE_RESERVE_NANO, tonConfirmation, tonMatchingTx, tonValidUntil, type TonLandedTx,
} from "@/lib/vela/ton-send";
import { fetchUsdtWallet, type UsdtWallet } from "@/lib/vela/ton-jetton-client";
import {
  beginTonSend, checkedTonFeeNano, endTonSend, tonSendApi,
  type SignedTonMessage, type TonSendApi, type TonTransferPhase, type TonWalletState,
} from "@/lib/vela/ton-send-client";

export type TradeQuote = DedustQuote & { pool: string; vault: string; factory: string };
export type QuoteApi = (body: Record<string, unknown>) => Promise<unknown>;
export type SignedTrade = SignedTonMessage & { destination: string; valueNano: string; minimumOut: string };

const dedustQuoteApi: QuoteApi = async (body) => {
  const res = await fetch("/api/dedust-quote", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok || !j) throw new Error(j?.error ?? "Couldn't get a DeDust quote right now. Nothing was sent.");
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
export function checkedTradeQuote(raw: unknown, request: { direction: DedustDirection; amountIn: bigint; slippageBps: number }, nowMs: number | null): TradeQuote {
  const q = raw as TradeQuote | null;
  const vault = request.direction === "TON_TO_USDT" ? DEDUST_NATIVE_VAULT : DEDUST_USDT_VAULT;
  if (
    !q || q.kind !== "given_in" || q.hops !== 1 || q.direction !== request.direction ||
    q.amountIn !== request.amountIn.toString() || q.slippageBps !== request.slippageBps ||
    q.factory !== DEDUST_FACTORY || q.pool !== DEDUST_POOL || q.vault !== vault ||
    !digits(q.amountOut) || !digits(q.minimumOut) || !digits(q.tradeFee) ||
    !digits(q.reserveIn) || !digits(q.reserveOut) || !digits(q.priceImpactBps) || !digits(q.inputReserveBps) ||
    q.caps?.ton !== DEDUST_TRADE_CAP_TON || q.caps?.usdt !== DEDUST_TRADE_CAP_USDT ||
    !Number.isFinite(q.quotedAtMs) || q.expiresAtMs !== q.quotedAtMs + QUOTE_FRESH_MS ||
    (nowMs !== null && (nowMs - q.quotedAtMs > QUOTE_FRESH_MS || q.quotedAtMs - nowMs > 5_000)) ||
    dedustMinimumOut(BigInt(q.amountOut), request.slippageBps)?.toString() !== q.minimumOut
  ) throw new Error("That quote didn't check out. Nothing was sent — try again.");
  const sanity = dedustQuoteSanity({
    amountIn: request.amountIn, amountOut: BigInt(q.amountOut), tradeFee: BigInt(q.tradeFee),
    reserveIn: BigInt(q.reserveIn), reserveOut: BigInt(q.reserveOut),
  });
  if (!sanity || sanity.priceImpactBps !== q.priceImpactBps || sanity.inputReserveBps !== q.inputReserveBps)
    throw new Error("That quote didn't check out. Nothing was sent — try again.");
  return q;
}

export async function fetchTradeQuote(
  request: { direction: DedustDirection; amountIn: bigint; slippageBps: number },
  deps: { quoteApi?: QuoteApi; nowMs?: () => number } = {},
): Promise<TradeQuote> {
  const raw = await (deps.quoteApi ?? dedustQuoteApi)({
    direction: request.direction, amountUnits: request.amountIn.toString(), slippageBps: request.slippageBps,
  });
  return checkedTradeQuote(raw, request, deps.nowMs?.() ?? Date.now());
}

/** Both balances must cover the trade, its fixed gas and the outer fee reserve. */
export function tradeBalanceCheck(direction: DedustDirection, amountIn: bigint, tonNano: bigint, usdt: UsdtWallet): void {
  if (direction === "TON_TO_USDT") {
    if (tonNano < amountIn) throw new Error("Not enough TON for this amount.");
    if (tonNano < amountIn + DEDUST_NATIVE_GAS_NANO + TON_FEE_RESERVE_NANO)
      throw new Error("Leave at least 0.3 TON above the amount for DeDust gas and the network fee.");
    return;
  }
  if (!usdt.deployed || BigInt(usdt.units) < amountIn) throw new Error("Not enough USDT for this amount.");
  if (tonNano < DEDUST_JETTON_ATTACH_NANO + TON_FEE_RESERVE_NANO)
    throw new Error("You need at least 0.35 TON for DeDust gas and the network fee.");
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
 * Settlement proof, outer message landed first. TON -> USDT: USDT up by at
 * least the on-chain minimum (residual, plainly: a concurrent incoming USDT
 * transfer can satisfy that leg while the pool rejected — it proves the
 * wallet ended where a filled trade leaves it, not which contract paid).
 * USDT -> TON: the USDT drop AND the native vault's payout for this trade's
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
  beforeUsdtUnits: bigint;
  currentUsdtUnits: bigint | null;
  /** USDT -> TON only: dedustTonPayout found this trade's payout. */
  payout: boolean;
  deadlineSeconds: number;
  nowSeconds: number;
}): "confirmed" | "failed" | "pending" | "expired" | "unknown" {
  if (args.outer === "confirmed" && args.currentUsdtUnits !== null) {
    if (args.direction === "TON_TO_USDT" && args.currentUsdtUnits - args.beforeUsdtUnits >= args.minimumOut) return "confirmed";
    if (args.direction === "USDT_TO_TON" && args.payout && args.beforeUsdtUnits - args.currentUsdtUnits >= args.amountIn)
      return "confirmed";
  }
  if (args.outer === "expired" || args.outer === "failed") return args.outer;
  if (args.nowSeconds > args.deadlineSeconds) return "unknown";
  return "pending";
}

export type TradeInput = { from: string; direction: DedustDirection; amountIn: bigint; slippageBps: number };
export type PreparedTrade = TradeInput & { quote: TradeQuote; state: TonWalletState; usdt: UsdtWallet };
export type TradeDeps = {
  api?: TonSendApi;
  quoteApi?: QuoteApi;
  sign?: (args: {
    direction: DedustDirection; amountIn: bigint; estimatedOut: bigint; slippageBps: number;
    queryId: bigint; seqno: number; validUntil: number; deadline: number; deploy: boolean;
  }) => Promise<SignedTrade>;
  sleep?: (ms: number) => Promise<void>;
  nowSeconds?: () => number;
  nowMs?: () => number;
  queryId?: () => bigint;
  /** Injectable for tests; the app always uses the server-verified launch. */
  launch?: () => Promise<TelegramLaunchResult>;
};

/** Telegram only: a verified launch or nothing happens — web, spoofed hash, latched reload and outage all refuse. */
async function assertVerifiedTelegram(deps: TradeDeps): Promise<void> {
  const launch = await (deps.launch ?? telegramLaunch)().catch(() => null);
  if (!launch || !telegramSigningAllowed(launch.state))
    throw new Error("TON and USDT trading is inside Telegram only. Open SolPortal in Telegram. Nothing was sent.");
}

function checkedInput(input: TradeInput): void {
  if (input.amountIn <= 0n) throw new Error("Enter an amount above zero.");
  if (input.direction === "TON_TO_USDT" && input.amountIn > DEDUST_TRADE_CAP_NANO)
    throw new Error(`Beta cap: up to ${DEDUST_TRADE_CAP_TON} TON per trade.`);
  if (input.direction === "USDT_TO_TON" && input.amountIn > DEDUST_TRADE_CAP_USDT_UNITS)
    throw new Error(`Beta cap: up to ${DEDUST_TRADE_CAP_USDT} USDT per trade.`);
  if (dedustMinimumOut(10_000n, input.slippageBps) === null) throw new Error("Slippage must be between 0% and 1%.");
}

async function fresh(api: TonSendApi, input: TradeInput) {
  const state = (await api({ action: "state", address: input.from })) as TonWalletState;
  if (state.state === "frozen") throw new Error("This TON account is frozen, so it can't trade.");
  const usdt = await fetchUsdtWallet(input.from, api);
  if (!usdt) throw new Error("Couldn't read the USDT balance. Nothing was sent.");
  tradeBalanceCheck(input.direction, input.amountIn, BigInt(state.balanceNano), usdt);
  return { state, usdt };
}

/** Fresh quote + wallet state for the review screen. Signs nothing. */
export async function prepareDedustTrade(input: TradeInput, deps: TradeDeps = {}): Promise<PreparedTrade> {
  await assertVerifiedTelegram(deps);
  checkedInput(input);
  const { state, usdt } = await fresh(deps.api ?? tonSendApi, input);
  const quote = await fetchTradeQuote(input, deps);
  return { ...input, quote, state, usdt };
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
  const api = deps.api ?? tonSendApi;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  try {
    await assertVerifiedTelegram(deps);
    checkedInput(input);
    // The reviewed quote must be the one for this exact trade, pins included.
    checkedTradeQuote(input.quote, input, null); // age is settled by the fresh re-quote below
    input.onPhase?.("signing");
    const { state, usdt } = await fresh(api, input);
    if (state.seqno !== input.state.seqno || state.state !== input.state.state)
      throw new Error("The wallet changed since review. Nothing was sent — check activity and try again.");
    const requote = await fetchTradeQuote(input, deps);
    if (BigInt(requote.minimumOut) < BigInt(input.quote.minimumOut))
      throw new Error("The price moved since review. Nothing was sent — review the new quote.");
    const validUntil = tonValidUntil(state.syncUtime, nowSeconds());
    const deadline = validUntil + 120; // pool may settle after the outer lands; signer re-bounds
    // Full random 64-bit query id: USDT -> TON confirmation binds the native
    // vault's payout to it, so it must not be guessable or collidable with
    // another app's scheme. Zero is re-rolled (other senders use 0 freely).
    const queryId = deps.queryId?.() ?? (() => {
      let id = 0n;
      while (id === 0n) id = crypto.getRandomValues(new BigUint64Array(1))[0]!;
      return id;
    })();
    const sign = deps.sign ?? (async (args) => (await loadMainnet()).signDedustTrade(args));
    const signed = await sign({
      direction: input.direction, amountIn: input.amountIn, estimatedOut: BigInt(input.quote.amountOut),
      slippageBps: input.slippageBps, queryId, seqno: state.seqno, validUntil, deadline,
      deploy: state.state === "uninitialized",
    });
    const destination = input.direction === "TON_TO_USDT" ? DEDUST_NATIVE_VAULT : usdt.jettonWallet;
    const value = input.direction === "TON_TO_USDT" ? input.amountIn + DEDUST_NATIVE_GAS_NANO : DEDUST_JETTON_ATTACH_NANO;
    if (signed.from !== input.from || signed.destination !== destination || signed.valueNano !== value.toString() || signed.minimumOut !== input.quote.minimumOut)
      throw new Error("Trade mismatch. Nothing was sent.");
    if ((await checkedTonFeeNano(api, input.from, signed, sleep)) > TON_FEE_RESERVE_NANO)
      throw new Error("The estimated network fee is unusually high, so nothing was sent.");
    input.onPhase?.("sending");
    const { outcome } = (await api({ action: "broadcast", boc: signed.boc }).catch(() => ({ outcome: "unknown" }))) as { outcome: string };
    if (outcome === "rejected") throw new Error("TON refused the message. Nothing was sent.");
    input.onPhase?.(outcome === "accepted" ? "confirming" : "confirming_unknown");
    // Pool settlement is asynchronous and the deadline runs past outer expiry:
    // allow 3 minutes beyond it before unknown. 8 s polls keep one trade inside
    // the shared Toncenter budget (confirm 3 + USDT 3 units a poll).
    const pollUntil = deadline + 180;
    for (;;) {
      const c = (await api({ action: "confirm", address: input.from, baselineLt: state.lastLt }).catch(() => ({ seqno: null, txs: [], windowComplete: false, balanceNano: null }))) as { seqno: number | null; txs: TonLandedTx[]; windowComplete?: boolean; balanceNano?: string | null };
      const matched = tonMatchingTx(c.txs, state.lastLt, destination, value, signed.bodyHash);
      const outer = tonConfirmation({ signedSeqno: state.seqno, currentSeqno: c.seqno, matched: Boolean(matched), validUntil, nowSeconds: nowSeconds(), windowComplete: c.windowComplete === true });
      const current = matched ? await fetchUsdtWallet(input.from, api) : null;
      const status = tradeConfirmation({
        outer, direction: input.direction, amountIn: input.amountIn, minimumOut: BigInt(input.quote.minimumOut),
        beforeUsdtUnits: BigInt(usdt.units),
        currentUsdtUnits: current ? BigInt(current.units) : null,
        // After the outer message's own lt: the payout cannot precede it.
        payout: matched !== null && input.direction === "USDT_TO_TON" &&
          dedustTonPayout(c.txs, matched.lt, queryId, BigInt(input.quote.minimumOut)) !== null,
        deadlineSeconds: pollUntil, nowSeconds: nowSeconds(),
      });
      if (status === "confirmed") return { status, hash: matched!.hash };
      if (status !== "pending") return { status };
      await sleep(8_000);
    }
  } finally {
    endTonSend();
  }
}
