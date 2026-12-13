// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure parsers for toncenter v2 answers (read-only TON):
 *   GET /api/v2/getAddressBalance?address=…   -> { ok: true, result: "<nanotons>" }
 *   GET /api/v2/getTransactions?address=…&limit=…&archival=false -> { ok: true, result: raw.transaction[] }
 * Anything malformed is dropped, never guessed. Message comments are not passed through (they can carry
 * phishing links), only amounts, direction, counterparty, time and the transaction hash.
 */

export type TonTx = {
  /** Transaction hash, hex (tonviewer.com/transaction/<hash>). */
  hash: string;
  lt: string;
  /** Unix seconds. */
  utime: number;
  /** in: TON received; out: TON sent; other: no value moved (deploy, bounce, fee-only). */
  direction: "in" | "out" | "other";
  /** Value moved, nanotons, as a decimal string ("0" for other). */
  amountNano: string;
  /** The other side's address as toncenter gives it, or null (external message / several recipients). */
  counterparty: string | null;
  /** Total fee paid by this wallet, nanotons. */
  feeNano: string;
};

const NANO = /^\d{1,40}$/;

/** Nanotons from toncenter's getAddressBalance answer, or null when it isn't a usable answer. */
export function parseToncenterBalance(json: unknown): bigint | null {
  const j = json as { ok?: unknown; result?: unknown } | null;
  return j?.ok === true && typeof j.result === "string" && NANO.test(j.result) ? BigInt(j.result) : null;
}

function nano(v: unknown): bigint | null {
  if (typeof v === "string" && NANO.test(v)) return BigInt(v);
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  return null;
}

function addr(v: unknown): string | null {
  return typeof v === "string" && /^[A-Za-z0-9_\-+/:]{1,80}$/.test(v) ? v : null;
}

/** toncenter v2 hashes are base64; explorers take hex. */
export function base64ToHex(b64: string): string | null {
  if (!/^[A-Za-z0-9+/_-]+=*$/.test(b64)) return null;
  const std = b64.replace(/-/g, "+").replace(/_/g, "/");
  try {
    const bin = atob(std.padEnd(Math.ceil(std.length / 4) * 4, "="));
    if (bin.length !== 32) return null;
    let hex = "";
    for (let i = 0; i < bin.length; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, "0");
    return hex;
  } catch {
    return null;
  }
}

type RawMsg = { source?: unknown; destination?: unknown; value?: unknown } | null | undefined;
type RawTx = {
  utime?: unknown;
  transaction_id?: { lt?: unknown; hash?: unknown };
  fee?: unknown;
  in_msg?: RawMsg;
  out_msgs?: unknown;
};

/** One toncenter raw.transaction -> TonTx, or null when the shape isn't recognised. */
export function parseToncenterTx(raw: unknown): TonTx | null {
  const t = raw as RawTx | null;
  if (!t || typeof t !== "object") return null;
  const utime = typeof t.utime === "number" && Number.isSafeInteger(t.utime) && t.utime > 0 ? t.utime : null;
  const lt = typeof t.transaction_id?.lt === "string" && /^\d{1,30}$/.test(t.transaction_id.lt) ? t.transaction_id.lt : null;
  const hash = typeof t.transaction_id?.hash === "string" ? base64ToHex(t.transaction_id.hash) : null;
  if (utime === null || lt === null || hash === null) return null;
  const fee = nano(t.fee) ?? 0n;
  const outs = Array.isArray(t.out_msgs) ? (t.out_msgs as RawMsg[]).filter((m) => m && typeof m === "object") : [];
  const inMsg = t.in_msg && typeof t.in_msg === "object" ? t.in_msg : null;
  const inValue = nano(inMsg?.value) ?? 0n;
  const inSource = addr(inMsg?.source);

  let direction: TonTx["direction"] = "other";
  let amount = 0n;
  let counterparty: string | null = null;
  const outValue = outs.reduce((sum, m) => sum + (nano(m?.value) ?? 0n), 0n);
  // A wallet transaction that both receives internal TON and sends TON may be a
  // contract/jetton flow. Do not call the outgoing leg a plain user send.
  if (inSource && inValue > 0n && outValue > 0n) {
    counterparty = inSource;
  } else if (outs.length > 0 && outValue > 0n) {
    direction = "out";
    amount = outValue;
    const dests = [...new Set(outs.map((m) => addr(m?.destination)).filter((d): d is string => d !== null))];
    counterparty = dests.length === 1 ? dests[0]! : null;
  } else if (inSource && inValue > 0n) {
    direction = "in";
    amount = inValue;
    counterparty = inSource;
  }
  return { hash, lt, utime, direction, amountNano: amount.toString(), counterparty, feeNano: fee.toString() };
}

/** toncenter getTransactions answer -> newest-first list, or null when the answer isn't usable. */
export function parseToncenterTransactions(json: unknown, limit = 20): TonTx[] | null {
  const j = json as { ok?: unknown; result?: unknown } | null;
  if (j?.ok !== true || !Array.isArray(j.result)) return null;
  const out: TonTx[] = [];
  const seen = new Set<string>();
  for (const raw of j.result) {
    const tx = parseToncenterTx(raw);
    if (!tx || seen.has(tx.hash)) continue;
    seen.add(tx.hash);
    out.push(tx);
  }
  out.sort((a, b) => b.utime - a.utime || (BigInt(b.lt) === BigInt(a.lt) ? 0 : BigInt(b.lt) > BigInt(a.lt) ? 1 : -1));
  return out.slice(0, limit);
}

