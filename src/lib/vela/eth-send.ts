// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * PR3 Ethereum native ETH plain send — pure rules, no key material.
 * Signer (mainnet-multichain.ts, keystore chunk) builds the exact
 * type-2 transaction from structured intent and re-checks every
 * field here before signing: chainId 1 only, empty data, empty
 * access list, gasLimit exactly 21000, signer fee ceilings, dual
 * beta cap (0.04 ETH unit ceiling AND 1 SOL-equivalent value cap on
 * amount + fee maximum, fresh two-source price, lower wins).
 * PR4 adds pinned Ethereum USDC/USDT ERC-20 transfer only: signer
 * builds exact transfer(address,uint256) calldata (0xa9059cbb) to
 * the pinned contract, value 0, chainId 1, type-2, fixed gas limit,
 * dual cap 50 units AND 1 SOL-equivalent on token value + gas fee
 * maximum (fresh two-source prices for BOTH legs, lower wins).
 * ETH Market 5 (2027-01-01) adds LINK/UNI/PEPE/AAVE/SHIB on the
 * same shape with per-coin unit ceilings near 1 SOL of value
 * (15 / 25 / 30,000,000 / 1.5 / 30,000,000, all 18 decimals
 * re-read on-chain) AND the same 1 SOL-equivalent cap incl. gas.
 * approve/permit/transferFrom/copycat contracts are impossible in
 * this shape: the caller names an asset id, never a contract or
 * calldata, and decode-check + relay guard re-derive every field.
 * PR5 adds BNB Chain (chainId 56) native BNB + pinned BEP-20
 * USDT/USDC on the same generalized EVM rules: type-2 (BEP-226;
 * base fee is pinned at 0, so maxFee == maxPriority is the whole
 * price and a nonzero base fee read refuses in mainnet.ts), dual
 * cap 0.2 BNB / 50 stable units AND 1 SOL-equivalent including the
 * gas maximum, lower wins. BSC stables are Binance-Peg tokens with
 * 18 decimals (verified on-chain identity below), NOT 6 like their
 * Ethereum namesakes — the cap unit count differs by 10^12.
 */
import type { PriceQuote, SendResult } from "@/lib/vela/send-contract";

/**
 * Dependency-free by design (keystore chunk rule, scripts/key-bundle):
 * the signer imports this module, so it must not pull shell modules
 * back into the keystore. Cap constants mirror the send-contract
 * registry row; eth-send.test.ts pins them equal so they cannot drift.
 */
const sendRefuse = (code: "over-cap" | "bad-address" | "unsupported" | "unpriced" | "stale-price" | "price-divergence", reason: string) =>
  ({ ok: false, code, reason }) as const;
export const ETH_VALUE_CAP_SOL = 1;
const PRICE_MAX_AGE_MS = 120_000;
const PRICE_MAX_DIVERGENCE = 0.05;

function freshEthPriceRange(a: PriceQuote | null, b: PriceQuote | null, nowMs: number, label = "ETH"): SendResult<{ lo: number; hi: number }> {
  if (!a || !b) return sendRefuse("unpriced", `No fresh price for ${label}, so the beta cap can't be checked. Sending is paused.`);
  if (!Number.isFinite(nowMs)) return sendRefuse("stale-price", "Price time can't be checked, so sending is paused.");
  for (const q of [a, b]) {
    if (!Number.isFinite(q.atMs)) return sendRefuse("stale-price", "Price time can't be checked, so sending is paused.");
    if (!Number.isFinite(q.solPerUnit) || q.solPerUnit <= 0) return sendRefuse("unpriced", `Price for ${label} isn't usable, so the beta cap can't be checked.`);
    if (nowMs - q.atMs > PRICE_MAX_AGE_MS || q.atMs > nowMs + 30_000) return sendRefuse("stale-price", "Price is stale. Refresh and review again before sending.");
  }
  const hi = Math.max(a.solPerUnit, b.solPerUnit);
  const lo = Math.min(a.solPerUnit, b.solPerUnit);
  if ((hi - lo) / lo > PRICE_MAX_DIVERGENCE) return sendRefuse("price-divergence", "Price sources disagree, so the beta cap can't be checked safely.");
  return { ok: true, value: { lo, hi } };
}

/** Cap checks value at the HIGHER source (conservative). */
function freshEthPrice(a: PriceQuote | null, b: PriceQuote | null, nowMs: number, label = "ETH"): SendResult<number> {
  const range = freshEthPriceRange(a, b, nowMs, label);
  return range.ok ? { ok: true, value: range.value.hi } : range;
}

export const ETH_CHAIN_ID = 1;
export const ETH_DECIMALS = 18;
export const ETH_GAS_LIMIT = 21_000n;
/** Signer ceilings: RPC above these refuses, never auto-raises. */
export const ETH_MAX_FEE_PER_GAS_CEILING = 250_000_000_000n; // 250 gwei
export const ETH_MAX_PRIORITY_FEE_CEILING = 25_000_000_000n; // 25 gwei
export const ETH_FEE_MAX_CEILING_WEI = ETH_GAS_LIMIT * ETH_MAX_FEE_PER_GAS_CEILING; // 0.00525 ETH
export const ETH_SEND_CAP_WEI = 40_000_000_000_000_000n; // 0.04 ETH, mirrors registry

export type EthSendIntent = {
  /** Full recipient, exactly as reviewed (EIP-55 checksummed by signer). */
  destination: string;
  amountWei: bigint;
  expiresAtMs: number;
};

export type EthTxFields = {
  chainId: bigint;
  nonce: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
  gasLimit: bigint;
  to: string;
  value: bigint;
  data: Uint8Array;
  accessList: ReadonlyArray<readonly [string, readonly string[]]>;
};

