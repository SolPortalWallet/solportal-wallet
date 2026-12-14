// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * UNWIRED TON Connect payload explainer. Pure, no network, no keys, no signing.
 *
 * Nothing in this file is imported by the signer, the approval sheet, or a route.
 * `signable` is always false. Identifying a payload here does not allow it.
 * The keystore policy in mainnet-multichain.ts is: plain GRAM/comments (native messages may carry address-bound stateInit),
 * and official USDT under the existing caps; everything else stays refused.
 *
 * A match needs the pinned contract AND the opcode AND a fully consumed canonical
 * body. An opcode on any other address is not that action. No game contract is
 * pinned, so a custom game opcode stays an unknown contract call.
 *
 * Schemas this file will fully read, checked 2026-12-13 against the in-repo
 * vectors and the published layouts (not a new dependency):
 * - TEP-74 transfer#0f8a7ea5 (ton-blockchain/TEPs text/0074)
 * - TEP-62 transfer#5fcc3d14 (TEPs text/0062), shape only — no collection is pinned
 * - DeDust swap#ea06185d and forward swap#e3a0d482 (docs.dedust.io TL-B;
 *   byte vectors in ton-trade-signer.test.ts, @dedust/sdk 0.8.7)
 * - STON.fi v2 swap#6664de2a and proxy-TON transfer#01f3835d (docs.ston.fi;
 *   cell layout in stonfiSwapPayloadCell / the SDK snapshots)
 * Jetton identity is the local derivation in ton-usdt-wallet.ts for the owner
 * passed in. A supplied jetton-wallet address is rejected, not trusted.
 * Jetton burn (TEP-74 burn#595f07bc) and STON.fi v1 (0x25938561,
 * docs.ston.fi router reference) opcodes are named and then left unidentified:
 * this file does not check a pin for them. Opcodes without a primary
 * citation in this file (including 0x47d54391 and 0x37c096df) are not named.
 * DeDust/STON.fi tests built with SolPortal builders are in-repo round-trips,
 * not independent SDK or mainnet vectors.
 * No game contract is pinned.
 */
import * as ton from "@ton/core";
import type { Address, Cell, Slice } from "@ton/core";
import {
  DEDUST_NATIVE_GAS_NANO,
  DEDUST_NATIVE_VAULT,
  TON_COMMENT_MAX_BYTES,
  TON_SEND_CAP_NANO,
  TON_SEND_CAP_TON,
  TRADABLE_JETTONS,
  USDT_SEND_CAP,
  USDT_SEND_CAP_UNITS,
  type DedustJetton,
  type StonfiJetton,
  type TradableJetton,
} from "./mainnet-core.ts";
import { derivePinnedJettonWallet } from "./ton-usdt-wallet.ts";

/** Same numbers as the signer. A test pins them equal; this file does not enforce them. */
export const USDT_FORWARD_NOTE_NANO = 200_000_000n;
export const USDT_ATTACH_NOTE_NANO = 1_000_000_000n;
/** Review bound. More than this is not decoded. The signer accepts fewer. */
export const TON_CONNECT_EXPLAIN_MAX_MESSAGES = 8;
/** Mirrors the signer. The test pins this to the hard-coded `messages.length > 4` refusal. */
export const TON_CONNECT_EXPLAIN_MESSAGE_CAP = 4;

const REFUSED = "Refused. This decoder does not sign and is not wired into approval.";
const MESSAGE_KEYS = new Set(["address", "amountNano", "payload", "stateInit", "extraCurrency"]);
const PIN_CHECKED_OPS = new Set([0x0f8a7ea5, 0xea06185d, 0xe3a0d482, 0x6664de2a, 0x01f3835d]);
const DEX_FORWARD_OPS = new Set([0xe3a0d482, 0x6664de2a, 0xea06185d, 0x25938561, 0x01f3835d]);
const PUBLISHED: Record<number, string> = {
  0x0f8a7ea5: "a TEP-74 jetton transfer",
  0x5fcc3d14: "a TEP-62 NFT transfer",
  0xea06185d: "a DeDust native-vault swap",
  0xe3a0d482: "a DeDust jetton-swap forward",
  0x6664de2a: "a STON.fi v2 swap",
  0x01f3835d: "a STON.fi proxy-TON transfer",
  0x25938561: "a STON.fi v1 swap",
  0x595f07bc: "a TEP-74 jetton burn",
};

export type ExplainMessage = {
  address: string;
  amountNano: bigint;
  payload?: string | null;
  stateInit?: string | null;
  extraCurrency?: unknown;
};

export type ExplainKind =
  | "plain"
  | "comment"
  | "jetton-transfer"
  | "dedust-native-swap"
  | "dedust-jetton-swap"
  | "stonfi-buy"
  | "stonfi-sell"
  | "nft-shape"
  | "unknown"
  | "malformed";

export type ExplainVerdict = "explained" | "unknown" | "malformed";

export type ExplainedMessage = {
  /** Always false. This module never authorizes a signature. */
  signable: false;
  verdict: ExplainVerdict;
  kind: ExplainKind;
  /** One sentence per line. Amounts are exact integer text, never floats. */
  lines: string[];
  /** Decimal strings and raw wc:hex addresses. Null when the body was not trusted. */
  facts: Record<string, string> | null;
};

export type ExplainBatch = {
  signable: false;
  unwired: true;
  messages: ExplainedMessage[];
  lines: string[];
  /** Nanotons, decimal. Null when the batch was not fully added up. */
  totalNano: string | null;
  /** USDT units in identified bodies for the derived USDT wallet. Null when that sum is incomplete. */
  totalUsdtUnits: string | null;
  overGramCap: boolean;
  overUsdtCap: boolean;
  overMessageCap: boolean;
};

class ParseStop extends Error {
  readonly verdict: "malformed" | "unknown";
  readonly code: "hard" | "policy" | "anycast" | "workchain";
  constructor(
    verdict: "malformed" | "unknown",
    line: string,
    code: "hard" | "policy" | "anycast" | "workchain",
  ) {
    super(line);
    this.verdict = verdict;
    this.code = code;
  }
}

function stop(verdict: "malformed" | "unknown", line: string, code?: ParseStop["code"]): never {
  throw new ParseStop(verdict, line, code ?? (verdict === "malformed" ? "hard" : "policy"));
}

type Internal = ExplainedMessage & {
  amountNano: bigint | null;
  usdtUnits: bigint | null;
  usdtKnown: boolean;
};

type Loaded = { kind: "addr"; address: Address } | { kind: "none" };

type Index = {
  own: Address;
  ownRaw: string;
  usdtRaw: string;
  nativeRaw: string;
  jettonByRaw: Map<string, TradableJetton>;
  ptonByRaw: Map<string, StonfiJetton>;
  pinnedByRaw: Map<string, string>;
};

type Tep74 = {
  queryId: bigint;
  units: bigint;
  destination: Address;
  response: Address | null;
  custom: boolean;
  forwardNano: bigint;
  forward: Slice;
};

type DedustStep = {
  pool: Address;
  limit: bigint;
  deadline: bigint;
  recipient: Address;
  referral: Address | null;
};

type StonfiSwap = {
  tokenWallet: Address;
  refund: Address;
  excesses: Address;
  deadline: bigint;
  minimumOut: bigint;
  receiver: Address;
  fwdGas: bigint;
  refundFwd: bigint;
  refFeeBps: number;
  refAddress: Address;
};

function hexOp(op: number): string {
  return `0x${op.toString(16).padStart(8, "0")}`;
}

