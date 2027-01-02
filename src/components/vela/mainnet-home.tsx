// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowDownLeft, ArrowLeftRight, ArrowUpRight, CreditCard, RefreshCw } from "lucide-react";
import { formatSol } from "@/lib/vela/mainnet-core";
import { formatUsd } from "@/lib/vela/format";
import { writePreference, type WalletNetworkState } from "@/lib/vela/network";
import { useVela } from "@/lib/vela/store";
import { isEthMarketCoinId } from "@/lib/vela/other-ecosystem-registry";
import { destinationForTarget, matchOtherChainCoins, matchTonCoins, XCHAIN_CHAIN_ICONS, XCHAIN_CHAINS } from "@/lib/vela/xchain-targets";
import { useMainnetHoldings } from "@/lib/vela/use-mainnet-holdings";
import { useTokenMeta } from "@/lib/vela/use-token-meta";
import { useMarket } from "@/lib/vela/use-market";
import { mainnetHomeBalanceDisplay, mainnetPortfolio, MAINNET_OTHER_CHAINS, MAINNET_PINNED, NO_PHRASE_NOTE, otherChainHomeNote, PORTAL_BTC_MINT, PORTAL_ETH_MINT, type MainnetPinnedQuote } from "@/lib/vela/mainnet-portfolio";
import { useHomeOtherChainPrices } from "@/lib/vela/use-live";
import { useOtherChainBalances } from "@/lib/vela/use-other-chain-balances";
import type { PortfolioRange } from "@/lib/vela/portfolio-history";
import { describeChange, usePortfolioHistory } from "@/lib/vela/use-portfolio-history";
import { engravedGoldButton, engravedSerifTitle, HairlineLabel, TokenMark } from "@/components/vela/ui";
import { CardNetworkBadge, MainnetUnlock, PasswordUpgradeNotice } from "@/components/vela/mainnet-ui";
import { SolomonPassBadge } from "@/components/vela/solomon-pass-view";
import { fetchBronzeStatus } from "@/lib/vela/solomon-pass-bronze-client";
import { BalanceCard } from "@/components/vela/balance-card";
import { PortfolioChart } from "@/components/vela/portfolio-chart";
import { IncineratorCard } from "@/components/vela/incinerator-card";
import { HomeBanners } from "@/components/vela/explore-banners";
import { AssetRow, AssetSearch, HeroFrame, HomeTokenSearchResults, matchesQuery, Quick, TokenAddressResult } from "@/components/vela/home";
import { isSolanaAddress } from "@/lib/vela/address";
import { isBackupPending, takeLaunchReminder, useBackupPending } from "@/lib/vela/backup-pending";
import { CoinDetail } from "@/components/vela/coin-detail";
import { bep20SendAssetId, coinDetailTradeRoute, type CoinDetailCoin } from "@/lib/vela/coin-detail";
import { openGramClaimEnvelope } from "@/lib/telegram/gram-claim-link";
import { heldAssetsBoxVisible } from "@/lib/vela/home-search-collapse";
import { marketDoorBuyPlan, marketDoorSellPlan } from "@/lib/vela/market-coin-door";
import { WSOL_MINT } from "@/lib/vela/mainnet-swap";
import { BackupReminder } from "@/components/vela/backup-reminder";
import { BackupNowFlow } from "@/components/vela/mainnet-reveal";
import { OTHER_ECOSYSTEM_COINS } from "@/lib/vela/other-ecosystem-registry";
import { useStakeMarket } from "@/lib/vela/use-stake";
import { HomeWalletSwitcherSheet } from "@/components/vela/mainnet-wallet-switcher";
import { requestHomeAddWallet } from "@/lib/vela/mainnet-intent";


/**
 * Home while the Mainnet Wallet is active. Locked (Joe 2027-01-02): a dedicated
 * full unlock screen and nothing else — no balance card or rows under it to
 * scroll to, and the unlocked body (with every balance hook) never mounts, so
 * no amounts are fetched or sitting in the DOM while locked. Unlocked: laid
 * out like the Playground Home. Session stays memory-only; reload still locks.
 */
