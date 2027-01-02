// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure rules for the Option 2 coin detail page (Joe-approved no-chips
 * still, 2026-12-26): every coin gets its own separate page from Home
 * and ECOSYSTEM, live and Practice — no top selector chips, the middle
 * Swap button is the door between coins.
 *
 * Honesty rules live here so they are unit-tested without a DOM:
 * - Doors are gated by exact identity, never by symbol. The Vault
 *   Lever (Joe Design 1, 2026-12-30) flips MOVE / TRADE below the
 *   balance: Send only for exact SOL (mainnet regular Send is
 *   SOL-only), Send by link only for the exact SOL/USDC/BONK/PUMP mints
 *   claim links support (#609/#614), GRAM Send by link opens the existing Telegram
 *   Claim GRAM flow, companion coins get network-named Receive only
 *   (EVM/BTC signers PR3-PR6),
 *   exact BTC/ETH/BNB Sell opens the existing external-deposit
 *   reverse flow and Buy/Swap open SOL -> coin; exact GRAM Sell
 *   opens the GRAM -> SOL reverse (signs from own GRAM, 75 cap)
 *   and Buy/Swap open SOL -> GRAM. Copycats and stables stay gated.
 *   No icon-only envelope anywhere.
 * - Stake row is SOL-only and Jito-labelled because current staking
 *   code defaults to JitoSOL (protocol "Jito", mainnet-stake.ts) with
 *   other liquid-staking options inside. No APY is ever invented here.
 * - Stats/Transactions/PnL show only real fields the caller proved;
 *   anything missing is a dash / unavailable, never a sample number.
 *   There is no cost-basis tracking, so PnL is always unavailable.
 * - Practice never opens a mainnet door: every door is practice-only
 *   or gated, and the page is PRACTICE-labelled.
 */
import { USDC_MINT, USDT_MINT, WSOL_MINT } from "@/lib/vela/mainnet-swap";
import { formatUnits, splSendAsset, splSendEligible, splSendGatedReason } from "@/lib/vela/spl-send";
import { BONK_CLAIM_UNIT_CEILING_RAW, BONK_DECIMALS, BONK_MINT, CLAIM_FEE_BPS, PUMP_CLAIM_UNIT_CEILING_RAW, PUMP_DECIMALS, PUMP_MINT } from "@/lib/vela/claim-link";
import { PLATFORM_FEE_BPS } from "@/lib/vela/jupiter";
import { isBnbMarketGatedCoinId, isEthMarketCoinId, otherEcosystemCoin } from "@/lib/vela/other-ecosystem-registry";

export type CoinDetailCoin =
  | {
      kind: "solana";
      mint: string;
      symbol: string;
      name: string;
      /** Proven decimals, or null = viewing only, Swap doors blocked. */
      decimals: number | null;
      icon: string | null;
      priceUsd: number | null;
      change24hPct: number | null;
      /** Feed-reported, exact mint only; null = dash. */
      marketCapUsd?: number | null;
      volume24hUsd?: number | null;
      txns24h?: number | null;
    }
  | {
      kind: "other";
      /** Instaswap target id ("btc.btc") or null when Swap doesn't offer it. */
      targetId: string | null;
      symbol: string;
      name: string;
      networkName: string;
      icon: string | null;
      priceUsd: number | null;
      change24hPct: number | null;
      priceDelayed?: boolean;
      marketCapUsd?: number | null;
      volume24hUsd?: number | null;
      txns24h?: number | null;
    };

export function coinDetailKey(coin: CoinDetailCoin): string {
  return coin.kind === "solana" ? `sol:${coin.mint}` : `other:${coin.targetId ?? `${coin.networkName}:${coin.symbol}`}`;
}

export const isGramCoin = (coin: CoinDetailCoin): boolean =>
  coin.kind === "other" && (coin.targetId === "ton.gram" || coin.targetId === "ton.ton");

export const isSolCoin = (coin: CoinDetailCoin): boolean => coin.kind === "solana" && coin.mint === WSOL_MINT;

/** Exact native ETH identity; a copycat wearing the ETH symbol gets no ETH doors. */
export const isEthCoin = (coin: CoinDetailCoin): boolean => coin.kind === "other" && coin.targetId === "eth.eth";

/** Exact pinned ERC-20 identity (stables + ETH Market 5); any other ERC-20/copycat stays gated. */
export type Erc20CoinDetailAssetId = "eth.usdc" | "eth.usdt" | "eth.link" | "eth.uni" | "eth.pepe" | "eth.aave" | "eth.shib";
export const erc20SendAssetId = (coin: CoinDetailCoin): Erc20CoinDetailAssetId | null =>
  coin.kind === "other" && (coin.targetId === "eth.usdc" || coin.targetId === "eth.usdt" || isEthMarketCoinId(coin.targetId)) ? coin.targetId : null;

/** Exact native BNB identity; a copycat wearing the BNB symbol gets no BNB doors. */
export const isBnbCoin = (coin: CoinDetailCoin): boolean => coin.kind === "other" && coin.targetId === "bsc.bnb";

/** Exact pinned BEP-20 identity (BNB Market 5); any other BEP-20/copycat stays gated. */
export type Bep20CoinDetailId = "bsc.usdc" | "bsc.usdt" | "bsc.aster" | "bsc.cake" | "bsc.twt";
export const bep20SendAssetId = (coin: CoinDetailCoin): Bep20CoinDetailId | null =>
  coin.kind === "other" &&
  (coin.targetId === "bsc.usdc" || coin.targetId === "bsc.usdt" || coin.targetId === "bsc.aster" ||
    coin.targetId === "bsc.cake" || coin.targetId === "bsc.twt")
    ? coin.targetId
    : null;

/** Exact native BTC identity; a copycat wearing the BTC symbol gets no BTC doors. */
export const isBtcCoin = (coin: CoinDetailCoin): boolean => coin.kind === "other" && coin.targetId === "btc.btc";

/**
 * Exact big-native trade route (Joe, 2026-12-31): Sell opens the
 * existing reverse cross-chain flow preselected, Buy/Swap open the
 * forward SOL -> coin flow preselected — the BTC wiring, now for
 * ETH/BNB/GRAM too. Identity is the exact target id only (GRAM
 * rides both ton.gram and ton.ton, the same native coin): a
 * copycat wearing the symbol, and ETH/BSC stables, get no route
 * and stay gated. ETH/BNB/BTC reverse is external deposit
 * (SolPortal signs nothing there); GRAM reverse signs from the
 * user's own GRAM under its 75 GRAM cap.
 */
export type CoinDetailTradeRoute = {
  targetId: "eth.eth" | "bsc.bnb" | "btc.btc" | "ton.gram" | "ton.ton";
  sellDirection: "other_to_sol" | "ton_to_sol";
};
export function coinDetailTradeRoute(coin: CoinDetailCoin): CoinDetailTradeRoute | null {
  if (coin.kind !== "other") return null;
  if (coin.targetId === "eth.eth" || coin.targetId === "bsc.bnb" || coin.targetId === "btc.btc")
    return { targetId: coin.targetId, sellDirection: "other_to_sol" };
  if (coin.targetId === "ton.gram" || coin.targetId === "ton.ton")
    return { targetId: coin.targetId, sellDirection: "ton_to_sol" };
  return null;
}

/** Claim links place SOL, USDC, BONK or PUMP only (claim-link.ts ClaimToken, #609/#614). Exact mint, never symbol. */
export function claimLinkAllowed(coin: CoinDetailCoin): boolean {
  return coin.kind === "solana" && (coin.mint === WSOL_MINT || coin.mint === USDC_MINT || coin.mint === BONK_MINT || coin.mint === PUMP_MINT);
}

export type CoinDetailDoor = { enabled: boolean; /** Why gated, shown in small print; null when enabled. */ reason: string | null };

/** Receive networks the existing ReceivePanel can preselect. */
export type CoinDetailReceiveChain = "sol" | "eth" | "bsc" | "btc" | "ton";

/** What a MOVE door opens. Callers route these to existing flows only. */
export type CoinDetailMoveAction =
  | { kind: "send" }
  /** PR1 registry Solana coin send, exact mint; Practice twin simulated. */
  | { kind: "send-spl"; mint: string }
  /** PR3 native ETH send, exact eth.eth identity; Practice twin simulated. */
  | { kind: "send-eth" }
  /** PR4/ETH Market 5 pinned ERC-20 send, exact registry id; Practice simulated. */
  | { kind: "send-erc20"; assetId: Erc20CoinDetailAssetId }
  /** PR5 native BNB send, exact bsc.bnb identity; Practice twin simulated. */
  | { kind: "send-bnb" }
  /** Pinned BEP-20 send (BNB Market 5), exact registry id; Practice simulated. */
  | { kind: "send-bep20"; assetId: Bep20CoinDetailId }
  /** PR6 native BTC send, exact btc.btc identity; Practice twin simulated. */
  | { kind: "send-btc" }
  /** PR0 gated Send: show-and-explain only, never routed to a flow. */
  | { kind: "send-gated" }
  /** Receive preselects the exact coin, never symbol alone (USDC-on-Ethereum door must not land on "Receive SOL"). */
  | { kind: "receive"; chain: CoinDetailReceiveChain; coinId: string; symbol: string; icon: string | null }
  | { kind: "send-by-link"; token: "SOL" | "USDC" | "BONK" | "PUMP" }
  /** ETH claim link, exact eth.eth identity; Practice twin simulated. */
  | { kind: "send-by-link-eth" }
  /** BNB claim link, exact bsc.bnb identity; Practice twin simulated. BEP-20 gets no claim door in v1. */
  | { kind: "send-by-link-bnb" }
  /** BTC claim link, exact btc.btc identity; Practice twin simulated. Wrapped BTC gets no claim door. */
  | { kind: "send-by-link-btc" }
  | { kind: "send-by-link-gram" }
  /** Web/Practice GRAM plain send, exact ton.gram only. */
  | { kind: "send-gram" };

export type CoinDetailMoveDoor = CoinDetailDoor & {
  id: "send" | "receive" | "send-by-link";
  label: string;
  sublabel: string;
  /** Full spoken label when the visible words need the network/token named. */
  ariaLabel: string;
  action: CoinDetailMoveAction;
};

export type CoinDetailDoors = {
  /** Vault Lever MOVE side, in display order. Absent = not offered for this coin. */
  move: CoinDetailMoveDoor[];
  sell: CoinDetailDoor;
  swap: CoinDetailDoor;
  buy: CoinDetailDoor;
  /** SOL-only Jito stake row; null = row absent entirely. */
  stake: CoinDetailDoor | null;
};

const on = (): CoinDetailDoor => ({ enabled: true, reason: null });
const off = (reason: string): CoinDetailDoor => ({ enabled: false, reason });

/**
 * Exact other-chain identities whose Receive network is proven: the
 * big four plus the pinned registry coins (Ethereum stables + Market 5, BNB Market 5). A feed target outside
 * this set gets no Receive door — an address on the wrong network,
 * or for an unproven token, is worse than no door.
 */
const RECEIVE_CHAIN_BY_TARGET: Record<string, CoinDetailReceiveChain> = {
  "eth.eth": "eth",
  "eth.usdc": "eth",
  "eth.usdt": "eth",
  "eth.link": "eth",
  "eth.uni": "eth",
  "eth.pepe": "eth",
  "eth.aave": "eth",
  "eth.shib": "eth",
  "bsc.bnb": "bsc",
  "bsc.usdc": "bsc",
  "bsc.usdt": "bsc",
  "bsc.aster": "bsc",
  "bsc.cake": "bsc",
  "bsc.twt": "bsc",
  "btc.btc": "btc",
  "ton.gram": "ton",
  "ton.ton": "ton",
};

/** PR0: every coin without a real send signer shows Send gated with its reason (Joe: show-and-explain). */
function gatedSendDoor(coin: CoinDetailCoin, reason: string): CoinDetailMoveDoor {
  const network = coin.kind === "solana" ? "Solana" : coin.networkName;
  return {
    id: "send",
    label: "Send",
    sublabel: "coming · tap why",
    ariaLabel: `Send ${coin.symbol} on ${network} — not built yet, tap for why`,
    action: { kind: "send-gated" },
    ...off(reason),
  };
}

function moveDoors(coin: CoinDetailCoin, practice: boolean): CoinDetailMoveDoor[] {
  if (coin.kind === "solana") {
    const receive: CoinDetailMoveDoor = {
      id: "receive",
      label: "Receive",
      sublabel: "QR + address",
      ariaLabel: `Receive ${coin.symbol} on Solana`,
      action: { kind: "receive", chain: "sol", coinId: coin.mint, symbol: coin.symbol, icon: coin.icon },
      ...on(),
    };
    if (isSolCoin(coin)) {
      return [
        { id: "send", label: "Send", sublabel: "to address", ariaLabel: "Send SOL to address", action: { kind: "send" }, ...on() },
        receive,
        {
          id: "send-by-link",
          label: "Send by link",
          sublabel: "private DM",
          ariaLabel: practice ? "Send practice SOL by link, private DM" : "Send SOL by link, private DM",
          action: { kind: "send-by-link", token: "SOL" },
          ...on(),
        },
      ];
    }
    if (coin.mint === USDC_MINT) {
      // PR1: regular USDC send is real (registry mint, capped);
      // Practice twin simulated. Claim demo still seals practice SOL.
      return [
        { id: "send", label: "Send", sublabel: "to Solana address", ariaLabel: "Send USDC on Solana to a Solana address", action: { kind: "send-spl", mint: coin.mint }, ...on() },
        receive,
        {
          id: "send-by-link",
          label: "Send by link",
          sublabel: practice ? "Practice SOL demo only" : "private DM",
          ariaLabel: "Send USDC by link, private DM",
          action: { kind: "send-by-link", token: "USDC" },
          ...(practice
            ? off("Practice claim demo seals practice SOL only — mainnet Send by link supports USDC.")
            : on()),
        },
      ];
    }
    if (coin.mint === BONK_MINT || coin.mint === PUMP_MINT) {
      // BONK claim links shipped in #609, PUMP in #614; the MOVE
      // door was the missing piece (Joe, 2027-01-02). Practice
      // seals the practice coin simulated; the claim sender pins
      // mint/decimals itself, so the door needs no feed decimals —
      // plain Send still does.
      const token = coin.mint === BONK_MINT ? "BONK" : "PUMP";
      const send: CoinDetailMoveDoor = coin.decimals !== null
        ? { id: "send", label: "Send", sublabel: "to Solana address", ariaLabel: `Send ${token} on Solana to a Solana address`, action: { kind: "send-spl", mint: coin.mint }, ...on() }
        : gatedSendDoor(coin, `Sending ${token} isn't offered yet — its decimals couldn't be proven here, so the cap can't be checked. Receive and Send by link work today.`);
      return [
        send,
        receive,
        {
          id: "send-by-link",
          label: "Send by link",
          sublabel: practice ? "Practice · simulated" : "private DM",
          ariaLabel: practice ? `Send practice ${token} by link, private DM` : `Send ${token} by link, private DM`,
          action: { kind: "send-by-link", token },
          ...on(),
        },
      ];
    }
    if (splSendEligible(coin.mint) && coin.decimals !== null) {
      return [
        { id: "send", label: "Send", sublabel: "to Solana address", ariaLabel: `Send ${coin.symbol} on Solana to a Solana address`, action: { kind: "send-spl", mint: coin.mint }, ...on() },
        receive,
      ];
    }
    return [
      gatedSendDoor(
        coin,
        splSendGatedReason(coin.mint) ??
          `Sending ${coin.symbol} isn't offered yet — Solana coin sending is priced registry coins only in this beta, so the cap can be checked. Receive and Swap work today.`,
      ),
      receive,
    ];
  }
  const chain = coin.targetId ? RECEIVE_CHAIN_BY_TARGET[coin.targetId] : undefined;
  const gram = isGramCoin(coin);
  const erc20Id = erc20SendAssetId(coin);
  const bep20Id = bep20SendAssetId(coin);
  const doors: CoinDetailMoveDoor[] = isEthCoin(coin)
    ? [{
        id: "send", label: "Send", sublabel: practice ? "Practice · simulated" : "to Ethereum address",
        ariaLabel: "Send ETH on Ethereum to an Ethereum address",
        action: { kind: "send-eth" }, ...on(),
      }]
    : erc20Id
      ? [{
          id: "send", label: "Send", sublabel: practice ? "Practice · simulated" : "to Ethereum address",
          ariaLabel: `Send ${coin.symbol} on Ethereum to an Ethereum address`,
          action: { kind: "send-erc20", assetId: erc20Id }, ...on(),
        }]
    : isBnbCoin(coin)
      ? [{
          id: "send", label: "Send", sublabel: practice ? "Practice · simulated" : "to BNB Chain address",
          ariaLabel: "Send BNB on BNB Chain to a BNB Chain address",
          action: { kind: "send-bnb" }, ...on(),
        }]
    : isBtcCoin(coin)
      ? [{
          id: "send", label: "Send", sublabel: practice ? "Practice · simulated" : "to Bitcoin address",
          ariaLabel: "Send BTC on Bitcoin to a Bitcoin address",
          action: { kind: "send-btc" }, ...on(),
        }]
    : bep20Id
      ? [{
          id: "send", label: "Send", sublabel: practice ? "Practice · simulated" : "to BNB Chain address",
          ariaLabel: `Send ${coin.symbol} on BNB Chain to a BNB Chain address`,
          action: { kind: "send-bep20", assetId: bep20Id }, ...on(),
        }]
    : [
    gram
      ? { id: "send", label: "Send", sublabel: "GRAM on TON", ariaLabel: practice ? "Send practice GRAM on TON" : "Send GRAM on TON to a TON address", action: { kind: "send-gram" }, ...on() }
      : gatedSendDoor(
      coin,
      coin.networkName === "Ethereum"
            ? `Sending ${coin.symbol} on Ethereum isn't offered — only pinned coins on Ethereum can be sent in this beta, so the cap can be checked. Receive works today.`
            : coin.networkName === "BNB Chain"
              ? `Sending ${coin.symbol} on BNB Chain isn't offered — only BNB and the pinned USDT, USDC, ASTER, CAKE and TWT contracts can be sent on BNB Chain in this beta, so the cap can be checked. Receive works today.`
            : `Sending ${coin.symbol} on ${coin.networkName} isn't built yet — Receive works today, and sending lands chain by chain with its own proof.`,
    ),
  ];
  if (chain) {
    doors.push({
      id: "receive",
      label: "Receive",
      sublabel: `${coin.networkName} address`,
      ariaLabel: `Receive ${coin.symbol} on ${coin.networkName}`,
      action: { kind: "receive", chain, coinId: coin.targetId ?? `${coin.networkName}:${coin.symbol}`, symbol: coin.symbol, icon: coin.icon },
      ...on(), // Practice opens simulated QR detail with burn warning; mainnet unchanged
    });
  } else {
    doors.push({
      id: "receive",
      label: "Receive",
      sublabel: `${coin.networkName} address`,
      ariaLabel: `Receive ${coin.symbol} on ${coin.networkName}`,
      action: { kind: "receive", chain: "sol", coinId: coin.targetId ?? `${coin.networkName}:${coin.symbol}`, symbol: coin.symbol, icon: coin.icon },
      ...off(`Receive isn't offered for ${coin.symbol} on ${coin.networkName} here yet.`),
    });
  }
  if (isEthCoin(coin)) {
    doors.push({
      id: "send-by-link",
      label: "Send by link",
      sublabel: practice ? "Practice · simulated" : "private DM",
      ariaLabel: practice ? "Send practice ETH by link, private DM" : "Send ETH by link on Ethereum, private DM",
      action: { kind: "send-by-link-eth" },
      ...on(),
    });
  }
  if (isBnbCoin(coin)) {
    doors.push({
      id: "send-by-link",
      label: "Send by link",
      sublabel: practice ? "Practice · simulated" : "private DM",
      ariaLabel: practice ? "Send practice BNB by link, private DM" : "Send BNB by link on BNB Chain, private DM",
      action: { kind: "send-by-link-bnb" },
      ...on(),
    });
  }
  if (isBtcCoin(coin)) {
    doors.push({
      id: "send-by-link",
      label: "Send by link",
      sublabel: practice ? "Practice · simulated" : "private DM",
      ariaLabel: practice ? "Send practice BTC by link, private DM" : "Send BTC by link on Bitcoin, private DM",
      action: { kind: "send-by-link-btc" },
      ...on(),
    });
  }
  if (gram) {
    doors.push({
      id: "send-by-link",
      label: "Send by link",
      sublabel: practice ? "in Telegram · Practice" : "in Telegram",
      ariaLabel: "Send GRAM by link in Telegram",
      action: { kind: "send-by-link-gram" },
      ...on(),
    });
  }
  return doors;
}

/**
 * Which Vault Lever doors open for this exact coin. Practice doors
 * stay inside Practice (simulated send/receive/claim/stake/buy —
 * never Coinbase, never a mainnet quote or address).
 */
export function coinDetailDoors(coin: CoinDetailCoin, practice: boolean): CoinDetailDoors {
  const sol = isSolCoin(coin);
  const stake = sol ? on() : null;
  const move = moveDoors(coin, practice);
  if (coin.kind === "other") {
    if (coinDetailTradeRoute(coin)) {
      // Existing routes only: Sell opens the reverse flow
      // preselected (ETH/BNB/BTC external deposit — SolPortal signs
      // nothing there; GRAM signs from own GRAM under its cap;
      // delivery unproven, stated in those flows), Buy and Swap
      // both open SOL → coin preselected. Practice twins simulated.
      return { move, sell: on(), swap: on(), buy: on(), stake };
    }
    if (isEthMarketCoinId(coin.targetId)) {
      // ETH Market 5: Buy/Sell/Swap open the direct Uniswap V3
      // ETH <-> coin swap in-wallet (Joe, 2027-01-01). The swap
      // for these is ETH for the coin, never SOL. Practice twin
      // simulated; mainnet caps/fee enforced by the signer.
      return { move, sell: on(), swap: on(), buy: on(), stake };
    }
    if (isBnbMarketGatedCoinId(coin.targetId)) {
      // BNB Market 5: Buy/Swap open BNB -> coin and Sell opens
      // coin -> BNB, direct on PancakeSwap (Joe, 2027-01-01, 0.85%
      // separate fee leg). SOL-in stays closed — no SOL door here.
      // Practice twins simulated in the panel, caps removed there.
      return { move, sell: on(), swap: on(), buy: on(), stake };
    }
    return {
      move,
      sell: off(`Selling ${coin.symbol} for SOL isn't wired to this door yet — Swap is the SOL → ${coin.symbol} door today.`),
      swap: coin.targetId ? on() : off(`Swap to other chains doesn't offer ${coin.symbol} yet.`),
      buy: off(`Buying ${coin.symbol} with SOL goes through Swap today — tap Swap (SOL → ${coin.symbol}).`),
      stake,
    };
  }
  const tradeBlocked = coin.decimals === null;
  const blocked = off("Decimals couldn't be proven yet, so Swap is blocked. Viewing only.");
  return {
    move,
    sell: tradeBlocked ? blocked : on(),
    swap: tradeBlocked ? blocked : on(),
    // SOL Buy is the Coinbase door on mainnet (practice buy screen in
    // Practice); any other Solana coin buys through Swap, like Market.
    buy: sol ? on() : tradeBlocked ? blocked : on(),
    stake,
  };
}

/** Vault Lever side memory: local only, keyed by exact coin identity. */
export type CoinDetailLeverSide = "move" | "trade";
export function coinDetailLeverKey(coin: CoinDetailCoin): string {
  return `solportal:coin-detail-lever:${coinDetailKey(coin)}`;
}
/** First visit opens MOVE (the wallet words were the missing ones); junk reads MOVE. */
export function parseCoinDetailLeverSide(value: string | null | undefined): CoinDetailLeverSide {
  return value === "trade" ? "trade" : "move";
}

/**
 * Lever opening side: first visit MOVE, then the remembered side
 * per exact coin. ETH Market 5 TRADE doors are real (Uniswap ETH
 * swap), so a remembered TRADE side opens TRADE there; BNB Market
 * 5 TRADE is gated, so it always opens on MOVE (Joe, 2027-01-01)
 * and never greets the user with three dead doors.
 */
export function coinDetailLeverInitialSide(coin: CoinDetailCoin, stored: string | null | undefined): CoinDetailLeverSide {
  if (coin.kind === "other" && isBnbMarketGatedCoinId(coin.targetId)) return "move";
  return parseCoinDetailLeverSide(stored);
}

/**
 * ETH Market 5 TRADE door words: every door names the ETH swap
 * (never SOL) — Sell for ETH, Swap ETH -> coin, Buy with ETH.
 * Buy wears gold because the route is open. Null for every other
 * coin, whose labels stay route-driven in the component.
 */
export function ethMarketTradeLabels(
  coin: CoinDetailCoin,
  practice = false,
): Record<"sell" | "swap" | "buy", { sublabel: string; ariaLabel: string; gold: boolean }> | null {
  if (coin.kind !== "other" || !isEthMarketCoinId(coin.targetId)) return null;
  const practiceWord = practice ? "practice " : "";
  return {
    sell: { sublabel: "for ETH", ariaLabel: `Sell ${practiceWord}${coin.symbol} for ${practiceWord}ETH on Uniswap`, gold: false },
    swap: { sublabel: `ETH → ${coin.symbol}`, ariaLabel: `Swap ${practiceWord}ETH to ${practiceWord}${coin.symbol} on Uniswap`, gold: false },
    buy: { sublabel: "with ETH", ariaLabel: `Buy ${practiceWord}${coin.symbol} with ${practiceWord}ETH on Uniswap`, gold: true },
  };
}

/**
 * BNB Market 5 TRADE door words: every door names BNB (never SOL);
 * Buy wears gold because the PancakeSwap route is open, Sell/Swap
 * stay plain. Null for every other coin, whose labels stay
 * route-driven in the component.
 */
export function bnbMarketGatedTradeLabels(
  coin: CoinDetailCoin,
): Record<"sell" | "swap" | "buy", { sublabel: string; ariaLabel: string; gold: boolean }> | null {
  if (coin.kind !== "other" || !isBnbMarketGatedCoinId(coin.targetId)) return null;
  return {
    sell: { sublabel: "for BNB", ariaLabel: `Sell ${coin.symbol} for BNB on PancakeSwap`, gold: false },
    swap: { sublabel: `BNB → ${coin.symbol}`, ariaLabel: `Swap BNB to ${coin.symbol} on PancakeSwap`, gold: false },
    buy: { sublabel: "with BNB", ariaLabel: `Buy ${coin.symbol} with BNB on PancakeSwap`, gold: true },
  };
}

/**
 * The ONE Vault Lever footer line, keyed by coin class: ETH five
 * hear the Uniswap ETH line plus the generic lever line once, BNB
 * five only the gated BNB line, every other coin the generic lever
 * line once. The
 * #590/#591 union left both lanes' footer ternaries rendering side
 * by side (both gated lines, or the generic line twice) — this pure
 * rule plus its guard test pin exactly one line per coin class.
 */
export function coinDetailLeverFooter(coin: CoinDetailCoin, side: CoinDetailLeverSide, moveNames: string): string {
  if (coin.kind === "other" && isBnbMarketGatedCoinId(coin.targetId))
    return "Swap with BNB on PancakeSwap, or slide the lever for Send and Receive. This page opens on MOVE.";
  const generic = side === "move"
    ? "Slide the lever or tap TRADE for Sell · Swap · Buy. Each coin remembers your last side."
    : `Slide the lever or tap MOVE ${coin.symbol} for ${moveNames}. Each coin remembers your last side.`;
  if (coin.kind === "other" && isEthMarketCoinId(coin.targetId))
    return `Buy and Sell swap ${coin.symbol} with ETH on Uniswap — never SOL. ${generic}`;
  return generic;
}

/**
 * ETH/BNB Market 5 detail balance from the same Home detection read
 * (useOtherChainBalances tokenAmounts): held amount when read, USD
 * only when priced, Locked/— when locked, dash when unread or
 * no-phrase — a dash is never a fake zero, and a known zero is
 * honest. Practice holds no Market 5 balance model, so it dashes
 * instead of inventing one; Practice doors stay simulated.
 */
function marketDetailBalance(gated: boolean, input: {
  amount: number | null | undefined;
  status: string | null | undefined;
  priceUsd: number | null | undefined;
  practice: boolean;
}): { amount: number | null; usd: number | null; amountText: string | null } {
  if (!gated || input.practice) return { amount: null, usd: null, amountText: null };
  if (input.status === "locked") return { amount: null, usd: null, amountText: "Locked" };
  const amount = typeof input.amount === "number" && Number.isFinite(input.amount) && input.amount >= 0 ? input.amount : null;
  const price = typeof input.priceUsd === "number" && Number.isFinite(input.priceUsd) && input.priceUsd > 0 ? input.priceUsd : null;
  return { amount, usd: amount !== null && price !== null ? amount * price : null, amountText: null };
}

export function ethMarketDetailBalance(input: {
  targetId: string | null | undefined;
  amount: number | null | undefined;
  status: string | null | undefined;
  priceUsd: number | null | undefined;
  practice: boolean;
}): { amount: number | null; usd: number | null; amountText: string | null } {
  return marketDetailBalance(isEthMarketCoinId(input.targetId), input);
}

export function bnbMarketDetailBalance(input: {
  targetId: string | null | undefined;
  amount: number | null | undefined;
  status: string | null | undefined;
  priceUsd: number | null | undefined;
  practice: boolean;
}): { amount: number | null; usd: number | null; amountText: string | null } {
  return marketDetailBalance(isBnbMarketGatedCoinId(input.targetId), input);
}

/**
 * Lever drag snap (Joe: "the lever doesn't move"): the brass grip
 * really slides. A drag past the threshold toward the other chamber
 * snaps there; a short drag springs back to the starting side.
 * Pure so the snap rule is unit-tested without a DOM.
 */
export const LEVER_DRAG_SNAP_PX = 36;
export function leverSideAfterDrag(start: CoinDetailLeverSide, dxPx: number): CoinDetailLeverSide {
  if (!Number.isFinite(dxPx)) return start;
  if (start === "move" && dxPx >= LEVER_DRAG_SNAP_PX) return "trade";
  if (start === "trade" && dxPx <= -LEVER_DRAG_SNAP_PX) return "move";
  return start;
}
/** Grip travel while dragging, clamped so it never leaves the bolt channel. */
export function leverGripOffsetPx(start: CoinDetailLeverSide, dxPx: number, trackWidthPx: number): number {
  if (!Number.isFinite(dxPx) || !Number.isFinite(trackWidthPx) || trackWidthPx <= 0) return 0;
  const travel = Math.max(0, trackWidthPx * 0.76 - 64);
  return start === "move" ? Math.min(travel, Math.max(0, dxPx)) : Math.max(-travel, Math.min(0, dxPx));
}
/** Tap on the bolt track: left half is MOVE, right half is TRADE. */
export function leverSideForTrackTap(xPx: number, trackWidthPx: number): CoinDetailLeverSide | null {
  if (!Number.isFinite(xPx) || !Number.isFinite(trackWidthPx) || trackWidthPx <= 0) return null;
  return xPx < trackWidthPx / 2 ? "move" : "trade";
}

/** Small print under the lever doors. Caps/fees are the live constants' values, passed in. */
export function coinDetailSmallPrint(input: {
  coin: CoinDetailCoin;
  practice: boolean;
  swapCapSol: number;
  xchainCapSol: number;
  claimCapSol: number;
}): string {
  const { coin, practice } = input;
  if (practice) {
    return "PRACTICE — practice funds only, nothing broadcasts. No Coinbase, no mainnet claim link, no real cross-chain swap from here.";
  }
  if (coin.kind === "other") {
    if (isBtcCoin(coin)) {
      return `Send: native BTC from your own bc1q balance, beta cap 0.002 BTC and 1 SOL of value per send including the miner fee, lower wins. Send by link: seal BTC in a DM claim link on Bitcoin, beta cap 0.002 BTC and 0.5 SOL of value, no SolPortal fee, private DM only; it opens after Bitcoin confirms the funding. Sell: BTC → SOL by external deposit — you send BTC from another wallet to a one-time deposit address; SolPortal signs nothing on Bitcoin and delivery is not proven or guaranteed, start small. Buy and Swap: SOL → BTC cross-chain beta via Instaswap, live quote, ${input.xchainCapSol} SOL cap.`;
    }
    const link = isGramCoin(coin)
      ? "Send by link: opens Telegram Claim GRAM — seal GRAM in a link, DM it private, take it back until claimed. "
      : isBnbCoin(coin)
        ? "Send by link: seal BNB in a DM claim link on BNB Chain, beta cap 0.2 BNB and 0.5 SOL of value, 0.5% fee on top kept on take-back, private DM only. "
        : "";
    const send = isEthCoin(coin)
      ? "Send: native ETH from your own balance, beta cap 0.04 ETH and 1 SOL of value per send, lower wins. "
      : erc20SendAssetId(coin)
        ? `Send: ${coin.symbol} on Ethereum from your own balance, beta cap ${(otherEcosystemCoin(coin.targetId)?.unitCap ?? 50).toLocaleString("en-US")} ${coin.symbol} and 1 SOL of value per send including the gas maximum, lower wins. You need ETH for gas. It is a different coin from ${coin.symbol} on Solana. `
        : isBnbCoin(coin)
          ? "Send: native BNB from your own balance, beta cap 0.2 BNB and 1 SOL of value per send, lower wins. "
          : bep20SendAssetId(coin)
            ? (() => {
                const reg = otherEcosystemCoin(coin.targetId);
                const cap = reg?.unitCap ?? 50;
                const identity = reg?.binancePeg
                  ? `It is a Binance-Peg token, a different coin from ${coin.symbol} on Solana or Ethereum. `
                  : `Only the exact pinned ${coin.symbol} contract on BNB Chain counts — same-symbol copycats get nothing. `;
                return `Send: ${coin.symbol} on BNB Chain from your own balance, beta cap ${cap} ${coin.symbol} and 1 SOL of value per send including the gas maximum, lower wins. You need BNB for gas. ${identity}`;
              })()
            : "";
    if (isEthMarketCoinId(coin.targetId)) {
      const cap = (otherEcosystemCoin(coin.targetId)?.unitCap ?? 0).toLocaleString("en-US");
      return `${send}Buy, Sell and Swap trade ${coin.symbol} with ETH directly on Uniswap V3 in this wallet — never SOL. Beta cap: 0.04 ETH and ${cap} ${coin.symbol} and 1 SOL of value per swap including the 0.85% SolPortal fee and gas maximum, lower wins. The fee is charged only if the swap fills; if the price moves past your minimum the swap reverts and no SolPortal fee is charged.`;
    }
    if (isBnbMarketGatedCoinId(coin.targetId)) {
      const cap = otherEcosystemCoin(coin.targetId)?.unitCap ?? 50;
      return `${send}Buy and Swap: BNB → ${coin.symbol} direct on PancakeSwap from your own BNB. Sell: ${coin.symbol} → BNB the same way. Beta cap ${cap.toLocaleString("en-US")} ${coin.symbol} / 0.2 BNB and 1 SOL of value per swap including the 0.85% SolPortal fee and gas maximums, lower wins. Minimum received is set at 1% slippage in the signed bytes.`;
    }
    const route = coinDetailTradeRoute(coin);
    if (route) {
      // Sell never implies sell-from-balance for ETH/BNB: it is the
      // external-deposit reverse, named plainly like BTC. GRAM
      // reverse does sign from own GRAM, so it says cap instead.
      const sell = route.sellDirection === "ton_to_sol"
        ? `Sell: GRAM → SOL cross-chain beta via Instaswap, beta cap 75 GRAM, live quote, delivery not proven or guaranteed, start small. `
        : `Sell: ${coin.symbol} → SOL by external deposit — you send ${coin.symbol} from another wallet to a one-time deposit address; SolPortal signs nothing on ${coin.networkName} and delivery is not proven or guaranteed, start small. `;
      return `${send}${link}${sell}Buy and Swap: SOL → ${coin.symbol} cross-chain beta via Instaswap, live quote, start small, ${input.xchainCapSol} SOL cap — delivery not proven or guaranteed.`;
    }
    return `${send}${link}Swap: SOL → ${coin.symbol} cross-chain beta via Instaswap, live quote, start small, ${input.xchainCapSol} SOL cap — delivery not proven or guaranteed. No fake native Buy/Sell.`;
  }
  if (isSolCoin(coin)) {
    return `Send by link: send SOL by DM claim link, ${input.claimCapSol} SOL beta cap, 0.5% fee on top, private DM only. Swap beta cap ${input.swapCapSol} SOL of value; regular SOL/USDC/USDT swaps typically 0.85% fee. Buy opens Coinbase checkout.`;
  }
  if (coin.mint === BONK_MINT || coin.mint === PUMP_MINT) {
    const token = coin.mint === BONK_MINT ? "BONK" : "PUMP";
    const unit = coin.mint === BONK_MINT
      ? Number(formatUnits(BONK_CLAIM_UNIT_CEILING_RAW, BONK_DECIMALS)).toLocaleString("en-US")
      : Number(formatUnits(PUMP_CLAIM_UNIT_CEILING_RAW, PUMP_DECIMALS)).toLocaleString("en-US");
    return `Send by link: seal ${token} in a DM claim link, beta cap ${unit} ${token} and ${input.claimCapSol} SOL of total debit including the 0.5% fee on top, receiver gets the full amount and needs no SOL, private DM only. Swap in-wallet on Solana, beta cap ${input.swapCapSol} SOL of value; fee shown before you sign.`;
  }
  return `Swap in-wallet on Solana, beta cap ${input.swapCapSol} SOL of value; regular SOL/USDC/USDT swaps typically 0.85% fee. Send by link claim links send SOL, USDC, BONK or PUMP only.`;
}

export type CoinDetailStatId = "market-cap" | "pool-liquidity" | "volume-24h" | "holders" | "transactions-24h";
export type CoinDetailStat = { id: CoinDetailStatId; label: string; value: number | null; kind: "usd" | "count" };

/**
 * Stats grid from real fields only. Solana market cap / volume are
 * Jupiter coin-level for the exact mint (never Token Check's pool
 * cap or the chart pool's volume); liquidity is
 * the one credited/proven pool's, never a summed guess. Solana keeps
 * Holders (Token Check only, value logic unchanged); other-ecosystem
 * coins have no holders feed, so their fourth box is Transactions 24h
 * from the exact target-id feed row. Missing/zero = null = dash.
 */
export function coinDetailStats(input: {
  kind: "solana" | "other";
  marketCapUsd: number | null | undefined;
  poolLiquidityUsd: number | null | undefined;
  volume24hUsd: number | null | undefined;
  holderCount: number | null | undefined;
  txns24h?: number | null | undefined;
}): CoinDetailStat[] {
  const clean = (v: number | null | undefined): number | null =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
  return [
    { id: "market-cap", label: "Market cap", value: clean(input.marketCapUsd), kind: "usd" },
    { id: "pool-liquidity", label: "Pool liquidity", value: clean(input.poolLiquidityUsd), kind: "usd" },
    { id: "volume-24h", label: "Volume 24h", value: clean(input.volume24hUsd), kind: "usd" },
    input.kind === "other"
      ? { id: "transactions-24h", label: "Transactions 24h", value: clean(input.txns24h), kind: "count" }
      : { id: "holders", label: "Holders", value: clean(input.holderCount), kind: "count" },
  ];
}

export type CoinDetailStatExplain = { title: string; meaning: string; source: string; dash: string };

const isGramCoinTarget = (targetId: string | null): boolean => targetId === "ton.gram" || targetId === "ton.ton";
const BIG_NATIVE_TARGETS = new Set(["btc.btc", "eth.eth", "bsc.bnb", "ton.gram", "ton.ton"]);
const WRAPPED_NAME: Record<string, string> = {
  "btc.btc": "WBTC on Ethereum (custodied BTC wrapper)",
  "eth.eth": "WETH on Ethereum (wrapped ETH)",
  "bsc.bnb": "WBNB on BNB Chain (wrapped BNB)",
  "ton.gram": "GRAM on TON",
  "ton.ton": "GRAM on TON",
};

/**
 * Plain-words explain sheet for a tapped stat box (Joe 2027-01-02:
 * shorter — value, 1-2 line meaning, one source line, short dash
 * line; no freshness is claimed because no stat payload carries a
 * real updated-at). Sources are
 * named exactly as the feed proves them — big natives' market cap is
 * CoinGecko's true global cap (never the wrapped token's), volume /
 * liquidity / transactions are GeckoTerminal's for the pinned
 * identity's one proven pool; Solana market cap/volume are Jupiter
 * coin-level for the exact mint, liquidity rides the one credited
 * chart pool, and holders come from Token Check.
 */
export function coinDetailStatExplain(
  id: CoinDetailStatId,
  coin: {
    kind: "solana" | "other";
    symbol: string;
    networkName: string;
    targetId: string | null;
    poolName: string | null;
    poolAddress: string | null;
  },
): CoinDetailStatExplain {
  const pool = coin.poolName ? `the ${coin.poolName} pool` : "one proven pool";
  const poolAddr = coin.poolAddress ? ` Pool address: ${coin.poolAddress}.` : "";
  const bigNative = coin.kind === "other" && coin.targetId !== null && BIG_NATIVE_TARGETS.has(coin.targetId);
  const ethMarket = coin.kind === "other" && isEthMarketCoinId(coin.targetId);
  const bnbMarket = coin.kind === "other" && isBnbMarketGatedCoinId(coin.targetId);
  const bnbPeg = coin.targetId === "bsc.usdt" || coin.targetId === "bsc.usdc";
  const wrapped = coin.targetId ? WRAPPED_NAME[coin.targetId] : undefined;
  switch (id) {
    case "market-cap":
      return {
        title: "Market cap",
        meaning: `What all ${coin.symbol} in circulation is worth at today's price. Not money you can take out.`,
        source: bigNative
          ? isGramCoinTarget(coin.targetId)
            ? `Source: CoinGecko global market cap for ${coin.symbol}.`
            : `Source: CoinGecko global market cap for ${coin.symbol} — never the wrapped token's smaller cap.`
          : coin.kind === "solana"
            ? "Source: Jupiter coin-level market cap for this exact mint. Never a same-symbol coin or one pool's cap."
            : ethMarket
              ? `Source: CoinGecko coin-level cap for ${coin.symbol}, checked against the exact pinned contract (GeckoTerminal exact-contract cap if CoinGecko can't answer). Never one pool or a same-symbol coin.`
            : bnbMarket
              ? bnbPeg
                ? `Source: CoinGecko coin-level cap for ${coin.symbol}, checked against the exact pinned contract. Never the Binance-Peg token's own cap.`
                : `Source: CoinGecko coin-level cap for ${coin.symbol}, checked against the exact pinned contract (GeckoTerminal exact-contract cap if CoinGecko can't answer). Never one pool or a same-symbol coin.`
              : `Source: Market feed row for the exact pinned ${coin.symbol} contract on ${coin.networkName}.`,
        dash: "Dash = couldn't read it right now. Never zero.",
      };
    case "pool-liquidity":
      return {
        title: "Pool liquidity",
        meaning: `Money sitting in ${pool} for trading — one pool only, not a promise you can sell at the shown price.`,
        source:
          coin.kind === "solana"
            ? `Source: reported for the one credited GeckoTerminal chart pool for this exact mint.${poolAddr}`
            : isGramCoinTarget(coin.targetId)
              ? `Source: GeckoTerminal reserve for ${pool} — pinned DeDust GRAM/USDT pool.${poolAddr}`
              : `Source: GeckoTerminal reserve for ${pool}${wrapped ? `, top pool for ${wrapped}` : ` for the exact pinned ${coin.symbol} contract`}.${poolAddr}`,
        dash: "Dash = pool couldn't be read or failed our spoof check. Never zero.",
      };
    case "volume-24h":
      return {
        title: "Volume 24h",
        meaning: `${coin.symbol} traded on decentralized exchanges in 24 hours. More usually means easier trading.`,
        source: bigNative
          ? isGramCoinTarget(coin.targetId)
            ? `Source: GeckoTerminal volume in ${pool} — pinned DeDust GRAM/USDT pool, one pool's DEX volume.${poolAddr}`
            : `Source: GeckoTerminal DEX volume for ${wrapped ?? coin.symbol} — not every exchange in the world.`
          : coin.kind === "solana"
            ? "Source: Jupiter coin-level buy plus sell volume for this exact mint, past 24 hours. Not one pool's volume."
            : ethMarket
              ? `Source: GeckoTerminal DEX volume for the exact pinned ${coin.symbol} contract on Ethereum.`
            : bnbMarket
              ? `Source: GeckoTerminal DEX volume for the exact pinned ${coin.symbol} contract on BNB Chain.`
              : `Source: Market feed row for the exact pinned ${coin.symbol} contract on ${coin.networkName}.`,
        dash: "Dash = couldn't read it right now. Never zero trades.",
      };
    case "transactions-24h":
      return {
        title: "Transactions 24h",
        meaning: `Buys plus sells in ${pool} in 24 hours — that one pool, not every ${coin.networkName} transfer.`,
        source: isGramCoinTarget(coin.targetId)
          ? `Source: GeckoTerminal buy/sell counts for ${pool} — pinned DeDust GRAM/USDT pool.${poolAddr}`
          : `Source: GeckoTerminal buy/sell counts for ${pool}${wrapped ? `, top pool for ${wrapped}` : ""}.${poolAddr}`,
        dash: "Dash = couldn't read it right now. Never zero.",
      };
    case "holders":
      return {
        title: "Holders",
        meaning: `Wallets holding ${coin.symbol}. One person can own many wallets.`,
        source: "Source: Token Check for this exact mint.",
        dash: "Dash = couldn't read it right now. Never zero holders.",
      };
  }
}

export type CoinDetailTxns = {
  buys: number | null;
  sells: number | null;
  buyUsd: number | null;
  sellUsd: number | null;
  /** Total only (feed txns24h) when no buy/sell split was proved. */
  total24h: number | null;
  /** True when buys/sells are a fetched sample, not a census. */
  sample: boolean;
};

const cleanCount = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

/**
 * Transactions pressure from real fields only: a Token Check pool
 * trade sample (labelled sample), else one pool's reported 24h
 * buys/sells, else the feed's total count with no invented split.
 */
export function coinDetailTxns(input: {
  sample: { buys: number; sells: number; buyUsd: number; sellUsd: number } | null | undefined;
  poolBuys24h: number | null | undefined;
  poolSells24h: number | null | undefined;
  feedTxns24h: number | null | undefined;
}): CoinDetailTxns {
  const s = input.sample;
  if (s && cleanCount(s.buys) !== null && cleanCount(s.sells) !== null) {
    return {
      buys: s.buys,
      sells: s.sells,
      buyUsd: cleanCount(s.buyUsd),
      sellUsd: cleanCount(s.sellUsd),
      total24h: null,
      sample: true,
    };
  }
  const buys = cleanCount(input.poolBuys24h);
  const sells = cleanCount(input.poolSells24h);
  if (buys !== null || sells !== null) {
    return { buys, sells, buyUsd: null, sellUsd: null, total24h: null, sample: false };
  }
  return { buys: null, sells: null, buyUsd: null, sellUsd: null, total24h: cleanCount(input.feedTxns24h), sample: false };
}

/** Bar split 0..1 for buys vs sells; null when either side is unproved (no bar drawn). */
export function txnBarSplit(buys: number | null, sells: number | null): number | null {
  if (buys === null || sells === null) return null;
  const total = buys + sells;
  if (!Number.isFinite(total) || total <= 0) return null;
  return buys / total;
}

/** About line: only facts this app already states elsewhere; ecosystem coins get none. */
export function coinDetailAbout(coin: CoinDetailCoin): string | null {
  if (isSolCoin(coin)) return "Solana is a high-performance Layer 1 blockchain built for fast, low-cost apps.";
  if (coin.kind === "other") {
    if (coin.symbol === "BTC") return "Bitcoin is the first cryptocurrency, secured by proof of work.";
    if (coin.symbol === "ETH") return "Ether is the native coin of Ethereum, a smart-contract blockchain.";
    if (coin.symbol === "BNB") return "BNB is the native coin of BNB Chain.";
    if (coin.symbol === "GRAM") return "GRAM is the native coin of the TON blockchain. In SolPortal, GRAM lives in Telegram.";
  }
  return null;
}

/**
 * Lower-detail safety line (Joe, 2027-01-02): Token Check reads Solana
 * mints only, so off Solana the dead card is replaced by the one
 * safety fact that applies to this exact coin. Solana coins return
 * null — their working Token Check door stays. Identity is the exact
 * target id, never the symbol: a copycat wearing BNB gets the
 * contract line, not the native line.
 */
export type CoinDetailSafetyLine = { kind: "native" | "contract"; text: string };
export function coinDetailSafetyLine(coin: CoinDetailCoin): CoinDetailSafetyLine | null {
  if (coin.kind === "solana") return null;
  if (isEthCoin(coin) || isBnbCoin(coin) || isBtcCoin(coin) || isGramCoin(coin)) {
    return {
      kind: "native",
      text: `Native coin — no contract to copy. Before sending, network must read ${coin.networkName}.`,
    };
  }
  if (erc20SendAssetId(coin) || bep20SendAssetId(coin)) {
    return {
      kind: "contract",
      text: `Token on ${coin.networkName} — only the exact pinned ${coin.symbol} contract counts. Before sending, check the contract address matches and network must read ${coin.networkName}; a same-symbol copycat is a different coin.`,
    };
  }
  return {
    kind: "contract",
    text: `Token on ${coin.networkName} — check the contract address matches before sending; a same-symbol copycat is a different coin, and network must read ${coin.networkName}.`,
  };
}

/**
 * Caps ledger (Designer 4 rows + Designer 5 stamp seals, Joe
 * 2027-01-02): every number derives per exact coin class from the
 * existing cap/fee constants the signers enforce (eth-send /
 * btc-send / bnb-swap / claim-link / jupiter / registry unitCap /
 * SPL registry ceiling) or the live SOL caps passed in like
 * coinDetailSmallPrint. Nothing here changes a cap, fee or signer;
 * a class with no real door gets no row, and Practice promises no
 * mainnet cap.
 */
/**
 * Native cap/fee mirrors for display only. The signer modules
 * (eth-send / btc-send / bnb-swap) live in the keystore chunk and
 * must never load at startup, so this light lib cannot import their
 * constants — the same reason coinDetailSmallPrint states these
 * values. coin-detail-lower.test.ts imports the signer constants
 * and pins every mirror below to them, so drift fails the suite.
 */
export const LOWER_ETH_SEND_CAP = "0.04"; // ETH_SEND_CAP_WEI
export const LOWER_BNB_SEND_CAP = "0.2"; // BNB_SEND_CAP_WEI
export const LOWER_BTC_SEND_CAP = "0.002"; // BTC_SEND_CAP_SATS
export const LOWER_NATIVE_VALUE_CAP_SOL = 1; // ETH/BNB/BTC_VALUE_CAP_SOL
export const LOWER_CLAIM_VALUE_CAP_SOL = 0.5; // ETH/BNB/BTC_CLAIM_VALUE_CAP_SOL
export const LOWER_CLAIM_FEE_BPS = 50; // ETH/BNB_CLAIM_FEE_BPS
export const LOWER_SWAP_FEE_BPS = 85; // ETH_SWAP_FEE_BPS / BNB_SWAP_FEE_BPS
export const LOWER_GRAM_CLAIM_CAP_GRAM = 10; // TON_CLAIM_CAP_GRAM, placed per link incl. fee reserve
export const LOWER_GRAM_CLAIM_FEE_BPS = 50; // TON_CLAIM_FEE_BPS

export type CoinDetailCapsRow = {
  id: string;
  label: string;
  sub: string;
  value: string;
  subValue: string;
  sealTop: string;
  sealBottom: string;
};
const pct = (bps: number): string => `${bps / 100}%`;
const num = (v: number): string => v.toLocaleString("en-US");

export function coinDetailCapsLedger(input: {
  coin: CoinDetailCoin;
  practice: boolean;
  swapCapSol: number;
  xchainCapSol: number;
  claimCapSol: number;
  sendCapSol: number;
  gramSendCap: number;
}): CoinDetailCapsRow[] {
  const { coin, practice } = input;
  if (practice) {
    return [{
      id: "practice", label: "Practice", sub: "simulated doors only",
      value: "no real money", subValue: "caps apply on mainnet",
      sealTop: "NO REAL", sealBottom: "MONEY",
    }];
  }
  if (coin.kind === "solana") {
    // Ledger rows are door claims (Security Reviewer, PR #603):
    // Send/Swap rows only when decimals are proven, exactly like
    // coinDetailDoors gates the lever. Claim-link door stays open
    // for SOL/USDC/BONK/PUMP regardless, so its row stays.
    const decimalsProven = coin.decimals !== null;
    const rows: CoinDetailCapsRow[] = [];
    if (isSolCoin(coin) && decimalsProven) {
      rows.push({
        id: "send", label: "Send", sub: "Solana address",
        value: `up to ${num(input.sendCapSol)} SOL`, subValue: "beta cap per send",
        sealTop: "CAP", sealBottom: `${num(input.sendCapSol)} SOL`,
      });
    } else if (decimalsProven) {
      const asset = splSendAsset(coin.mint);
      if (asset) {
        const ceiling = num(Number(formatUnits(asset.unitCeiling, asset.decimals)));
        rows.push({
          id: "send", label: "Send", sub: "Solana address",
          value: `up to ${ceiling} ${coin.symbol}`, subValue: `≤ ${num(input.sendCapSol)} SOL value · lower wins`,
          sealTop: "CAP", sealBottom: `${ceiling} ${coin.symbol}`,
        });
      }
    }
    if (claimLinkAllowed(coin)) {
      // BONK/PUMP carry their unit ceiling beside the value cap,
      // like the native claim rows; SOL/USDC bind on value alone.
      const value = coin.mint === BONK_MINT
        ? `≤ ${num(Number(formatUnits(BONK_CLAIM_UNIT_CEILING_RAW, BONK_DECIMALS)))} BONK · ≤ ${num(input.claimCapSol)} SOL value`
        : coin.mint === PUMP_MINT
          ? `≤ ${num(Number(formatUnits(PUMP_CLAIM_UNIT_CEILING_RAW, PUMP_DECIMALS)))} PUMP · ≤ ${num(input.claimCapSol)} SOL value`
          : `≤ ${num(input.claimCapSol)} SOL value`;
      rows.push({
        id: "claim", label: "Claim link", sub: "private DM only",
        value, subValue: `${pct(CLAIM_FEE_BPS)} fee on top · receiver gets full`,
        sealTop: "FEE", sealBottom: pct(CLAIM_FEE_BPS),
      });
    }
    if (decimalsProven) {
      // The typically-0.85% wording belongs to regular SOL/USDC/USDT
      // swaps only; every other mint hears the fee is shown first.
      const regular = coin.mint === WSOL_MINT || coin.mint === USDC_MINT || coin.mint === USDT_MINT;
      rows.push({
        id: "swap", label: "Swap", sub: "in-wallet on Solana",
        value: `≤ ${num(input.swapCapSol)} SOL value`,
        subValue: regular ? `typically ${pct(PLATFORM_FEE_BPS)} fee` : "fee shown before you sign",
        sealTop: "FEE", sealBottom: regular ? pct(PLATFORM_FEE_BPS) : "SHOWN",
      });
    }
    return rows;
  }
  if (isEthCoin(coin) || isBnbCoin(coin)) {
    const eth = isEthCoin(coin);
    const unit = eth ? LOWER_ETH_SEND_CAP : LOWER_BNB_SEND_CAP;
    const valueCap = LOWER_NATIVE_VALUE_CAP_SOL;
    const claimValueCap = LOWER_CLAIM_VALUE_CAP_SOL;
    const claimFee = LOWER_CLAIM_FEE_BPS;
    return [
      {
        id: "send", label: "Send", sub: `${coin.networkName} address`,
        value: `up to ${unit} ${coin.symbol}`, subValue: `≤ ${num(valueCap)} SOL · lower wins`,
        sealTop: "CAP", sealBottom: `${unit} ${coin.symbol}`,
      },
      {
        id: "claim", label: "Claim link", sub: "private DM only",
        value: `≤ ${unit} ${coin.symbol} · ≤ ${num(claimValueCap)} SOL value`,
        subValue: `${pct(claimFee)} fee on top · receiver gets full`,
        sealTop: "FEE", sealBottom: pct(claimFee),
      },
      {
        id: "sell", label: "Sell", sub: `${coin.symbol} → SOL · external`,
        value: "quote + cap first", subValue: "shown before send",
        sealTop: "QUOTE", sealBottom: "FIRST",
      },
      {
        id: "swap", label: "Buy / Swap", sub: `SOL → ${coin.symbol} · cross-chain`,
        value: `≤ ${num(input.xchainCapSol)} SOL`, subValue: "live quote · start small",
        sealTop: "QUOTE", sealBottom: "FIRST",
      },
    ];
  }
  if (isBtcCoin(coin)) {
    const unit = LOWER_BTC_SEND_CAP;
    return [
      {
        id: "send", label: "Send", sub: "Bitcoin address",
        value: `up to ${unit} BTC`, subValue: `≤ ${num(LOWER_NATIVE_VALUE_CAP_SOL)} SOL incl. miner fee · lower wins`,
        sealTop: "CAP", sealBottom: `${unit} BTC`,
      },
      {
        id: "claim", label: "Claim link", sub: "private DM only",
        value: `≤ ${unit} BTC · ≤ ${num(LOWER_CLAIM_VALUE_CAP_SOL)} SOL value`,
        subValue: "no SolPortal fee · receiver gets full",
        sealTop: "NO", sealBottom: "FEE",
      },
      {
        id: "sell", label: "Sell", sub: "BTC → SOL · external",
        value: "quote + cap first", subValue: "shown before send",
        sealTop: "QUOTE", sealBottom: "FIRST",
      },
      {
        id: "swap", label: "Buy / Swap", sub: "SOL → BTC · cross-chain",
        value: `≤ ${num(input.xchainCapSol)} SOL`, subValue: "live quote · start small",
        sealTop: "QUOTE", sealBottom: "FIRST",
      },
    ];
  }
  if (isGramCoin(coin)) {
    return [
      {
        id: "send", label: "Send", sub: "TON address",
        value: `up to ${num(input.gramSendCap)} GRAM`, subValue: "beta cap per send",
        sealTop: "CAP", sealBottom: `${num(input.gramSendCap)} GRAM`,
      },
      {
        id: "claim", label: "Claim link", sub: "in Telegram · private DM",
        value: `≤ ${num(LOWER_GRAM_CLAIM_CAP_GRAM)} GRAM per link`,
        subValue: `${pct(LOWER_GRAM_CLAIM_FEE_BPS)} fee on top · take back until claimed`,
        sealTop: "FEE", sealBottom: pct(LOWER_GRAM_CLAIM_FEE_BPS),
      },
      {
        id: "sell", label: "Sell", sub: "GRAM → SOL · quote first",
        value: `≤ ${num(input.gramSendCap)} GRAM`, subValue: "delivery not guaranteed",
        sealTop: "QUOTE", sealBottom: "FIRST",
      },
      {
        id: "swap", label: "Buy / Swap", sub: "SOL → GRAM · cross-chain",
        value: `≤ ${num(input.xchainCapSol)} SOL`, subValue: "live quote · start small",
        sealTop: "QUOTE", sealBottom: "FIRST",
      },
    ];
  }
  const erc20 = erc20SendAssetId(coin);
  const bep20 = bep20SendAssetId(coin);
  if (erc20 || bep20) {
    const reg = otherEcosystemCoin(coin.targetId);
    // No invented fallback cap: an unpinned registry row gets no
    // ledger rows at all (erc20/bep20 ids are pinned, so reg exists).
    if (!reg) return [];
    const unitCap = reg.unitCap;
    const gasCoin = erc20 ? "ETH" : "BNB";
    const rows: CoinDetailCapsRow[] = [{
      id: "send", label: "Send", sub: `${coin.networkName} · ${gasCoin} for gas`,
      value: `up to ${num(unitCap)} ${coin.symbol}`,
      subValue: `≤ ${num(LOWER_NATIVE_VALUE_CAP_SOL)} SOL incl. gas · lower wins`,
      sealTop: "CAP", sealBottom: `${num(unitCap)} ${coin.symbol}`,
    }];
    if (isEthMarketCoinId(coin.targetId)) {
      rows.push({
        id: "swap", label: "Buy / Sell", sub: `${coin.symbol} ↔ ETH · Uniswap`,
        value: `≤ ${num(unitCap)} ${coin.symbol} · ≤ ${LOWER_ETH_SEND_CAP} ETH`,
        subValue: `≤ ${num(LOWER_NATIVE_VALUE_CAP_SOL)} SOL value · ${pct(LOWER_SWAP_FEE_BPS)} fee only if it fills`,
        sealTop: "FEE", sealBottom: pct(LOWER_SWAP_FEE_BPS),
      });
    } else if (isBnbMarketGatedCoinId(coin.targetId)) {
      rows.push({
        id: "swap", label: "Buy / Sell", sub: `${coin.symbol} ↔ BNB · PancakeSwap`,
        value: `≤ ${num(unitCap)} ${coin.symbol} · ≤ ${LOWER_BNB_SEND_CAP} BNB`,
        subValue: `≤ ${num(LOWER_NATIVE_VALUE_CAP_SOL)} SOL incl. ${pct(LOWER_SWAP_FEE_BPS)} fee · lower wins`,
        sealTop: "FEE", sealBottom: pct(LOWER_SWAP_FEE_BPS),
      });
    } else {
      rows.push({
        id: "swap", label: "Swap", sub: `SOL → ${coin.symbol} · cross-chain`,
        value: `≤ ${num(input.xchainCapSol)} SOL`, subValue: "live quote · start small",
        sealTop: "QUOTE", sealBottom: "FIRST",
      });
    }
    return rows;
  }
  // Fallback other coin: the Swap door opens only when Swap offers
  // this exact target (coinDetailDoors). A targetId-null copycat or
  // unoffered coin gets no ledger rows — never a promised swap.
  if (!coin.targetId) return [];
  return [{
    id: "swap", label: "Swap", sub: `SOL → ${coin.symbol} · cross-chain`,
    value: `≤ ${num(input.xchainCapSol)} SOL`, subValue: "live quote · start small",
    sealTop: "QUOTE", sealBottom: "FIRST",
  }];
}

/**
 * WHAT YOU CAN DO row tap (Joe 2027-01-02): a caps-ledger row opens
 * the SAME door the Vault Lever already opens for that row — Send /
 * Claim link reuse the exact MOVE door action, Sell / Swap reuse the
 * TRADE handlers — and only while that lever door is enabled, so
 * gated, copycat and decimals-null rows stay absent or display-only
 * with no chevron. No new money path: caps, fees and signers live in
 * the doors themselves, untouched. The Practice row never maps to a
 * door (it promises no mainnet cap and implies no earning).
 */
export type CoinDetailCapsRowDoor =
  | { kind: "move"; action: CoinDetailMoveAction; ariaLabel: string }
  | { kind: "sell" | "swap"; ariaLabel: string };

export function coinDetailCapsRowDoor(
  row: Pick<CoinDetailCapsRow, "id" | "label" | "sub">,
  coin: CoinDetailCoin,
  practice: boolean,
): CoinDetailCapsRowDoor | null {
  if (practice) return null;
  const doors = coinDetailDoors(coin, practice);
  const ariaLabel = `${row.label} ${coin.symbol} — ${row.sub}`;
  if (row.id === "send" || row.id === "claim") {
    const door = doors.move.find((d) => d.id === (row.id === "send" ? "send" : "send-by-link"));
    return door?.enabled ? { kind: "move", action: door.action, ariaLabel } : null;
  }
  if (row.id === "sell") return doors.sell.enabled ? { kind: "sell", ariaLabel } : null;
  if (row.id === "swap") return doors.swap.enabled ? { kind: "swap", ariaLabel } : null;
  return null;
}
