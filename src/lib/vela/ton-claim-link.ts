// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram GRAM claim links, slices 0+1: pure policy + crypto core only. NOT wired into any
 * UI, route, store or broadcast path yet, and mainnet is refused in code unless a caller
 * passes mainnetEnabled (nothing does). Testnet-first: sender/receiver UI and a phone
 * testnet proof come before any mainnet flag exists. GRAM only — no USDC/USDT in v1
 * (there is no native USDC on TON; USDT is a later slice).
 *
 * Same bearer model as Solana claim links (claim-link.ts): the sender's device makes a
 * fresh one-time ed25519 seed, funds its v4R2 wallet address with a plain GRAM transfer
 * (bounce=false, non-bounceable form, so the undeployed account is credited), and the link
 * carries the seed in the URL FRAGMENT only:
 *
 *   https://app.solportalwallet.com/claim-ton#t1<t|m><base64url seed>
 *
 * The secret must NEVER go in a Telegram startapp parameter: start params travel through
 * Telegram's servers and arrive in initData our server verifies, which would hand the
 * bearer secret to a server and its logs. The https fragment link is created inside the
 * Mini App and shared by private DM instead; fragments are never sent to a server.
 * Whoever holds the link can sweep the one-time account; the sender keeps a device copy
 * for take-back (store is a later slice).
 *
 * Money rules mirror Solana exactly: 0.5% fee on top (ceil), receiver gets the full
 * amount, fee kept on take-back, referral partner earns half the fee (floor) from a
 * code-pinned TON partner map that ships EMPTY/inert. The TON fee wallet is not pinned
 * yet (Joe confirms it in a later reviewed PR), so building funding legs refuses until
 * it is — never invented, never a Solana address reused on TON.
 *
 * Cap: at most TON_CLAIM_CAP_GRAM (25 GRAM) PLACED per link including the fee reserve
 * that pays the claim's deploy+sweep network fee. The cap is a creation rule, not a
 * recovery rule: GRAM someone later tops a link up with still sweeps in full.
 *
 * Claim = deploy + sweep in one external message: StateInit (when uninitialized) plus a
 * signed v4 body whose single internal message uses send mode 128+32 (carry all remaining
 * balance + destroy the account), bounce=false. valid_until is short (<=180s): after a
 * destroy the account seqno resets to 0, so a withheld signed sweep must die fast or it
 * could replay against a later top-up. Claim vs take-back race: first landed wins;
 * callers must never blindly resend an ambiguous broadcast.
 */
import { Buffer } from "buffer";
import { ed25519 } from "@noble/curves/ed25519.js";
import { V4R2_CODE_BOC, tonFriendlyAddress, tonV4R2AccountId } from "./ton-v4r2.ts";

export type TonClaimNetwork = "mainnet" | "testnet";

export const TON_CLAIM_ORIGIN = "https://app.solportalwallet.com";
export const TON_CLAIM_CAP_GRAM = 25;
export const TON_CLAIM_CAP_NANO = BigInt(TON_CLAIM_CAP_GRAM) * 1_000_000_000n;
export const TON_CLAIM_PRESETS_GRAM = [1, 5, 10, 20] as const;
/** Extra GRAM inside every link so the claim's deploy+sweep pays its own network fee. */
export const TON_CLAIM_FEE_RESERVE_NANO = 50_000_000n; // 0.05 GRAM; live testnet measurement still Joe-gated (slice 2 verdict only)
/** Largest amount a link can carry: the placed cap includes the reserve. */
export const TON_CLAIM_MAX_AMOUNT_NANO = TON_CLAIM_CAP_NANO - TON_CLAIM_FEE_RESERVE_NANO;
/** Smallest link amount: below this the 0.05 reserve dwarfs the gift and dust links confuse. */
export const TON_CLAIM_MIN_AMOUNT_NANO = 100_000_000n; // 0.1 GRAM
export const OVER_TON_CLAIM_CAP_MESSAGE = `Over the beta limit for claim links (${TON_CLAIM_CAP_GRAM} GRAM per link).`;
export const TON_CLAIM_TESTNET_ONLY_MESSAGE = "GRAM claim links are testnet-only for now.";
/** A signed sweep must expire within this window (replay-after-destroy guard). */
export const TON_CLAIM_VALID_UNTIL_MAX_SECONDS = 180;

