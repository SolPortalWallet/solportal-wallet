// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { BarChart3, Compass, Ellipsis, ArrowLeftRight, Wallet } from "lucide-react";
import { Blueprint } from "@/components/vela/blueprint";
import { BrowserView } from "@/components/vela/browser-view";
import { ExploreView } from "@/components/vela/explore-view";
import { HomeView } from "@/components/vela/home";
import { MarketView } from "@/components/vela/market-view";
import { MoreView } from "@/components/vela/more-view";
import { Onboarding } from "@/components/vela/onboarding";
import { Sheets } from "@/components/vela/sheets";
import { SwapView } from "@/components/vela/swap-view";
import { UpdateBar } from "@/components/vela/update-bar";
import { useVela, type Tab } from "@/lib/vela/store";
import { mainnetVaultPresent, showWalletApp, useWalletNetwork } from "@/lib/vela/network";
import { hasAnyMainnetWallet } from "@/lib/vela/mainnet-wallets";
import { installShellScrollReset } from "@/lib/vela/shell-scroll";
import { telegramVisibility, useTelegramMode, visibleTab } from "@/lib/telegram/mode";
import { PageBar } from "@/components/vela/more-ui";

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
  const toast = useVela((state) => state.toast);
  const setToast = useVela((state) => state.setToast);
  const browser = useVela((state) => state.browser);
  const telegram = useTelegramMode();
  const show = telegramVisibility(telegram);
  // Telegram mode: Explore / Market fall back to Home; Swap still opens (from Assets) but isn't a tab.
  const shownTab: Tab = visibleTab(tab, telegram);
  const net = useWalletNetwork();
  // Synchronous read of the vault list (addresses only, no keys) so a mainnet-only user doesn't see
  // onboarding flash while the mainnet module loads. Read after mount to keep SSR markup stable.
  const [vaultHint, setVaultHint] = useState(false);
  useEffect(() => {
    try {
      setVaultHint(hasAnyMainnetWallet(localStorage));
    } catch {
      setVaultHint(false);
    }
  }, []);
  const mainnetVault = mainnetVaultPresent({ ready: net.ready, vault: Boolean(net.vault), hint: vaultHint });
  const inApp = showWalletApp({ sandboxWallet: Boolean(wallet), watching: Boolean(watchAddress), mainnetVault });

  useEffect(() => {
    void useVela.persist.rehydrate();
  }, []);

  // iOS can leave the window scrolled after the keyboard closes, pushing the back bar under the status bar.
  useEffect(() => installShellScrollReset(), []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(timer);
  }, [setToast, toast]);

  return (
    <div className="app-frame min-h-dvh text-fg lg:flex lg:h-dvh lg:overflow-hidden">
      <Atmosphere />
      <section className="relative z-10 mx-auto flex h-dvh w-full pt-[env(safe-area-inset-top)] lg:pt-0 max-w-lg flex-col border-line lg:mx-0 lg:w-112 lg:max-w-none lg:shrink-0 lg:border-r">
        <div className="min-h-0 flex-1 overflow-y-auto">
          {inApp ? <WalletBody tab={shownTab} swapFromAssets={telegram && shownTab === "swap"} /> : <Onboarding />}
        </div>
        {inApp && !(browser && show.dappConnections) ? <Nav tabs={show.tabs} tab={shownTab} onTab={setTab} /> : null}
        <Sheets />
        <UpdateBar />
        {inApp && show.dappConnections ? <BrowserView /> : null}
        {toast ? (
          <div className="pointer-events-none absolute inset-x-4 bottom-24 z-50 rounded-control border border-line bg-surface px-4 py-3 text-sm text-fg">
            {toast}
          </div>
        ) : null}
      </section>
      <aside className="relative z-10 hidden min-h-0 flex-1 overflow-y-auto lg:block">
        <Blueprint />
      </aside>
    </div>
  );
}

function WalletBody({ tab, swapFromAssets = false }: { tab: Tab; swapFromAssets?: boolean }) {
  if (tab === "home") return <HomeView />;
  if (tab === "explore") return <ExploreView />;
  if (tab === "swap" && swapFromAssets) return <AssetsSwap />;
  if (tab === "swap") return <SwapView />;
  if (tab === "market") return <MarketView />;
  return <MoreView />;
}

/** Telegram mode: the in-app Solana swap screen, opened from Assets (it isn't a bottom tab there). */
function AssetsSwap() {
  const setMore = useVela((state) => state.setMore);
  return (
    <div>
      <PageBar title="Solana swap" onBack={() => setMore("assets")} />
      <SwapView />
    </div>
  );
}

function Nav({ tabs, tab, onTab }: { tabs: readonly Tab[]; tab: Tab; onTab: (tab: Tab) => void }) {
  const items = TABS.filter((item) => tabs.includes(item.id));
  return (
    <nav className={`nav-safe grid ${items.length === 5 ? "grid-cols-5" : "grid-cols-2"} border-t border-line bg-surface px-1`}>
      {items.map((item) => {
        const Icon = item.icon;
        const active = tab === item.id;
        const swap = item.id === "swap";
        return (
          <button
            key={item.id}
            onClick={() => onTab(item.id)}
            aria-label={item.label}
            className={`flex h-16 flex-col items-center justify-center gap-1 text-xs ${active ? "text-fg" : "text-muted"}`}
          >
            <span className={swap ? "grid size-10 place-items-center rounded-full bg-accent text-on-accent" : ""}>
              <Icon className="size-5" />
            </span>
            {swap ? null : item.label}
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
      <div className="app-atmosphere__orb app-atmosphere__orb--teal" />
      <div className="app-atmosphere__grain" />
    </div>
  );
}
