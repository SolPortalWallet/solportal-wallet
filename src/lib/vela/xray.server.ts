// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet X-ray loader: read-only mainnet reads through the server-side Helius RPC (key never leaves the server).
 *
 * Shape of a scan (all bounded by one time budget, XRAY_BUDGET_MS):
 *   1. getAccountInfo: refuse programs, mints, token accounts, PDAs and other program-owned accounts.
 *   2. In parallel: getTokenAccountsByOwner (Token + Token-2022), getSignaturesForAddress (one page of 1000,
 *      for age / busiest day), and Helius getTransactionsForAddress (the newest 100 full transactions in ONE
 *      call, for fees / most traded). If that Helius method is unavailable we fall back to per-signature
 *      getTransaction calls, bounded by the same budget.
 *      Also in parallel: getEpochInfo, then native stake accounts this address withdraws from or stakes for
 *      (getProgramAccounts on the Stake program, memcmp on the withdrawer and staker offsets) and Marinade
 *      delayed-unstake tickets owed to it (memcmp on the ticket discriminator and beneficiary). Read-only.
 *   3. In parallel: DAS getAssetBatch in chunks of 500 (capped at XRAY_METADATA_MINT_CAP mints, known tokens
 *      skipped) and Jupiter prices.
 * Anything optional that misses the budget is skipped and the report is flagged `partial` with a note; the
 * grade inputs that matter most (delegates, empty accounts) always come from the full token-account list.
 */
import { fetchJupiterPricesStrict, heliusApiKey, heliusRpc } from "@/lib/vela/helius.server";
import { asArray, asRecord, asString, type JupiterPriceQuote } from "@/lib/vela/helius-parse";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/vela/pda";
import { tokenByMint } from "@/lib/vela/tokens";
import {
  XRAY_DISCLAIMER,
  XRAY_FEE_TX_LIMIT,
  XRAY_SIGNATURE_LIMIT,
  MARINADE_PROGRAM_ID,
  MARINADE_TICKET_BENEFICIARY_OFFSET,
  SYSVAR_CLOCK_ADDRESS,
  parseClockAccountInfo,
  type ChainClock,
  STAKE_ACCOUNT_SIZE,
  STAKE_STAKER_OFFSET,
  STAKE_WITHDRAWER_OFFSET,
  XRAY_STAKE_ACCOUNT_CAP,
  XRAY_STAKE_PROGRAM_ID,
  XRAY_TICKET_CAP,
  claimableTicketSol,
  marinadeTicketDiscriminatorB58,
  parseMarinadeTickets,
  parsePermanentDelegates,
  parseStakeProgramAccounts,
  permanentDelegateCount,
  permanentDelegateRows,
  withdrawableStakeSol,
  type XrayPermanentDelegate,
  type XrayStakeAccount,
  type XrayUnstakeTicket,
  classifyAccounts,
  classifyAddressAccount,
  computeStats,
  gradeWallet,
  parseSignatures,
  parseTransaction,
  parseXrayTokenAccounts,
  type AddressVerdict,
  type MintInfo,
  type NotWalletKind,
  type SignatureRow,
  type TxSummary,
  type XrayReport,
  type XrayTokenAccount,
} from "@/lib/vela/xray";

export const XRAY_TTL_MS = 5 * 60_000;
/** Partial / incomplete reports are cached briefly so a retry a minute later can get the full picture. */
export const XRAY_PARTIAL_TTL_MS = 60_000;
/** Whole-scan server time budget. Kept under Vercel's 10s default so it fits even without a maxDuration. */
export const XRAY_BUDGET_MS = 8_000;
/** Most mints we look up metadata/prices for. Counts (accounts, empty, delegates) still use the full list. */
export const XRAY_METADATA_MINT_CAP = 2_000;