function raw(a: Address): string {
  return `${a.workChain}:${a.hash.toString("hex")}`;
}

function show(a: Address, bounceable: boolean): string {
  return a.toString({ bounceable, testOnly: false });
}

function formatUnits(units: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = units / base;
  const frac = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

function gram(n: bigint): string {
  return `${formatUnits(n, 9)} GRAM (${n.toString()} nanotons)`;
}

function token(n: bigint, decimals: number, symbol: string): string {
  return `${formatUnits(n, decimals)} ${symbol} (${n.toString()} units)`;
}

function who(a: Address, index: Index): string {
  const mine = raw(a) === index.ownRaw ? ", this wallet" : ", not this wallet";
  return `${show(a, false)} (${raw(a)})${mine}`;
}

function validAmount(v: unknown): bigint | null {
  if (typeof v !== "bigint" || v <= 0n || v >= 10n ** 20n) return null;
  return v;
}

function parseOuter(value: string): { address: Address; bounce: boolean } {
  if (typeof value !== "string" || value.trim().length !== 48)
    stop("malformed", "SolPortal reviews full friendly TON addresses (EQ or UQ) only.", "hard");
  let parsed: { isTestOnly: boolean; isBounceable: boolean; address: Address };
  try {
    parsed = ton.Address.parseFriendly(value.trim());
  } catch {
    stop("malformed", "That transaction has a bad TON address.", "hard");
  }
  if (parsed.isTestOnly)
    stop("unknown", "That's a TON testnet address. Nothing was identified.", "policy");
  if (parsed.address.workChain !== 0)
    stop("unknown", "That address is not workchain 0. Nothing was identified.", "workchain");
  return { address: parsed.address, bounce: parsed.isBounceable };
}

function checkExactBoc(bytes: Uint8Array): void {
  const bad = (): never => stop("malformed", "That payload could not be read.", "hard");
  if (bytes.length < 10) bad();
  let at = 0;
  const read = (n: number) => {
    if (n < 1 || n > 4 || at + n > bytes.length) bad();
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 256 + bytes[at++]!;
    return v;
  };
  const magic = read(4);
  let hasIdx!: boolean,
    hasCrc!: boolean,
    size!: number,
    offBytes!: number,
    standard = false;
  if (magic === 0xb5ee9c72) {
    standard = true;
    const flags = read(1);
    if (flags & 0x18) bad();
    hasIdx = !!(flags & 0x80);
    hasCrc = !!(flags & 0x40);
    size = flags & 7;
    offBytes = read(1);
  } else if (magic === 0x68ff65f3 || magic === 0xacc3a728) {
    hasIdx = true;
    hasCrc = magic === 0xacc3a728;
    size = read(1);
    offBytes = read(1);
  } else bad();
  const cells = read(size);
  const roots = read(size);
  const absent = read(size);
  const totalCellSize = read(offBytes);
  if (cells < 1 || roots !== 1 || absent !== 0) bad();
  const expected =
    at +
    (standard ? roots * size : 0) +
    (hasIdx ? cells * offBytes : 0) +
    totalCellSize +
    (hasCrc ? 4 : 0);
  if (expected !== bytes.length) bad();
}

function checkBounded(root: Cell): void {
  const stack: [Cell, number][] = [[root, 0]];
  let count = 0;
  while (stack.length) {
    const [cell, depth] = stack.pop()!;
    if (cell.isExotic || depth > 8 || ++count > 16)
      stop(
        "unknown",
        "That payload is too deep, too wide, or not an ordinary cell. Nothing was identified.",
        "policy",
      );
    for (const ref of cell.refs) stack.push([ref, depth + 1]);
  }
}

function readRoot(payload: string): Cell {
  if (
    typeof payload !== "string" ||
    payload.length > 8192 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)
  )
    stop("malformed", "That payload could not be read.", "hard");
  const bytes = Buffer.from(payload, "base64");
  checkExactBoc(bytes);
  let cells: Cell[];
  try {
    cells = ton.Cell.fromBoc(bytes);
  } catch {
    stop("malformed", "That payload could not be read.", "hard");
  }
  if (cells.length !== 1) stop("malformed", "That payload could not be read.", "hard");
  const root = cells[0]!;
  checkBounded(root);
  return root;
}

function loadStrictCoins(slice: Slice): bigint {
  if (slice.remainingBits < 4) stop("malformed", "That payload is truncated.", "hard");
  const len = slice.loadUint(4);
  if (len === 0) return 0n;
  if (len > 15 || slice.remainingBits < len * 8)
    stop("malformed", "That payload is truncated.", "hard");
  if (slice.preloadUint(8) === 0)
    stop(
      "malformed",
      "That payload has a non-canonical coin amount. Nothing was identified.",
      "hard",
    );
  return slice.loadUintBig(len * 8);
}

function loadStd(slice: Slice, allowNone: boolean): Loaded {
  if (slice.remainingBits < 2) stop("malformed", "That payload is truncated.", "hard");
  const type = slice.preloadUint(2);
  if (type === 0) {
    if (!allowNone)
      stop("malformed", "That payload has an empty address where a wallet is required.", "hard");
    slice.loadUint(2);
    return { kind: "none" };
  }
  if (type !== 2)
    stop("malformed", "That payload has an address type this decoder does not read.", "hard");
  // The anycast bit is the third bit. Fewer than three bits is a short address,
  // not an anycast. @ton/core would throw or rewrite; neither is identified.
  if (slice.remainingBits < 3) stop("malformed", "That payload is truncated.", "hard");
  if (slice.preloadUint(3) !== 4)
    stop(
      "unknown",
      "That payload uses an anycast address. It was not rewritten and nothing was identified.",
      "anycast",
    );
  let address: Address;
  try {
    address = slice.loadAddress();
  } catch {
    stop("malformed", "That payload has an address that could not be read.", "hard");
  }
  if (address.workChain !== 0)
    stop(
      "unknown",
      "That payload has an address outside workchain 0. Nothing was identified.",
      "workchain",
    );
  return { kind: "addr", address };
}

function mustAddr(loaded: Loaded): Address {
  if (loaded.kind !== "addr") stop("malformed", "That payload is missing an address.", "hard");
  return loaded.address;
}

function samePin(a: Address, friendly: string): boolean {
  return raw(a) === raw(ton.Address.parse(friendly));
}

function peekOp(cell: Cell): number | null {
  const slice = cell.beginParse();
  if (slice.remainingBits < 32) return null;
  return slice.preloadUint(32);
}

function readSnake(slice: Slice): Uint8Array | null {
  const parts: Uint8Array[] = [];
  let total = 0;
  let current: Slice | null = slice;
  for (let guard = 0; current && guard < 16; guard++) {
    if (current.remainingBits % 8 !== 0 || current.remainingRefs > 1) return null;
    if (current.remainingBits > 0) {
      const n = current.remainingBits / 8;
      if (total + n > TON_COMMENT_MAX_BYTES) return null;
      parts.push(current.loadBuffer(n));
      total += n;
    }
    current = current.remainingRefs === 1 ? current.loadRef().beginParse() : null;
  }
  if (current) return null;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function plainText(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (text !== text.trim()) return null;
  // Controls, bidi, and zero-width marks would make the sentence disagree with the cell.
  if (
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\ufeff]/.test(
      text,
    )
  )
    return null;
  if (/(?:^|[^\ud800-\udbff])[\udc00-\udfff]|[\ud800-\udbff](?![\udc00-\udfff])/.test(text))
    return null;
  return text;
}

