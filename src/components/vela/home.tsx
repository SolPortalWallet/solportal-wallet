// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { privateImageSrc } from "@/lib/vela/private-image";
import { Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, BadgeCheck, CreditCard, Search, X } from "lucide-react";
import { isSolanaAddress } from "@/lib/vela/address";
import { formatAmt, formatChangePct, formatUsd, shortAddr } from "@/lib/vela/format";
import { formatTokenPrice } from "@/lib/vela/explore-search";
import type { FungibleHolding, NftHolding, WatchedWallet } from "@/lib/vela/helius-parse";
import { useVela } from "@/lib/vela/store";
import { holdingValueUsd, isDeadCoin } from "@/lib/vela/incinerator";
import { customTokenLookup, holdingsUsd, tokenLookup, walletTokens } from "@/lib/vela/tokens";
import { useMarket } from "@/lib/vela/use-market";
import { liveRowPriceUsd, practiceBalanceDisplay, practicePriceStamp } from "@/lib/vela/practice-balance";
import { engravedGhostButton, engravedSerifTitle, HairlineLabel, medallionRing, SectionLabel, TokenMark } from "@/components/vela/ui";
import { PortfolioChart } from "@/components/vela/portfolio-chart";
import { BalanceCard } from "@/components/vela/balance-card";
import type { PortfolioRange } from "@/lib/vela/portfolio-history";
import { describeChange, usePortfolioHistory } from "@/lib/vela/use-portfolio-history";
import { IncineratorCard } from "@/components/vela/incinerator-card";
import { HomeBanners } from "@/components/vela/explore-banners";
import { MainnetHome } from "@/components/vela/mainnet-home";
import { CardNetworkBadge, NetworkPill } from "@/components/vela/mainnet-ui";
import { homeScreen, useWalletNetwork, type WalletNetworkState } from "@/lib/vela/network";
import { PlaygroundPrompt } from "@/components/vela/playground-prompt";
import { hasAnyMainnetWallet } from "@/lib/vela/mainnet-wallets";
import { lazyWithReload } from "@/lib/vela/chunk-reload";
import { useTelegramMode } from "@/lib/telegram/mode";
import { practiceChainHomeRows, practiceChainUsd } from "@/lib/vela/xchain-practice";
import { isEthMarketCoinId, OTHER_ECOSYSTEM_COINS } from "@/lib/vela/other-ecosystem-registry";
import { PORTAL_BTC_MINT, PORTAL_ETH_MINT } from "@/lib/vela/mainnet-portfolio";
import { useHomeOtherChainPrices } from "@/lib/vela/use-live";
import { useStakeMarket } from "@/lib/vela/use-stake";
import { mergeHomeSearchResults, parseHomeTop30Coins, shouldSearchHomeTokens, shouldShowHomeSearch, type HomeSearchCoin } from "@/lib/vela/home-token-search";
import { useTokenSearch } from "@/lib/vela/use-token-search";
import { CoinDetail } from "@/components/vela/coin-detail";
import { bep20SendAssetId, coinDetailTradeRoute, type CoinDetailCoin } from "@/lib/vela/coin-detail";
import { heldAssetsBoxVisible } from "@/lib/vela/home-search-collapse";
import { openGramClaimEnvelope } from "@/lib/telegram/gram-claim-link";
import { marketDoorBuyPlan, marketDoorSellPlan } from "@/lib/vela/market-coin-door";
import { WSOL_MINT } from "@/lib/vela/mainnet-swap";
import { XCHAIN_CHAINS } from "@/lib/vela/xchain-targets";

/** Wrapped-mint price legs for the Practice big-four rows (ETH/BTC); BNB/GRAM ride the native leg. */
const PRACTICE_CHAIN_PRICE_MINTS = [PORTAL_ETH_MINT, PORTAL_BTC_MINT, ...OTHER_ECOSYSTEM_COINS.flatMap((coin) => (coin.priceMint ? [coin.priceMint] : []))];

// Loaded on demand: the TON Home reads the wallet's phrase-derived addresses, which live in the keystore
// chunk that must stay out of the startup graph (scripts/key-bundle.test.mjs).
const TonHome = lazyWithReload(() => import("@/components/vela/ton-home"));
// Practice claim banner + Solomon art load on demand, out of the startup graph.
const PracticeClaimBanner = lazyWithReload(() =>
  import("@/components/vela/practice-claim").then((m) => ({ default: m.PracticeClaimBanner })),
);

export function HomeView() {
  const watchAddress = useVela((state) => state.watchAddress);
  const wallet = useVela((state) => state.wallet);
  const net = useWalletNetwork();
  const telegram = useTelegramMode();
  // One pure rule (homeScreen): Telegram is the TON Home or blank, never a watched, Solana or demo
  // Home; the web keeps its old order, blank included, so sandbox balances never flash while the
  // Mainnet Wallet is still being read on this device.
  const screen = homeScreen({
    telegram,
    mainnetAddress: Boolean(net.mainnetAddress),
    watching: Boolean(watchAddress),
    network: net.network,
    ready: net.ready,
    vaultHint: !net.ready ? hasMainnetVault() : false,
    sandboxWallet: Boolean(wallet),
  });
  if (screen === "ton")
    return (
      <Suspense fallback={<div className="px-5 pt-5 pb-6" />}>
        <TonHome />
      </Suspense>
    );
  if (screen === "blank") return <div className="px-5 pt-5 pb-6" />;
  if (screen === "watch" && watchAddress) return <WatchedHome address={watchAddress} />;
  if (screen === "mainnet") return <MainnetHome net={net} />;
  if (screen === "playground-empty") return <PlaygroundEmptyHome net={net} />;
  return <SandboxHome net={net} />;
}

/** Playground picked with the pill, but this device only has a Mainnet Wallet: offer to make one. */
function PlaygroundEmptyHome({ net }: { net: WalletNetworkState }) {
  return (
    <div className="px-5 pt-5 pb-6">
      <div className="mb-3 flex items-center justify-between gap-2">
        <SectionLabel>Playground</SectionLabel>
        {net.showPill ? <NetworkPill network={net.network} onChange={net.setNetwork} /> : null}
      </div>
      <PlaygroundPrompt
        title="No Playground wallet yet"
        detail="The Playground uses simulated funds so you can practice sends, swaps and staking. Nothing broadcasts, and it's separate from your Mainnet Wallet."
        mainnet={Boolean(net.vault)}
      />
      <HomeBanners />
    </div>
  );
}