const ACCOUNT_INFO_TIMEOUT_MS = 2_500;
const TOKEN_LIST_TIMEOUT_MS = 6_000;
const SIGNATURES_TIMEOUT_MS = 4_000;
const TX_BATCH_TIMEOUT_MS = 5_000;
const TX_SINGLE_TIMEOUT_MS = 2_500;
const ASSET_TIMEOUT_MS = 3_000;
const PRICE_TIMEOUT_MS = 2_500;
const CLOCK_TIMEOUT_MS = 2_000;
const STAKE_TIMEOUT_MS = 4_000;
const TICKET_TIMEOUT_MS = 4_000;
const MINT_EXT_TIMEOUT_MS = 2_500;
/** getMultipleAccounts takes at most 100 keys. */
const MINT_EXT_CHUNK = 100;
/** Most Token-2022 mints checked for a permanent delegate in one scan. */
export const XRAY_PERMANENT_DELEGATE_MINT_CAP = 300;
/** Below this much time left a call is not worth starting. */
const MIN_CALL_MS = 150;

const TX_FALLBACK_CONCURRENCY = 4;
const ASSET_CHUNK = 500;
const ASSET_CONCURRENCY = 4;
/** Jupiter price v3 silently ignores ids past the 50th, so chunks must stay at 50. */
const PRICE_CHUNK = 50;
/** Jupiter allows ~0.5 req/s per IP without an API key; keep bursts small and retry once on failure. */
const PRICE_CONCURRENCY = 2;
const PRICE_RETRY_DELAY_MS = 2_000;

export class XrayNotWalletError extends Error {
  readonly type: NotWalletKind;
  constructor(type: NotWalletKind, message: string) {
    super(message);
    this.name = "XrayNotWalletError";
    this.type = type;
  }
}

class BudgetError extends Error {
  constructor() {
    super("XRAY_BUDGET");
  }
}

export type XrayDeps = {
  rpc: (method: string, params: unknown, timeoutMs: number) => Promise<unknown>;
  prices: (mints: string[], timeoutMs: number) => Promise<JupiterPriceQuote[]>;
  now: () => number;
};

export type XrayOptions = { budgetMs?: number };

const defaultDeps: XrayDeps = {
  rpc: (method, params, timeoutMs) => heliusRpc(method, params, timeoutMs),
  prices: (mints, timeoutMs) => fetchJupiterPricesStrict(mints, timeoutMs),
  now: () => Date.now(),
};

type Outcome = { kind: "report"; value: XrayReport } | { kind: "not-wallet"; type: NotWalletKind; message: string };

const cache = new Map<string, { at: number; ttl: number; value: Outcome }>();
const inflight = new Map<string, Promise<Outcome>>();

