// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * PR0 shared send contract (Joe-approved 5-worker plan, 2026-12-30).
 * One adapter shape for every ecosystem; a chain is sendable only
 * when every leg is real and phone-proved. Until then its adapter
 * returns a typed not-yet refusal and the coin-detail Send door is
 * gated show-and-explain. PR0 adds NO signer and enables NO new send:
 * existing SOL / GRAM / TON-USDT sends keep their current paths and
 * caps; future rows in the registry are gated (enabled: false).
 *
 * Locked rules: exact identity never symbol; signer builds and
 * re-derives cap/fee/destination from exact bytes (UI caps, server
 * quotes and simulation are never authorization); bigint base units;
 * priced/registry-only v1 — unpriced refuses because the signer
 * cannot cap what it cannot value; no SolPortal fee on plain sends.
 */
import { MAINNET_SEND_CAP_SOL } from "../../../extension/src/shared/networks.ts";

export type SendChainId = "solana" | "ethereum" | "bnb" | "bitcoin" | "ton";

/** Exact asset identity. Symbol is display only and never part of identity. */
export type SendAssetIdentity =
  | { chain: "solana"; kind: "native" }
  | { chain: "solana"; kind: "spl"; mint: string; programId: string; decimals: number }
  | { chain: "ethereum" | "bnb"; kind: "native"; chainId: 1 | 56 }
  | { chain: "ethereum" | "bnb"; kind: "erc20"; chainId: 1 | 56; contract: string; decimals: number }
  | { chain: "bitcoin"; kind: "native" }
  | { chain: "ton"; kind: "native" }
  | { chain: "ton"; kind: "jetton"; master: string; decimals: number };

export type SendIntent = {
  /** Caller-generated, single-use; replay of an intentId must refuse. */
  intentId: string;
  asset: SendAssetIdentity;
  /** Full recipient address, exactly as reviewed. Never truncated. */
  destination: string;
  amountUnits: bigint;
  /** Unix ms after which the intent must refuse, even if reviewed. */
  expiresAtMs: number;
};

export type SendRefusalCode =
  | "not-yet" | "unpriced" | "stale-price" | "price-divergence" | "over-cap"
  | "bad-identity" | "bad-address" | "expired" | "replay" | "unknown-outcome" | "unsupported";

export type SendRefusal = { ok: false; code: SendRefusalCode; reason: string };
export type SendOk<T> = { ok: true; value: T };
export type SendResult<T> = SendOk<T> | SendRefusal;
export const sendRefuse = (code: SendRefusalCode, reason: string): SendRefusal => ({ ok: false, code, reason });

export type SendFeeQuote = {
  /** Native-unit fee estimate and the signer-enforced maximum. */
  feeUnits: bigint;
  feeCeilingUnits: bigint;
  /** Rent/gas that is part of the value cap (e.g. Solana ATA rent), native units. */
  rentUnits: bigint;
  quotedAtMs: number;
};

export type SendReviewLedger = {
  youSend: string;
  youSendUsd: string | null;
  network: string;
  /** Mint/contract/master, or "Native coin". */
  assetIdentity: string;
  /** FULL recipient, mono break-all in UI. Truncation is a contract violation. */
  to: string;
  recipientGets: string;
  feeEstimate: string;
  feeMaximum: string;
  solportalFee: "$0";
  betaCap: string;
  capSharePct: number;
  leftInWallet: string;
  checkResult: string;
  finality: string;
  swipeLabel: string;
};

/**
 * The adapter every ecosystem implements, one signer per PR.
 * sign() is keystore-only and re-asserts the cap on decoded bytes;
 * broadcast() persists the unknown-outcome lock BEFORE broadcasting.
 */
