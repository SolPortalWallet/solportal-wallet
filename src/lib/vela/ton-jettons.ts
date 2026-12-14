// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure parsers for Toncenter v3 jetton indexer answers (read-only display only).
 * Schema confirmed 2026-12-11 against the official TON docs for
 * GET /api/v3/jetton/wallets and /jetton/transfers, plus bounded live read-only
 * shape checks (fields/formats only): wallet rows {address, balance, owner, jetton,
 * last_transaction_lt, code_hash, data_hash} with raw "0:<hex>" addresses and digit
 * balances; transfer rows {query_id, source, destination, amount, source_wallet,
 * jetton_master, transaction_hash (base64), transaction_lt, transaction_now,
 * transaction_aborted, ...}; metadata keyed by raw address with token_info entries
 * (type "jetton_masters" carries name/symbol/is_scam); address_book keyed by raw
 * address with user_friendly.
 *
 * Trust rules: the indexer only discovers and labels. Unverified rows are never
 * sendable, never priced into a USD total, and their metadata decimals are ignored
 * outright (raw elementary units are shown) because a copycat controls its own
 * name, symbol and decimals. Pinned masters are excluded from discovery. USDT is
 * read through its own contract; the same wallets answer may also carry a
 * pinned non-USDT balances for display only (parsePinnedJettonHoldings),
 * so Home needs no extra Toncenter read — signing always re-reads the contract.
 * Anything malformed is dropped; a malformed top-level answer is null
 * (unavailable), never an empty/zero wallet.
 */
import { base64ToHex, isValidTonAddress, tonAddressIdentity } from "./ton-parse.ts";
import { PINNED_JETTONS, pinnedMasterIdentities, type PinnedJetton } from "./ton-jetton-registry.ts";
import type { TradableJettonId } from "./mainnet-core.ts";

export const MAX_OTHER_JETTONS = 25;
export const MAX_JETTON_HISTORY = 20;
/**
 * The pinned coins whose transfer history Home reads automatically — one
 * Toncenter call each. Deliberately NOT the whole registry: adding the
 * 2026-12-13 five would add five automatic reads to every cold Home and
 * break the per-IP Toncenter budget (ton-liquid-jettons.test.ts). Their
 * holdings ride the same wallets answer; their transfer history simply
 * is not auto-read (TON activity and balances still show the trade).
 */
export const JETTON_HISTORY_IDS: readonly TradableJettonId[] = ["usdt", "not", "dogs"];

export type OtherJetton = {
  /** Full master address (friendly when the address book agrees with the raw form, else raw). */
  master: string;
  /** Indexer metadata, sanitized and untrusted. Null when absent/empty after sanitizing. */
  symbol: string | null;
  name: string | null;
  /** Raw elementary units, decimal string. No decimals are applied: they would be untrusted. */
  units: string;
  /** The indexer itself flags this master as scam. */
  indexerScam: boolean;
};

export type JettonTransfer = {
  jettonId: string;
  hash: string;
  lt: string;
  utime: number;
  direction: "in" | "out" | "self";
  /** Elementary units; format with the pinned registry decimals only. */
  units: string;
  /** The other owner (full raw/friendly address), null for self-transfers. */
  counterparty: string | null;
};

const DIGITS = /^\d{1,40}$/;

/**
 * Untrusted metadata text -> display-safe text or null. NFKC, control/format/bidi
 * characters removed (so a symbol cannot visually reorder the row or hide inside
 * it), whitespace collapsed, hard length cap. Confusable letters are NOT rewritten:
 * the row stays labelled unverified with the full master, which is the identity.
 * Domains stay here: Jetton Check copycat detection and DEX names (Ston.fi) need
 * them. Unverified display rows defang separately below.
 */
export function sanitizeJettonText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.slice(0, 1000)
    .normalize("NFKC")
    .replace(
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return [...cleaned].slice(0, maxLength).join("");
}

/** Unverified-row display text: live spam jettons put unlock sites in their symbol. */
function displayJettonText(value: unknown, maxLength: number): string | null {
  const s = sanitizeJettonText(value, 200);
  if (!s) return null;
  const out = s
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?/gi, "")
    .replace(/@\w{3,}/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s\-–—|·:]+$/, "");
  return out ? [...out].slice(0, maxLength).join("") : null;
}

