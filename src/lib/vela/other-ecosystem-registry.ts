// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pinned other-ecosystem coins (Batch 0+1, Joe 2026-12-30): two big coins at a
 * time, exact contract identity, never symbol-matched. A coin only lists on
 * Market when Home can already read its balance at the user's derived address.
 * No signer lives here — balances are read-only; exit is the external-deposit
 * reverse until an EVM signer is separately built and reviewed.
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
] as const;

export type OtherEcosystemCoin = (typeof OTHER_ECOSYSTEM_COINS)[number];
export type OtherEcosystemCoinId = OtherEcosystemCoin["id"];

export function isOtherEcosystemCoinId(v: unknown): v is OtherEcosystemCoinId {
  return typeof v === "string" && OTHER_ECOSYSTEM_COINS.some((c) => c.id === v);
}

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

/** Shown before any buy of a registry coin: the gas trap + the named exit. */
export const OTHER_ECOSYSTEM_GAS_WARNING =
  "You need ETH in this wallet to move USDC/USDT on Ethereum later. Exit today is swap-back by external deposit — SolPortal has no Ethereum signer yet, so it cannot send these for you.";