/** Op 0 still on the slice. Null means the text must not be shown. */
function readComment(slice: Slice): string | null {
  if (slice.remainingBits < 32 || slice.loadUint(32) !== 0) return null;
  const bytes = readSnake(slice);
  if (!bytes) return null;
  if (bytes.length === 0) return "";
  return plainText(bytes);
}

function takeEither(slice: Slice): Slice {
  if (slice.remainingBits < 1) stop("malformed", "That payload is truncated.", "hard");
  if (slice.loadBit()) {
    if (slice.remainingRefs < 1) stop("malformed", "That payload is truncated.", "hard");
    const ref = slice.loadRef().beginParse();
    if (slice.remainingBits !== 0 || slice.remainingRefs !== 0)
      stop("malformed", "That payload has trailing data. Nothing was identified.", "hard");
    return ref;
  }
  return slice;
}

function parseTep74(cell: Cell): Tep74 {
  const slice = cell.beginParse();
  if (slice.remainingBits < 32 || slice.loadUint(32) !== 0x0f8a7ea5)
    stop("malformed", "That jetton body is not a complete transfer.", "hard");
  if (slice.remainingBits < 64) stop("malformed", "That payload is truncated.", "hard");
  const queryId = slice.loadUintBig(64);
  const units = loadStrictCoins(slice);
  const destination = mustAddr(loadStd(slice, false));
  const responseLoaded = loadStd(slice, true);
  const response = responseLoaded.kind === "none" ? null : responseLoaded.address;
  if (slice.remainingBits < 1) stop("malformed", "That payload is truncated.", "hard");
  const custom = slice.loadBit();
  if (custom) {
    if (slice.remainingRefs < 1) stop("malformed", "That payload is truncated.", "hard");
    slice.loadRef();
  }
  const forwardNano = loadStrictCoins(slice);
  const forward = takeEither(slice);
  return { queryId, units, destination, response, custom, forwardNano, forward };
}

function parseDedustStep(slice: Slice): { pool: Address; limit: bigint } {
  const pool = mustAddr(loadStd(slice, false));
  if (slice.remainingBits < 1) stop("malformed", "That DeDust step is truncated.", "hard");
  const givenIn = !slice.loadBit();
  const limit = loadStrictCoins(slice);
  if (slice.remainingBits < 1) stop("malformed", "That DeDust step is truncated.", "hard");
  if (slice.loadBit())
    stop("unknown", "That DeDust step has another hop. Multi-hop is not reviewed.", "policy");
  if (!givenIn)
    stop("unknown", "That DeDust step is not given-in. Only given-in is reviewed.", "policy");
  return { pool, limit };
}

function parseDedustParams(slice: Slice): {
  deadline: bigint;
  recipient: Address;
  referral: Address | null;
} {
  if (slice.remainingBits < 32) stop("malformed", "That DeDust swap is truncated.", "hard");
  const deadline = slice.loadUintBig(32);
  const recipient = mustAddr(loadStd(slice, false));
  const referralLoaded = loadStd(slice, true);
  const referral = referralLoaded.kind === "none" ? null : referralLoaded.address;
  if (slice.remainingBits < 2) stop("malformed", "That DeDust swap is truncated.", "hard");
  const fulfill = slice.loadBit();
  const reject = slice.loadBit();
  if (fulfill || reject)
    stop(
      "unknown",
      "That DeDust swap includes a fulfill or reject payload, which can hide another action.",
      "policy",
    );
  if (slice.remainingBits !== 0 || slice.remainingRefs !== 0)
    stop("malformed", "DeDust swap parameters have trailing data.", "hard");
  return { deadline, recipient, referral };
}

function parseDedustTail(slice: Slice): DedustStep {
  const step = parseDedustStep(slice);
  if (slice.remainingBits !== 0 || slice.remainingRefs !== 1)
    stop("malformed", "That DeDust swap has trailing data.", "hard");
  const params = parseDedustParams(slice.loadRef().beginParse());
  return { ...step, ...params };
}

function parseStonfiSwap(slice: Slice): StonfiSwap {
  if (slice.remainingBits < 32 || slice.loadUint(32) !== 0x6664de2a)
    stop("unknown", "That payload is not a STON.fi v2 swap opcode.", "policy");
  const tokenWallet = mustAddr(loadStd(slice, false));
  const refund = mustAddr(loadStd(slice, false));
  const excesses = mustAddr(loadStd(slice, false));
  if (slice.remainingBits < 64) stop("malformed", "That STON.fi swap is truncated.", "hard");
  const deadline = slice.loadUintBig(64);
  if (slice.remainingBits !== 0 || slice.remainingRefs !== 1)
    stop("malformed", "That STON.fi swap has trailing data.", "hard");
  const extra = slice.loadRef().beginParse();
  const minimumOut = loadStrictCoins(extra);
  const receiver = mustAddr(loadStd(extra, false));
  const fwdGas = loadStrictCoins(extra);
  if (extra.remainingBits < 1) stop("malformed", "That STON.fi swap is truncated.", "hard");
  if (extra.loadBit())
    stop("unknown", "That STON.fi swap has a custom payload. Not reviewed.", "policy");
  const refundFwd = loadStrictCoins(extra);
  if (extra.remainingBits < 1) stop("malformed", "That STON.fi swap is truncated.", "hard");
  if (extra.loadBit())
    stop("unknown", "That STON.fi swap has a refund payload. Not reviewed.", "policy");
  if (extra.remainingBits < 16) stop("malformed", "That STON.fi swap is truncated.", "hard");
  const refFeeBps = extra.loadUint(16);
  const refAddress = mustAddr(loadStd(extra, false));
  if (extra.remainingBits !== 0 || extra.remainingRefs !== 0)
    stop("malformed", "That STON.fi swap has trailing data.", "hard");
  if (refFeeBps > 100)
    stop(
      "unknown",
      `The referral fee field is ${refFeeBps} bps, above the 100 bps figure in STON.fi's docs. Not reviewed.`,
      "policy",
    );
  return {
    tokenWallet,
    refund,
    excesses,
    deadline,
    minimumOut,
    receiver,
    fwdGas,
    refundFwd,
    refFeeBps,
    refAddress,
  };
}

function gasLine(attached: bigint, body: bigint, guide: bigint | null): string {
  if (attached < body)
    return `The message attaches ${gram(attached)}, which is less than the amount in the body, ${gram(body)}.`;
  const diff = attached - body;
  const guideText =
    guide !== null && diff === guide
      ? ` The difference equals the ${gram(guide)} figure used for this protocol's gas.`
      : "";
  return `The message attaches ${gram(attached)}. The body amount is ${gram(body)}. The difference is ${gram(diff)}.${guideText} The difference is not proven to be only gas.`;
}

function referralLine(referral: Address | null, index: Index): string {
  return referral
    ? `Referral address is ${who(referral, index)}. A referral can be paid out of the swap.`
    : "No referral address is set.";
}

function responseLine(response: Address | null, index: Index): string {
  if (!response)
    return "No response address is in the body. Where any leftover GRAM goes is not proven here.";
  return `The response-address field is ${who(response, index)}. Whether leftover GRAM is returned, or how much, is not proven here.`;
}