type Book = Record<string, { user_friendly?: unknown } | undefined>;

/**
 * Indexer record lookup by raw identity. Toncenter keys metadata/address_book
 * with UPPERCASE hex live (verified 2026-12-13: a busy wallet's 76 rows all
 * had names, all missed) while tonAddressIdentity lowercases, so try both
 * spellings. Conflicting case variants prove nothing and are refused.
 */
export function indexedToncenter<T>(record: Record<string, T | undefined>, identity: string): T | undefined {
  const lower = record[identity];
  const upper = record[identity.toUpperCase()];
  return lower !== undefined && upper !== undefined && lower !== upper ? undefined : lower ?? upper;
}

/** Full address for display: friendly only when it is the same account as the raw form. */
function fullAddress(raw: string, book: Book): string {
  const friendly = indexedToncenter(book, raw)?.user_friendly;
  return typeof friendly === "string" &&
    friendly.length === 48 &&
    isValidTonAddress(friendly) &&
    tonAddressIdentity(friendly) === raw
    ? friendly
    : raw;
}

const rawOf = (v: unknown): string | null => (typeof v === "string" ? tonAddressIdentity(v) : null);

/**
 * /jetton/wallets answer -> unverified non-zero balances for this owner, or null
 * when the answer is not usable. Rows naming a different owner, a pinned master,
 * a zero/malformed balance or a duplicate master are dropped.
 */