export function MainnetHome({ net }: { net: WalletNetworkState }) {
  const homeLocked = !net.unlocked && Boolean(net.vault);
  if (homeLocked) return <LockedHomeScreen />;
  return <UnlockedMainnetHome net={net} />;
}

/** The whole locked Home: brand line, the shared unlock, honest lock copy. */
function LockedHomeScreen() {
  const screenRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Focus the screen itself, never the first button found (that can be the
    // show-password eye or Terms "Not now"), and never the password field
    // (that would pop the iOS keyboard before Face ID gets its chance).
    screenRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={screenRef} tabIndex={-1} role="region" aria-label="Wallet locked" data-testid="home-unlock-screen" className="flex min-h-full flex-col px-5 pt-5 pb-6 outline-none">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className={engravedSerifTitle}>SolPortal</span>
      </div>
      <div className="my-auto">
        <MainnetUnlock purpose="see your balances" />
        <p className="mt-2 text-xs text-muted">Locks on reload and after 30 minutes without use.</p>
      </div>
    </div>
  );
}

function UnlockedMainnetHome({ net }: { net: WalletNetworkState }) {
  const address = net.mainnetAddress!;
  // Bronze Status badge read (gated server-side): default SOLOMON PASS,
  // BRONZE STATUS only when the badge record read says earned for THIS
  // address. Late answers for a previous wallet are discarded.
  const [bronzeStatus, setBronzeStatus] = useState(false);
  useEffect(() => {
    let live = true;
    setBronzeStatus(false);
    void fetchBronzeStatus(address).then((status) => {
      if (live) setBronzeStatus(status.badge);
    });
    return () => {
      live = false;
    };
  }, [address]);
  const setMore = useVela((state) => state.setMore);
  const openSwap = useVela((state) => state.openSwap);
  const openMainnetAction = useVela((state) => state.openMainnetAction);
  const openClaimLinks = useVela((state) => state.openClaimLinks);
  const openXchain = useVela((state) => state.openXchain);
  const openMainnetEthSwap = useVela((state) => state.openMainnetEthSwap);
  const setToast = useVela((state) => state.setToast);
  const setSheet = useVela((state) => state.setSheet);
  const { solLamports, tokens, loading, error, refresh } = useMainnetHoldings(address);
  // Native coins on other chains (ETH, BNB, BTC, GRAM): balances from this wallet's
  // phrase-derived addresses; ETH/BTC priced from the Solana wrapped (Portal) mints,
  // BNB/GRAM from the native price source (fresh-window checked, stale dashes).
  const [chainRefresh, setChainRefresh] = useState(0);
  const otherChains = useOtherChainBalances(address, chainRefresh);
  const { mintQuotes, nativeQuotes, bscTokenQuotes } = useHomeOtherChainPrices(OTHER_PRICE_MINTS);
  const otherInput = MAINNET_OTHER_CHAINS.map((coin) => {
    // ETH/BTC: live Portal-mint quote first, bounded labelled last-good
    // (native leg) when the mint leg misses — same treatment as BNB/GRAM.
    const mintQuote = coin.priceMint ? mintQuotes[coin.priceMint] : undefined;
    const quote =
      mintQuote?.priceUsd != null
        ? mintQuote
        : coin.chain === "eth"
          ? nativeQuotes.eth
          : coin.chain === "btc"
            ? nativeQuotes.btc
            : coin.nativePrice
              ? nativeQuotes[coin.nativePrice]
              : mintQuote;
    return {
      chain: coin.chain,
      amount: otherChains.amounts[coin.chain],
      evidencedHold: otherChains.evidenced[coin.chain],
      quote: quote
        ? ({
            priceUsd: quote.priceUsd,
            change24hPct: quote.change24hPct,
            icon: null,
            delayed: "delayed" in quote && quote.delayed === true,
          } satisfies MainnetPinnedQuote)
        : null,
    };
  });
  const otherNote = otherChainHomeNote({
    status: otherChains.status,
    loading: otherChains.loading,
    amounts: otherChains.amounts,
    quotedChains: otherInput.filter((c) => c.quote?.priceUsd != null && !c.quote.delayed).map((c) => c.chain),
    evidenced: otherChains.evidenced,
    tokenAmounts: otherChains.tokenAmounts,
  });
  const market = useMarket();
  const stakeMarket = useStakeMarket();
  const held = tokens.filter((t) => t.amountRaw !== "0");
  const meta = useTokenMeta([...held.map((t) => t.mint), ...MAINNET_PINNED.map((p) => p.mint)]);
  // Only a live quote: the fallback snapshot carries placeholder prices, never shown as real money.
  const solQuote = market.tokens.SOL?.source === "live" ? market.tokens.SOL : undefined;
  const portfolio = useMemo(
    () =>
      mainnetPortfolio({
        solLamports,
        sol: solQuote ? { priceUsd: solQuote.priceUsd, icon: solQuote.image ?? null, change24hPct: solQuote.change24hPct ?? null } : null,
        tokens: held,
        meta,
        pinned: MAINNET_PINNED,
        pinnedQuotes: pinnedQuotes(market),
        otherChains: otherInput,
        lstSolPerTokenByMint: Object.fromEntries(
          stakeMarket.lsts.map((lst) => [lst.mint, lst.solPerTokenLive ? lst.solPerToken : null]),
        ),
        otherTokens: OTHER_ECOSYSTEM_COINS.map((coin) => {
          // Stables price from their Solana mint; ASTER/CAKE/TWT price the
          // exact BSC contract (bscTokenQuotes) — never by symbol.
          const q = coin.priceMint ? mintQuotes[coin.priceMint] : bscTokenQuotes[coin.id as keyof typeof bscTokenQuotes];
          return { id: coin.id, amount: otherChains.tokenAmounts[coin.id], evidencedHold: otherChains.tokenEvidenced[coin.id], quote: q ? { priceUsd: q.priceUsd, change24hPct: q.change24hPct, icon: null, delayed: "delayed" in q && q.delayed === true } : null };
        }),
      }),
    // held/meta are rebuilt every render; key on their content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [solLamports, solQuote?.priceUsd, solQuote?.image, solQuote?.change24hPct, JSON.stringify(held.map((t) => [t.account, t.amountRaw])), JSON.stringify(Object.keys(meta).sort()), JSON.stringify(pinnedQuotes(market)), JSON.stringify(otherInput), JSON.stringify(otherChains.tokenAmounts), JSON.stringify(otherChains.tokenEvidenced), JSON.stringify(mintQuotes), JSON.stringify(bscTokenQuotes), JSON.stringify(stakeMarket.lsts.map((l) => [l.mint, l.solPerTokenLive ? l.solPerToken : null]))],
  );
  const total = portfolio.totalUsd;
  const [query, setQuery] = useState("");
  const [switching, setSwitching] = useState(false);
  const [detail, setDetail] = useState<{ coin: CoinDetailCoin; amount: number | null; usd: number | null; amountText?: string | null } | null>(null);
  const backupPending = useBackupPending(address);
  const [backingUp, setBackingUp] = useState(false);
  // Once per app launch: a full-screen reminder while this wallet still isn't backed up.
  const [reminder, setReminder] = useState(() => isBackupPending(address) && takeLaunchReminder());
  const visibleRows = portfolio.rows.filter((row) => matchesQuery(query, { symbol: row.symbol, name: row.name, mint: row.chain ? "" : row.mint }));
  // Searching a coin on another chain (BNB, TON, USDT on BNB…) the wallet doesn't hold: offer Swap to other chains.
  const otherMatches = useMemo(() => {
    const q = query.trim();
    if (q.length < 2 || isSolanaAddress(q)) return [];
    const held = new Set<string>(visibleRows.flatMap((row) => (row.xchain ? [row.xchain] : [])));
    return [...matchOtherChainCoins(q), ...matchTonCoins(q)].filter((t) => !held.has(t.id));
  }, [query, visibleRows]);
  const [range, setRange] = useState<PortfolioRange>("1D");
  const history = usePortfolioHistory(total ? portfolio.chartHoldings : [], total ?? 0, range);
  const showChart = !error && Boolean(total);

  function copy() {
    navigator.clipboard?.writeText(address).then(
      () => setToast("Mainnet address copied"),
      () => setToast("Couldn't copy the address"),
    );
  }

  const amount = total !== null ? formatUsd(total) : error && !loading ? "—" : loading || solLamports === null ? "…" : "—";
  const change = portfolio.unpricedHeld.length > 0 && total !== null
    ? { text: `Partial total · ${portfolio.unpricedHeld.join(", ")} not priced`, up: null }
    : showChart
      ? describeChange(history, range)
    : solLamports === null
      ? loading
        ? { text: "Loading balance…", up: null }
        : null
      : total === null
        ? { text: "USD when price data is available", up: null }
        : null;

  return (
    <div className="px-5 pt-5 pb-6">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className={engravedSerifTitle}>SolPortal</span>
        <SolomonPassBadge bronzeStatus={bronzeStatus} />
      </div>
      <PasswordUpgradeNotice unlocked={net.unlocked} onChange={() => setMore("mainnet")} />
      {backupPending ? (
        <button
          type="button"
          data-testid="backup-now-banner"
          onClick={() => setBackingUp(true)}
          className="mb-4 flex w-full items-center gap-3 rounded-card border-2 border-[#e0b86a] bg-[#e0b86a]/15 p-4 text-left active:bg-[#e0b86a]/25"
        >
          <AlertTriangle className="size-6 shrink-0 text-[#e0b86a]" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-base font-bold text-fg">Back up your wallet</span>
            <span className="block text-sm text-pretty text-muted">Without your recovery phrase, this wallet can&apos;t be restored.</span>
          </span>
          <span className={`shrink-0 rounded-control px-3 py-2 text-sm ${engravedGoldButton}`}>Back up now</span>
        </button>
      ) : null}
      {reminder && backupPending ? (
        <BackupReminder
          onBackup={() => {
            setReminder(false);
            setBackingUp(true);
          }}
          onSkip={() => setReminder(false)}
        />
      ) : null}
      {backingUp ? <BackupNowFlow address={address} onClose={() => setBackingUp(false)} /> : null}

      <HeroFrame>
      <BalanceCard
        label="Mainnet · real SOL · sends are final"
        address={address}
        onCopy={copy}
        identity={{ name: net.mainnetName ?? "Mainnet Wallet", label: "Switch wallet", onClick: () => setSwitching(true) }}
        badge={<CardNetworkBadge network="mainnet" />}
        amount={amount}
        change={change}
        chart={showChart ? (theme) => <PortfolioChart history={history} range={range} onRange={setRange} theme={theme} /> : undefined}
        footer={
          <div className="mt-1 flex items-center gap-2 text-xs tabular-nums opacity-80">
            <span>{solLamports === null ? "— SOL" : `${formatSol(solLamports)} SOL`}</span>
            <button
              type="button"
              aria-label="Refresh balance"
              disabled={loading}
              onClick={() => {
                setChainRefresh((n) => n + 1);
                void refresh();
              }}
              className="-my-2 grid size-10 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-[#f1d08e] disabled:opacity-50"
            >
              <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden />
            </button>
          </div>
        }
      />
      </HeroFrame>
      {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}

      <div className="mt-6 grid grid-cols-4 gap-2">
        <Quick medallion icon={<ArrowDownLeft className="size-5" />} label="Receive" onClick={() => openMainnetAction("receive")} />
        <Quick medallion icon={<ArrowUpRight className="size-5" />} label="Send" onClick={() => openMainnetAction("send")} />
        <Quick
          medallion
          icon={<ArrowLeftRight className="size-5" />}
          label="Swap"
          onClick={() => {
            writePreference("mainnet");
            openSwap();
          }}
        />
        <Quick medallion icon={<CreditCard className="size-5" />} label="Buy" onClick={() => setMore("buy")} />
      </div>

      <HomeBanners mainnet />

      <div className="mt-6 flex items-center gap-3">
        <HairlineLabel className="min-w-0 flex-1">Assets</HairlineLabel>
        <button
          className="shrink-0 text-xs font-semibold text-[#e0b86a]"
          onClick={() => {
            writePreference("mainnet");
            openSwap();
          }}
        >
          Swap
        </button>
      </div>
      <AssetSearch value={query} onChange={setQuery} />
            {/* ONE combined list (Joe 2026-12-22): Solana coins and ETH/BNB/BTC/GRAM together, no graph column. */}
      {heldAssetsBoxVisible({ query, heldMatches: visibleRows.length, otherMatches: otherMatches.length, isAddress: isSolanaAddress(query.trim()), loading }) ? (
      <ul className="mt-3 divide-y divide-[#e0b86a]/10 overflow-hidden rounded-[24px] border border-[#e0b86a]/30 bg-[linear-gradient(180deg,rgba(224,184,106,0.07),rgba(224,184,106,0.02)_40%),#14110c] shadow-[inset_0_1px_0_rgba(255,248,220,0.12)]">
        {!loading ? <TokenAddressResult query={query} knownMints={portfolio.rows.filter((row) => !row.chain).map((row) => row.mint)} /> : null}
        {portfolio.rows.length > 0 && query.trim() && visibleRows.length === 0 && otherMatches.length === 0 && !isSolanaAddress(query.trim()) ? (
          <li className="px-4 py-6 text-sm text-muted">No held assets match “{query.trim()}”.</li>
        ) : null}
        {portfolio.rows.length === 0 ? (
          <li className="px-4 py-6 text-sm text-muted">{error && !loading ? "Couldn't load assets. Tap refresh to try again." : loading || solLamports === null ? "Loading…" : "No assets yet."}</li>
        ) : (
          visibleRows.map((row) => {
            const display = mainnetHomeBalanceDisplay(row, { status: otherChains.status, loading: otherChains.loading });
            return (
              <AssetRow
                key={row.key}
                symbol={row.symbol}
                name={row.name}
                networkLabel={row.key.startsWith("token:") && row.chain ? XCHAIN_CHAINS[row.chain].name : undefined}
                image={row.icon}
                amount={row.amount}
                amountText={display.amountText}
                usd={row.usd}
                usdText={display.usdText}
                priceUsd={row.priceUsd}
                priceDelayed={row.priceDelayed}
                change24hPct={row.change24hPct}
                onClick={() => {
                  // Option 2: each coin opens its own detail page; Swap inside is the door.
                  if (row.xchain) {
                    setDetail({
                      amount: row.amount,
                      usd: row.usd,
                      amountText: display.amountText === "Locked" ? "Locked" : null,
                      coin: {
                        kind: "other",
                        targetId: row.xchain,
                        symbol: row.symbol,
                        name: row.name,
                        networkName: row.chain ? XCHAIN_CHAINS[row.chain].name : row.name,
                        icon: row.icon,
                        priceUsd: row.priceUsd,
                        change24hPct: row.change24hPct,
                        priceDelayed: row.priceDelayed,
                      },
                    });
                    return;
                  }
                  setDetail({
                    amount: row.amount,
                    usd: row.usd,
                    coin: {
                      kind: "solana",
                      mint: row.mint,
                      symbol: row.symbol,
                      name: row.name,
                      decimals: row.decimals,
                      icon: row.icon,
                      priceUsd: row.priceUsd,
                      change24hPct: row.change24hPct,
                    },
                  });
                }}
              />
            );
          })
        )}
        {otherMatches.map((target) => (
          <li key={target.id}>
            <button
              type="button"
              data-testid={`home-xchain-${target.id}`}
              onClick={() => {
                writePreference("mainnet");
                openXchain(destinationForTarget(target.id));
              }}
              className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left active:bg-white/5"
            >
              <span className="flex min-w-0 items-center gap-3">
                <span className="relative shrink-0">
                  <TokenMark symbol={target.symbol} src={target.icon} />
                  {target.icon !== XCHAIN_CHAIN_ICONS[target.chain] ? (
                    <img
                      src={XCHAIN_CHAIN_ICONS[target.chain]}
                      alt=""
                      className="absolute -right-1 -bottom-1 size-4 rounded-full border border-bg bg-bg object-cover"
                    />
                  ) : null}
                </span>
                <span className="min-w-0">
                  <span className="block font-semibold">{target.symbol}</span>
                  <span className="block truncate text-xs text-muted">
                    {target.native ? XCHAIN_CHAINS[target.chain].name : `on ${XCHAIN_CHAINS[target.chain].name}`}
                  </span>
                </span>
              </span>
              <span className="shrink-0 text-xs font-semibold text-[#e0b86a]">Buy with SOL</span>
            </button>
          </li>
        ))}
        {otherNote && solLamports !== null ? (
          <li data-testid="home-other-chain-note" className="px-4 py-3 text-xs text-muted">
            {otherNote}
          </li>
        ) : null}
        {!loading && solLamports !== null ? (
          <li className="px-4 py-3 text-xs text-muted">Tap a coin to open its page.</li>
        ) : null}
      </ul>
      ) : null}
      {/* Wider search waits until holdings are known: before that, a held coin would list as "don't hold" with a $0 sheet (never fake 0). Only Solana rows are known mints — chain rows carry price mints, and Ethereum USDC/USDT must not hide the Solana coins. Wrapped ETH/BTC mints stay out explicitly, so they never duplicate the native rows. */}
      {!loading && solLamports !== null && !error ? (
        <HomeTokenSearchResults
          query={query}
          knownMints={[...portfolio.rows.filter((row) => !row.chain).map((row) => row.mint).filter(Boolean), PORTAL_ETH_MINT, PORTAL_BTC_MINT]}
          onOpenCoin={(coin) =>
            setDetail({
              amount: 0,
              usd: 0,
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
            })
          }
        />
      ) : null}

      {detail ? (
        <CoinDetail
          key={detail.coin.kind === "solana" ? detail.coin.mint : detail.coin.targetId ?? detail.coin.symbol}
          eyebrow="HOME"
          coin={detail.coin}
          balance={{ amount: detail.amount, usd: detail.usd, amountText: detail.amountText ?? null }}
          onClose={() => setDetail(null)}
          onMove={(action) => {
            if (action.kind === "send-by-link-gram") { openGramClaimEnvelope({ practice: false, toast: setToast }); return; }
            setDetail(null);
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
          onStake={() => { setDetail(null); setMore("stake"); }}
          onSell={() => {
            const bnbSwapId = bep20SendAssetId(detail.coin);
            if (bnbSwapId) {
              if (otherChains.status === "no-phrase") return setToast(NO_PHRASE_NOTE);
              setDetail(null);
              setSheet({ kind: "bnb-swap", assetId: bnbSwapId, direction: "coin-to-bnb", practice: false });
              return;
            }
            if (detail.coin.kind === "other") {
              // ETH Market 5: direct Uniswap ETH swap, never SOL/xchain.
              if (isEthMarketCoinId(detail.coin.targetId)) {
                if (otherChains.status === "no-phrase") return setToast(NO_PHRASE_NOTE);
                setDetail(null);
                writePreference("mainnet");
                openMainnetEthSwap(detail.coin.targetId, "sell");
                return;
              }
              // Exact big-native Sell: existing reverse preselected
              // (ETH/BNB/BTC external deposit, GRAM ton_to_sol).
              const route = coinDetailTradeRoute(detail.coin);
              if (!route) return;
              setDetail(null);
              writePreference("mainnet");
              openXchain(destinationForTarget(route.targetId), null, route.sellDirection);
              return;
            }
            if (detail.coin.decimals === null) return;
            const coin = { ...detail.coin, decimals: detail.coin.decimals };
            setDetail(null);
            writePreference("mainnet");
            openSwap(marketDoorSellPlan({ symbol: coin.symbol, name: coin.name, mint: coin.mint, decimals: coin.decimals, priceUsd: coin.priceUsd, image: coin.icon }));
          }}
          onSwap={() => {
            const coin = detail.coin;
            const bnbSwapId = bep20SendAssetId(coin);
            if (bnbSwapId) {
              if (otherChains.status === "no-phrase") return setToast(NO_PHRASE_NOTE);
              setDetail(null);
              setSheet({ kind: "bnb-swap", assetId: bnbSwapId, direction: "bnb-to-coin", practice: false });
              return;
            }
            if (coin.kind === "other") {
              // ETH Market 5: direct Uniswap ETH swap, never SOL/xchain.
              if (isEthMarketCoinId(coin.targetId)) {
                if (otherChains.status === "no-phrase") return setToast(NO_PHRASE_NOTE);
                setDetail(null);
                writePreference("mainnet");
                openMainnetEthSwap(coin.targetId, "buy");
                return;
              }
              if (!coin.targetId) return;
              if (otherChains.status === "no-phrase") return setToast(NO_PHRASE_NOTE);
              setDetail(null);
              writePreference("mainnet");
              openXchain(destinationForTarget(coin.targetId as (typeof MAINNET_OTHER_CHAINS)[number]["xchain"]));
              return;
            }
            if (coin.decimals === null) return;
            setDetail(null);
            writePreference("mainnet");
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
              if (otherChains.status === "no-phrase") return setToast(NO_PHRASE_NOTE);
              setDetail(null);
              setSheet({ kind: "bnb-swap", assetId: bnbSwapId, direction: "bnb-to-coin", practice: false });
              return;
            }
            if (coin.kind === "other") {
              // ETH Market 5: direct Uniswap ETH swap, never SOL/xchain.
              if (isEthMarketCoinId(coin.targetId)) {
                if (otherChains.status === "no-phrase") return setToast(NO_PHRASE_NOTE);
                setDetail(null);
                writePreference("mainnet");
                openMainnetEthSwap(coin.targetId, "buy");
                return;
              }
              // Exact big-native Buy with SOL: same SOL -> coin route as Swap, preselected.
              const route = coinDetailTradeRoute(coin);
              if (!route) return;
              if (otherChains.status === "no-phrase") return setToast(NO_PHRASE_NOTE);
              setDetail(null);
              writePreference("mainnet");
              openXchain(destinationForTarget(route.targetId));
              return;
            }
            if (coin.decimals === null) return;
            setDetail(null);
            writePreference("mainnet");
            openSwap(marketDoorBuyPlan({ symbol: coin.symbol, name: coin.name, mint: coin.mint, decimals: coin.decimals, priceUsd: coin.priceUsd, image: coin.icon }));
          }}
        />
      ) : null}
      <div id="incinerator" className="scroll-mt-4">
        <IncineratorCard />
      </div>
      {/* The wallet name chevron opens the switcher here, in place (Joe 2027-01-02):
          switching never detours through the wallet detail screen, and closing the
          sheet navigates nowhere. Add alone hands off to the add flow, which returns Home. */}
      {switching ? (
        <HomeWalletSwitcherSheet
          onClose={() => setSwitching(false)}
          onAdd={() => {
            setSwitching(false);
            requestHomeAddWallet();
            setMore("mainnet");
          }}
        />
      ) : null}
    </div>
  );
}

const OTHER_PRICE_MINTS = [...new Set([...MAINNET_OTHER_CHAINS.flatMap((coin) => (coin.priceMint ? [coin.priceMint] : [])), ...OTHER_ECOSYSTEM_COINS.flatMap((coin) => (coin.priceMint ? [coin.priceMint] : []))])];

/** Live market quotes for the pinned coins, keyed by mint. Fallback (placeholder) prices are skipped. */
function pinnedQuotes(market: ReturnType<typeof useMarket>): Record<string, { priceUsd: number | null; icon: string | null; change24hPct: number | null }> {
  const out: Record<string, { priceUsd: number | null; icon: string | null; change24hPct: number | null }> = {};
  for (const pin of MAINNET_PINNED) {
    const q = market.tokens[pin.symbol];
    if (q && q.source === "live") out[pin.mint] = { priceUsd: q.priceUsd ?? null, icon: q.image ?? null, change24hPct: q.change24hPct ?? null };
  }
  return out;
}
