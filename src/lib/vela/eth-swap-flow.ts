// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * ETH Uniswap swap flow: chain reads, simulation, and the
 * approve -> swap -> fee broadcast sequence with a persisted,
 * resumable fee leg. Pure orchestration with injected RPC/lock
 * deps so the sequence is unit-testable without a browser; no key
 * material ever enters this module (signed PUBLIC bytes only).
 *
 * Fee-leg persistence (review M1): the signed fee bytes + swap hash
 * are written into the send lock BEFORE any leg broadcasts. If the
 * tab closes after the swap fills, reopening resumes from the lock:
 * swap receipt 0x1 on both endpoints -> broadcast the stored fee
 * bytes; swap reverted / provably never fillable past its deadline
 * -> clear; anything else stays locked. The fee is never broadcast
 * before a confirmed fill, and the manual lock-clear refuses while
 * a fee record is present, so the fee cannot be checkbox-evaded.
 */
import { keccak_256 } from "@noble/hashes/sha3.js";
import {
  ERC20_DECIMALS_SELECTOR, ETH_SWAP_FEE_WALLET, UNISWAP_FACTORY_SELECTOR,
  UNISWAP_POOL_FEE_SELECTOR, UNISWAP_POOL_LIQUIDITY_SELECTOR,
  UNISWAP_POOL_TOKEN0_SELECTOR, UNISWAP_POOL_TOKEN1_SELECTOR,
  UNISWAP_QUOTER_V2, UNISWAP_SWAP_ROUTER02, UNISWAP_V3_FACTORY,
  UNISWAP_WETH9_SELECTOR, WETH_CONTRACT, bytesHex, erc20BalanceOfCalldata,
  ethSwapAllowanceCalldata, ethSwapGetPoolCalldata, ethSwapMulticallCalldata,
  ethSwapQuoteCalldata, hexBytes, parsePlainEthRawTx,
  type EthSwapAsset, type EthSwapDirection, type EthSwapPlan,
} from "@/lib/vela/eth-send";

export type EthSwapRpcFn = (
  source: "primary" | "secondary", method: string, params: unknown[],
) => Promise<unknown>;

/** Abort before swap broadcast inside this deadline headroom, so an
 *  approve poll + simulation can never push an expired swap out to
 *  revert and burn gas. */
export const ETH_SWAP_DEADLINE_BUFFER_MS = 45_000;
/** Extra headroom demanded at swipe time when an approval must land
 *  first (its poll can take most of a minute). */
export const ETH_SWAP_APPROVE_DEADLINE_BUFFER_MS = 105_000;

export function ethSwapDeadlineOk(deadlineSec: number, nowMs: number, bufferMs = ETH_SWAP_DEADLINE_BUFFER_MS): boolean {
  return Number.isFinite(deadlineSec) && Number.isFinite(nowMs) &&
    nowMs <= deadlineSec * 1000 - bufferMs;
}

/* ---------------- persisted fee resume record ---------------- */

export type EthSwapFeeResume = {
  v: 1;
  intentId: string;
  from: string;
  swapHash: string;
  feeHash: string;
  /** Signed PUBLIC fee-leg bytes. No secret: anyone holding them
   *  can only broadcast the exact reviewed fee payment. */
  feeRawTx: string;
  deadlineSec: number;
};

const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * Validate a stored resume record fail-closed: exact shape, fee
 * bytes are a plain-ETH transfer to the pinned fee wallet inside
 * the plain-send cap, and the stored fee hash is the keccak of the
 * stored bytes. Anything else is corrupt and must stay locked.
 */
export function parseEthSwapFeeResume(value: unknown): EthSwapFeeResume | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (r.v !== 1) return null;
  if (typeof r.intentId !== "string" || !r.intentId.startsWith("eth-swap:") || r.intentId.length > 220) return null;
  if (typeof r.from !== "string" || !ADDR_RE.test(r.from)) return null;
  if (typeof r.swapHash !== "string" || !HASH_RE.test(r.swapHash)) return null;
  if (typeof r.feeHash !== "string" || !HASH_RE.test(r.feeHash)) return null;
  if (typeof r.feeRawTx !== "string" || !/^0x02[0-9a-fA-F]+$/.test(r.feeRawTx) ||
      r.feeRawTx.length % 2 || r.feeRawTx.length > 1200) return null;
  if (typeof r.deadlineSec !== "number" || !Number.isFinite(r.deadlineSec) || r.deadlineSec <= 0) return null;
  const parsed = parsePlainEthRawTx(r.feeRawTx);
  if (!parsed || parsed.to !== ETH_SWAP_FEE_WALLET.toLowerCase() || parsed.value <= 0n) return null;
  let hash: string;
  try { hash = bytesHex(keccak_256(hexBytes(r.feeRawTx))); } catch { return null; }
  if (hash.toLowerCase() !== r.feeHash.toLowerCase()) return null;
  return {
    v: 1, intentId: r.intentId, from: r.from, swapHash: r.swapHash,
    feeHash: r.feeHash, feeRawTx: r.feeRawTx, deadlineSec: r.deadlineSec,
  };
}