function hasMainnetVault(): boolean {
  try {
    return hasAnyMainnetWallet(localStorage);
  } catch {
    return false;
  }
}

/**
 * Home in the Playground (Demo): the same layout as the Mainnet Home (balance card in USD with the
 * chart, SOL line, quick actions, banners, asset list where a tap opens Swap, Incinerator) but every
 * balance is practice funds and nothing broadcasts. The card carries a DEMO badge, never MAINNET.
 */
function SandboxHome({ net }: { net: WalletNetworkState }) {
  const wallet = useVela((state) => state.wallet);
  const holdings = useVela((state) => state.holdings);
  const nativeStakes = useVela((state) => state.nativeStakes);
  const stakeMarket = useStakeMarket();
  const practiceChainHoldings = useVela((state) => state.practiceChainHoldings);
  const openPracticeXchain = useVela((state) => state.openPracticeXchain);
  const setSheet = useVela((state) => state.setSheet);
  const setMore = useVela((state) => state.setMore);
  const openClaimLinks = useVela((state) => state.openClaimLinks);
  const openSwap = useVela((state) => state.openSwap);
  const setToast = useVela((state) => state.setToast);
  const restoreSandbox = useVela((state) => state.restoreSandbox);
  const customTokens = useVela((state) => state.customTokens);
  const refreshCustomPrices = useVela((state) => state.refreshCustomPrices);
  const market = useMarket();
  // Big four are always listed, priced and graphed (Joe 2026-12-22): the same budgeted
  // price source as mainnet Home. Prices are real; balances stay practice-only.
  const { mintQuotes, nativeQuotes, bscTokenQuotes } = useHomeOtherChainPrices(PRACTICE_CHAIN_PRICE_MINTS);
  const chainQuoteOf = (targetId: string) =>
    targetId === "eth.eth"
      ? (mintQuotes[PORTAL_ETH_MINT]?.priceUsd != null ? mintQuotes[PORTAL_ETH_MINT] : nativeQuotes.eth)
      : targetId === "btc.btc"
        ? (mintQuotes[PORTAL_BTC_MINT]?.priceUsd != null ? mintQuotes[PORTAL_BTC_MINT] : nativeQuotes.btc)
        : targetId === "bsc.bnb"
          ? nativeQuotes.bnb
          : targetId === "ton.gram" || targetId === "ton.ton"
            ? nativeQuotes.gram
            : (() => { const coin = OTHER_ECOSYSTEM_COINS.find((c) => c.id === targetId); return coin ? (coin.priceMint ? mintQuotes[coin.priceMint] : bscTokenQuotes[coin.id as keyof typeof bscTokenQuotes]) : undefined; })();
  const chainLivePrices = Object.fromEntries(
    ["eth.eth", "bsc.bnb", "btc.btc", "ton.gram", ...OTHER_ECOSYSTEM_COINS.map((coin) => coin.id)].map((id) => {
      const quote = chainQuoteOf(id);
      // A bounded-delayed price displays labelled; it never totals as live.
      return [id, quote && "delayed" in quote && quote.delayed ? null : (quote?.priceUsd ?? null)];
    }),
  );
  useEffect(() => {
    void refreshCustomPrices();
    const timer = window.setInterval(() => void refreshCustomPrices(), 60_000);
    return () => window.clearInterval(timer);
  }, [refreshCustomPrices, customTokens.length]);
  const prices = Object.fromEntries(Object.entries(market.tokens).map(([symbol, quote]) => [symbol, quote.priceUsd]));
  // Live SOL-per-LST rates only: an LST receipt in holdings is valued once even
  // when its own USD quote is fallback; native stake SOL left holdings entirely.
  const lstSolPerToken = Object.fromEntries(
    stakeMarket.lsts.map((lst) => [lst.symbol, lst.solPerTokenLive ? lst.solPerToken : null]),
  );
  const nativeStakedSol = nativeStakes.reduce((sum, item) => sum + item.amountSol, 0);
  const total =
    holdingsUsd(holdings, prices) +
    practiceChainUsd(practiceChainHoldings, chainLivePrices) +
    nativeStakedSol * (prices.SOL ?? 0);
  // Fallback table prices never total as live. A held coin with no live price
  // (starter DEAD) makes the settled total partial and named, not a forever
  // "Loading live prices…" dash.
  const balanceDisplay = practiceBalanceDisplay({
    holdings,
    quotes: market.tokens,
    chainHoldings: practiceChainHoldings,
    chainPrices: chainLivePrices,
    live: market.live,
    updatedAt: market.updatedAt,
    nativeStakes,
    lstSolPerToken,
    customTokens,
  });
  const pricesReady = balanceDisplay.state === "complete";
  const chartHoldings = useMemo(() => {
    const rows = Object.entries(holdings)
      .filter(([, amount]) => amount > 0)
      .flatMap(([symbol, amount]) => {
        const token = tokenLookup(symbol);
        if (!token) return [];
        const chartAmount = symbol === "SOL" ? amount + nativeStakedSol : amount;
        // Same valuation as the card: live LST rate x live SOL when the LST
        // USD quote itself is fallback, never the fallback table price.
        const rate = lstSolPerToken[symbol];
        const quote = market.tokens[symbol];
        const price =
          quote?.source === "live"
            ? quote.priceUsd
            : typeof rate === "number" && rate >= 0.5 && rate <= 3 && market.tokens.SOL?.source === "live"
              ? rate * market.tokens.SOL.priceUsd
              : (prices[symbol] ?? token.priceUsd);
        return [{ mint: token.mint, amount: chartAmount, price }];
      });
    // Staking every SOL leaves available SOL at 0: synthesize the SOL chart
    // row from native stake so history does not fake a gain.
    if (nativeStakedSol > 0 && !(holdings.SOL > 0)) {
      const solToken = tokenLookup("SOL");
      if (solToken) rows.push({ mint: solToken.mint, amount: nativeStakedSol, price: prices.SOL ?? solToken.priceUsd });
    }
    return rows;
  }, [holdings, prices, nativeStakedSol, lstSolPerToken, market.tokens]);
  const [range, setRange] = useState<PortfolioRange>("1D");
  const history = usePortfolioHistory(chartHoldings, balanceDisplay.totalUsd ?? total, range);
  const [query, setQuery] = useState("");
  const [detail, setDetail] = useState<{ coin: CoinDetailCoin; amount: number | null; usd: number | null; xchain?: { id: string; chain: "ton" | "eth" | "bsc" | "btc"; symbol: string; name: string; native: boolean } } | null>(null);
  const heldRows = walletTokens().filter((token) => {
    const amount = holdings[token.symbol] ?? 0;
    if (amount <= 0.0000001) return false;
    const quote = market.tokens[token.symbol];
    const price = quote?.priceUsd ?? token.priceUsd;
    const valueUsd = holdingValueUsd(amount, price);
    return !isDeadCoin({ symbol: token.symbol, mint: token.mint, amount, valueUsd });
  });
  const rows = heldRows.filter((token) => matchesQuery(query, token));
  // Practice coins on other chains: the big four always list (Joe 2026-12-22), at zero
  // until a finished Practice cross-chain swap credits one. Practice-only state: mainnet
  // Home reads real chain balances and never sees these rows; Practice never reads a
  // real balance for them (only the real price/graph legs above).
  const chainRows = practiceChainHomeRows(practiceChainHoldings).filter((row) =>
    matchesQuery(query, { symbol: row.symbol, name: row.name, mint: row.targetId }),
  );
  const sol = holdings.SOL ?? 0;

  return (
    <div className="px-5 pt-5 pb-6">
      <div className="mb-3 flex items-center justify-between gap-2" data-testid="demo-home-strip">
        <span className="min-w-0">
          <span className={`block truncate ${engravedSerifTitle}`}>SolPortal</span>
          <span className="mt-1 block truncate text-xs text-muted">Practice funds · nothing broadcasts</span>
        </span>
        {net.showPill ? <NetworkPill network={net.network} onChange={net.setNetwork} /> : null}
      </div>

      {/* No backup nudge in Practice: recording must never surface a phrase prompt. */}

      <HeroFrame>
      <BalanceCard
        label="Demo · practice funds · nothing broadcasts"
        address={wallet?.address ?? null}
        copyDisabled
        onCopy={() => {}}
        badge={<CardNetworkBadge network="demo" />}
        amount={balanceDisplay.totalUsd === null ? "—" : formatUsd(balanceDisplay.totalUsd)}
        change={
          pricesReady && total > 0
            ? describeChange(history, range)
            : balanceDisplay.state === "partial"
              ? {
                  text:
                    balanceDisplay.totalUsd === null
                      ? `Live price unavailable for ${balanceDisplay.missing.join(", ")}`
                      : `Partial live total · ${balanceDisplay.missing.join(", ")} not priced`,
                  up: null,
                }
              : balanceDisplay.state === "stale"
                ? { text: "Live prices unavailable · retrying", up: null }
                : { text: "Loading live prices…", up: null }
        }
        chart={pricesReady && total > 0 ? (theme) => <PortfolioChart history={history} range={range} onRange={setRange} theme={theme} /> : undefined}
        footer={
          <div className="mt-1 flex items-center gap-2 text-xs tabular-nums opacity-80">
            <span>
              {formatAmt(sol, 4)} SOL · practice
              {nativeStakedSol > 0 ? ` · ${formatAmt(nativeStakedSol, 4)} SOL staked, counted above` : ""}
              {" · "}
              {practicePriceStamp({ live: market.live, updatedAt: market.updatedAt }).label}
            </span>
          </div>
        }
      />
      </HeroFrame>

      {total > 0 ? null : (
        <button type="button" className="mt-3 text-sm text-accent" onClick={restoreSandbox}>
          Reset practice funds
        </button>
      )}

      <div className="mt-6 grid grid-cols-4 gap-2">
        <Quick medallion icon={<ArrowDownLeft className="size-5" />} label="Receive" onClick={() => setSheet({ kind: "receive" })} />
        <Quick medallion icon={<ArrowUpRight className="size-5" />} label="Send" onClick={() => setSheet({ kind: "send" })} />
        <Quick medallion icon={<ArrowLeftRight className="size-5" />} label="Swap" onClick={() => openSwap()} />
        <Quick medallion icon={<CreditCard className="size-5" />} label="Buy" onClick={() => setMore("buy")} />
      </div>

      {/* Send SOL by DM rides with the other banners (Joe 2026-12-22), first slide. */}
      <HomeBanners
        practice
        leadingSlide={
          <Suspense fallback={<div className="aspect-[1000/558] min-h-[11.75rem] rounded-[1.5rem] border border-[#e0b86a]/35 bg-[radial-gradient(120%_90%_at_100%_0%,rgb(224_184_106/0.28),transparent_60%),linear-gradient(160deg,#241c10,#14110c_55%,#0f0f11)]" aria-hidden />}>
            <PracticeClaimBanner />
          </Suspense>
        }
      />

      <div className="mt-6 flex items-center gap-3">
        <HairlineLabel className="min-w-0 flex-1">Assets</HairlineLabel>
        <button className="shrink-0 text-xs font-semibold text-[#e0b86a]" onClick={() => openSwap()}>
          Swap
        </button>
      </div>
      <AssetSearch value={query} onChange={setQuery} />
      {/* ONE combined list (Joe 2026-12-22): Solana coins and ETH/BNB/BTC/GRAM together. */}
      {heldAssetsBoxVisible({ query, heldMatches: rows.length, otherMatches: chainRows.length, isAddress: isSolanaAddress(query) }) ? (
      <ul className="mt-3 divide-y divide-[#e0b86a]/10 overflow-hidden rounded-[24px] border border-[#e0b86a]/30 bg-[linear-gradient(180deg,rgba(224,184,106,0.07),rgba(224,184,106,0.02)_40%),#14110c] shadow-[inset_0_1px_0_rgba(255,248,220,0.12)]">
        <TokenAddressResult query={query} knownMints={heldRows.map((token) => token.mint)} />
        {rows.length === 0 && chainRows.length === 0 ? (
          query.trim() ? (
            isSolanaAddress(query) ? null : <li className="px-4 py-6 text-sm text-muted">No held assets match “{query.trim()}”.</li>
          ) : (
            <li className="px-4 py-6 text-sm text-muted">No practice funds left. Tap Reset practice funds above.</li>
          )
        ) : (
          rows.map((token) => {
            const amount = holdings[token.symbol] ?? 0;
            const quote = market.tokens[token.symbol];
            // One live price source: the row shows the same live quote the
            // card total sums, or a dash — never the fallback table price.
            const price = liveRowPriceUsd(quote);
            const image = quote?.image ?? customTokenLookup(token.symbol)?.image ?? null;
            return (
              <AssetRow
                key={token.symbol}
                symbol={token.symbol}
                name={token.name}
                image={image}
                amount={amount}
                usd={price === null ? null : amount * price}
                priceUsd={price}
                change24hPct={quote?.change24hPct ?? null}
                token2022={token.standard === "token-2022"}
                onClick={() => {
                  // Option 2 Practice: each coin opens its own PRACTICE page. Practice funds only.
                  setDetail({
                    amount,
                    usd: price === null ? null : amount * price,
                    coin: {
                      kind: "solana",
                      mint: token.mint,
                      symbol: token.symbol,
                      name: token.name,
                      decimals: token.decimals,
                      icon: image,
                      priceUsd: price,
                      change24hPct: quote?.change24hPct ?? null,
                    },
                  });
                }}
              />
            );
          })
        )}
        {chainRows.map((row) => {
          const chainQuote = chainQuoteOf(row.targetId);
          const chainPrice =
            chainQuote && typeof chainQuote.priceUsd === "number" && Number.isFinite(chainQuote.priceUsd) && chainQuote.priceUsd > 0
              ? chainQuote.priceUsd
              : null;
          return (
            <AssetRow
              key={row.targetId}
              symbol={row.symbol}
              name={`${row.name} · practice`}
              image={row.icon}
              amount={row.amount}
              usd={row.amount === 0 ? 0 : chainPrice !== null && !(chainQuote && "delayed" in chainQuote && chainQuote.delayed) ? row.amount * chainPrice : null}
              priceUsd={chainPrice}
              priceDelayed={Boolean(chainPrice !== null && chainQuote && "delayed" in chainQuote && chainQuote.delayed)}
              change24hPct={chainPrice === null ? null : (chainQuote?.change24hPct ?? null)}
              onClick={() =>
                setDetail({
                  xchain: { id: row.targetId, chain: row.chain, symbol: row.symbol, name: row.name, native: row.native },
                  amount: row.amount,
                  usd: row.amount === 0 ? 0 : chainPrice !== null && !(chainQuote && "delayed" in chainQuote && chainQuote.delayed) ? row.amount * chainPrice : null,
                  coin: {
                    kind: "other",
                    targetId: row.targetId,
                    symbol: row.symbol,
                    name: row.name,
                    networkName: XCHAIN_CHAINS[row.chain].name,
                    icon: row.icon,
                    priceUsd: chainPrice,
                    change24hPct: chainPrice === null ? null : (chainQuote?.change24hPct ?? null),
                    priceDelayed: Boolean(chainPrice !== null && chainQuote && "delayed" in chainQuote && chainQuote.delayed),
                  },
                })
              }
            />
          );
        })}
        {rows.length > 0 || chainRows.length > 0 ? (
          <li className="px-4 py-3 text-xs text-muted">Tap a coin to open its Practice page. Other-chain balances are practice-only, from Practice cross-chain swaps.</li>
        ) : null}
      </ul>
      ) : null}
      {/* Held Practice rows above stay first; a catalog coin at 0 (JUP, PYUSD) is not held, so search must still find it. Wrapped ETH/BTC mints stay out — their chain rows above own them. */}
      <HomeTokenSearchResults
        query={query}
        knownMints={[...heldRows.map((token) => token.mint), PORTAL_ETH_MINT, PORTAL_BTC_MINT]}
        onOpenCoin={(coin) => {
          const heldToken = walletTokens().find((token) => token.mint === coin.mint);
          const amount = heldToken ? (holdings[heldToken.symbol] ?? 0) : 0;
          setDetail({
            amount,
            usd: amount === 0 ? 0 : coin.priceUsd !== null ? amount * coin.priceUsd : null,
            coin: {
              kind: "solana",
              mint: coin.mint,
              symbol: coin.symbol,
              name: coin.name,
              decimals: coin.decimals,
              icon: coin.icon,
              priceUsd: coin.priceUsd,
              change24hPct: coin.change24hPct,
              marketCapUsd: coin.marketCapUsd,
              volume24hUsd: coin.volume24hUsd,
              txns24h: coin.txns24h,
            },
          });
        }}
      />

      {detail ? (
        <CoinDetail
          key={detail.coin.kind === "solana" ? detail.coin.mint : detail.coin.targetId ?? detail.coin.symbol}
          eyebrow="HOME"
          practice
          coin={detail.coin}
          balance={{ amount: detail.amount, usd: detail.usd }}
          onClose={() => setDetail(null)}
          onMove={(action) => {
            if (action.kind === "send-by-link-gram") { openGramClaimEnvelope({ practice: true, toast: setToast }); return; }
            setDetail(null);
            if (action.kind === "send") setSheet({ kind: "send" });
            else if (action.kind === "send-spl") setSheet({ kind: "send", mint: action.mint });
            else if (action.kind === "send-gram") setSheet({ kind: "send", mint: "ton.gram" });
            else if (action.kind === "send-eth") setSheet({ kind: "send", mint: "eth.native" });
            else if (action.kind === "send-erc20" || action.kind === "send-bep20") setSheet({ kind: "send", mint: action.assetId });
            else if (action.kind === "send-bnb") setSheet({ kind: "send", mint: "bnb.native" });
            else if (action.kind === "send-btc") setSheet({ kind: "send", mint: "btc.native" });
            else if (action.kind === "receive") setSheet({ kind: "receive", coinId: action.coinId });
            else if (action.kind === "send-by-link") setMore("claim-links");
            else if (action.kind === "send-by-link-eth") openClaimLinks("ETH");
            else if (action.kind === "send-by-link-bnb") openClaimLinks("BNB");
            else if (action.kind === "send-by-link-btc") openClaimLinks("BTC");
          }}
          onStake={() => { setDetail(null); setMore("stake"); }}
          onSell={() => {
            const bnbSwapId = bep20SendAssetId(detail.coin);
            if (bnbSwapId) {
              setDetail(null);
              setSheet({ kind: "bnb-swap", assetId: bnbSwapId, direction: "coin-to-bnb", practice: true });
              return;
            }
            if (detail.coin.kind === "other") {
              // ETH Market 5: simulated Uniswap ETH swap, never SOL/xchain.
              if (isEthMarketCoinId(detail.coin.targetId)) {
                setDetail(null);
                setSheet({ kind: "eth-swap", assetId: detail.coin.targetId, direction: "sell" });
                return;
              }
              // Exact big-native Sell: simulated reverse, preselected.
              const route = coinDetailTradeRoute(detail.coin);
              if (!route || !detail.xchain || detail.xchain.id !== route.targetId) return;
              const dest = detail.xchain;
              setDetail(null);
              openPracticeXchain(dest, true);
              return;
            }
            if (detail.coin.decimals === null) return;
            const coin = { ...detail.coin, decimals: detail.coin.decimals };
            setDetail(null);
            openSwap(marketDoorSellPlan({ symbol: coin.symbol, name: coin.name, mint: coin.mint, decimals: coin.decimals, priceUsd: coin.priceUsd, image: coin.icon }));
          }}
          onSwap={() => {
            const coin = detail.coin;
            const bnbSwapId = bep20SendAssetId(coin);
            if (bnbSwapId) {
              setDetail(null);
              setSheet({ kind: "bnb-swap", assetId: bnbSwapId, direction: "bnb-to-coin", practice: true });
              return;
            }
            if (coin.kind === "other") {
              // ETH Market 5: simulated Uniswap ETH swap, never SOL/xchain.
              if (isEthMarketCoinId(coin.targetId)) {
                setDetail(null);
                setSheet({ kind: "eth-swap", assetId: coin.targetId, direction: "buy" });
                return;
              }
              if (!coin.targetId || !detail.xchain || detail.xchain.id !== coin.targetId) return;
              const dest = detail.xchain;
              setDetail(null);
              openPracticeXchain(dest);
              return;
            }
            if (coin.decimals === null) return;
            setDetail(null);
            openSwap(marketDoorBuyPlan({ symbol: coin.symbol, name: coin.name, mint: coin.mint, decimals: coin.decimals, priceUsd: coin.priceUsd, image: coin.icon }));
          }}
          onBuy={() => {
            const coin = detail.coin;
            if (coin.kind === "solana" && coin.mint === WSOL_MINT) {
              setDetail(null);
              setMore("buy");
              return;
            }
            const bnbSwapId = bep20SendAssetId(coin);
            if (bnbSwapId) {
              setDetail(null);
              setSheet({ kind: "bnb-swap", assetId: bnbSwapId, direction: "bnb-to-coin", practice: true });
              return;
            }
            if (coin.kind === "other") {
              // ETH Market 5: simulated Uniswap ETH swap, never SOL/xchain.
              if (isEthMarketCoinId(coin.targetId)) {
                setDetail(null);
                setSheet({ kind: "eth-swap", assetId: coin.targetId, direction: "buy" });
                return;
              }
              // Exact big-native Buy with practice SOL: same simulated SOL -> coin route as Swap.
              const route = coinDetailTradeRoute(coin);
              if (!route || !detail.xchain || detail.xchain.id !== route.targetId) return;
              const dest = detail.xchain;
              setDetail(null);
              openPracticeXchain(dest);
              return;
            }
            if (coin.decimals === null) return;
            setDetail(null);
            openSwap(marketDoorBuyPlan({ symbol: coin.symbol, name: coin.name, mint: coin.mint, decimals: coin.decimals, priceUsd: coin.priceUsd, image: coin.icon }));
          }}
        />
      ) : null}
      <div id="incinerator" className="scroll-mt-4">
        <IncineratorCard holdings={holdings} />
      </div>
    </div>
  );
}

