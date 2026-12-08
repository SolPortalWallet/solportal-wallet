// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet Activity (read-only): recent transactions of the Mainnet Wallet's address.
 * Pure parsers shared by /api/mainnet-activity and tests. No network I/O, no keys.
 *
 * The server asks Helius once for the newest transactions (jsonParsed) and classifies each one
 * cheaply from the owner's SOL / token balance changes and the programs it called. When that call
 * isn't available it falls back to getSignaturesForAddress (signature, time, status only).
 */
import { asArray, asNumber, asRecord, asString } from "@/lib/vela/helius-parse";
import { lstByMint } from "@/lib/vela/mainnet-stake";
import { tokenByMint } from "@/lib/vela/tokens";

export const MAINNET_ACTIVITY_LIMIT = 25;

export const WSOL = "So11111111111111111111111111111111111111112";
export const JUPITER_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const TOKEN_PROGRAMS = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);
const SYSTEM = "11111111111111111111111111111111";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xQWsoEbuCk5ndXsxw";
const MEMO = new Set(["MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo"]);

export type ActivityKind = "send" | "receive" | "swap" | "stake" | "unstake" | "cleanup" | "app" | "other";

export type ActivityTokenChange = { mint: string; symbol: string | null; delta: number };

export type MainnetActivityItem = {
  signature: string;
  /** ms since epoch, or null when the cluster has no block time. */
  at: number | null;
  ok: boolean;
  kind: ActivityKind;
  title: string;
  /** SOL change for the owner, excluding the network fee when the owner paid it. Null when unparsed. */
  solDelta: number | null;
  tokens: ActivityTokenChange[];
  /** Network fee in SOL when the owner paid it. */
  feeSol: number | null;
};

export type MainnetActivityResponse = {
  address: string;
  items: MainnetActivityItem[];
  /** False when only signatures could be read (no types). */
  parsed: boolean;
};

/** One getSignaturesForAddress row -> an unparsed item. */
export function itemFromSignature(raw: unknown): MainnetActivityItem | null {
  const rec = asRecord(raw);
  const signature = asString(rec?.signature);
  if (!rec || !signature) return null;
  const blockTime = asNumber(rec.blockTime);
  return {
    signature,
    at: blockTime ? blockTime * 1000 : null,
    ok: rec.err === null || rec.err === undefined,
    kind: "other",
    title: rec.err ? "Failed transaction" : "Transaction",
    solDelta: null,
    tokens: [],
    feeSol: null,
  };
}

export function parseSignatureList(rpc: unknown): MainnetActivityItem[] {
  return asArray(asRecord(rpc)?.result)
    .map(itemFromSignature)
    .filter((x): x is MainnetActivityItem => x !== null);
}

function keyOf(entry: unknown): string | null {
  return asString(entry) ?? asString(asRecord(entry)?.pubkey);
}

function symbolFor(mint: string): string | null {
  if (mint === WSOL) return "SOL";
  return lstByMint(mint)?.symbol ?? tokenByMint(mint)?.symbol ?? null;
}

function fmt(n: number): string {
  const abs = Math.abs(n);
  const dp = abs >= 1 ? 4 : abs >= 0.001 ? 6 : 9;
  return abs.toFixed(dp).replace(/0+$/, "").replace(/\.$/, "");
}

function label(c: ActivityTokenChange): string {
  return `${fmt(c.delta)} ${c.symbol ?? `${c.mint.slice(0, 4)}…${c.mint.slice(-4)}`}`;
}

/** Program ids of top-level and inner instructions (jsonParsed or raw with programIdIndex). */
function programsOf(tx: Record<string, unknown>, keys: string[]): Set<string> {
  const out = new Set<string>();
  const message = asRecord(asRecord(tx.transaction)?.message);
  const add = (ix: unknown) => {
    const r = asRecord(ix);
    if (!r) return;
    const id = asString(r.programId) ?? (typeof r.programIdIndex === "number" ? keys[r.programIdIndex] ?? null : null);
    if (id) out.add(id);
  };
  for (const ix of asArray(message?.instructions)) add(ix);
  for (const group of asArray(asRecord(tx.meta)?.innerInstructions)) for (const ix of asArray(asRecord(group)?.instructions)) add(ix);
  return out;
}

