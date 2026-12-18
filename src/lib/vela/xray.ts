// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet X-ray: pure parsing, spam heuristics, stats and grading. No network I/O.
 * The server loader (xray.server.ts) feeds raw RPC payloads into these helpers.
 */
import { asArray, asNumber, asRecord, asString } from "@/lib/vela/helius-parse";
import { base58Decode, base58Encode } from "@/lib/vela/crypto";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, isOnCurve } from "@/lib/vela/pda";
import { closeBlockedFor, type CloseBlocked } from "@/lib/vela/token-close";

export const XRAY_DISCLAIMER = "Read-only. A guide, not a security guarantee. Not financial advice.";
export const XRAY_FEE_TX_LIMIT = 100;
export const XRAY_SIGNATURE_LIMIT = 1000;


export type { CloseBlocked };

export type XrayTokenAccount = {
  pubkey: string;
  mint: string;
  program: "token" | "token-2022";
  amount: number;
  rawAmount: string;
  decimals: number;
  lamports: number;
  delegate: string | null;
  delegatedAmount: number;
  state: string | null;
  /** Why the owner cannot close it (rent not reclaimable), or null. Absent on old cached rows. */
  closeBlocked?: CloseBlocked | null;
};

export type XrayDelegate = {
  account: string;
  mint: string;
  symbol: string | null;
  delegate: string;
  delegatedAmount: number;
  program: "token" | "token-2022";
};

export type XraySpam = {
  account: string;
  mint: string;
  symbol: string | null;
  name: string | null;
  reason: string;
  /** Actual lamports in the account, in SOL. Optional for reports cached before this field. */
  rentSol?: number;
};
export type XrayEmpty = { account: string; mint: string; symbol: string | null; rentSol: number; closeBlocked?: CloseBlocked | null };

export type XrayGrade = "A+" | "A" | "B" | "C" | "D" | "F";

export type XrayScore = {
  score: number;
  grade: XrayGrade;
  title: string;
  deductions: { delegates: number; spam: number; empty: number };
};

export type XrayStats = {
  scannedTxs: number;
  /** Transactions read for fees (the most recent ones). */
  feeTxs: number;
  /** Of those, how many this wallet paid the fee for. */
  paidTxs: number;
  feesSol: number;
  oldestTxAt: number | null;
  /** True when the signature scan reached the wallet's first transaction. */
  oldestIsFirst: boolean;
  busiestDay: { date: string; count: number } | null;
  mostTraded: { mint: string; symbol: string | null; count: number } | null;
  /*
   * The transactions behind each stat, for the stat sheets' "view on Solscan" lists. Each list is capped at
   * XRAY_STAT_LIST_CAP rows so the public response stays small; the totals are the counts above. Optional so reports
   * cached before these fields existed still parse.
   */
  /** Transactions on the busiest UTC day, newest first. */
  busiestDayTxs?: XrayTxRef[];
  /** Recent transactions this wallet paid the fee for, highest fee first (newest first on ties). */
  paidTxList?: XrayTxRef[];
  /** Recent transactions that changed the most-traded token's balance, newest first. */
  mostTradedTxs?: XrayTxRef[];
  /** The oldest transaction the signature scan reached. */
  earliestTx?: XrayTxRef | null;
  /** This calendar year (UTC) from the signature scan, for Wallet Wrapped. `capped`: the scan hit its limit inside the year. */
  year?: XrayYearStats;
};

/** One transaction in a stat list. `blockTime` is Unix seconds; `feeLamports` only on the fees list. */
export type XrayTxRef = { signature: string; blockTime: number | null; feeLamports?: number };

/** Most rows any one stat list carries in the report (and the public API response). */
export const XRAY_STAT_LIST_CAP = 25;

export type XrayYearStats = {
  year: number;
  txs: number;
  activeDays: number;
  busiestMonth: { month: string; count: number } | null;
  capped: boolean;
};

export function computeYearStats(signatures: SignatureRow[], signatureLimit: number, now = Date.now()): XrayYearStats {
  const year = new Date(now).getUTCFullYear();
  const start = Date.UTC(year, 0, 1) / 1000;
  const end = Date.UTC(year + 1, 0, 1) / 1000;
  const days = new Set<string>();
  const months = new Map<string, number>();
  let txs = 0;
  let oldestSeen: number | null = null;
  for (const row of signatures) {
    const t = row.blockTime;
    if (t === null || t <= 0) continue;
    if (oldestSeen === null || t < oldestSeen) oldestSeen = t;
    if (t < start || t >= end) continue;
    txs += 1;
    const iso = new Date(t * 1000).toISOString();
    days.add(iso.slice(0, 10));
    const month = iso.slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + 1);
  }
  let busiestMonth: XrayYearStats["busiestMonth"] = null;
  for (const [month, count] of months) if (!busiestMonth || count > busiestMonth.count) busiestMonth = { month, count };
  const capped = signatures.length >= signatureLimit && oldestSeen !== null && oldestSeen >= start;
  return { year, txs, activeDays: days.size, busiestMonth, capped };
}

/**
 * wallet: graded normally. inactive: a never-used address (no account, no token accounts, no history), shown as
 * "No activity" with no grade. incomplete: the token-account lists could not be read in time, so no grade.
 */
export type XrayReportKind = "wallet" | "inactive" | "incomplete";