export interface SendAdapter<Unsigned = unknown, Signed = unknown> {
  readonly chain: SendChainId;
  identity(asset: SendAssetIdentity): SendResult<SendAssetIdentity>;
  validateAddress(to: string): SendResult<string>;
  readBalance(asset: SendAssetIdentity): Promise<SendResult<bigint>>;
  quoteFee(intent: SendIntent): Promise<SendResult<SendFeeQuote>>;
  build(intent: SendIntent, fee: SendFeeQuote): Promise<SendResult<{ unsigned: Unsigned; ledger: SendReviewLedger }>>;
  simulate(unsigned: Unsigned): Promise<SendResult<{ note: string }>>;
  verifyBeforeSign(unsigned: Unsigned, intent: SendIntent, ledger: SendReviewLedger): SendResult<true>;
  sign(unsigned: Unsigned, intent: SendIntent): Promise<SendResult<Signed>>;
  broadcast(signed: Signed, intent: SendIntent): Promise<SendResult<{ id: string }>>;
  track(id: string): Promise<SendResult<"pending" | "confirmed" | "failed" | "unknown">>;
}

/** Adapter for a chain whose signer does not exist yet: every leg refuses typed. */
export function notYetAdapter(chain: SendChainId, reason: string): SendAdapter {
  const refuse = () => sendRefuse("not-yet", reason);
  return {
    chain,
    identity: refuse, validateAddress: refuse,
    readBalance: async () => refuse(), quoteFee: async () => refuse(),
    build: async () => refuse(), simulate: async () => refuse(),
    verifyBeforeSign: refuse, sign: async () => refuse(),
    broadcast: async () => refuse(), track: async () => refuse(),
  };
}

/* ---------------- signer caps registry ---------------- */

export type SendCapRow = {
  key: string;
  chain: SendChainId;
  label: string;
  /** Hard unit ceiling in base units; works even if prices break. */
  unitCeiling: bigint;
  decimals: number;
  /** Value cap in SOL-equivalent; null = unit ceiling only (grandfathered live caps). */
  valueCapSol: number | null;
  /** false = planned ceiling only; sending refuses until its signer PR lands. */
  enabled: boolean;
};

/**
 * Signer-side caps registry. Enabled rows mirror live caps exactly
 * (SOL 1, GRAM 75, TON USDT 50 — mainnet-core asserts stay the
 * enforcement on those paths). Gated rows carry the plan's ceilings
 * so chain PRs cannot invent bigger ones: ETH 0.04, BNB 0.2,
 * BTC 0.002, pinned stables 50, TON jettons 25 GRAM-equivalent.
 */
