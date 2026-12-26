// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solomon Pass Tier 1 earn verifier (Phase 2 PR2 — pure, server-ready, NOT wired).
 *
 * Proves, from a jsonParsed getTransaction result alone, that a wallet earned
 * Tier 1 with a real reclaim or swap. Nothing here mints, sells, touches env
 * or Redis, or runs on mainnet: a future server route (separate Joe go) must
 *   1. take an opt-in claim tap + wallet-signed intent (earnClaimMessage),
 *   2. fetch the tx with commitment "finalized" (maxSupportedTransactionVersion 0)
 *      and pass finalized: true only for that fetch,
 *   3. run verifyEarnTx, then atomically consume BOTH consumption keys
 *      (signature + wallet) in a durable store before any mint is queued.
 * Devnet is the Phase 2 proving ground; the network is an explicit argument
 * so a devnet tx can never be read as mainnet proof or the reverse.
 *
 * Floors (mailbox 2026-12-25, anti dust-farming — mint cost is Joe-paid):
 * reclaim net >= 0.0015 SOL to the wallet OR >= 2 real closes; swap >= 0.05
 * SOL of value on a SOL/USDC/USDT side only. Dummy accounts (created in the
 * same tx, or holding nothing before it) never count.
 *
 * Farming fix (security review 2026-12-25, High): a zero-fee reclaim used to
 * earn, so sybil badges were nearly free (rent returns on close). Earn now
 * requires the real SolPortal fee leg, exactly as the product charges it:
 * reclaim = one transfer to the pinned fee wallet of exactly 2% of gross
 * (mainnet-incinerator reclaimFee, rounded down) and at least 30_000
 * lamports; swap = Jupiter platformFeeBps exactly 85 (jupiter.ts
 * PLATFORM_FEE_BPS) with the pinned fee account in the remaining-accounts
 * region AND its token-balance delta proving the fee actually arrived
 * (route_v2 has no named platform_fee_account slot, so listing alone is a
 * dummy). Companion instructions are allowlisted (swap-verify.ts mirror), so
 * a same-tx transfer cannot fake the fee receipt. If product fees are ever
 * switched off, earn fails closed by design — no fee, no badge.
 */

// Pinned ids — cross-checked against mainnet-incinerator.ts, mainnet-swap.ts,
// claim-link.ts (USDC_MINTS) and swap-verify.ts (Jupiter) on main eccd89c.
export const EARN_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const EARN_TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const EARN_JUPITER_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
/** Incinerator/swap fee wallet (fee-wallet.ts DEFAULT_FEE_WALLET). */
export const EARN_FEE_WALLET = "GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c";

export const EARN_RECLAIM_MIN_NET_LAMPORTS = 1_500_000n; // 0.0015 SOL
export const EARN_RECLAIM_MIN_CLOSES = 2;
export const EARN_SWAP_MIN_SOL_LAMPORTS = 50_000_000n; // 0.05 SOL
/** Incinerator fee the verifier requires on the fee leg: exactly 2% of gross. */
export const EARN_RECLAIM_FEE_BPS = 200n;
/** Minimum reclaim fee leg: 2% of the 0.0015 SOL earn floor. Below this a badge is too cheap to farm. */
export const EARN_RECLAIM_MIN_FEE_LAMPORTS = 30_000n;
/** SolPortal swap platform fee (jupiter.ts PLATFORM_FEE_BPS). Dust bps never earn. */
export const EARN_SWAP_FEE_BPS = 85;

export type EarnNetwork = "devnet" | "mainnet";
export type EarnKind = "reclaim" | "swap";

/** Treasury-side mints per network. No devnet USDT is pinned, so none counts there. */
const TREASURY: Record<EarnNetwork, Readonly<Record<string, "SOL" | "USDC" | "USDT">>> = {
  devnet: {
    So11111111111111111111111111111111111111112: "SOL",
    "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU": "USDC", // Circle devnet USDC (claim-link.ts)
  },
  mainnet: {
    So11111111111111111111111111111111111111112: "SOL",
    EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
    Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
  },
};