function WatchedHome({ address }: { address: string }) {
  const wallet = useVela((state) => state.wallet);
  const setToast = useVela((state) => state.setToast);
  const setSheet = useVela((state) => state.setSheet);
  const setMore = useVela((state) => state.setMore);
  const openSwap = useVela((state) => state.openSwap);
  const [data, setData] = useState<WatchedWallet | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void fetch(`/api/wallet?address=${encodeURIComponent(address)}`, { signal: controller.signal })
      .then(async (res) => {
        const body = (await res.json()) as WatchedWallet & { error?: string };
        if (!res.ok) throw new Error(body.error || "Failed to load this address.");
        return body;
      })
      .then((walletData) => {
        setData(walletData);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : "Failed to load this address.";
        setError(message === "Failed to fetch" ? "Could not reach the live-data server. Try again." : message);
        setData(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [address]);

  const sol: FungibleHolding | null = data
    ? {
        mint: "So11111111111111111111111111111111111111112",
        symbol: "SOL",
        name: "Solana",
        amount: data.sol.amount,
        decimals: 9,
        priceUsd: data.sol.priceUsd,
        valueUsd: data.sol.valueUsd,
        image: null,
        change24hPct: null,
      }
    : null;
  const allRows: FungibleHolding[] = data ? [...(sol && sol.amount > 0 ? [sol] : []), ...data.tokens] : [];
  const [query, setQuery] = useState("");
  const heldRows = allRows.filter((token) => !isDeadCoin({ symbol: token.symbol, mint: token.mint, amount: token.amount, valueUsd: token.valueUsd }));
  const rows = heldRows.filter((token) => matchesQuery(query, token));
  const totalUsd = data?.totalUsd ?? null;
  const chartHoldings = useMemo(
    () => (data ? allRows.map((row) => ({ mint: row.mint, amount: row.amount, price: row.priceUsd ?? 0 })) : []),
    // allRows is derived from data only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data],
  );
  const [range, setRange] = useState<PortfolioRange>("1D");
  const history = usePortfolioHistory(totalUsd ? chartHoldings : [], totalUsd ?? 0, range);
  const showChart = !loading && !error && Boolean(totalUsd);

  return (
    <div className="px-5 pt-5 pb-6">
      <BalanceCard
        label="Watch only · no keys · nothing broadcasts"
        address={address}
        onCopy={() => {
          void navigator.clipboard?.writeText(address);
          setToast("Public address copied.");
        }}
        amount={loading ? "…" : error ? "—" : totalUsd !== null ? formatUsd(totalUsd) : "—"}
        change={
          loading
            ? { text: "Loading live holdings…", up: null }
            : error
              ? null
              : showChart
                ? describeChange(history, range)
                : { text: "USD when price data is available", up: null }
        }
        chart={showChart ? (theme) => <PortfolioChart history={history} range={range} onRange={setRange} theme={theme} /> : undefined}
      />
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}

      <WatchBanner address={address} />


      <div className="mt-6 rounded-card border border-line bg-surface p-4 text-sm text-pretty text-muted">
        View only. Send, swap, and stake stay in the sandbox
        {wallet ? " and still use your simulated wallet." : ". Create a sandbox wallet to try simulated swaps."}
      </div>

      <div className="mt-6 grid grid-cols-4 gap-2">
        <Quick icon={<ArrowUpRight className="size-4" />} label="Send" onClick={() => setSheet({ kind: "send" })} />
        <Quick icon={<ArrowDownLeft className="size-4" />} label="Receive" onClick={() => setSheet({ kind: "receive" })} />
        <Quick icon={<ArrowLeftRight className="size-4" />} label="Swap" onClick={() => openSwap()} />
        <Quick icon={<CreditCard className="size-4" />} label="Buy Crypto" onClick={() => setMore("buy")} />
      </div>

      <div className="mt-8 flex items-end justify-between">
        <SectionLabel>Assets</SectionLabel>
        <button className="text-xs text-muted" onClick={() => openSwap()}>
          Swap
        </button>
      </div>
      <AssetSearch value={query} onChange={setQuery} />
      <ul className="mt-3 divide-y divide-line rounded-card border border-line bg-surface">
        {!loading ? <TokenAddressResult query={query} knownMints={heldRows.map((token) => token.mint)} /> : null}
        {loading ? (
          <li className="px-4 py-6 text-sm text-muted">Fetching tokens…</li>
        ) : rows.length === 0 ? (
          query.trim() ? (
            isSolanaAddress(query) ? null : <li className="px-4 py-6 text-sm text-muted">No assets match “{query.trim()}”.</li>
          ) : (
            <li className="px-4 py-6 text-sm text-muted">No fungible tokens found for this address.</li>
          )
        ) : (
          rows.map((token) => (
            <AssetRow
              key={token.mint}
              symbol={token.symbol}
              name={token.name}
              image={token.image}
              amount={token.amount}
              usd={token.valueUsd ?? (token.priceUsd !== null ? token.amount * token.priceUsd : null)}
              priceUsd={token.priceUsd}
              change24hPct={token.change24hPct}
              onClick={() =>
                setSheet({
                  kind: "asset",
                  amount: token.amount,
                  viewOnly: true,
                  token: {
                    symbol: token.symbol,
                    name: token.name,
                    mint: token.mint,
                    decimals: token.decimals,
                    priceUsd: token.priceUsd,
                    change24hPct: token.change24hPct,
                    image: token.image,
                  },
                })
              }
            />
          ))
        )}
      </ul>

      <IncineratorCard address={address} viewOnly />
    </div>
  );
}

type TokenLookup = {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  priceUsd: number | null;
  change24hPct: number | null;
  image: string | null;
};

/** Match a holding by symbol, name, or (full or partial) mint address. */
export function matchesQuery(query: string, token: { symbol: string; name: string; mint: string }): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return token.symbol.toLowerCase().includes(q) || token.name.toLowerCase().includes(q) || token.mint.toLowerCase() === q || token.mint.toLowerCase().startsWith(q);
}