export const SEND_CAPS_REGISTRY: readonly SendCapRow[] = Object.freeze(([

  { key: "solana.native", chain: "solana", label: "SOL", unitCeiling: BigInt(Math.round(MAINNET_SEND_CAP_SOL * 1e9)), decimals: 9, valueCapSol: MAINNET_SEND_CAP_SOL, enabled: true },
  // PR1: enabled; per-mint unit ceilings live in spl-send.ts, value cap here.
  { key: "solana.spl", chain: "solana", label: "Solana coin", unitCeiling: 0n, decimals: 0, valueCapSol: 1, enabled: true },
  { key: "ton.native", chain: "ton", label: "GRAM", unitCeiling: 75_000_000_000n, decimals: 9, valueCapSol: null, enabled: true },
  { key: "ton.usdt", chain: "ton", label: "USDT on TON", unitCeiling: 50_000_000n, decimals: 6, valueCapSol: null, enabled: true },
  { key: "ton.jetton", chain: "ton", label: "TON jetton", unitCeiling: 0n, decimals: 0, valueCapSol: null, enabled: true }, // PR2: per-jetton ceilings in mainnet-core, 25 GRAM-equiv value cap in ton-jetton-send.ts
  { key: "ethereum.native", chain: "ethereum", label: "ETH", unitCeiling: 40_000_000_000_000_000n, decimals: 18, valueCapSol: 1, enabled: true }, // PR3: native ETH signer in mainnet-multichain.ts
  { key: "ethereum.erc20-stable", chain: "ethereum", label: "Stablecoin on Ethereum", unitCeiling: 50_000_000n, decimals: 6, valueCapSol: 1, enabled: true }, // PR4: pinned USDC/USDT only, signer-built transfer calldata
  // ETH Market 5: per-coin unit ceilings live in eth-send.ts ERC20_SEND_ASSETS, value cap here.
  { key: "ethereum.erc20", chain: "ethereum", label: "Coin on Ethereum", unitCeiling: 0n, decimals: 18, valueCapSol: 1, enabled: true },
  { key: "bnb.native", chain: "bnb", label: "BNB", unitCeiling: 200_000_000_000_000_000n, decimals: 18, valueCapSol: 1, enabled: true }, // PR5: native BNB signer in mainnet-multichain.ts
  // PR5 + BNB Market 5: pinned BEP-20 only, 18 decimals on BSC (not 6
  // like Ethereum). Per-coin ceilings mirror BEP20_SEND_ASSETS capUnits
  // and the registry unitCap (drift-tested); 1 SOL value incl. gas
  // maximum binds first when price rises.
  { key: "bnb.bep20-stable", chain: "bnb", label: "Stablecoin on BNB Chain", unitCeiling: 50_000_000_000_000_000_000n, decimals: 18, valueCapSol: 1, enabled: true },
  { key: "bnb.aster", chain: "bnb", label: "ASTER on BNB Chain", unitCeiling: 250_000_000_000_000_000_000n, decimals: 18, valueCapSol: 1, enabled: true },
  { key: "bnb.cake", chain: "bnb", label: "CAKE on BNB Chain", unitCeiling: 50_000_000_000_000_000_000n, decimals: 18, valueCapSol: 1, enabled: true },
  { key: "bnb.twt", chain: "bnb", label: "TWT on BNB Chain", unitCeiling: 400_000_000_000_000_000_000n, decimals: 18, valueCapSol: 1, enabled: true },
  { key: "bitcoin.native", chain: "bitcoin", label: "BTC", unitCeiling: 200_000n, decimals: 8, valueCapSol: 1, enabled: true }, // PR6: native BTC P2WPKH signer in mainnet-multichain.ts
] as SendCapRow[]).map((row) => Object.freeze(row)));

export function sendCapRow(key: string): SendCapRow | null {
  return SEND_CAPS_REGISTRY.find((row) => row.key === key) ?? null;
}

export type PriceQuote = { solPerUnit: number; atMs: number };
export const SEND_PRICE_MAX_AGE_MS = 120_000;
export const SEND_PRICE_MAX_DIVERGENCE = 0.05;

/**
 * Fresh two-source price or refuse: both quotes ≤120s old, positive,
 * divergence ≤5%; the HIGHER price wins so value is never understated.
 */
/** Value of exact units at a per-whole-coin price, split whole/frac so
 *  huge unit counts (e.g. 8e18) never lose precision in Number(bigint). */
export function valueOfUnits(amountUnits: bigint, decimals: number, pricePerWhole: number): number {
  const scale = 10n ** BigInt(decimals);
  const whole = amountUnits / scale;
  const frac = amountUnits % scale;
  return (Number(whole) + Number(frac) / Number(scale)) * pricePerWhole;
}

