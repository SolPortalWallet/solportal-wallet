// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Executing one USDT jetton transfer from the browser (jettons PR A): fresh GRAM + USDT
 * state, one signed broadcast, then proof. Same rules as native TON: an ambiguous
 * broadcast is never retried or rebuilt, throws are pre-broadcast (nothing sent), and
 * "confirmed" needs the landed outer message to the jetton wallet AND the USDT balance
 * drop (ton-jetton.ts) — a seqno bump alone is never shown as delivered.
 */
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import {
  TON_FEE_RESERVE_NANO, checkTonComment, checkTonRecipient,
  tonConfirmation, tonMatchingTx, tonValidUntil, type TonLandedTx,
} from "@/lib/vela/ton-send";
import { USDT_GAS_NANO, USDT_SEND_CAP, USDT_SEND_CAP_UNITS, usdtBalanceCheck, usdtConfirmation } from "@/lib/vela/ton-jetton";
import { TON_NOT_SENT_MESSAGE, beginTonSend, broadcastTonBoc, checkedTonFeeNano, endTonSend, tonSendApi, type SignedTonMessage, type TonSendApi, type TonTransferPhase, type TonWalletState } from "@/lib/vela/ton-send-client";

export type UsdtWallet = { jettonWallet: string; units: string; deployed: boolean };

/** USDT balance for TON Home. Null is unavailable — never drawn as 0. */
export async function fetchUsdtWallet(address: string, api: TonSendApi = tonSendApi): Promise<UsdtWallet | null> {
  try {
    const w = (await api({ action: "usdt", address })) as UsdtWallet;
    return typeof w?.jettonWallet === "string" && w.jettonWallet.length === 48 && /^\d{1,40}$/.test(w.units) && typeof w.deployed === "boolean" ? w : null;
  } catch { return null; }
}

/**
 * One pinned tradable jetton's balance by table id (the server refuses any
 * other id; no address for the token ever leaves the device). The answer
 * must name the id asked for. Null is unavailable — never drawn as 0;
 * an undeployed wallet is the server's proven zero.
 */
export async function fetchPinnedJettonWallet(id: string, address: string, api: TonSendApi = tonSendApi): Promise<UsdtWallet | null> {
  try {
    const w = (await api({ action: "jetton", id, address })) as UsdtWallet & { id?: unknown };
    return w?.id === id && typeof w.jettonWallet === "string" && w.jettonWallet.length === 48 && /^\d{1,40}$/.test(w.units) && typeof w.deployed === "boolean" ? w : null;
  } catch { return null; }
}

/**
 * On-demand NOT/DOGS Home balances (review 2026-12-13). Auto-reading both
 * on every Home mount spent 6 send-tier units of the 60/min per-IP Toncenter
 * budget, so a cold Home + trade prepare + execute hit the ceiling exactly
 * and one charged retry could deny the broadcast. Now a row reads only when
 * the person taps Show, one asset at a time, and a proven answer is kept in
 * this tab's memory for the session (never storage, never a server address
 * cache — /api/ton-send stays uncached), so leaving and returning to Home
 * costs nothing. Display only: signing paths always take the fresh
 * fetchPinnedJettonWallet above, USDT (auto-read, sendable) is refused
 * here, a failure is never cached, and Home refresh clears the wallet's
 * entries rather than presenting a stale balance as fresh.
 */
const holdingSession = new Map<string, UsdtWallet>();
export function cachedPinnedHolding(id: string, address: string): UsdtWallet | undefined {
  return holdingSession.get(`${address}|${id}`);
}
export async function loadPinnedHolding(id: string, address: string, api: TonSendApi = tonSendApi): Promise<UsdtWallet | null> {
  if (id === "usdt") return null;
  const hit = cachedPinnedHolding(id, address);
  if (hit) return hit;
  const wallet = await fetchPinnedJettonWallet(id, address, api);
  if (wallet) holdingSession.set(`${address}|${id}`, wallet);
  return wallet;
}
export function clearPinnedHoldings(address: string | null): void {
  if (!address) return;
  for (const key of holdingSession.keys()) if (key.startsWith(`${address}|`)) holdingSession.delete(key);
}

export type PreparedUsdt = {
  from: string; to: string; amountUnits: bigint; comment: string | null;
  state: TonWalletState; wallet: UsdtWallet;
};
export type UsdtDeps = {
  api?: TonSendApi;
  sign?: (args: { jettonWallet: string; destination: string; amountUnits: bigint; queryId: bigint; comment: string | null; seqno: number; validUntil: number; deploy: boolean }) => Promise<SignedTonMessage>;
  sleep?: (ms: number) => Promise<void>;
  nowSeconds?: () => number;
  queryId?: () => bigint;
};

function checked(from: string, destination: string, amountUnits: bigint, comment?: string | null) {
  const check = checkTonRecipient(destination);
  if (!check.ok) throw new Error(check.error);
  if (check.address === from) throw new Error("That's this wallet's own TON address.");
  if (amountUnits <= 0n) throw new Error("Enter an amount in USDT, up to 6 decimals.");
  if (amountUnits > USDT_SEND_CAP_UNITS) throw new Error(`Beta cap: up to ${USDT_SEND_CAP} USDT per send.`);
  const c = checkTonComment(comment ?? null);
  if (!c.ok) throw new Error(c.error);
  return { to: check.address, comment: c.comment };
}