function buildIndex(ownText: string): Index {
  const outer = parseOuter(ownText);
  const pinnedByRaw = new Map<string, string>();
  const claim = (key: string, label: string) => {
    if (pinnedByRaw.has(key)) throw new Error("Pinned TON address collision.");
    pinnedByRaw.set(key, label);
  };
  const nativeRaw = raw(ton.Address.parse(DEDUST_NATIVE_VAULT));
  claim(nativeRaw, "the pinned DeDust native vault");
  const jettonByRaw = new Map<string, TradableJetton>();
  const ptonByRaw = new Map<string, StonfiJetton>();
  let usdtRaw = "";
  for (const entry of TRADABLE_JETTONS) {
    const wallet = derivePinnedJettonWallet(ton, entry, outer.address);
    const key = raw(wallet);
    claim(key, `this wallet's derived ${entry.symbol} jetton wallet`);
    jettonByRaw.set(key, entry);
    if (entry.symbol === "USDT") usdtRaw = key;
    claim(raw(ton.Address.parse(entry.master)), `the pinned ${entry.symbol} jetton master`);
    claim(raw(ton.Address.parse(entry.pool)), `the pinned ${entry.symbol} pool`);
    if (entry.venue === "dedust") {
      claim(
        raw(ton.Address.parse(entry.jettonVault)),
        `the pinned DeDust ${entry.symbol} jetton vault`,
      );
    } else {
      const pton = raw(ton.Address.parse(entry.routerPtonWallet));
      claim(pton, `the pinned STON.fi ${entry.symbol} proxy-TON (pTON) wallet`);
      claim(raw(ton.Address.parse(entry.router)), `the pinned STON.fi ${entry.symbol} router`);
      claim(
        raw(ton.Address.parse(entry.routerJettonWallet)),
        `the pinned STON.fi ${entry.symbol} router jetton wallet`,
      );
      ptonByRaw.set(pton, entry);
    }
  }
  if (!usdtRaw) throw new Error("Pinned USDT wallet missing.");
  return {
    own: outer.address,
    ownRaw: raw(outer.address),
    usdtRaw,
    nativeRaw,
    jettonByRaw,
    ptonByRaw,
    pinnedByRaw,
  };
}

function row(
  partial: Omit<ExplainedMessage, "signable" | "lines"> & { lines: string[] },
  book: { amountNano: bigint | null; usdtUnits: bigint | null; usdtKnown: boolean },
): Internal {
  return { signable: false, ...partial, lines: [...partial.lines, REFUSED], ...book };
}

function unknownRow(
  line: string,
  amountNano: bigint | null,
  usdtKnown: boolean,
  facts: Record<string, string> | null = null,
): Internal {
  return row(
    { verdict: "unknown", kind: "unknown", lines: [line], facts },
    { amountNano, usdtUnits: null, usdtKnown },
  );
}

function hardRow(line: string, amountNano: bigint | null, usdtKnown: boolean): Internal {
  return row(
    { verdict: "malformed", kind: "malformed", lines: [line], facts: null },
    { amountNano, usdtUnits: null, usdtKnown },
  );
}

function publishedOnWrongContract(op: number): string {
  const name = PUBLISHED[op];
  const hex = hexOp(op);
  if (!name)
    return `Unknown contract call, opcode ${hex}. No game contract is pinned, so this is not identified as a game action.`;
  if (!PIN_CHECKED_OPS.has(op))
    return `Opcode ${hex} is published as ${name}. This decoder does not review that action, so it is not identified. An opcode alone is not enough.`;
  return `Opcode ${hex} is published as ${name}, but this message is not to the pinned contract and message layer reviewed for that action. A matching opcode elsewhere is not that action. Not identified.`;
}

function usdtDecisionNotes(body: Tep74, index: Index, attached: bigint, bounce: boolean): string[] {
  const reasons: string[] = [];
  if (body.units <= 0n) reasons.push("the amount is zero");
  if (body.units > USDT_SEND_CAP_UNITS)
    reasons.push(`it is over the ${USDT_SEND_CAP} USDT signer cap`);
  if (raw(body.destination) === index.ownRaw)
    reasons.push("the USDT destination field is this wallet");
  if (!body.response || raw(body.response) !== index.ownRaw)
    reasons.push("the response-address field is missing or is not this wallet");
  if (!bounce) reasons.push("the jetton wallet address is not bounceable");
  if (body.forwardNano > attached)
    reasons.push("the forward amount field is more than the message carries");
  if (attached > USDT_ATTACH_NOTE_NANO)
    reasons.push("attached GRAM is above the 1 GRAM USDT attach cap");
  if (body.forwardNano > USDT_FORWARD_NOTE_NANO)
    reasons.push("forwarded GRAM is above the 0.2 GRAM forward cap");
  if (reasons.length)
    return [
      `This USDT message fails the copied per-message checks in this decoder: ${reasons.join("; ")}. The signer also needs its USDT wallet read, which this decoder does not have. This decoder does not sign.`,
    ];
  return [
    "This USDT message matches the copied per-message checks tested here. The signer also needs its USDT wallet read, which this decoder does not have, so signer acceptance is not proven. Batch caps still apply. This decoder does not sign.",
  ];
}

function usdtCapNotes(
  symbol: string,
  units: bigint,
  forwardNano: bigint,
  attached: bigint,
): string[] {
  if (symbol !== "USDT") return [];
  const notes: string[] = [];
  if (units > USDT_SEND_CAP_UNITS) notes.push(`That is over the ${USDT_SEND_CAP} USDT signer cap.`);
  if (forwardNano > USDT_FORWARD_NOTE_NANO)
    notes.push(
      `Forwarded GRAM is above 0.2 GRAM, the signer's per-transfer forward cap. The forward amount is a body field; any return is not proven.`,
    );
  if (attached > USDT_ATTACH_NOTE_NANO)
    notes.push(
      "Attached GRAM is above 1 GRAM, the signer's per-transfer attach cap for official USDT.",
    );
  return notes;
}

function bounceNote(bounce: boolean): string {
  return bounce
    ? "Bounce is on."
    : "Bounce is off in the message address. Any return if the destination is missing or fails is not proven here.";
}

function swapDangerLines(
  index: Index,
  terms: {
    amount: bigint;
    minimumOut: bigint;
    deadline: bigint;
    bounce: boolean;
    attached: bigint;
    addresses: readonly (readonly [string, Address | null])[];
    referral?: Address | null;
    gasFields?: readonly (readonly [string, bigint])[];
  },
): string[] {
  const lines: string[] = [];
  if (terms.amount === 0n) lines.push("Danger: the swap amount field is zero.");
  if (terms.minimumOut === 0n)
    lines.push("Danger: the minimum-out field is zero, so the body sets no output floor.");
  for (const [label, address] of terms.addresses) {
    if (!address) lines.push(`Danger: no ${label} address is in the body.`);
    else if (raw(address) !== index.ownRaw)
      lines.push(`Danger: the ${label} address field is not this wallet.`);
  }
  if (terms.referral && raw(terms.referral) !== index.ownRaw)
    lines.push("Danger: the referral address field is not this wallet.");
  if (!terms.bounce) lines.push("Danger: bounce is off in the message address.");
  if (terms.deadline === 0n) lines.push("Danger: the deadline field is zero.");
  lines.push(
    "The deadline is a body field only. This pure decoder has no clock, so whether it has expired is not proven.",
  );
  for (const [label, value] of terms.gasFields ?? []) {
    if (value > terms.attached)
      lines.push(
        `Danger: the ${label} field, ${gram(value)}, is more than the ${gram(terms.attached)} attached to this message.`,
      );
  }
  lines.push("No quote or slippage proof exists in this body.");
  return lines;
}

