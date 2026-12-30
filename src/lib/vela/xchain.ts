// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * SOL -> big native coins on other chains (GRAM on TON by default; ETH, BNB, BTC, ETH on
 * Base; Telegram also SOL -> USDT on TON) through the Instaswap walletless API.
 *
 * Pure helpers shared by the /api/xchain/* routes, the "Swap to other chains" screen and the tests.
 * Custodial in the middle: Instaswap hands out a one-time Solana deposit address, SolPortal signs a plain SOL
 * transfer to it through the normal Send path (same per-send cap), and Instaswap holds the deposit and delivers
 * the coin to the user's own address on that chain. The refund address is the user's own SOL address.
 *
 * API reference: https://instaswap.com/docs#api-integration (base https://walletlessapi.instaswap.com).
 */
import { MAINNET_SEND_CAP_SOL } from "../../../extension/src/shared/networks.ts";
import { DEFAULT_XCHAIN_TARGET, TON_TO_SOL_FROM_ID, TON_TO_SOL_TO_ID, XCHAIN_CHAINS, XCHAIN_TARGETS, type OtherToSolFromId, type XchainChainId, type XchainDirection } from "./xchain-targets.ts";
import { validateBtcAddress, validateEvmAddress } from "./chain-address.ts";
import { isSolanaAddress } from "./address.ts";

export {
  DEFAULT_XCHAIN_TARGET,
  TELEGRAM_XCHAIN_FORWARD_IDS,
  TELEGRAM_XCHAIN_REVERSE_FROM_IDS,
  TON_TO_SOL_FROM_ID,
  TON_TO_SOL_TO_ID,
  OTHER_TO_SOL_FROM_IDS,
  isOtherToSolFromId,
  XCHAIN_DIRECTIONS,
  TON_ONLY_XCHAIN_ID,
  BIG_NATIVE_BY_CHAIN,
  BIG_XCHAIN_IDS,
  XCHAIN_CHAINS,
  XCHAIN_CHAIN_IDS,
  XCHAIN_FROM_ID,
  XCHAIN_TARGETS,
  XCHAIN_TARGET_IDS,
  bigXchainDestination,
  chainForXchainId,
  isBigXchainId,
  isTelegramXchainForwardId,
  isTelegramXchainReverseFromId,
  destinationForTarget,
  isXchainChainId,
  isXchainTarget,
  matchOtherChainCoins,
  matchTonCoins,
  parseXchainDirection,
  parseXchainTarget,
  parseXchainToId,
  resolveXchainTo,
  targetChain,
  targetLabel,
  targetSymbol,
  targetsOnChain,
  telegramXchainForwardDestination,
  telegramXchainIdAllowed,
  xchainPanelDestination,
  xchainPanelIdAllowed,
  xchainInitialDirection,
  type AddressKind,
  type XchainChain,
  type XchainChainId,
  type TelegramXchainForwardId,
  type XchainDestination,
  type XchainDirection,
  type OtherToSolFromId,
  type XchainTarget,
  type XchainTargetId,
} from "./xchain-targets.ts";

export const INSTASWAP_API = "https://walletlessapi.instaswap.com";
/** Instaswap token ids (lowercase network.token, from GET /tokens-lite). */
export const XCHAIN_FROM = "sol.sol";
/** Default target (GRAM). Other whitelisted TON targets: see xchain-targets.ts. */
export const XCHAIN_TO = DEFAULT_XCHAIN_TARGET;
/** Share of SolPortal's Instaswap affiliate fee paid to the partner who referred the swap. */
export const PARTNER_SHARE = 0.5;
/** Same cap as a plain mainnet Send: the deposit IS a plain Send. */
export const XCHAIN_MAX_SOL = MAINNET_SEND_CAP_SOL;
/**
 * Reverse (ton.ton -> sol.sol) cap: the native TON send cap, because that deposit is a plain
 * TON send too. Spelled out here rather than imported — the signer's TON_SEND_CAP_TON lives in
 * mainnet-core.ts, which this light module must not pull in (chunking); a test pins the two equal.
 */
export const XCHAIN_MAX_TON = 75;
export const XCHAIN_MAX_TON_NANO = 75_000_000_000n;

/* ---------------- amounts ---------------- */

/** "0.25" -> "0.25" (normalized decimal string, max 9 decimals, > 0, <= send cap), else null. */
export function parseXchainAmount(input: unknown): string | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const s = String(input).trim();
  if (!/^\d{1,6}(\.\d{1,9})?$/.test(s) && !/^\.\d{1,9}$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0 || n > XCHAIN_MAX_SOL + 1e-12) return null;
  const [whole = "0", frac = ""] = s.split(".");
  const w = String(Number(whole || "0"));
  const f = frac.replace(/0+$/, "");
  return f ? `${w}.${f}` : w;
}

/** Plain decimal string (max 9 decimals) -> exact 1e9 units (nanotons / lamports), else null. No float ever touches it. */
export function decimalToNano(input: unknown): bigint | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const s = String(input).trim();
  if (!/^\d{1,9}(\.\d{1,9})?$/.test(s) && !/^\.\d{1,9}$/.test(s)) return null;
  const [whole = "", frac = ""] = s.split(".");
  return BigInt(whole || "0") * 1_000_000_000n + BigInt(frac.padEnd(9, "0") || "0");
}