export function freshSendPrice(a: PriceQuote | null, b: PriceQuote | null, nowMs: number): SendResult<number> {
  if (!a || !b) return sendRefuse("unpriced", "No fresh price for this coin, so the beta cap can't be checked. Sending is paused for it.");
  if (!Number.isFinite(nowMs)) return sendRefuse("stale-price", "Price time can't be checked, so sending is paused.");
  for (const q of [a, b]) {
    if (!Number.isFinite(q.atMs)) return sendRefuse("stale-price", "Price time can't be checked, so sending is paused.");
    if (!Number.isFinite(q.solPerUnit) || q.solPerUnit <= 0) return sendRefuse("unpriced", "Price for this coin isn't usable, so the beta cap can't be checked.");
    if (nowMs - q.atMs > SEND_PRICE_MAX_AGE_MS || q.atMs > nowMs) return sendRefuse("stale-price", "Price is stale. Refresh and review again before sending.");
  }
  const hi = Math.max(a.solPerUnit, b.solPerUnit);
  const lo = Math.min(a.solPerUnit, b.solPerUnit);
  if ((hi - lo) / lo > SEND_PRICE_MAX_DIVERGENCE) return sendRefuse("price-divergence", "Price sources disagree, so the beta cap can't be checked safely.");
  return { ok: true, value: hi };
}

/**
 * Dual cap, lower wins, signer-enforced shape: hard unit ceiling
 * (when the row pins one) AND 1 SOL-equivalent value cap including
 * rent. Gated rows refuse before any amount math. Throws never;
 * returns typed refusal so signers fail closed with a reason.
 */
export function checkSendCap(input: {
  row: SendCapRow;
  amountUnits: bigint;
  /** SOL value of amount+rent at the fresh price; null when unpriced. */
  valueSol: number | null;
}): SendResult<{ capSharePct: number }> {
  const { row, amountUnits, valueSol } = input;
  if (!row.enabled) return sendRefuse("not-yet", `Sending ${row.label} isn't built yet. Receive works; sending lands chain by chain with its own proof.`);
  if (amountUnits <= 0n) return sendRefuse("over-cap", "Enter an amount above zero.");
  if (row.unitCeiling > 0n && amountUnits > row.unitCeiling)
    return sendRefuse("over-cap", `Beta cap: up to ${row.label} unit ceiling per send.`);
  if (row.valueCapSol !== null) {
    if (valueSol === null || !Number.isFinite(valueSol) || valueSol < 0)
      return sendRefuse("unpriced", "No fresh price for this coin, so the beta cap can't be checked. Sending is paused for it.");
    if (valueSol > row.valueCapSol)
      return sendRefuse("over-cap", `Beta cap: up to ${row.valueCapSol} SOL of value per send.`);
    return { ok: true, value: { capSharePct: Math.min(100, (valueSol / row.valueCapSol) * 100) } };
  }
  const share = row.unitCeiling > 0n ? Number((amountUnits * 10_000n) / row.unitCeiling) / 100 : 0;
  return { ok: true, value: { capSharePct: Math.min(100, share) } };
}

/* ---------------- unknown-outcome lock (generalized) ---------------- */

/**
 * Generalized from ton-send-flow: lock is armed BEFORE broadcast,
 * kept on unknown, cleared only on confirmed/failed chain proof or
 * explicit recovery (activity checked + duplicate acknowledged).
 * Corrupt/unreadable reads locked. Device clock never unlocks.
 */
export type SendLockState =
  | { kind: "idle" }
  | { kind: "armed"; intentId: string }
  | { kind: "unknown"; intentId: string; corrupt?: boolean; activityChecked?: boolean; duplicateAck?: boolean };

export type SendLockEvent =
  | { type: "arm"; intentId: string }
  | { type: "broadcast-unknown"; intentId: string }
  | { type: "confirmed"; intentId: string }
  | { type: "failed"; intentId: string }
  | { type: "corrupt" }
  | { type: "activity-checked" }
  | { type: "duplicate-ack" }
  | { type: "recover" };