function jettonFacts(entry: TradableJetton, body: Tep74, attached: bigint): Record<string, string> {
  return {
    symbol: entry.symbol,
    units: body.units.toString(),
    decimals: String(entry.decimals),
    destination: raw(body.destination),
    response: body.response ? raw(body.response) : "none",
    forwardNano: body.forwardNano.toString(),
    attachedNano: attached.toString(),
    queryId: body.queryId.toString(),
    opcode: "0x0f8a7ea5",
  };
}

function catchForward(
  error: unknown,
  lineFacts: Record<string, string>,
  amountNano: bigint,
  units: bigint,
  symbol: string,
): Internal | null {
  if (!(error instanceof ParseStop)) return null;
  if (error.code === "hard" || error.code === "anycast" || error.code === "workchain") throw error;
  const usdtUnits = symbol === "USDT" ? units : null;
  return row(
    { verdict: "unknown", kind: "unknown", lines: [error.message], facts: lineFacts },
    { amountNano, usdtUnits, usdtKnown: true },
  );
}

function explainDedustNative(
  cell: Cell,
  index: Index,
  attached: bigint,
  bounce: boolean,
): Internal {
  const slice = cell.beginParse();
  slice.loadUint(32);
  if (slice.remainingBits < 64) stop("malformed", "That DeDust swap is truncated.", "hard");
  const queryId = slice.loadUintBig(64);
  const amount = loadStrictCoins(slice);
  const step = parseDedustTail(slice);
  const entry = TRADABLE_JETTONS.find(
    (item): item is DedustJetton => item.venue === "dedust" && samePin(step.pool, item.pool),
  );
  if (!entry)
    stop(
      "unknown",
      "DeDust native-vault opcode on the pinned vault, but the pool is not one SolPortal has pinned. Unknown pool.",
      "policy",
    );
  const facts: Record<string, string> = {
    venue: "dedust",
    direction: "TON_TO_JETTON",
    symbol: entry.symbol,
    bodyNano: amount.toString(),
    minimumOut: step.limit.toString(),
    pool: raw(step.pool),
    recipient: raw(step.recipient),
    deadline: step.deadline.toString(),
    queryId: queryId.toString(),
    referral: step.referral ? raw(step.referral) : "none",
    attachedNano: attached.toString(),
    opcode: "0xea06185d",
  };
  return row(
    {
      verdict: "explained",
      kind: "dedust-native-swap",
      facts,
      lines: [
        `DeDust given-in swap on the pinned native vault, into the pinned ${entry.symbol} pool.`,
        `Body swap amount is ${gram(amount)}.`,
        `Minimum out is ${token(step.limit, entry.decimals, entry.symbol)}. That is a floor, not a quote, and not an amount you are promised.`,
        `Output recipient is ${who(step.recipient, index)}.`,
        referralLine(step.referral, index),
        `Deadline field is unix ${step.deadline.toString()}. Query id ${queryId.toString()}.`,
        gasLine(attached, amount, DEDUST_NATIVE_GAS_NANO),
        "Single hop, no fulfill payload, and no reject payload.",
        ...swapDangerLines(index, {
          amount,
          minimumOut: step.limit,
          deadline: step.deadline,
          bounce,
          attached,
          addresses: [["output recipient", step.recipient]],
          referral: step.referral,
        }),
        bounceNote(bounce),
        "TON Connect still refuses DEX swaps. This result is not a signature.",
      ],
    },
    { amountNano: attached, usdtUnits: null, usdtKnown: true },
  );
}

function explainStonfiBuy(
  cell: Cell,
  entry: StonfiJetton,
  index: Index,
  attached: bigint,
  bounce: boolean,
): Internal {
  const slice = cell.beginParse();
  slice.loadUint(32);
  if (slice.remainingBits < 64) stop("malformed", "That STON.fi transfer is truncated.", "hard");
  const queryId = slice.loadUintBig(64);
  const amount = loadStrictCoins(slice);
  const refund = mustAddr(loadStd(slice, false));
  const swap = parseStonfiSwap(takeEither(slice));
  if (!samePin(swap.tokenWallet, entry.routerJettonWallet))
    stop(
      "unknown",
      `STON.fi proxy transfer on the pinned ${entry.symbol} proxy wallet, but the other token wallet is not the pinned pool. Not identified.`,
      "policy",
    );
  const facts: Record<string, string> = {
    venue: "stonfi",
    direction: "TON_TO_JETTON",
    symbol: entry.symbol,
    bodyNano: amount.toString(),
    minimumOut: swap.minimumOut.toString(),
    tokenWallet: raw(swap.tokenWallet),
    receiver: raw(swap.receiver),
    refund: raw(swap.refund),
    excesses: raw(swap.excesses),
    ptonRefund: raw(refund),
    deadline: swap.deadline.toString(),
    queryId: queryId.toString(),
    refFeeBps: String(swap.refFeeBps),
    refAddress: raw(swap.refAddress),
    attachedNano: attached.toString(),
    opcode: "0x01f3835d",
  };
  return row(
    {
      verdict: "explained",
      kind: "stonfi-buy",
      facts,
      lines: [
        `STON.fi v2 buy on the pinned ${entry.symbol} proxy-TON wallet.`,
        `Body offer is ${gram(amount)}.`,
        `Minimum out is ${token(swap.minimumOut, entry.decimals, entry.symbol)}. That is a floor, not a quote, and not an amount you are promised.`,
        `Output receiver is ${who(swap.receiver, index)}.`,
        `Swap refund address is ${who(swap.refund, index)}. Excesses address is ${who(swap.excesses, index)}.`,
        `Proxy-transfer refund address is ${who(refund, index)}.`,
        `Referral fee field is ${swap.refFeeBps} bps (${swap.refFeeBps}/10000 of output, as STON.fi documents the field). This decoder does not multiply that into tokens. Referral address is ${who(swap.refAddress, index)}.`,
        `Deadline field is unix ${swap.deadline.toString()}. Query id ${queryId.toString()}.`,
        `Swap forward-gas field is ${gram(swap.fwdGas)}. Refund forward-gas field is ${gram(swap.refundFwd)}.`,
        gasLine(attached, amount, null),
        "No custom payload and no refund payload on the swap.",
        ...swapDangerLines(index, {
          amount,
          minimumOut: swap.minimumOut,
          deadline: swap.deadline,
          bounce,
          attached,
          addresses: [
            ["output receiver", swap.receiver],
            ["swap refund", swap.refund],
            ["excesses", swap.excesses],
            ["proxy-transfer refund", refund],
          ],
          referral: swap.refFeeBps > 0 ? swap.refAddress : null,
          gasFields: [
            ["swap forward-gas", swap.fwdGas],
            ["refund forward-gas", swap.refundFwd],
          ],
        }),
        bounceNote(bounce),
        "TON Connect still refuses DEX swaps. This result is not a signature.",
      ],
    },
    { amountNano: attached, usdtUnits: null, usdtKnown: true },
  );
}

function forwardOpcode(forward: Slice): number | "empty" | "short" {
  if (forward.remainingBits === 0 && forward.remainingRefs === 0) return "empty";
  if (forward.remainingBits < 32) return "short";
  return forward.preloadUint(32);
}

