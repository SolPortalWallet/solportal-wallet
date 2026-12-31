// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, Compass, Ellipsis, ArrowLeftRight, Wallet, X } from "lucide-react";
import { BrowserView } from "@/components/vela/browser-view";
import { ExploreView } from "@/components/vela/explore-view";
import { HomeView } from "@/components/vela/home";
import { MarketView } from "@/components/vela/market-view";
import { TelegramMarketView } from "@/components/vela/telegram-market";
import { MoreView } from "@/components/vela/more-view";
import { Onboarding, TelegramOnboarding } from "@/components/vela/onboarding";
import { Sheets } from "@/components/vela/sheets";
import { SwapView } from "@/components/vela/swap-view";
import { UpdateBar } from "@/components/vela/update-bar";
import { useVela, type Tab } from "@/lib/vela/store";
import { appGate, mainnetVaultPresent, useWalletNetwork, writePreference } from "@/lib/vela/network";
import { demoLinkPlan, withoutDemoParam } from "@/lib/vela/demo-link";
import { TOAST_MS } from "@/lib/vela/toast";
import { hasAnyMainnetWallet } from "@/lib/vela/mainnet-wallets";
import { installShellScrollReset } from "@/lib/vela/shell-scroll";
import { installKeyboardNav } from "@/lib/vela/keyboard-nav";
import { isTelegramMode, telegramVisibility, useTelegramMode, useVerifiedTelegramLaunch, visibleTab, type TonWalletState } from "@/lib/telegram/mode";
import { coinLinkIdFromSignedStartParam, coinLinkStep } from "@/lib/telegram/coin-link";
import { gramClaimIntentFromSignedStartParam } from "@/lib/telegram/gram-claim-link";
import { decodeTonClaimRequestStartParam, setTonClaimRequestIntent } from "@/lib/vela/ton-claim-request";
import type { TradableJettonId } from "@/lib/vela/mainnet-core";
import { PageBar } from "@/components/vela/more-ui";
import { engravedGoldButton } from "@/components/vela/ui";
import { lazyWithReload } from "@/lib/vela/chunk-reload";
import { PRACTICE_STRIP, practiceChartAllowed } from "@/lib/vela/practice-pitch";
import { PracticeXchainPanel } from "@/components/vela/practice-xchain";
import { Overlay } from "@/components/vela/ui";

// TON Connect is Telegram only and loaded on demand: the web and the extension never fetch
// the host, the bridge client or its session crypto.
const TonConnectHost = lazyWithReload(() => import("@/components/vela/ton-connect-host"));
// Wallet state for a pending partner coin link, same on-demand rule.
const TonCoinLinkGate = lazyWithReload(() => import("@/components/vela/ton-coin-link-gate"));

const TABS: Array<{ id: Tab; label: string; icon: typeof Wallet }> = [
  { id: "home", label: "Home", icon: Wallet },
  { id: "market", label: "Market", icon: BarChart3 },
  { id: "swap", label: "Swap", icon: ArrowLeftRight },
  { id: "explore", label: "Explore", icon: Compass },
  { id: "more", label: "More", icon: Ellipsis },
];

