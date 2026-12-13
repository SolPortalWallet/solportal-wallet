// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure TON X-ray types and parsers (client-safe: ton-parse only, no registry,
 * no key code). Read-only display for any TON address. There is deliberately
 * no composite verdict, no USD total and no prices here: missing data stays
 * null (Unknown in the UI), never zero, and pinned identity is resolved
 * server-side by master address only (ton-xray.server.ts).
 */
import { isValidTonAddress } from "./ton-parse.ts";

export type TonXrayAccount = {
  state: "active" | "uninitialized" | "frozen";
  /** Exact nanotons, decimal string. */
  balanceNano: string;
  /** Last transaction lt, or null when the answer carries none. */
  lastLt: string | null;
  syncUtime: number | null;
};

export type TonXrayKnown = {
  id: string;
  symbol: string;
  name: string;
  /** Full pinned master (48 chars). Identity is this, never the symbol. */
  master: string;
  /** Formatted with registry decimals server-side. */
  amount: string;
  units: string;
};

export type TonXrayOther = {
  master: string;
  symbol: string | null;
  name: string | null;
  /** Raw elementary units; untrusted metadata decimals are never applied. */
  units: string;
  indexerScam: boolean;
};

export type TonXrayJettons = {
  known: TonXrayKnown[];
  /** At most 25 shown; otherTotal counts every parsed unverified row. */
  other: TonXrayOther[];
  otherTotal: number;
  scamFlagged: number;
  /** The indexer answer filled its 100-wallet cap: absence proves nothing. */
  truncated: boolean;
};

export type TonXrayReply = {
  /** Friendly display form of the address read (same account as EQ/UQ/raw input). */
  address: string;
  account: TonXrayAccount | null;
  jettons: TonXrayJettons | null;
  at: number;
};

const DIGITS = /^\d{1,40}$/;

function decimalParts(value: string): { whole: string; fraction: string } | null {
  const m = /^(\d{1,40})(?:\.(\d{1,18}))?$/.exec(value);
  return m ? { whole: m[1]!.replace(/^0+(?=\d)/, ""), fraction: (m[2] ?? "").replace(/0+$/, "") } : null;
}
const commas = (whole: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Exact decimal string with commas. String-only: no float can lose a unit. */
export function formatXrayExact(value: string): string {
  const p = decimalParts(value);
  return p ? commas(p.whole) + (p.fraction ? `.${p.fraction}` : "") : "—";
}

/**
 * Phone-readable amount, truncated toward zero (never rounded up) and marked
 * ≈ whenever a non-zero remainder was shortened. Large amounts keep two
 * decimals, ordinary amounts four, and sub-one amounts four significant
 * decimals, so a proven non-zero balance can never read as zero.
 */
export function formatXrayAmount(value: string): string {
  const p = decimalParts(value);
  if (!p) return "—";
  if (p.whole === "0" && !p.fraction) return "0";
  const first = p.fraction.search(/[1-9]/);
  const keep = p.whole.length >= 4 ? 2 : p.whole !== "0" ? 4 : first + 4;
  const shown = p.fraction.slice(0, keep).replace(/0+$/, "");
  const shortened = /[1-9]/.test(p.fraction.slice(keep));
  return `${shortened ? "≈" : ""}${commas(p.whole)}${shown ? `.${shown}` : ""}`;
}

/**
 * Toncenter v2 getAddressInformation -> account, or null when unusable.
 * Shape is the one ton-send.server.ts already reads live ({ok, result:{state,
 * balance, last_transaction_id:{lt}, sync_utime}}); parsed again here so this
 * read-only surface never imports the send server. Uninitialized with a
 * balance is a real answer; a malformed balance or state is null, not zero.
 */
export function parseTonAccount(json: unknown): TonXrayAccount | null {
  const j = json as { ok?: unknown; result?: unknown } | null;
  if (j?.ok !== true || !j.result || typeof j.result !== "object") return null;
  const r = j.result as Record<string, unknown>;
  const state =
    r.state === "active" || r.state === "frozen" ? r.state
    : r.state === "uninitialized" || r.state === "uninit" || r.state === "nonexist" ? "uninitialized"
    : null;
  const balanceNano =
    typeof r.balance === "string" && DIGITS.test(r.balance) ? r.balance
    : typeof r.balance === "number" && Number.isSafeInteger(r.balance) && r.balance >= 0 ? String(r.balance)
    : null;
  if (!state || balanceNano === null) return null;
  const lt = (r.last_transaction_id as { lt?: unknown } | null | undefined)?.lt;
  return {
    state,
    balanceNano,
    lastLt: typeof lt === "string" && /^\d{1,30}$/.test(lt) ? lt : null,
    syncUtime:
      typeof r.sync_utime === "number" && Number.isSafeInteger(r.sync_utime) && r.sync_utime > 0
        ? r.sync_utime
        : null,
  };
}

const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 100_000;

/** The browser's check of our own /api/ton-xray answer: junk rows dropped, null parts stay null. */
export function parseClientTonXray(json: unknown): TonXrayReply | null {
  const j = json as { address?: unknown; account?: unknown; jettons?: unknown; at?: unknown } | null;
  if (!j || typeof j.address !== "string" || j.address.length !== 48 || !isValidTonAddress(j.address)) return null;
  const a = j.account as TonXrayAccount | null;
  const account: TonXrayAccount | null =
    a && typeof a === "object" &&
    (a.state === "active" || a.state === "uninitialized" || a.state === "frozen") &&
    typeof a.balanceNano === "string" && DIGITS.test(a.balanceNano) &&
    (a.lastLt === null || (typeof a.lastLt === "string" && /^\d{1,30}$/.test(a.lastLt))) &&
    (a.syncUtime === null || (typeof a.syncUtime === "number" && Number.isSafeInteger(a.syncUtime)))
      ? { state: a.state, balanceNano: a.balanceNano, lastLt: a.lastLt, syncUtime: a.syncUtime }
      : null;
  const t = j.jettons as TonXrayJettons | null;
  let jettons: TonXrayJettons | null = null;
  if (t && typeof t === "object" && Array.isArray(t.known) && Array.isArray(t.other) &&
      count(t.otherTotal) && count(t.scamFlagged) && typeof t.truncated === "boolean") {
    jettons = {
      known: t.known.filter((r): r is TonXrayKnown =>
        !!r && typeof r === "object" && /^[a-z0-9-]{1,32}$/.test(r.id ?? "") &&
        str(r.symbol, 24) && str(r.name, 64) &&
        typeof r.master === "string" && r.master.length === 48 && isValidTonAddress(r.master) &&
        typeof r.amount === "string" && /^\d{1,40}(\.\d{1,18})?$/.test(r.amount) &&
        typeof r.units === "string" && DIGITS.test(r.units) && BigInt(r.units) > 0n).slice(0, 32),
      other: t.other.filter((r): r is TonXrayOther =>
        !!r && typeof r === "object" &&
        typeof r.master === "string" && isValidTonAddress(r.master) &&
        (r.symbol === null || str(r.symbol, 32)) && (r.name === null || str(r.name, 80)) &&
        typeof r.units === "string" && DIGITS.test(r.units) && BigInt(r.units) > 0n &&
        typeof r.indexerScam === "boolean").slice(0, 25),
      otherTotal: t.otherTotal,
      scamFlagged: t.scamFlagged,
      truncated: t.truncated,
    };
  }
  return { address: j.address, account, jettons, at: typeof j.at === "number" ? j.at : 0 };
}
