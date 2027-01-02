// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { privateImageSrc } from "@/lib/vela/private-image";
import { useEffect, useMemo, useState } from "react";
import { BadgeCheck, ExternalLink } from "lucide-react";
import { formatWhen } from "@/lib/vela/format";
import type { PickerToken } from "@/lib/vela/token-picker";
import { useVela } from "@/lib/vela/store";
import { useTokenSearch } from "@/lib/vela/use-token-search";
import { useNews } from "@/lib/vela/use-news";
import { hostOf } from "@/lib/vela/explore-search";
import { ALL_NETWORK, DEFAULT_MARKET_NETWORK, PINNED_NETWORKS } from "@/lib/vela/market-networks";
import { safeHttpUrl } from "@/lib/vela/open-url";
import type { Headline } from "@/lib/vela/social";
import { TokenMark } from "@/components/vela/ui";
import { MarketBoard } from "@/components/vela/market-board";
import { WatchStar } from "@/components/vela/watch-star";
import { marketMintQuery } from "@/lib/vela/market-search";
import { useWalletNetwork } from "@/lib/vela/network";
import { useMainnetHoldings } from "@/lib/vela/use-mainnet-holdings";
import { marketBalanceStatus, marketBalanceTone } from "@/lib/vela/market-balance-status";
import { solMarketBalanceForWallet, type SolMarketBalance, type SolMarketCoin } from "@/lib/telegram/market";
import { duplicateMintLabel, duplicateSolanaTickers, marketPriceText } from "@/lib/vela/market-display";
import { marketCreditedDoorAllowed, marketDoorAfterGate, marketDoorBuyPlan, marketDoorSellPlan, marketDoorToken, marketDoorTradeToken, type MarketDoorToken, type MarketDoorTradeToken } from "@/lib/vela/market-coin-door";
import { provenCoinSheetBalances, type CoinSheetHoldings } from "@/lib/vela/solana-coin-sheet";
import { useTokenMeta } from "@/lib/vela/use-token-meta";
import { CoinDetail } from "@/components/vela/coin-detail";
import { bnbMarketDetailBalance, coinDetailTradeRoute, ethMarketDetailBalance, type CoinDetailCoin, type CoinDetailMoveAction } from "@/lib/vela/coin-detail";
import { isBnbMarketGatedCoinId, isEthMarketCoinId, otherEcosystemCoin, otherEcosystemDisplayName } from "@/lib/vela/other-ecosystem-registry";
import { useOtherChainBalances } from "@/lib/vela/use-other-chain-balances";
import { openGramClaimEnvelope } from "@/lib/telegram/gram-claim-link";
import { xchainDestinationForCoin, type MarketCoin } from "@/lib/vela/market-coins";
import { practiceChartAllowed, practiceCoinSheetBalances } from "@/lib/vela/practice-pitch";
import { tokenByMint } from "@/lib/vela/tokens";
import { WSOL_MINT } from "@/lib/vela/mainnet-swap";

