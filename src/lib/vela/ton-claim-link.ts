// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * TON/GRAM claim links, step 1: pure logic only. NOT wired into any UI, route or broadcast
 * path yet, and mainnet is refused in code unless a caller passes mainnetEnabled (nothing
 * does). Testnet-first: the sender/receiver UI and a phone testnet proof come before any
 * mainnet flag exists.
 *
 * Same bearer model as Solana claim links (claim-link.ts): the sender's device makes a fresh
 * one-time ed25519 seed, funds its v4R2 wallet address with a plain GRAM transfer
 * (bounce=false, non-bounceable form, so the undeployed account is credited), and the link
 * carries the seed in the URL FRAGMENT only:
 *
 *   https://app.solportalwallet.com/claim-ton#t1<t|m><base64url seed>
 *
 * The secret must NEVER go in a Telegram startapp parameter: start params travel through
 * Telegram's servers and arrive in initData our server verifies, which would hand the bearer
 * secret to a server and its logs. The https fragment link is created inside the Mini App
 * and shared by DM/share sheet instead; fragments are never sent to a server. Whoever holds
 * the link can sweep the one-time account; the sender keeps a sealed copy for take-back
 * (claim-store extension is step 2). GRAM only in v1 — no jettons.
 *
 * Claim = deploy + sweep in one external message: StateInit (when uninitialized) plus a
 * signed v4 body whose single internal message uses send mode 128+32 (carry all remaining
 * balance + destroy the account), bounce=false, so the receiver nets the balance minus the
 * network fee and no dust account is left. Claim vs take-back race: first landed wins, the
 * other dies on seqno; callers must never blindly resend an ambiguous broadcast.
 *
 * Cap: at most TON_CLAIM_CAP_GRAM (25 GRAM, the Market per-trade cap) placed per link, plus
 * a plainly shown fee reserve on top. The cap is a creation rule, not a recovery rule:
 * GRAM someone later tops a link up with still sweeps in full, so outside money can never
 * trap the original.
 */
import { Buffer } from "buffer";
import { ed25519 } from "@noble/curves/ed25519.js";
import { TON_V4_SUBWALLET, V4R2_CODE_BOC, tonFriendlyAddress, tonV4R2AccountId } from "./ton-v4r2.ts";

export type TonClaimNetwork = "mainnet" | "testnet";

export const TON_CLAIM_ORIGIN = "https://app.solportalwallet.com";
export const TON_CLAIM_CAP_GRAM = 25;
export const TON_CLAIM_CAP_NANO = BigInt(TON_CLAIM_CAP_GRAM) * 1_000_000_000n;
export const TON_CLAIM_PRESETS_GRAM = [1, 5, 10, 25] as const;
/** Extra GRAM the sender puts in every link so the claim's deploy+sweep pays its own fee. */
export const TON_CLAIM_FEE_RESERVE_NANO = 50_000_000n; // 0.05 GRAM
export const OVER_TON_CLAIM_CAP_MESSAGE = `Over the beta limit for claim links (${TON_CLAIM_CAP_GRAM} GRAM per link).`;
export const TON_CLAIM_TESTNET_ONLY_MESSAGE = "GRAM claim links are testnet-only for now.";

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

/* ---------------- one-time account ---------------- */

/** The claim account's friendly address: non-bounceable, testnet-flagged on testnet. */
export function tonClaimAddress(seed: Uint8Array, network: TonClaimNetwork): string {
  if (seed.length !== 32) throw new Error("Claim seed must be 32 bytes.");
  const pub = ed25519.getPublicKey(seed);
  return tonFriendlyAddress(tonV4R2AccountId(pub), { testOnly: network === "testnet" });
}

export type TonClaimFundingPlan = {
  /** One-time account to fund. */
  destination: string;
  /** Always false: the account is undeployed and must still be credited. */
  bounce: false;
  amountNano: bigint;
  feeReserveNano: bigint;
  /** amount + reserve: the exact transfer the sender signs. */
  totalNano: bigint;
};

/**
 * Funding plan for one link. Refuses mainnet (unless enabled), zero/negative amounts and
 * anything over the 25 GRAM placed cap; the fee reserve rides on top of the amount.
 */
export function planTonClaimFunding(
  seed: Uint8Array,
  network: TonClaimNetwork,
  amountNano: bigint,
  mainnetEnabled = false,
): TonClaimFundingPlan {
  assertTonClaimNetworkAllowed(network, mainnetEnabled);
  if (typeof amountNano !== "bigint" || amountNano <= 0n) throw new Error("Enter an amount above zero.");
  if (amountNano > TON_CLAIM_CAP_NANO) throw new Error(OVER_TON_CLAIM_CAP_MESSAGE);
  return {
    destination: tonClaimAddress(seed, network),
    bounce: false,
    amountNano,
    feeReserveNano: TON_CLAIM_FEE_RESERVE_NANO,
    totalNano: amountNano + TON_CLAIM_FEE_RESERVE_NANO,
  };
}

/* ---------------- recipient ---------------- */

function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

export type TonClaimRecipient = {
  /** Normalized non-bounceable friendly form for `network` (the form the sweep signs). */
  address: string;
  /** Raw 32-byte account id. */
  accountId: Uint8Array;
};