/** "50.0" -> "50" (normalized TON decimal, max 9 decimals, > 0, <= the 75 GRAM send cap, checked in nanotons), else null. */
export function parseXchainTonAmount(input: unknown): string | null {
  const nano = decimalToNano(input);
  if (nano === null || nano <= 0n || nano > XCHAIN_MAX_TON_NANO) return null;
  const whole = nano / 1_000_000_000n;
  const frac = String(nano % 1_000_000_000n).padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

/** Exact decimal -> scaled bigint (18 dp max), else null. */
export function decimalToScaled18(input: unknown): bigint | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const s = String(input).trim();
  if (!/^\d{1,9}(\.\d{1,18})?$/.test(s) && !/^\.\d{1,18}$/.test(s)) return null;
  const [whole = "", frac = ""] = s.split(".");
  return BigInt(whole || "0") * 10n ** 18n + BigInt(frac.padEnd(18, "0") || "0");
}
export function scaled18ToDecimal(v: bigint): string {
  const whole = v / 10n ** 18n;
  const frac = String(v % 10n ** 18n).padStart(18, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}
/** Reverse deposit amount for ETH/BNB (18dp) or BTC (8dp). Cap is value-based at quote time (1 SOL equiv), so parse only bounds sanity. */
export function parseXchainOtherAmount(input: unknown, from: OtherToSolFromId): string | null {
  const scaled = decimalToScaled18(input);
  if (scaled === null || scaled <= 0n) return null;
  const maxDp = from === "btc.btc" ? 8 : 18;
  const unit = 10n ** BigInt(18 - maxDp);
  if (scaled % unit !== 0n) return null;
  const ceiling = from === "eth.eth" ? 4n * 10n ** 16n : from === "bsc.bnb" ? 2n * 10n ** 17n : 2n * 10n ** 15n;
  if (scaled > ceiling) return null; // hard per-coin ceiling (0.04 ETH / 0.2 BNB / 0.002 BTC) bounds provider mispricing
  return scaled18ToDecimal(scaled);
}

/** Number from a string or number field, else null. */
export function toNum(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/* ---------------- TON address ---------------- */

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

function decodeBase64Any(s: string): Uint8Array | null {
  try {
    const std = s.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(std);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export type TonAddressCheck = { ok: true; address: string; bounceable: boolean | null } | { ok: false; error: string };

/**
 * Format check for a TON mainnet basechain address: the 48-character user-friendly form
 * (UQ… / EQ…, base64 or base64url, CRC16 checked) or the raw form 0:<64 hex>. Testnet and
 * masterchain (-1) addresses are refused. A format check can't tell a personal wallet from an
 * exchange or game deposit address; the screen warns about that separately.
 */
export function validateTonAddress(value: unknown): TonAddressCheck {
  const v = typeof value === "string" ? value.trim() : "";
  if (!v) return { ok: false, error: "Enter your TON wallet address." };
  if (/^-?\d+:[0-9a-fA-F]{64}$/.test(v)) {
    if (!v.startsWith("0:")) return { ok: false, error: "Use a regular TON wallet address (workchain 0)." };
    return { ok: true, address: v.toLowerCase(), bounceable: null };
  }
  if (v.length !== 48 || !/^[A-Za-z0-9+/_-]+$/.test(v)) return { ok: false, error: "That isn't a valid TON address." };
  const bytes = decodeBase64Any(v);
  if (!bytes || bytes.length !== 36) return { ok: false, error: "That isn't a valid TON address." };
  const crc = crc16Xmodem(bytes.subarray(0, 34));
  if (((crc >> 8) & 0xff) !== bytes[34] || (crc & 0xff) !== bytes[35]) {
    return { ok: false, error: "That TON address has a typo (checksum failed). Copy it again from your wallet." };
  }
  const tag = bytes[0]!;
  if (tag & 0x80) return { ok: false, error: "That's a TON testnet address. Use your mainnet wallet address." };
  if (tag !== 0x11 && tag !== 0x51) return { ok: false, error: "That isn't a valid TON address." };
  if (bytes[1] !== 0x00) return { ok: false, error: "Use a regular TON wallet address (workchain 0)." };
  return { ok: true, address: v, bounceable: tag === 0x11 };
}

/* ---------------- recipient per target ---------------- */

export type RecipientFor =
  | { ok: true; address: string; /** The server still has a hash-based check to run (EIP-55 mixed case, base58check). */ needsServerCheck: boolean }
  | { ok: false; error: string };

/**
 * Format check of the delivery address for a destination network: TON (validateTonAddress), EVM for
 * Ethereum / BNB Chain / Base, Bitcoin mainnet. Same function on the client and the server; the server
 * then runs strictRecipientCheck (chain-address.server.ts) when needsServerCheck is set.
 */
export function validateXchainRecipient(chain: XchainChainId, value: unknown): RecipientFor {
  const net = XCHAIN_CHAINS[chain];
  if (net.addressKind === "ton") {
    const r = validateTonAddress(value);
    return r.ok ? { ok: true, address: r.address, needsServerCheck: false } : r;
  }
  if (net.addressKind === "evm") {
    const r = validateEvmAddress(value, net.name);
    return r.ok ? { ok: true, address: r.address, needsServerCheck: r.mixedCase } : r;
  }
  const r = validateBtcAddress(value);
  return r.ok ? { ok: true, address: r.address, needsServerCheck: r.base58 } : r;
}

/* ---------------- partner ref codes ---------------- */

/** Partner ref code: 2-32 of A-Z a-z 0-9 _ - (fits a Telegram start param). Lowercased. */
export function parseRefCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!/^[A-Za-z0-9_-]{2,32}$/.test(v)) return null;
  return v.toLowerCase();
}

/**
 * Namespaces that are never partner refs: partner coin links (`coin_…`,
 * lib/telegram/coin-link.ts), GRAM claim intent (`claim_…`) and TON
 * Connect requests (`tonconnect-…`).
 * The whole namespace, case-insensitively — `coin_unknown` must not
 * become a ref either, and a packed Connect request must not rely on
 * exceeding the code length to be refused.
 */
export function isReservedRefCode(value: string): boolean {
  const v = value.toLowerCase();
  return v.startsWith("coin_") || v.startsWith("claim_") || v.startsWith("tonconnect-");
}

/** Telegram start payloads may carry a "ref_" / "ref-" prefix (t.me/SolPortalWalletbot?start=ref_abc). */
export function refFromStartParam(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (isReservedRefCode(trimmed)) return null;
  const v = trimmed.replace(/^ref[_-]/i, "");
  return isReservedRefCode(v) ? null : parseRefCode(v);
}

/* ---------------- Instaswap payloads ---------------- */

export type FeeItem = { type: string; asset: string | null; amountUsd: number | null };

export type XchainQuote = {
  amountSol: string;
  estimatedOut: number;
  estimatedOutUsd: number | null;
  /** Exact deposit Instaswap expects for this quote (depositAmountExact), as a decimal string. */
  depositAmountExact: string | null;
  depositAmountUsd: number | null;
  etaSeconds: number | null;
  /** Route minimum in SOL (minMaxInfo.minimum), null when not reported. */
  minAmountSol: number | null;
  minAmountUsd: number | null;
  fees: FeeItem[];
  /** Sum of all fee items in USD (network + instaswap + affiliate + sub-affiliate), null when none are priced. */
  feeUsd: number | null;
  /** SolPortal's affiliate fee line, in USD. */
  affiliateUsd: number | null;
  /** Sub-affiliate (per-game Sub-Partner Fee) line(s), in USD. Null when the quote has none. */
  subFeeUsd: number | null;
};

/** Fee line types Instaswap uses for the sub-affiliate's cut (matched loosely: sub_affiliate, subAffiliate, sub-partner…). */
export function isSubFeeType(type: string): boolean {
  return /^sub[\s_-]?(affiliate|partner)/i.test(type);
}

function feeItems(raw: unknown): FeeItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 12).flatMap((f) => {
    if (!f || typeof f !== "object") return [];
    const r = f as Record<string, unknown>;
    const type = typeof r.type === "string" ? r.type.slice(0, 32) : "fee";
    const asset = typeof r.asset === "string" ? r.asset.slice(0, 16) : null;
    return [{ type, asset, amountUsd: toNum(r.amountUsd) }];
  });
}

function sumUsd(items: FeeItem[], pick: (f: FeeItem) => boolean): number | null {
  const priced = items.filter((f) => pick(f) && f.amountUsd !== null);
  if (!priced.length) return null;
  return priced.reduce((s, f) => s + (f.amountUsd ?? 0), 0);
}

/** Decimal string for a SOL amount field (string or number), max 9 decimals, else null. */
export function solDecimal(v: unknown): string | null {
  const n = toNum(v);
  if (n === null || n <= 0) return null;
  const s = typeof v === "string" ? v.trim() : n.toFixed(9).replace(/\.?0+$/, "");
  return /^\d+(\.\d{1,9})?$/.test(s) ? s : null;
}

/**
 * Route minimum from a quote-lite answer: minMaxInfo.minimum (SOL, since the deposit is SOL) and its USD
 * figure. Only that documented field is read — a bare "minimum" elsewhere in an error body could be USD or
 * the other coin, so it is never shown as SOL. Null when absent or not a sane positive number.
 */
export function xchainMinimum(raw: unknown): { minAmountSol: number; minAmountUsd: number | null } | null {
  const m = depositMinimum(raw);
  return m ? { minAmountSol: m.minimum, minAmountUsd: m.minAmountUsd } : null;
}

/** minMaxInfo.minimum in whatever coin the deposit is (SOL forward, TON reverse), same sanity rules. */
function depositMinimum(raw: unknown): { minimum: number; minAmountUsd: number | null } | null {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const mm = r.minMaxInfo && typeof r.minMaxInfo === "object" ? (r.minMaxInfo as Record<string, unknown>) : {};
  const min = toNum(mm.minimum);
  if (min === null || min <= 0 || min > 1_000) return null;
  const usd = toNum(mm.minimumUsd);
  return { minimum: min, minAmountUsd: usd !== null && usd > 0 ? usd : null };
}

/** A route minimum for display, rounded UP to 4 decimals so the figure shown is never under the real minimum. */
export function formatXchainMinimum(min: number): string {
  return (Math.ceil(min * 10_000 - 1e-6) / 10_000).toFixed(4);
}

/** Forward name for formatXchainMinimum, kept for existing callers. */
export const formatXchainMinimumSol = formatXchainMinimum;

/** Keeps only the documented quote-lite fields (minMaxInfo requested). Null when there's no usable estimate. */
export function trimQuote(amountSol: string, raw: unknown): XchainQuote | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const estimatedOut = toNum(r.estimatedOut);
  if (estimatedOut === null || estimatedOut <= 0) return null;
  const fees = feeItems(r.feeBreakdown);
  const minimum = xchainMinimum(raw);
  return {
    amountSol,
    estimatedOut,
    estimatedOutUsd: toNum(r.estimatedOutUsd),
    depositAmountExact: solDecimal(r.depositAmountExact ?? r.depositAmount),
    depositAmountUsd: toNum(r.depositAmountUsd),
    etaSeconds: toNum(r.etaSeconds),
    minAmountSol: minimum?.minAmountSol ?? null,
    minAmountUsd: minimum?.minAmountUsd ?? null,
    fees,
    feeUsd: sumUsd(fees, () => true),
    affiliateUsd: sumUsd(fees, (f) => f.type.toLowerCase() === "affiliate"),
    subFeeUsd: sumUsd(fees, (f) => isSubFeeType(f.type)),
  };
}