export type XrayReport = {
  address: string;
  generatedAt: number;
  kind: XrayReportKind;
  /** Null for inactive and incomplete reports: there is nothing to grade, and no share card is made. */
  score: XrayScore | null;
  /** True when a time budget or cap cut part of the scan short; `notes` says what was skipped. */
  partial: boolean;
  /**
   * Grade-relevant checks that could not be finished (spam metadata/prices, Token-2022 issuer control).
   * Either one blocks A+/"Spotless"/all-clear. Optional only for reports cached before this field; readers
   * treat an absent or malformed value as unchecked. Stake/history cuts stay in `partial`/`notes`.
   */
  safetyUnchecked?: { spam: boolean; issuerControl: boolean };
  notes: string[];
  tokenAccounts: number;
  delegates: XrayDelegate[];
  spam: XraySpam[];
  empty: XrayEmpty[];
  emptyRentSol: number;
  /**
   * Native stake accounts this address can withdraw from or stakes for (found money, never graded). Optional so
   * reports cached before this field existed still parse.
   */
  stakeAccounts?: XrayStakeAccount[];
  /** SOL in `stakeAccounts` rows the owner can withdraw right now (inactive, no lockup, this address withdraws). */
  withdrawableStakeSol?: number;
  /** Liquid-staking delayed-unstake tickets owed to this address (Marinade). */
  unstakeTickets?: XrayUnstakeTicket[];
  /** SOL in `unstakeTickets` that can be claimed right now. */
  claimableTicketSol?: number;
  /** Token-2022 holdings whose mint has a permanent delegate (issuer power; the holder can't revoke it). */
  permanentDelegates?: XrayPermanentDelegate[];
  stats: XrayStats;
  disclaimer: string;
};

// ---------- grading ----------

export const GRADE_TITLES: Record<XrayGrade, string> = {
  "A+": "Spotless",
  A: "Clean Machine",
  B: "Mostly Safe, Kinda Messy",
  C: "Needs a Tidy",
  D: "Danger Zone",
  F: "Haunted Wallet",
};

export function gradeFor(score: number): XrayGrade {
  if (score >= 95) return "A+";
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 60) return "D";
  return "F";
}

/**
 * "A+" (Spotless) only when every safety check was finished and clear. A wallet that scores 95+ but still has
 * a spam token, an empty account, a Token-2022 permanent delegate, or an unchecked safety check is at most
 * an "A": the page would otherwise say "Spotless" next to a named finding or an unknown.
 */
/** A count that can be trusted at a display boundary (lengths and signed counts, never coercions). */
export function isXrayCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function capSpotless(grade: XrayGrade, issues: number): XrayGrade {
  return grade === "A+" && (!isXrayCount(issues) || issues > 0) ? "A" : grade;
}

/**
 * The title shown for a grade. An "A" held below Spotless by an issuer control or an unfinished check
 * says so, instead of "Clean Machine" next to the finding. Lower grades keep their title; the named
 * finding and partial copy still ride beside it.
 */
export function xrayTitle(grade: XrayGrade, limits: { partial?: boolean; permanentDelegates?: number } = {}): string {
  const partial =
    limits.partial === true ||
    (limits.partial !== undefined && typeof limits.partial !== "boolean") ||
    (limits.permanentDelegates !== undefined && !isXrayCount(limits.permanentDelegates));
  if ((grade === "A" || grade === "A+") && partial) return "Partly Checked";
  if ((grade === "A" || grade === "A+") && isXrayCount(limits.permanentDelegates) && limits.permanentDelegates > 0) return "Issuer Control Found";
  return GRADE_TITLES[grade] ?? "Partly Checked";
}

export const XRAY_PARTIAL_COPY = "Partly checked — some token details could not be read, so this is not an all-clear.";

/** Plain, non-scary named finding for held Token-2022 permanent delegates; null when none were found. */
export function permanentDelegateFinding(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  const n = Math.floor(count);
  return n === 1
    ? "Issuer control found — one token lets its issuer move or burn that balance. This does not give them your whole wallet."
    : `Issuer control found — ${n} tokens let their issuers move or burn those balances. This does not give them your whole wallet.`;
}

/**
 * Permanent-delegate rows only when the whole recorded list has the current shape. Absent is not a proven
 * zero (older reports never recorded the check), and one malformed row makes the list unknown rather than
 * letting the surviving rows imply complete coverage.
 */
export function validPermanentDelegateRows(rows: unknown): XrayPermanentDelegate[] | null {
  if (!Array.isArray(rows)) return null;
  const out: XrayPermanentDelegate[] = [];
  for (const raw of rows) {
    const row = asRecord(raw);
    const account = asString(row?.account);
    const mint = asString(row?.mint);
    const delegate = asString(row?.delegate);
    if (!row || !account || !mint || !delegate || (row.symbol !== null && typeof row.symbol !== "string")) return null;
    out.push({ account, mint, symbol: asString(row.symbol), delegate });
  }
  return out;
}

/** Distinct mints with a permanent delegate (duplicate accounts for one mint are one token). */
export function permanentDelegateCount(rows: XrayPermanentDelegate[] | undefined): number {
  return new Set((validPermanentDelegateRows(rows) ?? []).map((row) => row.mint)).size;
}

/**
 * Whether a grade-relevant safety check is unfinished. This is the one reader for the page, card, Wrapped
 * and share summary: a report from before `safetyUnchecked`, a malformed flag of any type, or absent /
 * malformed permanent-delegate rows is unknown, however clean its old `partial` flag looked.
 */
export function xraySafetyUnchecked(
  report: Pick<XrayReport, "partial" | "safetyUnchecked" | "permanentDelegates">,
): { spam: boolean; issuerControl: boolean } {
  const raw = asRecord(report);
  const flags = asRecord(raw?.safetyUnchecked);
  const valid = typeof raw?.partial === "boolean" && typeof flags?.spam === "boolean" && typeof flags?.issuerControl === "boolean";
  const unchecked = valid ? { spam: flags.spam as boolean, issuerControl: flags.issuerControl as boolean } : { spam: true, issuerControl: true };
  if (!validPermanentDelegateRows(raw?.permanentDelegates)) unchecked.issuerControl = true;
  return unchecked;
}

export function xraySafetyPartial(report: Pick<XrayReport, "partial" | "safetyUnchecked" | "permanentDelegates">): boolean {
  const unchecked = xraySafetyUnchecked(report);
  return unchecked.spam || unchecked.issuerControl;
}

