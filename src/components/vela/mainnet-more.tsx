// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet versions of the More pages that used to be Playground-only: Stake (liquid staking through
 * the Mainnet Swap path), Activity (read-only history), Connected sites and Recovery & security.
 * Loaded lazily from more-view so the mainnet session code stays out of the first paint.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronRight, ExternalLink, FlaskConical, Globe, KeyRound, Layers, Lock, RefreshCw, ScanFace, ShieldAlert, ShieldCheck } from "lucide-react";
import { formatAmt, formatUsd, formatWhen, shortAddr } from "@/lib/vela/format";
import { StakeMinerHero } from "@/components/vela/stake-miner-hero";
import { CAP_LAMPORTS, formatSol, IDLE_LOCK_MIN, MAINNET_BETA_CAP_SOL, MAINNET_DAPP_CAP_SOL, MAINNET_SEND_CAP_SOL, MAINNET_SWAP_CAP_SOL, RENT_EXEMPT_MIN_LAMPORTS } from "@/lib/vela/mainnet-core";
import { normalizeAmountInput, SWAP_NETWORK_FEE_ESTIMATE_LAMPORTS, swapSolBudget, swapSolBudgetMessage } from "@/lib/vela/mainnet-swap";
import type { PreparedSwap, SwapAccountState } from "@/lib/vela/mainnet-swap-client";
import {
  estimateStakeOut,
  lstBalanceRaw,
  mainnetLstRows,
  maxUnstakeRaw,
  stakeBuildMatches,
  stakeCapPrecheck,
  stakeFeeRefusal,
  STAKE_SLIPPAGE_BPS,
  stakeSwapMints,
  type MainnetLstRow,
  type StakeDirection,
} from "@/lib/vela/mainnet-stake";
import { ACTIVITY_FILTERS, matchesActivityFilter, type MainnetActivityItem, type MainnetActivityResponse } from "@/lib/vela/mainnet-activity";
import { showPracticeLink, useWalletNetwork, type WalletNetworkState } from "@/lib/vela/network";
import { rawToUi, uiToRaw } from "@/lib/vela/swap-quote";
import { useMarket } from "@/lib/vela/use-market";
import { capSolPriceUsd } from "@/lib/vela/market";
import { useMainnetHoldings } from "@/lib/vela/use-mainnet-holdings";
import { useStakeMarket } from "@/lib/vela/use-stake";
import { visibleStakeOptions } from "@/lib/vela/stake";
import { useVela } from "@/lib/vela/store";
import { chunkErrorText, importFresh } from "@/lib/vela/chunk-reload";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import type { SecurityState } from "@/lib/vela/mainnet";
import { faceIdButtonAction, faceIdSupport, type FaceIdSupport } from "@/lib/vela/mainnet-faceid";
import { requestFaceIdSetup } from "@/lib/vela/mainnet-intent";
import { IconTile, PageBar } from "@/components/vela/more-ui";
import { GhostButton, PrimaryButton, SectionLabel, TokenMark } from "@/components/vela/ui";
import { MainnetBadge, MainnetUnlock, SecurityGradeBadge } from "@/components/vela/mainnet-ui";
import { QuantumVaultCard } from "@/components/vela/quantum-vault-card";
import { MainnetSwapConfirm } from "@/components/vela/mainnet-swap-confirm";
import { ChangePasswordCard, RevealSecretCard } from "@/components/vela/mainnet-reveal";
import { CompanionCard } from "@/components/vela/companion-card";
import { useTelegramMode, useVisibility } from "@/lib/telegram/mode";
import { claimLinksMainnetEnabled } from "@/lib/vela/claim-flags";
import { TelegramFaceIdCard } from "@/components/vela/telegram-faceid";
import { useTelegramBiometric } from "@/lib/telegram/use-biometric";

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <PageBar title={title} right={<MainnetBadge label="Mainnet" />} />
      <div className="px-5 pt-4 pb-10">{children}</div>
    </div>
  );
}