/**
 * The address a claim sweeps to. Friendly form only (raw 0:<hex> has no checksum and no
 * network flag, so a mainnet/testnet mix-up would be undetectable), workchain 0, checksum
 * checked, and the testnet flag must match the link's network exactly. Bounceable input is
 * accepted but normalized to non-bounceable: the sweep always sends bounce=false so a
 * brand-new undeployed wallet can receive and nothing can bounce back into the destroyed
 * claim account.
 */
export function checkTonClaimRecipient(
  value: unknown,
  network: TonClaimNetwork,
): { ok: true; recipient: TonClaimRecipient } | { ok: false; error: string } {
  const v = typeof value === "string" ? value.trim() : "";
  if (!v) return { ok: false, error: "Enter the TON address to claim to." };
  if (/^-?\d+:[0-9a-fA-F]{64}$/.test(v) || v.length !== 48 || !/^[A-Za-z0-9+/_-]+$/.test(v))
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
  const tag = bytes[0]!;
  const baseTag = tag & 0x7f;
  if (baseTag !== 0x11 && baseTag !== 0x51) return { ok: false, error: "That isn't a valid TON address." };
  if (bytes[1] !== 0x00) return { ok: false, error: "Use a regular TON wallet address (workchain 0)." };
  const testOnly = (tag & 0x80) !== 0;
  if (testOnly !== (network === "testnet"))
    return {
      ok: false,
      error:
        network === "testnet"
          ? "That's a mainnet TON address. This is a testnet claim link — use a testnet address."
          : "That's a TON testnet address. Use your mainnet TON address.",
    };
  const accountId = bytes.slice(2, 34);
  return { ok: true, recipient: { address: tonFriendlyAddress(accountId, { testOnly }), accountId } };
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
};

/**
 * Sign the claim sweep with the one-time seed. Mode 128+32 carries the whole remaining
 * balance to the recipient and destroys the claim account; the internal value is 0 because
 * mode 128 replaces it. Expiry sits near device time (now-30 .. now+300, like the wallet
 * signer) so a withheld message cannot be broadcast later. Nothing is broadcast here.
 */
export async function buildTonClaimSweep(args: TonClaimSweepArgs): Promise<SignedTonClaimSweep> {
  assertTonClaimNetworkAllowed(args.network, args.mainnetEnabled ?? false);
  if (args.seed.length !== 32) throw new Error("Claim seed must be 32 bytes.");
  if (!Number.isSafeInteger(args.seqno) || args.seqno < 0 || args.seqno > 0xffffffff)
    throw new Error("Bad wallet seqno.");
  if (args.deploy && args.seqno !== 0) throw new Error("A deploying claim account must have seqno 0.");
  const now = args.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(args.validUntil) || args.validUntil <= now - 30 || args.validUntil > now + 300)
    throw new Error("Bad message expiry. Nothing was sent — check the device clock and try again.");
  const check = checkTonClaimRecipient(args.recipient, args.network);
  if (!check.ok) throw new Error(check.error);
  const pub = ed25519.getPublicKey(args.seed);
  const accountId = tonV4R2AccountId(pub);
  if (check.recipient.accountId.every((b, i) => b === accountId[i]))
    throw new Error("That's the claim link's own address. Claim to a different wallet.");
  const from = tonFriendlyAddress(accountId, { testOnly: args.network === "testnet" });

  const g = globalThis as { Buffer?: unknown };
  if (!g.Buffer) g.Buffer = Buffer;
  const ton = await import("@ton/core");
  const code = ton.Cell.fromBoc(Buffer.from(V4R2_CODE_BOC, "base64"))[0]!;
  const data = ton
    .beginCell()
    .storeUint(0, 32)
    .storeUint(TON_V4_SUBWALLET, 32)
    .storeBuffer(Buffer.from(pub))
    .storeBit(0)
    .endCell();
  const init = args.deploy ? { code, data } : undefined;
  // v4 external body: signature, wallet_id, valid_until, seqno, opcode 0, send mode, one internal message.
  const signing = ton
    .beginCell()
    .storeUint(TON_V4_SUBWALLET, 32)
    .storeUint(args.validUntil, 32)
    .storeUint(args.seqno, 32)
    .storeUint(0, 8)
    .storeUint(128 + 32, 8)
    .storeRef(
      ton.beginCell().store(
        ton.storeMessageRelaxed(
          ton.internal({ to: ton.Address.parse(check.recipient.address), value: 0n, bounce: false }),
        ),
      ),
    );
  const signature = ed25519.sign(signing.endCell().hash(), args.seed);
  const body = ton.beginCell().storeBuffer(Buffer.from(signature)).storeBuilder(signing).endCell();
  const estimateBody = ton.beginCell().storeBuffer(Buffer.alloc(64)).storeBuilder(signing).endCell();
  const msg = ton
    .beginCell()
    .store(ton.storeMessage(ton.external({ to: ton.Address.parse(from), init, body })))
    .endCell();
  return {
    boc: msg.toBoc().toString("base64"),
    estimateBody: estimateBody.toBoc().toString("base64"),
    bodyHash: body.hash().toString("hex"),
    from,
    to: check.recipient.address,
  };
}