function rpcError(rpc: unknown): boolean {
  return Boolean(asRecord(rpc)?.error);
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const current = index;
      index += 1;
      out[current] = await fn(items[current]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** One deadline for the whole scan. `call` gives each request min(cap, time left) and races it against that. */
function makeBudget(deps: XrayDeps, budgetMs: number) {
  const deadline = deps.now() + budgetMs;
  const left = () => deadline - deps.now();
  async function call<T>(cap: number, run: (timeoutMs: number) => Promise<T>): Promise<T> {
    const ms = Math.min(cap, left() - 50);
    if (ms < MIN_CALL_MS) throw new BudgetError();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        run(ms),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new BudgetError()), ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return { left, call };
}

type Budget = ReturnType<typeof makeBudget>;

async function checkAddress(address: string, deps: XrayDeps, budget: Budget): Promise<AddressVerdict> {
  // dataSlice at 165 returns the Token-2022 account-type byte when present, and nothing for big accounts.
  const params = [address, { encoding: "base64", dataSlice: { offset: 165, length: 1 }, commitment: "confirmed" }];
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const rpc = await budget.call(ACCOUNT_INFO_TIMEOUT_MS, (ms) => deps.rpc("getAccountInfo", params, ms));
      if (rpcError(rpc)) throw new Error("rpc error");
      return classifyAddressAccount(rpc, address);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("ACCOUNT_INFO_FAILED");
}

async function tokenAccounts(address: string, programId: string, program: "token" | "token-2022", deps: XrayDeps, budget: Budget) {
  const params = [address, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const rpc = await budget.call(TOKEN_LIST_TIMEOUT_MS, (ms) => deps.rpc("getTokenAccountsByOwner", params, ms));
      if (rpcError(rpc)) throw new Error("rpc error");
      const rows = parseXrayTokenAccounts(rpc, program);
      if (!rows) throw new Error("malformed token accounts");
      return rows;
    } catch (error) {
      if (error instanceof BudgetError) break;
    }
  }
  return null;
}

async function signaturesFor(address: string, deps: XrayDeps, budget: Budget): Promise<SignatureRow[] | null> {
  try {
    const rpc = await budget.call(SIGNATURES_TIMEOUT_MS, (ms) =>
      deps.rpc("getSignaturesForAddress", [address, { limit: XRAY_SIGNATURE_LIMIT }], ms),
    );
    if (rpcError(rpc)) return null;
    return parseSignatures(rpc);
  } catch {
    return null;
  }
}

/** Newest XRAY_FEE_TX_LIMIT transactions in one Helius call. Null when the method is unavailable or failed. */
async function recentTxsBatch(address: string, deps: XrayDeps, budget: Budget): Promise<Array<TxSummary | null> | null> {
  try {
    const rpc = await budget.call(TX_BATCH_TIMEOUT_MS, (ms) =>
      deps.rpc(
        "getTransactionsForAddress",
        [
          address,
          {
            transactionDetails: "full",
            limit: XRAY_FEE_TX_LIMIT,
            sortOrder: "desc",
            encoding: "jsonParsed",
            // Version 1 transactions exist on mainnet; a lower cap makes the RPC refuse them.
            maxSupportedTransactionVersion: 1,
            commitment: "confirmed",
          },
        ],
        ms,
      ),
    );
    if (rpcError(rpc)) return null;
    const data = asArray(asRecord(asRecord(rpc)?.result)?.data);
    return data.slice(0, XRAY_FEE_TX_LIMIT).map((tx) => parseTransaction({ result: tx }, address));
  } catch {
    return null;
  }
}

/** Fallback: one getTransaction per signature, 4 at a time, one retry, all inside the budget. */
async function recentTxsSingly(address: string, signatures: SignatureRow[], deps: XrayDeps, budget: Budget) {
  let cut = false;
  const txs = await mapPool(signatures.slice(0, XRAY_FEE_TX_LIMIT), TX_FALLBACK_CONCURRENCY, async (row) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const rpc = await budget.call(TX_SINGLE_TIMEOUT_MS, (ms) =>
          deps.rpc(
            "getTransaction",
            [row.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" }],
            ms,
          ),
        );
        const parsed = parseTransaction(rpc, address);
        if (parsed) return parsed.signature ? parsed : { ...parsed, signature: row.signature, blockTime: row.blockTime };
      } catch (error) {
        if (error instanceof BudgetError) {
          cut = true;
          return null;
        }
      }
    }
    return null;
  });
  return { txs, cut };
}

function baseMintInfo(mint: string): MintInfo {
  const known = tokenByMint(mint);
  return { symbol: known?.symbol ?? null, name: known?.name ?? null, hasMetadata: Boolean(known), priced: false, known: Boolean(known) };
}

/** An optional DAS object: absent/null is null, any other non-object is malformed. */
function optionalRecord(value: unknown): Record<string, unknown> | null | undefined {
  return value === undefined || value === null ? null : (asRecord(value) ?? undefined);
}
function optionalText(value: unknown): string | null | undefined {
  return value === undefined || value === null ? null : typeof value === "string" ? asString(value) : undefined;
}