/**
 * Reverse quote (ton.ton -> sol.sol): the same quote-lite fields, named for the coin that is
 * actually deposited. A separate type on purpose — amountSol / minAmountSol holding TON figures
 * is exactly how a screen ends up labelling 50 GRAM as 50 SOL. estimatedOut is SOL.
 */
export type XchainTonQuote = {
  direction: "ton_to_sol";
  from: typeof TON_TO_SOL_FROM_ID;
  to: typeof TON_TO_SOL_TO_ID;
  amountTon: string;
  /** Estimated SOL delivered. */
  estimatedOut: number;
  estimatedOutUsd: number | null;
  depositAmountExact: string | null;
  depositAmountUsd: number | null;
  etaSeconds: number | null;
  /** Route minimum in TON (minMaxInfo.minimum; the deposit is TON), null when not reported. */
  minAmountTon: number | null;
  minAmountUsd: number | null;
  fees: FeeItem[];
  feeUsd: number | null;
  affiliateUsd: number | null;
  subFeeUsd: number | null;
};

/** trimQuote for the reverse route. Null when there's no usable estimate. */
export function trimTonQuote(amountTon: string, raw: unknown): XchainTonQuote | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const estimatedOut = toNum(r.estimatedOut);
  if (estimatedOut === null || estimatedOut <= 0) return null;
  const fees = feeItems(r.feeBreakdown);
  const minimum = depositMinimum(raw);
  const exact = decimalToNano(r.depositAmountExact ?? r.depositAmount);
  return {
    direction: "ton_to_sol",
    from: TON_TO_SOL_FROM_ID,
    to: TON_TO_SOL_TO_ID,
    amountTon,
    estimatedOut,
    estimatedOutUsd: toNum(r.estimatedOutUsd),
    depositAmountExact: exact !== null && exact > 0n ? parseXchainTonAmount(String(r.depositAmountExact ?? r.depositAmount).trim()) : null,
    depositAmountUsd: toNum(r.depositAmountUsd),
    etaSeconds: toNum(r.etaSeconds),
    minAmountTon: minimum?.minimum ?? null,
    minAmountUsd: minimum?.minAmountUsd ?? null,
    fees,
    feeUsd: sumUsd(fees, () => true),
    affiliateUsd: sumUsd(fees, (f) => f.type.toLowerCase() === "affiliate"),
    subFeeUsd: sumUsd(fees, (f) => isSubFeeType(f.type)),
  };
}

export type XchainOtherQuote = {
  direction: "other_to_sol";
  from: OtherToSolFromId;
  to: typeof TON_TO_SOL_TO_ID;
  amount: string;
  estimatedOut: number;
  estimatedOutUsd: number | null;
  depositAmountExact: string | null;
  depositAmountUsd: number | null;
  etaSeconds: number | null;
  minAmount: number | null;
  minAmountUsd: number | null;
  fees: FeeItem[];
  feeUsd: number | null;
  affiliateUsd: number | null;
  subFeeUsd: number | null;
};
export function trimOtherQuote(from: OtherToSolFromId, amount: string, raw: unknown): XchainOtherQuote | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const estimatedOut = toNum(r.estimatedOut);
  if (estimatedOut === null || estimatedOut <= 0) return null;
  const fees = feeItems(r.feeBreakdown);
  const minimum = depositMinimum(raw);
  const exactRaw = r.depositAmountExact ?? r.depositAmount;
  return {
    direction: "other_to_sol", from, to: TON_TO_SOL_TO_ID, amount, estimatedOut,
    estimatedOutUsd: toNum(r.estimatedOutUsd),
    depositAmountExact: exactRaw === undefined ? null : parseXchainOtherAmount(exactRaw, from),
    depositAmountUsd: toNum(r.depositAmountUsd), etaSeconds: toNum(r.etaSeconds),
    minAmount: minimum?.minimum ?? null, minAmountUsd: minimum?.minAmountUsd ?? null, fees,
    feeUsd: sumUsd(fees, () => true),
    affiliateUsd: sumUsd(fees, (f) => f.type.toLowerCase() === "affiliate"),
    subFeeUsd: sumUsd(fees, (f) => isSubFeeType(f.type)),
  };
}
/** 1 SOL-equivalent cap from priced quote. Null = unpriced, refuse. */
export function otherQuoteSolEquivalent(q: Pick<XchainOtherQuote,"estimatedOut"|"estimatedOutUsd"|"depositAmountUsd">): number | null {
  if (!(q.estimatedOut > 0) || q.estimatedOutUsd === null || !(q.estimatedOutUsd > 0) || q.depositAmountUsd === null || !(q.depositAmountUsd > 0)) return null;
  const solUsd = q.estimatedOutUsd / q.estimatedOut;
  return q.depositAmountUsd / solUsd;
}

/** What the client gets back from /api/xchain/swap. The ownerToken stays on the server. */
export type XchainSwap = {
  id: string;
  depositAddress: string;
  /** depositAmountExact: the exact SOL to send. */
  depositAmount: string;
  /** Non-null means the deposit must carry this memo. The beta send path can't attach one, so the screen shows it and blocks sending. */
  depositMemo: string | null;
  /**
   * Deposit network / token, normalized "sol". Any network/token the reply carries must say SOL;
   * when the reply omits them (the documented v1.15 top-level shape) they are NOT proof on their
   * own — the owner-token status read (verifyForwardStatus) must prove sol/sol before hand-out.
   */
  depositNetwork: string;
  depositToken: string;
  estimatedOut: number;
  etaSeconds: number | null;
  /** ISO time the deposit address expires (Instaswap: about 60 min). Required, with margin. */
  expiresAt: string;
};

export type SwapTrim = { ok: true; swap: XchainSwap; ownerToken: string } | { ok: false; error: string };

/**
 * How much life a deposit address must still have before SolPortal will hand it out or sign
 * against it, either direction. The user still has a review screen (or a wallet switch, for
 * external pay) in between; Instaswap gives about an hour, so five minutes costs nothing and
 * keeps a deposit from landing on an expired order.
 */
export const XCHAIN_EXPIRY_MARGIN_MS = 5 * 60_000;

/** Largest drift allowed between the amount asked and depositAmountExact (route rounding), as a fraction. */
export const DEPOSIT_DRIFT = 0.01;