function explainJetton(
  cell: Cell,
  entry: TradableJetton,
  index: Index,
  attached: bigint,
  bounce: boolean,
): Internal {
  const body = parseTep74(cell);
  const facts = jettonFacts(entry, body, attached);
  const usdtUnits = entry.symbol === "USDT" ? body.units : null;
  const book = { amountNano: attached, usdtUnits, usdtKnown: true };
  const capNotes = usdtCapNotes(entry.symbol, body.units, body.forwardNano, attached);
  const overpay =
    body.forwardNano > attached
      ? `Forwarded ${gram(body.forwardNano)} is more than the ${gram(attached)} this message carries.`
      : null;
  const say = (lines: string[]) => [
    ...lines,
    ...(overpay ? [overpay] : []),
    ...capNotes,
    bounceNote(bounce),
  ];
  const op = forwardOpcode(body.forward);
  if (op === "short")
    stop("malformed", "That jetton forward payload is truncated or has trailing bits.", "hard");
  if (body.custom) {
    const extra =
      typeof op === "number" && DEX_FORWARD_OPS.has(op)
        ? " The forward opcode is a published DEX opcode."
        : "";
    return row(
      {
        verdict: "unknown",
        kind: "unknown",
        facts,
        lines: say([
          `Derived ${entry.symbol} wallet, jetton-transfer opcode, amount ${token(body.units, entry.decimals, entry.symbol)}.`,
          `Custom payload is present.${extra} TEP-74 lets that payload change wallet logic, so this is not a plain transfer and not a reviewed swap.`,
          `Forwarded ${gram(body.forwardNano)} is the forward amount addressed to ${who(body.destination, index)}; any return is not proven.`,
          responseLine(body.response, index),
        ]),
      },
      book,
    );
  }
  if (typeof op === "number" && DEX_FORWARD_OPS.has(op)) {
    try {
      if (op === 0xe3a0d482 && entry.venue === "dedust") {
        const slice = body.forward;
        slice.loadUint(32);
        const step = parseDedustTail(slice);
        if (!samePin(body.destination, entry.jettonVault) || !samePin(step.pool, entry.pool))
          stop(
            "unknown",
            "DeDust jetton-swap opcode, but the vault or the pool is not this pinned pair. Not identified.",
            "policy",
          );
        const swapFacts: Record<string, string> = {
          ...facts,
          venue: "dedust",
          direction: "JETTON_TO_TON",
          minimumOut: step.limit.toString(),
          pool: raw(step.pool),
          recipient: raw(step.recipient),
          deadline: step.deadline.toString(),
          referral: step.referral ? raw(step.referral) : "none",
          forwardOpcode: "0xe3a0d482",
        };
        return row(
          {
            verdict: "explained",
            kind: "dedust-jetton-swap",
            facts: swapFacts,
            lines: say([
              `DeDust given-in swap from the derived ${entry.symbol} wallet into the pinned ${entry.symbol} vault and pool.`,
              `Jetton amount field: ${token(body.units, entry.decimals, entry.symbol)}.`,
              `Minimum out is ${gram(step.limit)}. That is a floor on the GRAM side, not a quote, and not an amount you are promised.`,
              `Output recipient is ${who(step.recipient, index)}.`,
              referralLine(step.referral, index),
              `Forwarded ${gram(body.forwardNano)} is the forward amount addressed to the vault with the swap; any return is not proven.`,
              responseLine(body.response, index),
              `Deadline field is unix ${step.deadline.toString()}. Query id ${body.queryId.toString()}.`,
              "Single hop, no fulfill payload, no reject payload, and no custom jetton payload.",
              ...swapDangerLines(index, {
                amount: body.units,
                minimumOut: step.limit,
                deadline: step.deadline,
                bounce,
                attached,
                addresses: [
                  ["output recipient", step.recipient],
                  ["response", body.response],
                ],
                referral: step.referral,
              }),
              "TON Connect still refuses DEX swaps. This result is not a signature.",
            ]),
          },
          book,
        );
      }
      if (op === 0x6664de2a && entry.venue === "stonfi") {
        const swap = parseStonfiSwap(body.forward);
        if (
          !samePin(body.destination, entry.router) ||
          !samePin(swap.tokenWallet, entry.routerPtonWallet)
        )
          stop(
            "unknown",
            "STON.fi swap opcode, but the router or the other token wallet is not this pinned pool. Not identified.",
            "policy",
          );
        const swapFacts: Record<string, string> = {
          ...facts,
          venue: "stonfi",
          direction: "JETTON_TO_TON",
          minimumOut: swap.minimumOut.toString(),
          tokenWallet: raw(swap.tokenWallet),
          receiver: raw(swap.receiver),
          refund: raw(swap.refund),
          excesses: raw(swap.excesses),
          deadline: swap.deadline.toString(),
          refFeeBps: String(swap.refFeeBps),
          refAddress: raw(swap.refAddress),
          forwardOpcode: "0x6664de2a",
        };
        return row(
          {
            verdict: "explained",
            kind: "stonfi-sell",
            facts: swapFacts,
            lines: say([
              `STON.fi v2 sell from the derived ${entry.symbol} wallet to the pinned ${entry.symbol} router.`,
              `Jetton amount field: ${token(body.units, entry.decimals, entry.symbol)}.`,
              `Minimum out is ${gram(swap.minimumOut)} of proxy-TON (9 decimals). That is a floor, not proof of GRAM received.`,
              `Output receiver is ${who(swap.receiver, index)}.`,
              `Swap refund address is ${who(swap.refund, index)}. Excesses address is ${who(swap.excesses, index)}.`,
              `Referral fee field is ${swap.refFeeBps} bps. This decoder does not multiply that into tokens. Referral address is ${who(swap.refAddress, index)}.`,
              `Forwarded ${gram(body.forwardNano)} is the forward amount addressed to the router with the swap; any return is not proven.`,
              responseLine(body.response, index),
              `Deadline field is unix ${swap.deadline.toString()}. Query id ${body.queryId.toString()}.`,
              `Swap forward-gas field is ${gram(swap.fwdGas)}. Refund forward-gas field is ${gram(swap.refundFwd)}.`,
              "No custom payload and no refund payload.",
              ...swapDangerLines(index, {
                amount: body.units,
                minimumOut: swap.minimumOut,
                deadline: swap.deadline,
                bounce,
                attached,
                addresses: [
                  ["output receiver", swap.receiver],
                  ["swap refund", swap.refund],
                  ["excesses", swap.excesses],
                  ["response", body.response],
                ],
                referral: swap.refFeeBps > 0 ? swap.refAddress : null,
                gasFields: [
                  ["swap forward-gas", swap.fwdGas],
                  ["refund forward-gas", swap.refundFwd],
                ],
              }),
              "TON Connect still refuses DEX swaps. This result is not a signature.",
            ]),
          },
          book,
        );
      }
      stop(
        "unknown",
        `Forward opcode ${hexOp(op)} is a published DEX opcode, but it is not a reviewed swap for this pinned ${entry.symbol} wallet. Not identified.`,
        "policy",
      );
    } catch (error) {
      const caught = catchForward(error, facts, attached, body.units, entry.symbol);
      if (caught) {
        const refused = caught.lines[caught.lines.length - 1]!;
        return { ...caught, lines: [...say(caught.lines.slice(0, -1)), refused] };
      }
      throw error;
    }
  }
  if (op === "empty" || op === 0) {
    const comment = op === "empty" ? "" : readComment(body.forward);
    if (op === 0 && comment === null)
      return row(
        {
          verdict: "unknown",
          kind: "unknown",
          facts,
          lines: say([
            `Derived ${entry.symbol} wallet, amount ${token(body.units, entry.decimals, entry.symbol)}.`,
            "The forward text is not plain text, so it is not shown. Not a reviewed transfer.",
          ]),
        },
        book,
      );
    const pinnedRecipient = index.pinnedByRaw.get(raw(body.destination));
    if (pinnedRecipient)
      return row(
        {
          verdict: "unknown",
          kind: "unknown",
          facts,
          lines: say([
            `Derived ${entry.symbol} wallet body names ${token(body.units, entry.decimals, entry.symbol)} for ${pinnedRecipient}.`,
            "The forward payload is not the reviewed swap for that contract. Not identified as a swap or as a plain transfer.",
            `Forwarded ${gram(body.forwardNano)} is the forward amount in the body; any return is not proven.`,
          ]),
        },
        book,
      );
    const commentLine = comment ? `Forward comment is "${comment}".` : "No forward comment.";
    const notes =
      entry.symbol === "USDT" ? usdtDecisionNotes(body, index, attached, bounce) : capNotes;
    const signerLine =
      entry.symbol === "USDT"
        ? "Official USDT is the only jetton the signer can accept, and only under the existing caps. This result is not a signature."
        : "The signer still refuses every jetton except official USDT under the existing caps. This result is not a signature.";
    return row(
      {
        verdict: "explained",
        kind: "jetton-transfer",
        facts: comment ? { ...facts, comment } : facts,
        lines: [
          `Jetton transfer from the derived ${entry.symbol} wallet: ${token(body.units, entry.decimals, entry.symbol)}.`,
          `Jetton recipient is ${who(body.destination, index)}.`,
          "That recipient is not in this decoder's pinned address set (DeDust native and jetton vaults, STON.fi routers and proxy-TON wallets, pools, masters, router wallets, or this wallet's derived jetton wallets). It may be a game or any other contract. What it does with the tokens is not known.",
          `Forwarded ${gram(body.forwardNano)} is the forward amount addressed to that recipient; any return is not proven.`,
          responseLine(body.response, index),
          commentLine,
          `Query id ${body.queryId.toString()}. No custom payload.`,
          signerLine,
          ...(overpay ? [overpay] : []),
          ...notes,
          bounceNote(bounce),
        ],
      },
      book,
    );
  }
  return row(
    {
      verdict: "unknown",
      kind: "unknown",
      facts,
      lines: say([
        `Derived ${entry.symbol} wallet, amount ${token(body.units, entry.decimals, entry.symbol)}.`,
        `Forward opcode ${typeof op === "number" ? hexOp(op) : "unknown"} was not decoded. Not a plain transfer.`,
        `Forwarded ${gram(body.forwardNano)} is the forward amount addressed to ${who(body.destination, index)}; any return is not proven.`,
      ]),
    },
    book,
  );
}