/* ---------------- chain state read (M3: cut RPC volume) ---------------- */

export type EthSwapChainState = {
  nonce: bigint;
  ethBalanceWei: bigint;
  tokenBalanceUnits: bigint;
  allowanceUnits: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  quotedOut: bigint;
  quoteAtMs: number;
};

const wordAtHex = (hex: string, wordIndex: number): bigint | null => {
  if (typeof hex !== "string" || !/^0x[0-9a-fA-F]+$/.test(hex)) return null;
  const slice = hex.slice(2 + wordIndex * 64, 2 + (wordIndex + 1) * 64);
  return slice.length === 64 ? BigInt(`0x${slice}`) : null;
};
const addrAtHex = (hex: string, wordIndex: number): string | null => {
  if (typeof hex !== "string" || !/^0x[0-9a-fA-F]+$/.test(hex)) return null;
  const slice = hex.slice(2 + wordIndex * 64, 2 + (wordIndex + 1) * 64).toLowerCase();
  return /^0{24}[0-9a-f]{40}$/.test(slice) ? `0x${slice.slice(24)}` : null;
};
const hexQuantity = (value: unknown, what: string): bigint => {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value))
    throw new Error(`Ethereum ${what} couldn't be read, so swapping is paused. Nothing was sent.`);
  return BigInt(value);
};

/**
 * Immutable identity reads (9 per endpoint): factory getPool,
 * pool token0/token1/fee tier, router+quoter factory()/WETH9(),
 * coin decimals. Verified on BOTH endpoints once per asset per
 * session, then cached in the caller-held set; a fresh page load
 * re-verifies. Pool liquidity is mutable and stays in the dynamic
 * read every time.
 */