/**
 * Applies one getAssetBatch answer and returns how many requested mints it did not cover. Throws on a
 * successful-looking answer that is not an array of identifiable, well-formed rows, so the caller marks
 * the chunk unchecked. A null row or an omitted mint is a coverage gap: also unchecked, never clean,
 * while the existing no-metadata/price heuristic still gets to flag it.
 */
function applyAssets(rpc: unknown, ids: string[], map: Map<string, MintInfo>): number {
  const result = asRecord(rpc)?.result;
  if (!Array.isArray(result)) throw new Error("malformed asset batch");
  const requested = new Set(ids);
  const covered = new Set<string>();
  for (const raw of result) {
    if (raw === null) continue;
    const asset = asRecord(raw);
    const id = asString(asset?.id);
    if (!asset || !id) throw new Error("malformed asset row");
    if (!requested.has(id)) continue; // an extra row proves nothing about the mints asked for
    if (covered.has(id)) throw new Error("duplicate asset row");
    const row = map.get(id);
    if (!row) throw new Error("unknown asset row");
    const content = optionalRecord(asset.content);
    const meta = content === undefined ? undefined : optionalRecord(content?.metadata);
    const tokenInfo = optionalRecord(asset.token_info);
    const priceInfo = tokenInfo === undefined ? undefined : optionalRecord(tokenInfo?.price_info);
    const name = meta === undefined ? undefined : optionalText(meta?.name);
    const metaSymbol = meta === undefined ? undefined : optionalText(meta?.symbol);
    const tokenSymbol = tokenInfo === undefined ? undefined : optionalText(tokenInfo?.symbol);
    const price = priceInfo === undefined ? undefined : priceInfo?.price_per_token;
    if (
      (!content && !tokenInfo) || content === undefined || meta === undefined || tokenInfo === undefined || priceInfo === undefined ||
      name === undefined || metaSymbol === undefined || tokenSymbol === undefined ||
      (price !== undefined && price !== null && (typeof price !== "number" || !Number.isFinite(price) || price < 0))
    ) throw new Error("malformed asset details");
    covered.add(id);
    const symbol = metaSymbol ?? tokenSymbol;
    row.name = row.name ?? name;
    row.symbol = row.symbol ?? symbol;
    if (!row.known && name) row.name = name;
    row.hasMetadata = row.hasMetadata || Boolean(name || symbol);
    if (typeof price === "number" && price > 0) row.priced = true;
  }
  return ids.filter((id) => !covered.has(id)).length;
}

/**
 * Metadata + prices. Same outcome as looking every mint up one chunk at a time, but chunks run in parallel,
 * known tokens are skipped (their spam verdict never depends on metadata), and work stops at the cap/budget.
 * Unchecked mints stay conservative: never spam-by-default.
 */
