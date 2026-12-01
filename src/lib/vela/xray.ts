/**
 * Wallet X-ray: pure parsing, spam heuristics, stats and grading. No network I/O.
 * The server loader (xray.server.ts) feeds raw RPC payloads into these helpers.
 */
import { asArray, asNumber, asRecord, asString } from "@/lib/vela/helius-parse";
import { TOKEN_ACCOUNT_RENT_SOL } from "@/lib/vela/incinerator";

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
};

export type XrayReport = {
  address: string;
  generatedAt: number;
  score: XrayScore;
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

/** Start at 100; −15 per active delegate (max −45), −2 per likely-spam token (max −20), −1 per empty account (max −10). Fees never deduct. */
export function gradeWallet(counts: { delegates: number; spam: number; empty: number }): XrayScore {
  const n = (v: number) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  const delegates = Math.min(45, n(counts.delegates) * 15);
  const spam = Math.min(20, n(counts.spam) * 2);
  const empty = Math.min(10, n(counts.empty) * 1);
  const score = 100 - delegates - spam - empty;
  const grade = gradeFor(score);
  return { score, grade, title: GRADE_TITLES[grade], deductions: { delegates, spam, empty } };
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
  };
}

/** First 4 + last 4, for the share card. */
export function truncateAddress(address: string): string {
  return address.length > 10 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}

/** Public site link printed on the share card. */
export const XRAY_SITE_URL = "solportal-wallet.vercel.app/xray";