function explainNft(cell: Cell, index: Index, attached: bigint, bounce: boolean): Internal {
  const slice = cell.beginParse();
  slice.loadUint(32);
  if (slice.remainingBits < 64) stop("malformed", "That NFT-shaped payload is truncated.", "hard");
  const queryId = slice.loadUintBig(64);
  const owner = mustAddr(loadStd(slice, false));
  const responseLoaded = loadStd(slice, true);
  const response = responseLoaded.kind === "none" ? null : responseLoaded.address;
  if (slice.remainingBits < 1) stop("malformed", "That NFT-shaped payload is truncated.", "hard");
  const custom = slice.loadBit();
  if (custom) {
    if (slice.remainingRefs < 1) stop("malformed", "That NFT-shaped payload is truncated.", "hard");
    slice.loadRef();
  }
  const forwardNano = loadStrictCoins(slice);
  if (slice.remainingBits < 1) stop("malformed", "That NFT-shaped payload is truncated.", "hard");
  const forwardRef = slice.loadBit();
  if (forwardRef) {
    if (slice.remainingRefs < 1) stop("malformed", "That NFT-shaped payload is truncated.", "hard");
    slice.loadRef();
    if (slice.remainingBits !== 0 || slice.remainingRefs !== 0)
      stop("malformed", "That NFT-shaped payload has trailing data.", "hard");
  }
  const inline = !forwardRef && (slice.remainingBits !== 0 || slice.remainingRefs !== 0);
  return row(
    {
      verdict: "unknown",
      kind: "nft-shape",
      facts: {
        opcode: "0x5fcc3d14",
        queryId: queryId.toString(),
        newOwner: raw(owner),
        response: response ? raw(response) : "none",
        forwardNano: forwardNano.toString(),
        attachedNano: attached.toString(),
        custom: custom ? "1" : "0",
      },
      lines: [
        "The body matches a TEP-62 NFT transfer shape.",
        `New owner field is ${who(owner, index)}.`,
        responseLine(response, index),
        `Forwarded ${gram(forwardNano)} is the forward amount addressed to the new-owner field; any return is not proven.`,
        custom ? "A custom payload is present and was not decoded." : "No custom payload.",
        forwardRef || inline
          ? "A forward payload is present and was not decoded."
          : "No forward payload.",
        "No NFT collection is pinned. The contract, the item, and any value are not proven by this body. Not identified as a specific NFT.",
        bounceNote(bounce),
        `Query id ${queryId.toString()}. The signer still refuses NFT transfers.`,
      ],
    },
    { amountNano: attached, usdtUnits: null, usdtKnown: true },
  );
}

function explainComment(
  cell: Cell,
  index: Index,
  attached: bigint,
  bounce: boolean,
  dest: Address,
): Internal {
  const text = readComment(cell.beginParse());
  if (text === null)
    return unknownRow(
      "Comment opcode, but the text is not plain text, so it is not shown. Not identified.",
      attached,
      true,
    );
  const facts: Record<string, string> = {
    opcode: "0x00000000",
    comment: text,
    destination: raw(dest),
    attachedNano: attached.toString(),
    bounce: bounce ? "1" : "0",
  };
  return row(
    {
      verdict: "explained",
      kind: "comment",
      facts,
      lines: [
        `Comment send of ${gram(attached)} to ${who(dest, index)}.`,
        bounceNote(bounce),
        text ? `Comment text is "${text}".` : "The comment opcode carries no text.",
        "What that address does with the GRAM is not proven.",
      ],
    },
    { amountNano: attached, usdtUnits: null, usdtKnown: true },
  );
}

function explainCell(
  cell: Cell,
  dest: Address,
  index: Index,
  attached: bigint,
  bounce: boolean,
): Internal {
  const op = peekOp(cell);
  const touchesUsdt = raw(dest) === index.usdtRaw;
  if (op === null)
    return unknownRow(
      "That payload has no opcode. Unknown contract call. No game contract is pinned.",
      attached,
      !touchesUsdt,
    );
  if (raw(dest) === index.nativeRaw) {
    if (op !== 0xea06185d)
      return unknownRow(
        `This is the pinned DeDust native vault, but the opcode is ${hexOp(op)}, not the native swap 0xea06185d. Not identified.`,
        attached,
        true,
      );
    return explainDedustNative(cell, index, attached, bounce);
  }
  const pton = index.ptonByRaw.get(raw(dest));
  if (pton) {
    if (op !== 0x01f3835d)
      return unknownRow(
        `This is the pinned STON.fi proxy-TON wallet for ${pton.symbol}, but the opcode is ${hexOp(op)}, not 0x01f3835d. Not identified.`,
        attached,
        true,
      );
    return explainStonfiBuy(cell, pton, index, attached, bounce);
  }
  const jetton = index.jettonByRaw.get(raw(dest));
  if (jetton) {
    if (op !== 0x0f8a7ea5) {
      const name = PUBLISHED[op];
      return unknownRow(
        `This is the derived ${jetton.symbol} wallet for this owner, but the opcode is ${hexOp(op)}${name ? `, published as ${name},` : ""} not a jetton transfer. Not identified.`,
        attached,
        jetton.symbol !== "USDT",
      );
    }
    return explainJetton(cell, jetton, index, attached, bounce);
  }
  const pinnedDest = index.pinnedByRaw.get(raw(dest));
  if (pinnedDest)
    return unknownRow(
      `This is ${pinnedDest}, but opcode ${hexOp(op)} is not a reviewed action for that destination or message layer. Not identified.`,
      attached,
      true,
    );
  if (op === 0) return explainComment(cell, index, attached, bounce, dest);
  if (op === 0x5fcc3d14) return explainNft(cell, index, attached, bounce);
  return unknownRow(publishedOnWrongContract(op), attached, true);
}