async function mintInfo(
  accounts: XrayTokenAccount[],
  tradedMints: string[],
  deps: XrayDeps,
  budget: Budget,
): Promise<{ map: Map<string, MintInfo>; notes: string[]; unchecked: boolean }> {
  const notes: string[] = [];
  const nonEmpty = [...new Set(accounts.filter((a) => a.rawAmount !== "0").map((a) => a.mint))];
  // Traded mints first (at most ~100 txs' worth, for the most-traded symbol), then held (spam checks), then empty.
  const all = [...new Set([...tradedMints, ...nonEmpty, ...accounts.map((a) => a.mint)])];
  const map = new Map<string, MintInfo>(all.map((mint) => [mint, baseMintInfo(mint)]));

  const lookup = all.filter((mint) => !map.get(mint)!.known);
  const analyzed = lookup.slice(0, XRAY_METADATA_MINT_CAP);
  const analyzedSet = new Set(analyzed);
  const skipped = lookup.slice(XRAY_METADATA_MINT_CAP);
  if (skipped.length) {
    for (const mint of skipped) map.get(mint)!.hasMetadata = true;
    notes.push(`Very large wallet: checked metadata for ${analyzed.length.toLocaleString("en-US")} of ${lookup.length.toLocaleString("en-US")} token mints. The rest weren't checked for spam.`);
  }

  const priceCandidates = nonEmpty.filter((mint) => analyzedSet.has(mint));
  let metaCut = false;
  let metaFailed = 0;
  let metaMissing = 0;
  let priceCut = false;
  let priceFailed = 0;

  const priceLookup = async (mints: string[]): Promise<Set<string>> => {
    const priced = new Set<string>();
    await mapPool(chunks(mints, PRICE_CHUNK), PRICE_CONCURRENCY, async (part) => {
      let cut = false;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const quotes = await budget.call(PRICE_TIMEOUT_MS, (ms) => deps.prices(part, ms));
          for (const quote of quotes) if (quote.priceUsd > 0) priced.add(quote.mint);
          return;
        } catch (error) {
          if (error instanceof BudgetError) {
            priceCut = true;
            cut = true;
            break;
          }
          if (attempt === 0 && budget.left() > PRICE_RETRY_DELAY_MS + 1_000) await sleep(PRICE_RETRY_DELAY_MS);
          else break;
        }
      }
      // Price lookups failing must not flag tokens as spam: count them as priced and say so in the notes.
      if (!cut) priceFailed += part.length;
      for (const mint of part) priced.add(mint);
    });
    return priced;
  };

  await mapPool(chunks(analyzed, ASSET_CHUNK), ASSET_CONCURRENCY, async (ids) => {
    try {
      const rpc = await budget.call(ASSET_TIMEOUT_MS, (ms) =>
        deps.rpc("getAssetBatch", { ids, displayOptions: { showFungible: true } }, ms),
      );
      if (rpcError(rpc)) throw new Error("rpc error");
      metaMissing += applyAssets(rpc, ids, map);
    } catch (error) {
      if (error instanceof BudgetError) metaCut = true;
      else metaFailed += ids.length;
      // Without metadata we stay conservative: unknown stays unknown, not spam-by-default, and never clean.
      for (const id of ids) {
        const row = map.get(id);
        if (row && !row.known) row.hasMetadata = true;
      }
    }
  });

  // A price only changes the verdict for a held mint DAS found no metadata and no price for (spamReason), so
  // Jupiter is asked about just those: usually none, and never thousands, which keeps it under its rate limit.
  const priced = await priceLookup(
    priceCandidates.filter((mint) => {
      const row = map.get(mint);
      return row && !row.priced && !row.hasMetadata;
    }),
  );
  for (const mint of priced) {
    const row = map.get(mint);
    if (row) row.priced = true;
  }
  if (metaCut || priceCut) notes.push("Ran out of time looking up some token metadata or prices, so those tokens weren't checked for spam.");
  if (metaFailed) notes.push(`Couldn't read metadata for ${metaFailed.toLocaleString("en-US")} token mint${metaFailed === 1 ? "" : "s"}, so those tokens weren't checked for spam.`);
  if (metaMissing) notes.push(`Token details weren't returned for ${metaMissing.toLocaleString("en-US")} token mint${metaMissing === 1 ? "" : "s"}, so spam was only partly checked.`);
  if (priceFailed) notes.push(`Couldn't reach the price service, so ${priceFailed.toLocaleString("en-US")} unlisted token${priceFailed === 1 ? " wasn't" : "s weren't"} checked for spam.`);
  // Cap, budget/time, service errors, malformed answers and coverage gaps are one verdict fact: not fully checked.
  return { map, notes, unchecked: skipped.length > 0 || metaCut || priceCut || metaFailed > 0 || metaMissing > 0 || priceFailed > 0 };
}