/**
 * Start at 100; −15 per active delegate (max −45), −2 per likely-spam token (max −20), −1 per empty account
 * (max −10). Fees never deduct. A permanent delegate or an unfinished safety check invents no deduction,
 * but both are graded: either caps the result below A+/"Spotless", however clean the known counts are.
 */
export function gradeWallet(counts: {
  delegates: number;
  spam: number;
  empty: number;
  permanentDelegates?: number;
  /** A grade-relevant safety check could not be finished; unknown stays unknown, never clean. */
  partial?: boolean;
}): XrayScore {
  // A present-but-malformed count or flag is unknown, not zero/false. Absent optional facts keep the
  // legacy grading used to verify old signed links; report/card boundaries require them before calling.
  const unknown =
    !isXrayCount(counts.delegates) ||
    !isXrayCount(counts.spam) ||
    !isXrayCount(counts.empty) ||
    (counts.permanentDelegates !== undefined && !isXrayCount(counts.permanentDelegates)) ||
    (counts.partial !== undefined && typeof counts.partial !== "boolean");
  const n = (v: number | undefined) => (isXrayCount(v) ? v : 0);
  const partial = unknown || counts.partial === true;
  const permanentDelegates = n(counts.permanentDelegates);
  const delegates = Math.min(45, n(counts.delegates) * 15);
  const spam = Math.min(20, n(counts.spam) * 2);
  const empty = Math.min(10, n(counts.empty) * 1);
  const score = 100 - delegates - spam - empty;
  const issues =
    [counts.delegates, counts.spam, counts.empty, permanentDelegates].filter((v) => n(v) > 0).length + (partial ? 1 : 0);
  const grade = capSpotless(gradeFor(score), issues);
  return { score, grade, title: xrayTitle(grade, { partial, permanentDelegates }), deductions: { delegates, spam, empty } };
}

/** Grade and title as shown next to the checks: never "Spotless" while any check is open or unfinished. */
export function displayScore(score: XrayScore, issues: number, partial = false, permanentDelegates = 0): XrayScore {
  const unknown = !isXrayCount(issues) || typeof partial !== "boolean" || !isXrayCount(permanentDelegates) || !(score.grade in GRADE_TITLES);
  const checkedPartial = unknown || partial === true;
  const pd = isXrayCount(permanentDelegates) ? permanentDelegates : 0;
  const base = score.grade in GRADE_TITLES ? score.grade : "A";
  const grade = capSpotless(base, (isXrayCount(issues) ? issues : 0) + (checkedPartial ? 1 : 0) + (pd > 0 ? 1 : 0));
  const title = xrayTitle(grade, { partial: checkedPartial, permanentDelegates: pd });
  return grade === score.grade && title === score.title ? score : { ...score, grade, title };
}

// ---------- parsing ----------

function rawToUi(raw: string, decimals: number): number {
  try {
    return Number(BigInt(raw)) / 10 ** decimals;
  } catch {
    return 0;
  }
}

function parsedTokenAmount(value: unknown, expectedDecimals?: number): { raw: string; decimals: number; ui: number } | null {
  const rec = asRecord(value);
  if (!rec || typeof rec.amount !== "string" || !/^\d+$/.test(rec.amount)) return null;
  if (!isXrayCount(rec.decimals) || rec.decimals > 255 || (expectedDecimals !== undefined && rec.decimals !== expectedDecimals)) return null;
  const positive = BigInt(rec.amount) > 0n;
  let ui: number;
  if (rec.uiAmount === undefined || rec.uiAmount === null) {
    ui = rawToUi(rec.amount, rec.decimals);
    if (positive && (!Number.isFinite(ui) || ui <= 0)) ui = Number.MAX_VALUE;
  } else if (typeof rec.uiAmount === "number" && Number.isFinite(rec.uiAmount) && rec.uiAmount >= 0 && (rec.uiAmount > 0) === positive) {
    ui = rec.uiAmount;
  } else return null;
  return { raw: rec.amount, decimals: rec.decimals, ui };
}

/**
 * getTokenAccountsByOwner (jsonParsed) → one row per token account, keeping delegate info. Null for any
 * successful-looking answer that is not exactly that shape: dropping a malformed row, or reading a missing
 * amount/delegate as zero, could erase the very account the grade is about. The loader retries, then
 * returns an ungraded incomplete report.
 */
export function parseXrayTokenAccounts(rpc: unknown, program: "token" | "token-2022"): XrayTokenAccount[] | null {
  const result = asRecord(asRecord(rpc)?.result);
  if (!result || !Array.isArray(result.value)) return null;
  const rows: XrayTokenAccount[] = [];
  const seen = new Set<string>();
  for (const item of result.value) {
    const rec = asRecord(item);
    const pubkey = asString(rec?.pubkey);
    const account = asRecord(rec?.account);
    const parsed = asRecord(asRecord(account?.data)?.parsed);
    const info = asRecord(parsed?.info);
    const mint = asString(info?.mint);
    const state = asString(info?.state);
    if (!pubkey || seen.has(pubkey) || !account || !isXrayCount(account.lamports) || !parsed || !info || !mint || !state) return null;
    if (parsed.type !== undefined && parsed.type !== "account") return null;
    const expectedOwner = program === "token" ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID;
    if (account.owner !== undefined && account.owner !== expectedOwner) return null;
    const tokenAmount = parsedTokenAmount(info.tokenAmount);
    if (!tokenAmount) return null;
    let delegate: string | null = null;
    let delegatedAmount = 0;
    if (info.delegate === undefined || info.delegate === null) {
      if (info.delegatedAmount !== undefined && info.delegatedAmount !== null) return null;
    } else {
      delegate = asString(info.delegate);
      const delegated = delegate ? parsedTokenAmount(info.delegatedAmount, tokenAmount.decimals) : null;
      if (!delegate || !delegated) return null;
      delegatedAmount = delegated.ui;
    }
    seen.add(pubkey);
    rows.push({
      pubkey,
      mint,
      program,
      amount: tokenAmount.ui,
      rawAmount: tokenAmount.raw,
      decimals: tokenAmount.decimals,
      lamports: account.lamports,
      delegate,
      delegatedAmount,
      state,
      closeBlocked: closeBlockedFor(info),
    });
  }
  return rows;
}
function hasPositiveRaw(raw: string): boolean {
  try {
    return BigInt(raw) > 0n;
  } catch {
    return false;
  }
}