function explainOne(message: ExplainMessage, index: Index): Internal {
  let amount: bigint | null = null;
  let touchesUsdt = false;
  let destKnown = false;
  try {
    if (!message || typeof message !== "object" || Array.isArray(message))
      stop("malformed", "That transaction has a message that could not be read.", "hard");
    for (const key of Object.keys(message)) {
      if (!MESSAGE_KEYS.has(key))
        stop(
          "unknown",
          "That message has a field this decoder does not read. Nothing was identified.",
          "policy",
        );
    }
    amount = validAmount(message.amountNano);
    if (amount === null) stop("malformed", "That transaction has a bad amount.", "hard");
    const outer = parseOuter(message.address);
    touchesUsdt = raw(outer.address) === index.usdtRaw;
    destKnown = true;
    // Match the signer: any present stateInit can deploy code. Empty string still counts.
    if (message.stateInit !== undefined && message.stateInit !== null)
      stop(
        "unknown",
        "This message carries a stateInit, so it can deploy a contract. The body was not decoded.",
        "policy",
      );
    if ("extraCurrency" in message && message.extraCurrency !== undefined)
      stop("unknown", "This message carries an extra currency. It was not decoded.", "policy");
    const payload = message.payload;
    if (payload === undefined || payload === null || payload === "") {
      const pinned = index.pinnedByRaw.get(raw(outer.address));
      if (pinned)
        return unknownRow(
          `Plain GRAM of ${gram(amount)} to ${pinned}, with no payload. That is not a reviewed swap or jetton transfer.`,
          amount,
          true,
        );
      return row(
        {
          verdict: "explained",
          kind: "plain",
          facts: {
            attachedNano: amount.toString(),
            destination: raw(outer.address),
            bounce: outer.bounce ? "1" : "0",
          },
          lines: [
            `Plain GRAM send of ${gram(amount)} to ${who(outer.address, index)}.`,
            bounceNote(outer.bounce),
            "There is no payload and no opcode. What that address does with the GRAM is not proven.",
          ],
        },
        { amountNano: amount, usdtUnits: null, usdtKnown: true },
      );
    }
    return explainCell(readRoot(payload), outer.address, index, amount, outer.bounce);
  } catch (error) {
    if (!(error instanceof ParseStop)) throw error;
    // Only a fully read non-USDT destination can be left out of the USDT sum.
    // A failure on the derived USDT wallet, or before the destination was accepted, is incomplete.
    const usdtKnown = destKnown && !touchesUsdt;
    if (error.verdict === "malformed") return hardRow(error.message, amount, usdtKnown);
    return unknownRow(error.message, amount, usdtKnown);
  }
}

function closedBatch(lines: string[]): ExplainBatch {
  return {
    signable: false,
    unwired: true,
    messages: [],
    lines: [...lines, REFUSED],
    totalNano: null,
    totalUsdtUnits: null,
    overGramCap: true,
    overUsdtCap: true,
    overMessageCap: true,
  };
}

/**
 * Explain one TON Connect sendTransaction body. Always refuses to sign.
 * Amounts over the 75 GRAM / 50 USDT caps are reported; those caps are not changed.
 */
export function explainTonConnectMessages(
  messages: readonly ExplainMessage[],
  ctx: { ownAddress: string },
): ExplainBatch {
  if (
    !ctx ||
    typeof ctx !== "object" ||
    Array.isArray(ctx) ||
    Object.keys(ctx).some((key) => key !== "ownAddress")
  )
    return closedBatch([
      "The context must be only this wallet's address. A supplied jetton wallet is not accepted.",
    ]);
  if (!Array.isArray(messages) || messages.length < 1)
    return closedBatch(["That transaction has no messages."]);
  if (messages.length > TON_CONNECT_EXPLAIN_MAX_MESSAGES)
    return closedBatch([
      `${messages.length} messages were not decoded. This decoder reviews at most ${TON_CONNECT_EXPLAIN_MAX_MESSAGES}, and the signer accepts at most ${TON_CONNECT_EXPLAIN_MESSAGE_CAP}. Totals were not computed.`,
    ]);
  let index: Index;
  try {
    index = buildIndex(ctx.ownAddress);
  } catch (error) {
    if (error instanceof ParseStop) return closedBatch([error.message]);
    throw error;
  }
  const internals = messages.map((message) => explainOne(message, index));
  let totalGram: bigint | null = 0n;
  let usdt: bigint | null = 0n;
  for (const item of internals) {
    if (item.amountNano === null || totalGram === null) totalGram = null;
    else totalGram += item.amountNano;
    if (!item.usdtKnown || usdt === null) usdt = null;
    else if (item.usdtUnits !== null) usdt += item.usdtUnits;
  }
  const lines = [
    "Nothing here is approved for signing. The signer still allows only plain GRAM/comments with optional address-bound stateInit, and official USDT, under the existing caps.",
  ];
  if (totalGram === null)
    lines.push(
      "The GRAM total is incomplete because a message amount was not accepted. Treated as over the cap.",
    );
  else {
    lines.push(`Total attached GRAM is ${gram(totalGram)}.`);
    if (totalGram > TON_SEND_CAP_NANO)
      lines.push(
        `That total is over the ${TON_SEND_CAP_TON} GRAM cap. Splitting it across messages does not raise the cap.`,
      );
    else
      lines.push(
        `The attached GRAM total is within the ${TON_SEND_CAP_TON} GRAM cap. This decoder still does not sign.`,
      );
  }
  if (messages.length > TON_CONNECT_EXPLAIN_MESSAGE_CAP)
    lines.push(
      `${messages.length} messages is more than the ${TON_CONNECT_EXPLAIN_MESSAGE_CAP} the signer accepts.`,
    );
  if (usdt === null)
    lines.push(
      `The USDT total is incomplete because a message was not fully read. Treated as over the ${USDT_SEND_CAP} USDT cap.`,
    );
  else {
    lines.push(
      `USDT units in identified bodies for the derived USDT wallet: ${token(usdt, 6, "USDT")}.`,
    );
    if (usdt > USDT_SEND_CAP_UNITS)
      lines.push(
        `That is over the ${USDT_SEND_CAP} USDT cap. Splitting it across messages does not raise the cap.`,
      );
  }
  lines.push(REFUSED);
  return {
    signable: false,
    unwired: true,
    messages: internals.map(
      ({ amountNano: _amount, usdtUnits: _units, usdtKnown: _known, ...message }) => message,
    ),
    lines,
    totalNano: totalGram === null ? null : totalGram.toString(),
    totalUsdtUnits: usdt === null ? null : usdt.toString(),
    overGramCap: totalGram === null || totalGram > TON_SEND_CAP_NANO,
    overUsdtCap: usdt === null || usdt > USDT_SEND_CAP_UNITS,
    overMessageCap: messages.length > TON_CONNECT_EXPLAIN_MESSAGE_CAP,
  };
}