/**
 * Pinned claim-account wallet_id per network, distinct from the user's own v4R2 wallet
 * (698983191) and from each other: wallet_id is not network-bound, so the same seed must
 * never map to the same account on testnet and mainnet if a flag is ever stripped.
 * NEVER change these once links exist — every outstanding link's address derives from them.
 */
export const TON_CLAIM_SUBWALLET: Readonly<Record<TonClaimNetwork, number>> = Object.freeze({
  mainnet: 698983192,
  testnet: 698983193,
});

/** True when GRAM claim links may use `network`. Mainnet needs an explicit opt-in nothing passes yet. */
export function tonClaimNetworkAllowed(network: TonClaimNetwork, mainnetEnabled = false): boolean {
  return network === "testnet" || (network === "mainnet" && mainnetEnabled);
}

export function assertTonClaimNetworkAllowed(network: TonClaimNetwork, mainnetEnabled = false): void {
  if (!tonClaimNetworkAllowed(network, mainnetEnabled)) throw new Error(TON_CLAIM_TESTNET_ONLY_MESSAGE);
}

/* ---------------- link format ---------------- */

const NET_LETTER: Record<TonClaimNetwork, string> = { mainnet: "m", testnet: "t" };

export type TonClaimSecret = { network: TonClaimNetwork; seed: Uint8Array };

/** New random 32-byte one-time seed (Web Crypto). */
export function newTonClaimSeed(): Uint8Array {
  const seed = new Uint8Array(32);
  globalThis.crypto.getRandomValues(seed);
  return seed;
}