/** Format wei as a plain ETH decimal, trailing zeros trimmed. */
export function formatEth(wei: bigint): string {
  if (wei < 0n) return "0";
  const base = 10n ** 18n;
  const whole = wei / base;
  const frac = (wei % base).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** Parse a plain ETH decimal to wei; null on junk or >18 places. Never floats. */
export function parseEth(value: string): bigint | null {
  const v = value.trim();
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  const [whole, frac = ""] = v.split(".");
  if (frac.length > 18) return null;
  return BigInt(whole!) * 10n ** 18n + BigInt(frac.padEnd(18, "0") || "0");
}

/**
 * Destination shape only (0x+40hex, non-zero). Mixed-case EIP-55
 * checksum is verified in the keystore signer, which owns keccak;
 * a bad checksum refuses there with zero signatures.
 */
function validateEvmDestination(to: string, from: string | undefined, network: string): SendResult<{ address: string; mixedCase: boolean }> {
  const v = typeof to === "string" ? to.trim() : "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(v))
    return sendRefuse("bad-address", `That isn't a valid ${network} address (0x followed by 40 characters). Nothing was sent.`);
  const body = v.slice(2);
  if (/^0+$/.test(body)) return sendRefuse("bad-address", "That's the zero address. Funds sent there are burned. Nothing was sent.");
  // Precompiles / low addresses burn plain sends; refuse the first 256.
  if (BigInt(v) < 256n) return sendRefuse("bad-address", "That's a system address, not a wallet. Nothing was sent.");
  if (from && v.toLowerCase() === from.toLowerCase())
    return sendRefuse("bad-address", `That's this wallet's own ${network} address. Nothing was sent.`);
  const mixedCase = body !== body.toLowerCase() && body !== body.toUpperCase();
  return { ok: true, value: { address: v, mixedCase } };
}

export function validateEthDestination(to: string, from?: string): SendResult<{ address: string; mixedCase: boolean }> {
  return validateEvmDestination(to, from, "Ethereum");
}

/** Same shape rules on BNB Chain; the address format is shared, the network is not. */
export function validateBnbDestination(to: string, from?: string): SendResult<{ address: string; mixedCase: boolean }> {
  return validateEvmDestination(to, from, "BNB Chain");
}

/**
 * Dual cap + fee ceilings on exact fields. Value cap covers
 * amount + fee maximum (gas is native value leaving the wallet),
 * priced fresh from two sources at sign time; higher price wins.
 */
type NativeSendCapConfig = {
  symbol: string;
  gasLimit: bigint;
  capWei: bigint;
  capLabel: string;
  maxFeeCeiling: bigint;
  priorityCeiling: bigint;
  feeMaxCeilingWei: bigint;
  priceLabel: string;
};

function checkNativeSendCap(input: {
  amountWei: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  gasLimit: bigint;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}, cfg: NativeSendCapConfig): SendResult<{ capSharePct: number; valueSol: number; solPerUnit: number; feeMaxWei: bigint }> {
  if (input.gasLimit !== cfg.gasLimit)
    return sendRefuse("unsupported", `Only a plain ${cfg.symbol} transfer (${cfg.gasLimit.toLocaleString("en-US")} gas) can be signed here. Nothing was sent.`);
  if (input.maxFeePerGas <= 0n || input.maxPriorityFeePerGas < 0n || input.maxPriorityFeePerGas > input.maxFeePerGas)
    return sendRefuse("unsupported", "Gas price is invalid. Nothing was sent.");
  if (input.maxFeePerGas > cfg.maxFeeCeiling || input.maxPriorityFeePerGas > cfg.priorityCeiling)
    return sendRefuse("over-cap", "Network gas is above the beta ceiling right now. Nothing was sent.");
  const feeMaxWei = input.gasLimit * input.maxFeePerGas;
  if (feeMaxWei > cfg.feeMaxCeilingWei)
    return sendRefuse("over-cap", "Fee maximum is above the beta ceiling. Nothing was sent.");
  const price = freshEthPrice(input.prices[0], input.prices[1], input.nowMs, cfg.priceLabel);
  if (!price.ok) return price;
  if (input.amountWei <= 0n) return sendRefuse("over-cap", "Enter an amount above zero.");
  if (input.amountWei > cfg.capWei)
    return sendRefuse("over-cap", `Beta cap: up to ${cfg.capLabel} per send. Nothing was sent.`);
  const totalWei = input.amountWei + feeMaxWei;
  const valueSol = (Number(totalWei / 10n ** 18n) + Number(totalWei % 10n ** 18n) / 1e18) * price.value;
  if (!Number.isFinite(valueSol) || valueSol > ETH_VALUE_CAP_SOL)
    return sendRefuse("over-cap", "Beta cap: up to 1 SOL of value per send, including the fee maximum. Nothing was sent.");
  const capSharePct = Math.min(100, Math.max((valueSol / ETH_VALUE_CAP_SOL) * 100,
    Number((input.amountWei * 10_000n) / cfg.capWei) / 100));
  return { ok: true, value: { capSharePct, valueSol, solPerUnit: price.value, feeMaxWei } };
}

export function checkEthSendCap(input: {
  amountWei: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  gasLimit: bigint;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}): SendResult<{ capSharePct: number; valueSol: number; solPerEth: number; feeMaxWei: bigint }> {
  const r = checkNativeSendCap(input, {
    symbol: "ETH", gasLimit: ETH_GAS_LIMIT, capWei: ETH_SEND_CAP_WEI, capLabel: "0.04 ETH",
    maxFeeCeiling: ETH_MAX_FEE_PER_GAS_CEILING, priorityCeiling: ETH_MAX_PRIORITY_FEE_CEILING,
    feeMaxCeilingWei: ETH_FEE_MAX_CEILING_WEI, priceLabel: "ETH",
  });
  return r.ok ? { ok: true, value: { capSharePct: r.value.capSharePct, valueSol: r.value.valueSol, solPerEth: r.value.solPerUnit, feeMaxWei: r.value.feeMaxWei } } : r;
}

/* ---------------- PR4 pinned ERC-20 stables (USDC/USDT) ---------------- */

/**
 * The ONLY ERC-20 assets this signer can move, pinned by exact
 * contract (EIP-55 form). Callers pass an asset id; a copycat
 * contract, another ERC-20, or a same-symbol token on another
 * chain has no id here and can never be signed. Decimals pinned per coin (stables 6, ETH Market 5: 18).
 */
export const ERC20_SEND_ASSETS = Object.freeze([
  Object.freeze({ id: "eth.usdc", symbol: "USDC", name: "USD Coin on Ethereum", contract: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6, capUnits: 50_000_000n, capLabel: "50" }),
  Object.freeze({ id: "eth.usdt", symbol: "USDT", name: "Tether USD on Ethereum", contract: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6, capUnits: 50_000_000n, capLabel: "50" }),
  Object.freeze({ id: "eth.link", symbol: "LINK", name: "Chainlink on Ethereum", contract: "0x514910771AF9Ca656af840dff83E8264EcF986CA", decimals: 18, capUnits: 15_000_000_000_000_000_000n, capLabel: "15" }),
  Object.freeze({ id: "eth.uni", symbol: "UNI", name: "Uniswap on Ethereum", contract: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", decimals: 18, capUnits: 25_000_000_000_000_000_000n, capLabel: "25" }),
  Object.freeze({ id: "eth.pepe", symbol: "PEPE", name: "Pepe on Ethereum", contract: "0x6982508145454Ce325dDbE47a25d4ec3d2311933", decimals: 18, capUnits: 30_000_000_000_000_000_000_000_000n, capLabel: "30,000,000" }),
  Object.freeze({ id: "eth.aave", symbol: "AAVE", name: "Aave on Ethereum", contract: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9", decimals: 18, capUnits: 1_500_000_000_000_000_000n, capLabel: "1.5" }),
  Object.freeze({ id: "eth.shib", symbol: "SHIB", name: "Shiba Inu on Ethereum", contract: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE", decimals: 18, capUnits: 30_000_000_000_000_000_000_000_000n, capLabel: "30,000,000" }),
] as const);
export type Erc20SendAsset = (typeof ERC20_SEND_ASSETS)[number];
export type Erc20SendAssetId = Erc20SendAsset["id"];

/** Resolve by exact asset id only. Unknown/copycat ids refuse. */
export function erc20SendAsset(id: unknown): Erc20SendAsset | null {
  return ERC20_SEND_ASSETS.find((a) => a.id === id) ?? null;
}
/** Resolve by exact pinned contract (case-insensitive hex). Copycats refuse. */
export function erc20AssetByContract(contract: unknown): Erc20SendAsset | null {
  if (typeof contract !== "string") return null;
  return ERC20_SEND_ASSETS.find((a) => a.contract.toLowerCase() === contract.toLowerCase()) ?? null;
}

export const ERC20_TRANSFER_SELECTOR = "0xa9059cbb"; // transfer(address,uint256)
export const ERC20_BALANCE_OF_SELECTOR = "0x70a08231"; // balanceOf(address)
/** Fixed signer gas limit: plain USDC/USDT transfer uses ~46-65k; 100k
 *  leaves headroom for a fresh recipient slot, unused gas refunds, and
 *  the fee maximum in the cap is computed on this exact limit. */
export const ERC20_GAS_LIMIT = 100_000n;
export const ERC20_SEND_CAP_UNITS = 50_000_000n; // 50 units, mirrors registry
export const ERC20_VALUE_CAP_SOL = 1;
export const ERC20_FEE_MAX_CEILING_WEI = ERC20_GAS_LIMIT * ETH_MAX_FEE_PER_GAS_CEILING;

export type Erc20SendIntent = {
  assetId: Erc20SendAssetId;
  /** Full recipient, exactly as reviewed (EIP-55 checked by signer). */
  destination: string;
  amountUnits: bigint;
  expiresAtMs: number;
};

const pad32 = (hexBody: string): string => hexBody.toLowerCase().padStart(64, "0");

function transferCalldata(destination: string, amountUnits: bigint, capUnits: bigint, network: string, capLabel = "50"): Uint8Array {
  if (!/^0x[0-9a-fA-F]{40}$/.test(destination)) throw new Error(`That isn't a valid ${network} address. Nothing was sent.`);
  if (amountUnits <= 0n || amountUnits > capUnits)
    throw new Error(`Beta cap: up to ${capLabel} per send. Nothing was sent.`);
  return hexBytes(`${ERC20_TRANSFER_SELECTOR}${pad32(destination.slice(2))}${pad32(amountUnits.toString(16))}`);
}

/** Signer-built transfer calldata: selector + padded recipient + amount. Nothing else exists. Cap is the named asset's own ceiling; no asset = the stable ceiling. */
export function erc20TransferCalldata(destination: string, amountUnits: bigint, asset?: Erc20SendAsset): Uint8Array {
  return transferCalldata(destination, amountUnits, asset?.capUnits ?? ERC20_SEND_CAP_UNITS, "Ethereum", asset?.capLabel ?? "50");
}

/** balanceOf(owner) calldata for the pinned-contract balance read. */
export function erc20BalanceOfCalldata(owner: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) throw new Error("That isn't a valid Ethereum address. Nothing was sent.");
  return `${ERC20_BALANCE_OF_SELECTOR}${pad32(owner.slice(2))}`;
}

/** Parse exact transfer calldata; null on any other selector/shape/padding. */
export function parseErc20TransferCalldata(data: Uint8Array): { destination: string; amountUnits: bigint } | null {
  if (data.length !== 68) return null;
  if (bytesHex(data.subarray(0, 4)) !== ERC20_TRANSFER_SELECTOR) return null;
  if (data.subarray(4, 16).some((b) => b !== 0)) return null; // address padding must be zero
  const destination = bytesHex(data.subarray(16, 36));
  let amountUnits = 0n;
  for (const b of data.subarray(36, 68)) amountUnits = amountUnits * 256n + BigInt(b);
  return { destination, amountUnits };
}

/**
 * Dual cap for ERC-20: 50-unit ceiling AND 1 SOL-equivalent value
 * cap on token value + gas fee maximum, lower wins. Both legs are
 * priced fresh from two sources at sign time; the higher quote of
 * each pair wins so value is never understated. Gas is native ETH
 * leaving the wallet, so it counts even though value:0 on the tx.
 */
type TokenSendCapConfig = {
  symbol: string;
  decimals: number;
  capUnits: bigint;
  capLabel?: string;
  gasLimit: bigint;
  maxFeeCeiling: bigint;
  priorityCeiling: bigint;
  feeMaxCeilingWei: bigint;
  tokenPriceLabel: string;
  nativePriceLabel: string;
};

function checkTokenSendCap(input: {
  amountUnits: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  gasLimit: bigint;
  tokenPrices: readonly [PriceQuote | null, PriceQuote | null];
  nativePrices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}, cfg: TokenSendCapConfig): SendResult<{ capSharePct: number; valueSol: number; tokenValueSol: number; gasValueSol: number; feeMaxWei: bigint }> {
  if (input.gasLimit !== cfg.gasLimit)
    return sendRefuse("unsupported", `Only a plain ${cfg.symbol} transfer (${cfg.gasLimit} gas) can be signed here. Nothing was sent.`);
  if (input.maxFeePerGas <= 0n || input.maxPriorityFeePerGas < 0n || input.maxPriorityFeePerGas > input.maxFeePerGas)
    return sendRefuse("unsupported", "Gas price is invalid. Nothing was sent.");
  if (input.maxFeePerGas > cfg.maxFeeCeiling || input.maxPriorityFeePerGas > cfg.priorityCeiling)
    return sendRefuse("over-cap", "Network gas is above the beta ceiling right now. Nothing was sent.");
  const feeMaxWei = input.gasLimit * input.maxFeePerGas;
  if (feeMaxWei > cfg.feeMaxCeilingWei)
    return sendRefuse("over-cap", "Fee maximum is above the beta ceiling. Nothing was sent.");
  if (input.amountUnits <= 0n) return sendRefuse("over-cap", "Enter an amount above zero.");
  if (input.amountUnits > cfg.capUnits)
    return sendRefuse("over-cap", `Beta cap: up to ${cfg.capLabel ?? "50"} ${cfg.symbol} per send. Nothing was sent.`);
  const tokenPrice = freshEthPrice(input.tokenPrices[0], input.tokenPrices[1], input.nowMs, cfg.tokenPriceLabel);
  if (!tokenPrice.ok) return tokenPrice;
  const nativePrice = freshEthPrice(input.nativePrices[0], input.nativePrices[1], input.nowMs, cfg.nativePriceLabel);
  if (!nativePrice.ok) return nativePrice;
  // Split whole/frac so 18-decimal unit counts (5e19) never lose
  // precision through Number(bigint) at the cap boundary.
  const scale = 10n ** BigInt(cfg.decimals);
  const tokenValueSol = (Number(input.amountUnits / scale) + Number(input.amountUnits % scale) / Number(scale)) * tokenPrice.value;
  const gasValueSol = (Number(feeMaxWei / 10n ** 18n) + Number(feeMaxWei % 10n ** 18n) / 1e18) * nativePrice.value;
  const valueSol = tokenValueSol + gasValueSol;
  if (!Number.isFinite(valueSol) || valueSol > ERC20_VALUE_CAP_SOL)
    return sendRefuse("over-cap", "Beta cap: up to 1 SOL of value per send, including the gas fee maximum. Nothing was sent.");
  const capSharePct = Math.min(100, Math.max(valueSol * 100,
    Number((input.amountUnits * 10_000n) / cfg.capUnits) / 100));
  return { ok: true, value: { capSharePct, valueSol, tokenValueSol, gasValueSol, feeMaxWei } };
}

export function checkErc20SendCap(input: {
  asset: Erc20SendAsset;
  amountUnits: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  gasLimit: bigint;
  tokenPrices: readonly [PriceQuote | null, PriceQuote | null];
  ethPrices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}): SendResult<{ capSharePct: number; valueSol: number; tokenValueSol: number; gasValueSol: number; feeMaxWei: bigint }> {
  return checkTokenSendCap(
    { amountUnits: input.amountUnits, maxFeePerGas: input.maxFeePerGas, maxPriorityFeePerGas: input.maxPriorityFeePerGas,
      gasLimit: input.gasLimit, tokenPrices: input.tokenPrices, nativePrices: input.ethPrices, nowMs: input.nowMs },
    { symbol: input.asset.symbol, decimals: input.asset.decimals, capUnits: input.asset.capUnits, capLabel: input.asset.capLabel,
      gasLimit: ERC20_GAS_LIMIT, maxFeeCeiling: ETH_MAX_FEE_PER_GAS_CEILING,
      priorityCeiling: ETH_MAX_PRIORITY_FEE_CEILING, feeMaxCeilingWei: ERC20_FEE_MAX_CEILING_WEI,
      tokenPriceLabel: `${input.asset.symbol} on Ethereum`, nativePriceLabel: "ETH" });
}

/**
 * Server eth_call guard (PR4): ONLY balanceOf(owner) and a transfer
 * simulation against a pinned contract, exact key sets, value 0.
 * approve/permit/transferFrom/copycat/arbitrary calls refuse here
 * before anything reaches an endpoint.
 */
type PinnedTokenAsset = { id: string; symbol: string; contract: string; decimals: number; capUnits?: bigint };

function tokenEthCallOk(
  call: unknown,
  assetByContract: (contract: unknown) => PinnedTokenAsset | null,
  capUnits: bigint | ((asset: PinnedTokenAsset) => bigint),
  allowDecimals: boolean,
  validateDestination: (to: string, from?: string) => SendResult<{ address: string; mixedCase: boolean }>,
): boolean {
  if (!call || typeof call !== "object" || Array.isArray(call)) return false;
  const c = call as Record<string, unknown>;
  const keys = Object.keys(c).sort().join(",");
  if (typeof c.to !== "string" || typeof c.data !== "string") return false;
  const asset = assetByContract(c.to);
  if (!asset || c.to !== asset.contract) return false; // exact pinned form only
  if (!/^0x[0-9a-f]+$/.test(c.data)) return false;
  if (keys === "data,to") {
    // decimals(): bare selector, nothing else (BEP-20 identity read).
    if (allowDecimals && c.data === ERC20_DECIMALS_SELECTOR) return true;
    // balanceOf(owner): selector + zero-padded owner, nothing else.
    return c.data.length === 2 + 8 + 64 && c.data.startsWith(ERC20_BALANCE_OF_SELECTOR) &&
      /^0{24}[0-9a-f]{40}$/.test(c.data.slice(10)) && !/^0+$/.test(c.data.slice(34));
  }
  if (keys === "data,from,to" || keys === "data,from,to,value") {
    if (keys.endsWith(",value") && c.value !== "0x0") return false;
    if (typeof c.from !== "string" || !validateDestination(c.from).ok) return false;
    let parsed: { destination: string; amountUnits: bigint } | null;
    try { parsed = parseErc20TransferCalldata(hexBytes(c.data)); } catch { return false; }
    const cap = typeof capUnits === "function" ? capUnits(asset) : capUnits;
    if (!parsed || parsed.amountUnits <= 0n || parsed.amountUnits > cap) return false;
    if (!validateDestination(parsed.destination, c.from).ok) return false;
    if (parsed.destination.toLowerCase() === asset.contract.toLowerCase()) return false;
    return true;
  }
  return false;
}

export function erc20EthCallOk(call: unknown): boolean {
  return tokenEthCallOk(call, erc20AssetByContract, (asset) => asset.capUnits ?? ERC20_SEND_CAP_UNITS, false, validateEthDestination);
}

export const ERC20_DECIMALS_SELECTOR = "0x313ce567"; // decimals()

/* ---------------- PR5 BNB Chain native + BEP-20 (stables + Market 5) ---------------- */

export const BNB_CHAIN_ID = 56;
export const BNB_DECIMALS = 18;
export const BNB_GAS_LIMIT = 21_000n;
/**
 * Signer ceilings: BSC base fee is pinned at 0 (BEP-226) and the
 * observed validator minimum / suggested priority is 0.05 gwei, so
 * 10 gwei is a 200x headroom ceiling — above it refuses, never
 * auto-raises. maxFee == maxPriority is enforced by the reader in
 * mainnet.ts (whole price, no base-fee auction to forecast).
 */
export const BNB_MAX_FEE_PER_GAS_CEILING = 10_000_000_000n; // 10 gwei
export const BNB_MAX_PRIORITY_FEE_CEILING = 10_000_000_000n; // 10 gwei
/** Validator-minimum floor the reader applies when RPC suggests less. */
export const BNB_PRIORITY_FEE_FLOOR = 50_000_000n; // 0.05 gwei
export const BNB_FEE_MAX_CEILING_WEI = BNB_GAS_LIMIT * BNB_MAX_FEE_PER_GAS_CEILING;
export const BNB_SEND_CAP_WEI = 200_000_000_000_000_000n; // 0.2 BNB, mirrors registry
export const BNB_VALUE_CAP_SOL = 1;

export type BnbSendIntent = {
  destination: string;
  amountWei: bigint;
  expiresAtMs: number;
};

/** Format wei as a plain BNB decimal (18 decimals, same shape as ETH). */
export const formatBnb = formatEth;
/** Parse a plain BNB decimal to wei; null on junk or >18 places. */
export const parseBnb = parseEth;

export function checkBnbSendCap(input: {
  amountWei: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  gasLimit: bigint;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}): SendResult<{ capSharePct: number; valueSol: number; solPerBnb: number; feeMaxWei: bigint }> {
  const r = checkNativeSendCap(input, {
    symbol: "BNB", gasLimit: BNB_GAS_LIMIT, capWei: BNB_SEND_CAP_WEI, capLabel: "0.2 BNB",
    maxFeeCeiling: BNB_MAX_FEE_PER_GAS_CEILING, priorityCeiling: BNB_MAX_PRIORITY_FEE_CEILING,
    feeMaxCeilingWei: BNB_FEE_MAX_CEILING_WEI, priceLabel: "BNB",
  });
  return r.ok ? { ok: true, value: { capSharePct: r.value.capSharePct, valueSol: r.value.valueSol, solPerBnb: r.value.solPerUnit, feeMaxWei: r.value.feeMaxWei } } : r;
}

/**
 * The ONLY BEP-20 assets this signer can move, pinned by exact
 * contract: the Binance-Peg stables (18 decimals, not 6) plus the
 * BNB Market 5 native tokens ASTER/CAKE/TWT (Joe 2027-01-01, all
 * 18 decimals, re-read on-chain before every send). Per-coin unit
 * ceilings are sized near 1 SOL of value at listing prices; the
 * 1 SOL-equivalent value cap including the gas maximum still binds
 * first when price rises — lower wins, enforced here in the signer.
 * Callers pass an asset id; a copycat contract or same-symbol token
 * elsewhere has no id here.
 */
export const BEP20_SEND_ASSETS = Object.freeze([
  Object.freeze({ id: "bsc.usdc", symbol: "USDC", name: "USD Coin on BNB Chain", contract: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", decimals: 18, capUnits: 50_000_000_000_000_000_000n }),
  Object.freeze({ id: "bsc.usdt", symbol: "USDT", name: "Tether USD on BNB Chain", contract: "0x55d398326f99059fF775485246999027B3197955", decimals: 18, capUnits: 50_000_000_000_000_000_000n }),
  Object.freeze({ id: "bsc.aster", symbol: "ASTER", name: "Aster on BNB Chain", contract: "0x000ae314e2a2172a039b26378814c252734f556a", decimals: 18, capUnits: 250_000_000_000_000_000_000n }),
  Object.freeze({ id: "bsc.cake", symbol: "CAKE", name: "PancakeSwap on BNB Chain", contract: "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82", decimals: 18, capUnits: 50_000_000_000_000_000_000n }),
  Object.freeze({ id: "bsc.twt", symbol: "TWT", name: "Trust Wallet Token on BNB Chain", contract: "0x4b0f1812e5df2a09796481ff14017e6005508003", decimals: 18, capUnits: 400_000_000_000_000_000_000n }),
] as const);
export type Bep20SendAsset = (typeof BEP20_SEND_ASSETS)[number];
export type Bep20SendAssetId = Bep20SendAsset["id"];

export function bep20SendAsset(id: unknown): Bep20SendAsset | null {
  return BEP20_SEND_ASSETS.find((a) => a.id === id) ?? null;
}
export function bep20AssetByContract(contract: unknown): Bep20SendAsset | null {
  if (typeof contract !== "string") return null;
  return BEP20_SEND_ASSETS.find((a) => a.contract.toLowerCase() === contract.toLowerCase()) ?? null;
}

/** Fixed signer gas limit, same headroom logic as ERC-20 (unused refunds). */
export const BEP20_GAS_LIMIT = 100_000n;
/** Stable ceiling kept for callers/tests; per-coin caps live on BEP20_SEND_ASSETS. */
export const BEP20_SEND_CAP_UNITS = 50_000_000_000_000_000_000n;
export const BEP20_VALUE_CAP_SOL = 1;
export const BEP20_FEE_MAX_CEILING_WEI = BEP20_GAS_LIMIT * BNB_MAX_FEE_PER_GAS_CEILING;

export type Bep20SendIntent = {
  assetId: Bep20SendAssetId;
  destination: string;
  amountUnits: bigint;
  expiresAtMs: number;
};

/** Signer-built BEP-20 transfer calldata under the asset's own unit ceiling. */
export function bep20TransferCalldata(destination: string, amountUnits: bigint, asset?: Bep20SendAsset): Uint8Array {
  const capUnits = asset?.capUnits ?? BEP20_SEND_CAP_UNITS;
  return transferCalldata(destination, amountUnits, capUnits, "BNB Chain", String(capUnits / 10n ** 18n));
}

/** balanceOf(owner) calldata for the pinned BEP-20 balance read. */
export const bep20BalanceOfCalldata = erc20BalanceOfCalldata;

export function checkBep20SendCap(input: {
  asset: Bep20SendAsset;
  amountUnits: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  gasLimit: bigint;
  tokenPrices: readonly [PriceQuote | null, PriceQuote | null];
  bnbPrices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}): SendResult<{ capSharePct: number; valueSol: number; tokenValueSol: number; gasValueSol: number; feeMaxWei: bigint }> {
  return checkTokenSendCap(
    { amountUnits: input.amountUnits, maxFeePerGas: input.maxFeePerGas, maxPriorityFeePerGas: input.maxPriorityFeePerGas,
      gasLimit: input.gasLimit, tokenPrices: input.tokenPrices, nativePrices: input.bnbPrices, nowMs: input.nowMs },
    { symbol: input.asset.symbol, decimals: input.asset.decimals, capUnits: input.asset.capUnits,
      capLabel: String(input.asset.capUnits / 10n ** 18n),
      gasLimit: BEP20_GAS_LIMIT, maxFeeCeiling: BNB_MAX_FEE_PER_GAS_CEILING,
      priorityCeiling: BNB_MAX_PRIORITY_FEE_CEILING, feeMaxCeilingWei: BEP20_FEE_MAX_CEILING_WEI,
      tokenPriceLabel: `${input.asset.symbol} on BNB Chain`, nativePriceLabel: "BNB" });
}

/**
 * Server eth_call guard (PR5): ONLY decimals(), balanceOf(owner)
 * and a transfer simulation against a pinned BEP-20 contract,
 * exact key sets, value 0. The decimals read lets the client prove
 * the 18-decimal pin on both endpoints before signing.
 */
export function bep20EthCallOk(call: unknown): boolean {
  return tokenEthCallOk(call, bep20AssetByContract, (asset) => asset.capUnits ?? BEP20_SEND_CAP_UNITS, true, validateBnbDestination);
}

/* ---------------- RLP (closed shape only) ---------------- */

type RlpItem = Uint8Array | RlpItem[];

function rlpLength(length: number, offset: number): Uint8Array {
  if (length <= 55) return Uint8Array.of(offset + length);
  const bytes: number[] = [];
  let n = length;
  while (n > 0) { bytes.unshift(n & 0xff); n >>= 8; }
  return Uint8Array.of(offset + 55 + bytes.length, ...bytes);
}

export function rlpEncode(item: RlpItem): Uint8Array {
  if (Array.isArray(item)) {
    const parts = item.map(rlpEncode);
    const payload = concatBytes(parts);
    return concatBytes([rlpLength(payload.length, 0xc0), payload]);
  }
  if (item.length === 1 && item[0]! < 0x80) return item;
  return concatBytes([rlpLength(item.length, 0x80), item]);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Minimal big-endian bytes; 0 encodes as empty (RLP integer rule). */
export function bigintBytes(value: bigint): Uint8Array {
  if (value < 0n) throw new Error("Negative transaction field. Nothing was sent.");
  if (value === 0n) return new Uint8Array(0);
  const hex = value.toString(16);
  const padded = hex.length % 2 ? `0${hex}` : hex;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function hexBytes(hex: string): Uint8Array {
  const body = hex.replace(/^0x/, "");
  if (!/^[0-9a-fA-F]*$/.test(body) || body.length % 2) throw new Error("Bad hex field. Nothing was sent.");
  const out = new Uint8Array(body.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(body.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export const bytesHex = (bytes: Uint8Array): string =>
  `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;

/** Unsigned type-2 payload fields in EIP-1559 order. Closed: no data, no access list entries. */
export function ethTxUnsignedFields(tx: EthTxFields): RlpItem[] {
  return [
    bigintBytes(tx.chainId),
    bigintBytes(tx.nonce),
    bigintBytes(tx.maxPriorityFeePerGas),
    bigintBytes(tx.maxFeePerGas),
    bigintBytes(tx.gasLimit),
    hexBytes(tx.to),
    bigintBytes(tx.value),
    tx.data,
    tx.accessList.map(([address, keys]) => [hexBytes(address), keys.map(hexBytes)] as RlpItem),
  ];
}

/** Bytes that get hashed+sign­ed: 0x02 || rlp(unsigned fields). */
export function ethTxSigningPayload(tx: EthTxFields): Uint8Array {
  return concatBytes([Uint8Array.of(0x02), rlpEncode(ethTxUnsignedFields(tx))]);
}

/** Signed raw transaction: 0x02 || rlp(unsigned fields + yParity, r, s). */
export function ethTxRaw(tx: EthTxFields, yParity: number, r: bigint, s: bigint): Uint8Array {
  if (yParity !== 0 && yParity !== 1) throw new Error("Bad signature parity. Nothing was sent.");
  return concatBytes([
    Uint8Array.of(0x02),
    rlpEncode([...ethTxUnsignedFields(tx), bigintBytes(BigInt(yParity)), bigintBytes(r), bigintBytes(s)]),
  ]);
}

/* ---------------- decode-check exact bytes ---------------- */

function rlpDecode(bytes: Uint8Array, offset: number): { item: RlpItem; next: number } {
  if (offset >= bytes.length) throw new Error("Truncated transaction.");
  const prefix = bytes[offset]!;
  if (prefix < 0x80) return { item: bytes.subarray(offset, offset + 1), next: offset + 1 };
  const readLength = (lenOfLen: number, base: number): { length: number; start: number } => {
    if (lenOfLen === 0) return { length: prefix - base, start: offset + 1 };
    const start = offset + 1;
    if (start + lenOfLen > bytes.length) throw new Error("Truncated transaction.");
    let length = 0;
    for (let i = 0; i < lenOfLen; i++) length = length * 256 + bytes[start + i]!;
    if (length <= 55) throw new Error("Non-canonical RLP length.");
    return { length, start: start + lenOfLen };
  };
  if (prefix <= 0xb7) {
    const { length, start } = readLength(0, 0x80);
    if (start + length > bytes.length) throw new Error("Truncated transaction.");
    const item = bytes.subarray(start, start + length);
    if (length === 1 && item[0]! < 0x80) throw new Error("Non-canonical RLP string.");
    return { item, next: start + length };
  }
  if (prefix <= 0xbf) {
    const { length, start } = readLength(prefix - 0xb7, 0xb7);
    if (start + length > bytes.length) throw new Error("Truncated transaction.");
    return { item: bytes.subarray(start, start + length), next: start + length };
  }
  const isShort = prefix <= 0xf7;
  const { length, start } = isShort ? readLength(0, 0xc0) : readLength(prefix - 0xf7, 0xf7);
  const end = start + length;
  if (end > bytes.length) throw new Error("Truncated transaction.");
  const items: RlpItem[] = [];
  let cursor = start;
  while (cursor < end) {
    const decoded = rlpDecode(bytes, cursor);
    items.push(decoded.item);
    cursor = decoded.next;
  }
  if (cursor !== end) throw new Error("Malformed RLP list.");
  return { item: items, next: end };
}

const itemBigint = (item: RlpItem): bigint => {
  if (Array.isArray(item)) throw new Error("Transaction field has the wrong shape.");
  if (item.length > 0 && item[0] === 0) throw new Error("Non-canonical transaction integer.");
  let value = 0n;
  for (const b of item) value = value * 256n + BigInt(b);
  return value;
};

type DecodedType2 = {
  chainId: bigint; nonce: bigint; priority: bigint; maxFee: bigint; gas: bigint;
  to: string; value: bigint; data: Uint8Array; accessListLength: number;
  yParity: bigint; r: bigint; s: bigint;
};

/** Exported for the BNB PancakeSwap signer (bnb-swap.ts) decode-checks. */
export function decodeType2(raw: Uint8Array): DecodedType2 {
  if (raw[0] !== 0x02) throw new Error("Only type-2 transactions can be sent. Nothing was sent.");
  const { item, next } = rlpDecode(raw, 1);
  if (next !== raw.length || !Array.isArray(item) || item.length !== 12)
    throw new Error("Transaction shape isn't the reviewed send. Nothing was sent.");
  const [chainId, nonce, priority, maxFee, gas, to, value, data, accessList, yParity, r, s] = item as RlpItem[];
  if (Array.isArray(to) || (to as Uint8Array).length !== 20)
    throw new Error("Transaction shape isn't the reviewed send. Nothing was sent.");
  if (Array.isArray(data)) throw new Error("Transaction shape isn't the reviewed send. Nothing was sent.");
  if (!Array.isArray(accessList)) throw new Error("Transaction shape isn't the reviewed send. Nothing was sent.");
  return {
    chainId: itemBigint(chainId!), nonce: itemBigint(nonce!), priority: itemBigint(priority!),
    maxFee: itemBigint(maxFee!), gas: itemBigint(gas!), to: bytesHex(to as Uint8Array),
    value: itemBigint(value!), data: data as Uint8Array, accessListLength: accessList.length,
    yParity: itemBigint(yParity!), r: itemBigint(r!), s: itemBigint(s!),
  };
}

/** Exported for the BNB PancakeSwap signer (bnb-swap.ts) decode-checks. */
export function checkSignatureRange(d: DecodedType2): void {
  if (d.yParity !== 0n && d.yParity !== 1n) throw new Error("Bad signature parity. Nothing was sent.");
  const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  if (d.r <= 0n || d.r >= order || d.s <= 0n || d.s > order / 2n)
    throw new Error("Signature isn't in the accepted range. Nothing was sent.");
}

/**
 * Decode-check a signed raw type-2 transaction against the reviewed
 * intent: exactly 12 fields, chainId 1, empty data, empty access
 * list, gas 21000, destination/value/nonce/fees byte-equal to the
 * plan. Anything else refuses — approve/transferFrom/calldata are
 * impossible in this shape and tampering fails here.
 */
type NativeRawConfig = { chainId: number; gasLimit: bigint; network: string; symbol: string };

function checkNativeRawTx(raw: Uint8Array, expected: EthTxFields, cfg: NativeRawConfig): void {
  const d = decodeType2(raw);
  if (d.chainId !== BigInt(cfg.chainId)) throw new Error(`Wrong ${cfg.network} chain. Nothing was sent.`);
  if (d.nonce !== expected.nonce) throw new Error("Nonce changed since review. Nothing was sent.");
  if (d.priority !== expected.maxPriorityFeePerGas || d.maxFee !== expected.maxFeePerGas)
    throw new Error("Fee changed since review. Nothing was sent.");
  if (d.gas !== cfg.gasLimit) throw new Error(`Gas limit isn't the reviewed ${cfg.gasLimit}. Nothing was sent.`);
  if (d.to !== expected.to.toLowerCase()) throw new Error("Recipient changed since review. Nothing was sent.");
  if (d.value !== expected.value) throw new Error("Amount changed since review. Nothing was sent.");
  if (d.data.length !== 0) throw new Error(`${cfg.symbol} plain send carries no contract data. Nothing was sent.`);
  if (d.accessListLength !== 0) throw new Error(`${cfg.symbol} plain send carries no access list. Nothing was sent.`);
  checkSignatureRange(d);
}

export function checkEthRawTx(raw: Uint8Array, expected: EthTxFields): void {
  checkNativeRawTx(raw, expected, { chainId: ETH_CHAIN_ID, gasLimit: ETH_GAS_LIMIT, network: "Ethereum", symbol: "ETH" });
}

/** PR5 twin: chainId 56, empty data, empty access list, gas 21000, exact fields. */
export function checkBnbRawTx(raw: Uint8Array, expected: EthTxFields): void {
  checkNativeRawTx(raw, expected, { chainId: BNB_CHAIN_ID, gasLimit: BNB_GAS_LIMIT, network: "BNB Chain", symbol: "BNB" });
}

type TokenRawConfig = {
  chainId: number; gasLimit: bigint; network: string; symbol: string; nativeSymbol: string;
  contract: string; calldata: (destination: string, amountUnits: bigint) => Uint8Array;
};

function checkTokenRawTx(raw: Uint8Array, expected: EthTxFields, cfg: TokenRawConfig, destination: string, amountUnits: bigint): void {
  const d = decodeType2(raw);
  if (d.chainId !== BigInt(cfg.chainId)) throw new Error(`Wrong ${cfg.network} chain. Nothing was sent.`);
  if (d.nonce !== expected.nonce) throw new Error("Nonce changed since review. Nothing was sent.");
  if (d.priority !== expected.maxPriorityFeePerGas || d.maxFee !== expected.maxFeePerGas)
    throw new Error("Fee changed since review. Nothing was sent.");
  if (d.gas !== cfg.gasLimit) throw new Error(`Gas limit isn't the reviewed ${cfg.gasLimit}. Nothing was sent.`);
  if (d.to !== cfg.contract.toLowerCase()) throw new Error("Contract changed since review. Nothing was sent.");
  if (expected.to.toLowerCase() !== cfg.contract.toLowerCase()) throw new Error("Contract changed since review. Nothing was sent.");
  if (d.value !== 0n || expected.value !== 0n) throw new Error(`${cfg.symbol} send carries no ${cfg.nativeSymbol} value. Nothing was sent.`);
  const want = cfg.calldata(destination, amountUnits);
  if (d.data.length !== want.length || d.data.some((b, i) => b !== want[i]))
    throw new Error("Transfer data changed since review. Nothing was sent.");
  if (d.accessListLength !== 0) throw new Error(`${cfg.symbol} send carries no access list. Nothing was sent.`);
  checkSignatureRange(d);
}

/**
 * Decode-check a signed ERC-20 raw tx against the reviewed intent:
 * chainId 1, to = pinned contract exactly, value 0, gas exactly
 * ERC20_GAS_LIMIT, empty access list, data byte-equal to the
 * signer-built transfer(recipient, amount) calldata. approve
 * (0x095ea7b3), permit, transferFrom, a copycat contract, a wrong
 * chain, or any tampered field refuses.
 */
export function checkErc20RawTx(raw: Uint8Array, expected: EthTxFields, asset: Erc20SendAsset, destination: string, amountUnits: bigint): void {
  checkTokenRawTx(raw, expected, {
    chainId: ETH_CHAIN_ID, gasLimit: ERC20_GAS_LIMIT, network: "Ethereum", symbol: "ERC-20", nativeSymbol: "ETH",
    contract: asset.contract, calldata: (to, units) => erc20TransferCalldata(to, units, asset),
  }, destination, amountUnits);
}

/** PR5 twin: chainId 56, pinned BEP-20 contract, value 0, exact transfer data. */
export function checkBep20RawTx(raw: Uint8Array, expected: EthTxFields, asset: Bep20SendAsset, destination: string, amountUnits: bigint): void {
  checkTokenRawTx(raw, expected, {
    chainId: BNB_CHAIN_ID, gasLimit: BEP20_GAS_LIMIT, network: "BNB Chain", symbol: "BEP-20", nativeSymbol: "BNB",
    contract: asset.contract, calldata: (destination, amountUnits) => bep20TransferCalldata(destination, amountUnits, asset),
  }, destination, amountUnits);
}

/**
 * Server relay guard: parse a signed raw tx and return its fields only
 * when it is exactly the PR3 plain-send shape (chainId 1, 21000 gas,
 * empty data/access list, value and fees inside signer ceilings).
 * Anything else returns null so /api/eth-rpc refuses to relay it.
 */
function parsePlainRawTx(rawHex: string, cfg: {
  chainId: bigint; gasLimit: bigint; maxFeeCeiling: bigint; priorityCeiling: bigint;
  capWei: bigint; validate: (to: string) => SendResult<{ address: string; mixedCase: boolean }>;
}): { to: string; value: bigint } | null {
  try {
    if (!/^0x02[0-9a-fA-F]+$/.test(rawHex) || rawHex.length % 2) return null;
    const d = decodeType2(hexBytes(rawHex));
    if (d.chainId !== cfg.chainId || d.gas !== cfg.gasLimit) return null;
    if (d.maxFee <= 0n || d.maxFee > cfg.maxFeeCeiling || d.priority > cfg.priorityCeiling || d.priority > d.maxFee) return null;
    if (d.value <= 0n || d.value > cfg.capWei) return null;
    if (d.data.length !== 0 || d.accessListLength !== 0) return null;
    if (!cfg.validate(d.to).ok) return null;
    return { to: d.to, value: d.value };
  } catch { return null; }
}

export function parsePlainEthRawTx(rawHex: string): { to: string; value: bigint } | null {
  return parsePlainRawTx(rawHex, {
    chainId: 1n, gasLimit: ETH_GAS_LIMIT, maxFeeCeiling: ETH_MAX_FEE_PER_GAS_CEILING,
    priorityCeiling: ETH_MAX_PRIORITY_FEE_CEILING, capWei: ETH_SEND_CAP_WEI, validate: validateEthDestination,
  });
}

/** Server relay guard for PR5 native: only the exact plain-BNB shape on chainId 56. */
export function parsePlainBnbRawTx(rawHex: string): { to: string; value: bigint } | null {
  return parsePlainRawTx(rawHex, {
    chainId: 56n, gasLimit: BNB_GAS_LIMIT, maxFeeCeiling: BNB_MAX_FEE_PER_GAS_CEILING,
    priorityCeiling: BNB_MAX_PRIORITY_FEE_CEILING, capWei: BNB_SEND_CAP_WEI, validate: validateBnbDestination,
  });
}

function parseTokenRawTx<A extends PinnedTokenAsset>(rawHex: string, cfg: {
  chainId: bigint; gasLimit: bigint; maxFeeCeiling: bigint; priorityCeiling: bigint;
  capUnits: bigint | ((asset: A) => bigint); assetByContract: (contract: unknown) => A | null;
  validate: (to: string) => SendResult<{ address: string; mixedCase: boolean }>;
}): { assetId: A["id"]; contract: string; destination: string; amountUnits: bigint } | null {
  try {
    if (!/^0x02[0-9a-fA-F]+$/.test(rawHex) || rawHex.length % 2) return null;
    const d = decodeType2(hexBytes(rawHex));
    const asset = cfg.assetByContract(d.to);
    if (!asset) return null;
    if (d.chainId !== cfg.chainId || d.gas !== cfg.gasLimit || d.value !== 0n) return null;
    if (d.maxFee <= 0n || d.maxFee > cfg.maxFeeCeiling || d.priority > cfg.priorityCeiling || d.priority > d.maxFee) return null;
    if (d.accessListLength !== 0) return null;
    const parsed = parseErc20TransferCalldata(d.data);
    const cap = typeof cfg.capUnits === "function" ? cfg.capUnits(asset) : cfg.capUnits;
    if (!parsed || parsed.amountUnits <= 0n || parsed.amountUnits > cap) return null;
    if (!cfg.validate(parsed.destination).ok) return null;
    if (parsed.destination.toLowerCase() === asset.contract.toLowerCase()) return null;
    return { assetId: asset.id, contract: asset.contract, destination: parsed.destination, amountUnits: parsed.amountUnits };
  } catch { return null; }
}

/**
 * Server relay guard for PR4: only the exact pinned-stable transfer
 * shape may broadcast — chainId 1, to pinned contract, value 0, gas
 * exactly ERC20_GAS_LIMIT, fees inside ceilings, data exactly
 * transfer(recipient, amount<=per-coin cap), empty access list.
 * approve/permit/copycat/wrong-chain all return null.
 */
export function parseErc20RawTx(rawHex: string): { assetId: Erc20SendAssetId; contract: string; destination: string; amountUnits: bigint } | null {
  return parseTokenRawTx(rawHex, {
    chainId: 1n, gasLimit: ERC20_GAS_LIMIT, maxFeeCeiling: ETH_MAX_FEE_PER_GAS_CEILING,
    priorityCeiling: ETH_MAX_PRIORITY_FEE_CEILING, capUnits: (asset) => asset.capUnits,
    assetByContract: erc20AssetByContract, validate: validateEthDestination,
  });
}

/** Server relay guard for PR5: exact pinned BEP-20 transfer shape on chainId 56 only. */
export function parseBep20RawTx(rawHex: string): { assetId: Bep20SendAssetId; contract: string; destination: string; amountUnits: bigint } | null {
  return parseTokenRawTx(rawHex, {
    chainId: 56n, gasLimit: BEP20_GAS_LIMIT, maxFeeCeiling: BNB_MAX_FEE_PER_GAS_CEILING,
    priorityCeiling: BNB_MAX_PRIORITY_FEE_CEILING, capUnits: (asset) => asset.capUnits,
    assetByContract: bep20AssetByContract, validate: validateBnbDestination,
  });
}

/**
 * Pure lock-clear proof for a refused broadcast. Clears ONLY when the
 * nonce has strictly advanced past the reviewed nonce on both reads
 * (a different tx consumed it, so ours can never land) AND each
 * endpoint explicitly returned no receipt. Equal nonce proves
 * nothing: a mempool-pending tx looks exactly like that.
 */
export function ethNotLandedProof(input: {
  reviewedNonce: bigint;
  latestNonceA: bigint | null;
  latestNonceB: bigint | null;
  receiptA: "absent" | "present" | "unreadable";
  receiptB: "absent" | "present" | "unreadable";
}): boolean {
  if (input.receiptA !== "absent" || input.receiptB !== "absent") return false;
  if (input.latestNonceA === null || input.latestNonceB === null) return false;
  return input.latestNonceA === input.latestNonceB && input.latestNonceA > input.reviewedNonce;
}

/** Chain-agnostic name for the same proof (BNB Chain lock clearing, PR5). */
export const evmNotLandedProof = ethNotLandedProof;

/* ---------------- ETH claim link funding intent (PR1 logic + PR2 fee pin) ---------------- */

/**
 * ETH claim link (assessment 2026-12-31): the sender signs TWO
 * type-2 transactions in one reviewed intent — (1) amount + gas
 * reserve to a fresh envelope address, (2) the 0.5% fee to the fee
 * destination. Fee at funding, kept on take-back, matching Solana.
 * Fee inside the envelope was rejected: whoever holds the bearer
 * link could drain the envelope directly and skip it.
 * The fee destination is PINNED in code below (Joe confirmed his ETH
 * Receive address as the fee wallet, 2026-12-31): any other fee
 * destination refuses here, so a mutated UI/env cannot redirect or
 * skip the fee. Fee == sender or fee == envelope also refuses.
 */
export const ETH_CLAIM_CAP_WEI = ETH_SEND_CAP_WEI; // 0.04 ETH unit cap
export const ETH_CLAIM_VALUE_CAP_SOL = 0.5; // 0.5 SOL-equivalent, lower wins
export const ETH_CLAIM_MIN_WEI = 1_000_000_000_000_000n; // 0.001 ETH minimum link
export const ETH_CLAIM_FEE_BPS = 50; // 0.5%, on top, receiver gets full amount
/** SolPortal ETH fee wallet, EIP-55 checksummed. Signer-enforced pin: never env/UI supplied. */
export const ETH_CLAIM_FEE_WALLET = "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995";

export type EthClaimFundIntent = {
  /** Fresh envelope address, exactly as reviewed. */
  envelopeAddress: string;
  /** Fee destination; must equal the pinned ETH_CLAIM_FEE_WALLET exactly. */
  feeDestination: string;
  amountWei: bigint;
  reviewExpiresAtMs: number;
};

/** 0.5% fee, rounded up so a tiny link never rounds the fee to zero. */
export function ethClaimFeeWei(amountWei: bigint): bigint {
  if (amountWei <= 0n) return 0n;
  return (amountWei * BigInt(ETH_CLAIM_FEE_BPS) + 9_999n) / 10_000n;
}

/**
 * Gas reserve placed inside the envelope so the receiver can claim
 * without holding ETH: 21,000 x funding-time max fee with 2x
 * headroom, never above the signer fee-max ceiling. Unused reserve
 * sweeps to the receiver; if gas later spikes above the reserve,
 * claim/take-back waits or anyone tops up the envelope.
 */
export function ethClaimGasReserveWei(maxFeePerGas: bigint): bigint {
  if (maxFeePerGas <= 0n) return 0n;
  const reserve = ETH_GAS_LIMIT * maxFeePerGas * 2n;
  return reserve > ETH_FEE_MAX_CEILING_WEI ? ETH_FEE_MAX_CEILING_WEI : reserve;
}

export type EthClaimFundPlan = {
  envelopeAddress: string;
  feeDestination: string;
  amountWei: bigint;
  envelopeValueWei: bigint;
  feeWei: bigint;
  reserveWei: bigint;
  fundingGasMaxWei: bigint;
  totalDebitWei: bigint;
  valueSol: number;
  capSharePct: number;
};

/**
 * Dual cap + fee ceilings on the exact two-leg funding plan. Caps
 * bind TOTAL sender debit (amount + fee + reserve + both funding
 * gas maximums): 0.04 ETH unit cap on the amount AND 0.5
 * SOL-equivalent value cap, fresh two-source price, lower wins.
 * The envelope leg must also fit the plain-send relay shape
 * (value <= 0.04 ETH) or the plan could never broadcast.
 */
export function checkEthClaimFund(input: {
  intent: EthClaimFundIntent;
  senderAddress: string;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}): SendResult<EthClaimFundPlan> {
  const { intent } = input;
  if (!Number.isFinite(input.nowMs) || !Number.isFinite(intent.reviewExpiresAtMs) || intent.reviewExpiresAtMs <= input.nowMs || intent.reviewExpiresAtMs > input.nowMs + 600_000)
    return sendRefuse("unsupported", "This review expired. Review again before creating the link. Nothing was sent.");
  const envelope = validateEthDestination(intent.envelopeAddress, input.senderAddress);
  if (!envelope.ok) return envelope;
  // Fee-owner exemption: pin is Joe's ETH Receive address, so when
  // the sender IS the pinned fee wallet the fee leg pays himself;
  // everyone else still refuses fee==sender via validate below.
  const feeDest = intent.feeDestination === ETH_CLAIM_FEE_WALLET &&
      input.senderAddress.toLowerCase() === ETH_CLAIM_FEE_WALLET.toLowerCase()
    ? validateEthDestination(intent.feeDestination, intent.envelopeAddress)
    : validateEthDestination(intent.feeDestination, input.senderAddress);
  if (!feeDest.ok) return sendRefuse("bad-address", "The fee destination isn't valid. Nothing was sent.");
  if (feeDest.value.address !== ETH_CLAIM_FEE_WALLET)
    return sendRefuse("bad-address", "The fee destination isn't SolPortal's pinned ETH fee wallet. Nothing was sent.");
  if (envelope.value.address.toLowerCase() === feeDest.value.address.toLowerCase())
    return sendRefuse("bad-address", "The fee can't go to the claim envelope. Nothing was sent.");
  if (input.maxFeePerGas <= 0n || input.maxPriorityFeePerGas < 0n || input.maxPriorityFeePerGas > input.maxFeePerGas)
    return sendRefuse("unsupported", "Gas price is invalid. Nothing was sent.");
  if (input.maxFeePerGas > ETH_MAX_FEE_PER_GAS_CEILING || input.maxPriorityFeePerGas > ETH_MAX_PRIORITY_FEE_CEILING)
    return sendRefuse("over-cap", "Network gas is above the beta ceiling right now. Nothing was sent.");
  if (intent.amountWei < ETH_CLAIM_MIN_WEI)
    return sendRefuse("over-cap", "Minimum ETH claim link is 0.001 ETH. Nothing was sent.");
  if (intent.amountWei > ETH_CLAIM_CAP_WEI)
    return sendRefuse("over-cap", "Beta cap: up to 0.04 ETH per claim link. Nothing was sent.");
  const price = freshEthPrice(input.prices[0], input.prices[1], input.nowMs);
  if (!price.ok) return price;
  const reserveWei = ethClaimGasReserveWei(input.maxFeePerGas);
  const envelopeValueWei = intent.amountWei + reserveWei;
  if (envelopeValueWei > ETH_SEND_CAP_WEI)
    return sendRefuse("over-cap", "Amount plus gas reserve is above the beta ceiling right now. Send less or wait for lower gas. Nothing was sent.");
  const feeWei = ethClaimFeeWei(intent.amountWei);
  const fundingGasMaxWei = 2n * ETH_GAS_LIMIT * input.maxFeePerGas;
  const totalDebitWei = envelopeValueWei + feeWei + fundingGasMaxWei;
  const valueSol = (Number(totalDebitWei / 10n ** 18n) + Number(totalDebitWei % 10n ** 18n) / 1e18) * price.value;
  if (!Number.isFinite(valueSol) || valueSol > ETH_CLAIM_VALUE_CAP_SOL)
    return sendRefuse("over-cap", "Beta cap: up to 0.5 SOL of value per claim link, including fee, reserve and gas. Nothing was sent.");
  const capSharePct = Math.min(100, Math.max((valueSol / ETH_CLAIM_VALUE_CAP_SOL) * 100,
    Number((intent.amountWei * 10_000n) / ETH_CLAIM_CAP_WEI) / 100));
  return { ok: true, value: { envelopeAddress: envelope.value.address, feeDestination: feeDest.value.address, amountWei: intent.amountWei, envelopeValueWei, feeWei, reserveWei, fundingGasMaxWei, totalDebitWei, valueSol, capSharePct } };
}

const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
/** True only for a usable secp256k1 private key: 32 bytes, 1 <= k < n. */
export function isEthClaimKey(key: Uint8Array): boolean {
  if (key.length !== 32) return false;
  let value = 0n;
  for (const b of key) value = value * 256n + BigInt(b);
  return value >= 1n && value < SECP256K1_ORDER;
}

/**
 * Sweep value for claim or take-back: envelope balance minus the
 * claim gas maximum, so the receiver gets the full amount plus any
 * unused reserve. Chunked at the plain-send relay cap (0.04 ETH):
 * a top-up past the cap sweeps in chunks, remainder stays in the
 * envelope for the next nonce — never widen the relay guard, it
 * cannot verify envelope provenance. Refuses when gas would eat the whole
 * balance: wait for lower gas or top up the envelope address.
 * Destination must be a valid non-envelope address; mixed-case
 * EIP-55 checksum is verified where keccak lives (signer, PR2).
 */
export function ethClaimSweep(input: {
  balanceWei: bigint;
  destination: string;
  envelopeAddress: string;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}): SendResult<{ destination: string; valueWei: bigint; gasMaxWei: bigint; remainderWei: bigint }> {
  const dest = validateEthDestination(input.destination, input.envelopeAddress);
  if (!dest.ok) return dest;
  if (input.maxFeePerGas <= 0n || input.maxPriorityFeePerGas < 0n || input.maxPriorityFeePerGas > input.maxFeePerGas)
    return sendRefuse("unsupported", "Gas price is invalid. Nothing was sent.");
  if (input.maxFeePerGas > ETH_MAX_FEE_PER_GAS_CEILING || input.maxPriorityFeePerGas > ETH_MAX_PRIORITY_FEE_CEILING)
    return sendRefuse("over-cap", "Network gas is above the beta ceiling right now. Nothing was sent.");
  const gasMaxWei = ETH_GAS_LIMIT * input.maxFeePerGas;
  if (input.balanceWei <= gasMaxWei)
    return sendRefuse("over-cap", "Gas would eat the whole link right now. Wait for lower gas, or top up the envelope address. Nothing was sent.");
  const sweepableWei = input.balanceWei - gasMaxWei;
  const valueWei = sweepableWei > ETH_SEND_CAP_WEI ? ETH_SEND_CAP_WEI : sweepableWei;
  return { ok: true, value: { destination: dest.value.address, valueWei, gasMaxWei, remainderWei: sweepableWei - valueWei } };
}

/* ---------------- BNB claim link funding intent (PR1 logic, fee pin confirmed) ---------------- */

/**
 * BNB claim link (assessment 2026-12-31, Joe confirmed same address
 * as ETH fee wallet for BNB Chain): sender signs TWO type-2 chain56
 * transactions in one reviewed intent — (1) 0.5% fee to pinned fee
 * wallet, (2) amount + gas reserve to fresh envelope (PR2 order:
 * fee nonce N, envelope N+1). Fee at funding, kept on take-back.
 * Fee destination pinned below; mutated UI/env cannot redirect/skip.
 * No production caller in PR1; BNB not claimable until PR2 + proof.
 */
export const BNB_CLAIM_CAP_WEI = BNB_SEND_CAP_WEI; // 0.2 BNB unit cap
export const BNB_CLAIM_VALUE_CAP_SOL = 0.5;
export const BNB_CLAIM_MIN_WEI = 1_000_000_000_000_000n; // 0.001 BNB
export const BNB_CLAIM_FEE_BPS = 50;
/** Same address Joe confirmed for ETH, confirmed for BNB Chain 2026-12-31. */
export const BNB_CLAIM_FEE_WALLET = "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995";

export type BnbClaimFundIntent = {
  envelopeAddress: string;
  feeDestination: string;
  amountWei: bigint;
  reviewExpiresAtMs: number;
};

export function bnbClaimFeeWei(amountWei: bigint): bigint {
  if (amountWei <= 0n) return 0n;
  return (amountWei * BigInt(BNB_CLAIM_FEE_BPS) + 9_999n) / 10_000n;
}

/** Reserve: 21,000 x funding maxFee x2, ceiling 0.00042 BNB. */
export function bnbClaimGasReserveWei(maxFeePerGas: bigint): bigint {
  if (maxFeePerGas <= 0n) return 0n;
  const reserve = BNB_GAS_LIMIT * maxFeePerGas * 2n;
  const ceiling = 2n * BNB_FEE_MAX_CEILING_WEI;
  return reserve > ceiling ? ceiling : reserve;
}

export type BnbClaimFundPlan = {
  envelopeAddress: string;
  feeDestination: string;
  amountWei: bigint;
  envelopeValueWei: bigint;
  feeWei: bigint;
  reserveWei: bigint;
  fundingGasMaxWei: bigint;
  totalDebitWei: bigint;
  valueSol: number;
  capSharePct: number;
};

export function checkBnbClaimFund(input: {
  intent: BnbClaimFundIntent;
  senderAddress: string;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}): SendResult<BnbClaimFundPlan> {
  const { intent } = input;
  if (!Number.isFinite(input.nowMs) || !Number.isFinite(intent.reviewExpiresAtMs) || intent.reviewExpiresAtMs <= input.nowMs || intent.reviewExpiresAtMs > input.nowMs + 600_000)
    return sendRefuse("unsupported", "This review expired. Review again before creating the link. Nothing was sent.");
  const sender = validateBnbDestination(input.senderAddress);
  if (!sender.ok) return sendRefuse("bad-address", "The sender address isn't valid. Nothing was sent.");
  const envelope = validateBnbDestination(intent.envelopeAddress, input.senderAddress);
  if (!envelope.ok) return envelope;
  const feeDest = intent.feeDestination === BNB_CLAIM_FEE_WALLET &&
      input.senderAddress.toLowerCase() === BNB_CLAIM_FEE_WALLET.toLowerCase()
    ? validateBnbDestination(intent.feeDestination, intent.envelopeAddress)
    : validateBnbDestination(intent.feeDestination, input.senderAddress);
  if (!feeDest.ok) return sendRefuse("bad-address", "The fee destination isn't valid. Nothing was sent.");
  if (feeDest.value.address !== BNB_CLAIM_FEE_WALLET)
    return sendRefuse("bad-address", "The fee destination isn't SolPortal's pinned BNB Chain fee wallet. Nothing was sent.");
  if (envelope.value.address.toLowerCase() === feeDest.value.address.toLowerCase())
    return sendRefuse("bad-address", "The fee can't go to the claim envelope. Nothing was sent.");
  if (input.maxFeePerGas <= 0n || input.maxPriorityFeePerGas !== input.maxFeePerGas || input.maxPriorityFeePerGas < BNB_PRIORITY_FEE_FLOOR)
    return sendRefuse("unsupported", "Gas price is invalid for BNB Chain. Nothing was sent.");
  if (input.maxFeePerGas > BNB_MAX_FEE_PER_GAS_CEILING || input.maxPriorityFeePerGas > BNB_MAX_PRIORITY_FEE_CEILING)
    return sendRefuse("over-cap", "Network gas is above the beta ceiling right now. Nothing was sent.");
  if (intent.amountWei < BNB_CLAIM_MIN_WEI)
    return sendRefuse("over-cap", "Minimum BNB claim link is 0.001 BNB. Nothing was sent.");
  if (intent.amountWei > BNB_CLAIM_CAP_WEI)
    return sendRefuse("over-cap", "Beta cap: up to 0.2 BNB per claim link. Nothing was sent.");
  const price = freshEthPrice(input.prices[0], input.prices[1], input.nowMs, "BNB");
  if (!price.ok) return price;
  const reserveWei = bnbClaimGasReserveWei(input.maxFeePerGas);
  const envelopeValueWei = intent.amountWei + reserveWei;
  if (envelopeValueWei > BNB_SEND_CAP_WEI)
    return sendRefuse("over-cap", "Amount plus gas reserve is above the beta ceiling right now. Send less or wait for lower gas. Nothing was sent.");
  const feeWei = bnbClaimFeeWei(intent.amountWei);
  const fundingGasMaxWei = 2n * BNB_GAS_LIMIT * input.maxFeePerGas;
  const totalDebitWei = envelopeValueWei + feeWei + fundingGasMaxWei;
  const valueSol = (Number(totalDebitWei / 10n ** 18n) + Number(totalDebitWei % 10n ** 18n) / 1e18) * price.value;
  if (!Number.isFinite(valueSol) || valueSol > BNB_CLAIM_VALUE_CAP_SOL)
    return sendRefuse("over-cap", "Beta cap: up to 0.5 SOL of value per claim link, including fee, reserve and gas. Nothing was sent.");
  const capSharePct = Math.min(100, Math.max((valueSol / BNB_CLAIM_VALUE_CAP_SOL) * 100,
    Number((intent.amountWei * 10_000n) / BNB_CLAIM_CAP_WEI) / 100));
  return { ok: true, value: { envelopeAddress: envelope.value.address, feeDestination: feeDest.value.address, amountWei: intent.amountWei, envelopeValueWei, feeWei, reserveWei, fundingGasMaxWei, totalDebitWei, valueSol, capSharePct } };
}

export function isBnbClaimKey(key: Uint8Array): boolean {
  return isEthClaimKey(key);
}

/** Sweep chunked at 0.2 BNB relay cap; remainder next nonce. */
export function bnbClaimSweep(input: {
  balanceWei: bigint;
  destination: string;
  envelopeAddress: string;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}): SendResult<{ destination: string; valueWei: bigint; gasMaxWei: bigint; remainderWei: bigint }> {
  const dest = validateBnbDestination(input.destination, input.envelopeAddress);
  if (!dest.ok) return dest;
  if (input.maxFeePerGas <= 0n || input.maxPriorityFeePerGas !== input.maxFeePerGas || input.maxPriorityFeePerGas < BNB_PRIORITY_FEE_FLOOR)
    return sendRefuse("unsupported", "Gas price is invalid for BNB Chain. Nothing was sent.");
  if (input.maxFeePerGas > BNB_MAX_FEE_PER_GAS_CEILING || input.maxPriorityFeePerGas > BNB_MAX_PRIORITY_FEE_CEILING)
    return sendRefuse("over-cap", "Network gas is above the beta ceiling right now. Nothing was sent.");
  const gasMaxWei = BNB_GAS_LIMIT * input.maxFeePerGas;
  if (input.balanceWei <= gasMaxWei)
    return sendRefuse("over-cap", "Gas would eat the whole link right now. Wait for lower gas, or top up the envelope address. Nothing was sent.");
  const sweepableWei = input.balanceWei - gasMaxWei;
  const valueWei = sweepableWei > BNB_SEND_CAP_WEI ? BNB_SEND_CAP_WEI : sweepableWei;
  return { ok: true, value: { destination: dest.value.address, valueWei, gasMaxWei, remainderWei: sweepableWei - valueWei } };
}

/* ---------------- ETH Uniswap V3 swap (ETH <-> ETH Market 5) ---------------- */

/**
 * Direct Uniswap V3 swap, Joe 2027-01-01: ETH <-> LINK/UNI/PEPE/
 * AAVE/SHIB at the exact pinned contracts, never SOL, never a
 * copycat. Router/quoter/factory are the official Ethereum mainnet
 * deployments (Uniswap developers docs, verified 2027-01-01); each
 * coin pins ONE WETH pool + fee tier, verified on-chain through the
 * factory getPool on two endpoints at build time and re-verified by
 * the client on every prepare (factory pool, token0/token1, fee,
 * liquidity > 0, router/quoter factory()+WETH9() getters).
 * LINK/UNI/AAVE use the 0.05% pool, PEPE/SHIB the 0.30% pool — the
 * deepest/best-quoting tier per coin at verification; other tiers
 * exist but are not signable here.
 *
 * Fee: 0.85% like Solana swaps, disclosed in review and enforced by
 * the signer itself, never UI-only. The fee is its own plain-ETH
 * leg to the pinned ETH fee wallet (the same wallet Joe confirmed
 * for ETH claim links), signed in the same reviewed intent and
 * broadcast only after the swap receipt succeeds — a reverted swap
 * (min-out/deadline) never pays the fee, matching Solana swaps
 * where the fee rides inside the fill. Buy: fee on top of the ETH
 * swapped in (fee = amountIn * 85 / 9915, rounded up, so the fee
 * is 0.85% of total ETH debit before gas). Sell: fee = 0.85% of
 * the quoted ETH out, rounded up, paid from the ETH balance after
 * the fill lands. A mutated UI/env cannot redirect or skip it:
 * the destination and amount are re-derived here from the intent.
 *
 * Signed bytes bind everything: multicall(deadline, [exactInput-
 * Single(tokenIn, tokenOut, pinned fee tier, recipient=self (buy)
 * or router+unwrap-to-self (sell), amountIn, amountOutMinimum,
 * sqrtPriceLimit 0), refundETH/unwrapWETH9(0, self)]). Min-out is
 * quotedOut less the 1% slippage bound, recomputed here; the
 * client re-quotes at sign time and refuses if the fresh quote
 * fell below the reviewed min-out. Approvals are exact-amount to the pinned
 * router only — unlimited approval is unrepresentable. Dual caps
 * lower-wins: per-coin unit cap on BOTH legs, 0.04 ETH ceiling on
 * the ETH leg, and 1 SOL-equivalent on total value including the
 * gas maximum of every leg (approve worst-case counted on sells),
 * fresh two-source prices for both legs, higher quote wins. The
 * quoted rate must also sit within 4% of the two-source market
 * rate on the WORST-CASE source pairing (output valued at the low
 * source, input at the high source), so a thin/manipulated pool
 * quote refuses instead of filling far from market.
 */
export const UNISWAP_V3_FACTORY = "0x1F98431c8aD98523631AE4a59f267346ea31F984";
export const UNISWAP_SWAP_ROUTER02 = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
export const UNISWAP_QUOTER_V2 = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e";
export const WETH_CONTRACT = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
export const ETH_SWAP_FEE_BPS = 85; // 0.85%, Joe 2027-01-01
/** Same pinned wallet Joe confirmed for ETH claim-link fees. */
export const ETH_SWAP_FEE_WALLET = ETH_CLAIM_FEE_WALLET;
export const ETH_SWAP_SLIPPAGE_BPS = 100; // 1% min-out bound, signer-derived
export const ETH_SWAP_VALUE_CAP_SOL = 1;
export const ETH_SWAP_ETH_CAP_WEI = ETH_SEND_CAP_WEI; // 0.04 ETH leg ceiling
export const ETH_SWAP_MIN_ETH_WEI = 100_000_000_000_000n; // 0.0001 ETH minimum buy
/** Fixed signer gas limits: quoter estimates ~80-97k for the swap
 *  leg alone; multicall+unwrap/refund fits in 220k with headroom,
 *  unused gas refunds, cap counts the maximum. Approve ~46k. */
export const ETH_SWAP_GAS_LIMIT = 220_000n;
export const ETH_SWAP_APPROVE_GAS_LIMIT = 60_000n;
export const ETH_SWAP_QUOTE_MAX_AGE_MS = 300_000; // review window; client re-quotes at sign and refuses below min-out

/**
 * The ONLY coins this swap can trade, pinned by exact contract +
 * exact WETH pool + fee tier. Callers pass an asset id; a copycat
 * contract, another pool, or another tier has no id here.
 */
export const ETH_SWAP_ASSETS = Object.freeze([
  Object.freeze({ id: "eth.link", symbol: "LINK", name: "Chainlink on Ethereum", contract: "0x514910771AF9Ca656af840dff83E8264EcF986CA", decimals: 18, capUnits: 15_000_000_000_000_000_000n, capLabel: "15", poolFee: 500, pool: "0x5d4F3C6fA16908609BAC31Ff148Bd002AA6b8c83" }),
  Object.freeze({ id: "eth.uni", symbol: "UNI", name: "Uniswap on Ethereum", contract: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", decimals: 18, capUnits: 25_000_000_000_000_000_000n, capLabel: "25", poolFee: 500, pool: "0xfaA318479b7755b2dBfDD34dC306cb28B420Ad12" }),
  Object.freeze({ id: "eth.pepe", symbol: "PEPE", name: "Pepe on Ethereum", contract: "0x6982508145454Ce325dDbE47a25d4ec3d2311933", decimals: 18, capUnits: 30_000_000_000_000_000_000_000_000n, capLabel: "30,000,000", poolFee: 3000, pool: "0x11950d141EcB863F01007AdD7D1A342041227b58" }),
  Object.freeze({ id: "eth.aave", symbol: "AAVE", name: "Aave on Ethereum", contract: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9", decimals: 18, capUnits: 1_500_000_000_000_000_000n, capLabel: "1.5", poolFee: 500, pool: "0x4674abc5796e1334B5075326b39B748bee9EaA34" }),
  Object.freeze({ id: "eth.shib", symbol: "SHIB", name: "Shiba Inu on Ethereum", contract: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE", decimals: 18, capUnits: 30_000_000_000_000_000_000_000_000n, capLabel: "30,000,000", poolFee: 3000, pool: "0x2F62f2B4c5fcd7570a709DeC05D68EA19c82A9ec" }),
] as const);
export type EthSwapAsset = (typeof ETH_SWAP_ASSETS)[number];
export type EthSwapAssetId = EthSwapAsset["id"];
export type EthSwapDirection = "buy" | "sell";

/** Resolve by exact asset id only. Unknown/copycat ids refuse. */
export function ethSwapAsset(id: unknown): EthSwapAsset | null {
  return ETH_SWAP_ASSETS.find((a) => a.id === id) ?? null;
}

export type EthSwapIntent = {
  assetId: EthSwapAssetId;
  /** buy = ETH -> coin, sell = coin -> ETH. Never SOL. */
  direction: EthSwapDirection;
  /** Buy: wei of ETH swapped in. Sell: coin units swapped in. */
  amountIn: bigint;
  /** QuoterV2 exact-input output for amountIn at the pinned tier. */
  quotedOut: bigint;
  quoteAtMs: number;
  reviewExpiresAtMs: number;
};

export type EthSwapPlan = {
  asset: EthSwapAsset;
  direction: EthSwapDirection;
  amountIn: bigint;
  quotedOut: bigint;
  /** quotedOut less the 1% slippage bound; bound in signed bytes. */
  minOut: bigint;
  /** 0.85% SolPortal fee in wei, to the pinned fee wallet. */
  feeWei: bigint;
  deadlineSec: number;
  /** Gas maximum across every leg (approve worst-case on sells). */
  gasMaxWei: bigint;
  /** Total ETH leaving the wallet at most (buy: in+fee+gas; sell: fee+gas). */
  totalEthDebitWei: bigint;
  valueSol: number;
  capSharePct: number;
  /** Worst-case market values in SOL: input at the high price
   *  source, quoted output at the low source. Ledger shows these. */
  marketInValueSol: number;
  marketOutValueSol: number;
};

/** 0.85% fee in wei. Buy: on top of amountIn. Sell: of quoted ETH out. Rounded up, never zero on a real swap. */
export function ethSwapFeeWei(direction: EthSwapDirection, amountIn: bigint, quotedOut: bigint): bigint {
  if (direction === "buy") {
    if (amountIn <= 0n) return 0n;
    // fee / (amountIn + fee) = 85 / 10000  =>  fee = amountIn * 85 / 9915
    return (amountIn * BigInt(ETH_SWAP_FEE_BPS) + 9_914n) / 9_915n;
  }
  if (quotedOut <= 0n) return 0n;
  return (quotedOut * BigInt(ETH_SWAP_FEE_BPS) + 9_999n) / 10_000n;
}

/** Min-out bound in signed bytes: quotedOut less 1% slippage, floored. */
export function ethSwapMinOut(quotedOut: bigint): bigint {
  if (quotedOut <= 0n) return 0n;
  return (quotedOut * BigInt(10_000 - ETH_SWAP_SLIPPAGE_BPS)) / 10_000n;
}

const unitsToNumber = (units: bigint, decimals: number): number => {
  const scale = 10n ** BigInt(decimals);
  return Number(units / scale) + Number(units % scale) / Number(scale);
};

/**
 * Dual cap + fee + quote sanity on the exact reviewed intent.
 * The signer calls this itself with fresh two-source prices; the
 * UI copy is never the enforcement. Any stale/unpriced/divergent
 * price, stale quote, over-cap leg, or off-market quote refuses.
 */
export function checkEthSwapPlan(input: {
  intent: EthSwapIntent;
  senderAddress: string;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  tokenPrices: readonly [PriceQuote | null, PriceQuote | null];
  ethPrices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}): SendResult<EthSwapPlan> {
  const { intent } = input;
  const asset = ethSwapAsset(intent.assetId);
  if (!asset) return sendRefuse("unsupported", "Only the pinned Ethereum coins can swap here. Nothing was sent.");
  if (intent.direction !== "buy" && intent.direction !== "sell")
    return sendRefuse("unsupported", "That swap direction isn't offered. Nothing was sent.");
  const sender = validateEthDestination(input.senderAddress);
  if (!sender.ok) return sendRefuse("bad-address", "The sender address isn't valid. Nothing was sent.");
  if (!Number.isFinite(input.nowMs) || !Number.isFinite(intent.reviewExpiresAtMs) ||
      intent.reviewExpiresAtMs <= input.nowMs || intent.reviewExpiresAtMs > input.nowMs + 600_000)
    return sendRefuse("unsupported", "This swap review expired. Review again before swapping. Nothing was sent.");
  if (!Number.isFinite(intent.quoteAtMs) || input.nowMs - intent.quoteAtMs > ETH_SWAP_QUOTE_MAX_AGE_MS ||
      intent.quoteAtMs > input.nowMs + 30_000)
    return sendRefuse("stale-price", "That quote is stale. Review again for a fresh quote. Nothing was sent.");
  if (input.maxFeePerGas <= 0n || input.maxPriorityFeePerGas < 0n || input.maxPriorityFeePerGas > input.maxFeePerGas)
    return sendRefuse("unsupported", "Gas price is invalid. Nothing was sent.");
  if (input.maxFeePerGas > ETH_MAX_FEE_PER_GAS_CEILING || input.maxPriorityFeePerGas > ETH_MAX_PRIORITY_FEE_CEILING)
    return sendRefuse("over-cap", "Network gas is above the beta ceiling right now. Nothing was sent.");
  const buy = intent.direction === "buy";
  if (intent.amountIn <= 0n || intent.quotedOut <= 0n)
    return sendRefuse("over-cap", "Enter an amount above zero. Nothing was sent.");
  if (buy && intent.amountIn < ETH_SWAP_MIN_ETH_WEI)
    return sendRefuse("over-cap", "Minimum buy is 0.0001 ETH. Nothing was sent.");
  if (buy && intent.amountIn > ETH_SWAP_ETH_CAP_WEI)
    return sendRefuse("over-cap", "Beta cap: up to 0.04 ETH per swap. Nothing was sent.");
  if (!buy && intent.amountIn > asset.capUnits)
    return sendRefuse("over-cap", `Beta cap: up to ${asset.capLabel} ${asset.symbol} per swap. Nothing was sent.`);
  if (buy && intent.quotedOut > asset.capUnits)
    return sendRefuse("over-cap", `Beta cap: up to ${asset.capLabel} ${asset.symbol} per swap — swap less ETH. Nothing was sent.`);
  if (!buy && intent.quotedOut > ETH_SWAP_ETH_CAP_WEI)
    return sendRefuse("over-cap", "Beta cap: up to 0.04 ETH of value out per swap — sell less. Nothing was sent.");
  const feeWei = ethSwapFeeWei(intent.direction, intent.amountIn, intent.quotedOut);
  if (feeWei <= 0n) return sendRefuse("over-cap", "That swap is too small. Nothing was sent.");
  const minOut = ethSwapMinOut(intent.quotedOut);
  if (minOut <= 0n) return sendRefuse("unsupported", "That quote can't be protected. Nothing was sent.");
  const tokenPrice = freshEthPriceRange(input.tokenPrices[0], input.tokenPrices[1], input.nowMs, `${asset.symbol} on Ethereum`);
  if (!tokenPrice.ok) return tokenPrice;
  const ethPrice = freshEthPriceRange(input.ethPrices[0], input.ethPrices[1], input.nowMs, "ETH");
  if (!ethPrice.ok) return ethPrice;
  const gasLimitTotal = ETH_SWAP_GAS_LIMIT + ETH_GAS_LIMIT + (buy ? 0n : ETH_SWAP_APPROVE_GAS_LIMIT);
  const gasMaxWei = gasLimitTotal * input.maxFeePerGas;
  // Cap valuation uses the HIGH source on both legs (conservative).
  const inValueSol = buy
    ? unitsToNumber(intent.amountIn, 18) * ethPrice.value.hi
    : unitsToNumber(intent.amountIn, asset.decimals) * tokenPrice.value.hi;
  const outValueSol = buy
    ? unitsToNumber(intent.quotedOut, asset.decimals) * tokenPrice.value.hi
    : unitsToNumber(intent.quotedOut, 18) * ethPrice.value.hi;
  // Off-market quote guard on the WORST-CASE pairing: input valued
  // at its high source, output at its low source, inside a 4% band.
  // (Reusing the high source on both legs let a min-out fill land
  // near 87% of market value; worst-case pairing + tighter band
  // keeps the quoted rate honest before the 1% slippage bound.)
  const marketInValueSol = inValueSol;
  const marketOutValueSol = buy
    ? unitsToNumber(intent.quotedOut, asset.decimals) * tokenPrice.value.lo
    : unitsToNumber(intent.quotedOut, 18) * ethPrice.value.lo;
  if (!Number.isFinite(inValueSol) || !Number.isFinite(outValueSol) || inValueSol <= 0 || outValueSol <= 0 ||
      !Number.isFinite(marketOutValueSol) || marketOutValueSol <= 0)
    return sendRefuse("unpriced", "That quote can't be valued, so the beta cap can't be checked. Nothing was sent.");
  const ratio = marketOutValueSol / marketInValueSol;
  if (ratio < 0.96 || ratio > 1.04)
    return sendRefuse("price-divergence", "The pool quote is far from the market price, so swapping is paused. Nothing was sent.");
  const gasValueSol = unitsToNumber(gasMaxWei, 18) * ethPrice.value.hi;
  const feeValueSol = unitsToNumber(feeWei, 18) * ethPrice.value.hi;
  const valueSol = Math.max(inValueSol, outValueSol) + feeValueSol + gasValueSol;
  if (!Number.isFinite(valueSol) || valueSol > ETH_SWAP_VALUE_CAP_SOL)
    return sendRefuse("over-cap", "Beta cap: up to 1 SOL of value per swap, including the 0.85% fee and gas maximum. Nothing was sent.");
  const unitShare = buy
    ? Math.max(Number((intent.amountIn * 10_000n) / ETH_SWAP_ETH_CAP_WEI) / 100,
        Number((intent.quotedOut * 10_000n) / asset.capUnits) / 100)
    : Math.max(Number((intent.amountIn * 10_000n) / asset.capUnits) / 100,
        Number((intent.quotedOut * 10_000n) / ETH_SWAP_ETH_CAP_WEI) / 100);
  const capSharePct = Math.min(100, Math.max(valueSol * 100, unitShare));
  return {
    ok: true,
    value: {
      asset, direction: intent.direction, amountIn: intent.amountIn, quotedOut: intent.quotedOut,
      minOut, feeWei, deadlineSec: Math.floor(intent.reviewExpiresAtMs / 1000),
      gasMaxWei, totalEthDebitWei: (buy ? intent.amountIn : 0n) + feeWei + gasMaxWei,
      valueSol, capSharePct, marketInValueSol, marketOutValueSol,
    },
  };
}

/* ---- swap calldata: signer-built only, exact shapes ---- */

export const ETH_SWAP_EXACT_INPUT_SELECTOR = "0x04e45aaf"; // exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))
export const ETH_SWAP_MULTICALL_SELECTOR = "0x5ae401dc"; // multicall(uint256,bytes[])
export const ETH_SWAP_UNWRAP_SELECTOR = "0x49404b7c"; // unwrapWETH9(uint256,address)
export const ETH_SWAP_REFUND_SELECTOR = "0x12210e8a"; // refundETH()
export const ERC20_APPROVE_SELECTOR = "0x095ea7b3"; // approve(address,uint256)
export const ERC20_ALLOWANCE_SELECTOR = "0xdd62ed3e"; // allowance(address,address)
export const UNISWAP_GET_POOL_SELECTOR = "0x1698ee82"; // getPool(address,address,uint24)
export const UNISWAP_QUOTE_SELECTOR = "0xc6a5026a"; // quoteExactInputSingle((address,address,uint256,uint24,uint160))
export const UNISWAP_FACTORY_SELECTOR = "0xc45a0155"; // factory()
export const UNISWAP_WETH9_SELECTOR = "0x4aa4a4fc"; // WETH9()
export const UNISWAP_POOL_TOKEN0_SELECTOR = "0x0dfe1681";
export const UNISWAP_POOL_TOKEN1_SELECTOR = "0xd21220a7";
export const UNISWAP_POOL_FEE_SELECTOR = "0xddca3f43";
export const UNISWAP_POOL_LIQUIDITY_SELECTOR = "0x1a686502";

const word = (value: bigint): string => value.toString(16).padStart(64, "0");
const addrWord = (address: string): string => pad32(address.slice(2));

function exactInputSingleCalldata(asset: EthSwapAsset, direction: EthSwapDirection, recipient: string, amountIn: bigint, minOut: bigint): string {
  const tokenIn = direction === "buy" ? WETH_CONTRACT : asset.contract;
  const tokenOut = direction === "buy" ? asset.contract : WETH_CONTRACT;
  return `${ETH_SWAP_EXACT_INPUT_SELECTOR}${addrWord(tokenIn)}${addrWord(tokenOut)}${word(BigInt(asset.poolFee))}${addrWord(recipient)}${word(amountIn)}${word(minOut)}${word(0n)}`;
}

/**
 * Signer-built swap calldata: multicall(deadline, [exactInputSingle,
 * refundETH (buy) | unwrapWETH9(0, self) (sell)]). Recipient is
 * always the sender; there is no parameter that can redirect the
 * output, widen slippage, or extend the deadline.
 */
export function ethSwapMulticallCalldata(plan: EthSwapPlan, senderAddress: string): Uint8Array {
  const sender = validateEthDestination(senderAddress);
  if (!sender.ok) throw new Error("The sender address isn't valid. Nothing was sent.");
  const inner1 = exactInputSingleCalldata(
    plan.asset, plan.direction,
    plan.direction === "buy" ? sender.value.address : UNISWAP_SWAP_ROUTER02,
    plan.amountIn, plan.minOut,
  ).slice(2);
  const inner2 = (plan.direction === "buy"
    ? ETH_SWAP_REFUND_SELECTOR
    : `${ETH_SWAP_UNWRAP_SELECTOR}${word(0n)}${addrWord(sender.value.address)}`).slice(2);
  const padData = (hex: string): string => hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
  const tail1 = `${word(BigInt(inner1.length / 2))}${padData(inner1)}`;
  const tail2 = `${word(BigInt(inner2.length / 2))}${padData(inner2)}`;
  const offset1 = 64n;
  const offset2 = offset1 + BigInt(tail1.length / 2);
  const hex = `${ETH_SWAP_MULTICALL_SELECTOR}${word(BigInt(plan.deadlineSec))}${word(64n)}${word(2n)}${word(offset1)}${word(offset2)}${tail1}${tail2}`;
  return hexBytes(hex);
}

/** Exact-amount approval to the pinned router only. Unlimited is unrepresentable. */
export function ethSwapApproveCalldata(asset: EthSwapAsset, amountUnits: bigint): Uint8Array {
  if (amountUnits <= 0n || amountUnits > asset.capUnits)
    throw new Error(`Beta cap: up to ${asset.capLabel} ${asset.symbol} per swap. Nothing was sent.`);
  return hexBytes(`${ERC20_APPROVE_SELECTOR}${addrWord(UNISWAP_SWAP_ROUTER02)}${word(amountUnits)}`);
}

/** QuoterV2 quoteExactInputSingle calldata for the pinned tier only. */
export function ethSwapQuoteCalldata(asset: EthSwapAsset, direction: EthSwapDirection, amountIn: bigint): string {
  const tokenIn = direction === "buy" ? WETH_CONTRACT : asset.contract;
  const tokenOut = direction === "buy" ? asset.contract : WETH_CONTRACT;
  return `${UNISWAP_QUOTE_SELECTOR}${addrWord(tokenIn)}${addrWord(tokenOut)}${word(amountIn)}${word(BigInt(asset.poolFee))}${word(0n)}`;
}

/** Factory getPool(WETH, coin, pinned tier) calldata. */
export function ethSwapGetPoolCalldata(asset: EthSwapAsset): string {
  return `${UNISWAP_GET_POOL_SELECTOR}${addrWord(WETH_CONTRACT)}${addrWord(asset.contract)}${word(BigInt(asset.poolFee))}`;
}

/** allowance(owner, pinned router) calldata. */
export function ethSwapAllowanceCalldata(owner: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) throw new Error("That isn't a valid Ethereum address. Nothing was sent.");
  return `${ERC20_ALLOWANCE_SELECTOR}${addrWord(owner)}${addrWord(UNISWAP_SWAP_ROUTER02)}`;
}

export type ParsedEthSwapMulticall = {
  asset: EthSwapAsset;
  direction: EthSwapDirection;
  recipient: string;
  amountIn: bigint;
  minOut: bigint;
  deadlineSec: bigint;
};

/**
 * Parse exact swap multicall calldata; null on any other shape.
 * Offsets, lengths, padding, selectors, token pair, fee tier and
 * sqrtPriceLimit must all be the signer-built form — a hand-rolled
 * multicall with an extra leg, a different pool tier, or a nonzero
 * price limit does not parse.
 */
export function parseEthSwapMulticall(data: Uint8Array): ParsedEthSwapMulticall | null {
  try {
    const hex = bytesHex(data).slice(2);
    if (!hex.startsWith(ETH_SWAP_MULTICALL_SELECTOR.slice(2))) return null;
    const words: bigint[] = [];
    const wordAt = (byteOffset: number): bigint | null => {
      const slice = hex.slice(byteOffset * 2, byteOffset * 2 + 64);
      if (slice.length !== 64) return null;
      return BigInt(`0x${slice}`);
    };
    const deadlineSec = wordAt(4);
    if (deadlineSec === null || wordAt(36) !== 64n || wordAt(68) !== 2n) return null;
    const offset1 = wordAt(100);
    const offset2 = wordAt(132);
    if (offset1 !== 64n || offset2 === null) return null;
    const tailStart = 164; // byte offset of first tail (after 2 offsets)
    const readInner = (tailByteOffset: number): string | null => {
      const len = wordAt(tailByteOffset);
      if (len === null || len <= 0n || len > 512n) return null;
      const start = (tailByteOffset + 32) * 2;
      const inner = hex.slice(start, start + Number(len) * 2);
      if (inner.length !== Number(len) * 2) return null;
      const paddedLen = Math.ceil(Number(len) / 32) * 32;
      const padding = hex.slice(start + Number(len) * 2, start + paddedLen * 2);
      if (!/^0*$/.test(padding)) return null;
      return inner;
    };
    const inner1 = readInner(tailStart);
    if (!inner1 || !inner1.startsWith(ETH_SWAP_EXACT_INPUT_SELECTOR.slice(2))) return null;
    const tail1Bytes = 32 + Math.ceil(inner1.length / 64) * 32;
    if (offset2 !== offset1 + BigInt(tail1Bytes)) return null;
    const inner2 = readInner(tailStart + tail1Bytes);
    if (!inner2) return null;
    const totalBytes = tailStart + tail1Bytes + 32 + Math.ceil(inner2.length / 64) * 32;
    if (data.length !== totalBytes) return null;
    // exactInputSingle struct: 7 words after the selector.
    if (inner1.length !== (4 + 7 * 32) * 2) return null;
    const field = (i: number): bigint => BigInt(`0x${inner1.slice(8 + i * 64, 8 + (i + 1) * 64)}`);
    const addrField = (i: number): string | null => {
      const raw = inner1.slice(8 + i * 64, 8 + (i + 1) * 64);
      if (!/^0{24}[0-9a-f]{40}$/.test(raw)) return null;
      return `0x${raw.slice(24)}`;
    };
    const tokenIn = addrField(0);
    const tokenOut = addrField(1);
    const feeTier = field(2);
    const swapRecipient = addrField(3);
    const amountIn = field(4);
    const minOut = field(5);
    if (!tokenIn || !tokenOut || !swapRecipient || field(6) !== 0n) return null;
    if (amountIn <= 0n || minOut <= 0n) return null;
    for (const asset of ETH_SWAP_ASSETS) {
      if (feeTier !== BigInt(asset.poolFee)) continue;
      if (tokenIn === WETH_CONTRACT.toLowerCase() && tokenOut === asset.contract.toLowerCase()) {
        if (inner2 !== ETH_SWAP_REFUND_SELECTOR.slice(2)) return null;
        return { asset, direction: "buy", recipient: swapRecipient, amountIn, minOut, deadlineSec };
      }
      if (tokenIn === asset.contract.toLowerCase() && tokenOut === WETH_CONTRACT.toLowerCase()) {
        if (swapRecipient !== UNISWAP_SWAP_ROUTER02.toLowerCase()) return null;
        const unwrap = `${ETH_SWAP_UNWRAP_SELECTOR.slice(2)}${word(0n)}`;
        if (!inner2.startsWith(unwrap) || inner2.length !== (4 + 64) * 2) return null;
        const recipientRaw = inner2.slice(8 + 64, 8 + 128);
        if (!/^0{24}[0-9a-f]{40}$/.test(recipientRaw)) return null;
        return { asset, direction: "sell", recipient: `0x${recipientRaw.slice(24)}`, amountIn, minOut, deadlineSec };
      }
    }
    return null;
  } catch { return null; }
}

/** Parse exact approve(router, amount) calldata; null otherwise. */
export function parseEthSwapApproveCalldata(data: Uint8Array): { amountUnits: bigint } | null {
  if (data.length !== 68) return null;
  const hex = bytesHex(data);
  if (!hex.startsWith(ERC20_APPROVE_SELECTOR)) return null;
  if (hex.slice(10, 74) !== addrWord(UNISWAP_SWAP_ROUTER02)) return null;
  const amountUnits = BigInt(`0x${hex.slice(74, 138)}`);
  return amountUnits > 0n ? { amountUnits } : null;
}

/**
 * Decode-check a signed swap raw tx against the reviewed plan:
 * chainId 1, to = pinned router, gas exactly ETH_SWAP_GAS_LIMIT,
 * value = amountIn on buys / 0 on sells, data byte-equal to the
 * signer-built multicall, empty access list, exact nonce/fees.
 */
export function checkEthSwapRawTx(raw: Uint8Array, expected: EthTxFields, plan: EthSwapPlan, senderAddress: string): void {
  const d = decodeType2(raw);
  if (d.chainId !== 1n) throw new Error("Wrong Ethereum chain. Nothing was sent.");
  if (d.nonce !== expected.nonce) throw new Error("Nonce changed since review. Nothing was sent.");
  if (d.priority !== expected.maxPriorityFeePerGas || d.maxFee !== expected.maxFeePerGas)
    throw new Error("Fee changed since review. Nothing was sent.");
  if (d.gas !== ETH_SWAP_GAS_LIMIT) throw new Error(`Gas limit isn't the reviewed ${ETH_SWAP_GAS_LIMIT}. Nothing was sent.`);
  if (d.to !== UNISWAP_SWAP_ROUTER02.toLowerCase() || expected.to.toLowerCase() !== UNISWAP_SWAP_ROUTER02.toLowerCase())
    throw new Error("Router changed since review. Nothing was sent.");
  const wantValue = plan.direction === "buy" ? plan.amountIn : 0n;
  if (d.value !== wantValue || expected.value !== wantValue)
    throw new Error("Swap value changed since review. Nothing was sent.");
  const want = ethSwapMulticallCalldata(plan, senderAddress);
  if (d.data.length !== want.length || d.data.some((b, i) => b !== want[i]))
    throw new Error("Swap data changed since review. Nothing was sent.");
  if (d.accessListLength !== 0) throw new Error("Swap carries no access list. Nothing was sent.");
  checkSignatureRange(d);
}

/** Decode-check a signed exact-amount approve raw tx. */
export function checkEthSwapApproveRawTx(raw: Uint8Array, expected: EthTxFields, asset: EthSwapAsset, amountUnits: bigint): void {
  const d = decodeType2(raw);
  if (d.chainId !== 1n) throw new Error("Wrong Ethereum chain. Nothing was sent.");
  if (d.nonce !== expected.nonce) throw new Error("Nonce changed since review. Nothing was sent.");
  if (d.priority !== expected.maxPriorityFeePerGas || d.maxFee !== expected.maxFeePerGas)
    throw new Error("Fee changed since review. Nothing was sent.");
  if (d.gas !== ETH_SWAP_APPROVE_GAS_LIMIT) throw new Error(`Gas limit isn't the reviewed ${ETH_SWAP_APPROVE_GAS_LIMIT}. Nothing was sent.`);
  if (d.to !== asset.contract.toLowerCase() || expected.to.toLowerCase() !== asset.contract.toLowerCase())
    throw new Error("Contract changed since review. Nothing was sent.");
  if (d.value !== 0n || expected.value !== 0n) throw new Error("Approval carries no ETH value. Nothing was sent.");
  const want = ethSwapApproveCalldata(asset, amountUnits);
  if (d.data.length !== want.length || d.data.some((b, i) => b !== want[i]))
    throw new Error("Approval data changed since review. Nothing was sent.");
  if (d.accessListLength !== 0) throw new Error("Approval carries no access list. Nothing was sent.");
  checkSignatureRange(d);
}

const swapDeadlineSane = (deadlineSec: bigint, nowMs: number): boolean => {
  const nowSec = BigInt(Math.floor(nowMs / 1000));
  return deadlineSec >= nowSec - 120n && deadlineSec <= nowSec + 900n;
};

/**
 * Server relay guard: only the exact signer-built swap shape may
 * broadcast — chainId 1, pinned router, fixed gas, fee ceilings,
 * pinned token pair/tier, amount/min-out inside unit caps, sane
 * deadline, recipient not a burn trap. Recipient == sender is
 * signer-enforced (relay cannot recover the signer); a relayed
 * swap to another recipient still needs that sender's signature
 * over those exact bytes.
 */
export function parseEthSwapRawTx(rawHex: string, nowMs = Date.now()): ParsedEthSwapMulticall | null {
  try {
    if (!/^0x02[0-9a-fA-F]+$/.test(rawHex) || rawHex.length % 2) return null;
    const d = decodeType2(hexBytes(rawHex));
    if (d.chainId !== 1n || d.gas !== ETH_SWAP_GAS_LIMIT) return null;
    if (d.to !== UNISWAP_SWAP_ROUTER02.toLowerCase()) return null;
    if (d.maxFee <= 0n || d.maxFee > ETH_MAX_FEE_PER_GAS_CEILING || d.priority > ETH_MAX_PRIORITY_FEE_CEILING || d.priority > d.maxFee) return null;
    if (d.accessListLength !== 0) return null;
    const parsed = parseEthSwapMulticall(d.data);
    if (!parsed || !swapDeadlineSane(parsed.deadlineSec, nowMs)) return null;
    if (parsed.direction === "buy") {
      if (d.value !== parsed.amountIn || parsed.amountIn > ETH_SWAP_ETH_CAP_WEI || parsed.minOut > parsed.asset.capUnits) return null;
    } else if (d.value !== 0n || parsed.amountIn > parsed.asset.capUnits || parsed.minOut > ETH_SWAP_ETH_CAP_WEI) return null;
    const burnTraps = [UNISWAP_SWAP_ROUTER02, UNISWAP_V3_FACTORY, UNISWAP_QUOTER_V2, WETH_CONTRACT, parsed.asset.contract, parsed.asset.pool]
      .map((a) => a.toLowerCase());
    if (!validateEthDestination(parsed.recipient).ok || burnTraps.includes(parsed.recipient)) return null;
    return parsed;
  } catch { return null; }
}

/** Server relay guard: exact-amount approve to the pinned router only. */
export function parseEthSwapApproveRawTx(rawHex: string): { assetId: EthSwapAssetId; amountUnits: bigint } | null {
  try {
    if (!/^0x02[0-9a-fA-F]+$/.test(rawHex) || rawHex.length % 2) return null;
    const d = decodeType2(hexBytes(rawHex));
    const asset = ETH_SWAP_ASSETS.find((a) => a.contract.toLowerCase() === d.to);
    if (!asset) return null;
    if (d.chainId !== 1n || d.gas !== ETH_SWAP_APPROVE_GAS_LIMIT || d.value !== 0n || d.accessListLength !== 0) return null;
    if (d.maxFee <= 0n || d.maxFee > ETH_MAX_FEE_PER_GAS_CEILING || d.priority > ETH_MAX_PRIORITY_FEE_CEILING || d.priority > d.maxFee) return null;
    const parsed = parseEthSwapApproveCalldata(d.data);
    if (!parsed || parsed.amountUnits > asset.capUnits) return null;
    return { assetId: asset.id, amountUnits: parsed.amountUnits };
  } catch { return null; }
}

/**
 * Server eth_call guard for swap reads + simulations: ONLY the
 * pinned factory/pool/quoter/router identity reads, pinned-tier
 * quotes inside unit caps, allowance(owner, router), coin
 * decimals(), and exact-shape approve/swap simulations from the
 * reviewed sender. Anything else refuses before an endpoint.
 */
export function ethSwapEthCallOk(call: unknown, nowMs = Date.now()): boolean {
  if (!call || typeof call !== "object" || Array.isArray(call)) return false;
  const c = call as Record<string, unknown>;
  const keys = Object.keys(c).sort().join(",");
  if (typeof c.to !== "string" || typeof c.data !== "string") return false;
  const data: string = c.data;
  if (!/^0x[0-9a-f]+$/.test(data)) return false;
  const to: string = c.to;
  if (keys === "data,to") {
    if (to === UNISWAP_V3_FACTORY)
      return ETH_SWAP_ASSETS.some((asset) => data === ethSwapGetPoolCalldata(asset));
    if (to === UNISWAP_SWAP_ROUTER02 || to === UNISWAP_QUOTER_V2)
      return data === UNISWAP_FACTORY_SELECTOR || data === UNISWAP_WETH9_SELECTOR ||
        (to === UNISWAP_QUOTER_V2 && ETH_SWAP_ASSETS.some((asset) =>
          (["buy", "sell"] as const).some((direction) => {
            const prefix = ethSwapQuoteCalldata(asset, direction, 0n);
            if (data.length !== prefix.length) return false;
            // Rebuild with the call's amount and compare byte-exact,
            // so token pair/tier/price-limit are the pinned form.
            const amount = BigInt(`0x${data.slice(2 + 8 + 128, 2 + 8 + 192)}`);
            const cap = direction === "buy" ? ETH_SWAP_ETH_CAP_WEI : asset.capUnits;
            return amount > 0n && amount <= cap && data === ethSwapQuoteCalldata(asset, direction, amount);
          })));
    const poolAsset = ETH_SWAP_ASSETS.find((asset) => asset.pool === to);
    if (poolAsset)
      return [UNISWAP_POOL_TOKEN0_SELECTOR, UNISWAP_POOL_TOKEN1_SELECTOR, UNISWAP_POOL_FEE_SELECTOR, UNISWAP_POOL_LIQUIDITY_SELECTOR]
        .includes(data);
    const coinAsset = ETH_SWAP_ASSETS.find((asset) => asset.contract === to);
    if (coinAsset) {
      if (data === ERC20_DECIMALS_SELECTOR) return true;
      // allowance(owner, pinned router): exact spender word.
      return data.length === 2 + 8 + 128 && data.startsWith(ERC20_ALLOWANCE_SELECTOR) &&
        /^0{24}[0-9a-f]{40}$/.test(data.slice(10, 74)) && !/^0+$/.test(data.slice(34, 74)) &&
        data.slice(74) === addrWord(UNISWAP_SWAP_ROUTER02);
    }
    return false;
  }
  if (keys === "data,from,to" || keys === "data,from,to,value") {
    if (typeof c.from !== "string" || !validateEthDestination(c.from).ok) return false;
    const from = (c.from as string).toLowerCase();
    if (to === UNISWAP_SWAP_ROUTER02) {
      let parsed: ParsedEthSwapMulticall | null;
      try { parsed = parseEthSwapMulticall(hexBytes(data)); } catch { return false; }
      if (!parsed || parsed.recipient !== from || !swapDeadlineSane(parsed.deadlineSec, nowMs)) return false;
      if (parsed.direction === "buy")
        return parsed.amountIn <= ETH_SWAP_ETH_CAP_WEI && parsed.minOut <= parsed.asset.capUnits &&
          c.value === `0x${parsed.amountIn.toString(16)}`;
      return parsed.amountIn <= parsed.asset.capUnits && parsed.minOut <= ETH_SWAP_ETH_CAP_WEI &&
        (c.value === undefined || c.value === "0x0");
    }
    const coinAsset = ETH_SWAP_ASSETS.find((asset) => asset.contract === to);
    if (coinAsset && (c.value === undefined || c.value === "0x0")) {
      let parsed: { amountUnits: bigint } | null;
      try { parsed = parseEthSwapApproveCalldata(hexBytes(data)); } catch { return false; }
      return Boolean(parsed && parsed.amountUnits <= coinAsset.capUnits);
    }
    return false;
  }
  return false;
}
