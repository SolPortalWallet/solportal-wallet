// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, ChevronDown, CreditCard, RefreshCw, SlidersHorizontal } from "lucide-react";
import { PLATFORM_FEE_BPS, DEFAULT_SLIPPAGE_BPS, quoteDemo } from "@/lib/vela/jupiter";
import { formatAmt, formatUsd } from "@/lib/vela/format";
import { validCoinDecimals, validSolanaMint } from "@/lib/vela/coin-data";
import { capSolPriceUsd, withLivePrice } from "@/lib/vela/market";
import { intentBlocked, type TxIntent } from "@/lib/vela/provider";
import { useVisibility } from "@/lib/telegram/mode";
import { priorityFeeSol, useVela } from "@/lib/vela/store";
import {
  fromDemoQuote,
  impactLevel,
  isDustOutput,
  amountAfterTokenChange,
  parseSlippagePct,
  QUOTE_REFRESH_MS,
  rateLine,
  SLIPPAGE_PRESETS_BPS,
  slippageLabel,
  type SwapSide,
  uiToRaw,
} from "@/lib/vela/swap-quote";
import { pickerRowToToken, shortMint, type PickerRow } from "@/lib/vela/token-picker";
import { customTokenLookup, holdingKeyFor, tokenLookup, type CustomToken, type Token } from "@/lib/vela/tokens";
import { useMarket } from "@/lib/vela/use-market";
import { useSwapQuote } from "@/lib/vela/use-swap-quote";
import { useTokenMeta } from "@/lib/vela/use-token-meta";
import { Overlay, PrimaryButton, SectionLabel, TokenMark } from "@/components/vela/ui";
import { PracticeXchainPanel } from "@/components/vela/practice-xchain";
import { TON_ONLY_XCHAIN_ID, type XchainDestination } from "@/lib/vela/xchain-targets";
import { TokenPicker } from "@/components/vela/token-picker";
import { needsPlaygroundWallet, useWalletNetwork } from "@/lib/vela/network";
import { PlaygroundPrompt } from "@/components/vela/playground-prompt";
import { useMainnetHoldings } from "@/lib/vela/use-mainnet-holdings";
import {
  MAINNET_MAX_SLIPPAGE_BPS,
  normalizeAmountInput,
  preparedReviewMatches,
  solInputOverCap,
  SWAP_NETWORK_FEE_ESTIMATE_LAMPORTS,
  swapSolBudget,
  swapSolBudgetMessage,
  swapReviewIdentity,
  type SwapReviewIdentity,
  WSOL_MINT,
} from "@/lib/vela/mainnet-swap";
import { MAINNET_SWAP_CAP_SOL, OVER_SWAP_CAP_MESSAGE, RENT_EXEMPT_MIN_LAMPORTS, SWAP_CAP_LAMPORTS } from "@/lib/vela/mainnet-core";
import type { PreparedSwap, SwapAccountState } from "@/lib/vela/mainnet-swap-client";
import { MainnetBadge, MainnetUnlock, NetworkPill } from "@/components/vela/mainnet-ui";
import { MainnetSwapConfirm } from "@/components/vela/mainnet-swap-confirm";
import { chunkErrorText, importFresh } from "@/lib/vela/chunk-reload";
import { mainnetFeesEnabled } from "@/lib/vela/mainnet-fees";
import { HighRiskConfirm, TokenCheckCard, TokenCheckSheet, useTokenCheck } from "@/components/vela/token-check-ui";
import { coinSheetSellPair, provenCoinSheetBalances } from "@/lib/vela/solana-coin-sheet";
import { SolanaCoinSheet } from "@/components/vela/solana-coin-sheet";
import {
  PRACTICE_SWAP_SUBTITLE,
  practiceChartAllowed,
  practiceCoinSheetBalances,
} from "@/lib/vela/practice-pitch";
import { tokenByMint } from "@/lib/vela/tokens";
import {
  xchainOption2CardCls,
  xchainOption2CoinPillCls,
  xchainOption2MedallionCls,
  xchainOption2PercentCls,
} from "@/components/vela/xchain-panel-format";

function asSwapSideToken(token: Token): CustomToken {
  const custom = customTokenLookup(token.symbol);
  return { ...token, image: custom?.image ?? null, verified: custom ? custom.verified : true };
}

function defaultToken(symbol: string): CustomToken {
  return asSwapSideToken(tokenLookup(symbol) ?? tokenLookup("USDC")!);
}

