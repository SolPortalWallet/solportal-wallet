// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pinned other-ecosystem coins (Batch 0+1, Joe 2026-12-30): two big coins at a
 * time, exact contract identity, never symbol-matched. A coin only lists on
 * Market when Home can already read its balance at the user's derived address.
 * No signer lives here — sending is the pinned ERC-20/BEP-20 signer in
 * eth-send.ts/mainnet-multichain.ts (PR4 Ethereum, PR5 BNB Chain),
 * keyed by these exact ids. BSC stables are Binance-Peg tokens with
 * 18 decimals (read from the contracts), not 6 like Ethereum.
 */
export const OTHER_ECOSYSTEM_COINS = [
  {
    id: "eth.usdc",
    chain: "eth",
    chainId: 1,
    symbol: "USDC",
    name: "USD Coin on Ethereum",
    contract: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    decimals: 6,
    icon: null,
    /** Solana mint whose live price values this coin (same issuer asset, priced, never assumed $1). */
    priceMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    native: false,
  },
  {
    id: "eth.usdt",
    chain: "eth",
    chainId: 1,
    symbol: "USDT",
    name: "Tether USD on Ethereum",
    contract: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
    decimals: 6,
    icon: "/tokens/usdt.webp",
    priceMint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    native: false,
  },
  {
    id: "bsc.usdc",
    chain: "bsc",
    chainId: 56,
    symbol: "USDC",
    name: "USD Coin on BNB Chain",
    contract: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d",
    decimals: 18,
    icon: null,
    priceMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    native: false,
  },
  {
    id: "bsc.usdt",
    chain: "bsc",
    chainId: 56,
    symbol: "USDT",
    name: "Tether USD on BNB Chain",
    contract: "0x55d398326f99059fF775485246999027B3197955",
    decimals: 18,
    icon: "/tokens/usdt.webp",
    priceMint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    native: false,
  },
] as const;

export type OtherEcosystemCoin = (typeof OTHER_ECOSYSTEM_COINS)[number];
export type OtherEcosystemCoinId = OtherEcosystemCoin["id"];

export function isOtherEcosystemCoinId(v: unknown): v is OtherEcosystemCoinId {
  return typeof v === "string" && OTHER_ECOSYSTEM_COINS.some((c) => c.id === v);
}

/**
 * Cross-chain BUY eligibility is narrower than the registry: Batch
 * 0+1 opened buys for the Ethereum stables only. PR5 adds the BSC
 * stables for Home balance detection + sending; opening BSC stable
 * buys is a separate batch decision, so resolve/chips/search/Market
 * pinned rows keep refusing bsc.usdc/bsc.usdt until then.
 */
export function isXchainBuyableRegistryCoinId(v: unknown): v is Extract<OtherEcosystemCoinId, "eth.usdc" | "eth.usdt"> {
  return v === "eth.usdc" || v === "eth.usdt";
}

/** Joe 2026-12-31: BNB Chain Send is BNB only for now. BSC stable signer code stays hidden/gated; Receive and held Home rows remain truthful. */
export function isSendVisibleOtherEcosystemCoinId(v: unknown): v is Extract<OtherEcosystemCoinId, "eth.usdc" | "eth.usdt"> {
  return v === "eth.usdc" || v === "eth.usdt";
}
export const SEND_VISIBLE_OTHER_ECOSYSTEM_COINS = OTHER_ECOSYSTEM_COINS.filter((coin) => isSendVisibleOtherEcosystemCoinId(coin.id));

export function otherEcosystemCoin(id: unknown): OtherEcosystemCoin | null {
  return OTHER_ECOSYSTEM_COINS.find((c) => c.id === id) ?? null;
}

/**
 * Exact identity gate for feed rows: network + contract must both match the pin
 * (EVM contracts compare case-insensitively; symbol alone never passes, so a
 * copycat USDC contract is refused everywhere).
 */
export function isPinnedOtherEcosystemRow(network: unknown, contract: unknown, id: unknown): boolean {
  const coin = otherEcosystemCoin(id);
  if (!coin || network !== coin.chain || typeof contract !== "string") return false;
  return contract.toLowerCase() === coin.contract.toLowerCase();
}

/** Shown before any buy of a registry coin: the gas trap, named plainly per chain. */
export function otherEcosystemGasWarning(id: unknown): string {
  const coin = otherEcosystemCoin(id);
  if (coin?.chain === "bsc")
    return "You need BNB in this wallet to pay gas when you send USDC/USDT on BNB Chain later. These are Binance-Peg tokens on BNB Chain, not USDC/USDT on Solana or Ethereum. Sending those stablecoins is not offered for now; BNB sending is beta-capped at 0.2 BNB and 1 SOL of value including the gas maximum.";
  return "You need ETH in this wallet to pay gas when you send USDC/USDT on Ethereum later. Sending is beta-capped at 50 per send and 1 SOL of value including the gas maximum.";
}
export const OTHER_ECOSYSTEM_GAS_WARNING = otherEcosystemGasWarning("eth.usdc");
