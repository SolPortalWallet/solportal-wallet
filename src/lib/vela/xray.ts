// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet X-ray: pure parsing, spam heuristics, stats and grading. No network I/O.
 * The server loader (xray.server.ts) feeds raw RPC payloads into these helpers.
 */
import { asArray, asNumber, asRecord, asString } from "@/lib/vela/helius-parse";
import { TOKEN_ACCOUNT_RENT_SOL } from "@/lib/vela/incinerator";
import { base58Decode } from "@/lib/vela/crypto";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, isOnCurve } from "@/lib/vela/pda";

export const XRAY_DISCLAIMER = "A guide, not a security guarantee. Currently in beta.";
export const XRAY_FEE_TX_LIMIT = 100;
export const XRAY_SIGNATURE_LIMIT = 1000;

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
};

export type XrayDelegate = {
  account: string;
  mint: string;
  symbol: string | null;
  delegate: string;
  delegatedAmount: number;
  program: "token" | "token-2022";
};

export type XraySpam = { account: string; mint: string; symbol: string | null; name: string | null; reason: string };
export type XrayEmpty = { account: string; mint: string; symbol: string | null; rentSol: number };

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
  /** This calendar year (UTC) from the signature scan, for Wallet Wrapped. `capped`: the scan hit its limit inside the year. */
  year?: XrayYearStats;
};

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
  notes: string[];
  tokenAccounts: number;
  delegates: XrayDelegate[];
  spam: XraySpam[];
  empty: XrayEmpty[];
  emptyRentSol: number;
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
 * "A+" (Spotless) only when all three checks are clear. A wallet that scores 95+ but still has a spam token or an
 * empty account is an "A": the page would otherwise say "Spotless" next to "1 of 3 checks need a look".
 */
export function capSpotless(grade: XrayGrade, issues: number): XrayGrade {
  return grade === "A+" && issues > 0 ? "A" : grade;
}

/** Start at 100; −15 per active delegate (max −45), −2 per likely-spam token (max −20), −1 per empty account (max −10). Fees never deduct. */
export function gradeWallet(counts: { delegates: number; spam: number; empty: number }): XrayScore {
  const n = (v: number) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  const delegates = Math.min(45, n(counts.delegates) * 15);
  const spam = Math.min(20, n(counts.spam) * 2);
  const empty = Math.min(10, n(counts.empty) * 1);
  const score = 100 - delegates - spam - empty;
  const issues = [counts.delegates, counts.spam, counts.empty].filter((v) => n(v) > 0).length;
  const grade = capSpotless(gradeFor(score), issues);
  return { score, grade, title: GRADE_TITLES[grade], deductions: { delegates, spam, empty } };
}

/** Grade and title as shown next to "N of 3 checks need a look": never "Spotless" while any check is open. */
export function displayScore(score: XrayScore, issues: number): XrayScore {
  const grade = capSpotless(score.grade, issues);
  return grade === score.grade ? score : { ...score, grade, title: GRADE_TITLES[grade] };
}

// ---------- parsing ----------

function rawToUi(raw: string, decimals: number): number {
  try {
    return Number(BigInt(raw)) / 10 ** decimals;
  } catch {
    return 0;
  }
}

/** getTokenAccountsByOwner (jsonParsed) → one row per token account, keeping delegate info. */
export function parseXrayTokenAccounts(rpc: unknown, program: "token" | "token-2022"): XrayTokenAccount[] {
  const rows: XrayTokenAccount[] = [];
  const root = asRecord(rpc);
  const list = asArray(asRecord(root?.result)?.value ?? root?.result);
  for (const item of list) {
    const rec = asRecord(item);
    const pubkey = asString(rec?.pubkey);
    const account = asRecord(rec?.account);
    const info = asRecord(asRecord(asRecord(account?.data)?.parsed)?.info);
    const mint = asString(info?.mint);
    if (!pubkey || !info || !mint) continue;
    const tokenAmount = asRecord(info.tokenAmount);
    const decimals = asNumber(tokenAmount?.decimals) ?? 0;
    const rawAmount = asString(tokenAmount?.amount) ?? "0";
    const delegated = asRecord(info.delegatedAmount);
    const delegatedRaw = asString(delegated?.amount) ?? "0";
    rows.push({
      pubkey,
      mint,
      program,
      amount: asNumber(tokenAmount?.uiAmount) ?? rawToUi(rawAmount, decimals),
      rawAmount,
      decimals,
      lamports: asNumber(account?.lamports) ?? 0,
      delegate: asString(info.delegate),
      delegatedAmount: asNumber(delegated?.uiAmount) ?? rawToUi(delegatedRaw, decimals),
      state: asString(info.state),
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
        rentSol: account.lamports > 0 ? account.lamports / 1e9 : TOKEN_ACCOUNT_RENT_SOL,
      });
      continue;
    }
    const reason = spamReason(info);
    if (reason) spam.push({ account: account.pubkey, mint: account.mint, symbol: info?.symbol ?? null, name: info?.name ?? null, reason });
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

export type TxSummary = { feeLamports: number; feePayer: string | null; mintsTouched: string[] };

/** getTransaction (jsonParsed) → fee, fee payer, and the mints whose balance changed for `owner`. */
export function parseTransaction(rpc: unknown, owner: string): TxSummary | null {
  const result = asRecord(asRecord(rpc)?.result);
  if (!result) return null;
  const meta = asRecord(result.meta);
  const keys = asArray(asRecord(asRecord(result.transaction)?.message)?.accountKeys);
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
  return { feeLamports: asNumber(meta?.fee) ?? 0, feePayer, mintsTouched };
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
    year: computeYearStats(input.signatures, input.signatureLimit),
  };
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