export function AssetSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="mt-3 flex items-center gap-2 rounded-full border border-[#e0b86a]/35 bg-[#100e0a] px-3.5 py-2.5 shadow-[inset_0_1px_0_rgba(255,248,220,0.08)]">
      <Search className="size-4 shrink-0 text-[#e0b86a]" />
      <input
        type="text"
        inputMode="search"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Search name, symbol, or paste token address"
        aria-label="Search assets by name, symbol, or token address"
        className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted"
      />
      {value ? (
        <button type="button" aria-label="Clear search" className="shrink-0 text-muted" onClick={() => onChange("")}>
          <X className="size-4" />
        </button>
      ) : null}
    </label>
  );
}

/** When the search box holds a mint address the wallet doesn't hold, look the coin up live. */
export function TokenAddressResult({ query, knownMints }: { query: string; knownMints: string[] }) {
  const setSheet = useVela((state) => state.setSheet);
  const mint = query.trim();
  const shouldLookup = isSolanaAddress(mint) && !knownMints.includes(mint);
  const [state, setState] = useState<{ mint: string; token: TokenLookup | null; error: string; loading: boolean }>({
    mint: "",
    token: null,
    error: "",
    loading: false,
  });

  useEffect(() => {
    if (!shouldLookup) return;
    const controller = new AbortController();
    setState({ mint, token: null, error: "", loading: true });
    void fetch(`/api/token?mint=${encodeURIComponent(mint)}`, { signal: controller.signal })
      .then(async (res) => {
        const body = (await res.json()) as TokenLookup & { error?: string };
        if (!res.ok) throw new Error(body.error || "No token found at that address.");
        return body;
      })
      .then((token) => setState({ mint, token, error: "", loading: false }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : "No token found at that address.";
        setState({ mint, token: null, error: message === "Failed to fetch" ? "Couldn't reach token data. Try again." : message, loading: false });
      });
    return () => controller.abort();
  }, [mint, shouldLookup]);

  if (!shouldLookup) return null;
  if (state.mint !== mint || state.loading) {
    return <li className="px-4 py-4 text-sm text-muted">Looking up {shortAddr(mint)}…</li>;
  }
  if (!state.token) {
    return <li className="px-4 py-4 text-sm text-danger">{state.error}</li>;
  }
  const token = state.token;
  return (
    <AssetRow
      symbol={token.symbol}
      name={`${token.name} · ${shortAddr(token.mint)}`}
      image={token.image}
      amount={0}
      usd={token.priceUsd}
      change24hPct={token.change24hPct}
      onClick={() => setSheet({ kind: "asset", amount: 0, token })}
    />
  );
}