async function verifyEthSwapIdentity(
  rpc: EthSwapRpcFn, cache: Set<string>, asset: EthSwapAsset,
): Promise<void> {
  if (cache.has(asset.id)) return;
  const read = async (source: "primary" | "secondary") => {
    const [pool, token0, token1, poolFee, routerFactory, routerWeth,
      quoterFactory, quoterWeth, decimals] = await Promise.all([
      rpc(source, "eth_call", [{ to: UNISWAP_V3_FACTORY, data: ethSwapGetPoolCalldata(asset) }, "latest"]),
      rpc(source, "eth_call", [{ to: asset.pool, data: UNISWAP_POOL_TOKEN0_SELECTOR }, "latest"]),
      rpc(source, "eth_call", [{ to: asset.pool, data: UNISWAP_POOL_TOKEN1_SELECTOR }, "latest"]),
      rpc(source, "eth_call", [{ to: asset.pool, data: UNISWAP_POOL_FEE_SELECTOR }, "latest"]),
      rpc(source, "eth_call", [{ to: UNISWAP_SWAP_ROUTER02, data: UNISWAP_FACTORY_SELECTOR }, "latest"]),
      rpc(source, "eth_call", [{ to: UNISWAP_SWAP_ROUTER02, data: UNISWAP_WETH9_SELECTOR }, "latest"]),
      rpc(source, "eth_call", [{ to: UNISWAP_QUOTER_V2, data: UNISWAP_FACTORY_SELECTOR }, "latest"]),
      rpc(source, "eth_call", [{ to: UNISWAP_QUOTER_V2, data: UNISWAP_WETH9_SELECTOR }, "latest"]),
      rpc(source, "eth_call", [{ to: asset.contract, data: ERC20_DECIMALS_SELECTOR }, "latest"]),
    ]);
    return {
      pool: addrAtHex(pool as string, 0),
      token0: addrAtHex(token0 as string, 0),
      token1: addrAtHex(token1 as string, 0),
      poolFee: wordAtHex(poolFee as string, 0),
      routerFactory: addrAtHex(routerFactory as string, 0),
      routerWeth: addrAtHex(routerWeth as string, 0),
      quoterFactory: addrAtHex(quoterFactory as string, 0),
      quoterWeth: addrAtHex(quoterWeth as string, 0),
      decimals: wordAtHex(decimals as string, 0),
    };
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  const pair = [WETH_CONTRACT.toLowerCase(), asset.contract.toLowerCase()].sort().join(",");
  for (const r of [a, b]) {
    if (r.pool !== asset.pool.toLowerCase() ||
        [r.token0, r.token1].sort().join(",") !== pair ||
        r.poolFee !== BigInt(asset.poolFee))
      throw new Error(`The ${asset.symbol} Uniswap pool couldn't be verified on Ethereum. Nothing was sent.`);
    if (r.routerFactory !== UNISWAP_V3_FACTORY.toLowerCase() || r.quoterFactory !== UNISWAP_V3_FACTORY.toLowerCase() ||
        r.routerWeth !== WETH_CONTRACT.toLowerCase() || r.quoterWeth !== WETH_CONTRACT.toLowerCase())
      throw new Error("The Uniswap router couldn't be verified on Ethereum. Nothing was sent.");
    if (r.decimals !== 18n)
      throw new Error(`The ${asset.symbol} contract couldn't be verified on Ethereum. Nothing was sent.`);
  }
  cache.add(asset.id);
}

/**
 * One dynamic two-endpoint read (9 per endpoint = 18 requests):
 * chain, nonce, balances, allowance, base/priority fee, pool
 * liquidity, quote. Both endpoints must agree on chainId 1 and
 * pending nonce and quote within 2% (lower wins); balances take
 * the lower read, fees the higher. Identity is cached separately
 * (above), simulation is separate (below) — prepare no longer
 * re-reads the whole state just to simulate.
 */
export async function readEthSwapState(
  rpc: EthSwapRpcFn,
  identityCache: Set<string>,
  from: string,
  asset: EthSwapAsset,
  direction: EthSwapDirection,
  amountIn: bigint,
): Promise<EthSwapChainState> {
  const quoteAtMs = Date.now();
  const read = async (source: "primary" | "secondary") => {
    const [chainId, nonce, ethBalance, tokenBalance, allowance, block, priority,
      liquidity, quote] = await Promise.all([
      rpc(source, "eth_chainId", []),
      rpc(source, "eth_getTransactionCount", [from, "pending"]),
      rpc(source, "eth_getBalance", [from, "latest"]),
      rpc(source, "eth_call", [{ to: asset.contract, data: erc20BalanceOfCalldata(from) }, "latest"]),
      rpc(source, "eth_call", [{ to: asset.contract, data: ethSwapAllowanceCalldata(from) }, "latest"]),
      rpc(source, "eth_getBlockByNumber", ["latest", false]),
      rpc(source, "eth_maxPriorityFeePerGas", []),
      rpc(source, "eth_call", [{ to: asset.pool, data: UNISWAP_POOL_LIQUIDITY_SELECTOR }, "latest"]),
      rpc(source, "eth_call", [{ to: UNISWAP_QUOTER_V2, data: ethSwapQuoteCalldata(asset, direction, amountIn) }, "latest"]),
    ]);
    const baseFee = (block as { baseFeePerGas?: unknown } | null)?.baseFeePerGas;
    return {
      chainId: hexQuantity(chainId, "chain"),
      nonce: hexQuantity(nonce, "nonce"),
      ethBalance: hexQuantity(ethBalance, "balance"),
      tokenBalance: hexQuantity(tokenBalance, `${asset.symbol} balance`),
      allowance: hexQuantity(allowance, "allowance"),
      baseFee: hexQuantity(baseFee, "base fee"),
      priority: hexQuantity(priority, "priority fee"),
      liquidity: wordAtHex(liquidity as string, 0),
      quotedOut: wordAtHex(quote as string, 0),
    };
  };
  const [[a, b]] = await Promise.all([
    Promise.all([read("primary"), read("secondary")]),
    verifyEthSwapIdentity(rpc, identityCache, asset),
  ]);
  if (a.chainId !== 1n || b.chainId !== 1n)
    throw new Error("Ethereum network check failed (wrong chain). Nothing was sent.");
  if (a.nonce !== b.nonce)
    throw new Error("Ethereum reads disagree on the nonce, so swapping is paused. Nothing was sent.");
  for (const r of [a, b]) {
    if (r.liquidity === null || r.liquidity <= 0n)
      throw new Error(`The ${asset.symbol} Uniswap pool couldn't be verified on Ethereum. Nothing was sent.`);
    if (r.quotedOut === null || r.quotedOut <= 0n)
      throw new Error(`No Uniswap quote for ${asset.symbol} right now. Nothing was sent.`);
  }
  const quotedOut = a.quotedOut! < b.quotedOut! ? a.quotedOut! : b.quotedOut!;
  const quoteHi = a.quotedOut! > b.quotedOut! ? a.quotedOut! : b.quotedOut!;
  if (quoteHi * 100n > quotedOut * 102n)
    throw new Error("Ethereum reads disagree on the quote, so swapping is paused. Nothing was sent.");
  const ethBalanceWei = a.ethBalance < b.ethBalance ? a.ethBalance : b.ethBalance;
  const tokenBalanceUnits = a.tokenBalance < b.tokenBalance ? a.tokenBalance : b.tokenBalance;
  const allowanceUnits = a.allowance < b.allowance ? a.allowance : b.allowance;
  const baseFee = a.baseFee > b.baseFee ? a.baseFee : b.baseFee;
  let priority = a.priority > b.priority ? a.priority : b.priority;
  if (priority < 1_000_000n) priority = 1_000_000n; // 0.001 gwei floor
  return {
    nonce: a.nonce, ethBalanceWei, tokenBalanceUnits, allowanceUnits,
    maxFeePerGas: baseFee * 2n + priority, maxPriorityFeePerGas: priority,
    quotedOut, quoteAtMs,
  };
}

/** Simulated multicall return must prove amountOut >= minOut. */
function ethSwapSimOut(result: unknown): bigint | null {
  if (typeof result !== "string") return null;
  if (wordAtHex(result, 0) !== 32n || wordAtHex(result, 1) !== 2n) return null;
  const offset1 = wordAtHex(result, 2);
  if (offset1 !== 64n) return null;
  const tailWord = 2 + Number(offset1) / 32;
  if (wordAtHex(result, tailWord) !== 32n) return null;
  return wordAtHex(result, tailWord + 1);
}

/**
 * Separate simulation: 2 requests (one per endpoint), never a
 * full state re-read. Sells whose allowance is still short return
 * "deferred" with zero requests — the exact swap is simulated
 * after the approval lands, before the swap broadcasts, and the
 * review copy says so (M4).
 */
export async function simulateEthSwap(
  rpc: EthSwapRpcFn,
  from: string,
  plan: EthSwapPlan,
  allowanceUnits: bigint,
): Promise<"checked" | "deferred"> {
  if (plan.direction === "sell" && allowanceUnits < plan.amountIn) return "deferred";
  const data = bytesHex(ethSwapMulticallCalldata(plan, from));
  const call = plan.direction === "buy"
    ? { from, to: UNISWAP_SWAP_ROUTER02, data, value: `0x${plan.amountIn.toString(16)}` }
    : { from, to: UNISWAP_SWAP_ROUTER02, data, value: "0x0" };
  const [simA, simB] = await Promise.all([
    rpc("primary", "eth_call", [call, "latest"]),
    rpc("secondary", "eth_call", [call, "latest"]),
  ]);
  const outA = ethSwapSimOut(simA);
  const outB = ethSwapSimOut(simB);
  if (outA === null || outB === null || outA < plan.minOut || outB < plan.minOut)
    throw new Error("This swap would fail on Ethereum (simulation refused it). Nothing was sent.");
  return "checked";
}

/* ---------------- broadcast sequence + resume ---------------- */

export type EthSwapReceiptState = "0x1" | "0x0" | "absent" | "unknown";

export type EthSwapFlowDeps = {
  rpc: EthSwapRpcFn;
  /** Two-endpoint receipt state bound to hash/from/to. */
  readReceipt: (hash: string, from: string, to: string) => Promise<EthSwapReceiptState>;
  /** Persist lock with resume record + current leg hash; readback-verified. */
  persistLock: (record: EthSwapFeeResume, currentHash: string) => boolean;
  /** Clear the lock entirely (terminal outcome only). */
  clearLock: () => void;
  nowMs: () => number;
  pollAttempts: number;
  pollDelayMs: number;
  sleep?: (ms: number) => Promise<void>;
  /** Called immediately before each leg broadcast attempt. */
  onBroadcast?: () => void;
};

export type SignedEthSwapLegLike = { rawTx: string; hash: string };

const errText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

async function pollReceipt(
  deps: EthSwapFlowDeps, hash: string, from: string, to: string,
): Promise<EthSwapReceiptState> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let state: EthSwapReceiptState = "unknown";
  for (let attempt = 0; attempt < deps.pollAttempts; attempt++) {
    await sleep(deps.pollDelayMs);
    state = await deps.readReceipt(hash, from, to);
    if (state === "0x1" || state === "0x0") return state;
  }
  return state;
}

