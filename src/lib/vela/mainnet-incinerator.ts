// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet Incinerator (beta): pure rules for what can be burned, what is selected by default,
 * how accounts are packed into transactions, and the 2% fee (default) on reclaimed SOL.
 *
 * - Token and Token-2022 accounts both count. Closing an account returns all its lamports (the
 *   actual rent; older or larger accounts can hold more than a new standard one) to the wallet.
 * - Never listed: tokens worth $1 or more, frozen accounts, can't-close accounts
 *   (Token-2022 withheld fees / non-owner close authority / unreadable close rules), and
 *   wrapped SOL with a balance (closing it would unwrap, not burn; Swap handles that).
 * - Preselected: empty accounts only (nothing is burned, just rent reclaimed). Anything with a
 *   balance (priced dust, unpriced tokens, NFTs) is an explicit per-item choice, with its value
 *   shown, because burning destroys the tokens (audit M3).
 * - Each transaction is self-contained: its own burns and closes plus the fee on exactly the
 *   rent it reclaims, sent to the fee wallet in the same transaction.
 */
import type { CloseBlocked } from "@/lib/vela/token-close";


export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const DUST_USD = 1;
/** Solana's packet limit for one transaction. */
export const TX_MAX_BYTES = 1232;
/** Hard cap per transaction even when bytes would allow more (compute and readability). */
export const MAX_ITEMS_PER_TX = 10;


export type BurnKind = "empty" | "dust" | "unpriced" | "nft";

export type ScannedAccount = {
  account: string;
  mint: string;
  programId: string;
  amountRaw: string;
  decimals: number;
  uiAmount: number;
  lamports: number;
  state: string;
  closeBlocked?: CloseBlocked | null;
};

export type BurnItem = ScannedAccount & {
  kind: BurnKind;
  valueUsd: number | null;
  symbol: string;
  name: string;
  icon: string | null;
};

export type TokenInfo = { symbol?: string; name?: string; icon?: string | null; priceUsd?: number | null };

export function isNftAccount(a: Pick<ScannedAccount, "decimals" | "amountRaw">): boolean {
  return a.decimals === 0 && a.amountRaw === "1";
}

/** Sorts the wallet's token accounts into burnable groups; drops what must never be offered. */
export function classifyAccounts(accounts: ScannedAccount[], info: Record<string, TokenInfo | undefined>): BurnItem[] {
  const out: BurnItem[] = [];
  for (const a of accounts) {
    if (a.programId !== TOKEN_PROGRAM && a.programId !== TOKEN_2022_PROGRAM) continue;
    if (a.state === "frozen") continue;
    if (a.closeBlocked) continue; // owner cannot close it: never offered, rent not reclaimable
    const empty = a.amountRaw === "0";
    if (a.mint === WSOL_MINT && !empty) continue;
    const meta = info[a.mint];
    const price = typeof meta?.priceUsd === "number" && meta.priceUsd >= 0 ? meta.priceUsd : null;
    const valueUsd = empty ? 0 : price === null ? null : a.uiAmount * price;
    let kind: BurnKind;
    if (empty) kind = "empty";
    else if (isNftAccount(a)) kind = "nft";
    else if (valueUsd === null) kind = "unpriced";
    else if (valueUsd < DUST_USD) kind = "dust";
    else continue; // worth keeping
    out.push({
      ...a,
      kind,
      valueUsd,
      symbol: meta?.symbol ?? (kind === "nft" ? `NFT ${a.mint.slice(0, 4)}…` : `${a.mint.slice(0, 4)}…`),
      name: meta?.name ?? a.mint,
      icon: meta?.icon ?? null,
    });
  }
  const order: Record<BurnKind, number> = { empty: 0, dust: 1, unpriced: 2, nft: 3 };
  return out.sort((x, y) => order[x.kind] - order[y.kind] || y.lamports - x.lamports);
}

/** Only empty accounts are preselected: closing them burns nothing. Every burn is opt-in (M3). */
export function defaultSelected(items: BurnItem[]): Set<string> {
  return new Set(items.filter((i) => i.kind === "empty").map((i) => i.account));
}

/** What a selection burns: known USD value, plus how many burned items have no price or are NFTs. */
export function burnSummary(items: BurnItem[]): { burns: number; valueUsd: number; unpriced: number; nfts: number } {
  let burns = 0;
  let valueUsd = 0;
  let unpriced = 0;
  let nfts = 0;
  for (const i of items) {
    if (i.amountRaw === "0") continue;
    burns++;
    if (i.kind === "nft") nfts++;
    else if (i.valueUsd === null) unpriced++;
    else valueUsd += i.valueUsd;
  }
  return { burns, valueUsd, unpriced, nfts };
}

/** The fee (default 200 bps = 2%) on the lamports one transaction reclaims, rounded down. */
export function reclaimFee(reclaimedLamports: number, feeBps: number): number {
  if (!(reclaimedLamports > 0) || !(feeBps > 0)) return 0;
  return Math.floor((reclaimedLamports * feeBps) / 10_000);
}

/**
 * Size model for a legacy transaction of burns + closes + compute budget + the fee transfer.
 * Conservative (assumes every mint and account is distinct and both token programs appear).
 */
export function estimateTxBytes(items: Array<Pick<ScannedAccount, "amountRaw">>): number {
  // signatures (1) + header (3) + key count (1) + blockhash (32) + ix count (1)
  let bytes = 1 + 64 + 3 + 1 + 32 + 1;
  // static keys: payer, fee wallet, system, token, token-2022, compute budget
  bytes += 6 * 32;
  // compute limit (1+1+0+1+5) + price (1+1+0+1+9) + fee transfer (1+1+2+1+12)
  bytes += 8 + 12 + 17;
  for (const it of items) {
    bytes += 64; // token account + mint
    if (it.amountRaw !== "0") bytes += 1 + 1 + 3 + 1 + 10; // burnChecked
    bytes += 1 + 1 + 3 + 1 + 1; // closeAccount
  }
  return bytes;
}

/** Greedy packing that never crosses the byte limit or MAX_ITEMS_PER_TX. Keeps the given order. */
export function planBatches<T extends Pick<ScannedAccount, "amountRaw">>(items: T[], maxBytes = TX_MAX_BYTES - 16, maxItems = MAX_ITEMS_PER_TX): T[][] {
  const batches: T[][] = [];
  let cur: T[] = [];
  for (const it of items) {
    const next = [...cur, it];
    if (cur.length && (next.length > maxItems || estimateTxBytes(next) > maxBytes)) {
      batches.push(cur);
      cur = [it];
    } else {
      cur = next;
    }
  }
  if (cur.length) batches.push(cur);
  return batches;
}

export type BatchPlan = { items: BurnItem[]; reclaimLamports: number; feeLamports: number };

export function planIncineration(selected: BurnItem[], feeBps: number): { batches: BatchPlan[]; reclaimLamports: number; feeLamports: number; netLamports: number } {
  const batches = planBatches(selected).map((items) => {
    const reclaimLamports = items.reduce((s, i) => s + i.lamports, 0);
    return { items, reclaimLamports, feeLamports: reclaimFee(reclaimLamports, feeBps) };
  });
  const reclaimLamports = batches.reduce((s, b) => s + b.reclaimLamports, 0);
  const feeLamports = batches.reduce((s, b) => s + b.feeLamports, 0);
  return { batches, reclaimLamports, feeLamports, netLamports: reclaimLamports - feeLamports };
}
