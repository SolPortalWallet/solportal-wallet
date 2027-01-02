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

/** Real logos pinned by exact mint (Jupiter token-icons, fetched 2026-12-31).
 *  Local files so picker never depends on image proxy; copycat mint = no logo. */
const PICKER_MINT_LOGOS: Record<string, string> = {
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4": "/tokens/market/27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4.svg",
  "2Wu1g2ft7qZHfTpfzP3wLdfPeV1is4EwQ3CXBfRYAciD": "/tokens/market/2Wu1g2ft7qZHfTpfzP3wLdfPeV1is4EwQ3CXBfRYAciD.svg",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "/tokens/market/2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo.svg",
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH": "/tokens/market/2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH.svg",
  "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv": "/tokens/market/2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv.svg",
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": "/tokens/market/4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R.svg",
  "59obFNBzyTBGowrkif5uK7ojS58vsuWz3ZCvg6tfZAGw": "/tokens/market/59obFNBzyTBGowrkif5uK7ojS58vsuWz3ZCvg6tfZAGw.svg",
  "5Y8NV33Vv7WbnLfq3zBcKSdYPrk7g2KoiQoe7M2tcxp5": "/tokens/market/5Y8NV33Vv7WbnLfq3zBcKSdYPrk7g2KoiQoe7M2tcxp5.svg",
  "5UUH9RTDiSpq6HKS6bp4NdU9PNJpXRXuiw6ShBTBhgH2": "/tokens/market/5UUH9RTDiSpq6HKS6bp4NdU9PNJpXRXuiw6ShBTBhgH2.svg",
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm": "/tokens/market/5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm.svg",
  "6FrrzDk5mQARGc1TDYoyVnSyRdds1t4PbtohCD6p3tgG": "/tokens/market/6FrrzDk5mQARGc1TDYoyVnSyRdds1t4PbtohCD6p3tgG.svg",
  "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN": "/tokens/market/6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN.svg",
  "72puLt71H93Z9CzHuBRTwFpL4TG3WZUhnoCC7p8gxigu": "/tokens/market/72puLt71H93Z9CzHuBRTwFpL4TG3WZUhnoCC7p8gxigu.svg",
  "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr": "/tokens/market/7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr.svg",
  "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU": "/tokens/market/7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU.svg",
  "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump": "/tokens/market/9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump.svg",
  "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D": "/tokens/market/9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D.svg",
  "9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump": "/tokens/market/9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump.svg",
  "BNso1VUJnh4zcfpZa6986Ea66P6TCp59hvtNJ8b1X85": "/tokens/market/BNso1VUJnh4zcfpZa6986Ea66P6TCp59hvtNJ8b1X85.svg",
  "DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT": "/tokens/market/DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT.svg",
  "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263": "/tokens/market/DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263.svg",
  "DrZ26cKJDksVRWib3DVVsjo9eeXccc7hKhDJviiYEEZY": "/tokens/market/DrZ26cKJDksVRWib3DVVsjo9eeXccc7hKhDJviiYEEZY.svg",
  "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm": "/tokens/market/EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm.svg",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v": "/tokens/market/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v.svg",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB": "/tokens/market/Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB.svg",
  "Grass7B4RdKfBCjTKgSqnXkqjwiGvQyFbuSCUJr3XXjs": "/tokens/market/Grass7B4RdKfBCjTKgSqnXkqjwiGvQyFbuSCUJr3XXjs.svg",
  "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3": "/tokens/market/HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3.svg",
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn": "/tokens/market/J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn.svg",
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN": "/tokens/market/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN.svg",
  "So11111111111111111111111111111111111111112": "/tokens/market/So11111111111111111111111111111111111111112.svg",
  "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB": "/tokens/market/USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB.svg",
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1": "/tokens/market/bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1.svg",
  "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij": "/tokens/market/cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij.svg",
  "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v": "/tokens/market/jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v.svg",
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So": "/tokens/market/mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So.svg",
  "ousd2mJsPEckLHcSCDxyKD7NDGARZcfLbDZkKiatYHB": "/tokens/market/ousd2mJsPEckLHcSCDxyKD7NDGARZcfLbDZkKiatYHB.svg",
  "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn": "/tokens/market/pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn.svg",
  "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof": "/tokens/market/rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof.svg",
  "sUSDai6Y3GxysDEtA9BVcEFTaog6UZpYUVxJiMhAKYE": "/tokens/market/sUSDai6Y3GxysDEtA9BVcEFTaog6UZpYUVxJiMhAKYE.svg",
};

export function sendPickerMintLogo(mint: string): string | null {
  return Object.hasOwn(PICKER_MINT_LOGOS, mint) ? PICKER_MINT_LOGOS[mint]! : null;
}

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