export function isActiveDelegate(account: XrayTokenAccount): boolean {
  return Boolean(account.delegate) && account.delegatedAmount > 0;
}

export function isEmptyAccount(account: XrayTokenAccount): boolean {
  return !hasPositiveRaw(account.rawAmount);
}

// ---------- spam ----------

const SPAM_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /https?:\/\//i, reason: "link in name" },
  { re: /\bwww\./i, reason: "link in name" },
  { re: /\b[a-z0-9-]{2,}\.(com|io|xyz|net|org|app|fun|site|live|gift|claim|top|pro|info|link|cc|me)\b/i, reason: "link in name" },
  { re: /\bclaim/i, reason: "“claim” bait" },
  { re: /\bairdrop/i, reason: "“airdrop” bait" },
  { re: /\bvisit\b/i, reason: "“visit” bait" },
];

/** The reason a token name/symbol looks like a spam lure, or null. */
export function spamNameReason(...texts: Array<string | null | undefined>): string | null {
  for (const text of texts) {
    if (!text) continue;
    for (const pattern of SPAM_PATTERNS) if (pattern.re.test(text)) return pattern.reason;
  }
  return null;
}

export type MintInfo = { symbol: string | null; name: string | null; hasMetadata: boolean; priced: boolean; known: boolean };

/**
 * Conservative: flags a non-empty account when its name/symbol carries a lure (link, claim, airdrop, visit),
 * or when the mint has neither metadata nor a market price and isn't a known token.
 */
export function spamReason(info: MintInfo | undefined): string | null {
  if (info?.known) return null;
  const byName = spamNameReason(info?.name, info?.symbol);
  if (byName) return byName;
  if (!info || (!info.hasMetadata && !info.priced)) return "no metadata or price";
  return null;
}

// ---------- report pieces ----------

export function classifyAccounts(
  accounts: XrayTokenAccount[],
  mints: Map<string, MintInfo>,
): { delegates: XrayDelegate[]; spam: XraySpam[]; empty: XrayEmpty[] } {
  const delegates: XrayDelegate[] = [];
  const spam: XraySpam[] = [];
  const empty: XrayEmpty[] = [];
  for (const account of accounts) {
    const info = mints.get(account.mint);
    if (isActiveDelegate(account)) {
      delegates.push({
        account: account.pubkey,
        mint: account.mint,
        symbol: info?.symbol ?? null,
        delegate: account.delegate!,
        delegatedAmount: account.delegatedAmount,
        program: account.program,
      });
    }
    if (isEmptyAccount(account)) {
      empty.push({
        account: account.pubkey,
        mint: account.mint,
        symbol: info?.symbol ?? null,
        // Can't-close rent is not reclaimable by the owner: never in the headline total.
        rentSol: !account.closeBlocked && account.lamports > 0 ? account.lamports / 1e9 : 0,
        closeBlocked: account.closeBlocked ?? null,
      });
      continue;
    }
    const reason = spamReason(info);
    if (reason) spam.push({ account: account.pubkey, mint: account.mint, symbol: info?.symbol ?? null, name: info?.name ?? null, reason, ...(!account.closeBlocked && account.lamports > 0 ? { rentSol: account.lamports / 1e9 } : {}) });
  }
  return { delegates, spam, empty };
}

export type SignatureRow = { signature: string; blockTime: number | null };

export function parseSignatures(rpc: unknown): SignatureRow[] {
  return asArray(asRecord(rpc)?.result)
    .map((item) => {
      const rec = asRecord(item);
      const signature = asString(rec?.signature);
      return signature ? { signature, blockTime: asNumber(rec?.blockTime) } : null;
    })
    .filter((row): row is SignatureRow => row !== null);
}

export type TxSummary = {
  feeLamports: number;
  feePayer: string | null;
  mintsTouched: string[];
  /** First signature and block time, when the payload carries them (both getTransaction and the batch call do). */
  signature?: string;
  blockTime?: number | null;
};

/** getTransaction (jsonParsed) → fee, fee payer, and the mints whose balance changed for `owner`. */
export function parseTransaction(rpc: unknown, owner: string): TxSummary | null {
  const result = asRecord(asRecord(rpc)?.result);
  if (!result) return null;
  const meta = asRecord(result.meta);
  const transaction = asRecord(result.transaction);
  const keys = asArray(asRecord(transaction?.message)?.accountKeys);
  const first = keys[0];
  const feePayer = asString(first) ?? asString(asRecord(first)?.pubkey);
  const balances = new Map<string, { pre: number; post: number }>();
  const read = (list: unknown, side: "pre" | "post") => {
    for (const item of asArray(list)) {
      const rec = asRecord(item);
      if (asString(rec?.owner) !== owner) continue;
      const mint = asString(rec?.mint);
      if (!mint) continue;
      const ui = asRecord(rec?.uiTokenAmount);
      const amount = asNumber(ui?.uiAmount) ?? rawToUi(asString(ui?.amount) ?? "0", asNumber(ui?.decimals) ?? 0);
      const row = balances.get(mint) ?? { pre: 0, post: 0 };
      row[side] += amount;
      balances.set(mint, row);
    }
  };
  read(meta?.preTokenBalances, "pre");
  read(meta?.postTokenBalances, "post");
  const mintsTouched = [...balances.entries()].filter(([, v]) => Math.abs(v.post - v.pre) > 0).map(([mint]) => mint);
  const summary: TxSummary = { feeLamports: asNumber(meta?.fee) ?? 0, feePayer, mintsTouched };
  const signature = asString(asArray(transaction?.signatures)[0]);
  if (signature) {
    summary.signature = signature;
    summary.blockTime = asNumber(result.blockTime) ?? null;
  }
  return summary;
}