function isoOrNull(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** EVM case differences are the same address; every other chain compares exactly. */
export function sameRecipientAddress(a: string, b: string): boolean {
  return a === b || (/^0x/i.test(a) && a.toLowerCase() === b.toLowerCase());
}

/** What the caller asked Instaswap for, so any echo in the reply can be checked against it. */
export type ForwardOrderExpected = { to?: string; recipientAddress?: string; refundAddress?: string };

/**
 * Validates a forward swap-lite reply, fail-closed (audit B-M2/B-M3, mirroring trimTonSwap
 * where the documented shape allows it). Nothing the order needs is defaulted: the exact
 * deposit amount, a real expiry still carrying the full margin, a positive estimatedOut, the
 * memo field and the ownerToken must all be present; the deposit address must decode as a
 * 32-byte Solana key (not just look base58) and not be the refund address; at most one
 * depositInfo entry, and top level and entry must agree on every field both carry; any
 * network/token, route, recipient or refund echo that appears must match what was asked for.
 *
 * Two things this reply cannot prove by itself, because the documented v1.15 shape may omit
 * them: the recipient/route, and sol/sol when no network/token is echoed. That is what the
 * owner-token status read (verifyForwardStatus) is for — an order is never handed out on
 * trimSwap alone.
 */
export function trimSwap(amountSol: string, raw: unknown, now = Date.now(), expected: ForwardOrderExpected = {}): SwapTrim {
  const fail = (error: string): SwapTrim => ({ ok: false, error: `${error} Nothing was sent.` });
  if (!raw || typeof raw !== "object") return fail("Swap provider sent an empty reply.");
  const r = raw as Record<string, unknown>;
  const id = typeof r.txid === "string" ? r.txid : typeof r.id === "string" ? r.id : "";
  if (!isSwapId(id)) return fail("Swap provider didn't return a swap id.");
  if (r.depositInfo !== undefined && (!Array.isArray(r.depositInfo) || r.depositInfo.length !== 1 || !r.depositInfo[0] || typeof r.depositInfo[0] !== "object"))
    return fail("Swap provider didn't return exactly one deposit address.");
  const info = (Array.isArray(r.depositInfo) ? r.depositInfo[0] : {}) as Record<string, unknown>;
  for (const k of ["depositAddress", "depositNetwork", "expiresAt", "refundAddress"]) {
    if (r[k] !== undefined && info[k] !== undefined && r[k] !== info[k]) return fail("Swap provider's order details don't agree.");
  }
  if (r.depositAmountExact !== undefined && info.depositAmountExact !== undefined && solDecimal(r.depositAmountExact) !== solDecimal(info.depositAmountExact))
    return fail("Swap provider's deposit amounts don't agree.");
  const pick = (k: string) => (r[k] !== undefined ? r[k] : info[k]);
  const depositAddress = typeof pick("depositAddress") === "string" ? (pick("depositAddress") as string).trim() : "";
  if (!isSolanaAddress(depositAddress)) return fail("Swap provider returned an invalid Solana deposit address.");
  if (expected.refundAddress && depositAddress === expected.refundAddress) return fail("Swap provider returned your own address as the deposit address.");
  for (const v of [r.depositNetwork, info.depositNetwork, r.depositToken, info.depositToken, r.depositTokenSymbol]) {
    if (v !== undefined && (typeof v !== "string" || v.toLowerCase() !== "sol")) return fail("Swap provider asked for a deposit that isn't SOL on Solana.");
  }
  const exact = solDecimal(pick("depositAmountExact"));
  if (!exact) return fail("Swap provider's order is missing its exact deposit amount.");
  const asked = Number(amountSol);
  if (Math.abs(Number(exact) - asked) > asked * DEPOSIT_DRIFT || Number(exact) > XCHAIN_MAX_SOL + 1e-12) {
    return fail("Swap provider asked for a different deposit amount.");
  }
  if (r.depositMemo === undefined && info.depositMemo === undefined) return fail("Swap provider's order is missing details we need to check it.");
  const memoOf = (v: unknown) => (v === null || String(v).trim() === "" ? null : String(v).trim().slice(0, 128));
  const memos = [r.depositMemo, r.memo, info.depositMemo, info.memo].filter((v) => v !== undefined).map(memoOf);
  if (new Set(memos).size > 1) return fail("Swap provider's order details don't agree.");
  const expiresAt = isoOrNull(pick("expiresAt"));
  if (!expiresAt || new Date(expiresAt).getTime() <= now + XCHAIN_EXPIRY_MARGIN_MS)
    return fail("The deposit address expires too soon. Get a fresh quote.");
  const estimatedOut = toNum(r.estimatedOut);
  if (estimatedOut === null || estimatedOut <= 0) return fail("Swap provider's order is missing its estimated amount.");
  const ownerToken = typeof r.ownerToken === "string" && r.ownerToken && r.ownerToken.length <= 512 ? r.ownerToken : null;
  if (!ownerToken) return fail("Swap provider's order can't be verified.");
  if (r.from !== undefined && r.from !== XCHAIN_FROM) return fail("The order is for a different route than you chose.");
  if (r.to !== undefined && expected.to && String(r.to).toLowerCase() !== expected.to.toLowerCase()) return fail("The order is for a different route than you chose.");
  const refundEcho = pick("refundAddress");
  if (refundEcho !== undefined && expected.refundAddress && refundEcho !== expected.refundAddress) return fail("Swap provider's refund address isn't yours.");
  const ens = r.ens && typeof r.ens === "object" ? ((r.ens as Record<string, unknown>).recipient as Record<string, unknown> | undefined) : undefined;
  const recipientEchoes = [r.recipientAddress, ens && typeof ens === "object" ? ens.address : undefined].filter((v) => v !== undefined && v !== null);
  if (expected.recipientAddress && recipientEchoes.some((v) => typeof v !== "string" || !sameRecipientAddress(v.trim(), expected.recipientAddress!)))
    return fail("The order would deliver to a different address than yours.");
  return {
    ok: true,
    ownerToken,
    swap: {
      id,
      depositAddress,
      depositAmount: exact,
      depositMemo: memos[0] ?? null,
      depositNetwork: "sol",
      depositToken: "sol",
      estimatedOut,
      etaSeconds: toNum(r.etaSeconds),
      expiresAt,
    },
  };
}

export type ForwardStatusCheck = { ok: true; /** Earlier of the two expiries. */ expiresAt: string; expectedOut: number } | { ok: false; error: string };

/**
 * The one owner-token status-lite read that proves a forward order before any deposit address
 * reaches a client (audit B-M2) — the mirror of verifyTonToSolStatus. swap-lite may echo
 * neither the recipient nor the route, so without this the browser was checking SolPortal's
 * own request values against themselves. OK only for an unexpired awaiting_deposit order
 * paying the exact recipient (EVM case aside), assets sol/sol -> exactly the token id asked
 * for, the same deposit address, a refund echo that matches when one is carried, and an
 * expected_output that both matches the created order and clears the order-check floor. The
 * expiry kept is the earlier of the order's and this read's, with the full margin still on it.
 *
 * This catches provider mix-ups and substituted fields. It cannot remove custodial trust:
 * Instaswap still holds the deposit and chooses whether and what to deliver.
 */
export function verifyForwardStatus(
  args: { swap: XchainSwap; to: string; recipientAddress: string; refundAddress: string; minReceived: number },
  raw: unknown,
  now = Date.now(),
): ForwardStatusCheck {
  const fail = (error: string): ForwardStatusCheck => ({ ok: false, error: `${error} Nothing was sent.` });
  if (!raw || typeof raw !== "object") return fail("The swap order couldn't be verified.");
  const r = raw as Record<string, unknown>;
  if (r.state !== "awaiting_deposit" || r.expired !== false || r.depositSeen === true)
    return fail("The swap order isn't waiting for a deposit.");
  if (typeof r.recipient_address !== "string" || !sameRecipientAddress(r.recipient_address.trim(), args.recipientAddress))
    return fail("The order would deliver to a different address than yours.");
  if (r.deposit_address !== args.swap.depositAddress) return fail("Swap provider's deposit addresses don't agree.");
  if (r.refund_address !== undefined && r.refund_address !== null && r.refund_address !== args.refundAddress)
    return fail("Swap provider's refund address isn't yours.");
  const [toNetwork, ...toRest] = args.to.toLowerCase().split(".");
  const toToken = toRest.join(".");
  const a = r.assets && typeof r.assets === "object" ? (r.assets as Record<string, unknown>) : {};
  if (a.fromToken !== "sol" || a.fromNetwork !== "sol" || a.toToken !== toToken || a.toNetwork !== toNetwork)
    return fail("The order is for a different route than you chose.");
  if ((r.from_token !== undefined && String(r.from_token).toLowerCase() !== "sol") || (r.to_token !== undefined && String(r.to_token).toLowerCase() !== toToken))
    return fail("The order is for a different route than you chose.");
  const expectedOut = toNum(r.expected_output);
  if (expectedOut === null || expectedOut <= 0 || expectedOut < args.minReceived)
    return fail("The order would pay less than the quote you approved. Get a fresh quote.");
  if (Math.abs(expectedOut - args.swap.estimatedOut) > args.swap.estimatedOut * XCHAIN_STATUS_OUT_MATCH)
    return fail("Swap provider's figures for this order don't agree.");
  const statusExpiry = isoOrNull(r.expires_at);
  if (!statusExpiry) return fail("The swap order couldn't be verified.");
  const expiresAt = new Date(statusExpiry).getTime() < new Date(args.swap.expiresAt).getTime() ? statusExpiry : args.swap.expiresAt;
  if (new Date(expiresAt).getTime() <= now + XCHAIN_EXPIRY_MARGIN_MS)
    return fail("The deposit address expires too soon. Get a fresh quote.");
  return { ok: true, expiresAt, expectedOut };
}

/* ---------------- reverse order (ton.ton -> sol.sol) ---------------- */

/** The reverse name for XCHAIN_EXPIRY_MARGIN_MS, kept for existing callers. */
export const XCHAIN_REVERSE_EXPIRY_MARGIN_MS = XCHAIN_EXPIRY_MARGIN_MS;

/** What the client gets back for a reverse order. The ownerToken stays on the server. */
export type XchainTonSwap = {
  id: string;
  direction: "ton_to_sol";
  from: typeof TON_TO_SOL_FROM_ID;
  to: typeof TON_TO_SOL_TO_ID;
  /** Fresh friendly (EQ…/UQ…) TON deposit address, workchain 0. */
  depositAddress: string;
  /** depositAmountExact, verified equal to the approved TON amount in nanotons and normalized. */
  depositAmount: string;
  /** Always null: a non-null memo anywhere in the reply refuses the order in v1. */
  depositMemo: null;
  depositNetwork: "ton";
  depositToken: "TON";
  /** Estimated SOL delivered (the created order's own figure). */
  estimatedOut: number;
  etaSeconds: number | null;
  /** ISO expiry — the earlier of the order's and the status read's, once verified. */
  expiresAt: string;
};

export type TonSwapTrim = { ok: true; swap: XchainTonSwap; ownerToken: string } | { ok: false; error: string };

const tonTrimFail = (error: string): TonSwapTrim => ({ ok: false, error: `${error} Nothing was sent.` });

/**
 * Validates a reverse swap-lite reply, fail-closed against the shape verified on a real unfunded
 * order (50 ton.ton -> sol.sol). Stricter than trimSwap because the reply echoes neither the
 * recipient nor the route: exactly one depositInfo entry, top level and entry agreeing exactly on
 * address, network and expiry, network ton with token and symbol TON, every memo field present
 * and null (a memo we cannot attach would strand the deposit, so v1 refuses rather than sends
 * without it), a friendly workchain-0 deposit address (no raw form), depositAmountExact present
 * and EXACTLY the approved amount in nanotons (no drift allowance: the send pays that figure),
 * the refund address echoed exactly in both places, an expiry still comfortably in the future,
 * a positive estimatedOut and the ownerToken the status verification needs. Any recipient or
 * route echo that does appear must match too. The recipient itself is proven by the owner-token
 * status read (verifyTonToSolStatus) before this order reaches a client.
 */
export function trimTonSwap(
  approved: { amountTon: string; recipientAddress: string; refundAddress: string },
  raw: unknown,
  now = Date.now(),
): TonSwapTrim {
  if (!raw || typeof raw !== "object") return tonTrimFail("Swap provider sent an empty reply.");
  const r = raw as Record<string, unknown>;
  const id = typeof r.txid === "string" ? r.txid : typeof r.id === "string" ? r.id : "";
  if (!isSwapId(id)) return tonTrimFail("Swap provider didn't return a swap id.");
  const infos = Array.isArray(r.depositInfo) ? r.depositInfo : [];
  if (infos.length !== 1 || !infos[0] || typeof infos[0] !== "object")
    return tonTrimFail("Swap provider didn't return exactly one deposit address.");
  const info = infos[0] as Record<string, unknown>;
  if (typeof r.depositAddress !== "string" || r.depositAddress !== info.depositAddress)
    return tonTrimFail("Swap provider's deposit addresses don't agree.");
  if (typeof r.depositNetwork !== "string" || r.depositNetwork !== info.depositNetwork || r.depositNetwork.toLowerCase() !== "ton")
    return tonTrimFail("Swap provider asked for a deposit that isn't on TON.");
  if (typeof r.expiresAt !== "string" || r.expiresAt !== info.expiresAt)
    return tonTrimFail("Swap provider's deposit expiries don't agree.");
  if (info.depositToken !== "TON" || r.depositTokenSymbol !== "TON" || (r.depositToken !== undefined && String(r.depositToken).toUpperCase() !== "TON"))
    return tonTrimFail("Swap provider asked for a deposit that isn't native GRAM.");
  if (r.depositMemo !== null || r.memo !== null || info.depositMemo !== null || info.memo !== null)
    return tonTrimFail("Swap provider wants a deposit memo this version can't attach.");
  const deposit = validateTonAddress(r.depositAddress);
  if (!deposit.ok || deposit.bounceable === null || deposit.address.length !== 48)
    return tonTrimFail("Swap provider returned an invalid TON deposit address.");
  if (deposit.address === approved.refundAddress) return tonTrimFail("Swap provider returned your own address as the deposit address.");
  const approvedNano = decimalToNano(approved.amountTon);
  const exactNano = decimalToNano(r.depositAmountExact);
  if (approvedNano === null || exactNano === null || exactNano !== approvedNano || exactNano > XCHAIN_MAX_TON_NANO)
    return tonTrimFail("Swap provider asked for a different deposit amount than you approved.");
  if (info.depositAmountExact !== undefined && decimalToNano(info.depositAmountExact) !== approvedNano)
    return tonTrimFail("Swap provider's deposit amounts don't agree.");
  if (r.refundAddress !== approved.refundAddress || info.refundAddress !== approved.refundAddress)
    return tonTrimFail("Swap provider's refund address isn't yours.");
  if (r.recipientAddress !== undefined && r.recipientAddress !== approved.recipientAddress)
    return tonTrimFail("The order would deliver to a different address than yours.");
  if ((r.from !== undefined && r.from !== TON_TO_SOL_FROM_ID) || (r.to !== undefined && r.to !== TON_TO_SOL_TO_ID))
    return tonTrimFail("The order is for a different route than you chose.");
  const expiresAt = isoOrNull(r.expiresAt);
  if (!expiresAt || new Date(expiresAt).getTime() <= now + XCHAIN_REVERSE_EXPIRY_MARGIN_MS)
    return tonTrimFail("The deposit address expires too soon. Get a fresh quote.");
  const estimatedOut = toNum(r.estimatedOut);
  if (estimatedOut === null || estimatedOut <= 0) return tonTrimFail("Swap provider's order is missing its estimated SOL.");
  const ownerToken = typeof r.ownerToken === "string" && r.ownerToken && r.ownerToken.length <= 512 ? r.ownerToken : null;
  if (!ownerToken) return tonTrimFail("Swap provider's order can't be verified.");
  return {
    ok: true,
    ownerToken,
    swap: {
      id,
      direction: "ton_to_sol",
      from: TON_TO_SOL_FROM_ID,
      to: TON_TO_SOL_TO_ID,
      depositAddress: deposit.address,
      depositAmount: approved.amountTon,
      depositMemo: null,
      depositNetwork: "ton",
      depositToken: "TON",
      estimatedOut,
      etaSeconds: toNum(r.etaSeconds),
      expiresAt,
    },
  };
}

/** How far the status read's expected_output may sit from the created order's estimatedOut. */
export const XCHAIN_STATUS_OUT_MATCH = 0.01;

export type TonStatusCheck = { ok: true; /** Earlier of the two expiries. */ expiresAt: string; expectedOut: number } | { ok: false; error: string };

/**
 * The one owner-token status-lite read that proves a reverse order before any deposit address
 * reaches a client — swap-lite echoes neither recipient nor route, this does. OK only for an
 * unexpired awaiting_deposit order paying the exact Solana recipient, assets ton/ton -> sol/sol
 * (and the TON/SOL token echoes), the same deposit address, and an expected_output that both
 * matches the created order and clears the approved quote's floor. The expiry kept is the
 * earlier of the order's and this read's (the read's ran a few seconds later when verified),
 * and it must still have the full margin.
 */
export function verifyTonToSolStatus(
  args: { swap: XchainTonSwap; recipientAddress: string; minReceived: number },
  raw: unknown,
  now = Date.now(),
): TonStatusCheck {
  const fail = (error: string): TonStatusCheck => ({ ok: false, error: `${error} Nothing was sent.` });
  if (!raw || typeof raw !== "object") return fail("The swap order couldn't be verified.");
  const r = raw as Record<string, unknown>;
  if (r.state !== "awaiting_deposit" || r.expired !== false || r.depositSeen === true)
    return fail("The swap order isn't waiting for a deposit.");
  if (r.recipient_address !== args.recipientAddress) return fail("The order would deliver to a different address than yours.");
  if (r.deposit_address !== args.swap.depositAddress) return fail("Swap provider's deposit addresses don't agree.");
  const a = r.assets && typeof r.assets === "object" ? (r.assets as Record<string, unknown>) : {};
  if (a.fromToken !== "ton" || a.fromNetwork !== "ton" || a.toToken !== "sol" || a.toNetwork !== "sol" || r.from_token !== "TON" || r.to_token !== "SOL")
    return fail("The order is for a different route than you chose.");
  const expectedOut = toNum(r.expected_output);
  if (expectedOut === null || expectedOut <= 0 || expectedOut < args.minReceived)
    return fail("The order would pay less SOL than the quote you approved. Get a fresh quote.");
  if (Math.abs(expectedOut - args.swap.estimatedOut) > args.swap.estimatedOut * XCHAIN_STATUS_OUT_MATCH)
    return fail("Swap provider's figures for this order don't agree.");
  const statusExpiry = isoOrNull(r.expires_at);
  if (!statusExpiry) return fail("The swap order couldn't be verified.");
  const expiresAt = new Date(statusExpiry).getTime() < new Date(args.swap.expiresAt).getTime() ? statusExpiry : args.swap.expiresAt;
  if (new Date(expiresAt).getTime() <= now + XCHAIN_REVERSE_EXPIRY_MARGIN_MS)
    return fail("The deposit address expires too soon. Get a fresh quote.");
  return { ok: true, expiresAt, expectedOut };
}

export type XchainOtherSwap = {
  id: string; direction: "other_to_sol"; from: OtherToSolFromId; to: typeof TON_TO_SOL_TO_ID;
  depositAddress: string; depositAmount: string; depositMemo: null;
  depositNetwork: string; depositToken: string; estimatedOut: number; etaSeconds: number | null; expiresAt: string;
};
export type OtherSwapTrim = { ok: true; swap: XchainOtherSwap; ownerToken: string } | { ok: false; error: string };
const otherFail = (e: string): OtherSwapTrim => ({ ok: false, error: `${e} Nothing was sent.` });
export function trimOtherSwap(approved:{from:OtherToSolFromId;amount:string;recipientAddress:string;refundAddress:string}, raw:unknown, now=Date.now()): OtherSwapTrim {
  if (!raw || typeof raw !== "object") return otherFail("Swap provider sent an empty reply.");
  const r = raw as Record<string, unknown>;
  const id = typeof r.txid === "string" ? r.txid : typeof r.id === "string" ? r.id : "";
  if (!isSwapId(id)) return otherFail("Swap provider didn't return a swap id.");
  if (r.depositInfo !== undefined && (!Array.isArray(r.depositInfo) || r.depositInfo.length !== 1 || !r.depositInfo[0] || typeof r.depositInfo[0] !== "object")) return otherFail("Swap provider didn't return exactly one deposit address.");
  const info = (Array.isArray(r.depositInfo) ? r.depositInfo[0] : {}) as Record<string, unknown>;
  const pick=(k:string)=>r[k]!==undefined?r[k]:info[k];
  for (const k of ["depositAddress","depositNetwork","expiresAt","refundAddress"]) if (r[k]!==undefined&&info[k]!==undefined&&r[k]!==info[k]) return otherFail("Swap provider's order details don't agree.");
  const target=XCHAIN_TARGETS[approved.from]; const chain=target.chain;
  const depRaw=typeof pick("depositAddress")==="string"?(pick("depositAddress") as string).trim():"";
  const dep=validateXchainRecipient(chain,depRaw);
  if(!dep.ok) return otherFail(`Swap provider returned an invalid ${target.symbol} deposit address.`);
  if(sameRecipientAddress(dep.address,approved.refundAddress)) return otherFail("Swap provider returned your own address as the deposit address.");
  const [net,token]=approved.from.split(".");
  for(const v of [r.depositNetwork,info.depositNetwork]) if(v!==undefined&&(typeof v!=="string"||v.toLowerCase()!==net)) return otherFail("Swap provider asked for a deposit on the wrong network.");
  for(const v of [r.depositToken,info.depositToken,r.depositTokenSymbol]) if(v!==undefined&&(typeof v!=="string"||v.toLowerCase()!==token)) return otherFail("Swap provider asked for a different deposit coin.");
  if(r.depositMemo===undefined&&info.depositMemo===undefined) return otherFail("Swap provider's order is missing details we need to check it.");
  const memos=[r.depositMemo,r.memo,info.depositMemo,info.memo].filter(v=>v!==undefined);
  if(memos.some(v=>v!==null&&String(v).trim()!=="")) return otherFail("Swap provider wants a deposit memo this version can't attach.");
  const exact=parseXchainOtherAmount(pick("depositAmountExact"),approved.from);
  if(!exact||decimalToScaled18(exact)!==decimalToScaled18(approved.amount)) return otherFail("Swap provider asked for a different deposit amount than you approved.");
  if(info.depositAmountExact!==undefined&&parseXchainOtherAmount(info.depositAmountExact,approved.from)!==exact) return otherFail("Swap provider's deposit amounts don't agree.");
  const refundEcho=pick("refundAddress");
  if(refundEcho!==undefined&&(typeof refundEcho!=="string"||!sameRecipientAddress(refundEcho.trim(),approved.refundAddress))) return otherFail("Swap provider's refund address isn't yours.");
  if(r.recipientAddress!==undefined&&r.recipientAddress!==approved.recipientAddress) return otherFail("The order would deliver to a different address than yours.");
  if((r.from!==undefined&&String(r.from).toLowerCase()!==approved.from)||(r.to!==undefined&&String(r.to).toLowerCase()!==TON_TO_SOL_TO_ID)) return otherFail("The order is for a different route than you chose.");
  const expiresAt=isoOrNull(pick("expiresAt"));
  if(!expiresAt||new Date(expiresAt).getTime()<=now+XCHAIN_EXPIRY_MARGIN_MS) return otherFail("The deposit address expires too soon. Get a fresh quote.");
  const estimatedOut=toNum(r.estimatedOut);
  if(estimatedOut===null||estimatedOut<=0||estimatedOut>XCHAIN_MAX_SOL+1e-9) return otherFail("Swap provider's order is missing its estimated SOL or is over the beta limit.");
  const ownerToken=typeof r.ownerToken==="string"&&r.ownerToken&&r.ownerToken.length<=512?r.ownerToken:null;
  if(!ownerToken) return otherFail("Swap provider's order can't be verified.");
  return {ok:true,ownerToken,swap:{id,direction:"other_to_sol",from:approved.from,to:TON_TO_SOL_TO_ID,depositAddress:dep.address,depositAmount:exact,depositMemo:null,depositNetwork:net!,depositToken:target.symbol,estimatedOut,etaSeconds:toNum(r.etaSeconds),expiresAt}};
}
export function verifyOtherToSolStatus(args:{swap:XchainOtherSwap;recipientAddress:string;refundAddress:string;minReceived:number},raw:unknown,now=Date.now()): TonStatusCheck {
  const fail=(e:string):TonStatusCheck=>({ok:false,error:`${e} Nothing was sent.`});
  if(!raw||typeof raw!=="object") return fail("The swap order couldn't be verified.");
  const r=raw as Record<string,unknown>;
  if(r.state!=="awaiting_deposit"||r.expired!==false||r.depositSeen===true) return fail("The swap order isn't waiting for a deposit.");
  if(r.recipient_address!==args.recipientAddress) return fail("The order would deliver to a different address than yours.");
  if(typeof r.deposit_address!=="string"||!sameRecipientAddress(r.deposit_address.trim(),args.swap.depositAddress)) return fail("Swap provider's deposit addresses don't agree.");
  if(r.refund_address!==undefined&&r.refund_address!==null&&(typeof r.refund_address!=="string"||!sameRecipientAddress(r.refund_address.trim(),args.refundAddress))) return fail("Swap provider's refund address isn't yours.");
  const [net,token]=args.swap.from.split(".");
  const a=r.assets&&typeof r.assets==="object"?(r.assets as Record<string,unknown>):{};
  if(a.fromToken!==token||a.fromNetwork!==net||a.toToken!=="sol"||a.toNetwork!=="sol") return fail("The order is for a different route than you chose.");
  if(r.from_token!==undefined&&String(r.from_token).toLowerCase()!==token) return fail("The order is for a different route than you chose.");
  if(r.to_token!==undefined&&String(r.to_token).toLowerCase()!=="sol") return fail("The order is for a different route than you chose.");
  const expectedOut=toNum(r.expected_output);
  if(expectedOut===null||expectedOut<=0||expectedOut<args.minReceived||expectedOut>XCHAIN_MAX_SOL+1e-9) return fail("The order would pay less SOL than the quote you approved. Get a fresh quote.");
  if(Math.abs(expectedOut-args.swap.estimatedOut)>args.swap.estimatedOut*XCHAIN_STATUS_OUT_MATCH) return fail("Swap provider's figures for this order don't agree.");
  const statusExpiry=isoOrNull(r.expires_at); if(!statusExpiry) return fail("The swap order couldn't be verified.");
  const expiresAt=new Date(statusExpiry).getTime()<new Date(args.swap.expiresAt).getTime()?statusExpiry:args.swap.expiresAt;
  if(new Date(expiresAt).getTime()<=now+XCHAIN_EXPIRY_MARGIN_MS) return fail("The deposit address expires too soon. Get a fresh quote.");
  return {ok:true,expiresAt,expectedOut};
}

export function isSwapId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(id);
}