/** Small link to the Playground version of a page, for a user who wants to practice. */
function PracticeLink({ text }: { text: string }) {
  const { setNetwork } = useWalletNetwork();
  const hasPlayground = useVela((state) => Boolean(state.wallet || state.watchAddress));
  // Telegram mode has no Practice mode (simulated Solana Playground).
  const show = useVisibility();
  // With no Playground wallet the link only led to the "Playground only" prompt (and left the device on it).
  if (!showPracticeLink({ hasPlayground }) || !show.practiceMode) return null;
  return (
    <button
      type="button"
      onClick={() => setNetwork("sandbox")}
      className="mt-6 flex w-full items-center gap-2 rounded-control border border-line px-3 py-2.5 text-left text-xs text-muted active:bg-surface-2"
    >
      <FlaskConical className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 text-pretty">{text}</span>
      <span className="shrink-0 font-mono text-[10px] tracking-widest uppercase">Practice</span>
    </button>
  );
}

/* ---------------- Stake ---------------- */

export function MainnetStakePage() {
  const net = useWalletNetwork();
  if (!net.ready || !net.mainnetAddress) return <Shell title="Stake">{null}</Shell>;
  return <MainnetStake net={net} address={net.mainnetAddress} />;
}

function MainnetStake({ net, address }: { net: WalletNetworkState; address: string }) {
  const telegram = useTelegramMode();
  const snapshot = useStakeMarket();
  const market = useMarket();
  const holdings = useMainnetHoldings(address);
  const rows = useMemo(() => mainnetLstRows(snapshot), [snapshot]);
  const [direction, setDirection] = useState<StakeDirection>("stake");
  const [symbol, setSymbol] = useState<MainnetLstRow["symbol"]>("JitoSOL");
  const [amount, setAmount] = useState("");
  const [accountState, setAccountState] = useState<SwapAccountState | null>(null);
  const [accountStateFailed, setAccountStateFailed] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<PreparedSwap | null>(null);
  // Simplified first screen (Joe 2026-12-30): Jito first and full-width, a few liquid
  // options visible, the rest behind a tap. Presentation only — same rows and logic.
  const [showAllLst, setShowAllLst] = useState(false);
  const cancelToHome = useVela((state) => state.cancelToHome);

  const lst = rows.find((r) => r.symbol === symbol) ?? rows[0]!;
  const pair = stakeSwapMints(direction, lst);
  const solPriceUsd = market.tokens.SOL?.priceUsd ?? null;
  // Audit M5: cap checks use only a live SOL price; solPriceUsd above is display-only.
  const capSolPrice = capSolPriceUsd(market);
  const accountsKey = holdings.tokens.length;

  useEffect(() => {
    setAccountState(null);
    setAccountStateFailed(false);
    let live = true;
    void importFresh(() => import("@/lib/vela/mainnet-swap-client"))
      .then((m) => m.swapAccountState(address, pair.inputMint, pair.outputMint, "stake"))
      .then(
        (v) => live && setAccountState(v),
        () => live && setAccountStateFailed(true),
      );
    return () => {
      live = false;
    };
  }, [address, pair.inputMint, pair.outputMint, accountsKey]);

  const lstRaw = lstBalanceRaw(holdings.tokens, lst.mint);
  const balanceRaw = direction === "stake" ? BigInt(holdings.solLamports ?? 0) : lstRaw;
  const rawIn = uiToRaw(amount, pair.inputDecimals);
  const amountUi = rawIn ? rawToUi(rawIn, pair.inputDecimals) : 0;
  const tooMuch = rawIn !== null && BigInt(rawIn) > balanceRaw;
  const capMsg = stakeCapPrecheck({ direction, amountRaw: rawIn, solPerToken: lst.capSolPerToken, decimals: lst.decimals });
  const budget =
    accountState && holdings.solLamports !== null
      ? swapSolBudget({
          balanceLamports: holdings.solLamports,
          amountLamports: direction === "stake" && rawIn ? Number(rawIn) : 0,
          ...accountState,
          networkFeeLamports: SWAP_NETWORK_FEE_ESTIMATE_LAMPORTS,
          rentMinLamports: RENT_EXEMPT_MIN_LAMPORTS,
        })
      : null;
  const budgetMsg =
    budget && amountUi > 0 && !tooMuch && !capMsg
      ? swapSolBudgetMessage(budget, { balanceLamports: holdings.solLamports ?? 0, rentMinLamports: RENT_EXEMPT_MIN_LAMPORTS }, direction === "stake")
      : null;
  const estOut = estimateStakeOut(direction, amountUi, lst.solPerToken);
  const yearly = direction === "stake" && lst.apyPct !== null && amountUi > 0 ? amountUi * (lst.apyPct / 100) : null;
  const locked = !net.unlocked;
  const blocked =
    locked || !rawIn || tooMuch || Boolean(capMsg) || Boolean(budgetMsg) || preparing || holdings.solLamports === null || (!budget && !accountStateFailed);

  function setMax() {
    let max: bigint;
    if (direction === "stake") {
      const fit = budget ? BigInt(budget.maxAmountLamports) : 0n;
      max = fit < BigInt(CAP_LAMPORTS) ? fit : BigInt(CAP_LAMPORTS);
    } else {
      max = maxUnstakeRaw(lstRaw, lst.capSolPerToken, lst.decimals);
    }
    // 6 decimals is plenty for the input field and always rounds down.
    const ui = Math.floor(rawToUi(max, pair.inputDecimals) * 1e6) / 1e6;
    setAmount(ui > 0 ? String(ui) : "");
  }

  async function review() {
    if (blocked || !net.keypair || !rawIn) return;
    setPreparing(true);
    setError(null);
    try {
      const { prepareMainnetSwap } = await importFresh(() => import("@/lib/vela/mainnet-swap-client"));
      const p = await prepareMainnetSwap({
        flow: "stake",
        inputMint: pair.inputMint,
        outputMint: pair.outputMint,
        amountRaw: rawIn,
        slippageBps: STAKE_SLIPPAGE_BPS,
        user: net.keypair.publicKey.toBase58(),
        solPriceUsd: capSolPrice,
        // Audit M3: stake and unstake are held to the 0.5 SOL beta cap on the signing path too.
        capLamports: CAP_LAMPORTS,
      });
      if (!stakeBuildMatches(p.build, direction, lst)) throw new Error("The quote came back for a different pair. Nothing was signed.");
      const feeRefusal = stakeFeeRefusal(p.build);
      if (feeRefusal) throw new Error(feeRefusal);
      setPrepared(p);
    } catch (e) {
      setError(chunkErrorText(e) ?? (e instanceof Error ? e.message : "Couldn't prepare this stake."));
    } finally {
      setPreparing(false);
    }
  }

  const positions = rows.map((r) => {
    const raw = lstBalanceRaw(holdings.tokens, r.mint);
    const ui = rawToUi(raw, r.decimals);
    const solValue = r.solPerToken !== null ? ui * r.solPerToken : null;
    return { row: r, ui, solValue, usd: solValue !== null && solPriceUsd ? solValue * solPriceUsd : null };
  });
  const held = positions.filter((p) => p.ui > 0);

  return (
    <Shell title="Stake">
      {/* Telegram: the engraved tile its Assets row already carries, beside the same words. The
          form below stays plain in both modes; the web header is unchanged. */}
      <div className={telegram ? "flex items-start gap-3" : undefined}>
        {telegram ? <IconTile icon={Layers} tone="sky" size="lg" art="stake-emblem.svg" /> : null}
        <p className="text-sm text-pretty text-muted">
          Liquid staking with real SOL. You get an LST that earns staking rewards and can be swapped back to SOL anytime through Jupiter. No SolPortal fee. Up to {MAINNET_BETA_CAP_SOL} SOL per stake in the beta.
        </p>
      </div>

      <StakeMinerHero
        positions={held.map((p) => ({ id: p.row.mint, solValue: p.solValue, apyPct: p.row.apyPct }))}
        counterScope={address}
        counterReady={holdings.address === address && holdings.tokensComplete && !holdings.error}
        solPriceUsd={solPriceUsd}
        simulated={false}
      />

      {held.length ? (
        <div className="mt-4">
          <SectionLabel>Your liquid stake</SectionLabel>
          <ul className="mt-2 divide-y divide-line rounded-card border border-line bg-surface">
            {held.map((p) => (
              <li key={p.row.mint} className="flex items-center gap-3 px-4 py-3">
                <TokenMark symbol={p.row.symbol} small />
                <div className="min-w-0 flex-1">
                  <p className="font-medium tabular-nums">
                    {formatAmt(p.ui, 6)} {p.row.symbol}
                  </p>
                  <p className="text-xs text-muted tabular-nums">{p.solValue !== null ? `≈ ${formatAmt(p.solValue, 6)} SOL` : "SOL value unavailable"}</p>
                </div>
                <p className="text-sm tabular-nums">{p.usd !== null ? formatUsd(p.usd) : "—"}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div role="tablist" aria-label="Stake or unstake" className="mt-5 grid grid-cols-2 gap-1 rounded-full border border-line bg-surface p-1 text-sm">
        {(["stake", "unstake"] as const).map((d) => (
          <button
            key={d}
            type="button"
            role="tab"
            aria-selected={direction === d}
            onClick={() => {
              setDirection(d);
              setAmount("");
              setError(null);
            }}
            className={`h-9 rounded-full capitalize ${direction === d ? "bg-[#e0b86a] font-semibold text-[#15130f]" : "text-muted"}`}
          >
            {d}
          </button>
        ))}
      </div>

      <ul className="mt-3 grid grid-cols-2 gap-2" aria-label="Liquid staking token">
        {visibleStakeOptions(rows, lst.symbol, showAllLst).map((r) => {
          const active = r.symbol === lst.symbol;
          return (
            <li key={r.mint} className={r.symbol === "JitoSOL" ? "col-span-2" : undefined}>
              <button
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setSymbol(r.symbol);
                  setAmount("");
                  setError(null);
                }}
                className={`w-full rounded-card border px-3 py-3 text-left ${active ? "border-[#e0b86a] bg-[#e0b86a]/10" : "border-line bg-surface"}`}
              >
                <span className="flex items-center gap-2">
                  <TokenMark symbol={r.symbol} small />
                  <span className="font-semibold">{r.symbol}</span>
                </span>
                <span className="mt-1 block text-xs text-muted">{r.protocol}</span>
                <span className="mt-1 block text-sm tabular-nums">
                  {r.apyPct !== null ? `${r.apyPct.toFixed(2)}% APY` : "APY unavailable"}
                  {r.apyPct !== null && !r.live ? <span className="text-xs text-muted"> · est.</span> : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {rows.length > 3 ? (
        <button
          type="button"
          aria-expanded={showAllLst}
          onClick={() => setShowAllLst(!showAllLst)}
          className="mt-3 flex h-11 w-full items-center justify-center rounded-card border border-line bg-surface text-sm font-medium"
        >
          {showAllLst ? "Show fewer liquid staking options" : "More liquid staking options"}
        </button>
      ) : null}

      {locked ? (
        <div className="mt-4">
          <MainnetUnlock purpose={direction === "stake" ? "stake SOL on mainnet" : "unstake on mainnet"} />
        </div>
      ) : null}

      <div className="mt-4 rounded-card border border-line bg-surface px-4 py-3">
        <div className="flex items-center justify-between text-xs text-muted">
          <span>{direction === "stake" ? "You stake" : "You unstake"}</span>
          <button type="button" onClick={setMax} className="tabular-nums active:text-fg" disabled={holdings.solLamports === null}>
            Balance {direction === "stake" ? `${holdings.solLamports === null ? "…" : formatSol(holdings.solLamports)} SOL` : `${formatAmt(rawToUi(lstRaw, lst.decimals), 6)} ${lst.symbol}`} · Max
          </button>
        </div>
        <label className="mt-2 flex items-center gap-2">
          <input
            inputMode="decimal"
            aria-label={direction === "stake" ? "SOL to stake" : `${lst.symbol} to unstake`}
            value={amount}
            onChange={(e) => {
              setAmount(normalizeAmountInput(e.target.value).slice(0, 18));
              setError(null);
            }}
            placeholder="0"
            className="min-w-0 flex-1 bg-transparent text-3xl tabular-nums outline-none"
          />
          <span className="font-semibold">{direction === "stake" ? "SOL" : lst.symbol}</span>
        </label>
        <p className="mt-2 text-xs text-muted tabular-nums">
          {estOut !== null ? `You receive ≈ ${formatAmt(estOut, 6)} ${direction === "stake" ? lst.symbol : "SOL"} (exact amount on the next screen)` : "Enter an amount"}
        </p>
        {yearly !== null ? (
          <p className="mt-1 text-xs text-muted tabular-nums">
            ≈ {formatAmt(yearly, 6)} SOL a year at today&apos;s APY{solPriceUsd ? ` (${formatUsd(yearly * solPriceUsd)})` : ""}
          </p>
        ) : null}
      </div>

      {tooMuch ? <p className="mt-3 text-sm text-danger">Not enough {direction === "stake" ? "SOL" : lst.symbol}.</p> : null}
      {capMsg && !tooMuch ? <p className="mt-3 text-sm text-danger">{capMsg}</p> : null}
      {budgetMsg ? (
        <p className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-pretty text-danger" role="alert">
          {budgetMsg}
        </p>
      ) : null}
      {holdings.error ? <p className="mt-3 text-sm text-danger">{holdings.error}</p> : null}
      {error ? (
        <p className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-pretty text-danger" role="alert">
          {error}
        </p>
      ) : null}

      <div className="mt-4">
        <PrimaryButton disabled={blocked} onClick={() => void review()}>
          {locked
            ? "Unlock to stake"
            : !rawIn
              ? "Enter an amount"
              : tooMuch
                ? "Not enough balance"
                : capMsg
                  ? `Over the ${MAINNET_BETA_CAP_SOL} SOL beta limit`
                  : budgetMsg
                    ? "Not enough SOL"
                    : preparing
                      ? "Simulating…"
                      : direction === "stake"
                        ? `Review stake into ${lst.symbol}`
                        : `Review unstake to SOL`}
        </PrimaryButton>
        <p className="mt-2 text-center text-[11px] text-muted">
          {direction === "stake" ? "Swaps SOL for" : "Swaps"} {lst.symbol}
          {direction === "stake" ? "" : " back to SOL"} through Jupiter · simulated before you sign · {STAKE_SLIPPAGE_BPS / 100}% max slippage
        </p>
      </div>

      <PracticeLink text="Native staking with a validator isn't on Mainnet yet. Practice it with practice funds in Practice mode." />

      {prepared ? (
        <MainnetSwapConfirm
          prepared={prepared}
          labels={
            direction === "stake"
              ? { title: "Confirm stake", idle: "Swipe to stake", busy: "Staking…", verb: "Staked" }
              : { title: "Confirm unstake", idle: "Swipe to unstake", busy: "Unstaking…", verb: "Unstaked" }
          }
          input={{ symbol: direction === "stake" ? "SOL" : lst.symbol, mint: pair.inputMint, decimals: pair.inputDecimals }}
          output={{ symbol: direction === "stake" ? lst.symbol : "SOL", mint: pair.outputMint, decimals: pair.outputDecimals }}
          onClose={() => { setPrepared(null); cancelToHome(); }}
          onRefresh={() => {
            setPrepared(null);
            void review();
          }}
          onFinished={() => {
            setPrepared(null);
            setAmount("");
            void holdings.refresh();
            window.setTimeout(() => void holdings.refresh(), 4000);
            cancelToHome();
          }}
        />
      ) : null}
    </Shell>
  );
}

/* ---------------- Activity ---------------- */

export function MainnetActivityPage() {
  const net = useWalletNetwork();
  const [data, setData] = useState<MainnetActivityResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<(typeof ACTIVITY_FILTERS)[number]["id"]>("all");
  const address = net.mainnetAddress;

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!address) return;
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/mainnet-activity?address=${encodeURIComponent(address)}`, { cache: "no-store", signal });
        const body = (await res.json().catch(() => null)) as (MainnetActivityResponse & { error?: string }) | null;
        if (!res.ok || !body || !Array.isArray(body.items)) throw new Error(body?.error ?? "Couldn't load activity.");
        if (body.address !== address) return;
        setData(body);
      } catch (e) {
        if (signal?.aborted) return;
        const msg = e instanceof Error ? e.message : "Couldn't load activity.";
        setError(msg === "Failed to fetch" ? "Could not reach the live-data server. Try again." : msg);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [address],
  );

  useEffect(() => {
    setData(null);
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const items = (data?.items ?? []).filter((item) => matchesActivityFilter(item, filter));

  return (
    <div>
      <PageBar
        title="Activity"
        right={
          <button type="button" aria-label="Refresh activity" disabled={loading || !address} onClick={() => void load()} className="grid size-10 place-items-center text-muted disabled:opacity-50">
            <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden />
          </button>
        }
      />
      <div className="px-5 pt-4 pb-10">
        <p className="text-sm text-muted">
          Recent Mainnet transactions for {address ? <span className="font-mono">{shortAddr(address)}</span> : "your Mainnet Wallet"}. Read-only; tap one to open it on Solscan.
        </p>
        {data?.parsed ? (
          <div className="mt-4 flex gap-2 overflow-x-auto">
            {ACTIVITY_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`h-9 shrink-0 rounded-full border px-3 text-sm ${filter === f.id ? "border-[#e0b86a] bg-[#e0b86a] text-[#15130f]" : "border-line text-muted"}`}
              >
                {f.label}
              </button>
            ))}
          </div>
        ) : null}
        {error ? (
          <p className="mt-4 rounded-control border border-danger px-3 py-2 text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <ul className="mt-4 divide-y divide-line rounded-card border border-line bg-surface">
          {data === null ? (
            <li className="px-4 py-6 text-sm text-muted">{loading ? "Loading activity…" : error ? "Nothing to show." : "Loading activity…"}</li>
          ) : items.length === 0 ? (
            <li className="px-4 py-6 text-sm text-muted">{data.items.length === 0 ? "No transactions yet." : "Nothing in this filter."}</li>
          ) : (
            items.map((item) => <ActivityRow key={item.signature} item={item} />)
          )}
        </ul>
        {data && !data.parsed ? <p className="mt-2 text-xs text-muted">Transaction types are unavailable right now; showing signatures only.</p> : null}
        {address ? (
          <a href={`https://solscan.io/account/${address}`} target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-1 text-xs text-[#e0b86a]">
            Full history on Solscan <ExternalLink className="size-3" aria-hidden />
          </a>
        ) : null}
      </div>
    </div>
  );
}

function ActivityRow({ item }: { item: MainnetActivityItem }) {
  const sol = item.solDelta;
  const showSol = sol !== null && Math.abs(sol) > 0.0000005 && item.kind !== "swap" && item.kind !== "stake" && item.kind !== "unstake";
  return (
    <li>
      <a href={`https://solscan.io/tx/${item.signature}`} target="_blank" rel="noreferrer" className="flex items-start justify-between gap-3 px-4 py-3 active:bg-surface-2">
        <div className="min-w-0">
          <p className={`truncate font-medium ${item.ok ? "" : "text-danger"}`}>{item.title}</p>
          <p className="truncate font-mono text-xs text-muted">
            {item.signature.slice(0, 8)}…{item.signature.slice(-6)}
          </p>
        </div>
        <div className="shrink-0 text-right">
          {showSol ? (
            <p className={`text-sm tabular-nums ${sol! < 0 ? "text-danger" : "text-emerald-300"}`}>
              {sol! > 0 ? "+" : ""}
              {formatAmt(sol!, 6)} SOL
            </p>
          ) : (
            <p className="flex items-center justify-end gap-1 text-xs text-muted">
              Solscan <ExternalLink className="size-3" aria-hidden />
            </p>
          )}
          <p className="text-xs text-muted">{item.at ? formatWhen(item.at) : "—"}</p>
        </div>
      </a>
    </li>
  );
}

/* ---------------- Connected sites ---------------- */

/**
 * The Mainnet Wallet keeps no standing site permissions: mainnet-bridge grants a connection to one
 * site for as long as it is open in the in-app browser, and closing the browser forgets it. So there
 * is never a stored connection to revoke; this page says so instead of listing sandbox sites.
 */
export function MainnetSitesPage() {
  const setTab = useVela((state) => state.setTab);
  return (
    <Shell title="Connected sites">
      <div className="rounded-card border border-line bg-surface p-4">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full border border-[#e0b86a]/40 bg-[#e0b86a]/10 text-[#e0b86a]">
            <Globe className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="font-semibold">No sites stay connected</p>
            <p className="mt-1 text-sm text-pretty text-muted">
              On Mainnet, a site you approve in the in-app browser is connected only while it&apos;s open. Close the browser and the connection is gone, so there&apos;s nothing left to revoke. Every transaction still asks you first, with a simulation and a swipe.
            </p>
          </div>
        </div>
        <div className="mt-4">
          <GhostButton onClick={() => setTab("explore")}>Open Explore</GhostButton>
        </div>
      </div>
      <p className="mt-3 text-xs text-pretty text-muted">
        Sites that ask to sign are checked against a scam-domain list, and what a site can move out of your wallet is capped at {MAINNET_DAPP_CAP_SOL} SOL per approval in the beta.
      </p>
    </Shell>
  );
}

/* ---------------- Recovery & security ---------------- */

export function MainnetSecurityPage() {
  const net = useWalletNetwork();
  const setMore = useVela((state) => state.setMore);
  const setToast = useVela((state) => state.setToast);
  const [sec, setSec] = useState<SecurityState | null>(null);
  const [kind, setKind] = useState<"mnemonic" | "secretKey" | string | null>(null);
  // Read from the session itself, not net.unlocked (which is false whenever the stored network pick is
  // "sandbox", and this page also shows for a Mainnet-only device in that state).
  const [unlocked, setUnlocked] = useState(false);
  const [support, setSupport] = useState<FaceIdSupport | null>(null);

  useEffect(() => {
    let live = true;
    void faceIdSupport().then((s) => {
      if (live) setSupport(s);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    let off: (() => void) | undefined;
    void loadMainnet().then((m) => {
      if (!live) return;
      const sync = () => {
        const state = m.securityState();
        setSec(state);
        setKind(m.readActiveWallet()?.kind ?? null);
        setUnlocked(state.appUnlocked || m.getSession() !== null);
      };
      sync();
      off = m.onSessionChange(sync);
    });
    return () => {
      live = false;
      off?.();
    };
  }, []);

  async function lockNow() {
    (await loadMainnet()).lock();
  }

  const faceLabel = !sec ? "…" : sec.faceId ? "On" : sec.faceIdPending ? "Finish setup" : "Off";
  // The Face ID button used to only navigate to the wallet page, which — locked — just showed the
  // password unlock: the tap looked dead, and setup was unreachable. Now the tap always does
  // something: unsupported browsers get the reason and a disabled button; a locked session is asked
  // to unlock first and the setup offer opens right after; an unlocked session opens setup.
  const faceAction = faceIdButtonAction({ unlocked, support });
  const { bio, refresh: refreshBio } = useTelegramBiometric();
  function onFaceIdTap() {
    if (faceAction.action === "unsupported") return;
    requestFaceIdSetup();
    if (!unlocked) setToast("Unlock with your SolPortal password — Face ID setup is next.");
    setMore("mainnet");
  }
  function scrollToId(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  async function copyWallet() {
    if (!net.mainnetAddress) return setToast("No wallet address yet");
    try { await navigator.clipboard.writeText(net.mainnetAddress); setToast("Wallet address copied"); }
    catch { setToast(net.mainnetAddress); }
  }
  return (
    <Shell title="Security">
      {/* Design 3 Solomon Vault (Joe pick 2026-12-30): real Solomon arch art. */}
      <div className="relative mb-3 overflow-hidden rounded-t-[999px] rounded-b-card border border-[#e0b86a]/55 bg-[#100d08]">
        <img src="/ecosystem-solomon.svg" alt="" aria-hidden draggable={false} className="h-44 w-full object-cover object-[50%_28%] opacity-95" />
        <span aria-hidden className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,transparent_35%,rgba(8,6,3,0.92)_88%)]" />
        <div className="absolute inset-x-0 bottom-0 pb-3 text-center">
          <p className="text-[10px] font-bold tracking-[0.34em] text-[#e0b86a]">SOLOMON VAULT</p>
          <p className="font-serif text-xl font-bold text-[#f3e3bd]">Your keys. Your control.</p>
        </div>
      </div>
      <ul className="space-y-2 text-sm">
        <SecRow onClick={() => void copyWallet()} icon={<KeyRound className="size-4" aria-hidden />} k="Wallet" v={net.mainnetName ?? "Mainnet Wallet"} sub={net.mainnetAddress ? shortAddr(net.mainnetAddress) : undefined} />
        <SecRow
          onClick={() => scrollToId("security-reveal")}
          icon={<ShieldCheck className="size-4" aria-hidden />}
          k="Recovery"
          v={kind === "mnemonic" ? "Recovery phrase" : kind ? "Private key" : "…"}
          sub="Encrypted on this device under your SolPortal password"
        />
        <SecRow onClick={() => { scrollToId("security-change-password"); document.querySelector<HTMLButtonElement>("[data-change-password-open]")?.click(); }} icon={<Lock className="size-4" aria-hidden />} k="SolPortal password" v={!sec ? "…" : sec.keyring ? "Set" : "Set on next unlock"} />
        {bio ? null : (
          <SecRow onClick={onFaceIdTap} icon={<ScanFace className="size-4" aria-hidden />} k="Face ID unlock" v={faceLabel} sub="Passkey on this device unlocks your wallets" />
        )}
        <SecRow
          onClick={() => (unlocked ? void lockNow() : setToast("Wallet is locked — unlock from Home"))}
          icon={<Lock className="size-4" aria-hidden />}
          k="Session"
          v={unlocked ? "Unlocked" : "Locked"}
          sub={`Locks itself after ${IDLE_LOCK_MIN} minutes idle`}
        />
      </ul>
      {bio && sec ? (
        <div className="mt-3">
          <TelegramFaceIdCard sec={sec} bio={bio} refresh={refreshBio} />
        </div>
      ) : null}
      <div className={`mt-3 grid gap-2 ${bio ? "grid-cols-1" : "grid-cols-2"}`}>
        <GhostButton disabled={!unlocked} onClick={() => void lockNow()}>
          <Lock className="mr-1.5 size-4" aria-hidden /> Lock now
        </GhostButton>
        {bio ? null : (
          <GhostButton disabled={faceAction.action === "unsupported"} onClick={onFaceIdTap}>
            Face ID
          </GhostButton>
        )}
      </div>
      {bio ? null : faceAction.action === "unsupported" ? (
        <p className="mt-2 text-xs text-pretty text-muted" role="note">
          {faceAction.reason}
        </p>
      ) : faceAction.action === "unlock-first" ? (
        <p className="mt-2 text-xs text-pretty text-muted">Tap Face ID, unlock with your SolPortal password, then turn it on with one tap.</p>
      ) : null}
      <div id="security-change-password"><ChangePasswordCard keyring={Boolean(sec?.keyring)} /></div>

      <div className="mt-5 rounded-card border border-danger/40 bg-surface p-4">
        <SectionLabel>⚠ Your backup</SectionLabel>
        <p className="mt-2 text-sm text-pretty text-muted">
          Never share your {kind === "mnemonic" ? "recovery phrase" : "private key"}. Anyone with it controls your wallet — SolPortal can&apos;t recover it.
          Keep a copy somewhere safe and offline: it is your only backup. Deleting the Home Screen app or clearing Safari data removes the wallet from this device.
        </p>
      </div>

      {kind === "secretKey" ? <CompanionCard /> : null}
      {kind ? <div id="security-reveal"><RevealSecretCard hasPhrase={kind === "mnemonic"} address={net.mainnetAddress} /></div> : null}

      <div className="mt-4 rounded-card border border-line bg-surface p-4">
        <div className="flex items-center gap-2">
          <ShieldAlert className="size-4 text-danger" aria-hidden />
          <SectionLabel>Drainer protection</SectionLabel>
        </div>
        <ul className="mt-2 space-y-1.5 text-sm text-pretty text-muted">
          <li>• Every transaction is simulated first: you see the exact SOL and token changes before you swipe.</li>
          <li>• Requests that hand over token accounts, change an owner or approve a delegate are flagged as danger.</li>
          <li>• Sites on the scam-domain list are blocked from signing on Mainnet.</li>
          <li>• Beta limits: sends {MAINNET_SEND_CAP_SOL} SOL, swaps {MAINNET_SWAP_CAP_SOL} SOL, cross-chain {MAINNET_SEND_CAP_SOL} SOL, staking {MAINNET_BETA_CAP_SOL} SOL, site approvals {MAINNET_DAPP_CAP_SOL} SOL and claim links {MAINNET_BETA_CAP_SOL} SOL of value ({claimLinksMainnetEnabled() ? "claim links are in beta" : "claim links are devnet only for now"}).</li>
        </ul>
      </div>

      <QuantumVaultCard />

      <div className="mt-4 flex justify-center">
        <SecurityGradeBadge />
      </div>

      <PracticeLink text="See what a drainer request looks like, safely, with the simulated drainer in Practice mode." />
      <p className="mt-4 text-center text-xs text-muted">Beta caps stay on while SolPortal is in testing.</p>
    </Shell>
  );
}

function SecRow({ icon, k, v, sub, onClick }: { icon: ReactNode; k: string; v: string; sub?: string; onClick?: () => void }) {
  const inner = (
    <>
      <span className="text-[#e0b86a]">{icon}</span>
      <span className="min-w-0 flex-1 text-left">
        <span className="block">{k}</span>
        {sub ? <span className="block truncate text-xs text-muted">{sub}</span> : null}
      </span>
      <span className="shrink-0 rounded-full border border-[#e0b86a]/45 px-3 py-1 text-xs font-bold text-[#e0b86a]">{v}</span>
      {onClick ? <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden /> : null}
    </>
  );
  return (
    <li className="overflow-hidden rounded-card border border-line bg-surface">
      {onClick ? (
        <button type="button" onClick={onClick} aria-label={`${k}: ${v}`} className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left active:bg-white/5">
          {inner}
        </button>
      ) : (
        <div className="flex min-h-14 items-center gap-3 px-4 py-3">{inner}</div>
      )}
    </li>
  );
}
