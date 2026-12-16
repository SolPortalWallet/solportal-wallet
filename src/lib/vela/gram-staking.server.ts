// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Read-only Tonstakers state for Telegram GRAM staking, served as one action of
 * the existing /api/ton-send Toncenter path (same key, budget and rate limits;
 * no new API account, no TonAPI, no SDK). Sequential calls, ZERO retries: a
 * Toncenter 429 is a hard stop for the whole read, never a retry loop or an
 * alternate endpoint. Worst case 6 calls: pool account, master account,
 * get_pool_full_data, master get_wallet_address, tsTON wallet account, and
 * get_wallet_data when deployed.
 *
 * Fail closed everywhere: both contracts must be active with readable code
 * cells (their hashes are returned for the client's pin check — a missing code
 * cell is no read, never a skipped guard), the pool stack must be exactly the
 * 30-entry layout captured 2026-12-13, and an active tsTON wallet must name
 * this owner and the pinned master before its balance is trusted. An
 * uninitialized tsTON wallet is the only proven zero (first stake deploys it);
 * frozen or malformed is unavailable, never zero.
 */
import { TONSTAKERS_POOL, TSTON_MASTER } from "@/lib/vela/mainnet-core";
import { TSTON_WALLET_CODE_HASH, deriveTsTonJettonWallet } from "@/lib/vela/ton-usdt-wallet";
import { tonAddressIdentity } from "@/lib/vela/ton-parse";
import type { GramStakingRead, TonstakersPool } from "@/lib/vela/gram-staking";

export type StakingDeps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string> };
class RateLimited extends Error {}

