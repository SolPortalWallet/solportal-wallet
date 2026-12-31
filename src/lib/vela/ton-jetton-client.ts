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
  TON_FEE_RESERVE_NANO, checkTonComment, checkTonRecipient, isOwnTonAddress,
  tonConfirmation, tonMatchingTx, tonValidUntil, type TonLandedTx,
} from "@/lib/vela/ton-send";
import {
  JETTON_SEND_GAS_NANO, buildJettonSendLedger, checkJettonSendCap, jettonSendAsset,
  jettonSendBalanceCheck, jettonSendConfirmation, type JettonSendAsset,
} from "@/lib/vela/ton-jetton-send";
import type { PriceQuote, SendReviewLedger } from "@/lib/vela/send-contract";
import type { TradableJettonId } from "@/lib/vela/mainnet-core";
import { TON_NOT_SENT_MESSAGE, TON_REJECTED_MESSAGE, beginTonSend, broadcastTonBoc, checkedTonFeeNano, endTonSend, tonSendApi, type SignedTonMessage, type TonBeforeBroadcast, type TonSendApi, type TonTransferPhase, type TonWalletState } from "@/lib/vela/ton-send-client";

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

export type PreparedJetton = {
  from: string; to: string; amountUnits: bigint; comment: string | null;
  state: TonWalletState; wallet: UsdtWallet;
  asset: JettonSendAsset; ledger: SendReviewLedger; valueGram: number; capSharePct: number;
};
export type PreparedUsdt = PreparedJetton;
export type UsdtDeps = {
  api?: TonSendApi;
  sign?: (args: { jettonId: TradableJettonId; jettonWallet: string; destination: string; amountUnits: bigint; queryId: bigint; comment: string | null; seqno: number; validUntil: number; deploy: boolean }) => Promise<SignedTonMessage>;
  fetchPrices?: (id: TradableJettonId) => Promise<readonly [PriceQuote | null, PriceQuote | null]>;
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  nowSeconds?: () => number;
  queryId?: () => bigint;
};

async function fetchJettonPrices(id: TradableJettonId): Promise<readonly [PriceQuote | null, PriceQuote | null]> {
  try {
    const res = await fetch(`/api/ton-send-price?id=${encodeURIComponent(id)}`, { cache: "no-store" });
    if (!res.ok) return [null, null];
    const body = (await res.json()) as { quotes?: Array<{ source?: string; gramPerUnit: number; atMs: number }> };
    const quotes = ["pinned-pool", "dexscreener"].map((src) => (body.quotes ?? []).find((q) => q.source === src && q.gramPerUnit > 0)).filter(Boolean).map((q) => ({ solPerUnit: q!.gramPerUnit, atMs: q!.atMs }));
    return [quotes[0] ?? null, quotes[1] ?? null];
  } catch { return [null, null]; }
}

function checked(asset: JettonSendAsset, from: string, destination: string, amountUnits: bigint, comment?: string | null) {
  const check = checkTonRecipient(destination);
  if (!check.ok) throw new Error(check.error);
  if (isOwnTonAddress(from, check.address)) throw new Error("That's this wallet's own TON address.");
  if (amountUnits <= 0n) throw new Error(`Enter an amount in ${asset.symbol}, up to ${asset.decimals} decimals.`);
  if (amountUnits > asset.sendCapUnits) throw new Error(`Beta cap: over the per-send ${asset.symbol} unit ceiling. Nothing was sent.`);
  const c = checkTonComment(comment ?? null);
  if (!c.ok) throw new Error(c.error);
  return { to: check.address, comment: c.comment };
}

async function fresh(asset: JettonSendAsset, api: TonSendApi, from: string, amountUnits: bigint, deps: UsdtDeps) {
  const state = (await api({ action: "state", address: from })) as TonWalletState;
  if (state.state === "frozen") throw new Error("This TON account is frozen, so it can't send.");
  const wallet = await fetchPinnedJettonWallet(asset.id, from, api);
  if (!wallet) throw new Error(`Couldn't read the ${asset.symbol} balance. Nothing was sent.`);
  if (!wallet.deployed) throw new Error(`No ${asset.symbol} in this wallet yet.`);
  const bal = jettonSendBalanceCheck(asset, amountUnits, BigInt(wallet.units), BigInt(state.balanceNano));
  if (!bal.ok) throw new Error(bal.error);
  const prices = await (deps.fetchPrices ?? fetchJettonPrices)(asset.id);
  const cap = checkJettonSendCap({ asset, amountUnits, prices, nowMs: (deps.nowMs ?? Date.now)() });
  if (!cap.ok) throw new Error(cap.reason);
  return { state, wallet, valueGram: cap.value.valueGram, capSharePct: cap.value.capSharePct };
}

function assetOrThrow(id: unknown): JettonSendAsset {
  const asset = jettonSendAsset(id);
  if (!asset) throw new Error("This jetton isn't in the pinned send registry, so sending is paused for it. Nothing was sent.");
  return asset;
}