/** Newest first; rows without a time sort last. */
function byNewest(a: XrayTxRef, b: XrayTxRef): number {
  return (b.blockTime ?? -Infinity) - (a.blockTime ?? -Infinity);
}

/** Signatures on one UTC day (YYYY-MM-DD), newest first, capped. */
export function busiestDayList(signatures: SignatureRow[], date: string, cap = XRAY_STAT_LIST_CAP): XrayTxRef[] {
  return signatures
    .filter((row) => row.blockTime !== null && row.blockTime > 0 && new Date(row.blockTime * 1000).toISOString().slice(0, 10) === date)
    .map((row) => ({ signature: row.signature, blockTime: row.blockTime }))
    .sort(byNewest)
    .slice(0, cap);
}

/** Transactions `address` paid the fee for, highest fee first (newest first on ties), capped. */
export function paidTxList(address: string, txs: Array<TxSummary | null>, cap = XRAY_STAT_LIST_CAP): XrayTxRef[] {
  return txs
    .filter((tx): tx is TxSummary & { signature: string } => Boolean(tx?.signature) && tx!.feePayer === address)
    .map((tx) => ({ signature: tx.signature, blockTime: tx.blockTime ?? null, feeLamports: tx.feeLamports }))
    .sort((a, b) => b.feeLamports - a.feeLamports || byNewest(a, b))
    .slice(0, cap);
}

/** Transactions that changed `mint`'s balance for the wallet, newest first, capped. */
export function mintTxList(mint: string, txs: Array<TxSummary | null>, cap = XRAY_STAT_LIST_CAP): XrayTxRef[] {
  return txs
    .filter((tx): tx is TxSummary & { signature: string } => Boolean(tx?.signature) && tx!.mintsTouched.includes(mint))
    .map((tx) => ({ signature: tx.signature, blockTime: tx.blockTime ?? null }))
    .sort(byNewest)
    .slice(0, cap);
}

/** The oldest signature with a block time, or null. */
export function earliestTxRef(signatures: SignatureRow[]): XrayTxRef | null {
  let oldest: SignatureRow | null = null;
  for (const row of signatures) {
    if (row.blockTime === null || row.blockTime <= 0) continue;
    if (!oldest || row.blockTime < (oldest.blockTime as number)) oldest = row;
  }
  return oldest ? { signature: oldest.signature, blockTime: oldest.blockTime } : null;
}

const WSOL = "So11111111111111111111111111111111111111112";

export function computeStats(input: {
  address: string;
  signatures: SignatureRow[];
  signatureLimit: number;
  txs: Array<TxSummary | null>;
  symbols?: Map<string, string | null>;
}): XrayStats {
  const times = input.signatures.map((row) => row.blockTime).filter((t): t is number => t !== null && t > 0);
  const oldest = times.length ? Math.min(...times) : null;
  const days = new Map<string, number>();
  for (const t of times) {
    const date = new Date(t * 1000).toISOString().slice(0, 10);
    days.set(date, (days.get(date) ?? 0) + 1);
  }
  let busiestDay: XrayStats["busiestDay"] = null;
  for (const [date, count] of days) if (!busiestDay || count > busiestDay.count) busiestDay = { date, count };

  let feesLamports = 0;
  let paidTxs = 0;
  const traded = new Map<string, number>();
  for (const tx of input.txs) {
    if (!tx) continue;
    if (tx.feePayer === input.address) {
      feesLamports += tx.feeLamports;
      paidTxs += 1;
    }
    for (const mint of tx.mintsTouched) if (mint !== WSOL) traded.set(mint, (traded.get(mint) ?? 0) + 1);
  }
  let mostTraded: XrayStats["mostTraded"] = null;
  for (const [mint, count] of traded) {
    if (!mostTraded || count > mostTraded.count) mostTraded = { mint, symbol: input.symbols?.get(mint) ?? null, count };
  }
  return {
    scannedTxs: input.signatures.length,
    feeTxs: input.txs.filter(Boolean).length,
    paidTxs,
    feesSol: feesLamports / 1e9,
    oldestTxAt: oldest !== null ? oldest * 1000 : null,
    oldestIsFirst: input.signatures.length < input.signatureLimit,
    busiestDay,
    mostTraded,
    busiestDayTxs: busiestDay ? busiestDayList(input.signatures, busiestDay.date) : [],
    paidTxList: paidTxList(input.address, input.txs),
    mostTradedTxs: mostTraded ? mintTxList(mostTraded.mint, input.txs) : [],
    earliestTx: earliestTxRef(input.signatures),
    year: computeYearStats(input.signatures, input.signatureLimit),
  };
}

// ---------- forgotten stake (native stake accounts) ----------

export const XRAY_STAKE_PROGRAM_ID = "Stake11111111111111111111111111111111111111";
/** StakeStateV2 is always 200 bytes. */
export const STAKE_ACCOUNT_SIZE = 200;
/** Meta.authorized.staker / withdrawer byte offsets inside StakeStateV2 (after the u32 tag + u64 rent reserve). */
export const STAKE_STAKER_OFFSET = 12;
export const STAKE_WITHDRAWER_OFFSET = 44;
/** Most stake accounts one scan lists (per authority filter). */
export const XRAY_STAKE_ACCOUNT_CAP = 200;
const U64_MAX = 18_446_744_073_709_551_615n;

/**
 * active / activating: delegated and earning (or about to). deactivating: cooling down this epoch.
 * inactive: not delegated or fully cooled down; its SOL can be withdrawn (unless a lockup is in force).
 */
export type XrayStakeState = "active" | "activating" | "deactivating" | "inactive";