/** The Clock sysvar (epoch, unix time, epoch start time) in one getAccountInfo. Null on failure. */
async function clockNow(deps: XrayDeps, budget: Budget): Promise<ChainClock | null> {
  try {
    const rpc = await budget.call(CLOCK_TIMEOUT_MS, (ms) =>
      deps.rpc("getAccountInfo", [SYSVAR_CLOCK_ADDRESS, { encoding: "base64", commitment: "confirmed" }], ms),
    );
    return rpcError(rpc) ? null : parseClockAccountInfo(rpc);
  } catch {
    return null;
  }
}

/** Native stake accounts where this address is the withdraw authority or the stake authority. Null on failure. */
async function stakeScan(
  address: string,
  epochP: Promise<ChainClock | null>,
  deps: XrayDeps,
  budget: Budget,
): Promise<{ rows: XrayStakeAccount[]; capped: boolean } | null> {
  const query = (offset: number) =>
    budget
      .call(STAKE_TIMEOUT_MS, (ms) =>
        deps.rpc(
          "getProgramAccounts",
          [
            XRAY_STAKE_PROGRAM_ID,
            {
              encoding: "base64",
              commitment: "confirmed",
              filters: [{ dataSize: STAKE_ACCOUNT_SIZE }, { memcmp: { offset, bytes: address } }],
            },
          ],
          ms,
        ),
      )
      .then((rpc) => (rpcError(rpc) ? null : rpc))
      .catch(() => null);
  const [epoch, byWithdrawer, byStaker] = await Promise.all([epochP, query(STAKE_WITHDRAWER_OFFSET), query(STAKE_STAKER_OFFSET)]);
  if (!epoch || !byWithdrawer || !byStaker) return null;
  const all = parseStakeProgramAccounts([byWithdrawer, byStaker], address, epoch);
  return { rows: all.slice(0, XRAY_STAKE_ACCOUNT_CAP), capped: all.length > XRAY_STAKE_ACCOUNT_CAP };
}

/** Marinade delayed-unstake tickets whose beneficiary is this address. Null on failure. */
async function ticketScan(
  address: string,
  epochP: Promise<ChainClock | null>,
  deps: XrayDeps,
  budget: Budget,
): Promise<{ rows: XrayUnstakeTicket[]; capped: boolean } | null> {
  const listP = budget
    .call(TICKET_TIMEOUT_MS, (ms) =>
      deps.rpc(
        "getProgramAccounts",
        [
          MARINADE_PROGRAM_ID,
          {
            encoding: "base64",
            commitment: "confirmed",
            filters: [
              { memcmp: { offset: 0, bytes: marinadeTicketDiscriminatorB58() } },
              { memcmp: { offset: MARINADE_TICKET_BENEFICIARY_OFFSET, bytes: address } },
            ],
          },
        ],
        ms,
      ),
    )
    .then((rpc) => (rpcError(rpc) ? null : rpc))
    .catch(() => null);
  const [epoch, list] = await Promise.all([epochP, listP]);
  if (!epoch || !list) return null;
  const rows = parseMarinadeTickets(list, address, epoch.epoch, epoch.unixTimestamp - epoch.epochStartTimestamp);
  return { rows: rows.slice(0, XRAY_TICKET_CAP), capped: rows.length > XRAY_TICKET_CAP };
}

/** Token-2022 mints (of held, non-empty accounts) that carry a permanent delegate. Null when cut short. */
async function permanentDelegateScan(accounts: XrayTokenAccount[], deps: XrayDeps, budget: Budget): Promise<{ map: Map<string, string>; cut: boolean }> {
  const mints = [...new Set(accounts.filter((a) => a.program === "token-2022" && a.rawAmount !== "0").map((a) => a.mint))];
  const checked = mints.slice(0, XRAY_PERMANENT_DELEGATE_MINT_CAP);
  const map = new Map<string, string>();
  let cut = mints.length > checked.length;
  await mapPool(chunks(checked, MINT_EXT_CHUNK), 2, async (part) => {
    try {
      const rpc = await budget.call(MINT_EXT_TIMEOUT_MS, (ms) =>
        deps.rpc("getMultipleAccounts", [part, { encoding: "jsonParsed", commitment: "confirmed" }], ms),
      );
      if (rpcError(rpc)) throw new Error("rpc error");
      // A short, unparsed or malformed-extension answer is unchecked, not "no issuer control".
      const delegates = parsePermanentDelegates(rpc, part);
      if (!delegates) throw new Error("mint accounts unread");
      for (const [mint, delegate] of delegates) map.set(mint, delegate);
    } catch {
      cut = true;
    }
  });
  return { map, cut };
}