/** Lifecycle: awaiting_deposit -> (deposit_detected) -> swapping -> complete, or failed / refund. */
export const XCHAIN_STEPS = ["awaiting_deposit", "deposit_detected", "swapping", "complete"] as const;
export type XchainState = (typeof XCHAIN_STEPS)[number] | "failed" | "refund" | "expired" | "unknown";

export function normalizeState(raw: unknown, expired?: unknown): XchainState {
  const s = typeof raw === "string" ? raw.toLowerCase() : "";
  if ((XCHAIN_STEPS as readonly string[]).includes(s)) return s as XchainState;
  if (s === "completed" || s === "success") return "complete";
  if (s === "refund" || s === "refunded") return "refund";
  // Docs: failed means either the address expired unfunded, or a deposit was seen and is being refunded.
  if (s === "failed") return expired === true ? "expired" : "failed";
  if (s === "expired" || expired === true) return "expired";
  return "unknown";
}

export function isFinalState(s: XchainState): boolean {
  return s === "complete" || s === "failed" || s === "refund" || s === "expired";
}

/**
 * Forward-only ledger rule: a replayed webhook or stale poll can never move a swap
 * backward. Rank awaiting_deposit < deposit_detected < swapping; complete/refund/
 * expired are sticky (no exit, no final-to-different-final); failed may still go to
 * refund/expired (docs: failed = expired unfunded OR deposit being refunded).
 * Same-state is idempotent. Unknown is never a transition target.
 */