export function VelaApp() {
  const wallet = useVela((state) => state.wallet);
  const watchAddress = useVela((state) => state.watchAddress);
  const tab = useVela((state) => state.tab);
  const setTab = useVela((state) => state.setTab);
  const setMore = useVela((state) => state.setMore);
  const toast = useVela((state) => state.toast);
  const toastSeq = useVela((state) => state.toastSeq);
  const setToast = useVela((state) => state.setToast);
  const browser = useVela((state) => state.browser);
  const hydrated = useVela((state) => state.hydrated);
  const setWatchAddress = useVela((state) => state.setWatchAddress);
  const practiceXchainTarget = useVela((state) => state.practiceXchainTarget);
  const practiceXchainReverse = useVela((state) => state.practiceXchainReverse);
  const clearPracticeXchain = useVela((state) => state.clearPracticeXchain);
  const cancelToHome = useVela((state) => state.cancelToHome);
  const homeResetSeq = useVela((state) => state.homeResetSeq);
  const scrollRef = useRef<HTMLDivElement>(null);
  const practiceHoldings = useVela((state) => state.holdings);
  const telegram = useTelegramMode();
  // TON Connect needs a server-verified Telegram launch, not just a hash (mini-app.ts).
  const telegramSigning = useVerifiedTelegramLaunch();
  const show = telegramVisibility(telegram);
  // Telegram mode: Explore falls back to Home, Market is the TON-first screen; Swap opens from Assets, not a tab.
  const shownTab: Tab = visibleTab(tab, telegram);
  const net = useWalletNetwork();
  // Synchronous read of the vault list (addresses only, no keys) so a mainnet-only user doesn't see
  // onboarding flash while the mainnet module loads. Read after mount to keep SSR markup stable;
  // null until that read, so Telegram can stay blank rather than guess.
  const [vaultHint, setVaultHint] = useState<boolean | null>(null);
  useEffect(() => {
    try {
      setVaultHint(hasAnyMainnetWallet(localStorage));
    } catch {
      setVaultHint(false);
    }
  }, []);
  const mainnetVault = mainnetVaultPresent({ ready: net.ready, vault: Boolean(net.vault), hint: vaultHint ?? false });
  // Telegram opens the app only for a real Mainnet Wallet (never a Playground wallet or a watched
  // address the web left here) and otherwise gets TON-first set up; the web gate is unchanged.
  const gate = appGate({ telegram, sandboxWallet: Boolean(wallet), watching: Boolean(watchAddress), mainnetVault });
  const inApp = gate === "app";
  // Telegram before the vault list has been read at all: blank, so neither set up nor the app flashes.
  const blank = telegram && vaultHint === null && !net.ready;

  // Partner coin link (lib/telegram/coin-link.ts): the intent comes only
  // from the signed, server-verified start_param, lives in page-load
  // memory, waits through set up / locked / private-key states, then
  // opens Market once. Nothing is stored or tracked.
  const coinIntent = telegram && telegramSigning ? coinLinkIdFromSignedStartParam(telegramSigning.startParam) : null;
  const [coinWallet, setCoinWallet] = useState<TonWalletState>("loading");
  const [coinDelivered, setCoinDelivered] = useState(false);
  const [coinConsumed, setCoinConsumed] = useState(false);
  const coinNavigated = useRef(false);
  const consumeCoinLink = useCallback(() => setCoinConsumed(true), []);
  useEffect(() => {
    if (coinNavigated.current) return;
    if (coinLinkStep({ intent: coinIntent, consumed: coinConsumed, inApp, wallet: coinWallet }) !== "open") return;
    coinNavigated.current = true;
    setCoinDelivered(true);
    setTab("market");
  }, [coinIntent, coinConsumed, inApp, coinWallet, setTab]);
  const coinLinkId = coinDelivered && !coinConsumed && coinWallet === "ready" ? coinIntent : null;

  // GRAM request link (lib/vela/ton-claim-request.ts): public amount/@label/
  // note from the signed, server-verified start_param only — the unsigned
  // copy is never read. Waits through set up without consuming, then opens
  // Claim GRAM once; the page takes the intent from memory and prefills.
  // Nothing is stored, tracked, quoted or signed by opening it.
  const requestIntent = useMemo(
    () => (telegram && telegramSigning ? decodeTonClaimRequestStartParam(telegramSigning.startParam) : { kind: "none" as const }),
    [telegram, telegramSigning],
  );
  const requestNavigated = useRef(false);
  useEffect(() => {
    if (requestNavigated.current || requestIntent.kind === "none" || !inApp) return;
    requestNavigated.current = true;
    setTonClaimRequestIntent(requestIntent);
    setMore("tg-claim-gram");
  }, [requestIntent, inApp, setMore]);

  // Web GRAM envelope door: fixed public claim_gram intent from the
  // signed start_param only. Waits through set up, opens Claim GRAM
  // once, never quotes/signs/stores anything by opening.
  const gramClaimIntent = telegram && telegramSigning ? gramClaimIntentFromSignedStartParam(telegramSigning.startParam) : false;
  const gramClaimNavigated = useRef(false);
  useEffect(() => {
    if (gramClaimNavigated.current || !gramClaimIntent || !inApp) return;
    gramClaimNavigated.current = true;
    setMore("tg-claim-gram");
  }, [gramClaimIntent, inApp, setMore]);

  useEffect(() => {
    void useVela.persist.rehydrate();
  }, []);

  // Practice demo link (/?demo=1, lib/vela/demo-link.ts): consumed once per
  // page load, after rehydration so a restored watched address cannot win
  // Home over the demo. It only writes the existing sandbox preference —
  // the Mainnet Wallet vault is never touched, and the Mainnet pill /
  // Settings toggle is the way back. The param is stripped from the URL so
  // returning to Mainnet survives a reload. Telegram ignores it entirely.
  const [demoIntent, setDemoIntent] = useState(false);
  const demoConsumed = useRef(false);
  useEffect(() => {
    if (demoConsumed.current) return;
    const plan = demoLinkPlan({ search: window.location.search, telegram: isTelegramMode(), hydrated, watching: Boolean(watchAddress) });
    if (plan.kind === "wait") return;
    demoConsumed.current = true;
    if (plan.kind !== "enter") return;
    writePreference("sandbox");
    if (plan.clearWatch) setWatchAddress(null);
    setTab("home");
    setMore("root");
    setDemoIntent(true);
    setToast("Practice demo · practice funds, no real money");
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${withoutDemoParam(window.location.search)}${window.location.hash}`);
  }, [hydrated, watchAddress, setWatchAddress, setTab, setMore, setToast]);

  // iOS can leave the window scrolled after the keyboard closes, pushing the back bar under the status bar.
  useEffect(() => installShellScrollReset(), []);

  // Hide the bottom nav while the iOS keyboard is open — otherwise it ghosts above the keys.
  // Only while an editable field is focused: a visual viewport iOS never restores after the
  // keyboard closes must not strand the user with no nav (see keyboard-nav.ts).
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => installKeyboardNav(setKeyboardOpen), []);

  // Gate loss clears the Practice overlay state, not just the render:
  // it must never reopen without a tap after a network/watch switch.
  const practiceGate = net.ready && practiceChartAllowed({ telegram, network: net.network, hasPracticeWallet: Boolean(wallet), watching: Boolean(watchAddress) });
  useEffect(() => {
    if (!practiceGate && practiceXchainTarget) clearPracticeXchain();
  }, [practiceGate, practiceXchainTarget, clearPracticeXchain]);

  // Expiry is per toast instance: re-showing the same words (a second
  // unproven coin) restarts the timer instead of inheriting the first.
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [setToast, toast, toastSeq]);

  // Cancel lands Home at the top (store cancelHomeState): the shell scroll
  // container keeps its offset across tab switches, and a deep offset over
  // Home is the mostly-black screen Joe reported. Every cancel bumps the
  // sequence, so this runs even when Home was already the tab.
  useEffect(() => {
    if (homeResetSeq > 0) scrollRef.current?.scrollTo({ top: 0 });
  }, [homeResetSeq]);

  return (
    <div className="app-frame min-h-dvh text-fg lg:flex lg:h-dvh lg:overflow-hidden">
      <Atmosphere />
      <section className="relative z-10 mx-auto flex h-dvh w-full pt-[env(safe-area-inset-top)] lg:pt-0 max-w-lg flex-col border-line lg:w-112 lg:max-w-none lg:shrink-0 lg:border-x">
        {inApp && !telegram && net.ready && net.network === "sandbox" && wallet && !watchAddress ? (
          <div data-testid="practice-strip" className="sticky top-0 z-30 shrink-0 bg-bg/90 px-4 pt-2 pb-1 backdrop-blur-sm">
            <div className="flex items-center justify-center gap-2 rounded-full border border-[#e0b86a]/50 bg-[linear-gradient(180deg,rgba(224,184,106,0.16),rgba(224,184,106,0.05))] px-3 py-1.5 shadow-[inset_0_1px_0_rgba(255,248,220,0.2)]">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[#5fd4c4]" />
              <span className="truncate font-mono text-[9.5px] font-bold tracking-[0.08em] whitespace-nowrap text-[#f3e3bd] uppercase">{PRACTICE_STRIP}</span>
            </div>
          </div>
        ) : null}
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
          {blank ? (
            <div className="px-5 pt-5 pb-6" />
          ) : inApp ? (
            <WalletBody tab={shownTab} telegram={telegram} swapFromAssets={telegram && shownTab === "swap"} coinLinkId={coinLinkId} onCoinLinkConsumed={consumeCoinLink} />
          ) : gate === "telegram-setup" ? (
            <TelegramOnboarding />
          ) : (
            <Onboarding demo={demoIntent} />
          )}
        </div>
        {inApp && !keyboardOpen && !(browser && show.dappConnections) ? <Nav tabs={show.tabs} tab={shownTab} engraved={!telegram} onTab={(next) => { if (!telegram) setToast(null); setTab(next); }} /> : null}
        {/* Sheets gate themselves by mode too; Telegram simply has none outside the app. */}
        {!telegram || inApp ? <Sheets /> : null}
        {/* Shared Practice cross-chain overlay for Market/Explore doors.
            Same gate as the DEMO strip: web sandbox wallet, not watching.
            Gate loss hides it; nothing here can reach mainnet. */}
        {inApp && practiceXchainTarget && practiceGate ? (
          <Overlay label="Swap to other chains (practice)" surface="plain" onClose={cancelToHome}>
            <PracticeXchainPanel key={`${practiceXchainTarget.id}:${practiceXchainReverse ? "reverse" : "forward"}`} simulatedSol={practiceHoldings.SOL ?? 0} initialTarget={practiceXchainTarget} initialReverse={practiceXchainReverse} onClose={cancelToHome} />
          </Overlay>
        ) : null}
        <UpdateBar />
        {inApp && show.dappConnections ? <BrowserView /> : null}
        {telegram && telegramSigning && inApp ? (
          <Suspense fallback={null}>
            <TonConnectHost />
          </Suspense>
        ) : null}
        {coinIntent && !coinConsumed ? (
          <Suspense fallback={null}>
            <TonCoinLinkGate onWallet={setCoinWallet} />
          </Suspense>
        ) : null}
        {toast ? (
          <div className={`pointer-events-none absolute inset-x-4 bottom-24 z-50 flex items-center gap-2 rounded-control border border-line bg-surface text-sm text-fg ${telegram ? "px-4 py-3" : "py-1 pr-1 pl-4"}`} role="status">
            <span className="min-w-0 flex-1 py-2">{toast}</span>
            {!telegram ? (
              <button type="button" aria-label="Dismiss message" className="pointer-events-auto grid size-11 shrink-0 place-items-center rounded-full text-muted" onClick={() => setToast(null)}>
                <X className="size-4" aria-hidden />
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}

function WalletBody({ tab, telegram = false, swapFromAssets = false, coinLinkId = null, onCoinLinkConsumed }: { tab: Tab; telegram?: boolean; swapFromAssets?: boolean; coinLinkId?: TradableJettonId | null; onCoinLinkConsumed?: () => void }) {
  if (tab === "home") return <HomeView />;
  if (tab === "explore") return <ExploreView />;
  if (tab === "swap" && swapFromAssets) return <AssetsSwap />;
  if (tab === "swap") return <SwapView />;
  if (tab === "market") return telegram ? <TelegramMarketView coinLinkId={coinLinkId} onCoinLinkConsumed={onCoinLinkConsumed} /> : <MarketView />;
  return <MoreView />;
}

/** Telegram mode: the in-app Solana swap screen, opened from Assets (it isn't a bottom tab there). */
function AssetsSwap() {
  const cancelToHome = useVela((state) => state.cancelToHome);
  return (
    <div>
      <PageBar title="Solana swap" onBack={cancelToHome} />
      <SwapView />
    </div>
  );
}

function Nav({ tabs, tab, engraved = false, onTab }: { tabs: readonly Tab[]; tab: Tab; engraved?: boolean; onTab: (tab: Tab) => void }) {
  const items = TABS.filter((item) => tabs.includes(item.id));
  return (
    <nav className={`nav-safe grid ${items.length === 5 ? "grid-cols-5" : items.length === 3 ? "grid-cols-3" : "grid-cols-2"} border-t px-1 ${engraved ? "border-[#e0b86a]/30 bg-[linear-gradient(180deg,#17130d,#0c0a07)]" : "border-line bg-surface"}`}>
      {items.map((item) => {
        const Icon = item.icon;
        const active = tab === item.id;
        const swap = item.id === "swap";
        const label = item.id === "market" && engraved ? "ECOSYSTEM" : item.label;
        return (
          <button
            key={item.id}
            onClick={() => onTab(item.id)}
            aria-label={label}
            aria-current={active ? "page" : undefined}
            className={`flex h-16 flex-col items-center justify-center gap-1 text-xs focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#f1d08e] ${active ? (engraved ? "font-semibold text-[#e0b86a]" : "text-fg") : "text-muted"}`}
          >
            <span className={swap ? `grid size-11 place-items-center rounded-full ${engravedGoldButton}` : ""}>
              <Icon className="size-5" />
            </span>
            {swap ? null : <span className={label === "ECOSYSTEM" ? "text-[9px] font-bold tracking-[0.04em] whitespace-nowrap" : undefined}>{label}</span>}
            {engraved && active && !swap ? <span aria-hidden className="size-1 rounded-full bg-[#e0b86a]" /> : null}
          </button>
        );
      })}
    </nav>
  );
}

function Atmosphere() {
  return (
    <div className="app-atmosphere" aria-hidden="true">
      <div className="app-atmosphere__orb app-atmosphere__orb--gold" />
      <div className="app-atmosphere__orb app-atmosphere__orb--amber" />
      <div className="app-atmosphere__orb app-atmosphere__orb--bronze" />
      <div className="app-atmosphere__grain" />
    </div>
  );
}