export async function prepareJettonTransfer(
  input: { jettonId: TradableJettonId; from: string; destination: string; amountUnits: bigint; comment?: string | null },
  deps: UsdtDeps = {},
): Promise<PreparedJetton> {
  const asset = assetOrThrow(input.jettonId);
  const { to, comment } = checked(asset, input.from, input.destination, input.amountUnits, input.comment);
  const { state, wallet, valueGram, capSharePct } = await fresh(asset, deps.api ?? tonSendApi, input.from, input.amountUnits, deps);
  const ledger = buildJettonSendLedger({ asset, amountUnits: input.amountUnits, destination: to, balanceUnits: BigInt(wallet.units), capSharePct, valueGram });
  if (!ledger.ok) throw new Error(ledger.reason);
  return { from: input.from, to, amountUnits: input.amountUnits, comment, state, wallet, asset, ledger: ledger.value, valueGram, capSharePct };
}

export async function prepareUsdtTransfer(
  input: { from: string; destination: string; amountUnits: bigint; comment?: string | null },
  deps: UsdtDeps = {},
): Promise<PreparedUsdt> {
  return prepareJettonTransfer({ jettonId: "usdt", ...input }, deps);
}

export type UsdtResult = { status: "confirmed"; hash: string } | { status: "failed" | "expired" | "unknown" };

export async function executeJettonTransfer(
  input: { jettonId: TradableJettonId; from: string; destination: string; amountUnits: bigint; comment?: string | null; expectedState?: TonWalletState; onPhase?: (p: TonTransferPhase) => void; beforeBroadcast?: TonBeforeBroadcast },
  deps: UsdtDeps = {},
): Promise<UsdtResult> {
  if (!beginTonSend()) throw new Error("A TON send is already in progress. Nothing was sent.");
  const api = deps.api ?? tonSendApi;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const asset = assetOrThrow(input.jettonId);
  try {
    const { to, comment } = checked(asset, input.from, input.destination, input.amountUnits, input.comment);
    input.onPhase?.("signing");
    const { state, wallet } = await fresh(asset, api, input.from, input.amountUnits, deps);
    if (input.expectedState && (state.seqno !== input.expectedState.seqno || state.state !== input.expectedState.state))
      throw new Error("The wallet changed since review. Nothing was sent — check activity and try again.");
    const validUntil = tonValidUntil(state.syncUtime, nowSeconds());
    const queryId = deps.queryId?.() ?? (BigInt(Date.now()) << 20n) ^ BigInt(Math.floor(Math.random() * 2 ** 20));
    const sign = deps.sign ?? (async (args) => (await loadMainnet()).signTonJetton(args));
    const signed = await sign({
      jettonId: asset.id,
      jettonWallet: wallet.jettonWallet, destination: to, amountUnits: input.amountUnits,
      queryId, comment, seqno: state.seqno, validUntil, deploy: state.state === "uninitialized",
    });
    if (signed.from !== input.from) throw new Error("Wallet mismatch. Nothing was sent.");
    if ((await checkedTonFeeNano(api, input.from, signed, sleep)) > TON_FEE_RESERVE_NANO)
      throw new Error("The estimated network fee is unusually high, so nothing was sent.");
    await input.beforeBroadcast?.({ seqno: state.seqno, validUntil }); // the values just signed; a throw stops here
    input.onPhase?.("sending");
    const outcome = await broadcastTonBoc(api, signed.boc);
    // Provably not sent (server budget denied it before Toncenter): a clean
    // refusal, never the ambiguous unknown a lost/upstream answer gets.
    if (outcome === "not_sent") throw new Error(TON_NOT_SENT_MESSAGE);
    if (outcome === "rejected") throw new Error(TON_REJECTED_MESSAGE);
    input.onPhase?.(outcome === "accepted" ? "confirming" : "confirming_unknown");
    // Jetton credit is asynchronous: allow well past outer expiry before calling unknown.
    const deadline = validUntil + 180;
    for (;;) {
      const c = (await api({ action: "confirm", address: input.from, baselineLt: state.lastLt }).catch(() => ({ seqno: null, txs: [], windowComplete: false }))) as { seqno: number | null; txs: TonLandedTx[]; windowComplete?: boolean };
      // Body-hash bound: a concurrent USDT send to someone else cannot match this outer message.
      const matched = tonMatchingTx(c.txs, state.lastLt, wallet.jettonWallet, JETTON_SEND_GAS_NANO, signed.bodyHash);
      const outer = tonConfirmation({ signedSeqno: state.seqno, currentSeqno: c.seqno, matched: Boolean(matched), validUntil, nowSeconds: nowSeconds(), windowComplete: c.windowComplete === true });
      const current = matched ? await fetchPinnedJettonWallet(asset.id, input.from, api) : null;
      const status = jettonSendConfirmation({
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

export async function executeUsdtTransfer(
  input: { from: string; destination: string; amountUnits: bigint; comment?: string | null; expectedState?: TonWalletState; onPhase?: (p: TonTransferPhase) => void; beforeBroadcast?: TonBeforeBroadcast },
  deps: UsdtDeps = {},
): Promise<UsdtResult> {
  return executeJettonTransfer({ jettonId: "usdt", ...input }, deps);
}
