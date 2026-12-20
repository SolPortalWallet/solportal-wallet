// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Light TON friendly-address codec + claim subwallet pins. Split from ton-v4r2.ts
 * (keystore chunk) so server routes and startup code can validate addresses without
 * dragging key-handling code into the startup bundle (key-bundle.test.mjs). The friendly
 * encoder duplicates ton-v4r2.ts on purpose: sharing one copy put the codec in a chunk
 * cycle with the keystore (keystore-chunk.test.mjs); tests pin both encoders equal.
 */
export type TonClaimNetwork = "mainnet" | "testnet";

/** Pinned claim-account wallet_id per network; never change once links exist. */
export const TON_CLAIM_SUBWALLET: Readonly<Record<TonClaimNetwork, number>> = Object.freeze({
  mainnet: 698983192,
  testnet: 698983193,
});

/**
 * Testnet claim SENDER wallet_id, distinct from the main wallet account.
 * TON messages carry no chain id, so signing testnet funding from the main
 * account would make the signed body replayable on mainnet at equal seqno.
 * A dedicated subwallet keeps the testnet sender account != mainnet account.
 */
export const TON_CLAIM_TESTNET_SENDER_SUBWALLET = 698983194;

/**
 * Mainnet claim SENDER wallet_id, dedicated like the testnet one and distinct
 * from the main account (698983191) and the mainnet claim account
 * (698983192): a signed mainnet funding body can only ever move what was
 * funded into this one account, and the 10 GRAM placed cap binds it alone.
 */
export const TON_CLAIM_MAINNET_SENDER_SUBWALLET = 698983195;

/** Dedicated claim-sender subwallet id per network. */
export function tonClaimSenderSubwallet(network: TonClaimNetwork): number {
  return network === "mainnet"
    ? TON_CLAIM_MAINNET_SENDER_SUBWALLET
    : TON_CLAIM_TESTNET_SENDER_SUBWALLET;
}

/**
 * Pinned SolPortal TON fee wallet, Joe-confirmed 2026-12-18. Both entries are
 * the SAME raw account in per-network friendly form (mainnet non-bounceable
 * UQ…, testnet-flagged 0Q…): pinning only the mainnet string would make every
 * testnet seal throw on the network-flag check. The mainnet form existing
 * Never reuse the Solana fee wallet on TON.
 */
export const TON_CLAIM_FEE_WALLETS: Readonly<Record<TonClaimNetwork, string>> = Object.freeze({
  mainnet: "UQDB0QRydaKliXRALz8h1kKA3Ghu0RVfp--ExBpPq0HWyM4s",
  testnet: "0QDB0QRydaKliXRALz8h1kKA3Ghu0RVfp--ExBpPq0HWyHWm",
});

/** The pinned fee wallet in `network`'s friendly form. */
export function tonClaimFeeWallet(network: TonClaimNetwork): string {
  return TON_CLAIM_FEE_WALLETS[network];
}

/**
 * Destination binding for claim funding legs, by raw account key (friendly
 * form — EQ/UQ/0Q — never decides identity; flag checks live in the signer).
 * True = refuse: fee leg (index 1) must be exactly the pinned fee account,
 * no leg may fund the sender account, and the claim/partner legs may fund
 * neither the fee account nor the signer's main wallet account. The fee leg
 * is the one exact exemption from the main-account refusal, so the pin works
 * whether it is Joe's main TON account or an external wallet — and nothing
 * else may pay either account.
 */
export function tonClaimFundingDestRefused(
  destRawKeys: readonly string[],
  feeRawKey: string,
  senderRawKey: string,
  mainRawKey: string,
): boolean {
  if (destRawKeys.length < 2 || destRawKeys.length > 3) return true;
  if (destRawKeys[1] !== feeRawKey) return true;
  if (destRawKeys.some((d) => d === senderRawKey)) return true;
  if (destRawKeys[0] === feeRawKey || destRawKeys[0] === mainRawKey) return true;
  const partner = destRawKeys[2];
  if (partner !== undefined && (partner === feeRawKey || partner === mainRawKey || partner === destRawKeys[0])) return true;
  return false;
}

export function tonAddressCrc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

/** User-friendly base64url TON address for workchain 0 (non-bounceable "UQ..." by default; testnet sets the 0x80 flag). */
export function tonFriendlyAddress(accountId: Uint8Array, opts: { bounceable?: boolean; testOnly?: boolean } = {}): string {
  if (accountId.length !== 32) throw new Error("TON account id must be 32 bytes.");
  const tag = (opts.bounceable ? 0x11 : 0x51) | (opts.testOnly ? 0x80 : 0);
  const body = new Uint8Array(34);
  body[0] = tag;
  body.set(accountId, 2);
  const crc = tonAddressCrc16(body);
  const bytes = new Uint8Array(36);
  bytes.set(body);
  bytes[34] = (crc >> 8) & 0xff;
  bytes[35] = crc & 0xff;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_");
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
  const crc = tonAddressCrc16(bytes.subarray(0, 34));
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

/**
 * Claim-link fragment codec + recipient check, kept in this light module so
 * the /claim-ton receiver route can classify a link without statically
 * pulling ton-v4r2 (keystore chunk) into startup. ton-claim-link.ts
 * re-exports these unchanged; behavior is identical.
 */
export const TON_CLAIM_FEE_RESERVE_NANO = 50_000_000n; // 0.05 GRAM; live testnet measurement still Joe-gated (slice 2 verdict only)
/** Smallest link amount; in the light codec so the signer exact-split check shares it. */
export const TON_CLAIM_MIN_AMOUNT_NANO = 100_000_000n; // 0.1 GRAM
/** SolPortal fee on a GRAM claim link: 0.5% on top. Light codec so signer + plan share it. */
export const TON_CLAIM_FEE_BPS = 50;

export type TonClaimSecret = { network: TonClaimNetwork; seed: Uint8Array };

export function seedToBase64Url(seed: Uint8Array): string {
  let bin = "";
  for (const b of seed) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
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
  const crc = tonAddressCrc16(bytes.subarray(0, 34));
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