/** Instruction "type" names the Token program ran (jsonParsed), e.g. closeAccount, burn. */
function tokenOpsOf(tx: Record<string, unknown>): string[] {
  const message = asRecord(asRecord(tx.transaction)?.message);
  const ops: string[] = [];
  for (const ix of asArray(message?.instructions)) {
    const r = asRecord(ix);
    const pid = asString(r?.programId);
    const type = asString(asRecord(r?.parsed)?.type);
    if (pid && TOKEN_PROGRAMS.has(pid) && type) ops.push(type);
  }
  return ops;
}

/**
 * Classifies one jsonParsed transaction for `owner`. Cheap rules, in order:
 * Jupiter or one token out + another in = swap (SOL <-> pinned LST = stake / unstake);
 * only closeAccount / burn by the Token program = cleanup (Incinerator);
 * otherwise the sign of the SOL / single token change = send / receive; else an app interaction.
 */
export function classifyTransaction(raw: unknown, owner: string): MainnetActivityItem | null {
  const tx = asRecord(raw);
  if (!tx) return null;
  const meta = asRecord(tx.meta);
  const message = asRecord(asRecord(tx.transaction)?.message);
  const signature = asString(asArray(asRecord(tx.transaction)?.signatures)[0]);
  if (!signature) return null;
  const blockTime = asNumber(tx.blockTime);
  const ok = meta ? meta.err === null || meta.err === undefined : true;

  const keys = asArray(message?.accountKeys).map((k) => keyOf(k) ?? "");
  // jsonParsed already lists lookup-table keys; raw v0 messages don't, so append them (writable, then readonly).
  if (keys.length < asArray(meta?.preBalances).length) {
    const loaded = asRecord(meta?.loadedAddresses);
    for (const k of asArray(loaded?.writable)) keys.push(asString(k) ?? "");
    for (const k of asArray(loaded?.readonly)) keys.push(asString(k) ?? "");
  }
  const ownerIndex = keys.indexOf(owner);
  const feeLamports = asNumber(meta?.fee) ?? 0;
  const ownerPaid = keys[0] === owner;

  let solDelta: number | null = null;
  if (ownerIndex >= 0) {
    const pre = asNumber(asArray(meta?.preBalances)[ownerIndex]);
    const post = asNumber(asArray(meta?.postBalances)[ownerIndex]);
    if (pre !== null && post !== null) solDelta = (post - pre + (ownerPaid ? feeLamports : 0)) / 1e9;
  }

  const balances = new Map<string, number>();
  const read = (list: unknown, sign: 1 | -1) => {
    for (const item of asArray(list)) {
      const rec = asRecord(item);
      if (asString(rec?.owner) !== owner) continue;
      const mint = asString(rec?.mint);
      if (!mint) continue;
      const ui = asRecord(rec?.uiTokenAmount);
      const amount = asNumber(ui?.uiAmount) ?? (Number(asString(ui?.amount) ?? "0") / 10 ** (asNumber(ui?.decimals) ?? 0) || 0);
      balances.set(mint, (balances.get(mint) ?? 0) + sign * amount);
    }
  };
  read(meta?.preTokenBalances, -1);
  read(meta?.postTokenBalances, 1);
  // wSOL wrap accounts open and close inside swaps: fold them into the SOL change.
  const tokens: ActivityTokenChange[] = [...balances.entries()]
    .filter(([mint, d]) => mint !== WSOL && Math.abs(d) > 1e-12)
    .map(([mint, delta]) => ({ mint, symbol: symbolFor(mint), delta }));
  const wsol = balances.get(WSOL) ?? 0;
  const solTotal = solDelta === null ? null : solDelta + wsol;
  const solMoved = solTotal !== null && Math.abs(solTotal) > 0.0000005;

  const programs = programsOf(tx, keys);
  const ops = tokenOpsOf(tx);
  const outs = tokens.filter((t) => t.delta < 0);
  const ins = tokens.filter((t) => t.delta > 0);
  const base = { signature, at: blockTime ? blockTime * 1000 : null, ok, solDelta: solTotal, tokens, feeSol: ownerPaid ? feeLamports / 1e9 : null };

  if (!ok) return { ...base, kind: "other", title: "Failed transaction" };

  // Swap-shaped: token for token, SOL for token, or anything through Jupiter.
  const sideOut: ActivityTokenChange | null = outs[0] ?? (solMoved && (solTotal ?? 0) < 0 ? { mint: WSOL, symbol: "SOL", delta: solTotal ?? 0 } : null);
  const sideIn: ActivityTokenChange | null = ins[0] ?? (solMoved && (solTotal ?? 0) > 0 ? { mint: WSOL, symbol: "SOL", delta: solTotal ?? 0 } : null);
  const swapShaped = sideOut !== null && sideIn !== null && sideOut.mint !== sideIn.mint;
  if (programs.has(JUPITER_V6) || (swapShaped && outs.length + ins.length >= 1 && outs.length <= 1 && ins.length <= 1)) {
    if (swapShaped) {
      if (sideOut.mint === WSOL && lstByMint(sideIn.mint)) return { ...base, kind: "stake", title: `Staked ${label({ ...sideOut, delta: -sideOut.delta })} → ${label(sideIn)}` };
      if (sideIn.mint === WSOL && lstByMint(sideOut.mint)) return { ...base, kind: "unstake", title: `Unstaked ${label({ ...sideOut, delta: -sideOut.delta })} → ${label(sideIn)}` };
      return { ...base, kind: "swap", title: `Swapped ${label({ ...sideOut, delta: -sideOut.delta })} → ${label(sideIn)}` };
    }
    if (programs.has(JUPITER_V6)) return { ...base, kind: "swap", title: "Swap" };
  }

  if (ops.length > 0 && ops.every((op) => op === "closeAccount" || op === "burn" || op === "burnChecked")) {
    const closed = ops.filter((op) => op === "closeAccount").length;
    return { ...base, kind: "cleanup", title: closed > 0 ? `Closed ${closed} token account${closed === 1 ? "" : "s"}` : "Burned tokens" };
  }

  const plain = [...programs].every((p) => p === SYSTEM || p === COMPUTE_BUDGET || TOKEN_PROGRAMS.has(p) || p === ATA || MEMO.has(p));
  if (plain) {
    if (tokens.length === 1) {
      const t = tokens[0]!;
      return t.delta < 0 ? { ...base, kind: "send", title: `Sent ${label({ ...t, delta: -t.delta })}` } : { ...base, kind: "receive", title: `Received ${label(t)}` };
    }
    if (tokens.length === 0 && solMoved && solTotal !== null) {
      return solTotal < 0 ? { ...base, kind: "send", title: `Sent ${fmt(-solTotal)} SOL` } : { ...base, kind: "receive", title: `Received ${fmt(solTotal)} SOL` };
    }
  }
  return { ...base, kind: "app", title: "App interaction" };
}

