// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Send picker model (Design 2 Vault Treasury, Joe 2026-12-31).
 * Pure grouping/filtering only — no signer, caps, or fees live here.
 * Identity is exact (mint/contract/id), never symbol: a copycat wearing a
 * registry symbol gets no door and no logo from this model.
 */
export type SendPickerNetwork = "Solana" | "Ethereum" | "BNB" | "Bitcoin" | "TON";
export type SendPickerTab = "All" | SendPickerNetwork;
export const SEND_PICKER_TABS: SendPickerTab[] = ["All", "Solana", "Ethereum", "BNB", "Bitcoin", "TON"];

export type SendPickerItem = {
  /** Exact identity: Solana mint, pinned other-ecosystem id, or native id. */
  id: string;
  symbol: string;
  name: string;
  network: SendPickerNetwork;
  /** Live balance in coin units; null = unread (dash, never fake 0). */
  balance: number | null;
  /** Live USD value; null = unpriced/unread (dash). */
  usd: number | null;
  /** Exact-identity logo only; null falls back to a letter medallion. */
  image: string | null;
  /** Non-null = gated door: tap explains, never routes to a signer. */
  gatedReason: string | null;
  /** Right-side row note (Receive: "Bitcoin address", "Not Solana USDC"). */
  note?: string;
  /** Always a treasury medallion, even at true 0 (SOL/USDC in the stills). */
  pinHeld?: boolean;
};

/**
 * Real logos for the other-network natives, keyed by exact picker id only
 * (Joe phone screenshot 2026-12-31: B/E/B/G letter fallback). Existing
 * same-origin assets, same files Home/Market already use. A copycat id or
 * a same-symbol coin on another network never inherits these.
 */
const PICKER_NATIVE_LOGOS: Record<string, string> = {
  "btc.native": "/tokens/btc.webp",
  "eth.native": "/tokens/eth.webp",
  "bnb.native": "/tokens/bnb-v2.svg",
  "ton.gram": "/tokens/gram-v2.svg",
};

export function sendPickerNativeLogo(id: string): string | null {
  return Object.hasOwn(PICKER_NATIVE_LOGOS, id) ? PICKER_NATIVE_LOGOS[id]! : null;
}

export type SendPickerGroups = {
  /** Held sendable coins (balance > 0), richest first — treasury medallions. */
  held: SendPickerItem[];
  /** Sendable coins not held (or balance unread) — compact rows. */
  sendable: SendPickerItem[];
  /** Gated ecosystems — one explain card, never dead buttons. */
  gated: SendPickerItem[];
};

export function groupSendPicker(items: SendPickerItem[], tab: SendPickerTab, query: string): SendPickerGroups {
  const q = query.trim().toLowerCase();
  const visible = items.filter((item) => {
    if (tab !== "All" && item.network !== tab) return false;
    if (!q) return true;
    return (
      item.symbol.toLowerCase().includes(q) ||
      item.name.toLowerCase().includes(q) ||
      item.network.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q)
    );
  });
  const held = visible
    .filter((i) => i.gatedReason === null && (i.pinHeld || (i.balance !== null && i.balance > 0)))
    .sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0));
  const heldIds = new Set(held.map((i) => i.id));
  return {
    held,
    sendable: visible.filter((i) => i.gatedReason === null && !heldIds.has(i.id)),
    gated: visible.filter((i) => i.gatedReason !== null),
  };
}

/** Balance label: unread dashes, true zero is 0, tiny held keeps digits. */
export function sendPickerBalanceLabel(item: SendPickerItem): string {
  if (item.balance === null) return "—";
  if (item.balance === 0) return "0";
  const digits = item.balance >= 1000 ? 2 : item.balance >= 1 ? 4 : 6;
  return item.balance.toLocaleString("en-US", { maximumFractionDigits: digits });
}

export function sendPickerUsdLabel(item: SendPickerItem): string {
  if (item.usd === null) return "—";
  return item.usd.toLocaleString("en-US", { style: "currency", currency: "USD" });
}