async function broadcastLeg(
  deps: EthSwapFlowDeps, record: EthSwapFeeResume, leg: SignedEthSwapLegLike,
): Promise<void> {
  if (!deps.persistLock(record, leg.hash))
    throw new Error("Send lock couldn't be stored, so nothing more was sent. Check activity before sending again.");
  deps.onBroadcast?.();
  try {
    const result = await deps.rpc("primary", "eth_sendRawTransaction", [leg.rawTx]);
    if (typeof result !== "string" || result.toLowerCase() !== leg.hash.toLowerCase())
      throw new Error("Ethereum broadcast answer didn't match the signed swap. Check activity before sending again.");
  } catch (error) {
    if (/already known/i.test(errText(error))) return;
    throw error;
  }
}

/**
 * Broadcast approve (sells, exact amount) then swap, and the
 * 0.85% fee leg ONLY after the swap receipt succeeds on two
 * endpoints. The resume record is persisted before the first
 * broadcast; terminal outcomes (fill+fee landed, swap reverted,
 * approval reverted, pre-swap deadline/sim abort) clear the lock,
 * unknown outcomes keep it with the record for resume.
 */
export async function runEthSwapFlow(
  deps: EthSwapFlowDeps,
  input: {
    intentId: string;
    from: string;
    assetContract: string;
    deadlineSec: number;
    approve: SignedEthSwapLegLike | null;
    swap: SignedEthSwapLegLike;
    fee: SignedEthSwapLegLike;
    /** Simulate the exact swap after the approval lands. */
    simulateAfterApprove: () => Promise<void>;
    onSwapHash?: (hash: string) => void;
  },
): Promise<{ approveHash: string | null; swapHash: string; feeHash: string }> {
  const record: EthSwapFeeResume = {
    v: 1, intentId: input.intentId, from: input.from,
    swapHash: input.swap.hash, feeHash: input.fee.hash,
    feeRawTx: input.fee.rawTx, deadlineSec: input.deadlineSec,
  };
  // M1: persist public signed fee bytes + swap hash BEFORE any
  // broadcast (stronger than before-swap-only: a close during the
  // approval still leaves a resumable, non-evadable record).
  if (!deps.persistLock(record, input.approve?.hash ?? input.swap.hash))
    throw new Error("Send lock couldn't be stored, so nothing was signed or sent.");
  let approveLanded = false;
  if (input.approve) {
    await broadcastLeg(deps, record, input.approve);
    const approveStatus = await pollReceipt(deps, input.approve.hash, input.from, input.assetContract);
    if (approveStatus === "0x0") {
      deps.clearLock();
      throw new Error("The approval failed on Ethereum, so the swap was not sent and no fee was charged. Review again.");
    }
    if (approveStatus !== "0x1")
      throw new Error("The approval is still unconfirmed, so the swap was not sent. Check activity before sending again — reopening the swap resumes the fee check.");
    approveLanded = true;
    // M4: deadline headroom + simulation before the swap can go out.
    if (!ethSwapDeadlineOk(input.deadlineSec, deps.nowMs())) {
      deps.clearLock();
      throw new Error("This swap review ran out of time after the approval landed, so the swap was not sent and no fee was charged. The exact-amount approval stays on the router for your next signed swap; review again for a fresh quote.");
    }
    try {
      await input.simulateAfterApprove();
    } catch (error) {
      deps.clearLock();
      throw new Error(`${errText(error)} The approval landed and stays on the router for your next signed swap, so a fresh review will not need it again.`);
    }
  }
  if (!ethSwapDeadlineOk(input.deadlineSec, deps.nowMs())) {
    deps.clearLock();
    throw new Error(approveLanded
      ? "This swap review ran out of time, so the swap was not sent and no fee was charged. The exact-amount approval stays on the router for your next signed swap; review again for a fresh quote."
      : "This swap review ran out of time, so nothing was sent and no fee was charged. Review again for a fresh quote.");
  }
  input.onSwapHash?.(input.swap.hash);
  await broadcastLeg(deps, record, input.swap);
  const swapStatus = await pollReceipt(deps, input.swap.hash, input.from, UNISWAP_SWAP_ROUTER02);
  if (swapStatus === "0x0") {
    deps.clearLock();
    throw new Error("The swap reverted on Ethereum (price moved past your minimum or the deadline passed). No SolPortal fee was charged; network gas may have been. Nothing was sent again.");
  }
  if (swapStatus !== "0x1")
    throw new Error("The swap is still unconfirmed. Check activity before sending again — the send lock stays on, the fee leg was not broadcast, and reopening the swap resumes the fee check.");
  // Fill confirmed on two endpoints: only now may the fee go out.
  await broadcastLeg(deps, record, input.fee);
  const feeStatus = await pollReceipt(deps, input.fee.hash, input.from, ETH_SWAP_FEE_WALLET);
  if (feeStatus === "0x0") {
    // A reverted fee leg consumed its nonce; those exact bytes can
    // never land, so the lock is terminal — but say so plainly.
    deps.clearLock();
    throw new Error("The swap filled, but the 0.85% fee leg failed on Ethereum and cannot be resent as signed. Check activity before sending again.");
  }
  if (feeStatus !== "0x1")
    throw new Error("The swap filled, but the 0.85% fee leg is still unconfirmed. Check activity before sending again — the send lock stays on and reopening the swap resumes the fee check.");
  deps.clearLock();
  return { approveHash: input.approve?.hash ?? null, swapHash: input.swap.hash, feeHash: input.fee.hash };
}