export function parseOtherJettons(
  json: unknown,
  owner: string,
  limit = MAX_OTHER_JETTONS,
): OtherJetton[] | null {
  const j = json as { jetton_wallets?: unknown; metadata?: unknown; address_book?: unknown } | null;
  const ownerId = tonAddressIdentity(owner);
  if (!j || !Array.isArray(j.jetton_wallets) || !ownerId) return null;
  const metadata = (j.metadata && typeof j.metadata === "object" ? j.metadata : {}) as Record<
    string,
    { token_info?: unknown } | undefined
  >;
  const book = (j.address_book && typeof j.address_book === "object" ? j.address_book : {}) as Book;
  const pinned = pinnedMasterIdentities();
  const seen = new Set<string>();
  const out: OtherJetton[] = [];
  for (const raw of j.jetton_wallets.slice(0, 200)) {
    const w = raw as { balance?: unknown; owner?: unknown; jetton?: unknown } | null;
    const master = rawOf(w?.jetton);
    if (!w || !master || rawOf(w.owner) !== ownerId || pinned.has(master) || seen.has(master))
      continue;
    if (typeof w.balance !== "string" || !DIGITS.test(w.balance) || BigInt(w.balance) === 0n)
      continue;
    seen.add(master);
    const infos = indexedToncenter(metadata, master)?.token_info;
    const info = (Array.isArray(infos) ? infos : []).find(
      (t) => (t as { type?: unknown } | null)?.type === "jetton_masters",
    ) as { name?: unknown; symbol?: unknown; is_scam?: unknown } | undefined;
    // A scam assertion in either key spelling survives a name conflict.
    const scam = [master, master.toUpperCase()].some((k) =>
      (Array.isArray(metadata[k]?.token_info) ? metadata[k]!.token_info as unknown[] : []).some(
        (t) => (t as { type?: unknown; is_scam?: unknown } | null)?.type === "jetton_masters" &&
          (t as { is_scam?: unknown }).is_scam === true,
      ));
    out.push({
      master: fullAddress(master, book),
      symbol: displayJettonText(info?.symbol, 16),
      name: displayJettonText(info?.name, 40),
      units: w.balance,
      indexerScam: scam,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Pinned non-USDT balances from the SAME /jetton/wallets answer discovery
 * already reads (exclude_zero_balance=true, limit JETTON_WALLETS_LIMIT),
 * keyed by pinned table id. This replaces the old per-row Show taps without
 * adding an automatic Toncenter read, however many coins are pinned:
 * auto-reading contracts on every Home mount is what broke the per-IP
 * budget (review 2026-12-13). Display only and indexer-derived — the trade
 * panel re-reads the pinned contract fresh before anything signs, so a
 * stale or lying indexer row can draw a wrong balance line but can never
 * size or authorize a trade. USDT is deliberately absent: it is sendable
 * and keeps its own contract read, never the indexer.
 *
 * Zero is claimed only when the answer proves it (Joe, 2026-12-14: every
 * Market coin should have a balance): fewer rows than the limit means the
 * non-zero list is complete, so a pin with no row really holds 0 — but
 * only if every row in the answer is readable and this owner's, because
 * one malformed or foreign row could be the pin in disguise. A full page
 * may be truncated, so absence there stays unknown. A malformed or
 * conflicting row for one master drops only that id; the other coins keep
 * their proven balances. Null is unavailable.
 */
export const JETTON_WALLETS_LIMIT = 100;
export type PinnedJettonHoldings = Partial<Record<Exclude<TradableJettonId, "usdt">, string>>;
export function parsePinnedJettonHoldings(json: unknown, owner: string): PinnedJettonHoldings | null {
  const j = json as { jetton_wallets?: unknown } | null;
  const ownerId = tonAddressIdentity(owner);
  if (!j || !Array.isArray(j.jetton_wallets) || !ownerId) return null;
  const pins = PINNED_JETTONS.filter((e) => e.id !== "usdt");
  const byMaster = new Map(
    pins.map((e) => [tonAddressIdentity(e.master), e.id as Exclude<TradableJettonId, "usdt">]),
  );
  const out: PinnedJettonHoldings = {};
  const conflicted = new Set<string>();
  let readable = true;
  for (const raw of j.jetton_wallets.slice(0, 200)) {
    const w = raw as { balance?: unknown; owner?: unknown; jetton?: unknown } | null;
    const master = rawOf(w?.jetton);
    if (!w || !master || rawOf(w.owner) !== ownerId || typeof w.balance !== "string" || !DIGITS.test(w.balance)) {
      readable = false;
      const id = master ? byMaster.get(master) : undefined;
      if (id && rawOf(w?.owner) === ownerId) conflicted.add(id);
      continue;
    }
    const id = byMaster.get(master);
    if (!id) continue;
    const units = BigInt(w.balance).toString();
    if (out[id] !== undefined && out[id] !== units) conflicted.add(id);
    else out[id] = units;
  }
  for (const id of conflicted) delete out[id as Exclude<TradableJettonId, "usdt">];
  if (readable && j.jetton_wallets.length < JETTON_WALLETS_LIMIT)
    for (const entry of pins) {
      const id = entry.id as Exclude<TradableJettonId, "usdt">;
      if (out[id] === undefined && !conflicted.has(id)) out[id] = "0";
    }
  return out;
}

/**
 * /jetton/transfers answer for ONE pinned jetton -> indexer-derived history, or
 * null when unusable. Rows must name the pinned master and this owner on one side;
 * aborted transactions moved nothing and are dropped. Comments/payloads are never
 * passed through (phishing surface, same as TON history).
 */
export function parsePinnedJettonTransfers(
  json: unknown,
  owner: string,
  entry: PinnedJetton,
  limit = MAX_JETTON_HISTORY,
): JettonTransfer[] | null {
  const j = json as { jetton_transfers?: unknown; address_book?: unknown } | null;
  const ownerId = tonAddressIdentity(owner);
  const masterId = tonAddressIdentity(entry.master);
  if (!j || !Array.isArray(j.jetton_transfers) || !ownerId || !masterId) return null;
  const book = (j.address_book && typeof j.address_book === "object" ? j.address_book : {}) as Book;
  const seen = new Set<string>();
  const out: JettonTransfer[] = [];
  for (const raw of j.jetton_transfers.slice(0, 200)) {
    const t = raw as Record<string, unknown> | null;
    if (!t || rawOf(t.jetton_master) !== masterId || t.transaction_aborted === true) continue;
    const source = rawOf(t.source);
    const destination = rawOf(t.destination);
    if (!source || !destination || (source !== ownerId && destination !== ownerId)) continue;
    if (typeof t.amount !== "string" || !DIGITS.test(t.amount)) continue;
    const lt =
      typeof t.transaction_lt === "string" && /^\d{1,30}$/.test(t.transaction_lt)
        ? t.transaction_lt
        : null;
    const utime =
      typeof t.transaction_now === "number" &&
      Number.isSafeInteger(t.transaction_now) &&
      t.transaction_now > 0
        ? t.transaction_now
        : null;
    const hash = typeof t.transaction_hash === "string" ? base64ToHex(t.transaction_hash) : null;
    if (!lt || utime === null || !hash) continue;
    const direction =
      source === ownerId && destination === ownerId ? "self" : source === ownerId ? "out" : "in";
    const dedupe = `${lt}|${hash}|${masterId}|${direction}|${t.amount}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    out.push({
      jettonId: entry.id,
      hash,
      lt,
      utime,
      direction,
      units: t.amount,
      counterparty:
        direction === "self" ? null : fullAddress(direction === "out" ? destination : source, book),
    });
  }
  out.sort(
    (a, b) =>
      b.utime - a.utime ||
      (BigInt(b.lt) === BigInt(a.lt) ? 0 : BigInt(b.lt) > BigInt(a.lt) ? 1 : -1),
  );
  return out.slice(0, limit);
}

/** The browser's check of our own /api/ton-jettons answer: keep only well-formed rows. */
export type TonJettonsReply = { other: OtherJetton[] | null; history: JettonTransfer[] | null; pinned: PinnedJettonHoldings | null };
const ADDRESS = /^([A-Za-z0-9_-]{48}|0:[0-9a-f]{64})$/;
export function parseClientTonJettons(json: unknown): TonJettonsReply {
  const j = json as { other?: unknown; history?: unknown; pinned?: unknown } | null;
  // Only the pinned indexer-display ids, digit units including a proven
  // zero; anything else (a USDT key, junk) is dropped, a missing part is
  // unavailable.
  const pinned: PinnedJettonHoldings | null =
    j?.pinned && typeof j.pinned === "object" && !Array.isArray(j.pinned)
      ? Object.fromEntries(
          (PINNED_JETTONS.filter((e) => e.id !== "usdt").map((e) => e.id)).flatMap((id) => {
            const units = (j.pinned as Record<string, unknown>)[id];
            return typeof units === "string" && DIGITS.test(units) ? [[id, BigInt(units).toString()]] : [];
          }),
        )
      : null;
  const other = Array.isArray(j?.other)
    ? j.other
        .filter(
          (r): r is OtherJetton =>
            !!r &&
            typeof r === "object" &&
            typeof (r as OtherJetton).master === "string" &&
            ADDRESS.test((r as OtherJetton).master) &&
            !pinnedMasterIdentities().has(tonAddressIdentity((r as OtherJetton).master) ?? "") &&
            typeof (r as OtherJetton).units === "string" &&
            DIGITS.test((r as OtherJetton).units) &&
            typeof (r as OtherJetton).indexerScam === "boolean" &&
            ((r as OtherJetton).symbol === null || typeof (r as OtherJetton).symbol === "string") &&
            ((r as OtherJetton).name === null || typeof (r as OtherJetton).name === "string"),
        )
        .slice(0, MAX_OTHER_JETTONS)
    : null;
  const history = Array.isArray(j?.history)
    ? j.history
        .filter(
          (r): r is JettonTransfer =>
            !!r &&
            typeof r === "object" &&
            JETTON_HISTORY_IDS.includes((r as JettonTransfer).jettonId as TradableJettonId) &&
            typeof (r as JettonTransfer).hash === "string" &&
            /^[0-9a-f]{64}$/.test((r as JettonTransfer).hash) &&
            typeof (r as JettonTransfer).lt === "string" &&
            /^\d{1,30}$/.test((r as JettonTransfer).lt) &&
            typeof (r as JettonTransfer).utime === "number" &&
            ["in", "out", "self"].includes((r as JettonTransfer).direction) &&
            typeof (r as JettonTransfer).units === "string" &&
            DIGITS.test((r as JettonTransfer).units) &&
            ((r as JettonTransfer).counterparty === null ||
              (typeof (r as JettonTransfer).counterparty === "string" &&
                ADDRESS.test((r as JettonTransfer).counterparty!))),
        )
        .slice(0, MAX_JETTON_HISTORY)
    : null;
  return { other, history, pinned };
}