async function toncenter(deps: StakingDeps, path: string, body?: unknown, version = "v2"): Promise<{ status: number; json: unknown } | null> {
  const f = deps.fetch ?? fetch;
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim();
  let res: Response;
  try {
    res = await f(`https://toncenter.com/api/${version}/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(key ? { "X-API-Key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(8_000),
    });
  } catch { return null; }
  if (res.status === 429) throw new RateLimited("toncenter 429"); // hard stop, no retry
  return { status: res.status, json: await res.json().catch(() => null) };
}

type StackEntry = { type?: unknown; value?: unknown };
type Ton = typeof import("@ton/core");

async function runGet(deps: StakingDeps, address: string, method: string, stack: unknown[]): Promise<StackEntry[] | null> {
  const r = await toncenter(deps, "runGetMethod", { address, method, stack }, "v3");
  const j = r?.json as { exit_code?: unknown; stack?: unknown } | null;
  return r && r.status >= 200 && r.status < 300 && j?.exit_code === 0 && Array.isArray(j.stack) ? (j.stack as StackEntry[]) : null;
}

/** TVM integer, hex or decimal, signed. Bounded; junk is null. */
export function stackInt(e: StackEntry | undefined): bigint | null {
  if (e?.type !== "num" || typeof e.value !== "string") return null;
  if (/^-?0x[0-9a-fA-F]{1,64}$/.test(e.value)) return e.value.startsWith("-") ? -BigInt(e.value.slice(1)) : BigInt(e.value);
  return /^-?\d{1,40}$/.test(e.value) ? BigInt(e.value) : null;
}
const stackBool = (e: StackEntry | undefined): boolean | null => {
  const n = stackInt(e);
  return n === 0n ? false : n === -1n ? true : null;
};
function cellAddress(ton: Ton, e: StackEntry | undefined): string | null {
  if (!e || (e.type !== "cell" && e.type !== "slice") || typeof e.value !== "string" || e.value.length > 4096) return null;
  try {
    const s = ton.Cell.fromBase64(e.value).beginParse();
    const a = s.loadAddress();
    return a && a.workChain === 0 && s.remainingBits === 0 && s.remainingRefs === 0 ? a.toString() : null; // live shape: address only, no trailing bits
  } catch { return null; }
}
/** Address or explicit TVM null; undefined means malformed. */
function maybeAddress(ton: Ton, e: StackEntry | undefined): string | null | undefined {
  if (e?.type === "null") return null;
  // Live Toncenter v3 (2026-12-13): an absent payout is an EMPTY LIST, not null.
  if (e?.type === "list" && Array.isArray(e.value) && e.value.length === 0) return null;
  const a = cellAddress(ton, e);
  if (a) return a;
  // addr_none slice is also an honest none, not malformed.
  if ((e?.type === "cell" || e?.type === "slice") && typeof e.value === "string" && e.value.length <= 4096) {
    try { const s = ton.Cell.fromBase64(e.value).beginParse(); if (s.loadAddress() === null && s.remainingBits === 0 && s.remainingRefs === 0) return null; } catch { /* malformed */ }
  }
  return undefined;
}

/**
 * get_pool_full_data, exact 30-entry layout (2026-12-13 vectors): state,
 * halted, total_balance, interest_rate, optimistic, deposits_open,
 * validator_set_hash, prev_round, current_round, min_loan, max_loan,
 * governance_fee, jetton_minter, supply, deposit_payout,
 * requested_for_deposit, withdrawal_payout, requested_for_withdrawal, sudoer,
 * sudoer_set_at, governor, governor_update_after, interest_manager, halter,
 * approver, controller_code, pool_jetton_wallet_code, payout_minter_code,
 * projected_total_balance, projected_supply. Round tuples are
 * [borrowers_dict, round_id, active_borrowers, borrowed, expected, returned,
 * profit]; Toncenter v3 tuples carry an array value, nulls a null type.
 * Fields v1 does not act on must still be present and shaped (a truncated or
 * shifted stack is refused whole), but role addresses are not trusted or shown.
 */
export function parsePoolFullData(ton: Ton, stack: StackEntry[]): TonstakersPool | null {
  if (stack.length !== 30) return null;
  const round = (e: StackEntry | undefined): bigint | null => {
    if (e?.type !== "tuple" || !Array.isArray(e.value) || e.value.length !== 7) return null;
    const items = e.value as StackEntry[];
    if (items[0]?.type !== "cell" && items[0]?.type !== "slice" && items[0]?.type !== "null") return null;
    const nums = items.slice(1).map(stackInt);
    return nums.every((n) => n !== null && n >= 0n) ? nums[0]! : null; // round_id
  };
  const state = stackInt(stack[0]);
  const halted = stackBool(stack[1]);
  const total = stackInt(stack[2]);
  const optimistic = stackBool(stack[4]);
  const depositsOpen = stackBool(stack[5]);
  const prev = round(stack[7]);
  const current = round(stack[8]);
  const fee = stackInt(stack[11]);
  const minter = cellAddress(ton, stack[12]);
  const supply = stackInt(stack[13]);
  const depositPayout = maybeAddress(ton, stack[14]);
  const withdrawalPayout = maybeAddress(ton, stack[16]);
  const projectedBalance = stackInt(stack[28]);
  const projectedSupply = stackInt(stack[29]);
  // Shape-check the rest so a shifted stack can never price a signature.
  const otherNums = [3, 6, 9, 10, 15, 17, 19, 21].map((i) => stackInt(stack[i]));
  const otherAddrs = [18, 20, 22, 23, 24].map((i) => maybeAddress(ton, stack[i]));
  const codesOk = [25, 26, 27].every((i) => (stack[i]?.type === "cell" || stack[i]?.type === "slice") && typeof stack[i]?.value === "string" && (stack[i]!.value as string).length <= 65_536);
  if (state === null || state < 0n || state > 1000n || halted === null || optimistic === null || depositsOpen === null) return null;
  if (!total || total <= 0n || !supply || supply <= 0n || !projectedBalance || projectedBalance <= 0n || !projectedSupply || projectedSupply <= 0n) return null;
  if (fee === null || fee < 0n || fee > 2n ** 24n || !minter || prev === null || current === null) return null;
  if (depositPayout === undefined || withdrawalPayout === undefined) return null;
  if (otherNums.some((n) => n === null) || otherAddrs.some((a) => a === undefined) || !codesOk) return null;
  return {
    state: Number(state), halted, optimistic, depositsOpen,
    totalBalanceNano: total.toString(), supplyUnits: supply.toString(),
    projectedBalanceNano: projectedBalance.toString(), projectedSupplyUnits: projectedSupply.toString(),
    governanceFeeShare: fee.toString(), jettonMinter: minter,
    withdrawalPayout, currentRoundId: current.toString(),
  };
}

async function account(deps: StakingDeps, address: string): Promise<{ state: string; code: string | null } | null> {
  const r = await toncenter(deps, `getAddressInformation?address=${encodeURIComponent(address)}`);
  const j = r?.json as { ok?: unknown; result?: { state?: unknown; code?: unknown } } | null;
  if (j?.ok !== true || typeof j.result?.state !== "string") return null;
  return { state: j.result.state, code: typeof j.result.code === "string" && j.result.code.length > 0 && j.result.code.length <= 131_072 ? j.result.code : null };
}
export function codeHashOf(ton: Ton, codeB64: string | null): string | null {
  if (!codeB64) return null;
  try {
    const cells = ton.Cell.fromBoc(Buffer.from(codeB64, "base64"));
    return cells.length === 1 ? cells[0]!.hash().toString("hex") : null;
  } catch { return null; }
}

/**
 * The locally hashed deployed code cell of one Toncenter v2
 * getAddressInformation answer, or null. Pure, so every quote server judges
 * the same shape the same way: 2xx only, ok true, state exactly active, and
 * a code string of 1..131072 characters that is one parseable cell (the
 * bound the staking read above already used). Frozen, uninitialized,
 * missing, oversize, junk, multi-root, non-2xx and a network null are all
 * null — unavailable, never a named code change. Only a VALID hash that
 * differs from a pin is "code-changed", and callers make that call; a 429
 * never reaches here because each transport hard-stops it first. The hash
 * is computed here from the cell, never copied from an indexer string.
 */
export function activeAccountCodeHash(ton: Ton, r: { status: number; json: unknown } | null): string | null {
  if (!r || r.status < 200 || r.status >= 300) return null;
  const j = r.json as { ok?: unknown; result?: { state?: unknown; code?: unknown } } | null;
  if (j?.ok !== true || j.result?.state !== "active") return null;
  const code = j.result.code;
  return typeof code === "string" && code.length > 0 && code.length <= 131_072 ? codeHashOf(ton, code) : null;
}

/** One fresh staking read, or null / "rate-limited". Never guesses a balance or rate. */
export async function readGramStaking(deps: StakingDeps, owner: string): Promise<GramStakingRead | null | "rate-limited"> {
  const startedAt = deps.now ?? Date.now(); // conservative: the pool read is never fresher than this
  try {
    const ton = await import("@ton/core");
    const poolAccount = await account(deps, TONSTAKERS_POOL);
    if (poolAccount?.state !== "active") return null;
    const poolCodeHash = codeHashOf(ton, poolAccount.code);
    if (!poolCodeHash) return null; // hash guard is required, never skipped
    const masterAccount = await account(deps, TSTON_MASTER);
    if (masterAccount?.state !== "active") return null;
    const masterCodeHash = codeHashOf(ton, masterAccount.code);
    if (!masterCodeHash) return null;
    const stack = await runGet(deps, TONSTAKERS_POOL, "get_pool_full_data", []);
    const pool = stack ? parsePoolFullData(ton, stack) : null;
    if (!pool) return null;
    // tsTON wallet DERIVED LOCALLY from the pinned code/master
    // (ton-usdt-wallet.ts); the pinned master's getter must agree exactly,
    // or no read — a master that changed wallet code stops reads instead of
    // naming a destination the signer would refuse anyway.
    let ownerCell: string; let localWallet: string;
    try {
      const own = ton.Address.parse(owner);
      ownerCell = ton.beginCell().storeAddress(own).endCell().toBoc().toString("base64");
      localWallet = deriveTsTonJettonWallet(ton, own).toString();
    } catch { return null; }
    const derived = await runGet(deps, TSTON_MASTER, "get_wallet_address", [{ type: "slice", value: ownerCell }]);
    const jettonWallet = derived?.length === 1 ? cellAddress(ton, derived[0]) : null;
    if (!jettonWallet || tonAddressIdentity(jettonWallet) !== tonAddressIdentity(localWallet)) return null;
    const wallet = await account(deps, jettonWallet);
    if (!wallet) return null;
    const base = { pool, poolCodeHash, masterCodeHash, jettonWallet, readAtMs: startedAt };
    if (wallet.state === "uninitialized" || wallet.state === "nonexist" || wallet.state === "uninit")
      return { ...base, tsTonUnits: "0", deployed: false };
    if (wallet.state !== "active") return null;
    const data = await runGet(deps, jettonWallet, "get_wallet_data", []);
    if (!data || data.length !== 4) return null; // live shape: balance, owner, master, wallet code
    if ((data[3]?.type !== "cell" && data[3]?.type !== "slice") || typeof data[3]?.value !== "string" || codeHashOf(ton, data[3].value) !== TSTON_WALLET_CODE_HASH) return null;
    const units = stackInt(data[0]);
    const dataOwner = cellAddress(ton, data[1]);
    const dataMaster = cellAddress(ton, data[2]);
    if (units === null || units < 0n || !dataOwner || !dataMaster) return null;
    if (tonAddressIdentity(dataOwner) !== tonAddressIdentity(owner)) return null;
    if (tonAddressIdentity(dataMaster) !== tonAddressIdentity(TSTON_MASTER)) return null;
    return { ...base, tsTonUnits: units.toString(), deployed: true };
  } catch (e) {
    return e instanceof RateLimited ? "rate-limited" : null;
  }
}