/** Fee-mint priority, mirroring mainnet-swap pickFeeMint: wSOL, then USDC, then USDT. */
const TREASURY_ORDER: Record<EarnNetwork, readonly string[]> = {
  devnet: ["So11111111111111111111111111111111111111112", "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"],
  mainnet: [
    "So11111111111111111111111111111111111111112",
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  ],
};

export type EarnClaim = { wallet: string; signature: string; kind: EarnKind };

export type EarnVerifyOptions = {
  /** True only when the caller fetched this exact tx at finalized commitment. */
  finalized: boolean;
  network: EarnNetwork;
  now?: number;
  /** Season-start bound (unix seconds): earn txs older than this never count. */
  minBlockTime?: number;
  /**
   * Server-computed associated token accounts of the pinned fee wallet for the
   * treasury mints (spl-lite getAssociatedTokenAddressSync). A swap must pay
   * its platform fee into one of these; empty/missing fails closed.
   */
  pinnedFeeAccounts?: readonly string[];
  /** Micro-USD per 1 SOL from the server's price source; required to value a stable side. */
  solUsdPriceMicro?: bigint;
};

export type EarnRecord = {
  wallet: string;
  signature: string;
  kind: EarnKind;
  network: EarnNetwork;
  slot: number;
  blockTime: number;
  closeCount: number;
  grossLamports: string;
  feeLegLamports: string;
  netLamports: string;
  swapSide: "SOL" | "USDC" | "USDT" | null;
  swapRawAmount: string | null;
  /** Swap fee actually received by the pinned fee account, raw units of swapFeeMint. */
  swapFeeRawAmount: string | null;
  swapFeeMint: string | null;
};

export type EarnVerifyResult =
  | { ok: true; record: EarnRecord }
  | { ok: false; reason: "malformed" | "not_finalized" | "tx_failed" | "not_signer_bound" | "below_floor" | "unproven" };

const no = (reason: Extract<EarnVerifyResult, { ok: false }>["reason"]): EarnVerifyResult => ({ ok: false, reason });

