// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pinned other-ecosystem coins (Batch 0+1 stables, Joe 2026-12-30;
 * BNB Market 5 + ETH Market 5, Joe 2027-01-01): exact contract
 * identity, never symbol-matched. A coin only lists on Market when Home
 * can already read its balance at the user's derived address. No signer
 * lives here — sending is the pinned ERC-20/BEP-20 signer in
 * eth-send.ts/mainnet-multichain.ts, keyed by these exact ids and
 * drift-test-pinned to this registry. BSC stables are Binance-Peg
 * tokens with 18 decimals, not 6 like Ethereum; ASTER/CAKE/TWT and
 * LINK/UNI/PEPE/AAVE/SHIB are 18 decimals, re-read on-chain before
 * every send. ETH five + ASTER/CAKE/TWT carry no Solana price mint
 * (priceMint null — never a symbol-matched price); ETH five swap
 * ETH <-> coin directly on Uniswap V3 in-wallet (Joe 2027-01-01,
 * never SOL, never Instaswap), BNB five buy via Instaswap
 * exact-contract catalog. unitCap is the whole-coin
 * beta send ceiling (dual cap with 1 SOL-equivalent incl. gas,
 * lower wins; signer copy in eth-send.ts is test-pinned equal).
 * Polish (Joe, 2027-01-01): each ETH five coin carries its real
 * local logo (SVG carrying the exact raster mark, hash-pinned in
 * eth-market-polish.test.ts) so a feed-miss day never drops them
 * to letter marks.
 *
 * Home rule (Joe 2027-01-01): no zero/unknown Home fixtures for any
 * registry coin (USDT/USDC are Market coins, not Home fixtures);
 * held lists labelled by network and totals, unknown lists only
 * with an evidenced hold, so a bought coin is never invisible.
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
    binancePeg: false,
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
    binancePeg: false,
  },
  {
    id: "bsc.usdc",
    chain: "bsc",
    chainId: 56,
    symbol: "USDC",
    name: "USD Coin on BNB Chain",
    displayName: "USD Coin",
    contract: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
    decimals: 18,
    icon: "/tokens/usdc-bsc-v1.svg",
    priceMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    unitCap: 50,
    native: false,
    binancePeg: true,
  },
  {
    id: "bsc.usdt",
    chain: "bsc",
    chainId: 56,
    symbol: "USDT",
    name: "Tether USD on BNB Chain",
    displayName: "Tether USD",
    contract: "0x55d398326f99059fF775485246999027B3197955",
    decimals: 18,
    icon: "/tokens/usdt.webp",
    priceMint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    unitCap: 50,
    native: false,
    binancePeg: true,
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
    binancePeg: false,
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
    binancePeg: false,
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
    binancePeg: false,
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
    binancePeg: false,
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
    binancePeg: false,
  },
  {
    id: "bsc.aster",
    chain: "bsc",
    chainId: 56,
    symbol: "ASTER",
    name: "Aster on BNB Chain",
    displayName: "Aster",
    contract: "0x000ae314e2a2172a039b26378814c252734f556a",
    decimals: 18,
    icon: "/tokens/aster-bsc-v1.svg",
    /** No Solana price mint: Home prices the exact BSC contract (native-prices.ts). */
    priceMint: null,
    native: false,
    binancePeg: false,
    // Sized near 1 SOL of value at 2027-01-01 prices (~$0.39); the
    // 1 SOL-equivalent value cap still binds first if price rises.
    unitCap: 250,
  },
  {
    id: "bsc.cake",
    chain: "bsc",
    chainId: 56,
    symbol: "CAKE",
    name: "PancakeSwap on BNB Chain",
    displayName: "PancakeSwap",
    contract: "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82",
    decimals: 18,
    icon: "/tokens/cake-bsc-v1.svg",
    priceMint: null,
    native: false,
    binancePeg: false,
    unitCap: 50, // ~$1.48 at 2027-01-01; value cap lower-wins
  },
  {
    id: "bsc.twt",
    chain: "bsc",
    chainId: 56,
    symbol: "TWT",
    name: "Trust Wallet Token on BNB Chain",
    displayName: "Trust Wallet Token",
    contract: "0x4b0f1812e5df2a09796481ff14017e6005508003",
    decimals: 18,
    icon: "/tokens/twt-bsc-v1.svg",
    priceMint: null,
    native: false,
    binancePeg: false,
    unitCap: 400, // ~$0.24 at 2027-01-01; value cap lower-wins
  },
] as const;

export type OtherEcosystemCoin = (typeof OTHER_ECOSYSTEM_COINS)[number];
export type OtherEcosystemCoinId = OtherEcosystemCoin["id"];

export function isOtherEcosystemCoinId(v: unknown): v is OtherEcosystemCoinId {
  return typeof v === "string" && OTHER_ECOSYSTEM_COINS.some((c) => c.id === v);
}