export type XrayStakeAccount = {
  address: string;
  state: XrayStakeState;
  lamports: number;
  voter?: string;
  /** Epoch the account becomes withdrawable (end of cooldown, or the lockup epoch), when known and in the future. */
  epochReadyAt?: number;
  /** A lockup is in force: only the lockup custodian could withdraw before it ends. */
  lockup: boolean;
  /** Lockup end as a unix time (seconds) when the lockup is time-based and in the future. */
  lockupUntil?: number;
  staker: string;
  withdrawer: string;
  /** True only when state is inactive, no lockup is in force, and the scanned address is the withdraw authority. */
  withdrawable: boolean;
};

export type StakeClock = { epoch: number; unixTimestamp: number };

export const SYSVAR_CLOCK_ADDRESS = "SysvarC1ock11111111111111111111111111111111";

/** Clock sysvar: slot u64, epoch_start_timestamp i64, epoch u64, leader_schedule_epoch u64, unix_timestamp i64. */
export type ChainClock = StakeClock & { epochStartTimestamp: number };

export function parseClockSysvar(data: Uint8Array): ChainClock | null {
  if (data.length < 40) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const epoch = view.getBigUint64(16, true);
  const start = view.getBigInt64(8, true);
  const unix = view.getBigInt64(32, true);
  if (epoch > BigInt(Number.MAX_SAFE_INTEGER) || unix <= 0n) return null;
  return { epoch: Number(epoch), epochStartTimestamp: Number(start), unixTimestamp: Number(unix) };
}

/** getAccountInfo (base64) on the Clock sysvar → clock, or null. */
export function parseClockAccountInfo(rpc: unknown): ChainClock | null {
  const value = asRecord(asRecord(asRecord(rpc)?.result)?.value);
  const b64 = asString(asArray(value?.data)[0]);
  const bytes = b64 ? b64ToBytes(b64) : null;
  return bytes ? parseClockSysvar(bytes) : null;
}

/**
 * Pure stake state rules (mirrors the Stake program for the common case):
 * - Initialized (tag 1, never delegated): inactive.
 * - Delegated, deactivation epoch = u64::MAX: active once current epoch > activation epoch, else activating.
 * - Delegated and deactivated in the epoch it was activated: never effective, inactive from that epoch.
 * - Delegated, deactivation epoch D: deactivating while epoch <= D, inactive after. (A network-wide cooldown
 *   rate limit can stretch this past D+1 for huge deactivations; the wallet simulates before signing, so a
 *   withdraw that the chain would refuse is never sent.)
 */
export function classifyStakeState(tag: number, activationEpoch: bigint, deactivationEpoch: bigint, currentEpoch: number): XrayStakeState {
  if (tag === 1) return "inactive";
  const now = BigInt(currentEpoch);
  if (deactivationEpoch === U64_MAX) return now > activationEpoch ? "active" : "activating";
  if (activationEpoch === deactivationEpoch) return now >= deactivationEpoch ? "inactive" : "activating";
  return now > deactivationEpoch ? "inactive" : "deactivating";
}

/** Lockup is in force when its time or epoch is still ahead (and no custodian signs, which SolPortal never does). */
export function lockupInForce(unixTimestamp: bigint, epoch: bigint, clock: StakeClock): boolean {
  return unixTimestamp > BigInt(clock.unixTimestamp) || epoch > BigInt(clock.epoch);
}

function b64ToBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** One raw StakeStateV2 account → a report row. Null for anything that isn't Initialized or Stake. */
export function parseStakeAccountData(
  address: string,
  data: Uint8Array,
  lamports: number,
  owner: string,
  clock: StakeClock,
): XrayStakeAccount | null {
  if (data.length < STAKE_ACCOUNT_SIZE) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = view.getUint32(0, true);
  if (tag !== 1 && tag !== 2) return null;
  const staker = base58Encode(data.slice(STAKE_STAKER_OFFSET, STAKE_STAKER_OFFSET + 32));
  const withdrawer = base58Encode(data.slice(STAKE_WITHDRAWER_OFFSET, STAKE_WITHDRAWER_OFFSET + 32));
  const lockTs = view.getBigInt64(76, true);
  const lockEpoch = view.getBigUint64(84, true);
  const locked = lockupInForce(lockTs, lockEpoch, clock);
  const activation = tag === 2 ? view.getBigUint64(164, true) : 0n;
  const deactivation = tag === 2 ? view.getBigUint64(172, true) : U64_MAX;
  const state = classifyStakeState(tag, activation, deactivation, clock.epoch);
  const row: XrayStakeAccount = {
    address,
    state,
    lamports,
    lockup: locked,
    staker,
    withdrawer,
    withdrawable: state === "inactive" && !locked && withdrawer === owner,
  };
  if (tag === 2) row.voter = base58Encode(data.slice(124, 156));
  let ready: bigint | null = null;
  if (state === "deactivating") ready = deactivation + 1n;
  if (locked && lockEpoch > BigInt(clock.epoch)) ready = ready === null || lockEpoch > ready ? lockEpoch : ready;
  if (ready !== null && ready <= BigInt(Number.MAX_SAFE_INTEGER)) row.epochReadyAt = Number(ready);
  if (locked && lockTs > BigInt(clock.unixTimestamp) && lockTs <= BigInt(Number.MAX_SAFE_INTEGER)) row.lockupUntil = Number(lockTs);
  return row;
}