export function canTransitionState(from: XchainState, to: XchainState): boolean {
  if (to === "unknown") return false;
  if (from === to) return true;
  if (from === "unknown") return true;
  if (from === "failed") return to === "refund" || to === "expired";
  if (from === "complete" || from === "refund" || from === "expired") return false;
  if (to === "complete" || to === "failed" || to === "refund" || to === "expired") return true;
  const rank = (x: XchainState) => (XCHAIN_STEPS as readonly string[]).indexOf(x);
  return rank(to) > rank(from);
}

export type XchainStatus = {
  id: string;
  state: XchainState;
  depositSeen: boolean;
  expectedOut: number | null;
  actualOut: number | null;
  expiresAt: string | null;
  depositTxUrl: string | null;
  payoutTxUrl: string | null;
};

function httpsUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Status-lite reply, trimmed. Addresses are dropped (the client already knows its own). */
export function trimStatus(id: string, raw: unknown): XchainStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  return {
    id,
    state: normalizeState(r.state ?? r.status, r.expired),
    depositSeen: r.depositSeen === true,
    expectedOut: toNum(r.expected_output ?? r.estimatedOut),
    actualOut: toNum(r.actual_output ?? r.actualOut),
    expiresAt: isoOrNull(r.expiresAt) ?? (typeof r.expires_at === "string" ? r.expires_at.slice(0, 64) : null),
    depositTxUrl: httpsUrl(r.depositExplorerUrl),
    payoutTxUrl: httpsUrl(r.withdrawExplorerUrl),
  };
}