async function fresh(api: TonSendApi, from: string, amountUnits: bigint) {
  const state = (await api({ action: "state", address: from })) as TonWalletState;
  if (state.state === "frozen") throw new Error("This TON account is frozen, so it can't send.");
  const wallet = await fetchUsdtWallet(from, api);
  if (!wallet) throw new Error("Couldn't read the USDT balance. Nothing was sent.");
  if (!wallet.deployed) throw new Error("No USDT in this wallet yet.");
  const bal = usdtBalanceCheck(amountUnits, BigInt(wallet.units), BigInt(state.balanceNano));
  if (!bal.ok) throw new Error(bal.error);
  return { state, wallet };
}

export async function prepareUsdtTransfer(
  input: { from: string; destination: string; amountUnits: bigint; comment?: string | null },
  deps: UsdtDeps = {},
): Promise<PreparedUsdt> {
  const { to, comment } = checked(input.from, input.destination, input.amountUnits, input.comment);
  const { state, wallet } = await fresh(deps.api ?? tonSendApi, input.from, input.amountUnits);
  return { from: input.from, to, amountUnits: input.amountUnits, comment, state, wallet };
}

export type UsdtResult = { status: "confirmed"; hash: string } | { status: "failed" | "expired" | "unknown" };

export async function executeUsdtTransfer(
  input: { from: string; destination: string; amountUnits: bigint; comment?: string | null; expectedState?: TonWalletState; onPhase?: (p: TonTransferPhase) => void },
  deps: UsdtDeps = {},
): Promise<UsdtResult> {
  if (!beginTonSend()) throw new Error("A TON send is already in progress. Nothing was sent.");
  const api = deps.api ?? tonSendApi;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  try {
    const { to, comment } = checked(input.from, input.destination, input.amountUnits, input.comment);
    input.onPhase?.("signing");
    const { state, wallet } = await fresh(api, input.from, input.amountUnits);
    if (input.expectedState && (state.seqno !== input.expectedState.seqno || state.state !== input.expectedState.state))
      throw new Error("The wallet changed since review. Nothing was sent — check activity and try again.");
    const validUntil = tonValidUntil(state.syncUtime, nowSeconds());
    const queryId = deps.queryId?.() ?? (BigInt(Date.now()) << 20n) ^ BigInt(Math.floor(Math.random() * 2 ** 20));
    const sign = deps.sign ?? (async (args) => (await loadMainnet()).signTonJetton(args));
    const signed = await sign({
      jettonWallet: wallet.jettonWallet, destination: to, amountUnits: input.amountUnits,
      queryId, comment, seqno: state.seqno, validUntil, deploy: state.state === "uninitialized",
    });
    if (signed.from !== input.from) throw new Error("Wallet mismatch. Nothing was sent.");
    if ((await checkedTonFeeNano(api, input.from, signed, sleep)) > TON_FEE_RESERVE_NANO)
      throw new Error("The estimated network fee is unusually high, so nothing was sent.");
    input.onPhase?.("sending");
    const outcome = await broadcastTonBoc(api, signed.boc);
    // Provably not sent (server budget denied it before Toncenter): a clean
    // refusal, never the ambiguous unknown a lost/upstream answer gets.
    if (outcome === "not_sent") throw new Error(TON_NOT_SENT_MESSAGE);
    if (outcome === "rejected") throw new Error("TON refused the message. Nothing was sent.");
    input.onPhase?.(outcome === "accepted" ? "confirming" : "confirming_unknown");
    // Jetton credit is asynchronous: allow well past outer expiry before calling unknown.
    const deadline = validUntil + 180;
    for (;;) {
      const c = (await api({ action: "confirm", address: input.from, baselineLt: state.lastLt }).catch(() => ({ seqno: null, txs: [], windowComplete: false }))) as { seqno: number | null; txs: TonLandedTx[]; windowComplete?: boolean };
      // Body-hash bound: a concurrent USDT send to someone else cannot match this outer message.
      const matched = tonMatchingTx(c.txs, state.lastLt, wallet.jettonWallet, USDT_GAS_NANO, signed.bodyHash);
      const outer = tonConfirmation({ signedSeqno: state.seqno, currentSeqno: c.seqno, matched: Boolean(matched), validUntil, nowSeconds: nowSeconds(), windowComplete: c.windowComplete === true });
      const current = matched ? await fetchUsdtWallet(input.from, api) : null;
      const status = usdtConfirmation({
        outer, beforeUnits: BigInt(wallet.units), amountUnits: input.amountUnits,
        currentUnits: current ? BigInt(current.units) : null, deadlineSeconds: deadline, nowSeconds: nowSeconds(),
      });
      if (status === "confirmed") return { status, hash: matched!.hash };
      if (status !== "pending") return { status };
      await sleep(4_000);
    }
  } finally {
    endTonSend();
  }
}