/* ---------------- base58 (zero-dep; lengths are the check) ---------------- */
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58DecodeBytes(value: unknown): Uint8Array | null {
  if (typeof value !== "string" || !value.length || value.length > 128) return null;
  let n = 0n;
  for (const c of value) {
    const i = B58.indexOf(c);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  let leading = 0;
  while (leading < value.length && value[leading] === "1") leading++;
  const body: number[] = [];
  while (n > 0n) { body.unshift(Number(n & 0xffn)); n >>= 8n; }
  return new Uint8Array([...Array(leading).fill(0), ...body]);
}
const isAddress = (v: unknown): v is string => base58DecodeBytes(v)?.length === 32;
const isSignature = (v: unknown): v is string => base58DecodeBytes(v)?.length === 64;

/* ---------------- rpc shape helpers ---------------- */
type Rec = Record<string, unknown>;
const asRec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

type ParsedTx = {
  slot: number;
  blockTime: number;
  fee: number;
  keys: string[];
  pre: number[];
  post: number[];
  preToken: Rec[];
  postToken: Rec[];
  ixs: Rec[];
};

/** Common gate: finalized, succeeded, signature-bound, sole signer = claiming wallet. */
function parseCommon(rpcResult: unknown, claim: EarnClaim, opts: EarnVerifyOptions): ParsedTx | EarnVerifyResult {
  if (!isAddress(claim?.wallet) || !isSignature(claim?.signature)) return no("malformed");
  if (claim.kind !== "reclaim" && claim.kind !== "swap") return no("malformed");
  if (opts?.finalized !== true) return no("not_finalized");
  if (opts.network !== "devnet" && opts.network !== "mainnet") return no("malformed");
  const result = asRec(rpcResult);
  const meta = asRec(result?.meta);
  const tx = asRec(result?.transaction);
  const message = asRec(tx?.message);
  if (!result || !meta || !tx || !message) return no("malformed");
  if (meta.err !== null) return no("tx_failed");
  if (asArr(tx.signatures)[0] !== claim.signature) return no("not_signer_bound");
  const { slot, blockTime } = result;
  if (!isNonNegInt(slot) || slot === 0 || !isNonNegInt(blockTime) || blockTime === 0) return no("malformed");
  if (blockTime * 1000 > (opts.now ?? Date.now()) + 3_600_000) return no("malformed");
  if (opts.minBlockTime !== undefined && (!isNonNegInt(opts.minBlockTime) || blockTime < opts.minBlockTime)) return no("unproven");
  if (!isNonNegInt(meta.fee)) return no("malformed");

  const rawKeys = asArr(message.accountKeys);
  const keys: string[] = [];
  const signers: string[] = [];
  for (const k of rawKeys) {
    const rec = asRec(k);
    if (!rec || !isAddress(rec.pubkey)) return no("malformed"); // jsonParsed object form required
    keys.push(rec.pubkey);
    if (rec.signer === true) signers.push(rec.pubkey);
  }
  if (!keys.length || keys.length > 64 || new Set(keys).size !== keys.length) return no("malformed");
  // Signer-bound: the claiming wallet is the fee payer and the only signer, so
  // nobody else funded or co-signed the earn transaction.
  if (keys[0] !== claim.wallet || signers.length !== 1 || signers[0] !== claim.wallet) return no("not_signer_bound");

  const pre = asArr(meta.preBalances);
  const post = asArr(meta.postBalances);
  if (pre.length !== keys.length || post.length !== keys.length) return no("malformed");
  if (!pre.every(isNonNegInt) || !post.every(isNonNegInt)) return no("malformed");
  const ixs = asArr(message.instructions).map(asRec);
  if (!ixs.length || ixs.length > 32 || ixs.some((i) => i === null)) return no("malformed");
  const preToken = asArr(meta.preTokenBalances).map(asRec);
  const postToken = asArr(meta.postTokenBalances).map(asRec);
  if (preToken.some((t) => t === null) || postToken.some((t) => t === null)) return no("malformed");
  return {
    slot, blockTime, fee: meta.fee, keys, pre: pre as number[], post: post as number[],
    preToken: preToken as Rec[], postToken: postToken as Rec[], ixs: ixs as Rec[],
  };
}

const parsedInfo = (ix: Rec): { type: string; info: Rec } | null => {
  const parsed = asRec(ix.parsed);
  const info = asRec(parsed?.info);
  return parsed && info && typeof parsed.type === "string" ? { type: parsed.type, info } : null;
};

/* ---------------- reclaim ---------------- */
function verifyReclaim(p: ParsedTx, claim: EarnClaim, opts: EarnVerifyOptions): EarnVerifyResult {
  const walletIdx = 0;
  const createdHere = new Set<string>();
  const closes: string[] = [];
  let feeLeg = 0n;
  let feeLegCount = 0;

  for (const ix of p.ixs) {
    const programId = ix.programId;
    if (programId === COMPUTE_BUDGET_PROGRAM) {
      const cb = parsedInfo(ix);
      if (!cb || (cb.type !== "setComputeUnitLimit" && cb.type !== "setComputeUnitPrice")) return no("unproven");
      continue;
    }
    const parsed = parsedInfo(ix);
    if (!parsed) return no("unproven");
    const { type, info } = parsed;
    if (programId === ATA_PROGRAM && (type === "create" || type === "createIdempotent")) {
      if (info.wallet !== claim.wallet || info.source !== claim.wallet) return no("unproven");
      if (typeof info.account === "string") createdHere.add(info.account);
      continue;
    }
    if (programId === SYSTEM_PROGRAM) {
      if (type === "createAccount" && typeof info.newAccount === "string") { createdHere.add(info.newAccount); continue; }
      // The only system transfer allowed is the Incinerator fee leg to the pinned wallet.
      if (type !== "transfer" || info.source !== claim.wallet || info.destination !== EARN_FEE_WALLET) return no("unproven");
      if (!isNonNegInt(info.lamports) || info.lamports === 0) return no("unproven");
      feeLegCount += 1;
      feeLeg += BigInt(info.lamports);
      continue;
    }
    if (programId !== EARN_TOKEN_PROGRAM && programId !== EARN_TOKEN_2022_PROGRAM) return no("unproven");
    if (type === "initializeAccount" || type === "initializeAccount2" || type === "initializeAccount3") {
      if (typeof info.account === "string") createdHere.add(info.account);
      continue;
    }
    if (type === "burn" || type === "burnChecked") {
      if (info.authority !== claim.wallet) return no("unproven");
      continue;
    }
    if (type !== "closeAccount") return no("unproven");
    // Every close in the tx must be the wallet closing its own account to itself.
    if (info.owner !== claim.wallet || info.destination !== claim.wallet || !isAddress(info.account)) return no("unproven");
    if (info.account === claim.wallet || closes.includes(info.account)) return no("unproven");
    closes.push(info.account);
  }
  if (!closes.length) return no("unproven");

  let gross = 0n;
  for (const account of closes) {
    const idx = p.keys.indexOf(account);
    if (idx < 0) return no("unproven");
    // Dummy exclusion: an account created in this tx, or holding nothing
    // before it, was manufactured to farm the earn — the whole tx is refused.
    if (createdHere.has(account) || p.pre[idx] === 0) return no("unproven");
    if (p.post[idx] !== 0) return no("unproven");
    gross += BigInt(p.pre[idx]);
  }
  // The fee leg is the anti-farming cost: exactly one transfer, exactly the
  // Incinerator's 2% of gross (rounded down), never below the minimum floor,
  // and the pinned fee wallet's own balance must rise by exactly that leg.
  const expectedFee = (gross * EARN_RECLAIM_FEE_BPS) / 10_000n;
  if (feeLegCount !== 1 || feeLeg !== expectedFee || feeLeg < EARN_RECLAIM_MIN_FEE_LAMPORTS) return no("unproven");
  const feeIdx = p.keys.indexOf(EARN_FEE_WALLET);
  if (feeIdx < 0 || BigInt(p.post[feeIdx]) - BigInt(p.pre[feeIdx]) !== feeLeg) return no("unproven");

  // Net lamports to the wallet, reconciled against the actual balance delta:
  // any hidden outflow or inflow breaks the equation and fails closed.
  const net = gross - feeLeg - BigInt(p.fee);
  const delta = BigInt(p.post[walletIdx]) - BigInt(p.pre[walletIdx]);
  if (delta !== net) return no("unproven");
  if (net <= 0n) return no("below_floor");
  if (net < EARN_RECLAIM_MIN_NET_LAMPORTS && closes.length < EARN_RECLAIM_MIN_CLOSES) return no("below_floor");

  return {
    ok: true,
    record: {
      wallet: claim.wallet, signature: claim.signature, kind: "reclaim", network: opts.network,
      slot: p.slot, blockTime: p.blockTime, closeCount: closes.length,
      grossLamports: gross.toString(), feeLegLamports: feeLeg.toString(), netLamports: net.toString(),
      swapSide: null, swapRawAmount: null, swapFeeRawAmount: null, swapFeeMint: null,
    },
  };
}

/* ---------------- swap ---------------- */
// Jupiter route_v2 / shared_accounts_route_v2 layout (swap-verify.ts + Jupiter
// IDL). V1 and ExactOut are refused: SolPortal only builds ExactIn route_v2.
// Neither v2 layout has a named platform_fee_account slot — the fee account
// rides in the remaining accounts — so the verifier pins it to that region
// (never a fixed slot, where listing it would be a dummy) and requires its
// token-balance delta to prove the 85bps fee actually arrived.
const JUPITER_DISCRIMINATORS: Record<string, {
  at: number; authority: number; source: number; sourceMint: number; destMint: number; fixedCount: number;
}> = {
  bb64facc31c4af14: { at: 8, authority: 0, source: 1, sourceMint: 3, destMint: 4, fixedCount: 10 },
  d19853937cfed8e9: { at: 9, authority: 1, source: 2, sourceMint: 6, destMint: 7, fixedCount: 12 },
};

/** Companion allowlist, mirroring swap-verify.ts verifySwapTx. Anything else refuses. */
function swapCompanionsOk(
  p: ParsedTx, claim: EarnClaim, jupIx: Rec, sourceAccount: string, inMint: string, inAmount: bigint,
): boolean {
  for (const ix of p.ixs) {
    if (ix === jupIx) continue;
    const parsed = parsedInfo(ix);
    if (!parsed) return false;
    const { type, info } = parsed;
    if (ix.programId === COMPUTE_BUDGET_PROGRAM) {
      if (type !== "setComputeUnitLimit" && type !== "setComputeUnitPrice") return false;
      continue;
    }
    if (ix.programId === ATA_PROGRAM) {
      // Own ATA, or the pinned fee wallet's treasury ATA (fee account creation).
      if (type !== "create" && type !== "createIdempotent") return false;
      if (info.source !== claim.wallet) return false;
      if (info.wallet === claim.wallet) continue;
      if (info.wallet === EARN_FEE_WALLET && typeof info.mint === "string") continue;
      return false;
    }
    if (ix.programId === SYSTEM_PROGRAM) {
      // Only wrapping SOL into the swap's own source account.
      if (type !== "transfer" || info.source !== claim.wallet || info.destination !== sourceAccount) return false;
      if (inMint !== TREASURY_ORDER.mainnet[0]) return false; // wSOL, both networks
      if (!isNonNegInt(info.lamports) || BigInt(info.lamports) > inAmount) return false;
      continue;
    }
    if (ix.programId === EARN_TOKEN_PROGRAM || ix.programId === EARN_TOKEN_2022_PROGRAM) {
      if (type === "syncNative" && info.account === sourceAccount) continue;
      if (type === "closeAccount" && info.owner === claim.wallet && info.destination === claim.wallet) continue;
      return false; // a token transfer here could fake the fee receipt
    }
    return false;
  }
  return true;
}

/** Token-balance delta of one account, bound to mint + owner. Null = unproven. */
function tokenDelta(p: ParsedTx, account: string, mint: string, owner: string): bigint | null {
  const idx = p.keys.indexOf(account);
  if (idx < 0) return null;
  const read = (list: Rec[]): bigint | null | undefined => {
    const hits = list.filter((t) => t.accountIndex === idx);
    if (!hits.length) return undefined;
    if (hits.length !== 1) return null;
    const t = hits[0];
    if (t.mint !== mint || t.owner !== owner) return null;
    const amount = asRec(t.uiTokenAmount)?.amount;
    return typeof amount === "string" && /^\d+$/.test(amount) ? BigInt(amount) : null;
  };
  const pre = read(p.preToken);
  const post = read(p.postToken);
  if (pre === null || post === null || post === undefined) return null;
  return post - (pre ?? 0n); // created in this tx: no pre entry reads as zero
}

function verifySwap(p: ParsedTx, claim: EarnClaim, opts: EarnVerifyOptions): EarnVerifyResult {
  const jupIxs = p.ixs.filter((ix) => ix.programId === EARN_JUPITER_PROGRAM);
  if (jupIxs.length !== 1) return no("unproven");
  const ix = jupIxs[0];
  const accounts = asArr(ix.accounts);
  if (!accounts.every((a) => typeof a === "string")) return no("malformed");
  const data = base58DecodeBytes(ix.data);
  if (!data || data.length < 8) return no("unproven");
  const disc = [...data.subarray(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const layout = JUPITER_DISCRIMINATORS[disc];
  if (!layout || data.length < layout.at + 22 + 4 || accounts.length <= layout.fixedCount) return no("unproven");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const inAmount = view.getBigUint64(layout.at, true);
  const quotedOut = view.getBigUint64(layout.at + 8, true);
  const slippageBps = view.getUint16(layout.at + 16, true);
  const platformFeeBps = view.getUint16(layout.at + 18, true);
  const positiveSlippageBps = view.getUint16(layout.at + 20, true);
  if (slippageBps > 1_000 || positiveSlippageBps !== 0) return no("unproven");
  if (accounts[layout.authority] !== claim.wallet) return no("not_signer_bound");

  const inMint = accounts[layout.sourceMint] as string;
  const outMint = accounts[layout.destMint] as string;
  const sourceAccount = accounts[layout.source] as string;
  if (!swapCompanionsOk(p, claim, ix, sourceAccount, inMint, inAmount)) return no("unproven");

  // Fee leg pinned three ways: exact SolPortal bps, the pinned fee account
  // exactly once in the remaining region, and a real balance-delta receipt.
  if (platformFeeBps !== EARN_SWAP_FEE_BPS) return no("unproven");
  const pinned = opts.pinnedFeeAccounts ?? [];
  if (!pinned.length || !pinned.every(isAddress) || new Set(pinned).size !== pinned.length) return no("unproven");
  const pinnedHits = accounts
    .map((a, i) => ({ a: a as string, i }))
    .filter(({ a }) => pinned.includes(a));
  if (pinnedHits.length !== 1 || pinnedHits[0].i < layout.fixedCount) return no("unproven");
  const feeAccount = pinnedHits[0].a;

  // Fee mint/side by SolPortal priority (pickFeeMint); no treasury side, no earn.
  let feeMint: string | null = null;
  let feeSide: "input" | "output" | null = null;
  for (const mint of TREASURY_ORDER[opts.network]) {
    if (mint === inMint) { feeMint = mint; feeSide = "input"; break; }
    if (mint === outMint) { feeMint = mint; feeSide = "output"; break; }
  }
  if (!feeMint || !feeSide) return no("unproven");

  const minOut = (quotedOut * BigInt(10_000 - slippageBps)) / 10_000n;
  // Minimum fee that must have arrived (mainnet-swap platformFeeRaw): input
  // side is bps of the exact input; output side is bps grossed up from the
  // slippage-floored minimum received. One raw unit of rounding slack.
  const minFee = feeSide === "input"
    ? (inAmount * BigInt(EARN_SWAP_FEE_BPS)) / 10_000n
    : (minOut * BigInt(EARN_SWAP_FEE_BPS)) / BigInt(10_000 - EARN_SWAP_FEE_BPS);
  const feeDelta = tokenDelta(p, feeAccount, feeMint, EARN_FEE_WALLET);
  const slack = feeSide === "output" ? 1n : 0n;
  if (feeDelta === null || feeDelta <= 0n || feeDelta + slack < minFee) return no("unproven");

  const treasury = TREASURY[opts.network];
  // Conservative amounts: exact input spent; output at its slippage floor.
  const sides: Array<{ side: "SOL" | "USDC" | "USDT"; raw: bigint }> = [];
  if (treasury[inMint]) sides.push({ side: treasury[inMint], raw: inAmount });
  if (treasury[outMint]) sides.push({ side: treasury[outMint], raw: minOut });
  if (!sides.length) return no("unproven");

  for (const { side, raw } of sides) {
    if (side === "SOL") {
      if (raw >= EARN_SWAP_MIN_SOL_LAMPORTS) return swapRecord(p, claim, opts, side, raw, feeDelta, feeMint);
      continue;
    }
    // Stable raw units are micro-USD (6 decimals). 0.05 SOL = priceMicro/20
    // micro-USD; cross-multiplied in bigint. No price = fail closed.
    const price = opts.solUsdPriceMicro;
    if (typeof price !== "bigint" || price <= 0n) return no("unproven");
    if (raw * 20n >= price) return swapRecord(p, claim, opts, side, raw, feeDelta, feeMint);
  }
  return no("below_floor");
}

function swapRecord(
  p: ParsedTx, claim: EarnClaim, opts: EarnVerifyOptions,
  side: "SOL" | "USDC" | "USDT", raw: bigint, feeDelta: bigint, feeMint: string,
): EarnVerifyResult {
  return {
    ok: true,
    record: {
      wallet: claim.wallet, signature: claim.signature, kind: "swap", network: opts.network,
      slot: p.slot, blockTime: p.blockTime, closeCount: 0,
      grossLamports: "0",
      feeLegLamports: feeMint === TREASURY_ORDER.mainnet[0] ? feeDelta.toString() : "0",
      netLamports: "0",
      swapSide: side, swapRawAmount: raw.toString(),
      swapFeeRawAmount: feeDelta.toString(), swapFeeMint: feeMint,
    },
  };
}

/** Verifies one earn claim against a finalized jsonParsed getTransaction result. */
export function verifyEarnTx(rpcResult: unknown, claim: EarnClaim, opts: EarnVerifyOptions): EarnVerifyResult {
  const parsed = parseCommon(rpcResult, claim, opts);
  if ("ok" in parsed) return parsed;
  return claim.kind === "reclaim" ? verifyReclaim(parsed, claim, opts) : verifySwap(parsed, claim, opts);
}

/* ---------------- replay / consumption design (pure) ---------------- */
/**
 * One mint per wallet, one use per signature. The future server store MUST
 * consume both keys atomically (e.g. one Redis Lua script: SET NX both or
 * neither, no TTL inside the season) BEFORE queueing the mint, and must fail
 * closed — no mint — when the store is unsure. These helpers only name the
 * keys and the decision; they store nothing.
 */
export function earnConsumptionKeys(record: Pick<EarnRecord, "wallet" | "signature" | "network">): {
  signatureKey: string;
  walletKey: string;
} {
  return {
    signatureKey: `solomon-pass:earn:${record.network}:sig:${record.signature}`,
    walletKey: `solomon-pass:earn:${record.network}:wallet:${record.wallet}`,
  };
}

export function planEarnMint(
  _record: EarnRecord,
  state: { signatureConsumed: boolean; walletAlreadyMinted: boolean },
): { action: "mint" } | { action: "refuse"; reason: "signature_replay" | "wallet_already_minted" } {
  if (state.signatureConsumed) return { action: "refuse", reason: "signature_replay" };
  if (state.walletAlreadyMinted) return { action: "refuse", reason: "wallet_already_minted" };
  return { action: "mint" };
}

/**
 * Canonical opt-in intent the wallet signs before the server spends RPC or
 * consumes anything — stops a stranger replaying someone else's public tx to
 * grief-consume their earn. Server verifies the ed25519 signature, nonce
 * freshness (single-use, short expiry) and that expiresAt is in the future.
 */
export function earnClaimMessage(intent: {
  wallet: string; signature: string; network: EarnNetwork; kind: EarnKind; nonce: string; expiresAt: number;
}): string {
  if (!isAddress(intent.wallet) || !isSignature(intent.signature)) throw new Error("earn intent: bad wallet or signature");
  if (intent.network !== "devnet" && intent.network !== "mainnet") throw new Error("earn intent: bad network");
  if (intent.kind !== "reclaim" && intent.kind !== "swap") throw new Error("earn intent: bad kind");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(intent.nonce)) throw new Error("earn intent: bad nonce");
  if (!Number.isSafeInteger(intent.expiresAt) || intent.expiresAt <= 0) throw new Error("earn intent: bad expiry");
  return [
    "SolPortal Solomon Pass Tier 1 earn claim",
    `Wallet: ${intent.wallet}`,
    `Transaction: ${intent.signature}`,
    `Network: ${intent.network}`,
    `Kind: ${intent.kind}`,
    `Nonce: ${intent.nonce}`,
    `Expires: ${new Date(intent.expiresAt).toISOString()}`,
    "Signing this proves the wallet is yours. It moves no funds.",
  ].join("\n");
}
