// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure policy for native TON sending in Telegram (PR B), for the panel and tests. The cap and
 * comment checks the keystore signer enforces live in mainnet-core.ts with the SOL caps, not
 * here: this module is reached only from the lazy TON panel, so a keystore import of it created
 * a keystore -> mainnet -> keystore chunk cycle (scripts/keystore-chunk.test.mjs).
 *
 * Cap semantics: 75 TON is the TRANSFER amount per send. The TON network fee is paid
 * separately, on top (send mode 3: PAY_GAS_SEPARATELY | IGNORE_ERRORS, paired with
 * landed-transaction verification), so the total debit can be slightly above 75 TON.
 */
export { TON_COMMENT_MAX_BYTES, TON_SEND_CAP_NANO, TON_SEND_CAP_TON, assertTonSendCap, checkTonComment } from "./mainnet-core.ts";
import { validateTonAddress } from "./xchain.ts";

/**
 * The recipient of a TON send. Same format check as cross-chain delivery (validateTonAddress),
 * but that screen delivers to the user's own address, so its "your TON wallet" errors are
 * wrong here: the three that name an owner are said again for the recipient, and the rest pass
 * through. Sending also refuses the raw 0:<hex> form (no bounce tag, no checksum), so an ok
 * result is always the friendly EQ… / UQ… form with its tag.
 */
const RECIPIENT_ERRORS: Readonly<Record<string, string>> = {
  "Enter your TON wallet address.": "Enter the recipient's TON address.",
  "That TON address has a typo (checksum failed). Copy it again from your wallet.":
    "That TON address has a typo (checksum failed). Copy the recipient's address again.",
  "That's a TON testnet address. Use your mainnet wallet address.":
    "That's a TON testnet address. Use the recipient's mainnet TON address.",
};
export function checkTonRecipient(value: unknown): { ok: true; address: string; bounceable: boolean } | { ok: false; error: string } {
  const check = validateTonAddress(value);
  if (!check.ok) return { ok: false, error: RECIPIENT_ERRORS[check.error] ?? check.error };
  if (check.bounceable === null || check.address.length !== 48)
    return { ok: false, error: "Use the recipient's full TON address (EQ… or UQ…), not the raw form." };
  return { ok: true, address: check.address, bounceable: check.bounceable };
}

/**
 * Balance headroom required above the amount for the network fee (and a first wallet deploy).
 * A plain v4R2 transfer costs far less than this; if a fee estimate ever comes back above the
 * reserve the send is refused before broadcast rather than guessed at.
 */
export const TON_FEE_RESERVE_NANO = 50_000_000n; // 0.05 TON
/** Signed message lifetime. Short, so an ambiguous broadcast resolves by expiry, not by retry. */
export const TON_VALID_SECONDS = 120;

export type TonAccountState = "active" | "uninitialized" | "frozen" | "nonexist";

/** Decimal TON string -> nanotons. No exponent, sign, or excess precision; zero is refused here. */
export function parseTonAmount(input: unknown): bigint | null {
  if (typeof input !== "string") return null;
  const s = input.trim();
  if (!/^\d{1,9}(\.\d{1,9})?$/.test(s) && !/^\.\d{1,9}$/.test(s)) return null;
  const [whole = "", frac = ""] = s.split(".");
  const nano = BigInt(whole || "0") * 1_000_000_000n + BigInt(frac.padEnd(9, "0") || "0");
  return nano > 0n ? nano : null;
}

/**
 * Bounce flag, the official TON table. A bounceable-tagged (EQ…) address always gets
 * bounce=true. A non-bounceable (UQ…) tag only permits bounce=false so an undeployed wallet
 * can still be credited: once the account is active or frozen it is true again. Raw 0:<hex>
 * addresses carry no tag and no checksum, so sending refuses them in v1 (friendly form only).
 */
export function tonBounceFlag(bounceable: boolean, destinationState: TonAccountState): boolean {
  if (bounceable) return true;
  return destinationState === "active" || destinationState === "frozen";
}

/** Friendly or raw TON address -> "0:<hex>" identity, for comparing forms of the same account. */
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

/** Balance must cover the amount plus the fee reserve. All nanotons, no floats. */
export function tonBalanceCheck(amountNano: bigint, balanceNano: bigint): { ok: true } | { ok: false; error: string } {
  if (balanceNano < amountNano) return { ok: false, error: "Not enough TON for this amount." };
  if (balanceNano < amountNano + TON_FEE_RESERVE_NANO)
    return { ok: false, error: "Leave at least 0.05 TON above the amount for the network fee." };
  return { ok: true };
}

/** What a broadcast attempt means. Only a clear upstream refusal is "rejected". */
export type TonBroadcastOutcome = "accepted" | "rejected" | "unknown";

/**
 * Send mode 3 ignores action-phase errors, so a seqno bump alone is not success: confirmation
 * also requires a landed transaction after the baseline whose out message matches the exact
 * destination and value. Seqno moved with no matching out message is a failed send. An
 * ambiguous broadcast is never rebuilt or retried with a new seqno; the caller polls until
 * confirmed, failed, or the signed message has expired.
 */
export type TonLandedTx = { lt: string; hash: string; outs: { destination: string; valueNano: string }[] };
export function tonMatchingTx(txs: TonLandedTx[], baselineLt: string, destination: string, amountNano: bigint): TonLandedTx | null {
  const want = tonAddressIdentity(destination);
  if (!want) return null;
  return txs.find((t) => /^\d+$/.test(t.lt) && BigInt(t.lt) > BigInt(baselineLt || "0") &&
    t.outs.some((o) => tonAddressIdentity(o.destination) === want && o.valueNano === amountNano.toString())) ?? null;
}
export function tonConfirmation(args: {
  signedSeqno: number;
  currentSeqno: number | null;
  matched: boolean;
  validUntil: number;
  nowSeconds: number;
}): "confirmed" | "failed" | "pending" | "expired" | "unknown" {
  if (args.matched) return "confirmed";
  if (args.currentSeqno !== null && args.currentSeqno > args.signedSeqno && args.nowSeconds > args.validUntil + 30) return "failed";
  // A small grace past valid_until for clock and indexer lag before calling it expired.
  // Expiry needs proof the seqno never moved: a failed seqno read (null, e.g. a 429,
  // timeout or 5xx) or a stale one below the signed seqno says nothing about whether the
  // send landed. Keep polling for about 60 more seconds, then call it unknown, never
  // expired, so nobody is invited to send again on no evidence.
  if (args.currentSeqno === args.signedSeqno)
    return args.nowSeconds > args.validUntil + 30 ? "expired" : "pending";
  if (args.currentSeqno !== null && args.currentSeqno > args.signedSeqno) return "pending";
  return args.nowSeconds > args.validUntil + 90 ? "unknown" : "pending";
}