export function SwapView() {
  const holdings = useVela((state) => state.holdings);
  const wallet = useVela((state) => state.wallet);
  const watchAddress = useVela((state) => state.watchAddress);
  const priority = useVela((state) => state.priority);
  const setSheet = useVela((state) => state.setSheet);
  const prefill = useVela((state) => state.swapPrefill);
  const clearSwapPrefill = useVela((state) => state.clearSwapPrefill);
  const openXchain = useVela((state) => state.openXchain);
  const setMore = useVela((state) => state.setMore);
  const cancelToHome = useVela((state) => state.cancelToHome);
  const swapAmountResetSeq = useVela((state) => state.swapAmountResetSeq);
  // Telegram mode: no "Add funds with card" (Buy is hidden there).
  const show = useVisibility();
  const telegram = show.tonHome;
  // Option 2 "Solomon Portal" (Joe-approved 2026-12-26): web regular Swap
  // only, Practice + mainnet twins. Telegram's Solana swap (Assets) keeps
  // its existing screen untouched. Visual/layout only — every handler,
  // quote, cap, fee and signer path below is unchanged.
  const option2 = !telegram;
  const amountRef = useRef<HTMLInputElement>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [inTok, setInTok] = useState<CustomToken>(() => defaultToken("SOL"));
  const [outTok, setOutTok] = useState<CustomToken>(() => defaultToken("USDC"));
  // After a Practice swap completes, Swap remounts empty instead of refilling
  // the default 1 under the user (Joe double-buy, 2026-12-29).
  const [amount, setAmount] = useState(() => (swapAmountResetSeq > 0 ? "" : "1"));
  const [picking, setPicking] = useState<null | "in" | "out">(null);
  const [slippageBps, setSlippageBps] = useState(DEFAULT_SLIPPAGE_BPS);
  const [showSettings, setShowSettings] = useState(false);
  /** Playground "Swap to other chains" practice sheet: undefined = closed, null = open on the default coin. */
  const [practiceXchain, setPracticeXchain] = useState<XchainDestination | null | undefined>(undefined);
  const closePracticeXchain = () => { setPracticeXchain(undefined); cancelToHome(); };
  const market = useMarket();
  const net = useWalletNetwork();
  const onMainnet = net.network === "mainnet";
  const mainnetHoldings = useMainnetHoldings(onMainnet ? net.mainnetAddress : null);
  // The prepared review carries the exact identity and side labels it was
  // prepared for (#326): never a bare transaction the current screen labels.
  const [prepared, setPrepared] = useState<{
    swap: PreparedSwap;
    identity: SwapReviewIdentity;
    input: { symbol: string; mint: string; decimals: number };
    output: { symbol: string; mint: string; decimals: number };
  } | null>(null);
  const latestReviewRef = useRef<SwapReviewIdentity | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [mainnetError, setMainnetError] = useState<string | null>(null);
  const [accountState, setAccountState] = useState<SwapAccountState | null>(null);
  // If the account check can't be read, review stays possible: the simulation still catches a shortfall.
  const [accountStateFailed, setAccountStateFailed] = useState(false);
  // Mint-account proof for the exact pair on screen; a different pair is never proven by it.
  const [mintCheck, setMintCheck] = useState<{ key: string; error: string | null } | null>(null);
  const [mintCheckTick, setMintCheckTick] = useState(0);
  const mainnetAddress = onMainnet ? net.mainnetAddress : null;
  // Token Check: CoinGecko on-chain safety check of the token being received.
  const tokenCheck = useTokenCheck(outTok.mint);
  const [checkOpen, setCheckOpen] = useState(false);
  // Coin sheet (2026-12-16): bound to the exact receive mint it opened for, or closed.
  const [chartMint, setChartMint] = useState<string | null>(null);
  const [riskPrompt, setRiskPrompt] = useState(false);
  const [riskAckMint, setRiskAckMint] = useState<string | null>(null);
  const highRisk = tokenCheck.kind === "done" && tokenCheck.result.verdict.level === "high" ? tokenCheck.result : null;
  const accountsKey = mainnetHoldings.tokens.length;

  // Which token accounts this pair would have to open (fee account, output account, wSOL wrap), read before review.
  useEffect(() => {
    setAccountState(null);
    setAccountStateFailed(false);
    if (!mainnetAddress) return;
    let live = true;
    void importFresh(() => import("@/lib/vela/mainnet-swap-client"))
      .then((m) => m.swapAccountState(mainnetAddress, inTok.mint, outTok.mint))
      .then(
        (v) => live && setAccountState(v),
        () => live && setAccountStateFailed(true),
      );
    return () => {
      live = false;
    };
  }, [mainnetAddress, inTok.mint, outTok.mint, accountsKey]);

  const pairKey = `${inTok.mint}|${inTok.decimals}|${outTok.mint}|${outTok.decimals}`;
  // Mainnet: both mint accounts are read before any quote math; unknown or mismatched
  // decimals block the swap. Native SOL is the explicit special case in the checker.
  // Playground stays simulated, so demo tokens need no mainnet mint.
  useEffect(() => {
    if (!onMainnet) return;
    let live = true;
    const key = pairKey;
    void importFresh(() => import("@/lib/vela/mainnet-swap-client"))
      .then((m) =>
        m.verifySwapMintDecimals([
          { mint: inTok.mint, symbol: inTok.symbol, decimals: inTok.decimals },
          { mint: outTok.mint, symbol: outTok.symbol, decimals: outTok.decimals },
        ]),
      )
      .then(
        () => live && setMintCheck({ key, error: null }),
        (e: unknown) => live && setMintCheck({ key, error: e instanceof Error ? e.message : "These coins' decimals couldn't be proven." }),
      );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onMainnet, pairKey, mintCheckTick]);

  useEffect(() => {
    if (!prefill) return;
    const resolve = (symbol: string): CustomToken | null => {
      const meta = prefill.token;
      const known = tokenLookup(symbol);
      // A coin that only shares a symbol with a known token (another "TSLA") keeps its own mint.
      if (known && (!meta || meta.symbol !== symbol || meta.mint === known.mint)) return asSwapSideToken(known);
      if (!meta || meta.symbol !== symbol || !validSolanaMint(meta.mint) || validCoinDecimals(meta.decimals) === null) return null;
      return {
        symbol: holdingKeyFor(meta.symbol, meta.mint),
        name: meta.name,
        mint: meta.mint,
        decimals: meta.decimals,
        priceUsd: meta.priceUsd ?? 0,
        standard: "spl",
        image: meta.image ?? null,
        verified: false,
      };
    };
    if (prefill.buy) {
      // Buy from a coin sheet: pay with the chosen SOL/USDC, receive the coin, type an amount.
      const coin = resolve(prefill.output);
      if (!coin && prefill.token) {
        setAmount(""); // blocked never leaves the default 1 under the toast
        useVela.getState().setToast("That coin's mint or decimals couldn't be proven, so Swap is blocked.");
      }
      if (coin) {
        setOutTok(coin);
        setInTok(defaultToken(prefill.input));
        setAmount("");
        setFocusTick((tick) => tick + 1);
      }
      clearSwapPrefill();
      return;
    }
    if (prefill.sell) {
      // Sell from the Market coin sheet: the exact mint on screen pays.
      // The token must prove its mint and decimals, resolve to that same
      // mint and decimals (a same-symbol known token is never substituted),
      // and the receive side must be #326's pinned SOL/USDC for that mint.
      // Any failure blocks with a toast — never a substitute pair, never
      // the generic branch's sandbox-holdings flip.
      const meta = prefill.token;
      const coin = meta ? resolve(meta.symbol) : null;
      const pair = meta && validSolanaMint(meta.mint) ? coinSheetSellPair(meta.mint) : null;
      const receive = pair ? defaultToken(pair.receiveSymbol) : null;
      if (
        !meta ||
        !coin ||
        !pair ||
        !receive ||
        validCoinDecimals(meta.decimals) === null ||
        coin.mint !== meta.mint ||
        coin.decimals !== meta.decimals ||
        pair.payMint !== meta.mint ||
        receive.mint !== pair.receiveMint ||
        prefill.output !== pair.receiveSymbol
      ) {
        setAmount(""); // blocked never leaves the default 1 under the toast
        useVela.getState().setToast("That coin's mint or decimals couldn't be proven, so Swap is blocked.");
      } else {
        setInTok(coin);
        setOutTok(receive);
        setAmount("");
        setFocusTick((tick) => tick + 1);
      }
      clearSwapPrefill();
      return;
    }
    const first = resolve(prefill.input);
    const wanted = resolve(prefill.output);
    // A tapped coin that fails mint/decimals proof is never silently swapped for USDC.
    if (prefill.token && prefill.token.symbol === prefill.output && !wanted) {
      useVela.getState().setToast("That coin's mint or decimals couldn't be proven, so Swap is blocked.");
      clearSwapPrefill();
      return;
    }
    const second = wanted ?? defaultToken("USDC");
    if (first && (useVela.getState().holdings[first.symbol] ?? 0) > 0) {
      setInTok(first);
      setOutTok(second.mint === first.mint ? defaultToken(first.symbol === "USDC" ? "SOL" : "USDC") : second);
      setAmount((a) => amountAfterTokenChange({ change: "pick-in", payTokenChanged: true, amount: a }));
    } else if (first) {
      // Not held: buy it instead, paying with USDC (or SOL when buying USDC).
      setOutTok(first);
      setInTok(defaultToken(first.symbol === "USDC" ? "SOL" : "USDC"));
      setAmount((a) => amountAfterTokenChange({ change: "pick-in", payTokenChanged: true, amount: a }));
    }
    clearSwapPrefill();
  }, [prefill, clearSwapPrefill]);

  useEffect(() => {
    if (focusTick) amountRef.current?.focus();
  }, [focusTick]);

  // Practice swap approved (Joe, 2026-12-29): clear the amount behind the
  // approved sheet so it cannot be re-bought by accident. Skip the mount
  // value; only a bump after approve clears.
  const seenAmountResetSeq = useRef(swapAmountResetSeq);
  useEffect(() => {
    if (swapAmountResetSeq === seenAmountResetSeq.current) return;
    seenAmountResetSeq.current = swapAmountResetSeq;
    setAmount("");
  }, [swapAmountResetSeq]);

  const meta = useTokenMeta([inTok.mint, outTok.mint]);
  // A coin opened from a sheet starts unverified; Jupiter's metadata settles it, as in the token picker.
  const outUnverified = outTok.verified === false && meta[outTok.mint]?.verified !== true;
  const inLive = withLivePrice(inTok, market.tokens[inTok.symbol]);
  const outLive = withLivePrice(outTok, market.tokens[outTok.symbol]);
  const inSide: SwapSide = { symbol: inTok.symbol, mint: inTok.mint, decimals: inTok.decimals, priceUsd: inLive.priceUsd };
  const outSide: SwapSide = { symbol: outTok.symbol, mint: outTok.mint, decimals: outTok.decimals, priceUsd: outLive.priceUsd };
  const amountIn = Number(amount);

  const rawIn = uiToRaw(amount, inTok.decimals);
  const currentReview = onMainnet
    ? swapReviewIdentity({
        user: net.keypair?.publicKey.toBase58() ?? null,
        inputMint: inTok.mint,
        inputDecimals: inTok.decimals,
        outputMint: outTok.mint,
        outputDecimals: outTok.decimals,
        amountRaw: rawIn,
        slippageBps,
      })
    : null;
  latestReviewRef.current = currentReview;
  // Render gate first: a prepared review for any other pair/amount/slippage/
  // wallet is never signable, whatever order state and promises interleaved in.
  const shownPrepared = prepared && preparedReviewMatches(prepared.identity, currentReview) ? prepared : null;
  useEffect(() => {
    // And it cannot lurk: once the screen leaves its identity it is dropped,
    // so re-entering the same pair later never revives an old review.
    if (prepared && !preparedReviewMatches(prepared.identity, currentReview)) setPrepared(null);
  }, [prepared, currentReview]);
  const mintError = onMainnet && mintCheck?.key === pairKey ? mintCheck.error : null;
  const mintProven = !onMainnet || (mintCheck?.key === pairKey && !mintCheck.error);
  const { quote, status, error, secondsLeft, refresh, pending } = useSwapQuote({
    input: mintProven ? inSide : null,
    output: mintProven ? outSide : null,
    amountText: amount,
    slippageBps,
    // The confirm sheet has its own prepared quote; refreshing this one underneath it only
    // re-renders the screen while the user swipes.
    paused: Boolean(shownPrepared),
    fallback: () => {
      if (!(amountIn > 0) || !(inLive.priceUsd > 0) || !(outLive.priceUsd > 0)) return null;
      const demo = quoteDemo(inLive, outLive, amountIn, wallet?.address ?? "Sandbox", { prioritization: priority, slippageBps });
      return demo ? fromDemoQuote(demo, amountIn, slippageBps) : null;
    },
  });

  const mainnetBalanceOf = (mint: string): number => {
    if (mint === WSOL_MINT) return (mainnetHoldings.solLamports ?? 0) / 1e9;
    return mainnetHoldings.tokens.filter((t) => t.mint === mint).reduce((sum, t) => sum + t.uiAmount, 0);
  };
  const balance = onMainnet ? mainnetBalanceOf(inTok.mint) : (holdings[inTok.symbol] ?? 0);
  const noFunds = onMainnet
    ? mainnetHoldings.solLamports === 0 && inTok.mint === WSOL_MINT
    : Boolean(wallet) && !watchAddress && !((holdings.SOL ?? 0) > 0) && !((holdings.USDC ?? 0) > 0) && (inTok.symbol === "SOL" || inTok.symbol === "USDC");
  const outBalance = onMainnet ? mainnetBalanceOf(outTok.mint) : (holdings[outTok.symbol] ?? 0);
  const viewOnly = !onMainnet && Boolean(watchAddress);
  const shown = quote && !pending ? quote : null;
  const tooMuch = amountIn > balance + 1e-8;
  // Dust output (a few base units or < $0.001): "Amount too small to swap"; price impact is meaningless there.
  const dust = Boolean(shown) && amountIn > 0 && !tooMuch && isDustOutput(shown?.outUi ?? 0, outTok.decimals, outLive.priceUsd);
  const overCapIn = onMainnet && solInputOverCap(inTok.mint, rawIn);
  const slippageTooHigh = onMainnet && slippageBps > MAINNET_MAX_SLIPPAGE_BPS;
  const inIsSol = inTok.mint === WSOL_MINT;
  const solBalanceLamports = mainnetHoldings.solLamports;
  const budget =
    onMainnet && accountState && solBalanceLamports !== null
      ? swapSolBudget({
          balanceLamports: solBalanceLamports,
          amountLamports: inIsSol && rawIn ? Number(rawIn) : 0,
          ...accountState,
          networkFeeLamports: SWAP_NETWORK_FEE_ESTIMATE_LAMPORTS,
          rentMinLamports: RENT_EXEMPT_MIN_LAMPORTS,
        })
      : null;
  const budgetMsg =
    budget && amountIn > 0 && !tooMuch ? swapSolBudgetMessage(budget, { balanceLamports: solBalanceLamports ?? 0, rentMinLamports: RENT_EXEMPT_MIN_LAMPORTS }, inIsSol) : null;
  const mainnetLocked = onMainnet && !net.unlocked;
  const blocked = onMainnet
    ? mainnetLocked ||
      !mintProven ||
      !shown ||
      tooMuch ||
      overCapIn ||
      slippageTooHigh ||
      preparing ||
      mainnetHoldings.solLamports === null ||
      (!budget && !accountStateFailed) ||
      Boolean(budgetMsg) ||
      dust
    : viewOnly || !wallet || !shown || tooMuch || dust;
  // A balance problem or dust outranks the price-impact warning.
  const impact = shown && !dust && !tooMuch ? impactLevel(shown.impactPct) : "ok";
  const outPrice = outLive.priceUsd > 0 ? outLive.priceUsd : shown && shown.outUi > 0 ? (shown.inUi * inLive.priceUsd) / (shown.outUi + shown.feeUi) : 0;
  const inUsd = amountIn > 0 ? amountIn * inLive.priceUsd : 0;
  const outUsd = shown ? shown.outUi * outPrice : 0;

  async function reviewMainnet() {
    if (!currentReview || preparing) return;
    // Captured before the first await: everything below is built from these
    // values, and the result is dropped if the screen has moved on by then.
    const identity = currentReview;
    const input = { symbol: inTok.symbol, mint: inTok.mint, decimals: inTok.decimals };
    const output = { symbol: outTok.symbol, mint: outTok.mint, decimals: outTok.decimals };
    setPreparing(true);
    setMainnetError(null);
    try {
      const { prepareMainnetSwap, verifySwapMintDecimals } = await importFresh(() => import("@/lib/vela/mainnet-swap-client"));
      // Fresh mint read at review time too, not only the pair check that gated the quote.
      await verifySwapMintDecimals([input, output]);
      // Audit M5: the beta cap is only checked against a live SOL price, never the built-in table.
      const solPrice = capSolPriceUsd(market);
      const swap = await prepareMainnetSwap({
        inputMint: identity.inputMint,
        outputMint: identity.outputMint,
        amountRaw: identity.amountRaw,
        slippageBps: identity.slippageBps,
        user: identity.user,
        solPriceUsd: solPrice,
      });
      // Late result for a pair the user already left: discarded silently.
      // The render gate above is the backstop for any interleaving the ref
      // has not seen yet.
      if (preparedReviewMatches(identity, latestReviewRef.current)) setPrepared({ swap, identity, input, output });
    } catch (e) {
      if (preparedReviewMatches(identity, latestReviewRef.current))
        setMainnetError(chunkErrorText(e) ?? (e instanceof Error ? e.message : "Couldn't prepare the swap."));
    } finally {
      setPreparing(false);
    }
  }

  function review() {
    if (onMainnet) {
      void reviewMainnet();
      return;
    }
    if (!shown || !wallet) return;
    const isNew = !tokenLookup(outTok.symbol);
    const intent: TxIntent = {
      kind: "swap",
      origin: "https://solportal.wallet",
      site: "SolPortal Swap",
      verified: true,
      title: `Swap ${inTok.symbol} for ${outTok.symbol}`,
      input: inTok.symbol,
      output: outTok.symbol,
      amountIn,
      amountOut: shown.outUi,
      feeUsd: shown.feeUsd,
      networkFeeSol: priorityFeeSol(priority),
      outputToken: isNew ? { ...outTok, priceUsd: outPrice, verified: !outUnverified } : undefined,
      effects: [
        { symbol: inTok.symbol, delta: -amountIn, usd: -inUsd },
        { symbol: outTok.symbol, delta: shown.outUi, usd: (shown.outUi) * outPrice },
      ],
      authorities: [],
      warnings: [
        {
          level: "info",
          title: `${PLATFORM_FEE_BPS} bps platform fee · simulated`,
          detail: `${formatAmt(shown.feeUi, 6)} ${shown.feeSymbol} would go to the SolPortal cold wallet on mainnet. Practice does not collect it.`,
        },
      ],
    };
    if (shown.source === "estimated") {
      intent.warnings.unshift({ level: "warn", title: "Estimated quote", detail: "Jupiter's live quote was unavailable, so amounts come from the local price table." });
    }
    if (impact !== "ok") {
      intent.warnings.unshift({
        level: impact === "danger" ? "critical" : "warn",
        title: `Price impact ${shown.impactPct.toFixed(2)}%`,
        detail: "This trade moves the pool price. Try a smaller amount.",
      });
    }
    if (outUnverified) {
      intent.warnings.unshift({ level: "warn", title: "Unverified token", detail: `Jupiter does not mark ${outTok.symbol} as verified. Check the mint ${shortMint(outTok.mint)}.` });
    }
    const reason = intentBlocked(intent, holdings);
    if (reason) {
      intent.warnings = [{ level: "critical", title: reason, detail: "Reduce the amount or pick another token." }, ...intent.warnings];
    }
    setSheet({ kind: "sign", intent });
  }

  /** High-risk receive tokens need one extra, explicit confirm per token before the normal review. */
  function startReview() {
    if (highRisk && riskAckMint !== outTok.mint) {
      setRiskPrompt(true);
      return;
    }
    review();
  }

  function pick(row: PickerRow) {
    const token = pickerRowToToken(row, tokenLookup);
    if (picking === "in") {
      if (token.mint === outTok.mint) setOutTok(inTok);
      setInTok(token);
      setAmount((a) => amountAfterTokenChange({ change: "pick-in", payTokenChanged: token.mint !== inTok.mint, amount: a }));
    } else if (picking === "out") {
      if (token.mint === inTok.mint) {
        if ((holdings[outTok.symbol] ?? 0) > 0) setInTok(outTok);
        else setInTok(defaultToken(token.symbol === "USDC" ? "SOL" : "USDC"));
        setAmount((a) => amountAfterTokenChange({ change: "pick-out", payTokenChanged: true, amount: a }));
      }
      setOutTok(token);
    }
    setPicking(null);
  }

  function flip() {
    const nextIn = outTok;
    setOutTok(inTok);
    setInTok(nextIn);
    setAmount(
      amountAfterTokenChange({
        change: "flip",
        payTokenChanged: nextIn.mint !== inTok.mint,
        amount,
        quotedOutUi: shown?.outUi ?? null,
        quotedOutDust: dust,
        nextPayDecimals: nextIn.decimals,
        nextPayBalance: onMainnet ? mainnetBalanceOf(nextIn.mint) : (holdings[nextIn.symbol] ?? 0),
      }),
    );
  }

  /**
   * Sticky Sell in the coin sheet: the exact coin on screen becomes the pay
   * side, SOL the receive side (USDC when selling SOL), amount cleared.
   * Mint proof, quote, caps, fees and signer then run exactly as they do
   * for a pair picked by hand. Buy just closes the sheet, Swap unchanged.
   */
  function sellFromSheet() {
    const pair = coinSheetSellPair(outTok.mint);
    const receive = defaultToken(pair.receiveSymbol);
    if (pair.payMint !== outTok.mint || receive.mint !== pair.receiveMint) return;
    setInTok(outTok);
    setOutTok(receive);
    setAmount("");
    setChartMint(null);
  }

  const statusLabel =
    status === "live" ? "Live" : status === "estimated" ? "Estimated" : status === "loading" || pending ? "Fetching quote…" : "Enter an amount";

  // Playground side with no Playground wallet (mainnet-only device): no demo balances to swap.
  // Telegram waits for the network too, so a sandbox swap screen never flashes there.
  if (!net.ready && (telegram || (!wallet && !watchAddress))) return <div className="px-5 pt-5 pb-6" />;
  if (needsPlaygroundWallet({ network: net.network, sandboxWallet: Boolean(wallet), watching: Boolean(watchAddress) }))
    return (
      <div className="px-5 pt-5 pb-6">
        <SectionLabel>Jupiter</SectionLabel>
        <div className="mt-1 mb-4 flex items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">Swap</h1>
          {net.showPill ? <NetworkPill network={net.network} onChange={net.setNetwork} /> : null}
        </div>
        <PlaygroundPrompt detail="Playground swaps use simulated balances. Create a Playground wallet, or switch back to Mainnet to swap real tokens." mainnet={Boolean(net.vault)} />
      </div>
    );

  return (
    <div
      data-testid={option2 ? "regular-swap-option2" : undefined}
      className={
        option2
          ? "regular-swap-frame relative m-2 rounded-[28px] border-[1.5px] border-[#ffd21f]/90 bg-black px-4 pt-4 pb-32 shadow-[inset_0_0_0_5px_#000,inset_0_0_0_6px_rgba(255,210,31,0.32)]"
          : "px-5 pt-5 pb-6"
      }
    >
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2">
          {option2 ? (
            <>
              <span className="text-xs font-extrabold tracking-[0.26em] text-[#e9dfba] uppercase">Jupiter</span>
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border-[1.5px] border-[#ffd21f] bg-[#171204] px-2.5 py-1 text-[10px] font-black tracking-[0.18em] text-[#ffd21f] uppercase">
                <span className="size-1.5 rounded-full bg-[#ffd21f]" aria-hidden />
                {onMainnet ? "Mainnet" : "Practice"}
              </span>
            </>
          ) : (
            <>
              <SectionLabel>Jupiter</SectionLabel>
              {onMainnet ? <MainnetBadge label="Mainnet" /> : null}
            </>
          )}
        </span>
        <button
          type="button"
          aria-expanded={showSettings}
          aria-label="Slippage settings"
          onClick={() => setShowSettings((open) => !open)}
          className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs ${
            option2
              ? "border-[#ffd21f]/60 bg-[#0d0c07] font-bold text-[#f3e9c8]"
              : showSettings
                ? "border-accent text-accent"
                : "border-line text-fg"
          }`}
        >
          <SlidersHorizontal className={`size-3.5 ${option2 ? "text-[#ffd21f]" : ""}`} />
          Slippage {slippageLabel(slippageBps)}
        </button>
      </div>
      {option2 ? (
        <div className="relative mt-3 overflow-hidden rounded-[20px] border-[1.5px] border-[#ffd21f] bg-[#0a0903]">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 bg-[repeating-radial-gradient(circle_at_84%_46%,transparent_0_17px,rgba(255,210,31,0.13)_17px_18px,transparent_18px_34px)]"
          />
          <img
            src="/ecosystem-solomon.svg"
            alt=""
            aria-hidden
            draggable={false}
            className="pointer-events-none absolute top-0 right-0 h-full w-[150px] object-cover object-[50%_18%] [mask-image:linear-gradient(90deg,transparent_0%,black_40%)] [-webkit-mask-image:linear-gradient(90deg,transparent_0%,black_40%)]"
          />
          <span aria-hidden className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,#050505_38%,rgba(5,5,5,0.72)_62%,rgba(5,5,5,0)_90%)]" />
          <span
            aria-hidden
            className="absolute top-0 left-1/2 grid h-[15px] w-[26px] -translate-x-1/2 place-items-center bg-[#ffd21f] text-[8px] font-black text-black [clip-path:polygon(18%_0,82%_0,100%_100%,0_100%)]"
          >
            ◆
          </span>
          <div className="relative px-4 py-3.5 pr-[104px]">
            <p className="text-[11px] font-extrabold tracking-[0.34em] text-[#ffd21f]">◆ SOLPORTAL</p>
            <h1 className="mt-1 text-[34px] leading-[1.05] font-extrabold tracking-tight text-white">Swap</h1>
            <p className="mt-1 text-xs leading-snug font-semibold text-[#e9e2cb]">
              {onMainnet ? `Real swaps on Solana mainnet · up to ${MAINNET_SWAP_CAP_SOL} SOL per swap` : PRACTICE_SWAP_SUBTITLE}
            </p>
            {net.showPill ? (
              <div className="mt-2">
                <NetworkPill network={net.network} onChange={net.setNetwork} />
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="mt-1 flex items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">Swap</h1>
          {net.showPill ? <NetworkPill network={net.network} onChange={net.setNetwork} /> : null}
        </div>
      )}
      {net.vault && !onMainnet ? (
        <button
          type="button"
          onClick={() => net.setNetwork("mainnet")}
          className="mt-2 flex w-full items-center justify-between gap-2 rounded-control border border-[#e0b86a]/50 bg-[#e0b86a]/10 px-3 py-2 text-left text-xs text-[#e0b86a]"
        >
          <span>Sandbox swap · simulated. Tap to use your Mainnet Wallet.</span>
          <span className="shrink-0 font-mono font-semibold tracking-widest uppercase">Mainnet</span>
        </button>
      ) : null}
      {option2 ? null : (
        <p className="mt-1 text-sm text-muted">
          {onMainnet ? `Real swaps on Solana mainnet · up to ${MAINNET_SWAP_CAP_SOL} SOL per swap` : PRACTICE_SWAP_SUBTITLE}
        </p>
      )}

      {!telegram && !onMainnet && wallet && !watchAddress ? (
        <button
          type="button"
          data-testid="xchain-practice-open"
          onClick={() => setPracticeXchain(null)}
          className="mt-2 flex w-full items-center justify-between gap-2 rounded-control border border-line bg-surface px-3 py-2 text-left text-xs text-fg"
        >
          <span>Swap to other chains (TON, Ethereum, BNB, Bitcoin)</span>
          <span className="shrink-0 font-mono font-semibold tracking-widest text-[#e0b86a] uppercase">Practice</span>
        </button>
      ) : null}

      {showSettings ? <SlippagePanel bps={slippageBps} onChange={setSlippageBps} option2={option2} /> : null}
      {slippageTooHigh ? <p className="mt-2 text-xs text-danger">Mainnet beta allows up to {slippageLabel(MAINNET_MAX_SLIPPAGE_BPS)} slippage.</p> : null}

      {onMainnet && net.vault && !net.unlocked ? (
        <MainnetUnlock purpose="swap on mainnet" />
      ) : onMainnet ? null : watchAddress ? (
        <p className="mt-4 rounded-card border border-line bg-surface p-4 text-sm text-pretty text-muted">
          View only. Approvals stay in the sandbox wallet and do not touch the watched account.
        </p>
      ) : !wallet ? (
        <p className="mt-4 rounded-card border border-line bg-surface p-4 text-sm text-pretty text-muted">
          Create a sandbox wallet to try a simulated swap.
        </p>
      ) : null}

      <div className="relative mt-4">
        <TokenField
          option2={option2}
          label="You pay"
          inputRef={amountRef}
          token={inTok}
          icon={inTok.image ?? meta[inTok.mint]?.icon}
          amount={amount}
          onAmount={(v) => setAmount(normalizeAmountInput(v))}
          hint={`Balance ${formatAmt(balance, 4)} ${inTok.symbol}`}
          usd={inUsd}
          onPick={() => setPicking("in")}
          onPercent={(pct) => {
            // Max this pair can spend: for SOL, keep room for account setup, the wSOL wrap, fees and the rent minimum.
            let maxUi: number;
            if (onMainnet && inTok.mint === WSOL_MINT) {
              // Before the account check lands, keep room for two token-account rents plus fees.
              const affordable = budget ? budget.maxAmountLamports / 1e9 : Math.max(0, balance - 0.0045);
              maxUi = Math.max(0, Math.min(SWAP_CAP_LAMPORTS / 1e9, affordable));
            } else {
              maxUi = Math.max(0, inTok.symbol === "SOL" ? balance - 0.01 : balance);
            }
            // A share of the balance, never above what can actually be spent.
            const want = pct >= 100 ? maxUi : Math.min(maxUi, (balance * pct) / 100);
            const dp = Math.min(onMainnet && inTok.mint === WSOL_MINT ? 6 : 9, inTok.decimals);
            const factor = 10 ** dp;
            const floored = Math.floor(want * factor) / factor;
            // Plain decimals: String(5e-7) would put "5e-7" in the field.
            setAmount(floored > 0 ? floored.toFixed(dp).replace(/\.?0+$/, "") : "0");
            if (!(floored > 0) && balance > 0) {
              useVela.getState().setToast(
                onMainnet && inTok.mint === WSOL_MINT ? "Not enough SOL left after account setup and network fees." : "Balance too small to split.",
              );
            }
          }}
        />
        <button
          type="button"
          aria-label="Flip pair"
          className={option2 ? xchainOption2MedallionCls : "absolute top-1/2 left-1/2 z-10 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-line bg-bg text-accent"}
          onClick={flip}
        >
          <ArrowDown className="size-4" />
        </button>
        <div className="h-2" />
        <TokenField
          option2={option2}
          label="You receive"
          token={outTok}
          icon={outTok.image ?? meta[outTok.mint]?.icon}
          amount={shown ? formatAmt(shown.outUi, 6) : pending || status === "loading" ? "…" : "0"}
          readOnly
          hint={shown ? `Min ${formatAmt(shown.minOutUi, 6)} after slippage` : `Balance ${formatAmt(outBalance, 4)} ${outTok.symbol}`}
          usd={outUsd}
          onPick={() => setPicking("out")}
          action={
            telegram || !(onMainnet || practiceChartAllowed({ telegram, network: net.network, hasPracticeWallet: Boolean(wallet), watching: Boolean(watchAddress) })) ? null : (
              <button
                type="button"
                data-testid="swap-coin-chart"
                aria-label={`Chart for ${outTok.symbol}`}
                onClick={() => setChartMint(outTok.mint)}
                className={
                  option2
                    ? "inline-flex h-8 shrink-0 items-center rounded-full bg-[#ffd21f] px-4 text-xs font-black text-black shadow-[0_0_0_3px_rgba(255,210,31,0.16)]"
                    : "inline-flex h-9 shrink-0 items-center rounded-full border border-[#e0b86a]/60 bg-[#e0b86a]/10 px-3.5 text-xs font-black text-[#e0b86a] active:bg-[#e0b86a]/20"
                }
              >
                Chart
              </button>
            )
          }
        />
      </div>

      {noFunds && show.buy ? (
        <button
          type="button"
          onClick={() => setMore("buy")}
          className="mt-3 flex w-full items-center gap-3 rounded-card border border-accent/40 bg-accent/10 px-3 py-2.5 text-left text-sm"
        >
          <CreditCard className="size-4 shrink-0 text-accent" />
          <span className="min-w-0 flex-1 text-pretty">{onMainnet ? "No SOL in your Mainnet Wallet." : "No SOL to swap."}</span>
          <span className="shrink-0 font-medium text-accent">Add funds with card</span>
        </button>
      ) : null}

      {outUnverified ? (
        <p className="mt-3 flex items-center gap-2 rounded-card border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-300">
          <AlertTriangle className="size-3.5 shrink-0" />
          <span className="min-w-0">
            Unverified – check the mint <span className="font-mono">{shortMint(outTok.mint)}</span>
          </span>
        </p>
      ) : null}

      <div className={option2 ? "[&_.tc-panel]:border-[#ffd21f]/70" : undefined}>
        <TokenCheckCard state={tokenCheck} symbol={outTok.symbol} onDetails={() => setCheckOpen(true)} onRetry={tokenCheck.retry} />
      </div>

      <div className="mt-3 flex items-center justify-between gap-3 px-1 text-xs">
        <span className="inline-flex min-w-0 items-center gap-2">
          <span
            className={`size-2 shrink-0 rounded-full ${status === "live" ? "animate-pulse bg-emerald-400" : status === "estimated" ? "bg-amber-400" : "bg-muted"}`}
          />
          <span className={status === "estimated" ? "text-amber-300" : "text-muted"}>{statusLabel}</span>
          {shown ? <span className="truncate text-fg">{rateLine(inTok.symbol, outTok.symbol, shown.rate)}</span> : null}
        </span>
        {secondsLeft !== null && amountIn > 0 ? (
          <button type="button" onClick={() => void refresh()} aria-label={`Refresh quote, refreshing in ${secondsLeft}s`} className="inline-flex shrink-0 items-center gap-1.5 text-muted">
            <CountdownRing seconds={secondsLeft} />
            <RefreshCw className="size-3.5" />
          </button>
        ) : null}
      </div>
      {status === "estimated" && error ? <p className="mt-1 px-1 text-xs text-amber-300/80">Live quote unavailable ({error}). Showing an estimate.</p> : null}

      {shown ? (
        <dl className={option2 ? `mt-3 space-y-1.5 text-[13px] ${xchainOption2CardCls}` : "mt-3 space-y-2 rounded-card border border-line bg-surface p-4 text-sm"}>
          <Row k="Route" v={shown.route} />
          <Row
            k="Price impact"
            v={dust ? "—" : `${shown.impactPct < 0.01 ? "<0.01" : shown.impactPct.toFixed(2)}%`}
            tone={impact === "danger" ? "text-danger" : impact === "warn" ? "text-amber-300" : undefined}
          />
          <Row k="Min after slippage" v={`${formatAmt(shown.minOutUi, 6)} ${outTok.symbol}`} />
          <Row k="Slippage" v={slippageLabel(slippageBps)} />
          <Row
            tone={option2 ? "font-bold text-[#ffd21f]" : undefined}
            k="Platform fee"
            v={onMainnet ? (mainnetFeesEnabled() ? "0.85% on SOL / USDC / USDT pairs" : "None") : `${PLATFORM_FEE_BPS} bps · ${formatUsd(shown.feeUsd)} · simulated, not collected`}
          />
          {onMainnet ? null : <Row k="Fee mint" v={shown.feeSymbol} />}
          <Row k="Fee recipient" v="SolPortal cold wallet" />
        </dl>
      ) : null}

      {dust ? (
        <p className="mt-3 flex items-start gap-2 rounded-card border border-line p-3 text-xs text-muted" role="status">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          Amount too small to swap. The output is dust, so try a larger amount.
        </p>
      ) : shown && impact !== "ok" ? (
        <p className={`mt-3 flex items-start gap-2 rounded-card border p-3 text-xs ${impact === "danger" ? "border-danger/40 text-danger" : "border-amber-400/40 text-amber-300"}`}>
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          Price impact is high for this amount, so you'd receive less than the market rate. A smaller amount may get a better price.
        </p>
      ) : null}

      {budgetMsg ? (
        <p className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-pretty text-danger" role="alert">
          {budgetMsg}
        </p>
      ) : null}
      {mintError ? (
        <p className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-pretty text-danger" role="alert">
          {mintError}{" "}
          <button type="button" className="font-semibold underline" onClick={() => setMintCheckTick((tick) => tick + 1)}>
            Check again
          </button>
        </p>
      ) : null}
      {mainnetError ? <p className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger" role="alert">{mainnetError}</p> : null}
      <div className="mt-4">
        <PrimaryButton disabled={blocked} onClick={startReview} className={option2 ? "rounded-full font-extrabold" : undefined} style={option2 ? { background: "#ffd21f", color: "#000" } : undefined}>
          {onMainnet
            ? mainnetLocked
              ? "Unlock to swap"
              : overCapIn
                ? OVER_SWAP_CAP_MESSAGE
                : tooMuch
                  ? "Not enough balance"
                  : !(amountIn > 0)
                    ? "Enter an amount"
                    : budgetMsg
                      ? "Not enough SOL"
                      : dust
                      ? "Amount too small to swap"
                      : preparing
                      ? "Simulating…"
                      : mintError
                        ? "Decimals unproven"
                        : !mintProven
                          ? "Checking mints…"
                          : !shown
                            ? "Fetching quote…"
                            : "Review mainnet swap"
            : viewOnly
              ? "View only"
              : tooMuch
                ? "Not enough balance"
                : !(amountIn > 0)
                  ? "Enter an amount"
                  : !shown
                    ? "Fetching quote…"
                    : dust
                      ? "Amount too small to swap"
                      : "Review swap"}
        </PrimaryButton>
      </div>

      {shownPrepared ? (
        <MainnetSwapConfirm
          prepared={shownPrepared.swap}
          input={shownPrepared.input}
          output={shownPrepared.output}
          onClose={() => { setPrepared(null); cancelToHome(); }}
          onRefresh={() => {
            setPrepared(null);
            void reviewMainnet();
          }}
          onFinished={() => {
            setPrepared(null);
            setAmount("");
            void mainnetHoldings.refresh();
            window.setTimeout(() => void mainnetHoldings.refresh(), 4000);
            cancelToHome();
          }}
        />
      ) : null}

      {!telegram && practiceXchain !== undefined && !onMainnet ? (
        <Overlay label="Swap to other chains (practice)" surface="plain" onClose={closePracticeXchain}>
          <PracticeXchainPanel simulatedSol={holdings.SOL ?? 0} initialTarget={practiceXchain ?? undefined} onClose={closePracticeXchain} />
        </Overlay>
      ) : null}

      {chartMint !== null && chartMint === outTok.mint && !telegram && (onMainnet || practiceChartAllowed({ telegram, network: net.network, hasPracticeWallet: Boolean(wallet), watching: Boolean(watchAddress) })) ? (
        <SolanaCoinSheet
          token={outTok}
          icon={meta[outTok.mint]?.icon ?? outTok.image ?? null}
          unverified={outUnverified}
          tokenCheck={tokenCheck}
          onRetryCheck={tokenCheck.retry}
          practice={!onMainnet}
          fallbackPrice={{ priceUsd: meta[outTok.mint]?.priceUsd ?? outTok.priceUsd ?? null, change24hPct: null }}
          balances={
            onMainnet
              ? provenCoinSheetBalances({
                  mint: outTok.mint,
                  mainnet: onMainnet,
                  unlocked: net.unlocked,
                  address: mainnetAddress,
                  holdings: mainnetHoldings,
                })
              : practiceCoinSheetBalances({
                  mint: outTok.mint,
                  solMint: WSOL_MINT,
                  holdings,
                  symbolForMint: (mint) => tokenByMint(mint)?.symbol ?? null,
                })
          }
          onClose={() => { setChartMint(null); cancelToHome(); }}
          onBuy={() => setChartMint(null)}
          onSell={sellFromSheet}
        />
      ) : null}
      {checkOpen && tokenCheck.kind === "done" ? <TokenCheckSheet result={tokenCheck.result} onClose={() => setCheckOpen(false)} /> : null}
      {riskPrompt && highRisk ? (
        <HighRiskConfirm
          result={highRisk}
          onCancel={() => { setRiskPrompt(false); cancelToHome(); }}
          onConfirm={() => {
            setRiskAckMint(outTok.mint);
            setRiskPrompt(false);
            review();
          }}
        />
      ) : null}
      {picking ? (
        <TokenPicker
          side={picking}
          onSelect={pick}
          tonOnly={telegram}
          onPickTon={(target) => {
            // Telegram: mainnet SOL → native TON only; anything else is refused, picker and all.
            if (telegram && !(onMainnet && target.id === TON_ONLY_XCHAIN_ID)) return;
            // Coins on TON and other networks don't go through Jupiter: hand off to the mainnet wallet's Swap to other chains (Instaswap) screen.
            setPicking(null);
            // Playground: the practice sheet (simulated; never creates an order or sends SOL).
            if (!onMainnet) return setPracticeXchain(target);
            openXchain(target);
          }}
          onClose={() => setPicking(null)}
        />
      ) : null}
    </div>
  );
}

function SlippagePanel({ bps, onChange, option2 }: { bps: number; onChange: (bps: number) => void; option2?: boolean }) {
  const preset = (SLIPPAGE_PRESETS_BPS as readonly number[]).includes(bps);
  const [custom, setCustom] = useState(preset ? "" : String(bps / 100));
  const [editing, setEditing] = useState(!preset);
  const parsed = useMemo(() => (custom ? parseSlippagePct(custom) : null), [custom]);
  return (
    <div className={option2 ? `mt-3 ${xchainOption2CardCls}` : "mt-3 rounded-card border border-line bg-surface p-3"}>
      <p className="text-xs text-muted">Max slippage</p>
      <div className="mt-2 grid grid-cols-4 gap-2">
        {SLIPPAGE_PRESETS_BPS.map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => {
              setEditing(false);
              onChange(value);
            }}
            className={`h-9 rounded-full border text-sm ${!editing && bps === value ? "border-accent bg-accent text-on-accent" : "border-line"}`}
          >
            {slippageLabel(value)}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setEditing(true)}
          className={`h-9 rounded-full border text-sm ${editing ? "border-accent text-accent" : "border-line"}`}
        >
          Custom
        </button>
      </div>
      {editing ? (
        <label className="mt-2 flex h-10 items-center gap-2 rounded-control border border-line bg-bg px-3">
          <input
            autoFocus
            inputMode="decimal"
            value={custom}
            placeholder="e.g. 2"
            aria-label="Custom slippage percent"
            onChange={(event) => {
              const text = event.target.value.replace(/[^0-9.]/g, "");
              setCustom(text);
              const next = parseSlippagePct(text);
              if (next) onChange(next);
            }}
            className="min-w-0 flex-1 bg-transparent text-sm tabular-nums outline-none"
          />
          <span className="text-sm text-muted">%</span>
        </label>
      ) : null}
      {editing && custom && !parsed ? <p className="mt-1 text-xs text-danger">Enter 0.01–50%.</p> : null}
      {bps > 300 ? <p className="mt-1 text-xs text-amber-300">Higher slippage lets the trade go through at a lower price if the market moves.</p> : null}
    </div>
  );
}

function CountdownRing({ seconds }: { seconds: number }) {
  const total = QUOTE_REFRESH_MS / 1000;
  const r = 7;
  const c = 2 * Math.PI * r;
  const progress = Math.min(1, Math.max(0, seconds / total));
  return (
    <span className="relative grid size-5 place-items-center">
      <svg viewBox="0 0 18 18" className="absolute inset-0 size-5 -rotate-90">
        <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
        <circle
          cx="9"
          cy="9"
          r={r}
          fill="none"
          stroke="var(--color-accent)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - progress)}
          style={{ transition: "stroke-dashoffset 1s linear" }}
        />
      </svg>
      <span className="relative text-[9px] tabular-nums">{seconds}</span>
    </span>
  );
}

function TokenField({
  option2,
  label,
  token,
  icon,
  amount,
  onAmount,
  hint,
  usd,
  onPick,
  onPercent,
  readOnly,
  inputRef,
  action,
}: {
  inputRef?: React.Ref<HTMLInputElement>;
  option2?: boolean;
  label: string;
  token: CustomToken;
  icon?: string | null;
  amount: string;
  onAmount?: (value: string) => void;
  hint: string;
  usd: number;
  onPick: () => void;
  onPercent?: (pct: number) => void;
  readOnly?: boolean;
  /** One small tap at the right of the label row (the receive side's Chart pill). */
  action?: React.ReactNode;
}) {
  return (
    <div className={option2 ? xchainOption2CardCls : "rounded-card border border-line bg-surface p-4"}>
      <div className="flex items-center justify-between">
        <p className={option2 ? "text-[11px] font-black tracking-[0.24em] text-[#ffd21f] uppercase" : "text-xs text-muted"}>{label}</p>
        {onPercent ? (
          <div className="flex gap-1.5">
            {[25, 50, 75, 100].map((pct) => (
              <button
                key={pct}
                type="button"
                aria-label={`Use ${pct}% of balance`}
                className={option2 ? xchainOption2PercentCls : "h-7 rounded-full border border-accent/40 px-2 text-xs font-medium text-accent tabular-nums active:bg-accent/15"}
                onClick={() => onPercent(pct)}
              >
                {pct}%
              </button>
            ))}
          </div>
        ) : (
          (action ?? null)
        )}
      </div>
      <div className="mt-2 flex items-center gap-3">
        <button
          type="button"
          aria-label={`${label}: ${token.symbol}. Change token`}
          className={option2 ? `${xchainOption2CoinPillCls} max-w-[55%]` : "inline-flex h-11 max-w-[55%] shrink-0 items-center gap-2 rounded-full border border-line bg-surface-2 py-1 pr-2.5 pl-1"}
          onClick={onPick}
        >
          <TokenMark small symbol={token.symbol} src={icon} />
          <span className="truncate text-base font-semibold">{token.symbol}</span>
          <ChevronDown className="size-4 shrink-0 text-muted" />
        </button>
        <input
          ref={inputRef}
          inputMode="decimal"
          readOnly={readOnly}
          aria-label={`${label} amount`}
          value={amount}
          placeholder="0"
          onChange={(event) => onAmount?.(event.target.value.replace(/[^0-9.]/g, ""))}
          className={option2 ? "w-full min-w-0 bg-transparent text-right text-[28px] font-extrabold text-white tabular-nums outline-none" : "w-full min-w-0 bg-transparent text-right text-2xl font-semibold tabular-nums outline-none"}
        />
      </div>
      <div className={`mt-2 flex items-center justify-between gap-3 text-xs ${option2 ? "text-[#cfc5a2]" : "text-muted"}`}>
        <span className="truncate">{hint}</span>
        <span className="shrink-0 tabular-nums">{usd > 0 ? `≈ ${formatUsd(usd)}` : ""}</span>
      </div>
    </div>
  );
}

function Row({ k, v, tone }: { k: string; v: string; tone?: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="shrink-0 text-muted">{k}</dt>
      <dd className={`text-right break-words ${tone ?? ""}`}>{v}</dd>
    </div>
  );
}