function emptyStats() {
  return computeStats({ address: "", signatures: [], signatureLimit: XRAY_SIGNATURE_LIMIT, txs: [] });
}

/** Builds one report. Exported for tests (inject a mocked RPC); production goes through loadXray. */
export async function buildXray(address: string, deps: XrayDeps = defaultDeps, options: XrayOptions = {}): Promise<Outcome> {
  const budget = makeBudget(deps, options.budgetMs ?? XRAY_BUDGET_MS);
  const verdict = await checkAddress(address, deps, budget);
  if (verdict.kind === "not-wallet") return { kind: "not-wallet", type: verdict.type, message: verdict.message };

  const notes: string[] = [];
  const epochP = clockNow(deps, budget);
  const stakeP = stakeScan(address, epochP, deps, budget);
  const ticketP = ticketScan(address, epochP, deps, budget);
  const [legacy, t22, signatures, batchTxs] = await Promise.all([
    tokenAccounts(address, TOKEN_PROGRAM_ID, "token", deps, budget),
    tokenAccounts(address, TOKEN_2022_PROGRAM_ID, "token-2022", deps, budget),
    signaturesFor(address, deps, budget),
    recentTxsBatch(address, deps, budget),
  ]);

  const base = { address, generatedAt: Date.now(), disclaimer: XRAY_DISCLAIMER };

  if (!legacy || !t22) {
    return {
      kind: "report",
      value: {
        ...base,
        kind: "incomplete",
        score: null,
        partial: true,
        notes: ["Couldn't read this wallet's token accounts in time, so there's no grade. Try again in a minute."],
        tokenAccounts: (legacy ?? t22 ?? []).length,
        delegates: [],
        spam: [],
        empty: [],
        emptyRentSol: 0,
        stats: emptyStats(),
      },
    };
  }
  const accounts = [...legacy, ...t22];
  const sigs = signatures ?? [];
  if (!signatures) notes.push("Couldn't read transaction history in time; age and activity stats are missing.");

  if (!verdict.exists && accounts.length === 0 && signatures && signatures.length === 0) {
    return {
      kind: "report",
      value: {
        ...base,
        kind: "inactive",
        score: null,
        partial: false,
        notes: [],
        tokenAccounts: 0,
        delegates: [],
        spam: [],
        empty: [],
        emptyRentSol: 0,
        stats: emptyStats(),
      },
    };
  }

  let txs: Array<TxSummary | null> = batchTxs ?? [];
  if (!batchTxs && sigs.length) {
    const fallback = await recentTxsSingly(address, sigs, deps, budget);
    txs = fallback.txs;
    if (fallback.cut) notes.push("Ran out of time reading recent transactions; fee and most-traded stats cover fewer of them.");
  }

  const tradedMints = txs.flatMap((tx) => tx?.mintsTouched ?? []);
  const [{ map: mints, notes: mintNotes, unchecked: spamUnchecked }, permanent, stake, tickets] = await Promise.all([
    mintInfo(accounts, tradedMints, deps, budget),
    permanentDelegateScan(accounts, deps, budget),
    stakeP,
    ticketP,
  ]);
  notes.push(...mintNotes);
  if (!stake) notes.push("Couldn't check stake accounts in time, so forgotten stake isn't shown.");
  else if (stake.capped) notes.push(`Very large wallet: listed the first ${XRAY_STAKE_ACCOUNT_CAP} stake accounts.`);
  if (!tickets) notes.push("Couldn't check Marinade unstake tickets in time.");
  else if (tickets.capped) notes.push(`Listed the first ${XRAY_TICKET_CAP} Marinade unstake tickets.`);
  if (permanent.cut) notes.push("Couldn't check every Token-2022 token for issuer delegate powers.");

  const { delegates, spam, empty } = classifyAccounts(accounts, mints);
  const symbols = new Map([...mints].map(([mint, info]) => [mint, info.symbol]));
  const permanentDelegates: XrayPermanentDelegate[] = permanentDelegateRows(accounts, permanent.map, symbols);
  const stakeAccounts = stake?.rows ?? [];
  const unstakeTickets = tickets?.rows ?? [];
  const stats = computeStats({ address, signatures: sigs, signatureLimit: XRAY_SIGNATURE_LIMIT, txs, symbols });
  const safetyUnchecked = { spam: spamUnchecked, issuerControl: permanent.cut };
  const score = gradeWallet({
    delegates: delegates.length,
    spam: spam.length,
    empty: empty.length,
    permanentDelegates: permanentDelegateCount(permanentDelegates),
    partial: safetyUnchecked.spam || safetyUnchecked.issuerControl,
  });

  return {
    kind: "report",
    value: {
      ...base,
      kind: "wallet",
      score,
      partial: notes.length > 0,
      safetyUnchecked,
      notes,
      tokenAccounts: accounts.length,
      delegates,
      spam,
      empty,
      emptyRentSol: empty.reduce((sum, row) => sum + row.rentSol, 0),
      // Found money is never graded. Issuer powers are: a permanent delegate caps the grade above.
      stakeAccounts,
      withdrawableStakeSol: withdrawableStakeSol(stakeAccounts),
      unstakeTickets,
      claimableTicketSol: claimableTicketSol(unstakeTickets),
      permanentDelegates,
      stats,
    },
  };
}