/**
 * The ECOSYSTEM top-30 feed for Home search: the same board=top30 read
 * the ECOSYSTEM board makes (live + Practice twins share it), cached for
 * a minute so typing never refetches. A failed read keeps the last good
 * coins and only errors when there are none — the wider verified search
 * below still runs either way.
 */
let top30Cache: { at: number; coins: HomeSearchCoin[] } | null = null;
let top30Inflight: Promise<HomeSearchCoin[]> | null = null;

function fetchEcosystemTop30(): Promise<HomeSearchCoin[]> {
  if (top30Cache && Date.now() - top30Cache.at < 60_000) return Promise.resolve(top30Cache.coins);
  if (!top30Inflight) {
    top30Inflight = fetch("/api/market-coins?network=sol&tab=top&board=top30")
      .then(async (res) => {
        const coins = res.ok ? parseHomeTop30Coins(await res.json().catch(() => null)) : [];
        if (!coins.length) throw new Error("top30 unavailable");
        top30Cache = { at: Date.now(), coins };
        return coins;
      })
      .finally(() => {
        top30Inflight = null;
      });
  }
  return top30Inflight;
}

function useEcosystemTop30(active: boolean): { coins: HomeSearchCoin[]; loading: boolean; error: boolean } {
  const [state, setState] = useState<{ coins: HomeSearchCoin[]; loading: boolean; error: boolean }>({
    coins: top30Cache?.coins ?? [],
    loading: false,
    error: false,
  });
  useEffect(() => {
    if (!active) return;
    let live = true;
    setState((prev) => ({ coins: prev.coins.length ? prev.coins : (top30Cache?.coins ?? []), loading: true, error: false }));
    void fetchEcosystemTop30()
      .then((coins) => {
        if (live) setState({ coins, loading: false, error: false });
      })
      .catch(() => {
        if (live) setState((prev) => ({ coins: prev.coins, loading: false, error: prev.coins.length === 0 }));
      });
    return () => {
      live = false;
    };
  }, [active]);
  return state;
}