/** getProgramAccounts (base64) → rows, deduped by address across the staker and withdrawer queries. */
export function parseStakeProgramAccounts(rpcs: unknown[], owner: string, clock: StakeClock): XrayStakeAccount[] {
  const seen = new Map<string, XrayStakeAccount>();
  for (const rpc of rpcs) {
    for (const item of asArray(asRecord(rpc)?.result)) {
      const rec = asRecord(item);
      const pubkey = asString(rec?.pubkey);
      const account = asRecord(rec?.account);
      if (!pubkey || !account || seen.has(pubkey)) continue;
      if (asString(account.owner) && asString(account.owner) !== XRAY_STAKE_PROGRAM_ID) continue;
      const b64 = asString(asArray(account.data)[0]);
      const bytes = b64 ? b64ToBytes(b64) : null;
      if (!bytes) continue;
      const row = parseStakeAccountData(pubkey, bytes, asNumber(account.lamports) ?? 0, owner, clock);
      if (row && (row.withdrawer === owner || row.staker === owner)) seen.set(pubkey, row);
    }
  }
  const order: Record<XrayStakeState, number> = { inactive: 0, deactivating: 1, activating: 2, active: 3 };
  return [...seen.values()].sort((a, b) => Number(b.withdrawable) - Number(a.withdrawable) || order[a.state] - order[b.state] || b.lamports - a.lamports);
}

export function withdrawableStakeSol(rows: XrayStakeAccount[]): number {
  return rows.filter((r) => r.withdrawable).reduce((sum, r) => sum + r.lamports, 0) / 1e9;
}

// ---------- Marinade delayed-unstake tickets ----------
// Verified against Marinade's official sources (see PR): program id from declare_id! in
// marinade-finance/liquid-staking-program programs/marinade-finance/src/lib.rs and MarinadeConfig in
// marinade-ts-sdk; TicketAccountData { state_address, beneficiary, lamports_amount: u64, created_epoch: u64 }
// after the 8-byte Anchor discriminator; beneficiary filter at 8 + 32 exactly as the SDK's
// getDelayedUnstakeTickets; claim due rules from instructions/delayed_unstake/claim.rs.

export const MARINADE_PROGRAM_ID = "MarBmsSgKXdrN1egZf5sqe1TMai9K1rChYNDJgjq7aD";
export const MARINADE_STATE_ADDRESS = "8szGkuLTAux9XMgZ2vtY39jVSowEcpBfFfD8hXSEqdGC";
/** sha256("account:TicketAccountData")[0..8]; same bytes as TICKET_ACCOUNT_DISCRIMINATOR in marinade-ts-sdk. */
export const MARINADE_TICKET_DISCRIMINATOR = Uint8Array.from([133, 77, 18, 98, 211, 1, 231, 3]);
export const MARINADE_TICKET_BENEFICIARY_OFFSET = 8 + 32;
export const MARINADE_TICKET_SIZE = 8 + 32 + 32 + 8 + 8;
/** claim.rs: WAIT_EPOCHS = 1, EXTRA_WAIT_SECONDS = 30 * 60 into the due epoch. */
export const MARINADE_WAIT_EPOCHS = 1;
export const MARINADE_EXTRA_WAIT_SECONDS = 30 * 60;
export const XRAY_TICKET_CAP = 100;

export function marinadeTicketDiscriminatorB58(): string {
  return base58Encode(MARINADE_TICKET_DISCRIMINATOR);
}

export type XrayUnstakeTicket = {
  address: string;
  protocol: "marinade";
  lamports: number;
  createdEpoch: number;
  /** First epoch the ticket can be claimed (plus 30 minutes into it). */
  readyEpoch: number;
  claimable: boolean;
};

/**
 * Claimable when the ticket is unused, belongs to Marinade's main state, and is due: epoch >= created + 1, and
 * at least 30 minutes into that epoch when it is exactly created + 1. Unknown time into the epoch counts as not
 * yet. Marinade can still refuse a due ticket if its reserve is short; the wallet simulates first.
 */
export function marinadeTicketClaimable(t: { lamports: number; createdEpoch: number }, epoch: number, secondsIntoEpoch: number | null): boolean {
  if (!(t.lamports > 0)) return false;
  const due = t.createdEpoch + MARINADE_WAIT_EPOCHS;
  if (epoch < due) return false;
  if (epoch > due) return true;
  return secondsIntoEpoch !== null && secondsIntoEpoch >= MARINADE_EXTRA_WAIT_SECONDS;
}