/** Nanotons -> "1.5" (up to 9 decimals, trailing zeros trimmed). */
export function formatTon(nanoStr: string): string {
  if (!NANO.test(nanoStr)) return "—";
  const n = BigInt(nanoStr);
  const whole = n / 1_000_000_000n;
  const frac = (n % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** The browser's check of our own /api/ton-history answer: keep only well-formed rows. */
export function parseClientTonTxs(json: unknown): TonTx[] | null {
  const txs = (json as { txs?: unknown } | null)?.txs;
  if (!Array.isArray(txs)) return null;
  return txs.filter(
    (t): t is TonTx =>
      !!t &&
      typeof t === "object" &&
      typeof t.hash === "string" &&
      /^[0-9a-f]{64}$/.test(t.hash) &&
      typeof t.lt === "string" &&
      typeof t.utime === "number" &&
      (t.direction === "in" || t.direction === "out" || t.direction === "other") &&
      typeof t.amountNano === "string" &&
      NANO.test(t.amountNano) &&
      typeof t.feeNano === "string" &&
      NANO.test(t.feeNano) &&
      (t.counterparty === null || (typeof t.counterparty === "string" && /^[A-Za-z0-9_\-+/:]{1,80}$/.test(t.counterparty))),
  );
}

/**
 * Friendly or raw TON address -> "0:<hex>" identity, for comparing forms of the same account.
 * The same contract legitimately appears as EQ... (bounceable), UQ... (non-bounceable) and
 * raw 0:<hex>: only the tag byte and checksum differ, so identity is workchain + account hash.
 * Lives here (pure) so the send panel and the Telegram Market can share it without a chunk cycle.
 */
export function tonAddressIdentity(value: string): string | null {
  const v = value.trim();
  if (/^0:[0-9a-fA-F]{64}$/.test(v)) return v.toLowerCase();
  if (v.length !== 48) return null;
  try {
    const bin = atob(v.replace(/-/g, "+").replace(/_/g, "/"));
    if (bin.length !== 36 || bin.charCodeAt(1) !== 0) return null;
    let hex = "";
    for (let i = 2; i < 34; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, "0");
    return `0:${hex}`;
  } catch { return null; }
}

/**
 * Strict account identity for a send-safety decision: "<workchain>:<hex hash>", or null when the
 * value is not a well-formed TON address. Unlike tonAddressIdentity it checks the friendly
 * checksum and keeps the workchain, so the same 32-byte hash on workchain -1 and 0 differ.
 * Bounceable/non-bounceable tags, the testnet flag, base64 vs base64url and the raw form all
 * collapse to the same identity: they are the same account.
 */
export function tonAccountId(value: string): string | null {
  const v = typeof value === "string" ? value.trim() : "";
  const raw = /^(-?\d{1,3}):([0-9a-fA-F]{64})$/.exec(v);
  if (raw) {
    const wc = Number(raw[1]);
    return wc >= -128 && wc <= 127 ? `${wc}:${raw[2]!.toLowerCase()}` : null;
  }
  if (v.length !== 48 || !/^[A-Za-z0-9+/_-]+$/.test(v)) return null;
  try {
    const bin = atob(v.replace(/-/g, "+").replace(/_/g, "/"));
    if (bin.length !== 36) return null;
    const bytes = new Uint8Array(36);
    for (let i = 0; i < 36; i++) bytes[i] = bin.charCodeAt(i);
    const tag = bytes[0]! & 0x7f; // 0x80 is the testnet flag: same account either way
    if (tag !== 0x11 && tag !== 0x51) return null;
    const crc = crc16Xmodem(bytes.subarray(0, 34));
    if (((crc >> 8) & 0xff) !== bytes[34] || (crc & 0xff) !== bytes[35]) return null;
    const wc = bytes[1]! > 127 ? bytes[1]! - 256 : bytes[1]!;
    let hex = "";
    for (let i = 2; i < 34; i++) hex += bytes[i]!.toString(16).padStart(2, "0");
    return `${wc}:${hex}`;
  } catch { return null; }
}

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

/**
 * Display form for a workchain-0 address: a friendly address is kept as given;
 * Toncenter's raw "0:<hex>" becomes the non-bounceable UQ… form (the raw form
 * carries no bounce tag, so this is display/copy only, never a send decision).
 */
export function friendlyTonAddress(value: string): string | null {
  const v = value.trim();
  const id = tonAddressIdentity(v);
  if (!id) return null;
  if (v.length === 48) return v;
  const hex = id.slice(2);
  const body = new Uint8Array(34);
  body[0] = 0x51;
  for (let i = 0; i < 32; i++) body[i + 2] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const crc = crc16Xmodem(body);
  const bytes = new Uint8Array(36);
  bytes.set(body);
  bytes[34] = crc >> 8;
  bytes[35] = crc & 0xff;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_");
}

/**
 * A real workchain-0 mainnet TON address: raw "0:<hex>", or the 48-character
 * friendly form with a mainnet tag and a correct CRC16 checksum.
 * `tonAddressIdentity` alone only compares forms — it does not check the
 * checksum — so identity gates that must refuse junk rows use this first.
 */
export function isValidTonAddress(value: string): boolean {
  const v = value.trim();
  if (/^0:[0-9a-fA-F]{64}$/.test(v)) return true;
  if (v.length !== 48 || !/^[A-Za-z0-9+/_-]+$/.test(v)) return false;
  try {
    const bin = atob(v.replace(/-/g, "+").replace(/_/g, "/"));
    if (bin.length !== 36) return false;
    const bytes = new Uint8Array(36);
    for (let i = 0; i < 36; i++) bytes[i] = bin.charCodeAt(i);
    if ((bytes[0] !== 0x11 && bytes[0] !== 0x51) || bytes[1] !== 0) return false;
    const crc = crc16Xmodem(bytes.subarray(0, 34));
    return ((crc >> 8) & 0xff) === bytes[34] && (crc & 0xff) === bytes[35];
  } catch {
    return false;
  }
}