function ttlFor(outcome: Outcome): number {
  return outcome.kind === "report" && outcome.value.partial ? XRAY_PARTIAL_TTL_MS : XRAY_TTL_MS;
}

/** True when a scan of this address would be answered from cache or by joining one already running. */
export function isXrayWarm(address: string, now = Date.now()): boolean {
  const cached = cache.get(address);
  return Boolean((cached && now - cached.at < cached.ttl) || inflight.has(address));
}

async function loadOutcome(address: string, deps: XrayDeps, options: XrayOptions): Promise<Outcome> {
  const now = Date.now();
  const cached = cache.get(address);
  if (cached && now - cached.at < cached.ttl) return cached.value;
  if (deps === defaultDeps && !heliusApiKey()) throw new Error("HELIUS_UNAVAILABLE");
  const pending = inflight.get(address);
  if (pending) return pending;
  const job = buildXray(address, deps, options)
    .then((outcome) => {
      if (cache.size > 500) {
        for (const [key, entry] of cache) if (now - entry.at >= entry.ttl) cache.delete(key);
      }
      cache.set(address, { at: Date.now(), ttl: ttlFor(outcome), value: outcome });
      return outcome;
    })
    .finally(() => inflight.delete(address));
  inflight.set(address, job);
  return job;
}

/** Throws XrayNotWalletError for programs, mints, token accounts and PDAs; HELIUS_UNAVAILABLE without a key. */
export async function loadXray(address: string, deps: XrayDeps = defaultDeps, options: XrayOptions = {}): Promise<XrayReport> {
  const outcome = await loadOutcome(address, deps, options);
  if (outcome.kind === "not-wallet") throw new XrayNotWalletError(outcome.type, outcome.message);
  return outcome.value;
}

export function clearXrayCache(): void {
  cache.clear();
  inflight.clear();
}