export function parseMarinadeTicketData(address: string, data: Uint8Array, beneficiary: string, epoch: number, secondsIntoEpoch: number | null): XrayUnstakeTicket | null {
  if (data.length < MARINADE_TICKET_SIZE) return null;
  for (let i = 0; i < 8; i++) if (data[i] !== MARINADE_TICKET_DISCRIMINATOR[i]) return null;
  if (base58Encode(data.slice(8, 40)) !== MARINADE_STATE_ADDRESS) return null;
  if (base58Encode(data.slice(40, 72)) !== beneficiary) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const lamports = view.getBigUint64(72, true);
  const created = view.getBigUint64(80, true);
  if (lamports === 0n || lamports > BigInt(Number.MAX_SAFE_INTEGER) || created > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const row = { lamports: Number(lamports), createdEpoch: Number(created) };
  return {
    address,
    protocol: "marinade",
    ...row,
    readyEpoch: row.createdEpoch + MARINADE_WAIT_EPOCHS,
    claimable: marinadeTicketClaimable(row, epoch, secondsIntoEpoch),
  };
}

/** Raw ticket rows (before the claimable check), so the loader can decide whether it needs the epoch start time. */
export function parseMarinadeTickets(rpc: unknown, beneficiary: string, epoch: number, secondsIntoEpoch: number | null): XrayUnstakeTicket[] {
  const rows: XrayUnstakeTicket[] = [];
  for (const item of asArray(asRecord(rpc)?.result)) {
    const rec = asRecord(item);
    const pubkey = asString(rec?.pubkey);
    const account = asRecord(rec?.account);
    if (!pubkey || !account) continue;
    if (asString(account.owner) && asString(account.owner) !== MARINADE_PROGRAM_ID) continue;
    const b64 = asString(asArray(account.data)[0]);
    const bytes = b64 ? b64ToBytes(b64) : null;
    if (!bytes) continue;
    const row = parseMarinadeTicketData(pubkey, bytes, beneficiary, epoch, secondsIntoEpoch);
    if (row) rows.push(row);
  }
  return rows.sort((a, b) => Number(b.claimable) - Number(a.claimable) || b.lamports - a.lamports);
}

export function claimableTicketSol(rows: XrayUnstakeTicket[]): number {
  return rows.filter((r) => r.claimable).reduce((sum, r) => sum + r.lamports, 0) / 1e9;
}

// ---------- Token-2022 permanent delegates ----------

export type XrayPermanentDelegate = { account: string; mint: string; symbol: string | null; delegate: string };

/**
 * getMultipleAccounts (jsonParsed) on Token-2022 mints → mint → permanent delegate address. Null unless
 * every requested mint is answered in order with a parsed mint and a well-formed extension list: a missing
 * account, a non-array list or a malformed permanentDelegate state is unchecked, never "no issuer control".
 * An extension whose delegate is explicitly null carries no delegate and stays valid.
 */
export function parsePermanentDelegates(rpc: unknown, mints: string[]): Map<string, string> | null {
  const result = asRecord(asRecord(rpc)?.result);
  if (!result || !Array.isArray(result.value) || result.value.length !== mints.length) return null;
  const out = new Map<string, string>();
  for (const [i, item] of result.value.entries()) {
    const mint = mints[i];
    const account = asRecord(item);
    const parsed = asRecord(asRecord(account?.data)?.parsed);
    const info = asRecord(parsed?.info);
    if (!mint || !account || !parsed || !info || !Array.isArray(info.extensions)) return null;
    if (parsed.type !== undefined && parsed.type !== "mint") return null;
    if (account.owner !== undefined && account.owner !== TOKEN_2022_PROGRAM_ID) return null;
    const seen = new Set<string>();
    for (const ext of info.extensions) {
      const rec = asRecord(ext);
      const name = asString(rec?.extension);
      if (!rec || !name || /unparseable/i.test(name) || seen.has(name) || (rec.state !== undefined && rec.state !== null && !asRecord(rec.state))) return null;
      seen.add(name);
      if (name !== "permanentDelegate") continue;
      const state = asRecord(rec.state);
      if (!state || !("delegate" in state)) return null;
      if (state.delegate === null) continue;
      const delegate = asString(state.delegate);
      if (!delegate) return null;
      out.set(mint, delegate);
    }
  }
  return out;
}
export function permanentDelegateRows(
  accounts: XrayTokenAccount[],
  delegates: Map<string, string>,
  symbols: Map<string, string | null>,
): XrayPermanentDelegate[] {
  return accounts
    .filter((a) => a.program === "token-2022" && !isEmptyAccount(a) && delegates.has(a.mint))
    .map((a) => ({ account: a.pubkey, mint: a.mint, symbol: symbols.get(a.mint) ?? null, delegate: delegates.get(a.mint)! }));
}

// ---------- is this a wallet? ----------

export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

export type NotWalletKind = "program" | "mint" | "token-account" | "token-program-account" | "pda" | "program-owned";

export type AddressVerdict = { kind: "wallet"; exists: boolean } | { kind: "not-wallet"; type: NotWalletKind; message: string };

export const NOT_WALLET_MESSAGES: Record<NotWalletKind, string> = {
  program: "That's a program, not a wallet. Paste a wallet address.",
  mint: "That's a token mint, not a wallet. Paste a wallet address.",
  "token-account": "That's a token account, not a wallet. Paste the wallet address that owns it.",
  "token-program-account": "That's a token mint/program/token account, not a wallet. Paste a wallet address.",
  pda: "That's a program-derived address, not a wallet. Paste a wallet address.",
  "program-owned": "That's an account owned by a program, not a wallet. Paste a wallet address.",
};

function notWallet(type: NotWalletKind): AddressVerdict {
  return { kind: "not-wallet", type, message: NOT_WALLET_MESSAGES[type] };
}

/** True when the address is an Ed25519 public key (a keypair could sign for it), false for PDAs. */
export function isOnCurveAddress(address: string): boolean {
  try {
    return isOnCurve(base58Decode(address));
  } catch {
    return false;
  }
}

const MINT_SIZE = 82;
const TOKEN_ACCOUNT_SIZE = 165;

/**
 * Decides from getAccountInfo (base64, dataSlice {offset: 165, length: 1}) whether an address is a wallet.
 * Wallets are on-curve and either System-owned or not created yet. Executable accounts are programs; accounts
 * owned by SPL Token / Token-2022 are mints or token accounts; any other owner means a program data account.
 */
export function classifyAddressAccount(rpc: unknown, address: string): AddressVerdict {
  const value = asRecord(asRecord(asRecord(rpc)?.result)?.value);
  if (!value) return isOnCurveAddress(address) ? { kind: "wallet", exists: false } : notWallet("pda");
  if (value.executable === true) return notWallet("program");
  const owner = asString(value.owner);
  if (owner === TOKEN_PROGRAM_ID || owner === TOKEN_2022_PROGRAM_ID) {
    const space = asNumber(value.space);
    if (space === MINT_SIZE) return notWallet("mint");
    if (space === TOKEN_ACCOUNT_SIZE) return notWallet("token-account");
    if (owner === TOKEN_2022_PROGRAM_ID && space !== null && space > TOKEN_ACCOUNT_SIZE) {
      // Token-2022 extended layouts store the account type (1 mint, 2 token account) at byte 165.
      const data = asArray(value.data);
      const b64 = asString(data[0]);
      const type = b64 ? atob(b64).charCodeAt(0) : undefined;
      if (type === 1) return notWallet("mint");
      if (type === 2) return notWallet("token-account");
    }
    return notWallet("token-program-account");
  }
  if (owner && owner !== SYSTEM_PROGRAM_ID) return notWallet("program-owned");
  if (!isOnCurveAddress(address)) return notWallet("pda");
  return { kind: "wallet", exists: true };
}

/** First 4 + last 4, for the share card. */
export function truncateAddress(address: string): string {
  return address.length > 10 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}

/** Public site link printed on the share card. */
export const XRAY_SITE_URL = "app.solportalwallet.com/xray";