/**
 * Wider verified Solana search under the held assets (mainnet + Practice):
 * coins the wallet doesn't hold — the ECOSYSTEM top 30 by exact mint,
 * guaranteed a slot, plus the same budgeted Jupiter search as Market.
 * Verified-only, mint shown on every row, no balance implied; the tap
 * opens the coin detail page (the asset sheet only when no door is
 * wired). A pasted mint never runs this — TokenAddressResult owns that.
 */
export function HomeTokenSearchResults({
  query,
  knownMints,
  onOpenCoin,
}: {
  query: string;
  knownMints: string[];
  onOpenCoin?: (coin: HomeSearchCoin) => void;
}) {
  const setSheet = useVela((state) => state.setSheet);
  const active = shouldShowHomeSearch(query);
  const { results, searching: tokenSearching, error: tokenError } = useTokenSearch(shouldSearchHomeTokens(query) ? query : "");
  const top30 = useEcosystemTop30(active);
  if (!active) return null;
  const rows = mergeHomeSearchResults({ top30: top30.coins, results, knownMints, query });
  const searching = tokenSearching || top30.loading;
  const error = tokenError || top30.error;
  const q = query.trim();
  return (
    <div className="mt-5">
      <SectionLabel>More on Solana · verified</SectionLabel>
      <p className="mt-1 text-xs text-muted">Coins you don&apos;t hold, including the ECOSYSTEM top 30. Tap to open its coin page — check the mint before buying.</p>
      {searching && rows.length === 0 ? (
        <p className="mt-3 rounded-card border border-line bg-surface px-4 py-4 text-sm text-muted" aria-live="polite">Searching verified tokens…</p>
      ) : error && rows.length === 0 ? (
        <p className="mt-3 rounded-card border border-line bg-surface px-4 py-4 text-sm text-muted">Token search unavailable right now. Try again in a moment.</p>
      ) : rows.length === 0 ? (
        <p className="mt-3 rounded-card border border-line bg-surface px-4 py-4 text-sm text-muted">No verified tokens match “{q}”. Paste a mint address to look one up.</p>
      ) : (
        <ul className={`mt-3 divide-y divide-line rounded-card border border-line bg-surface ${searching ? "opacity-60" : ""}`} aria-label="Verified token search results">
          {rows.map((token) => (
            <li key={token.mint}>
              <button
                type="button"
                data-testid={`home-search-${token.mint}`}
                className="flex min-h-14 w-full items-center gap-3 px-3 py-3 text-left active:bg-white/5"
                onClick={() =>
                  onOpenCoin
                    ? onOpenCoin(token)
                    : setSheet({
                        kind: "asset",
                        amount: 0,
                        token: { symbol: token.symbol, name: token.name, mint: token.mint, decimals: token.decimals, priceUsd: token.priceUsd, image: token.icon },
                      })
                }
              >
                <TokenMark symbol={token.symbol} src={token.icon} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1 font-medium">
                    <span className="truncate">{token.symbol}</span>
                    <BadgeCheck className="size-3.5 shrink-0 text-accent" aria-label="Verified" />
                  </span>
                  <span className="block truncate text-xs text-muted">
                    {token.ecosystemTop30 ? `ECOSYSTEM · ${token.name}` : token.name} · {shortAddr(token.mint)}
                  </span>
                </span>
                <span className="shrink-0 text-sm tabular-nums">{formatTokenPrice(token.priceUsd)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function WatchBanner({ address }: { address: string }) {
  const setWatchAddress = useVela((state) => state.setWatchAddress);
  const setToast = useVela((state) => state.setToast);
  return (
    <div className="mt-4 flex items-center gap-3 rounded-full border border-line bg-surface px-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="font-mono text-[10px] tracking-widest text-muted uppercase">Watching</p>
        <p className="truncate font-mono text-xs">{shortAddr(address)}</p>
      </div>
      <button
        type="button"
        className="shrink-0 px-2 text-xs text-accent"
        onClick={() => {
          setWatchAddress(null);
          setToast("Back to the sandbox wallet.");
        }}
      >
        Back to sandbox
      </button>
    </div>
  );
}

export function AssetRow({
  symbol,
  name,
  image,
  amount,
  usd,
  priceUsd,
  priceDelayed = false,
  change24hPct,
  token2022,
  networkLabel,
  amountText,
  usdText,
  onClick,
}: {
  symbol: string;
  name: string;
  image?: string | null;
  /** null when the balance is unknown: shown as — unless the caller passes amountText (mainnet Home's locked-row 0 placeholder). */
  amount: number | null;
  amountText?: string;
  usd: number | null;
  /** Shown instead of — when usd is null (mainnet Home locked-row placeholder only). */
  usdText?: string;
  /** Live price of one coin. When given, it replaces the name line so the price is always visible. */
  priceUsd?: number | null;
  /** Bounded-delayed last-good price: labelled, never posing as live. */
  priceDelayed?: boolean;
  change24hPct: number | null;
  token2022?: boolean;
  /** Separate network label chip (registry coins: short name + network, never one truncated string). */
  networkLabel?: string;
  onClick?: () => void;
}) {
  return (
    <li>
    <button type="button" onClick={onClick} className="flex w-full items-center gap-3 px-3.5 py-3.5 text-left active:bg-[#e0b86a]/5">
      <span className={`inline-flex shrink-0 rounded-full ${medallionRing}`}>
        <TokenMark symbol={symbol} src={image} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="font-semibold tracking-wide">{symbol}</p>
          {token2022 ? (
            <span className="rounded-full border border-line px-2 py-0.5 font-mono text-xs text-muted">Token-2022</span>
          ) : null}
          {networkLabel ? (
            <span className="rounded-full border border-[#e0b86a]/35 px-2 py-0.5 text-[10px] font-bold tracking-wide text-[#e0b86a]/90">{networkLabel}</span>
          ) : null}
        </div>
        {priceUsd !== undefined && priceUsd !== null && Number.isFinite(priceUsd) ? (
          <p className="truncate text-sm font-medium text-fg/85 tabular-nums" title={name}>
            {formatTokenPrice(priceUsd)}
            {priceDelayed ? <span className="text-xs font-normal text-muted"> · delayed</span> : null}
          </p>
        ) : (
          <p className="truncate text-xs text-muted">{name}</p>
        )}
      </div>
      <div className="min-w-[5.5rem] text-right">
        <p className="tabular-nums">{amount === null ? (amountText ?? "—") : formatAmt(amount, symbol === "BONK" ? 0 : 4)}</p>
        <p className="text-xs text-muted tabular-nums">{usd === null ? (usdText ?? "—") : formatUsd(usd)}</p>
        {change24hPct !== null ? (
          <p className={`text-xs tabular-nums ${change24hPct >= 0 ? "text-accent" : "text-danger"}`}>
            {formatChangePct(change24hPct)}
          </p>
        ) : null}
      </div>
    </button>
    </li>
  );
}

export function Collectibles({
  items,
  empty,
}: {
  items: Array<NftHolding & { pattern?: string }>;
  empty: string;
}) {
  return (
    <div className="mt-8">
      <SectionLabel>Collectibles</SectionLabel>
      {items.length === 0 ? (
        <p className="mt-3 text-sm text-muted">{empty}</p>
      ) : (
        <ul className="mt-3 flex gap-3 overflow-x-auto pb-2">
          {items.map((nft) => (
            <li key={nft.id} className="w-36 shrink-0">
              {privateImageSrc(nft.image) ? (
                <img
                  src={privateImageSrc(nft.image)!}
                  referrerPolicy="no-referrer"
                  alt=""
                  className="h-36 w-36 rounded-card border border-line object-cover"
                />
              ) : (
                <div className={`h-36 rounded-card border border-line ${nft.pattern ?? "bg-surface-2"}`} />
              )}
              <p className="mt-2 truncate text-sm font-medium">{nft.name}</p>
              <p className="text-xs text-muted">{nft.collection}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Quick({ icon, label, onClick, medallion = false }: { icon: ReactNode; label: string; onClick: () => void; medallion?: boolean }) {
  if (medallion) {
    return (
      <button type="button" onClick={onClick} className="flex flex-col items-center gap-2">
        <span className={`grid size-14 place-items-center rounded-full text-[#f3e3bd] ${engravedGhostButton} ${medallionRing}`}>{icon}</span>
        <span className="text-xs font-medium whitespace-nowrap text-fg">{label}</span>
      </button>
    );
  }
  return (
    <button onClick={onClick} className="flex flex-col items-center gap-2">
      <span className="grid size-11 place-items-center rounded-full border border-line bg-surface text-fg">{icon}</span>
      <span className="text-xs whitespace-nowrap text-muted">{label}</span>
    </button>
  );
}

/**
 * Engraved frame AROUND the existing BalanceCard (v2 stills). The chosen
 * wallet graphic card art and picker inside stay exactly as they were —
 * this only adds the gold border, inner line and corner rivets.
 */
export function HeroFrame({ children }: { children: ReactNode }) {
  return (
    <div className="relative isolate overflow-hidden rounded-[32px] border border-[#e0b86a]/45 bg-[linear-gradient(180deg,rgba(224,184,106,0.14),rgba(224,184,106,0.03)_45%)] p-1.5 shadow-[inset_0_1px_0_rgba(255,248,220,0.25),0_18px_44px_rgba(0,0,0,0.45)] [contain:paint]">
      <span aria-hidden className="pointer-events-none absolute inset-1.5 z-10 rounded-[26px] border border-[#e0b86a]/25" />
      {["top-2.5 left-2.5", "top-2.5 right-2.5", "bottom-2.5 left-2.5", "bottom-2.5 right-2.5"].map((pos) => (
        <span key={pos} aria-hidden className={`pointer-events-none absolute z-10 size-1.5 rounded-full bg-[#e0b86a]/80 shadow-[inset_0_1px_1px_rgba(255,248,220,0.8)] ${pos}`} />
      ))}
      {children}
    </div>
  );
}