/** Instaswap's reason when a route is momentarily overloaded ("Route is temporarily busy. Please try again in a few seconds."). */
export const ROUTE_BUSY_REASON = "route_busy_upstream";

/**
 * Pure rule: is this failed Instaswap answer a short-lived "busy" that is worth asking again in a few seconds?
 * True for reason route_busy_upstream, and for 429/503 unless Instaswap asks us to wait longer than 5 s
 * (then a quick retry would only burn budget). Bad amounts, minimums and bad addresses are never busy.
 */
export function isBusyUpstream(status: number, raw: unknown, retryAfter?: string | null): boolean {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (r.reason === ROUTE_BUSY_REASON) return true;
  if (status !== 429 && status !== 503) return false;
  const wait = retryAfter && /^\d{1,5}$/.test(retryAfter) ? Number(retryAfter) : 0;
  return wait <= 5;
}

/**
 * Pure rule for the browser: retry a failed /api/xchain/quote quietly? Only for Instaswap's busy answer
 * (passed through as reason route_busy_upstream) or a bare upstream 503. Never for SolPortal's own
 * rate limit (reason rate_limited, or a 429 with no reason), not_configured, or real errors such as a
 * bad address, an amount under the minimum or over the cap.
 */
export function isRetryableQuoteError(status: number, reason: string | null): boolean {
  if (reason === ROUTE_BUSY_REASON) return true;
  return status === 503 && reason === null;
}

/** Upstream error text, short and plain. */
export function upstreamError(raw: unknown, fallback: string): { error: string; reason: string | null } {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const msg = typeof r.error === "string" ? r.error : typeof r.message === "string" ? r.message : fallback;
  const reason = typeof r.reason === "string" ? r.reason.slice(0, 64) : null;
  return { error: msg.replace(/[\r\n]+/g, " ").slice(0, 200), reason };
}

/** A quote refused because of the amount itself, in SolPortal's own words. minAmountSol only when Instaswap supplied it. */
export type XchainAmountFailure = { error: string; reason: "minimum" | "no_route"; minAmountSol: number | null; minAmountUsd: number | null };

const MINIMUM_REASON = /(below|under)[_-]?(the[_-]?)?min|(^|[_-])minimum([_-]|$)|min(imum)?[_-]?(amount|deposit|swap)|amount[_-]?too[_-]?(small|low)|(^|[_-])too[_-]?small([_-]|$)|insufficient[_-]?amount/;
const MINIMUM_MESSAGE = /\b(below|under|less than)\b[^.]{0,30}\bmin(imum)?\b|\bminimum\b[^.]{0,30}\b(amount|deposit|swap|is)\b|\bamount\b[^.]{0,20}\btoo (small|low)\b|\btoo small\b/i;
const NO_ROUTE_REASON = /(^|[_-])no[_-]?routes?([_-]|$)|route[_-]?not[_-]?found|no[_-]?available[_-]?routes?/;
const NO_ROUTE_MESSAGE = /\bno (available )?routes?\b|\broute (not found|unavailable)\b/i;

/**
 * Pure rule: is this failed quote-lite answer about the amount — under the route minimum, or no route for
 * it — rather than the connection or Instaswap itself? Instaswap doesn't publish its error shape, so only
 * evidence in THIS answer counts, and only on an answer that can carry a refusal (a 200 with no usable
 * estimate, or 400/404/409/422):
 *   - minMaxInfo.minimum above the amount asked (the same metadata a usable quote carries), or
 *   - an explicit minimum / too-small / no-route reason code or message.
 * Everything else returns null and keeps its own error: status 0 (our call never landed), 429, the busy
 * route, 5xx, and refusals about something else (a disabled pair, a bad address) are never relabelled.
 * No extra quote is made to go looking for a minimum: when Instaswap names the problem but not the figure,
 * the copy says so without inventing one (the sheet also remembers the minimum from its last usable quote
 * on the route). A supplied minimum at or under the amount contradicts the refusal, so it is not shown.
 */
export function classifyXchainQuoteFailure(amountSol: string, status: number, raw: unknown): XchainAmountFailure | null {
  const f = classifyDepositQuoteFailure(amountSol, status, raw, { symbol: "SOL", cap: XCHAIN_MAX_SOL, noRoute: "No route for this amount right now. Try a larger amount or another coin." });
  return f ? { error: f.error, reason: f.reason, minAmountSol: f.minimum, minAmountUsd: f.minAmountUsd } : null;
}

/** The reverse route's amount failure: the minimum is TON, and is named so. */
export type XchainTonAmountFailure = { error: string; reason: "minimum" | "no_route"; minAmountTon: number | null; minAmountUsd: number | null };

/** classifyXchainQuoteFailure for ton.ton -> sol.sol: same evidence rules, TON figures and the 75 GRAM cap. */
export function classifyTonQuoteFailure(amountTon: string, status: number, raw: unknown): XchainTonAmountFailure | null {
  const f = classifyDepositQuoteFailure(amountTon, status, raw, { symbol: "GRAM", cap: XCHAIN_MAX_TON, noRoute: "No route for this amount right now. Try a larger amount." });
  return f ? { error: f.error, reason: f.reason, minAmountTon: f.minimum, minAmountUsd: f.minAmountUsd } : null;
}

