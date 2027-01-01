// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pinned other-ecosystem coins (Batch 0+1, Joe 2026-12-30; ETH Market 5,
 * Joe 2027-01-01: LINK/UNI/PEPE/AAVE/SHIB, no cbBTC): exact contract
 * identity, never symbol-matched. A coin only lists on Market when Home
 * can already read its balance at the user's derived address.
 * No signer lives here — sending is the pinned ERC-20/BEP-20 signer in
 * eth-send.ts/mainnet-multichain.ts (PR4 Ethereum, PR5 BNB Chain),
 * keyed by these exact ids. BSC stables are Binance-Peg tokens with
 * 18 decimals (read from the contracts), not 6 like Ethereum. The ETH
 * five are 18 decimals, re-read on-chain 2027-01-01; they carry no
 * Solana price mint (priceMint null — Home shows the held amount with
 * an honest dash, never a symbol-matched price), and their Market
 * Buy/Sell stays gated: no cross-chain route is proven for them.
 * Polish (Joe, 2027-01-01): each of the five carries its real local
 * logo (SVG carrying the exact raster mark, hash-pinned in
 * eth-market-polish.test.ts) so a feed-miss day
 * never drops them to letter marks.
 * unitCap is the whole-coin beta send ceiling (dual cap with
 * 1 SOL-equivalent incl. gas, lower wins; signer copy in eth-send.ts
 * is test-pinned equal).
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
    unitCap: 50,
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
    unitCap: 50,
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
    unitCap: 50,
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
    unitCap: 50,
    native: false,
  },
  {
    id: "eth.link",
    chain: "eth",
    chainId: 1,
    symbol: "LINK",
    name: "Chainlink on Ethereum",
    contract: "0x514910771AF9Ca656af840dff83E8264EcF986CA",
    decimals: 18,
    icon: "/tokens/link-v1.svg",
    priceMint: null,
    unitCap: 15,
    native: false,
  },
  {
    id: "eth.uni",
    chain: "eth",
    chainId: 1,
    symbol: "UNI",
    name: "Uniswap on Ethereum",
    contract: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984",
    decimals: 18,
    icon: "/tokens/uni-v1.svg",
    priceMint: null,
    unitCap: 25,
    native: false,
  },
  {
    id: "eth.pepe",
    chain: "eth",
    chainId: 1,
    symbol: "PEPE",
    name: "Pepe on Ethereum",
    contract: "0x6982508145454Ce325dDbE47a25d4ec3d2311933",
    decimals: 18,
    icon: "/tokens/pepe-v1.svg",
    priceMint: null,
    unitCap: 30_000_000,
    native: false,
  },
  {
    id: "eth.aave",
    chain: "eth",
    chainId: 1,
    symbol: "AAVE",
    name: "Aave on Ethereum",
    contract: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9",
    decimals: 18,
    icon: "/tokens/aave-v1.svg",
    priceMint: null,
    unitCap: 1.5,
    native: false,
  },
  {
    id: "eth.shib",
    chain: "eth",
    chainId: 1,
    symbol: "SHIB",
    name: "Shiba Inu on Ethereum",
    contract: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE",
    decimals: 18,
    icon: "/tokens/shib-v1.svg",
    priceMint: null,
    unitCap: 30_000_000,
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

/** Joe 2026-12-31: BNB Chain Send is BNB only for now. BSC stable signer code stays hidden/gated; Receive and held Home rows remain truthful. ETH Market 5 (2027-01-01) join Send/Receive on Ethereum. */
export function isSendVisibleOtherEcosystemCoinId(v: unknown): v is Extract<OtherEcosystemCoinId, "eth.usdc" | "eth.usdt" | "eth.link" | "eth.uni" | "eth.pepe" | "eth.aave" | "eth.shib"> {
  return v === "eth.usdc" || v === "eth.usdt" || isEthMarketGatedCoinId(v);
}

/**
 * ETH Market 5: Home detection + Send/Receive are open, Market
 * Buy/Sell/Swap stays gated — no cross-chain route is proven for
 * these coins, so they are deliberately NOT xchain-buyable and the
 * server quote gate keeps refusing them.
 */
export function isEthMarketGatedCoinId(v: unknown): v is Extract<OtherEcosystemCoinId, "eth.link" | "eth.uni" | "eth.pepe" | "eth.aave" | "eth.shib"> {
  return v === "eth.link" || v === "eth.uni" || v === "eth.pepe" || v === "eth.aave" || v === "eth.shib";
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
  if (coin && isEthMarketGatedCoinId(coin.id))
    return `You need ETH in this wallet to pay gas when you send ${coin.symbol} on Ethereum. Sending is beta-capped at ${coin.unitCap.toLocaleString("en-US")} ${coin.symbol} per send and 1 SOL of value including the gas maximum. Buying ${coin.symbol} with SOL isn't offered yet.`;
  return "You need ETH in this wallet to pay gas when you send USDC/USDT on Ethereum later. Sending is beta-capped at 50 per send and 1 SOL of value including the gas maximum.";
}
export const OTHER_ECOSYSTEM_GAS_WARNING = otherEcosystemGasWarning("eth.usdc");