/**
 * Cross-chain BUY eligibility (SOL -> coin via the existing Instaswap
 * route): the Ethereum stables (Batch 1) only. The BNB Market 5 left
 * this predicate in the 2027-01-01 polish: Joe's swap for them is BNB
 * for the coin (PancakeSwap), not SOL, so the SOL-in quote gate,
 * picker, search and Practice cross-chain all refuse them and their
 * doors gate honestly until that route is proven. Every id here was
 * verified in Instaswap's catalog under its exact pinned contract
 * before opening; the Market feed, resolve/chips/search and the
 * server quote gate all key off this one predicate, and a catalog
 * delisting refuses at resolve time. Sell (coin -> SOL) is NOT opened
 * by this: reverse stays big-native only.
 */
export function isXchainBuyableRegistryCoinId(
  v: unknown,
): v is Extract<OtherEcosystemCoinId, "eth.usdc" | "eth.usdt"> {
  return v === "eth.usdc" || v === "eth.usdt";
}

/**
 * BNB Market 5: Home detection + Send/Receive open, and Buy/Sell/
 * Swap trade BNB <-> coin direct on PancakeSwap (Joe, 2027-01-01,
 * 0.85% separate fee leg). SOL-in is not the offer and stays
 * closed. Listing keys off this predicate plus exact contract.
 * Name kept from the gated era; consumers pin the exact five ids.
 */
export function isBnbMarketGatedCoinId(v: unknown): v is Extract<OtherEcosystemCoinId, "bsc.usdt" | "bsc.usdc" | "bsc.aster" | "bsc.cake" | "bsc.twt"> {
  return v === "bsc.usdt" || v === "bsc.usdc" || v === "bsc.aster" || v === "bsc.cake" || v === "bsc.twt";
}

/** Short display name (network named separately); full name stays the identity/search name. */
export function otherEcosystemDisplayName(coin: OtherEcosystemCoin): string {
  return "displayName" in coin && typeof coin.displayName === "string" ? coin.displayName : coin.name;
}

/**
 * Send-picker visibility: every pinned registry coin is sendable
 * (Ethereum stables + ETH Market 5; BNB Market 5 unlocks the BSC
 * signer door). The signer re-pins contract and per-coin cap by
 * id; a copycat has no id here.
 */
export function isSendVisibleOtherEcosystemCoinId(v: unknown): v is OtherEcosystemCoinId {
  return isOtherEcosystemCoinId(v);
}

/**
 * ETH Market 5 identity: Home detection + Send/Receive open, and
 * Buy/Sell/Swap open the direct Uniswap V3 ETH swap (eth-send.ts
 * ETH_SWAP_ASSETS, drift-test-pinned to this registry). They are
 * deliberately NOT xchain-buyable: no SOL route exists for them
 * and the Instaswap server quote gate keeps refusing them.
 */
export function isEthMarketCoinId(v: unknown): v is Extract<OtherEcosystemCoinId, "eth.link" | "eth.uni" | "eth.pepe" | "eth.aave" | "eth.shib"> {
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

/** Picker/receive note naming the network trap per coin, never a generic peg claim. */
export function otherEcosystemNote(coin: OtherEcosystemCoin): string {
  if (coin.binancePeg) return `Binance-Peg · not ${coin.symbol} on Solana`;
  if (coin.chain === "bsc") return `${coin.symbol} on BNB Chain · exact contract`;
  return `Not ${coin.symbol} on Solana`;
}

/** Shown before any buy of a registry coin: the gas trap, named plainly per chain/coin. */
export function otherEcosystemGasWarning(id: unknown): string {
  const coin = otherEcosystemCoin(id);
  if (coin && isBnbMarketGatedCoinId(coin.id)) {
    const peg = coin.binancePeg ? ` This is a Binance-Peg token on BNB Chain, not ${coin.symbol} on Solana or Ethereum.` : "";
    return `You need BNB in this wallet to pay gas when you send ${coin.symbol} on BNB Chain.${peg} Sending is beta-capped at ${coin.unitCap.toLocaleString("en-US")} ${coin.symbol} per send and 1 SOL of value including the gas maximum, lower wins. Buying ${coin.symbol} with BNB swaps direct on PancakeSwap, beta-capped the same way with a 0.85% SolPortal fee.`;
  }
  if (coin && isEthMarketCoinId(coin.id))
    return `You need ETH in this wallet to pay gas when you send ${coin.symbol} on Ethereum. Sending and swapping are beta-capped at ${coin.unitCap.toLocaleString("en-US")} ${coin.symbol} and 1 SOL of value including the gas maximum, lower wins. ${coin.symbol} swaps with ETH on Uniswap — buying with SOL isn't offered.`;
  return "You need ETH in this wallet to pay gas when you send USDC/USDT on Ethereum later. Sending is beta-capped at 50 per send and 1 SOL of value including the gas maximum.";
}
export const OTHER_ECOSYSTEM_GAS_WARNING = otherEcosystemGasWarning("eth.usdc");