function seedToBase64Url(seed: Uint8Array): string {
  let bin = "";
  for (const b of seed) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Fragment payload, "t1" + network letter + base64url(seed). Refuses mainnet unless enabled. */
export function encodeTonClaimFragment(secret: TonClaimSecret, mainnetEnabled = false): string {
  assertTonClaimNetworkAllowed(secret.network, mainnetEnabled);
  if (secret.seed.length !== 32) throw new Error("Claim seed must be 32 bytes.");
  return `t1${NET_LETTER[secret.network]}${seedToBase64Url(secret.seed)}`;
}

/** Parses a fragment payload (with or without "#"). Null for anything malformed or non-canonical. */
export function decodeTonClaimFragment(fragment: string | null | undefined): TonClaimSecret | null {
  if (typeof fragment !== "string") return null;
  const f = fragment.trim().replace(/^#/, "");
  const m = /^t1([mt])([A-Za-z0-9_-]{43})$/.exec(f);
  if (!m) return null;
  let seed: Uint8Array;
  try {
    const bin = atob(m[2]!.replace(/-/g, "+").replace(/_/g, "/"));
    if (bin.length !== 32) return null;
    seed = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  if (seedToBase64Url(seed) !== m[2]) return null; // canonical form only (trailing-bit malleability refused)
  return { network: m[1] === "m" ? "mainnet" : "testnet", seed };
}

/** Full link. The secret goes ONLY in the fragment — never a query, never Telegram startapp. */
export function buildTonClaimUrl(fragment: string, origin = TON_CLAIM_ORIGIN): string {
  return `${origin}/claim-ton#${fragment}`;
}

/** Drops any #fragment from a URL string, so a claim secret can never ride a reported URL. */
export function scrubTonClaimUrl(url: string): string {
  const i = url.indexOf("#");
  return i < 0 ? url : url.slice(0, i);
}

/**
 * Reads the claim secret out of a full link and returns the scrubbed URL beside it, so the
 * caller can replace the address bar / history entry before anything can log the fragment.
 * Null when the URL carries no valid claim fragment.
 */
export function takeTonClaimFragment(url: string): { secret: TonClaimSecret; scrubbedUrl: string } | null {
  const i = url.indexOf("#");
  if (i < 0) return null;
  const secret = decodeTonClaimFragment(url.slice(i + 1));
  if (!secret) return null;
  return { secret, scrubbedUrl: url.slice(0, i) };
}

/* ---------------- friendly address codec (EQ/UQ raw-canonical) ---------------- */

function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

export type TonFriendlyAddress = {
  accountId: Uint8Array;
  bounceable: boolean;
  testOnly: boolean;
  /** Canonical non-bounceable friendly form for its network flag. */
  address: string;
};

/**
 * Parses a friendly TON address (EQ…/UQ… and testnet-flagged forms), checksum checked,
 * workchain 0 only. Raw 0:<hex> is refused: no checksum and no network flag, so a
 * mainnet/testnet mix-up would be undetectable. Null for anything malformed.
 */
export function parseTonFriendlyAddress(value: unknown): TonFriendlyAddress | null {
  const v = typeof value === "string" ? value.trim() : "";
  if (v.length !== 48 || !/^[A-Za-z0-9+/_-]+$/.test(v)) return null;
  let bytes: Uint8Array;
  try {
    const bin = atob(v.replace(/-/g, "+").replace(/_/g, "/"));
    if (bin.length !== 36) return null;
    bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  const crc = crc16(bytes.subarray(0, 34));
  if (((crc >> 8) & 0xff) !== bytes[34] || (crc & 0xff) !== bytes[35]) return null;
  const tag = bytes[0]!;
  const baseTag = tag & 0x7f;
  if (baseTag !== 0x11 && baseTag !== 0x51) return null;
  if (bytes[1] !== 0x00) return null; // workchain 0 only
  const testOnly = (tag & 0x80) !== 0;
  const accountId = bytes.slice(2, 34);
  return {
    accountId,
    bounceable: baseTag === 0x11,
    testOnly,
    address: tonFriendlyAddress(accountId, { testOnly }),
  };
}

/** Canonical raw key for an account id, for EQ-vs-UQ-insensitive comparison. */
export function tonAccountRawKey(accountId: Uint8Array): string {
  return Array.from(accountId, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** True when two friendly addresses name the same account, whatever their bounceable flag. */
export function sameTonAccount(a: string, b: string): boolean {
  const pa = parseTonFriendlyAddress(a);
  const pb = parseTonFriendlyAddress(b);
  return !!pa && !!pb && tonAccountRawKey(pa.accountId) === tonAccountRawKey(pb.accountId);
}

/* ---------------- fee + referral split (pinned, inert until Joe pins) ---------------- */

/** SolPortal fee on a GRAM claim link: 0.5% on top, same token. Receiver gets the full amount. */
export const TON_CLAIM_FEE_BPS = 50;

/** Exact fee in nanotons, rounded up so it never rounds short. */
export function tonClaimFeeNano(amountNano: bigint): bigint {
  if (amountNano <= 0n) return 0n;
  return (amountNano * BigInt(TON_CLAIM_FEE_BPS) + 9_999n) / 10_000n;
}

/**
 * Code-pinned TON fee wallet. NOT pinned yet: Joe confirms his TON fee address in a small
 * reviewed PR before any funding leg can be built. Until then legs refuse (fail closed) —
 * never invent one and never reuse the Solana fee wallet on TON.
 */
export const TON_CLAIM_FEE_WALLET: string | null = null;

/**
 * ref code -> partner TON wallet, code-pinned like partner-wallets.ts (Solana). Ships
 * EMPTY/inert: BIGSHAQ/Sweep GRAM wallets are unknown and their Solana addresses must
 * never be reused here. Adding a partner is a small reviewed PR with a Joe-confirmed
 * public TON address. Unknown/unmapped refs fail closed: 100% of the fee to SolPortal.
 */
export const TON_CLAIM_PARTNER_WALLETS: Readonly<Record<string, string>> = Object.freeze({});

/** Partner ref code shape, mirroring xchain.ts parseRefCode without importing the heavy module. */
function parseTonRefCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!/^[A-Za-z0-9_-]{2,32}$/.test(v)) return null;
  const code = v.toLowerCase();
  if (code.startsWith("coin_") || code.startsWith("tonconnect-")) return null; // reserved namespaces
  return code;
}

/**
 * The pinned TON partner wallet for a ref on `network`, or null. Own entries only
 * ("constructor"/"__proto__" must fail closed, not resolve through Object.prototype),
 * friendly + network-flag exact, unique across refs by raw account, never the fee wallet.
 */
export function pinnedTonClaimPartnerWallet(
  ref: string | null | undefined,
  network: TonClaimNetwork,
  map: Readonly<Record<string, string>> = TON_CLAIM_PARTNER_WALLETS,
  feeWallet: string | null = TON_CLAIM_FEE_WALLET,
): string | null {
  const code = parseTonRefCode(ref);
  if (!code || !Object.hasOwn(map, code)) return null;
  const wallet = map[code];
  if (typeof wallet !== "string") return null;
  const parsed = parseTonFriendlyAddress(wallet);
  if (!parsed || parsed.testOnly !== (network === "testnet")) return null;
  const raw = tonAccountRawKey(parsed.accountId);
  if (feeWallet && sameTonAccount(wallet, feeWallet)) return null;
  for (const [otherRef, other] of Object.entries(map)) {
    if (otherRef === code || typeof other !== "string") continue;
    const otherParsed = parseTonFriendlyAddress(other);
    if (otherParsed && tonAccountRawKey(otherParsed.accountId) === raw) return null;
  }
  return parsed.address;
}

export type TonClaimPartnerSplit = {
  ref: string;
  /** Code-pinned partner TON wallet (canonical non-bounceable form). */
  wallet: string;
  /** Partner leg of the fee, nanotons. Always > 0 when a split exists. */
  partnerFeeNano: bigint;
};

/** The partner's half of the fee, rounded DOWN; SolPortal keeps the remainder. */
export function tonClaimPartnerShareNano(feeNano: bigint): bigint {
  return feeNano <= 0n ? 0n : feeNano / 2n;
}

/**
 * Resolves the split for one funding plan, or null for no split: no/unknown/reserved ref,
 * no pinned wallet, share rounds to 0, or anti-self — the sender IS the partner wallet or
 * the fee wallet (raw-account compare, so EQ vs UQ cannot dodge it).
 */
export function resolveTonClaimPartnerSplit(
  input: { ref: string | null | undefined; from: string | null; feeNano: bigint; network: TonClaimNetwork },
  map: Readonly<Record<string, string>> = TON_CLAIM_PARTNER_WALLETS,
  feeWallet: string | null = TON_CLAIM_FEE_WALLET,
): TonClaimPartnerSplit | null {
  const code = parseTonRefCode(input.ref);
  if (!code) return null;
  const wallet = pinnedTonClaimPartnerWallet(code, input.network, map, feeWallet);
  if (!wallet) return null;
  if (input.from && sameTonAccount(input.from, wallet)) return null;
  if (input.from && feeWallet && sameTonAccount(input.from, feeWallet)) return null;
  const partnerFeeNano = tonClaimPartnerShareNano(input.feeNano);
  if (partnerFeeNano <= 0n) return null;
  return { ref: code, wallet, partnerFeeNano };
}

/* ---------------- one-time account + funding plan ---------------- */

/** The claim account's friendly address: non-bounceable, testnet-flagged on testnet. */
export function tonClaimAddress(seed: Uint8Array, network: TonClaimNetwork): string {
  if (seed.length !== 32) throw new Error("Claim seed must be 32 bytes.");
  const pub = ed25519.getPublicKey(seed);
  return tonFriendlyAddress(tonV4R2AccountId(pub, TON_CLAIM_SUBWALLET[network]), {
    testOnly: network === "testnet",
  });
}

export type TonClaimFundingPlan = {
  network: TonClaimNetwork;
  /** Sender wallet friendly address when known (anti-self), else null. */
  from: string | null;
  /** One-time account to fund. */
  destination: string;
  /** Always false: the account is undeployed and must still be credited. */
  bounce: false;
  amountNano: bigint;
  feeReserveNano: bigint;
  /** amount + reserve: what lands in the link. Never over the placed cap. */
  placedNano: bigint;
  /** 0.5% fee on top. Never taken from the link; total never changes with a split. */
  feeNano: bigint;
  partner: TonClaimPartnerSplit | null;
  /** placed + fee: the sender's exact GRAM debit before network fees. */
  totalNano: bigint;
};

export type TonClaimFundingOptions = {
  mainnetEnabled?: boolean;
  from?: string | null;
  partnerRef?: string | null;
  /** Test-only pin overrides; production always uses the code-pinned maps above. */
  partnerWallets?: Readonly<Record<string, string>>;
  feeWallet?: string | null;
};

/**
 * Funding plan for one link. Refuses mainnet (unless enabled), zero/negative amounts and
 * anything whose amount + reserve would place over the 25 GRAM cap.
 */
export function planTonClaimFunding(
  seed: Uint8Array,
  network: TonClaimNetwork,
  amountNano: bigint,
  options: TonClaimFundingOptions = {},
): TonClaimFundingPlan {
  assertTonClaimNetworkAllowed(network, options.mainnetEnabled ?? false);
  if (typeof amountNano !== "bigint" || amountNano <= 0n) throw new Error("Enter an amount above zero.");
  if (amountNano < TON_CLAIM_MIN_AMOUNT_NANO) throw new Error("Claim links start at 0.1 GRAM.");
  const placedNano = amountNano + TON_CLAIM_FEE_RESERVE_NANO;
  if (placedNano > TON_CLAIM_CAP_NANO) throw new Error(OVER_TON_CLAIM_CAP_MESSAGE);
  const feeNano = tonClaimFeeNano(amountNano);
  const from = options.from ?? null;
  return {
    network,
    from,
    destination: tonClaimAddress(seed, network),
    bounce: false,
    amountNano,
    feeReserveNano: TON_CLAIM_FEE_RESERVE_NANO,
    placedNano,
    feeNano,
    partner: resolveTonClaimPartnerSplit(
      { ref: options.partnerRef ?? null, from, feeNano, network },
      options.partnerWallets ?? TON_CLAIM_PARTNER_WALLETS,
      options.feeWallet !== undefined ? options.feeWallet : TON_CLAIM_FEE_WALLET,
    ),
    totalNano: placedNano + feeNano,
  };
}

/* ---------------- funding legs + exact guard ---------------- */

export type TonClaimFundingLeg = {
  to: string;
  valueNano: bigint;
  bounce: boolean;
};

export type TonClaimPins = {
  feeWallet?: string | null;
  partnerWallets?: Readonly<Record<string, string>>;
  /** When given, the plan destination must re-derive from this seed (slice-2 Low). */
  seed?: Uint8Array;
};

/**
 * The exact internal-message legs the sender signs, in order: claim funding, SolPortal
 * fee leg, partner leg when split. Refuses until the TON fee wallet is pinned, and
 * re-derives the partner pin instead of trusting the plan — a plan naming any other
 * partner wallet, share or fee total cannot become legs.
 */
export function buildTonClaimFundingLegs(plan: TonClaimFundingPlan, pins: TonClaimPins = {}): TonClaimFundingLeg[] {
  const feeWallet = pins.feeWallet !== undefined ? pins.feeWallet : TON_CLAIM_FEE_WALLET;
  if (!feeWallet) throw new Error("GRAM claim links are not open yet (fee wallet not pinned).");
  const feeParsed = parseTonFriendlyAddress(feeWallet);
  if (!feeParsed || feeParsed.testOnly !== (plan.network === "testnet"))
    throw new Error("The pinned TON fee wallet does not match this network.");
  if (plan.feeNano !== tonClaimFeeNano(plan.amountNano)) throw new Error("The SolPortal fee changed since review.");
  if (plan.placedNano !== plan.amountNano + plan.feeReserveNano || plan.placedNano > TON_CLAIM_CAP_NANO)
    throw new Error(OVER_TON_CLAIM_CAP_MESSAGE);
  if (plan.amountNano < TON_CLAIM_MIN_AMOUNT_NANO || plan.feeReserveNano !== TON_CLAIM_FEE_RESERVE_NANO)
    throw new Error("The GRAM claim funding changed since review. Nothing was sent.");
  if (pins.seed && !sameTonAccount(plan.destination, tonClaimAddress(pins.seed, plan.network)))
    throw new Error("The GRAM claim funding changed since review. Nothing was sent.");
  const destParsed = parseTonFriendlyAddress(plan.destination);
  if (!destParsed || destParsed.bounceable || destParsed.testOnly !== (plan.network === "testnet"))
    throw new Error("The GRAM claim funding changed since review. Nothing was sent.");
  const legs: TonClaimFundingLeg[] = [{ to: plan.destination, valueNano: plan.placedNano, bounce: false }];
  let partnerFeeNano = 0n;
  if (plan.partner) {
    const pinned = pinnedTonClaimPartnerWallet(
      plan.partner.ref,
      plan.network,
      pins.partnerWallets ?? TON_CLAIM_PARTNER_WALLETS,
      feeWallet,
    );
    if (!pinned || !sameTonAccount(pinned, plan.partner.wallet))
      throw new Error("The referral partner changed since review.");
    if (plan.partner.partnerFeeNano !== tonClaimPartnerShareNano(plan.feeNano) || plan.partner.partnerFeeNano <= 0n)
      throw new Error("The referral share changed since review.");
    if (plan.from && (sameTonAccount(plan.from, pinned) || sameTonAccount(plan.from, feeWallet)))
      throw new Error("The referral partner changed since review.");
    partnerFeeNano = plan.partner.partnerFeeNano;
  }
  legs.push({ to: feeParsed.address, valueNano: plan.feeNano - partnerFeeNano, bounce: false });
  if (plan.partner) legs.push({ to: plan.partner.wallet, valueNano: partnerFeeNano, bounce: false });
  return legs;
}

/**
 * Exact guard over legs about to be signed (or read back): count, order, raw destination,
 * value and bounce=false must match the re-derived legs exactly. EQ vs UQ form of the
 * same account is the same destination; anything else refuses.
 */
export function guardTonClaimFundingLegs(
  legs: readonly TonClaimFundingLeg[],
  plan: TonClaimFundingPlan,
  pins: TonClaimPins = {},
): void {
  const expected = buildTonClaimFundingLegs(plan, pins);
  const fail = () => {
    throw new Error("The GRAM claim funding changed since review. Nothing was sent.");
  };
  if (!Array.isArray(legs) || legs.length !== expected.length) fail();
  for (let i = 0; i < expected.length; i++) {
    const leg = legs[i]!;
    const want = expected[i]!;
    if (leg.bounce !== false || leg.valueNano !== want.valueNano || !sameTonAccount(leg.to, want.to)) fail();
  }
}

/* ---------------- recipient ---------------- */

export type TonClaimRecipient = {
  /** Normalized non-bounceable friendly form for `network` (the form the sweep signs). */
  address: string;
  /** Raw 32-byte account id. */
  accountId: Uint8Array;
};

/**
 * The address a claim sweeps to. Friendly form only, workchain 0, checksum checked, and
 * the testnet flag must match the link's network exactly. Bounceable input is accepted
 * but normalized to non-bounceable: the sweep always sends bounce=false so a brand-new
 * undeployed wallet can receive and nothing can bounce back into the destroyed account.
 */
export function checkTonClaimRecipient(
  value: unknown,
  network: TonClaimNetwork,
): { ok: true; recipient: TonClaimRecipient } | { ok: false; error: string } {
  const v = typeof value === "string" ? value.trim() : "";
  if (!v) return { ok: false, error: "Enter the TON address to claim to." };
  if (/^-?\d+:[0-9a-fA-F]{64}$/.test(v))
    return { ok: false, error: "Use the full TON address (EQ… or UQ…), not the raw form." };
  if (v.length !== 48 || !/^[A-Za-z0-9+/_-]+$/.test(v))
    return { ok: false, error: "Use the full TON address (EQ… or UQ…), not the raw form." };
  let bytes: Uint8Array;
  try {
    const bin = atob(v.replace(/-/g, "+").replace(/_/g, "/"));
    if (bin.length !== 36) return { ok: false, error: "That isn't a valid TON address." };
    bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return { ok: false, error: "That isn't a valid TON address." };
  }
  const crc = crc16(bytes.subarray(0, 34));
  if (((crc >> 8) & 0xff) !== bytes[34] || (crc & 0xff) !== bytes[35])
    return { ok: false, error: "That TON address has a typo (checksum failed). Copy it again from your wallet." };
  if (bytes[1] !== 0x00) return { ok: false, error: "Use a regular TON wallet address (workchain 0)." };
  const parsed = parseTonFriendlyAddress(v);
  if (!parsed) return { ok: false, error: "That isn't a valid TON address." };
  if (parsed.testOnly !== (network === "testnet"))
    return {
      ok: false,
      error:
        network === "testnet"
          ? "That's a mainnet TON address. This is a testnet claim link — use a testnet address."
          : "That's a TON testnet address. Use your mainnet TON address.",
    };
  return { ok: true, recipient: { address: parsed.address, accountId: parsed.accountId } };
}

/* ---------------- sweep (deploy + carry-all + destroy) ---------------- */

export type TonClaimSweepArgs = {
  seed: Uint8Array;
  network: TonClaimNetwork;
  /** Friendly recipient address; network flag must match `network` (checkTonClaimRecipient). */
  recipient: string;
  /** Claim account seqno as freshly read by the caller; must be 0 when deploying. */
  seqno: number;
  validUntil: number;
  /** Include StateInit (account uninitialized). Decided by account state, never seqno alone. */
  deploy: boolean;
  mainnetEnabled?: boolean;
  /** Device time for the expiry bound; injectable for tests. */
  nowSeconds?: number;
};

export type SignedTonClaimSweep = {
  boc: string;
  /** Same body with a zero signature, for fee estimation only (never broadcastable). */
  estimateBody: string;
  bodyHash: string;
  from: string;
  to: string;
  /** StateInit cells for fee estimation when deploying, else null. Public code/data only. */
  initCode: string | null;
  initData: string | null;
};

function assertValidUntil(validUntil: number, now: number): void {
  if (!Number.isSafeInteger(validUntil) || validUntil <= now || validUntil > now + TON_CLAIM_VALID_UNTIL_MAX_SECONDS)
    throw new Error("Bad message expiry. Nothing was sent — check the device clock and try again.");
}

/**
 * Sign the claim sweep with the one-time seed. Mode 128+32 carries the whole remaining
 * balance to the recipient and destroys the claim account; the internal value is 0 because
 * mode 128 replaces it. Expiry is short (now < valid_until <= now+180) so a withheld
 * message cannot replay after the destroy resets seqno. Nothing is broadcast here.
 */
export async function buildTonClaimSweep(args: TonClaimSweepArgs): Promise<SignedTonClaimSweep> {
  assertTonClaimNetworkAllowed(args.network, args.mainnetEnabled ?? false);
  if (args.seed.length !== 32) throw new Error("Claim seed must be 32 bytes.");
  if (!Number.isSafeInteger(args.seqno) || args.seqno < 0 || args.seqno > 0xffffffff)
    throw new Error("Bad wallet seqno.");
  if (args.deploy && args.seqno !== 0) throw new Error("A deploying claim account must have seqno 0.");
  const now = args.nowSeconds ?? Math.floor(Date.now() / 1000);
  assertValidUntil(args.validUntil, now);
  const check = checkTonClaimRecipient(args.recipient, args.network);
  if (!check.ok) throw new Error(check.error);
  const pub = ed25519.getPublicKey(args.seed);
  const subwallet = TON_CLAIM_SUBWALLET[args.network];
  const accountId = tonV4R2AccountId(pub, subwallet);
  if (check.recipient.accountId.every((b, i) => b === accountId[i]))
    throw new Error("That's the claim link's own address. Claim to a different wallet.");
  const from = tonFriendlyAddress(accountId, { testOnly: args.network === "testnet" });

  const g = globalThis as { Buffer?: unknown };
  if (!g.Buffer) g.Buffer = Buffer;
  const ton = await import("@ton/core");
  const code = ton.Cell.fromBoc(Buffer.from(V4R2_CODE_BOC, "base64"))[0]!;
  const data = ton.beginCell().storeUint(0, 32).storeUint(subwallet, 32).storeBuffer(Buffer.from(pub)).storeBit(0).endCell();
  const init = args.deploy ? { code, data } : undefined;
  // v4 external body: signature, wallet_id, valid_until, seqno, opcode 0, send mode, one internal message.
  const signing = ton
    .beginCell()
    .storeUint(subwallet, 32)
    .storeUint(args.validUntil, 32)
    .storeUint(args.seqno, 32)
    .storeUint(0, 8)
    .storeUint(128 + 32, 8)
    .storeRef(
      ton.beginCell().store(
        ton.storeMessageRelaxed(ton.internal({ to: ton.Address.parse(check.recipient.address), value: 0n, bounce: false })),
      ),
    );
  const signature = ed25519.sign(signing.endCell().hash(), args.seed);
  const body = ton.beginCell().storeBuffer(Buffer.from(signature)).storeBuilder(signing).endCell();
  const estimateBody = ton.beginCell().storeBuffer(Buffer.alloc(64)).storeBuilder(signing).endCell();
  const msg = ton.beginCell().store(ton.storeMessage(ton.external({ to: ton.Address.parse(from), init, body }))).endCell();
  return {
    boc: msg.toBoc().toString("base64"),
    estimateBody: estimateBody.toBoc().toString("base64"),
    bodyHash: body.hash().toString("hex"),
    from,
    to: check.recipient.address,
    initCode: args.deploy ? code.toBoc().toString("base64") : null,
    initData: args.deploy ? data.toBoc().toString("base64") : null,
  };
}

/**
 * Exact guard over a signed sweep BoC before broadcast: destination is this seed's claim
 * account on this network, StateInit (when deploying) is the pinned v4R2 code with this
 * seed's data cell, body signature verifies, wallet_id/seqno/opcode exact, valid_until
 * inside the short window, send mode exactly 128+32 (no +2 ignore-errors, no other bits),
 * and the single internal message pays the reviewed recipient, value 0, bounce=false,
 * no init/body. Any deviation refuses.
 */
export async function guardTonClaimSweepBoc(
  boc: string,
  expected: {
    seed: Uint8Array;
    network: TonClaimNetwork;
    recipient: string;
    seqno: number;
    deploy: boolean;
    mainnetEnabled?: boolean;
    nowSeconds?: number;
  },
): Promise<void> {
  const fail = (): never => {
    throw new Error("The GRAM claim sweep changed since review. Nothing was sent.");
  };
  assertTonClaimNetworkAllowed(expected.network, expected.mainnetEnabled ?? false);
  if (expected.seed.length !== 32) fail();
  const now = expected.nowSeconds ?? Math.floor(Date.now() / 1000);
  const check = checkTonClaimRecipient(expected.recipient, expected.network);
  if (!check.ok) fail();
  if (expected.deploy && expected.seqno !== 0) fail();
  const pub = ed25519.getPublicKey(expected.seed);
  const subwallet = TON_CLAIM_SUBWALLET[expected.network];
  const accountId = tonV4R2AccountId(pub, subwallet);
  if ((check as { recipient: TonClaimRecipient }).recipient.accountId.every((b, i) => b === accountId[i])) fail();

  const g = globalThis as { Buffer?: unknown };
  if (!g.Buffer) g.Buffer = Buffer;
  const ton = await import("@ton/core");
  let msg;
  try {
    const cells = ton.Cell.fromBoc(Buffer.from(boc, "base64"));
    if (cells.length !== 1) fail();
    msg = ton.loadMessage(cells[0]!.beginParse());
  } catch (e) {
    if (e instanceof Error && e.message.includes("changed since review")) throw e;
    fail();
  }
  if (!msg || msg.info.type !== "external-in") fail();
  const dest = msg!.info.dest;
  if (!(dest instanceof ton.Address)) fail();
  const destAddress = dest as InstanceType<typeof ton.Address>;
  if (destAddress.workChain !== 0 || tonAccountRawKey(new Uint8Array(destAddress.hash)) !== tonAccountRawKey(accountId)) fail();

  if (expected.deploy) {
    if (!msg!.init?.code || !msg!.init?.data) fail();
    const pinnedCode = ton.Cell.fromBoc(Buffer.from(V4R2_CODE_BOC, "base64"))[0]!;
    if (!msg!.init!.code!.hash().equals(pinnedCode.hash())) fail();
    const data = msg!.init!.data!.beginParse();
    if (data.loadUint(32) !== 0 || data.loadUint(32) !== subwallet) fail();
    if (!data.loadBuffer(32).equals(Buffer.from(pub))) fail();
    if (data.loadBit() !== false || data.remainingBits !== 0 || data.remainingRefs !== 0) fail();
  } else if (msg!.init) fail();

  if (!msg!.body) fail();
  const body = msg!.body!.beginParse();
  const signature = body.loadBuffer(64);
  const walletId = body.loadUint(32);
  const validUntil = body.loadUint(32);
  const seqno = body.loadUint(32);
  const opcode = body.loadUint(8);
  const mode = body.loadUint(8);
  if (walletId !== subwallet || seqno !== expected.seqno || opcode !== 0 || mode !== 128 + 32) fail();
  assertValidUntil(validUntil, now);
  if (body.remainingBits !== 0 || body.remainingRefs !== 1) fail();
  const internalCell = body.loadRef();

  const signing = ton
    .beginCell()
    .storeUint(walletId, 32)
    .storeUint(validUntil, 32)
    .storeUint(seqno, 32)
    .storeUint(opcode, 8)
    .storeUint(mode, 8)
    .storeRef(internalCell)
    .endCell();
  if (!ed25519.verify(new Uint8Array(signature), signing.hash(), pub)) fail();

  const internal = ton.loadMessageRelaxed(internalCell.beginParse());
  if (internal.info.type !== "internal") fail();
  const info = internal.info as Extract<typeof internal.info, { type: "internal" }>;
  if (info.bounce !== false || info.value.coins !== 0n) fail();
  if (!(info.dest instanceof ton.Address)) fail();
  const internalDest = info.dest as InstanceType<typeof ton.Address>;
  if (internalDest.workChain !== 0) fail();
  if (!check.ok) fail();
  if (tonAccountRawKey(new Uint8Array(internalDest.hash)) !== tonAccountRawKey((check as { recipient: TonClaimRecipient }).recipient.accountId)) fail();
  if (internal.init) fail();
  const internalBody = internal.body.beginParse();
  if (internalBody.remainingBits !== 0 || internalBody.remainingRefs !== 0) fail();
}