export type EthSwapResumeOutcome =
  | "fee-paid"
  | "cleared-no-fill"
  | "fee-failed"
  | "pending";

/**
 * Resume a persisted fee record on reopen. Swap receipt 0x1 ->
 * broadcast stored fee bytes (unless already landed); swap 0x0 ->
 * clear, no fee; swap absent on both endpoints past deadline +
 * grace -> the swap can no longer fill (mined later it reverts on
 * its deadline), clear; anything else stays locked ("pending").
 */
export async function resumeEthSwapFeeFlow(
  deps: EthSwapFlowDeps,
  record: EthSwapFeeResume,
): Promise<{ outcome: EthSwapResumeOutcome; swapHash: string; feeHash: string }> {
  const swapStatus = await deps.readReceipt(record.swapHash, record.from, UNISWAP_SWAP_ROUTER02);
  if (swapStatus === "0x0") {
    deps.clearLock();
    return { outcome: "cleared-no-fill", swapHash: record.swapHash, feeHash: record.feeHash };
  }
  if (swapStatus === "absent") {
    // Grace past the signed deadline: after this the multicall
    // reverts if mined, so no fill can ever owe the fee.
    if (deps.nowMs() > record.deadlineSec * 1000 + 120_000) {
      deps.clearLock();
      return { outcome: "cleared-no-fill", swapHash: record.swapHash, feeHash: record.feeHash };
    }
    return { outcome: "pending", swapHash: record.swapHash, feeHash: record.feeHash };
  }
  if (swapStatus !== "0x1")
    return { outcome: "pending", swapHash: record.swapHash, feeHash: record.feeHash };
  // Fill confirmed: fee leg next, exactly as signed.
  const feeBefore = await deps.readReceipt(record.feeHash, record.from, ETH_SWAP_FEE_WALLET);
  if (feeBefore === "0x1") {
    deps.clearLock();
    return { outcome: "fee-paid", swapHash: record.swapHash, feeHash: record.feeHash };
  }
  if (feeBefore === "0x0") {
    deps.clearLock();
    return { outcome: "fee-failed", swapHash: record.swapHash, feeHash: record.feeHash };
  }
  await broadcastLeg(deps, record, { rawTx: record.feeRawTx, hash: record.feeHash });
  const feeStatus = await pollReceipt(deps, record.feeHash, record.from, ETH_SWAP_FEE_WALLET);
  if (feeStatus === "0x1") {
    deps.clearLock();
    return { outcome: "fee-paid", swapHash: record.swapHash, feeHash: record.feeHash };
  }
  if (feeStatus === "0x0") {
    deps.clearLock();
    return { outcome: "fee-failed", swapHash: record.swapHash, feeHash: record.feeHash };
  }
  return { outcome: "pending", swapHash: record.swapHash, feeHash: record.feeHash };
}