export function MarketView() {
  const [network, setNetwork] = useState(DEFAULT_MARKET_NETWORK);
  const [query, setQuery] = useState("");
  const net = useWalletNetwork();
  const watching = useVela((state) => state.watchAddress) !== null;
  const practiceWallet = useVela((state) => Boolean(state.wallet));
  const practiceHoldings = useVela((state) => state.holdings);
  const openSwap = useVela((state) => state.openSwap);
  const openXchain = useVela((state) => state.openXchain);
  const openPracticeXchain = useVela((state) => state.openPracticeXchain);
  const setMore = useVela((state) => state.setMore);
  const setSheet = useVela((state) => state.setSheet);
  const openMainnetAction = useVela((state) => state.openMainnetAction);
  const openMainnetEthSwap = useVela((state) => state.openMainnetEthSwap);
  const openClaimLinks = useVela((state) => state.openClaimLinks);
  const [door, setDoor] = useState<MarketDoorToken | null>(null);
  const [otherDoor, setOtherDoor] = useState<MarketCoin | null>(null);
  // One gate for both doors: ready mainnet web, not watching, locked
  // included — or Practice, where the same read-only credited sheet shows
  // practice balances and Buy/Sell prefill a practice swap. Watching and
  // every other row keep today's tap.
  const practice = net.ready && practiceChartAllowed({ telegram: false, network: net.network, hasPracticeWallet: practiceWallet, watching });
  const credited = marketCreditedDoorAllowed({ ready: net.ready, network: net.network, watching }) || (net.ready && practice);
  const setToast = useVela((state) => state.setToast);
  // Gate loss clears state, not just the render: no sheet reopens without a tap.
  useEffect(() => {
    setDoor((current) => marketDoorAfterGate(current, credited));
    if (!credited) setOtherDoor(null);
  }, [credited]);
  // The one holdings read behind every balance line on this screen — board
  // tabs, watchlist, local search and remote search alike. Unlocked mainnet
  // only, once per mount, no polling and never a read per row; locked,
  // sandbox and watched wallets read nothing (the resolver says what shows).
  const holdings = useMainnetHoldings(net.ready && net.network === "mainnet" && net.unlocked && !watching ? net.mainnetAddress : null);
  // ETH/BNB Market 5 detail balance rides the same Home detection read
  // (useOtherChainBalances), enabled only while one of those detail
  // pages is open on mainnet — never a read per board row, never in
  // Practice or watch mode.
  const ethMarketDoor = otherDoor && isEthMarketCoinId(otherDoor.xchainTarget) ? otherDoor : null;
  const bnbMarketDoor = otherDoor && isBnbMarketGatedCoinId(otherDoor.xchainTarget) ? otherDoor : null;
  const otherBalances = useOtherChainBalances(
    net.mainnetAddress ?? "",
    0,
    Boolean((ethMarketDoor || bnbMarketDoor) && net.ready && net.network === "mainnet" && !watching),
  );
  const solBalance = (coin: SolMarketCoin) =>
    solMarketBalanceForWallet(coin, { ready: net.ready, walletNetwork: net.network, address: net.mainnetAddress, watching, unlocked: net.unlocked, holdings });
  const solana = network === ALL_NETWORK || network === "sol";
  // A pasted mint gets only the explicit Check this mint tap in the board —
  // no remote search, quote or trade runs for it automatically.
  const balanceStatus = marketBalanceStatus({ ready: net.ready, walletNetwork: net.network, address: net.mainnetAddress, watching, unlocked: net.unlocked, solanaInView: solana, holdings });
  const remote = solana && query.trim() && !marketMintQuery(query, network);
  return (
    <div className="bg-[#0E0E10] pt-4 pb-8">
      <MarketBoard
        network={network}
        onNetwork={setNetwork}
        query={query}
        onQuery={setQuery}
        balanceFor={(coin) => solBalance(coin)}
        balanceStatus={balanceStatus}
        practice={practice}
        onRetryBalances={() => void holdings.refresh()}
        onOpenSolanaCoin={
          credited
            ? (coin) => {
                const token = marketDoorToken({ network: coin.network, address: coin.address, symbol: coin.symbol, name: coin.name, decimals: coin.decimals, priceUsd: coin.priceUsd, image: coin.image, change24hPct: coin.change24hPct, marketCapUsd: coin.marketCapUsd, volume24hUsd: coin.volume24hUsd, txns24h: coin.txns24h });
                // Board proved the exact mint; decimals may still be
                // unproven (viewing opens, Swap gates inside). A
                // blank-symbol row gets plain words, never silence.
                if (token) { setToast(null); setDoor(token); }
                else setToast("This coin has no symbol in the feed, so its sheet can't open. Check its mint instead.");
              }
            : undefined
        }
        onOpenOtherCoin={
          credited
            ? (coin) => {
                setToast(null);
                setOtherDoor(coin);
              }
            : undefined
        }
      />
      {remote ? (
        <div className="px-3 sm:px-5">
          <MarketSearchResults
            query={query}
            balanceFor={(token) => solBalance({ network: "sol", address: token.mint, symbol: token.symbol })}
            onOpenCredited={credited ? setDoor : undefined}
          />
        </div>
      ) : null}
      <NewsTicker />
      {door && credited ? (
        <MarketCoinDoor
          key={door.mint}
          token={door}
          unlocked={net.unlocked}
          address={net.mainnetAddress}
          holdings={holdings}
          practice={practice}
          practiceHoldings={practiceHoldings}
          // Exit returns to this same Market screen (Joe, 2027-01-02):
          // closing only the overlay keeps the tab, network, query and
          // scroll exactly as they were — never a cancel-to-Home here.
          onClose={() => { setToast(null); setDoor(null); }}
          onBuy={(trade) => {
            setToast(null);
            setDoor(null);
            openSwap(marketDoorBuyPlan(trade));
          }}
          onSell={(trade) => {
            setToast(null);
            setDoor(null);
            openSwap(marketDoorSellPlan(trade));
          }}
          onMove={(action) => {
            setToast(null);
            setDoor(null);
            if (practice) {
              if (action.kind === "send") setSheet({ kind: "send" });
              else if (action.kind === "send-spl") setSheet({ kind: "send", mint: action.mint });
              else if (action.kind === "send-gram") setSheet({ kind: "send", mint: "ton.gram" });
            else if (action.kind === "send-eth") setSheet({ kind: "send", mint: "eth.native" });
            else if (action.kind === "send-erc20" || action.kind === "send-bep20") setSheet({ kind: "send", mint: action.assetId });
            else if (action.kind === "send-bnb") setSheet({ kind: "send", mint: "bnb.native" });
            else if (action.kind === "send-btc") setSheet({ kind: "send", mint: "btc.native" });
              else if (action.kind === "receive") setSheet({ kind: "receive", coinId: action.coinId });
              else if (action.kind === "send-by-link") openClaimLinks(action.token);
              else if (action.kind === "send-by-link-eth") openClaimLinks("ETH");
            else if (action.kind === "send-by-link-bnb") openClaimLinks("BNB");
            else if (action.kind === "send-by-link-btc") openClaimLinks("BTC");
              return;
            }
            if (action.kind === "send") openMainnetAction("send");
            else if (action.kind === "send-spl") openMainnetAction("send", undefined, action.mint);
            else if (action.kind === "send-gram") openMainnetAction("send", undefined, "ton.gram");
            else if (action.kind === "send-eth") openMainnetAction("send", undefined, "eth.native");
            else if (action.kind === "send-erc20" || action.kind === "send-bep20") openMainnetAction("send", undefined, action.assetId);
            else if (action.kind === "send-bnb") openMainnetAction("send", undefined, "bnb.native");
            else if (action.kind === "send-btc") openMainnetAction("send", undefined, "btc.native");
            else if (action.kind === "receive") openMainnetAction("receive", action.chain, undefined, { id: action.coinId, symbol: action.symbol, icon: action.icon });
            else if (action.kind === "send-by-link") openClaimLinks(action.token);
            else if (action.kind === "send-by-link-eth") openClaimLinks("ETH");
            else if (action.kind === "send-by-link-bnb") openClaimLinks("BNB");
            else if (action.kind === "send-by-link-btc") openClaimLinks("BTC");
          }}
          onBuySol={() => {
            setToast(null);
            setDoor(null);
            setMore("buy");
          }}
          onStake={() => {
            setToast(null);
            setDoor(null);
            setMore("stake");
          }}
        />
      ) : null}
      {otherDoor && credited ? (
        <CoinDetail
          key={otherDoor.id}
          eyebrow="ECOSYSTEM"
          practice={practice}
          coin={otherCoinDetail(otherDoor)}
          balance={
            ethMarketDoor
              ? ethMarketDetailBalance({
                  targetId: ethMarketDoor.xchainTarget,
                  amount: isEthMarketCoinId(ethMarketDoor.xchainTarget) ? otherBalances.tokenAmounts[ethMarketDoor.xchainTarget] : null,
                  status: otherBalances.status,
                  priceUsd: ethMarketDoor.priceUsd,
                  practice,
                })
              : bnbMarketDoor
                ? bnbMarketDetailBalance({
                    targetId: bnbMarketDoor.xchainTarget,
                    amount: isBnbMarketGatedCoinId(bnbMarketDoor.xchainTarget) ? otherBalances.tokenAmounts[bnbMarketDoor.xchainTarget] : null,
                    status: otherBalances.status,
                    priceUsd: bnbMarketDoor.priceUsd,
                    practice,
                  })
                : { amount: null, usd: null }
          }
          onClose={() => { setToast(null); setOtherDoor(null); }}
          onMove={(action) => {
            if (action.kind === "send-by-link-gram") { openGramClaimEnvelope({ practice, toast: setToast }); return; }
            if (action.kind === "send-gram") {
              setToast(null); setOtherDoor(null);
              if (practice) setSheet({ kind: "send", mint: "ton.gram" });
              else openMainnetAction("send", undefined, "ton.gram");
              return;
            }
            if (action.kind === "send-by-link-eth") {
              setToast(null); setOtherDoor(null);
              openClaimLinks("ETH");
              return;
            }
            if (action.kind === "send-by-link-bnb") {
              setToast(null); setOtherDoor(null);
              openClaimLinks("BNB");
              return;
            }
            if (action.kind === "send-by-link-btc") {
              setToast(null); setOtherDoor(null);
              openClaimLinks("BTC");
              return;
            }
            setToast(null);
            setOtherDoor(null);
            if (practice) {
              if (action.kind === "send-erc20" || action.kind === "send-bep20") setSheet({ kind: "send", mint: action.assetId });
              else if (action.kind === "send-eth") setSheet({ kind: "send", mint: "eth.native" });
              else if (action.kind === "send-bnb") setSheet({ kind: "send", mint: "bnb.native" });
              else if (action.kind === "send-btc") setSheet({ kind: "send", mint: "btc.native" });
              else if (action.kind === "receive") setSheet({ kind: "receive", coinId: action.coinId });
              return;
            }
            if (action.kind === "send-erc20" || action.kind === "send-bep20") openMainnetAction("send", undefined, action.assetId);
            else if (action.kind === "send-eth") openMainnetAction("send", undefined, "eth.native");
            else if (action.kind === "send-bnb") openMainnetAction("send", undefined, "bnb.native");
            else if (action.kind === "send-btc") openMainnetAction("send", undefined, "btc.native");
            else if (action.kind === "receive") openMainnetAction("receive", action.chain, undefined, { id: action.coinId, symbol: action.symbol, icon: action.icon });
          }}
          onSell={() => {
            // ETH Market 5: direct Uniswap ETH swap, never SOL/xchain.
            if (isEthMarketCoinId(otherDoor.xchainTarget)) {
              setToast(null);
              setOtherDoor(null);
              if (practice) setSheet({ kind: "eth-swap", assetId: otherDoor.xchainTarget, direction: "sell" });
              else openMainnetEthSwap(otherDoor.xchainTarget, "sell");
              return;
            }
            // BNB Market 5 Sell: coin -> BNB direct on PancakeSwap (Practice simulated).
            if (isBnbMarketGatedCoinId(otherDoor.xchainTarget)) {
              setToast(null);
              setOtherDoor(null);
              setSheet({ kind: "bnb-swap", assetId: otherDoor.xchainTarget, direction: "coin-to-bnb", practice });
              return;
            }
            // Exact big-native Sell only: reverse preselected (Practice simulated).
            const dest = xchainDestinationForCoin(otherDoor);
            const route = coinDetailTradeRoute(otherCoinDetail(otherDoor));
            if (!dest || !route || dest.id !== route.targetId) return;
            setToast(null);
            setOtherDoor(null);
            if (practice) openPracticeXchain(dest, true);
            else openXchain(dest, null, route.sellDirection);
          }}
          onBuy={() => {
            // ETH Market 5: direct Uniswap ETH swap, never SOL/xchain.
            if (isEthMarketCoinId(otherDoor.xchainTarget)) {
              setToast(null);
              setOtherDoor(null);
              if (practice) setSheet({ kind: "eth-swap", assetId: otherDoor.xchainTarget, direction: "buy" });
              else openMainnetEthSwap(otherDoor.xchainTarget, "buy");
              return;
            }
            // BNB Market 5 Buy: BNB -> coin direct on PancakeSwap (Practice simulated).
            if (isBnbMarketGatedCoinId(otherDoor.xchainTarget)) {
              setToast(null);
              setOtherDoor(null);
              setSheet({ kind: "bnb-swap", assetId: otherDoor.xchainTarget, direction: "bnb-to-coin", practice });
              return;
            }
            // Exact big-native Buy with SOL only: same SOL -> coin route as Swap.
            const dest = xchainDestinationForCoin(otherDoor);
            const route = coinDetailTradeRoute(otherCoinDetail(otherDoor));
            if (!dest || !route || dest.id !== route.targetId) return;
            setToast(null);
            setOtherDoor(null);
            if (practice) openPracticeXchain(dest);
            else openXchain(dest);
          }}
          onStake={() => {}}
          onSwap={() => {
            // ETH Market 5: direct Uniswap ETH swap, never SOL/xchain.
            if (isEthMarketCoinId(otherDoor.xchainTarget)) {
              setToast(null);
              setOtherDoor(null);
              if (practice) setSheet({ kind: "eth-swap", assetId: otherDoor.xchainTarget, direction: "buy" });
              else openMainnetEthSwap(otherDoor.xchainTarget, "buy");
              return;
            }
            // BNB Market 5 Swap: BNB -> coin direct on PancakeSwap (Practice simulated).
            if (isBnbMarketGatedCoinId(otherDoor.xchainTarget)) {
              setToast(null);
              setOtherDoor(null);
              setSheet({ kind: "bnb-swap", assetId: otherDoor.xchainTarget, direction: "bnb-to-coin", practice });
              return;
            }
            const dest = xchainDestinationForCoin(otherDoor);
            if (!dest) return;
            setToast(null);
            setOtherDoor(null);
            if (practice) openPracticeXchain(dest);
            else openXchain(dest);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * The credited sheet while it is open, and only then: Token Check and
 * Jupiter metadata for the exact mint, balances from the screen's one
 * existing holdings read (never a second read). Unverified until
 * Jupiter's metadata for that mint says otherwise — the feed's symbol or
 * verified flag alone never settles it. Keyed by mint in the parent, so
 * a previous coin's check or chart can never wear this coin's name.
 */
function MarketCoinDoor({
  token,
  unlocked,
  address,
  holdings,
  practice,
  practiceHoldings,
  onClose,
  onBuy,
  onSell,
  onMove,
  onBuySol,
  onStake,
}: {
  token: MarketDoorToken;
  unlocked: boolean;
  address: string | null;
  holdings: CoinSheetHoldings;
  practice: boolean;
  practiceHoldings: Record<string, number>;
  onClose: () => void;
  onBuy: (trade: MarketDoorTradeToken) => void;
  onSell: (trade: MarketDoorTradeToken) => void;
  onMove: (action: CoinDetailMoveAction) => void;
  onBuySol: () => void;
  onStake: () => void;
}) {
  const meta = useTokenMeta([token.mint]);
  // Decimals proof: the feed's valid value, or existing verified metadata
  // for this exact mint. Until one proves, the page views and Swap is
  // blocked honestly — never a guessed default, never buyable unproven.
  const metaToken = meta[token.mint];
  const trade = marketDoorTradeToken(token, metaToken ? { mint: metaToken.mint, decimals: metaToken.decimals } : null);
  const balances = practice
    ? practiceCoinSheetBalances({
        mint: token.mint,
        solMint: WSOL_MINT,
        holdings: practiceHoldings,
        symbolForMint: (mint) => tokenByMint(mint)?.symbol ?? null,
      })
    : provenCoinSheetBalances({ mint: token.mint, mainnet: true, unlocked, address, holdings });
  const sol = token.mint === WSOL_MINT;
  return (
    <CoinDetail
      eyebrow="ECOSYSTEM"
      practice={practice}
      unverified={meta[token.mint]?.verified !== true}
      coin={{
        kind: "solana",
        mint: token.mint,
        symbol: token.symbol,
        name: token.name,
        decimals: trade?.decimals ?? null,
        icon: meta[token.mint]?.icon ?? token.image ?? null,
        priceUsd: token.priceUsd,
        change24hPct: token.change24hPct ?? null,
        marketCapUsd: token.marketCapUsd ?? null,
        volume24hUsd: token.volume24hUsd ?? null,
        txns24h: token.txns24h ?? null,
      }}
      balance={{ amount: balances.coin, usd: null }}
      onClose={onClose}
      onMove={onMove}
      onSell={() => { if (trade) onSell(trade); }}
      onSwap={() => { if (trade) onBuy(trade); }}
      onBuy={() => { if (sol) onBuySol(); else if (trade) onBuy(trade); }}
      onStake={onStake}
    />
  );
}

/** Other-chain ECOSYSTEM row as a coin detail page: feed stats only, Swap is the door. */
function otherCoinDetail(coin: MarketCoin): CoinDetailCoin {
  // BNB Market 5 wear the pinned local logo + short display name even
  // from a stale watch row; network is named separately below.
  const pinned = isBnbMarketGatedCoinId(coin.xchainTarget) ? otherEcosystemCoin(coin.xchainTarget) : null;
  return {
    kind: "other",
    // Exact target id (incl. ETH/BNB Market 5 gated coins, which have no swap destination).
    targetId: coin.xchainTarget ?? null,
    symbol: coin.symbol,
    name: pinned ? otherEcosystemDisplayName(pinned) : coin.name,
    networkName: PINNED_NETWORKS.find((n) => n.id === coin.network)?.name ?? coin.network,
    icon: pinned ? pinned.icon : coin.image,
    priceUsd: coin.priceUsd,
    priceDelayed: coin.priceDelayed,
    change24hPct: coin.change24hPct,
    marketCapUsd: coin.marketCapUsd,
    volume24hUsd: coin.volume24hUsd,
    txns24h: coin.txns24h,
  };
}

// ---------- Search ----------

const SEARCH_PREVIEW = 6;

/** Existing debounced Solana token search, shown under the locally filtered list. Same endpoint and budget as before. */
function MarketSearchResults({ query, balanceFor, onOpenCredited }: { query: string; balanceFor: (token: PickerToken) => SolMarketBalance | null; onOpenCredited?: (token: MarketDoorToken) => void }) {
  const [showAll, setShowAll] = useState(false);
  const { results, searching, error } = useTokenSearch(query);
  const setSheet = useVela((state) => state.setSheet);
  const setToast = useVela((state) => state.setToast);
  const q = query.trim();
  useEffect(() => setShowAll(false), [q]);
  const open = (token: PickerToken) => {
    // Mainnet web: the same credited sheet as a board row, exact mint
    // only. An unproven mint or decimals keeps today's asset sheet below.
    if (onOpenCredited) {
      const door = marketDoorToken({ network: "sol", address: token.mint, symbol: token.symbol, name: token.name, decimals: token.decimals, priceUsd: token.priceUsd, image: token.icon });
      if (door) {
        setToast(null);
        onOpenCredited(door);
        return;
      }
    }
    // The same one holdings read as the row: exact digits, or unknown —
    // never the old hardcoded 0. No balance line (sandbox, watch) keeps
    // the legacy amount exactly as before.
    const balance = balanceFor(token);
    setSheet({
      kind: "asset",
      amount: balance?.amountText ? Number(balance.amountText) : 0,
      amountText: balance ? balance.amountText : undefined,
      token: {
        symbol: balance?.symbol ?? token.symbol,
        name: token.name,
        mint: token.mint,
        decimals: token.decimals,
        priceUsd: token.priceUsd,
        image: token.icon,
      },
    });
  };
  const rows = showAll ? results : results.slice(0, SEARCH_PREVIEW);
  const duplicateTickers = useMemo(() => duplicateSolanaTickers(rows.map((token) => ({ symbol: token.symbol, network: "sol", address: token.mint }))), [rows]);
  return (
    <div className="mt-3">
      <p className="font-mono text-[10px] font-semibold tracking-widest text-[#e0b86a] uppercase">More on Solana</p>
      {q ? (
        <div className="mt-2" aria-live="polite">
          {searching && !results.length ? (
            <ul className="divide-y divide-[#e0b86a]/12 overflow-hidden rounded-[22px] border border-[#e0b86a]/30 bg-[linear-gradient(180deg,#1c1710,#100e0a)]" aria-label="Searching">
              {[0, 1, 2].map((key) => (
                <li key={key} className="flex items-center gap-3 px-4 py-3">
                  <span className="size-10 shrink-0 animate-pulse rounded-full bg-surface-2" />
                  <span className="h-4 flex-1 animate-pulse rounded bg-surface-2" />
                </li>
              ))}
            </ul>
          ) : error && !results.length ? (
            <p className="rounded-[22px] border border-[#e0b86a]/30 bg-[linear-gradient(180deg,#1c1710,#100e0a)] px-4 py-5 text-center text-sm text-muted">Search is unavailable right now. Try again in a moment.</p>
          ) : !results.length ? (
            <p className="rounded-[22px] border border-[#e0b86a]/30 bg-[linear-gradient(180deg,#1c1710,#100e0a)] px-4 py-5 text-center text-sm text-muted">No tokens match "{q}".</p>
          ) : (
            <>
              <ul className={`divide-y divide-[#e0b86a]/12 overflow-hidden rounded-[22px] border border-[#e0b86a]/30 bg-[linear-gradient(180deg,#1c1710,#100e0a)] ${searching ? "opacity-60" : ""}`} aria-label="Search results">
                {rows.map((token) => (
                  <SearchRow key={token.mint} token={token} mintLabel={duplicateMintLabel({ symbol: token.symbol, network: "sol", address: token.mint }, duplicateTickers)} balance={balanceFor(token)} onOpen={() => open(token)} />
                ))}
              </ul>
              {results.length > SEARCH_PREVIEW ? (
                <button type="button" className="mt-1 min-h-11 w-full text-sm font-semibold text-[#e0b86a]" onClick={() => setShowAll((value) => !value)}>
                  {showAll ? "Show less" : `Show ${results.length - SEARCH_PREVIEW} more`}
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function SearchRow({ token, mintLabel, balance, onOpen }: { token: PickerToken; mintLabel: string | null; balance: SolMarketBalance | null; onOpen: () => void }) {
  return (
    <li className="flex items-center">
      <button type="button" className="flex min-h-[78px] min-w-0 flex-1 items-center gap-2.5 py-2 pr-1 pl-3 text-left transition-colors duration-150 active:bg-[#e0b86a]/6" onClick={onOpen}>
        <span className="grid size-11 shrink-0 place-items-center rounded-full border border-[#8a6a33]/75 bg-[radial-gradient(circle_at_35%_30%,#2c2112,#14100a_74%)] shadow-[inset_0_1px_0_rgba(240,205,132,0.3)]">
          <TokenMark symbol={token.symbol} src={token.icon} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1">
            <span className="truncate font-medium">{token.symbol}</span>
            {token.verified ? <BadgeCheck className="size-3.5 shrink-0 text-accent" aria-label="Verified" /> : null}
          </span>
          <span className="flex min-w-0 items-baseline gap-1.5 text-xs text-muted">
            <span className="min-w-0 truncate">{token.name}</span>
            {mintLabel ? <span className="shrink-0 font-mono text-[10px] text-[#d8c49a]">{mintLabel}</span> : null}
          </span>
          {balance ? (
            <span className={`block text-xs tabular-nums [overflow-wrap:anywhere] ${marketBalanceTone(balance)}`}>
              {balance.amountText ?? "—"}
            </span>
          ) : null}
        </span>
        <span className="w-20 shrink-0 truncate text-right text-sm tabular-nums sm:w-24">{marketPriceText(token.priceUsd)}</span>
      </button>
      <WatchStar size="md" item={{ mint: token.mint, symbol: token.symbol, name: token.name, decimals: token.decimals, image: token.icon }} />
    </li>
  );
}

// ---------- News ticker ----------

/** Seconds each headline card takes to scroll past: slow enough to read (~30 px/s). */
const NEWS_SECONDS_PER_CARD = 9;

/** Slow-scrolling Solana headline cards with pictures (same /api/news feed as Explore). Hidden until headlines load. */
function NewsTicker() {
  const { news } = useNews();
  const [open, setOpen] = useState<Headline | null>(null);
  const headlines = (news?.headlines ?? []).slice(0, 12);
  if (!headlines.length) return null;
  const cards = (copy: number) =>
    headlines.map((item) => (
      <button
        key={`${copy}-${item.url}`}
        type="button"
        tabIndex={copy === 0 ? 0 : -1}
        aria-hidden={copy === 0 ? undefined : true}
        onClick={() => setOpen(item)}
        className="mr-3 flex h-[80px] w-[272px] shrink-0 items-center gap-3 rounded-[18px] border border-[#e0b86a]/28 bg-[linear-gradient(180deg,#1c1710,#100e0a)] p-2 text-left shadow-[inset_0_1px_0_rgba(240,205,132,0.14)] transition-colors duration-150 active:border-[#e0b86a]/55"
      >
        <NewsPicture item={item} className="size-[60px] rounded-lg" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-[13px] leading-snug font-semibold text-pretty">{item.title}</span>
          <span className="mt-1 block truncate text-[11px] text-muted">
            {item.source}
            {item.publishedAt ? ` · ${formatWhen(item.publishedAt)}` : ""}
          </span>
        </span>
      </button>
    ));
  return (
    <section className="mt-4" aria-label="Solana news">
      <p className="px-3 font-mono text-[10px] font-bold tracking-[0.22em] text-[#e0b86a] uppercase sm:px-5">Solana news</p>
      {/* Inset on the viewport, not the track: padding inside the track made the
          -50% loop land half the padding short, so the seam jumped. The scroll
          also holds a few seconds first, so the newest card is seen whole
          instead of already clipped at the left edge (Joe, 2026-12-16). */}
      <div className="ticker-viewport mt-2 overflow-x-auto pl-3 [scrollbar-width:none] sm:pl-5 [&::-webkit-scrollbar]:hidden">
        <div
          className="ticker-track flex w-max"
          style={{ animationDuration: `${headlines.length * NEWS_SECONDS_PER_CARD}s`, animationDelay: "3s" }}
        >
          {cards(0)}
          {cards(1)}
        </div>
      </div>
      {open ? <ArticleSheet item={open} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

/** Article image from the feed, else the source's favicon. */
function NewsPicture({ item, className }: { item: Headline; className: string }) {
  const host = hostOf(item.url);
  const favicon = host ? `https://www.google.com/s2/favicons?domain=${host}&sz=128` : null;
  const candidates = [item.image ?? null, favicon].map(privateImageSrc).filter((src): src is string => Boolean(src));
  const [attempt, setAttempt] = useState(0);
  const src = candidates[attempt];
  return (
    <span className={`grid shrink-0 place-items-center overflow-hidden border border-line bg-surface-2 ${className}`}>
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          className={src === privateImageSrc(favicon) ? "size-8 rounded-md" : "size-full object-cover"}
          onError={() => setAttempt((value) => value + 1)}
        />
      ) : null}
    </span>
  );
}

/**
 * In-app article preview: picture, headline and the feed's own summary. News sites block being shown
 * inside other apps, so "Read full article" opens the browser straight away instead of a blocked frame.
 */
function ArticleSheet({ item, onClose }: { item: Headline; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/60" role="dialog" aria-modal="true" aria-label={item.title} onClick={onClose}>
      <div
        className="max-h-[85dvh] w-full overflow-y-auto rounded-t-[24px] border-t border-line bg-bg px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line" aria-hidden />
        {privateImageSrc(item.image) ? <img src={privateImageSrc(item.image)!} referrerPolicy="no-referrer" alt="" className="aspect-video w-full rounded-card border border-line object-cover" /> : null}
        <p className="mt-4 text-xs text-muted">
          {item.source}
          {item.publishedAt ? ` · ${formatWhen(item.publishedAt)}` : ""}
        </p>
        <h2 className="mt-1 text-xl leading-snug font-semibold text-balance">{item.title}</h2>
        {item.summary ? <p className="mt-3 text-[15px] leading-relaxed text-pretty text-muted">{item.summary}</p> : null}
        {/* Feed URLs come from third parties: only http(s) links are rendered (audit L3). */}
        {safeHttpUrl(item.url) ? (
          <a
            href={safeHttpUrl(item.url)!}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-control bg-[#e0b86a] font-semibold text-black"
          >
            Read full article <ExternalLink className="size-4" aria-hidden />
          </a>
        ) : null}
        <button type="button" onClick={onClose} className="mt-2 h-11 w-full text-sm text-muted">
          Close
        </button>
      </div>
    </div>
  );
}
