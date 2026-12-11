// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure policy for native TON sending in Telegram (PR B). Dependency-free on purpose: the
 * keystore signer (mainnet-multichain.ts) imports this so the cap is enforced on the exact
 * message being signed, not only in the UI, and the keystore chunk stays small.
 *
 * Cap semantics: 75 TON is the TRANSFER amount per send (chosen by the owner to roughly match
 * the 1 SOL send cap). The TON network fee is paid separately, on top (send mode 3:
 * PAY_GAS_SEPARATELY | IGNORE_ERRORS, paired with landed-transaction verification), so the total debit can be slightly above 75 TON. There is no
 * send-all / carry-remaining-balance mode anywhere in this flow.
 */

/** Beta cap: 75 TON of transfer amount per send, in nanotons. Network fee sits on top. */
export const TON_SEND_CAP_TON = 75;
export const TON_SEND_CAP_NANO = 75_000_000_000n;
/**
 * Balance headroom required above the amount for the network fee (and a first wallet deploy).
 * A plain v4R2 transfer costs far less than this; if a fee estimate ever comes back above the
 * reserve the send is refused before broadcast rather than guessed at.
 */
export const TON_FEE_RESERVE_NANO = 50_000_000n; // 0.05 TON
/** Comments are public and permanent. Bounded well under cell/snake limits. */
export const TON_COMMENT_MAX_BYTES = 256;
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

/** The cap check the signer runs on the exact nanotons it is about to sign. Throws, never clamps. */
export function assertTonSendCap(amountNano: bigint): void {
  if (amountNano <= 0n) throw new Error("Enter an amount above zero.");
  if (amountNano > TON_SEND_CAP_NANO) throw new Error(`Beta cap: up to ${TON_SEND_CAP_TON} TON per send.`);
}

/** Optional comment: trimmed, or null when empty. Refuses over-long and control-character text. */
export function checkTonComment(input: unknown): { ok: true; comment: string | null } | { ok: false; error: string } {
  if (input === undefined || input === null || input === "") return { ok: true, comment: null };
  if (typeof input !== "string") return { ok: false, error: "That comment can't be sent." };
  const comment = input.trim();
  if (!comment) return { ok: true, comment: null };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(comment)) return { ok: false, error: "That comment has characters TON can't carry." };
  if (new TextEncoder().encode(comment).length > TON_COMMENT_MAX_BYTES)
    return { ok: false, error: `Keep the comment under ${TON_COMMENT_MAX_BYTES} bytes.` };
  return { ok: true, comment };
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
}): "confirmed" | "failed" | "pending" | "expired" {
  if (args.matched) return "confirmed";
  if (args.currentSeqno !== null && args.currentSeqno > args.signedSeqno && args.nowSeconds > args.validUntil + 30) return "failed";
  // A small grace past valid_until for clock and indexer lag before calling it expired.
  return args.nowSeconds > args.validUntil + 30 ? "expired" : "pending";
}