/** Helius getTransactionsForAddress reply -> items (newest first). Null when the reply is unusable. */
export function parseTransactionsForAddress(rpc: unknown, owner: string): MainnetActivityItem[] | null {
  const root = asRecord(rpc);
  if (!root || root.error) return null;
  const data = asRecord(root.result)?.data;
  if (!Array.isArray(data)) return null;
  return data
    .slice(0, MAINNET_ACTIVITY_LIMIT)
    .map((tx) => classifyTransaction(tx, owner))
    .filter((x): x is MainnetActivityItem => x !== null);
}

export const ACTIVITY_FILTERS: Array<{ id: "all" | "transfers" | "swaps" | "stake" | "other"; label: string }> = [
  { id: "all", label: "All" },
  { id: "transfers", label: "Transfers" },
  { id: "swaps", label: "Swaps" },
  { id: "stake", label: "Stake" },
  { id: "other", label: "Other" },
];

export function matchesActivityFilter(item: Pick<MainnetActivityItem, "kind">, filter: (typeof ACTIVITY_FILTERS)[number]["id"]): boolean {
  switch (filter) {
    case "all":
      return true;
    case "transfers":
      return item.kind === "send" || item.kind === "receive";
    case "swaps":
      return item.kind === "swap";
    case "stake":
      return item.kind === "stake" || item.kind === "unstake";
    default:
      return item.kind === "cleanup" || item.kind === "app" || item.kind === "other";
  }
}