export type XchainOtherAmountFailure={error:string;reason:"minimum"|"no_route";minAmount:number|null;minAmountUsd:number|null};
export function classifyOtherQuoteFailure(from:OtherToSolFromId,amount:string,status:number,raw:unknown):XchainOtherAmountFailure|null{
 const sym=XCHAIN_TARGETS[from].symbol;
 const f=classifyDepositQuoteFailure(amount,status,raw,{symbol:sym,cap:Number.MAX_SAFE_INTEGER,noRoute:"No route for this amount right now. Try a larger amount."});
 return f?{error:f.error,reason:f.reason,minAmount:f.minimum,minAmountUsd:f.minAmountUsd}:null;
}
function classifyDepositQuoteFailure(
  amount: string,
  status: number,
  raw: unknown,
  coin: { symbol: string; cap: number; noRoute: string },
): { error: string; reason: "minimum" | "no_route"; minimum: number | null; minAmountUsd: number | null } | null {
  if (!(status >= 200 && status < 300) && status !== 400 && status !== 404 && status !== 409 && status !== 422) return null;
  const { error, reason } = upstreamError(raw, "");
  if (reason === ROUTE_BUSY_REASON) return null;
  const code = (reason ?? "").toLowerCase();
  const supplied = depositMinimum(raw);
  const minimum = supplied && Number(amount) < supplied.minimum ? supplied : null;
  const fields = { minimum: minimum?.minimum ?? null, minAmountUsd: minimum?.minAmountUsd ?? null };
  const minimumLine = minimum
    ? `Minimum for this route is about ${formatXchainMinimum(minimum.minimum)} ${coin.symbol}${minimum.minimum > coin.cap ? `, over SolPortal's ${coin.cap} ${coin.symbol} beta limit, so this route can't be used right now` : ""}.`
    : null;
  if (minimum || MINIMUM_REASON.test(code) || MINIMUM_MESSAGE.test(error)) {
    // A minimum above the ask explains a no-route answer too, so it wins over the no-route wording.
    return { error: `That amount is too small for this route. ${minimumLine ?? "Try a larger amount."}`, reason: "minimum", ...fields };
  }
  if (NO_ROUTE_REASON.test(code) || NO_ROUTE_MESSAGE.test(error)) {
    return { error: coin.noRoute, reason: "no_route", ...fields };
  }
  return null;
}

/* ---------------- partner ledger ---------------- */

/** One created swap as logged server-side. No wallet addresses. */
export type SwapRecord = {
  id: string;
  ref: string | null;
  amountSol: number;
  depositUsd: number | null;
  feeUsd: number | null;
  affiliateUsd: number | null;
  /** The ref's Sub-Partner Fee line from the quote (USD). What the partner earns. */
  subFeeUsd?: number | null;
  estimatedOut: number | null;
  createdAt: number;
  state: XchainState;
  updatedAt: number;
  /** Instaswap ownerToken (server-only; needed for status reads). Never sent to the browser. */
  ownerToken?: string | null;
  /** SHA-256 of the client-held status token (L35); the token itself is returned once at creation. Legacy records have none. */
  statusTokenHash?: string | null;
  /** Instaswap sub-affiliate token the swap was created under (server-only). */
  subAffiliateId?: string | null;
  /** Where the latest state came from. */
  stateSource?: "poll" | "webhook";
  /** Instaswap target token id (see xchain-targets.ts). Older records have none: ton.gram. */
  to?: string;
  /** Which way it ran. Older records have none: the legacy sol_to_other route. */
  direction?: XchainDirection;
  /** Instaswap source token id. Older records have none: sol.sol. */
  from?: string;
  /**
   * Reverse deposit in TON. A reverse record keeps amountSol 0 — the field older records and
   * parseRecord require — so no summary can ever count TON as SOL volume.
   */
  amountTon?: number | null;
  amountDeposit?: number | null;
};

/** "2026-12" in UTC. */
export function monthKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 7);
}

export function isMonthKey(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
}

export type RefTotals = {
  ref: string;
  swaps: number;
  volumeSol: number;
  completedSwaps: number;
  completedVolumeSol: number;
  /** Reverse deposits in TON, created and completed. Never folded into the SOL figures. */
  volumeTon: number;
  completedVolumeTon: number;
  /** USD value of completed deposits (quote at creation). */
  completedVolumeUsd: number;
  /** SolPortal's affiliate fee (USD, from the quote at creation) on completed swaps. */
  affiliateUsd: number;
  /** PARTNER_SHARE of affiliateUsd. 0 for swaps without a ref. Only relevant if SolPortal shares its own fee. */
  partnerShareUsd: number;
  /** The ref's own Sub-Partner Fee (USD) on completed swaps: what a game/channel partner earns. */
  subFeeUsd: number;
  /** Completed swaps whose quote carried no affiliate fee line. */
  unpricedCompleted: number;
};

export const NO_REF = "(none)";

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

const EMPTY = (ref: string): RefTotals => ({
  ref,
  swaps: 0,
  volumeSol: 0,
  completedSwaps: 0,
  completedVolumeSol: 0,
  volumeTon: 0,
  completedVolumeTon: 0,
  completedVolumeUsd: 0,
  affiliateUsd: 0,
  partnerShareUsd: 0,
  subFeeUsd: 0,
  unpricedCompleted: 0,
});

/** Per-ref totals for one month. Only completed swaps count toward volume USD and earnings. */
export function summarizeMonth(records: SwapRecord[]): { refs: RefTotals[]; totals: Omit<RefTotals, "ref"> } {
  const by = new Map<string, RefTotals>();
  for (const r of records) {
    const ref = r.ref ?? NO_REF;
    const t = by.get(ref) ?? EMPTY(ref);
    t.swaps += 1;
    // Direction decides the coin, not whichever field happens to be filled: a reverse
    // record's amountSol is 0 by construction, and is ignored here even if it weren't.
    const reverse = r.direction === "ton_to_sol";
    if (reverse) t.volumeTon += r.amountTon ?? 0;
    else t.volumeSol += r.amountSol;
    if (r.state === "complete") {
      t.completedSwaps += 1;
      if (reverse) t.completedVolumeTon += r.amountTon ?? 0;
      else t.completedVolumeSol += r.amountSol;
      t.completedVolumeUsd += r.depositUsd ?? 0;
      t.subFeeUsd += r.subFeeUsd ?? 0;
      if (r.affiliateUsd === null) t.unpricedCompleted += 1;
      else t.affiliateUsd += r.affiliateUsd;
    }
    by.set(ref, t);
  }
  const refs = [...by.values()]
    .map((t) => ({
      ...t,
      volumeSol: round(t.volumeSol, 9),
      completedVolumeSol: round(t.completedVolumeSol, 9),
      volumeTon: round(t.volumeTon, 9),
      completedVolumeTon: round(t.completedVolumeTon, 9),
      completedVolumeUsd: round(t.completedVolumeUsd, 2),
      affiliateUsd: round(t.affiliateUsd, 4),
      partnerShareUsd: t.ref === NO_REF ? 0 : round(t.affiliateUsd * PARTNER_SHARE, 4),
      subFeeUsd: round(t.subFeeUsd, 4),
    }))
    .sort((a, b) => b.completedVolumeUsd - a.completedVolumeUsd || a.ref.localeCompare(b.ref));
  const { ref: _ref, ...zero } = EMPTY("");
  void _ref;
  const totals = refs.reduce(
    (s, t) => ({
      swaps: s.swaps + t.swaps,
      volumeSol: round(s.volumeSol + t.volumeSol, 9),
      completedSwaps: s.completedSwaps + t.completedSwaps,
      completedVolumeSol: round(s.completedVolumeSol + t.completedVolumeSol, 9),
      volumeTon: round(s.volumeTon + t.volumeTon, 9),
      completedVolumeTon: round(s.completedVolumeTon + t.completedVolumeTon, 9),
      completedVolumeUsd: round(s.completedVolumeUsd + t.completedVolumeUsd, 2),
      affiliateUsd: round(s.affiliateUsd + t.affiliateUsd, 4),
      partnerShareUsd: round(s.partnerShareUsd + t.partnerShareUsd, 4),
      subFeeUsd: round(s.subFeeUsd + t.subFeeUsd, 4),
      unpricedCompleted: s.unpricedCompleted + t.unpricedCompleted,
    }),
    zero,
  );
  return { refs, totals };
}

/** The UTC month before `month` ("2026-01" -> "2025-12"). */
export function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}