export function sendLockReduce(state: SendLockState, event: SendLockEvent): SendLockState {
  switch (event.type) {
    case "arm":
      return state.kind === "idle" ? { kind: "armed", intentId: event.intentId } : state;
    case "broadcast-unknown":
      return state.kind === "armed" && state.intentId === event.intentId ? { kind: "unknown", intentId: event.intentId } : state;
    case "confirmed":
    case "failed":
      return state.kind !== "idle" && state.intentId === event.intentId ? { kind: "idle" } : state;
    case "corrupt":
      return state.kind === "idle" ? { kind: "unknown", intentId: "", corrupt: true } : { ...state, ...(state.kind === "unknown" ? { corrupt: true } : {}) };
    case "activity-checked":
      return state.kind === "unknown" ? { ...state, activityChecked: true } : state;
    case "duplicate-ack":
      return state.kind === "unknown" && state.activityChecked ? { ...state, duplicateAck: true } : state;
    case "recover":
      return state.kind === "unknown" && state.activityChecked && state.duplicateAck ? { kind: "idle" } : state;
  }
}

/** Sending is allowed only from idle; armed/unknown/corrupt all block a second send. */
export const sendLockBlocks = (state: SendLockState): boolean => state.kind !== "idle";

/* ---------------- review ledger contract ---------------- */

/**
 * Build the one review ledger. Refuses a truncated recipient:
 * the reviewed destination must be the full intent destination,
 * character for character, or signing must not proceed.
 */
export function buildSendReviewLedger(input: Omit<SendReviewLedger, "solportalFee"> & { intentDestination: string }): SendResult<SendReviewLedger> {
  if (!input.to || input.to !== input.intentDestination || input.to.includes("…") || input.to.includes("..."))
    return sendRefuse("bad-address", "Review must show the full recipient address before signing.");
  if (!Number.isFinite(input.capSharePct) || input.capSharePct < 0 || input.capSharePct > 100)
    return sendRefuse("over-cap", "Cap share can't be shown honestly, so sending is paused.");
  const { intentDestination: _ignored, ...ledger } = input;
  return { ok: true, value: { ...ledger, solportalFee: "$0" } };
}

/* ---------------- Practice simulated twin ---------------- */

/**
 * Practice adapter: same interface, simulated, no signer reachable.
 * Caps removed in Practice with the mainnet-cap note on the ledger;
 * nothing broadcasts and no real address is ever required.
 */
export function practiceSendAdapter(chain: SendChainId): SendAdapter {
  return {
    chain,
    identity: (asset) => ({ ok: true, value: asset }),
    validateAddress: (to) => (to.trim() ? { ok: true, value: to.trim() } : sendRefuse("bad-address", "Enter a Practice recipient.")),
    readBalance: async () => ({ ok: true, value: 0n }),
    quoteFee: async () => ({ ok: true, value: { feeUnits: 0n, feeCeilingUnits: 0n, rentUnits: 0n, quotedAtMs: Date.now() } }),
    build: async (intent) => {
      const ledger = buildSendReviewLedger({
        youSend: `${intent.amountUnits} practice units`, youSendUsd: null,
        network: `Practice (${chain})`, assetIdentity: "Practice asset",
        to: intent.destination, intentDestination: intent.destination,
        recipientGets: `${intent.amountUnits} practice units`,
        feeEstimate: "Simulated", feeMaximum: "Simulated",
        betaCap: "Practice caps removed — mainnet beta cap still applies there",
        capSharePct: 0, leftInWallet: "Practice balance",
        checkResult: "Simulated — nothing broadcasts",
        finality: "Practice sends are simulated and final nowhere.",
        swipeLabel: "Swipe to send Practice funds",
      });
      return ledger.ok ? { ok: true, value: { unsigned: { practice: true, intentId: intent.intentId }, ledger: ledger.value } } : ledger;
    },
    simulate: async () => ({ ok: true, value: { note: "Simulated — nothing broadcasts." } }),
    verifyBeforeSign: (_unsigned, intent, ledger) =>
      ledger.to === intent.destination ? { ok: true, value: true } : sendRefuse("bad-address", "Practice review recipient mismatch."),
    sign: async () => sendRefuse("unsupported", "Practice has no signer. Nothing was signed."),
    broadcast: async () => sendRefuse("unsupported", "Practice never broadcasts."),
    track: async () => ({ ok: true, value: "confirmed" }),
  };
}
