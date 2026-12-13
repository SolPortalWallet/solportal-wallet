// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure policy for native TON sending in Telegram (PR B), for the panel and tests. The cap and
 * comment checks the keystore signer enforces live in mainnet-core.ts with the SOL caps, not
 * here: this module is reached only from the lazy TON panel, so a keystore import of it created
 * a keystore -> mainnet -> keystore chunk cycle (scripts/keystore-chunk.test.mjs).
 *
 * Cap semantics: 75 GRAM is the TRANSFER amount per send. The TON network fee is paid
 * separately, on top (send mode 3: PAY_GAS_SEPARATELY | IGNORE_ERRORS, paired with
 * landed-transaction verification), so the total debit can be slightly above 75 GRAM.
 */
export { TON_COMMENT_MAX_BYTES, TON_SEND_CAP_NANO, TON_SEND_CAP_TON, assertTonSendCap, checkTonComment } from "./mainnet-core.ts";
import { validateTonAddress } from "./xchain.ts";
import { tonAccountId, tonAddressIdentity } from "./ton-parse.ts";

export { tonAddressIdentity };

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
 * Whether `destination` is this wallet itself, by account identity (workchain + 32-byte hash),
 * never by string: EQ…, UQ…, raw 0:<hex>, base64 or base64url and testnet-flagged forms of the
 * same account all match. Fails closed: an unparsable or bad-checksum value on either side
 * throws, so a caller never signs or broadcasts on an address it couldn't read.
 */
export function isOwnTonAddress(own: string, destination: string): boolean {
  const ownId = tonAccountId(own);
  if (!ownId) throw new Error("Couldn't read this wallet's TON address. Nothing was sent.");
  const destId = tonAccountId(destination);
  if (!destId) throw new Error("That isn't a valid TON address.");
  return ownId === destId;
}

/**
 * Balance headroom required above the amount for the network fee (and a first wallet deploy).
 * A plain v4R2 transfer costs far less than this; if a fee estimate ever comes back above the
 * reserve the send is refused before broadcast rather than guessed at.
 */
export const TON_FEE_RESERVE_NANO = 50_000_000n; // 0.05 GRAM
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


/** Balance must cover the amount plus the fee reserve. All nanotons, no floats. */
export function tonBalanceCheck(amountNano: bigint, balanceNano: bigint): { ok: true } | { ok: false; error: string } {
  if (balanceNano < amountNano) return { ok: false, error: "Not enough GRAM for this amount." };
  if (balanceNano < amountNano + TON_FEE_RESERVE_NANO)
    return { ok: false, error: "Leave at least 0.05 GRAM above the amount for the network fee." };
  return { ok: true };
}

/** What an upstream broadcast attempt means. Only a clear upstream refusal is "rejected". */
export type TonBroadcastOutcome = "accepted" | "rejected" | "unknown";
/**
 * The one pre-broadcast refusal the client may read as provably not sent:
 * the server's rate/budget consume denied the broadcast BEFORE any Toncenter
 * call was made (ton-send.server.ts — that branch is the only place this
 * code is minted, and broadcast is never paced or retried). Everything after
 * the consume succeeds can be ambiguous, so an upstream 429/5xx/timeout, a
 * lost answer and every other HTTP error stay "unknown", never this.
 */
export const TON_BROADCAST_NOT_SENT = "ton_broadcast_not_sent";
export type TonBroadcastResult = TonBroadcastOutcome | "not_sent";

/**
 * Send mode 3 ignores action-phase errors, so a seqno bump alone is not success: confirmation
 * requires a landed transaction after the baseline whose incoming body hash is THIS signed
 * message's body hash (Toncenter in_msg.body_hash, the cell hash of the body) AND whose out
 * message matches the exact destination and value. A concurrent same-destination/same-value
 * send from another app therefore cannot confirm this attempt. "Failed" additionally needs a
 * COMPLETE transaction window back to the baseline: a truncated window (busy wallet, the
 * landed send pushed out) or a failed transaction read is unknown, never failed, so nobody
 * is invited to pay twice on a window that may simply not contain the send. An ambiguous
 * broadcast is never rebuilt or retried with a new seqno; the caller polls until confirmed,
 * failed, expired or unknown.
 */
/** Transactions read per confirmation poll (Toncenter maximum). One call, same as before. */
export const TON_CONFIRM_LIMIT = 100;

/**
 * A confirmation window is complete only when the read succeeded, nothing malformed was
 * dropped, and it provably reaches the baseline: the baseline transaction itself is in
 * the list, or there was no baseline (first send) and the whole short history came back.
 * Anything else may simply not contain the send, so it can never prove "failed".
 */
export function tonWindowComplete(txs: TonLandedTx[], baselineLt: string | null, readOk: boolean): boolean {
  if (!readOk || baselineLt === null || !/^\d{1,30}$/.test(baselineLt) || txs.length === 0) return false;
  const baseline = BigInt(baselineLt);
  if (baseline === 0n) return txs.length < TON_CONFIRM_LIMIT;
  return txs.some((t) => /^\d+$/.test(t.lt) && BigInt(t.lt) <= baseline);
}

export type TonLandedTx = {
  lt: string; hash: string; inBodyHash: string | null;
  outs: { destination: string; valueNano: string }[];
  /**
   * The incoming internal message, when the server could parse one boundedly
   * (ton-send.server.ts): source, value, and the body's first 32 bits (opcode)
   * plus next 64 (query id) when present. External messages and anything
   * malformed or oversized read as nulls — never guessed. This is what lets a
   * trade prove WHICH contract paid it instead of trusting a balance move.
   */
  inMsg?: { source: string | null; valueNano: string | null; opcode: number | null; queryId: string | null };
};
export function tonMatchingTx(txs: TonLandedTx[], baselineLt: string, destination: string, amountNano: bigint, bodyHash: string): TonLandedTx | null {
  const want = tonAddressIdentity(destination);
  if (!want || !/^[0-9a-f]{64}$/.test(bodyHash)) return null;
  return txs.find((t) => /^\d+$/.test(t.lt) && BigInt(t.lt) > BigInt(baselineLt || "0") && t.inBodyHash === bodyHash &&
    t.outs.some((o) => tonAddressIdentity(o.destination) === want && o.valueNano === amountNano.toString())) ?? null;
}
export function tonConfirmation(args: {
  signedSeqno: number;
  currentSeqno: number | null;
  matched: boolean;
  validUntil: number;
  nowSeconds: number;
  /** True only when the transaction read succeeded and reached back to the baseline lt. */
  windowComplete?: boolean;
}): "confirmed" | "failed" | "pending" | "expired" | "unknown" {
  if (args.matched) return "confirmed";
  if (args.currentSeqno !== null && args.currentSeqno > args.signedSeqno && args.nowSeconds > args.validUntil + 30)
    return args.windowComplete ? "failed" : "unknown";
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

/**
 * Message expiry from RPC time, sanity-checked against the device clock. sync_utime is
 * only used when it is within a minute of device time; a far-off value (malicious or
 * buggy RPC, or a wrong device clock) refuses before signing rather than minting a
 * long-lived or already-dead signed message. The signer re-bounds this independently.
 */
export function tonValidUntil(syncUtime: number | null, nowSeconds: number): number {
  if (syncUtime !== null && (!Number.isSafeInteger(syncUtime) || Math.abs(syncUtime - nowSeconds) > 60))
    throw new Error("TON time and this device's clock disagree. Nothing was sent — check the device clock and try again.");
  return (syncUtime ?? nowSeconds) + TON_VALID_SECONDS;
}
