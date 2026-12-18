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

/** Pinned SolPortal TON fee wallet; null until Joe pins a confirmed address. */
export const TON_CLAIM_FEE_WALLET: string | null = null;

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
