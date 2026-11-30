import { Suspense, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { lazyWithReload } from "@/lib/vela/chunk-reload";

// After a deploy, an open tab can ask for a chunk that no longer exists; lazyWithReload reloads once (see chunk-reload.ts).
const DevnetPage = lazyWithReload(() => import("@/components/vela/devnet-page"));
const MainnetPage = lazyWithReload(() => import("@/components/vela/mainnet-page"));
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  BookOpen,
  ChartNoAxesCombined,
  Check,
  ChevronRight,
  Copy,
  CreditCard,
  Eye,
  FlaskConical,
  Gauge,
  GraduationCap,
  History,
  Images,
  Info,
  KeyRound,
  Layers,
  LifeBuoy,
  Link2,
  MessageCircle,
  Palette,
  ShieldCheck,
  Sparkles,
  Trash2,
  Vault,
  WalletCards,
} from "lucide-react";
import { formatAmt, formatUsd, shortAddr } from "@/lib/vela/format";
import { loadKeypair } from "@/lib/vela/devnet";
import { type TxIntent } from "@/lib/vela/provider";
import { priorityFeeSol, useVela, type Priority } from "@/lib/vela/store";
import { resolveCardSkin } from "@/lib/vela/card-skins";
import { holdingsUsd, tokenBySymbol, tokenLookup } from "@/lib/vela/tokens";
import { useMarket } from "@/lib/vela/use-market";
import { ActivityView } from "@/components/vela/activity-view";
import { Blueprint } from "@/components/vela/blueprint";
import { LearnGuide } from "@/components/vela/explore-learn";
import { IconTile, PageBar, SettingsGroup, SettingsRow, type Tone } from "@/components/vela/more-ui";
import { AccountAvatar } from "@/components/vela/wallets-sheet";
import { GhostButton, Mark, Overlay, PrimaryButton, SectionLabel } from "@/components/vela/ui";
import { Collectibles } from "@/components/vela/home";
import { NftArt } from "@/components/vela/sheets";
import { StakeView } from "@/components/vela/stake-view";
import { SupportChat } from "@/components/vela/support-chat";
import { WatchAddressForm } from "@/components/vela/watch-address";
import { RewardsView } from "@/components/vela/rewards-page";
import { IncineratorCard } from "@/components/vela/incinerator-card";
import type { NftHolding } from "@/lib/vela/helius-parse";
import { isPlaygroundOnlyRoute, useWalletNetwork } from "@/lib/vela/network";
import { PlaygroundPrompt } from "@/components/vela/playground-prompt";
import { BUY_PARTNER, buyMode, isMoonPayTestKey } from "@/lib/vela/buy";


type IconType = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

const APP_VERSION = "0.1 sandbox";
const PRIORITY_LABEL: Record<Priority, string> = { low: "Standard", fast: "Fast", protect: "Protected" };
const LST_SYMBOLS = ["JitoSOL", "mSOL", "bSOL", "INF"] as const;

export function MoreView() {
  const more = useVela((state) => state.more);
  const hasPlayground = useVela((state) => Boolean(state.wallet || state.watchAddress));
  const { network } = useWalletNetwork();

  // A mainnet-only device has no Playground wallet: sandbox pages explain instead of showing demo data.
  if (!hasPlayground && isPlaygroundOnlyRoute(more, network)) return <PlaygroundOnlyPage route={more} />;

  if (more === "devnet")
    return (
      <Suspense fallback={<PageBar title="Devnet" />}>
        <DevnetPage />
      </Suspense>
    );
  if (more === "mainnet")
    return (
      <Suspense fallback={<PageBar title="Mainnet Wallet" />}>
        <MainnetPage />
      </Suspense>
    );
  if (more === "incinerator") return <IncineratorPage />;
  if (more === "activity") return <ActivityPage />;
  if (more === "stake") return <StakePage />;
  if (more === "watch") return <WatchWalletPage />;
  if (more === "collectibles") return <CollectiblesPage />;
  if (more === "buy") return <BuyPage />;
  if (more === "sites") return <SitesPage />;
  if (more === "pro") return <ProPage />;
  if (more === "security") return <SecurityPage />;
  if (more === "blueprint") return <BlueprintPage />;
  if (more === "support") return <SupportPage />;
  if (more === "revenue") return <RevenuePage />;
  if (more === "rewards") return <RewardsPage />;
  return <MoreRoot />;
}

function MoreRoot() {
  const setMore = useVela((state) => state.setMore);
  const setSheet = useVela((state) => state.setSheet);
  const wallet = useVela((state) => state.wallet);
  const revenue = useVela((state) => state.revenue);
  const pro = useVela((state) => state.pro);
  const priority = useVela((state) => state.priority);
  const resetWallet = useVela((state) => state.resetWallet);
  const cardSkinName = useVela((state) => resolveCardSkin(state.cardSkins, state.activeAccountId).name);
  const watchAddress = useVela((state) => state.watchAddress);
  const accounts = useVela((state) => state.accounts);
  const activity = useVela((state) => state.activity);
  const connected = useVela((state) => state.connected);
  const nfts = useVela((state) => state.nfts);
  const holdings = useVela((state) => state.holdings);
  const nativeStakes = useVela((state) => state.nativeStakes);
  const activeAccount = useVela((state) => state.accounts.find((account) => account.id === state.activeAccountId) ?? null);
  const market = useMarket();
  const [learn, setLearn] = useState(false);
  const [about, setAbout] = useState(false);
  const { network: buyNetwork, vault: mainnetVault, mainnetName } = useWalletNetwork();
  // Mainnet-only device: the profile is the Mainnet Wallet and sandbox numbers stay hidden.
  const mainnetOnly = !wallet && !watchAddress && Boolean(mainnetVault);

  const watching = activeAccount?.kind === "watch" || (!activeAccount && Boolean(watchAddress));
  const stakedUsd = useMemo(() => {
    if (watching) return 0;
    const price = (symbol: string) => market.tokens[symbol]?.priceUsd ?? tokenLookup(symbol)?.priceUsd ?? 0;
    const native = nativeStakes.reduce((sum, item) => sum + item.amountSol, 0) * price("SOL");
    const lst = LST_SYMBOLS.reduce((sum, symbol) => sum + (holdings[symbol] ?? 0) * price(symbol), 0);
    return native + lst;
  }, [holdings, market.tokens, nativeStakes, watching]);
  const revenueTotal = revenue.swapFeesUsd + revenue.stakeRevUsd + revenue.onrampRevUsd;

  const actions: Array<{ label: string; icon: IconType; tone: Tone; run: () => void }> = [
    { label: "Mainnet", icon: Vault, tone: "gold", run: () => setMore("mainnet") },
    { label: "Buy", icon: CreditCard, tone: "emerald", run: () => setMore("buy") },
    { label: "Stake", icon: Layers, tone: "sky", run: () => setMore("stake") },
    { label: "Collectibles", icon: Images, tone: "rose", run: () => setMore("collectibles") },
    { label: "Activity", icon: History, tone: "gold", run: () => setMore("activity") },
    { label: "Watch", icon: Eye, tone: "cyan", run: () => setMore("watch") },
    { label: "Sites", icon: Link2, tone: "blue", run: () => setMore("sites") },
    { label: "Support", icon: LifeBuoy, tone: "orange", run: () => setMore("support") },
    { label: "Learn", icon: GraduationCap, tone: "lime", run: () => setLearn(true) },
    { label: "Devnet", icon: FlaskConical, tone: "emerald", run: () => setMore("devnet") },
  ];

  return (
    <div className="pb-10">
      <div className="sticky top-0 z-20 flex h-14 items-center justify-between bg-bg/85 px-5 backdrop-blur-md">
        <h1 className="text-xl font-semibold tracking-tight">More</h1>
        {buyNetwork === "mainnet" ? (
          <span className="rounded-full border border-[#e0b86a]/60 bg-[#e0b86a]/10 px-3 py-1.5 font-mono text-[10px] font-semibold tracking-widest text-[#e0b86a] uppercase">Mainnet</span>
        ) : (
          <span className="rounded-full border border-line px-3 py-1.5 font-mono text-[10px] tracking-widest text-muted uppercase">Sandbox</span>
        )}
      </div>

      <div className="px-4">
        {mainnetOnly && mainnetVault ? (
          <ProfileCard
            name={mainnetName ?? "Mainnet Wallet"}
            address={mainnetVault.address}
            kindLabel="Mainnet wallet"
            watching={false}
            switchLabel="Open"
            onSwitch={() => setMore("mainnet")}
          />
        ) : (
        <ProfileCard
          name={activeAccount?.name ?? (watching ? "Watched wallet" : "Main Wallet")}
          address={activeAccount?.address ?? watchAddress ?? wallet?.address ?? ""}
          kindLabel={watching ? null : wallet?.mode === "passkey" ? "Passkey wallet" : activeAccount?.kind === "imported" ? "Imported wallet" : "Seed wallet"}
          watching={watching}
          onSwitch={() => setSheet({ kind: "wallets" })}
        />
        )}

        <div className="mt-4 grid grid-cols-4 gap-x-2 gap-y-3 rounded-card border border-line/70 bg-surface/90 px-2 py-4">
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              onClick={action.run}
              className="flex flex-col items-center gap-1.5 rounded-control py-1 transition-transform active:scale-95"
            >
              <IconTile icon={action.icon} tone={action.tone} size="lg" />
              <span className="text-xs font-medium text-fg/90">{action.label}</span>
            </button>
          ))}
        </div>

        <MainnetCard onOpen={() => setMore("mainnet")} />

        <ProCard pro={pro} onOpen={() => setMore("pro")} />

        <SettingsGroup title="Wallet">
          <SettingsRow icon={History} tone="gold" title="Activity" subtitle="Swaps, dApps, fiat, stake, and burns" value={activity.length || undefined} onClick={() => setMore("activity")} />
          <SettingsRow icon={Images} tone="rose" title="Collectibles" subtitle={watching ? "NFTs in the watched wallet" : buyNetwork === "mainnet" ? "Your Mainnet Wallet's NFTs" : "NFTs for this wallet"} value={!watching && buyNetwork !== "mainnet" && wallet && nfts.length ? nfts.length : undefined} onClick={() => setMore("collectibles")} />
          <SettingsRow icon={Link2} tone="blue" title="Connected sites" subtitle="Permissions granted in Explore" value={connected.length || "None"} onClick={() => setMore("sites")} />
          <SettingsRow icon={Eye} tone="cyan" title="Watch a wallet" subtitle={watchAddress ? `Watching ${shortAddr(watchAddress)}` : "Live holdings for any public address"} onClick={() => setMore("watch")} />
          <SettingsRow icon={WalletCards} tone="slate" title="Manage wallets" subtitle="Switch, add, rename, or remove" value={accounts.length || undefined} onClick={() => setSheet({ kind: "wallets" })} />
          <SettingsRow icon={Palette} tone="gold" title="Card style" subtitle="Artwork behind your Home balance" value={cardSkinName} onClick={() => setSheet({ kind: "card-skin" })} />
        </SettingsGroup>

        <SettingsGroup title="Earn & Buy">
          <SettingsRow icon={Layers} tone="sky" title="Stake" subtitle="Liquid or native SOL staking" value={wallet && stakedUsd > 0.005 ? formatUsd(stakedUsd) : undefined} onClick={() => setMore("stake")} />
          <SettingsRow icon={CreditCard} tone="emerald" title="Buy crypto" subtitle={buyNetwork === "mainnet" ? "Coming soon" : "Card via MoonPay (test mode)"} onClick={() => setMore("buy")} />
        </SettingsGroup>

        <SettingsGroup title="Security">
          <SettingsRow
            icon={KeyRound}
            tone="amber"
            title="Recovery & security"
            subtitle={wallet?.phrase ? "Recovery phrase, drainer preview" : "Passkey recovery, drainer preview"}
            onClick={() => setMore("security")}
          />
          <SettingsRow icon={Gauge} tone="teal" title="Network & priority fees" subtitle="Priority preset and custom RPC" value={PRIORITY_LABEL[priority]} onClick={() => setMore("pro")} />
        </SettingsGroup>

        <SettingsGroup title="Help">
          <SettingsRow icon={MessageCircle} tone="orange" title="Support chat" subtitle="Help bot and contact the team" onClick={() => setMore("support")} />
          <SettingsRow icon={GraduationCap} tone="lime" title="SolPortal guide" subtitle="Protect and grow your crypto" onClick={() => setLearn(true)} />
          <SettingsRow icon={BookOpen} tone="slate" title="Flight manual" subtitle="Architecture, fees, roadmap" onClick={() => setMore("blueprint")} />
          <SettingsRow icon={Info} tone="slate" title="About SolPortal" value={APP_VERSION} onClick={() => setAbout(true)} />
        </SettingsGroup>

        <SettingsGroup title="Owner">
          <SettingsRow icon={ChartNoAxesCombined} tone="gold" title="Revenue" subtitle="Swap, stake, and on-ramp fees" value={formatUsd(revenueTotal)} onClick={() => setMore("revenue")} />
        </SettingsGroup>

        {wallet ? (
          <ul className="mt-6 overflow-hidden rounded-card border border-line/70 bg-surface/90">
            <SettingsRow icon={Trash2} tone="red" title="Erase sandbox wallet" danger chevron={false} onClick={resetWallet} />
          </ul>
        ) : null}
        <p className="mt-4 text-center font-mono text-[10px] tracking-widest text-muted/70 uppercase">SolPortal · {APP_VERSION}</p>
      </div>

      {learn ? <LearnGuide onClose={() => setLearn(false)} /> : null}
      {about ? (
        <Overlay label="About SolPortal" onClose={() => setAbout(false)}>
          <div className="flex items-center gap-3">
            <Mark className="size-12" />
            <div>
              <h2 className="text-xl font-semibold tracking-tight">SolPortal</h2>
              <p className="font-mono text-xs text-muted">Version {APP_VERSION}</p>
            </div>
          </div>
          <p className="mt-4 text-sm leading-relaxed text-pretty text-muted">
            A non-custodial Solana wallet sandbox. Prices, quotes, and stake data are live; swaps, stakes, and signatures are simulated and nothing broadcasts.
          </p>
        </Overlay>
      ) : null}
    </div>
  );
}

function ProfileCard({
  name,
  address,
  kindLabel,
  watching,
  onSwitch,
  switchLabel = "Switch",
}: {
  name: string;
  address: string;
  kindLabel: string | null;
  watching: boolean;
  onSwitch: () => void;
  switchLabel?: string;
}) {
  const setToast = useVela((state) => state.setToast);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setToast("Address copied");
    } catch {
      setToast("Couldn't copy the address");
    }
  }

  return (
    <div
      className="relative mt-1 overflow-hidden rounded-card border border-[#e0b86a]/25 p-4"
      style={{ background: "linear-gradient(135deg, #1d1a14 0%, #15130f 55%, #262014 100%)" }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute -top-16 -right-12 size-48 rounded-full"
        style={{ background: "radial-gradient(circle, rgb(224 184 106 / 0.22) 0%, transparent 70%)" }}
      />
      <div className="relative flex items-center gap-3">
        <AccountAvatar name={name} active />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-[17px] font-semibold">{name}</p>
            {watching ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-cyan-400/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-300">
                <Eye className="size-3" aria-hidden />
                Watch-only
              </span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => void copy()}
            aria-label="Copy address"
            className="mt-0.5 inline-flex items-center gap-1.5 rounded-md font-mono text-xs text-muted active:text-fg"
          >
            {address ? shortAddr(address) : "No address"}
            {copied ? <Check className="size-3.5 text-emerald-300" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
            {copied ? <span className="font-sans text-emerald-300">Copied</span> : null}
          </button>
        </div>
        <button
          type="button"
          onClick={onSwitch}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-[#e0b86a]/40 bg-[#e0b86a]/10 px-3 text-sm font-medium text-[#e0b86a] active:bg-[#e0b86a]/20"
        >
          <ArrowLeftRight className="size-3.5" aria-hidden />
          {switchLabel}
        </button>
      </div>
      {kindLabel ? (
        <p className="relative mt-3 flex items-center gap-1.5 border-t border-white/5 pt-3 text-xs text-muted">
          <ShieldCheck className="size-3.5 text-[#e0b86a]" aria-hidden />
          {kindLabel} · keys stay on this device
        </p>
      ) : (
        <p className="relative mt-3 border-t border-white/5 pt-3 text-xs text-muted">View balances only. This app can't sign or send from a watched wallet.</p>
      )}
    </div>
  );
}

function MainnetCard({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="relative mt-4 flex w-full items-center gap-3 overflow-hidden rounded-card border border-[#e0b86a]/45 p-4 text-left active:scale-[0.99]"
      style={{ background: "linear-gradient(135deg, #2a2213 0%, #15130f 60%, #2f2614 100%)" }}
    >
      <IconTile icon={Vault} tone="gold" size="lg" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="text-[16px] font-semibold">Mainnet Wallet</span>
          <span className="rounded-full border border-[#e0b86a]/60 px-1.5 py-px font-mono text-[9px] font-semibold tracking-widest text-[#e0b86a] uppercase">Beta</span>
        </span>
        <span className="mt-0.5 block text-xs text-muted">Real SOL · send & receive · up to 0.5 SOL per send</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-[#e0b86a]" aria-hidden />
    </button>
  );
}

function ProCard({ pro, onOpen }: { pro: boolean; onOpen: () => void }) {
  const perks = ["Protected priority fees", "Custom RPC endpoint", "30-day P&L chart"];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="pro-shimmer relative mt-4 block w-full overflow-hidden rounded-card border border-[#e0b86a]/40 p-4 text-left"
      style={{ background: "linear-gradient(125deg, #3a2c12 0%, #1c160c 42%, #4b3816 78%, #6b5020 100%)" }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute -right-10 -bottom-14 size-44 rounded-full"
        style={{ background: "radial-gradient(circle, rgb(240 207 138 / 0.4) 0%, transparent 68%)" }}
      />
      <span className="relative flex items-start justify-between gap-3">
        <span>
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-widest text-[#f0cf8a] uppercase">
            <Sparkles className="size-3.5" aria-hidden />
            SolPortal Pro
          </span>
          <span className="mt-1 block text-lg leading-tight font-semibold">{pro ? "Pro is active" : "Trade like a pro"}</span>
        </span>
        <span className="shrink-0 text-right">
          <span className="block text-lg leading-tight font-semibold text-[#f0cf8a]">$9</span>
          <span className="block text-[10px] text-fg/60">/ month · illustrative</span>
        </span>
      </span>
      <ul className="relative mt-3 space-y-1.5">
        {perks.map((perk) => (
          <li key={perk} className="flex items-center gap-2 text-sm text-fg/85">
            <Check className="size-3.5 text-[#f0cf8a]" aria-hidden />
            {perk}
          </li>
        ))}
      </ul>
      <span className="relative mt-4 inline-flex h-10 items-center justify-center rounded-full bg-gradient-to-r from-[#f0cf8a] to-[#c99a4a] px-5 text-sm font-semibold text-on-accent">
        {pro ? "Manage Pro" : "See Pro"}
      </span>
      {pro ? <span className="relative mt-2 block text-[11px] text-fg/55">Active in this sandbox</span> : null}
    </button>
  );
}

const PLAYGROUND_TITLES: Record<string, string> = {
  stake: "Stake",
  collectibles: "Collectibles",
  activity: "Activity",
  sites: "Connected sites",
  security: "Security",
  rewards: "Daily rewards",
  revenue: "Revenue",
  buy: "Buy crypto",
};

function PlaygroundOnlyPage({ route }: { route: string }) {
  const { vault } = useWalletNetwork();
  return (
    <SubPage title={PLAYGROUND_TITLES[route] ?? "Playground"}>
      <PlaygroundPrompt mainnet={Boolean(vault)} />
    </SubPage>
  );
}

function SubPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <PageBar title={title} />
      <div className="px-5 pt-4 pb-8">{children}</div>
    </div>
  );
}

/** Mainnet Incinerator as its own page, opened from the Mainnet Wallet. Back returns to the wallet. */
function IncineratorPage() {
  const setMore = useVela((state) => state.setMore);
  return (
    <div>
      <PageBar title="Incinerator" onBack={() => setMore("mainnet")} />
      <div className="px-5 pb-8">
        <IncineratorCard />
      </div>
    </div>
  );
}

function ActivityPage() {
  return (
    <div>
      <PageBar title="Activity" />
      <ActivityView hideTitle />
    </div>
  );
}

function StakePage() {
  return (
    <div>
      <PageBar title="Stake" />
      <StakeView />
    </div>
  );
}

function BlueprintPage() {
  return (
    <div>
      <PageBar title="Flight manual" />
      <Blueprint embedded />
    </div>
  );
}

function RewardsPage() {
  return (
    <SubPage title="Daily rewards">
      <RewardsView />
    </SubPage>
  );
}

function SupportPage() {
  return (
    <SubPage title="Support">
      <SupportChat />
    </SubPage>
  );
}

function RevenuePage() {
  const revenue = useVela((state) => state.revenue);
  const total = revenue.swapFeesUsd + revenue.stakeRevUsd + revenue.onrampRevUsd;
  const stats: Array<{ label: string; detail: string; value: number; icon: IconType; tone: Tone }> = [
    { label: "Swap fees", detail: "Platform fee on swaps", value: revenue.swapFeesUsd, icon: ArrowLeftRight, tone: "gold" },
    { label: "Stake", detail: "Liquid-staking rebates", value: revenue.stakeRevUsd, icon: Layers, tone: "sky" },
    { label: "On-ramp", detail: "Partner affiliate", value: revenue.onrampRevUsd, icon: CreditCard, tone: "emerald" },
  ];
  return (
    <SubPage title="Revenue">
      <div
        className="rounded-card border border-[#e0b86a]/25 p-4"
        style={{ background: "linear-gradient(135deg, #1d1a14 0%, #15130f 60%, #262014 100%)" }}
      >
        <p className="font-mono text-[11px] tracking-widest text-muted uppercase">Total recorded</p>
        <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">{formatUsd(total)}</p>
        <p className="mt-1 text-xs text-muted">Owner earnings this sandbox wallet has recorded. Simulated — nothing is collected.</p>
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-card border border-line/70 bg-surface/90 p-3">
            <IconTile icon={stat.icon} tone={stat.tone} />
            <dt className="mt-3 text-xs text-muted">{stat.label}</dt>
            <dd className="mt-0.5 text-[15px] font-semibold tabular-nums">{formatUsd(stat.value)}</dd>
          </div>
        ))}
      </dl>
      <ul className="mt-4 overflow-hidden rounded-card border border-line/70 bg-surface/90">
        {stats.map((stat) => (
          <li key={stat.label} className="flex items-center justify-between gap-3 border-b border-line/70 px-4 py-3 text-sm last:border-b-0">
            <span className="text-muted">{stat.detail}</span>
            <span className="tabular-nums">{total > 0 ? `${((stat.value / total) * 100).toFixed(0)}%` : "—"}</span>
          </li>
        ))}
      </ul>
    </SubPage>
  );
}

function WatchWalletPage() {
  return (
    <SubPage title="Watch a wallet">
      <p className="mb-4 text-sm text-pretty text-muted">
        Paste any public Solana address to see live balances, logos, staking, and dust accounts. This app cannot sign or send from a watched wallet.
      </p>
      <WatchAddressForm compact />
    </SubPage>
  );
}

function CollectiblesPage() {
  const nfts = useVela((state) => state.nfts);
  const setSheet = useVela((state) => state.setSheet);
  const watchAddress = useVela((state) => state.watchAddress);
  const setMore = useVela((state) => state.setMore);
  const { network, mainnetAddress } = useWalletNetwork();
  // Mainnet: the real NFTs of the Mainnet Wallet (read by address, no key). Never the playground's demo NFTs.
  const onMainnet = !watchAddress && network === "mainnet" && Boolean(mainnetAddress);
  const readAddress = watchAddress ?? (onMainnet ? mainnetAddress : null);
  const [watched, setWatched] = useState<NftHolding[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!readAddress) {
      setWatched(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    void fetch(`/api/wallet?address=${encodeURIComponent(readAddress)}`, { signal: controller.signal })
      .then(async (res) => {
        const body = (await res.json()) as { nfts?: NftHolding[] };
        if (!res.ok) throw new Error("failed");
        return body.nfts ?? [];
      })
      .then((items) => {
        if (!controller.signal.aborted) setWatched(items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setWatched([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [readAddress]);

  const items = readAddress
    ? (watched ?? []).map((nft) => ({ ...nft, pattern: undefined }))
    : nfts.map((nft) => ({
        id: nft.id,
        name: nft.name,
        collection: nft.collection,
        image: nft.image ?? null,
        pattern: nft.pattern,
      }));

  return (
    <SubPage title="Collectibles">
      {watchAddress ? (
        <Collectibles items={items} empty={loading ? "Loading collectibles…" : "No NFTs in this wallet."} />
      ) : onMainnet ? (
        <>
          <div className="grid grid-cols-1 gap-2">
            <GhostButton onClick={() => setMore("mainnet")}>
              <ArrowDownLeft className="mr-1.5 size-4" /> Receive
            </GhostButton>
          </div>
          <p className="mt-2 text-xs text-muted">Your Mainnet Wallet&apos;s real NFTs. Sending NFTs on Mainnet is coming soon.</p>
          <div className="mt-4">
            <Collectibles items={items} empty={loading ? "Loading collectibles…" : "No NFTs in your Mainnet Wallet yet."} />
          </div>
        </>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <PrimaryButton onClick={() => setSheet(items.length ? { kind: "nft", id: items[0]!.id } : { kind: "receive" })}>
              <ArrowUpRight className="mr-1.5 size-4" /> Send
            </PrimaryButton>
            <GhostButton onClick={() => setSheet({ kind: "receive" })}>
              <ArrowDownLeft className="mr-1.5 size-4" /> Receive
            </GhostButton>
          </div>
          <p className="mt-2 text-xs text-muted">Tap an NFT to send it.</p>
          {items.length === 0 ? (
            <p className="mt-6 text-center text-sm text-muted">No NFTs yet. Tap Receive to get one.</p>
          ) : (
            <ul className="mt-4 grid grid-cols-2 gap-3">
              {items.map((nft) => (
                <li key={nft.id}>
                  <button type="button" className="w-full text-left" onClick={() => setSheet({ kind: "nft", id: nft.id })}>
                    <NftArt nft={nft} className="aspect-square w-full rounded-card" />
                    <p className="mt-2 truncate text-sm font-medium">{nft.name}</p>
                    <p className="truncate text-xs text-muted">{nft.collection}</p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </SubPage>
  );
}

const SOL_MINT = "So11111111111111111111111111111111111111112";
const BUY_PRESETS = [20, 25, 50] as const;
/** MoonPay: $20 minimum (moonpay.com/buy/sol); per-purchase max depends on the buyer's verification level. */
const MOONPAY_LIMITS = { min: 20, max: 30_000 } as const;

const SOL_PRICE_POLL_MS = 5_000;
/** Without a fresh tick for this long the dot goes grey again. */
const SOL_PRICE_STALE_MS = 30_000;

type SolPriceState = { price: number; live: boolean; updatedAt: number | null };

async function fetchSolPrice(): Promise<number | null> {
  // Single-mint route first; the batch route is a separate cache and Jupiter call, so it covers a miss.
  const urls = [`/api/price?mint=${SOL_MINT}`, `/api/prices?mints=${SOL_MINT}`];
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const body = (await res.json()) as { priceUsd?: number | null; prices?: Record<string, { priceUsd: number | null }> };
      const price = body.priceUsd ?? body.prices?.[SOL_MINT]?.priceUsd ?? null;
      if (typeof price === "number" && Number.isFinite(price) && price > 0) return price;
    } catch {
      /* try the next source */
    }
  }
  return null;
}

function useLiveSolPrice(): SolPriceState {
  const market = useMarket();
  const marketSol = market.tokens.SOL;
  const marketLive = market.live && marketSol?.source === "live" && marketSol.priceUsd > 0;
  const [state, setState] = useState<SolPriceState>(() => ({
    price: marketLive ? marketSol.priceUsd : tokenBySymbol("SOL").priceUsd,
    live: false,
    updatedAt: null,
  }));
  const [now, setNow] = useState(() => Date.now());

  // Until the first tick lands, show the market snapshot's live SOL price rather than the built-in table.
  useEffect(() => {
    if (marketLive) setState((prev) => (prev.updatedAt === null ? { ...prev, price: marketSol.priceUsd } : prev));
  }, [marketLive, marketSol?.priceUsd]);

  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      const price = await fetchSolPrice();
      const at = Date.now();
      if (stopped) return;
      setNow(at);
      if (price !== null) setState({ price, live: true, updatedAt: at });
    };
    void tick();
    const id = window.setInterval(() => void tick(), SOL_PRICE_POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, []);

  const fresh = state.live && state.updatedAt !== null && now - state.updatedAt < SOL_PRICE_STALE_MS;
  return { ...state, live: fresh };
}

const MOONPAY_KEY = (import.meta.env.VITE_MOONPAY_PUBLISHABLE_KEY as string | undefined)?.trim() ?? "";

/** MoonPay hosted widget, test mode only: a pk_test_ key opens MoonPay's sandbox (test cards, no real money). Devnet only. */
function openMoonPay(usd: number) {
  if (!isMoonPayTestKey(MOONPAY_KEY)) return;
  const params = new URLSearchParams({
    apiKey: MOONPAY_KEY,
    currencyCode: "sol",
    baseCurrencyCode: "usd",
    baseCurrencyAmount: String(Math.round(usd)),
  });
  let address: string | undefined;
  try {
    address = loadKeypair()?.publicKey.toBase58();
  } catch {
    address = undefined;
  }
  if (address) params.set("walletAddress", address);
  window.open(`https://buy.moonpay.com/?${params.toString()}`, "_blank", "noopener,noreferrer");
}

function BuyPage() {
  const { ready, network } = useWalletNetwork();
  if (!ready) return <SubPage title="Buy">{null}</SubPage>;
  if (buyMode(network, MOONPAY_KEY) === "coming-soon") return <BuyComingSoon />;
  return <DevnetBuyPage />;
}

/** Mainnet: no live MoonPay key and no registered business yet, so nothing opens and nothing is charged. */
function BuyComingSoon() {
  return (
    <SubPage title="Buy">
      <div className="rounded-card border border-line bg-surface px-4 py-6 text-center">
        <IconTile icon={CreditCard} tone="emerald" size="lg" />
        <p className="mt-3 text-lg font-semibold">Buy coming soon</p>
        <p className="mt-2 text-sm text-pretty text-muted">
          Buying SOL with a card through MoonPay is not live on mainnet yet. To fund your Mainnet Wallet, send SOL to its address from another wallet or exchange.
        </p>
      </div>
    </SubPage>
  );
}

function DevnetBuyPage() {
  const priority = useVela((state) => state.priority);
  const setSheet = useVela((state) => state.setSheet);
  const [preset, setPreset] = useState<number | "other">(25);
  const [custom, setCustom] = useState("");
  const partner = BUY_PARTNER;
  const testMode = isMoonPayTestKey(MOONPAY_KEY);
  const sol = useLiveSolPrice();
  const usd = preset === "other" ? Number(custom.replace(/[^0-9.]/g, "")) || 0 : preset;
  const limits = MOONPAY_LIMITS;
  const spread = 0.015;
  const out = usd > 0 ? (usd * (1 - spread)) / sol.price : 0;
  const commission = usd * 0.01;
  const problem =
    usd <= 0
      ? "Enter an amount."
      : usd < limits.min
        ? `${partner}'s minimum is ${formatUsd(limits.min)}.`
        : usd > limits.max
          ? `${partner}'s maximum is ${formatUsd(limits.max)} per purchase.`
          : null;

  function review() {
    if (problem) return;
    const intent: TxIntent = {
      kind: "buy",
      origin: "https://solportal.wallet",
      site: partner,
      verified: true,
      title: `Buy SOL with ${partner}`,
      usd,
      symbol: "SOL",
      amountOut: out,
      commissionUsd: commission,
      partner,
      networkFeeSol: priorityFeeSol(priority),
      effects: [{ symbol: "SOL", delta: out, usd }],
      authorities: [],
      warnings: [
        {
          level: "info",
          title: "Card fees stay with the partner",
          detail: `Illustrative ${partner} spread 1.5%. SolPortal affiliate is 1% (${formatUsd(commission)}), paid by the partner — not added on top.`,
        },
      ],
    };
    setSheet({ kind: "sign", intent });
  }

  return (
    <SubPage title="Buy">
      <p className="text-sm text-pretty text-muted">
        On iOS the live purchase has to open outside the in-app purchase flow. Apple does not allow buying crypto with IAP.
      </p>
      <div className="mt-4 flex items-center justify-between rounded-control border border-line bg-surface px-3 py-2">
        <span className="text-sm text-muted">SOL price</span>
        <span className="flex items-center gap-2 font-mono text-sm tabular-nums">
          <span className={`size-2 rounded-full ${sol.live ? "animate-pulse bg-emerald-400" : "bg-muted"}`} />
          {formatUsd(sol.price)}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-4 gap-2">
        {BUY_PRESETS.map((value) => (
          <button
            key={value}
            onClick={() => setPreset(value)}
            className={`h-11 rounded-control border text-sm ${preset === value ? "border-accent bg-accent text-on-accent" : "border-line"}`}
          >
            ${value}
          </button>
        ))}
        <button
          onClick={() => setPreset("other")}
          className={`h-11 rounded-control border text-sm ${preset === "other" ? "border-accent bg-accent text-on-accent" : "border-line"}`}
        >
          Other
        </button>
      </div>
      {preset === "other" ? (
        <label className="mt-2 flex h-12 items-center gap-1 rounded-control border border-accent bg-bg px-3">
          <span className="text-muted">$</span>
          <input
            autoFocus
            inputMode="decimal"
            value={custom}
            onChange={(event) => setCustom(event.target.value.replace(/[^0-9.]/g, "").slice(0, 9))}
            placeholder="Enter amount"
            className="min-w-0 flex-1 bg-transparent text-lg tabular-nums outline-none"
          />
          <span className="text-xs text-muted">USD</span>
        </label>
      ) : null}
      <p className="mt-2 text-xs text-muted">
        {`${partner} limits: ${formatUsd(limits.min)} minimum, up to ${formatUsd(limits.max)} per purchase depending on your ${partner} verification level.`}
      </p>
      <p className="mt-3 rounded-control border border-line bg-surface px-4 py-3 text-sm">
        {partner} {testMode ? "(test mode, devnet only)" : "(preview, devnet only)"}
      </p>
      {problem ? (
        <p className="mt-4 text-sm text-danger">{problem}</p>
      ) : (
        <p className="mt-4 text-sm text-muted">
          You receive about {formatAmt(out, 4)} SOL after the partner spread. Affiliate {formatUsd(commission)}.
        </p>
      )}
      <div className="mt-4">
        <PrimaryButton disabled={Boolean(problem)} onClick={review}>
          Review purchase
        </PrimaryButton>
        {testMode ? (
          <GhostButton disabled={Boolean(problem)} onClick={() => openMoonPay(usd)}>
            Open MoonPay (test mode)
          </GhostButton>
        ) : null}
      </div>
    </SubPage>
  );
}

function SitesPage() {
  const connected = useVela((state) => state.connected);
  const revokeSite = useVela((state) => state.revokeSite);
  return (
    <SubPage title="Connected sites">
      {connected.length === 0 ? (
        <p className="text-sm text-muted">No dApp is connected. Open one from Explore and approve a request.</p>
      ) : (
        <ul className="divide-y divide-line rounded-card border border-line">
          {connected.map((site) => (
            <li key={site.origin} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{site.name}</p>
                <p className="truncate font-mono text-xs text-muted">{site.origin}</p>
              </div>
              <button className="h-11 text-sm text-danger" onClick={() => revokeSite(site.origin)}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
    </SubPage>
  );
}

function ProPage() {
  const pro = useVela((state) => state.pro);
  const setPro = useVela((state) => state.setPro);
  const priority = useVela((state) => state.priority);
  const setPriority = useVela((state) => state.setPriority);
  const customRpc = useVela((state) => state.customRpc);
  const setCustomRpc = useVela((state) => state.setCustomRpc);
  const holdings = useVela((state) => state.holdings);
  const equity = holdingsUsd(holdings);
  const series = useMemo(() => buildSeries(equity), [equity]);

  const options: Array<{ id: Priority; label: string; locked?: boolean }> = [
    { id: "low", label: "Standard" },
    { id: "fast", label: "Fast" },
    { id: "protect", label: "Protected", locked: !pro },
  ];

  return (
    <SubPage title="SolPortal Pro">
      <p className="text-sm text-pretty text-muted">
        Power-user preset. On the stores this is a subscription, so it has to go through Apple or Google billing — not a crypto checkout.
      </p>
      <div className={`mt-4 rounded-card border border-line bg-surface p-4 ${pro ? "" : "opacity-70"}`}>
        <SectionLabel>30-day sandbox P&L</SectionLabel>
        <div className="mt-3 h-40">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={series}>
              <XAxis dataKey="d" hide />
              <YAxis hide domain={["dataMin", "dataMax"]} />
              <Tooltip
                formatter={(value) => formatUsd(Number(value))}
                contentStyle={{
                  background: "var(--color-surface-2)",
                  border: "1px solid var(--color-line)",
                  borderRadius: 12,
                  color: "var(--color-fg)",
                }}
              />
              <Area dataKey="v" stroke="var(--color-accent)" fill="var(--color-accent)" fillOpacity={0.18} strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        {options.map((option) => (
          <button
            key={option.id}
            disabled={option.locked}
            onClick={() => setPriority(option.id)}
            className={`h-12 rounded-control border text-sm disabled:opacity-40 ${
              priority === option.id ? "border-accent bg-accent text-on-accent" : "border-line"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
      <label className="mt-4 block text-sm">
        <span className="text-muted">Custom RPC</span>
        <input
          disabled={!pro}
          value={customRpc}
          onChange={(event) => setCustomRpc(event.target.value)}
          className="mt-2 h-12 w-full rounded-control border border-line bg-bg px-3 font-mono text-xs outline-none disabled:opacity-40"
        />
      </label>
      <div className="mt-4">
        <PrimaryButton onClick={() => setPro(!pro)}>{pro ? "Cancel Pro in sandbox" : "Start Pro · $9 / month"}</PrimaryButton>
      </div>
    </SubPage>
  );
}

function SecurityPage() {
  const wallet = useVela((state) => state.wallet);
  const openDapp = useVela((state) => state.openDapp);
  const [reveal, setReveal] = useState(false);
  return (
    <SubPage title="Security">
      <div className="rounded-card border border-danger/40 bg-surface p-4">
        <SectionLabel>Recovery</SectionLabel>
        {wallet?.phrase ? (
          <>
            <p className="mt-2 text-sm text-pretty text-muted">
              Stored in local storage for the demo reveal. Production encrypts this with a passcode or a passkey PRF and never sends it to a server.
            </p>
            <button className="mt-3 text-sm text-accent" onClick={() => setReveal((value) => !value)}>
              {reveal ? "Hide phrase" : "Reveal sandbox phrase"}
            </button>
            {reveal ? (
              <ol className="mt-3 grid grid-cols-2 gap-2">
                {wallet.phrase.map((word, index) => (
                  <li key={`${word}-${index}`} className="rounded-control border border-line px-2 py-2 text-sm">
                    <span className="mr-2 font-mono text-xs text-muted">{index + 1}</span>
                    {word}
                  </li>
                ))}
              </ol>
            ) : null}
          </>
        ) : (
          <p className="mt-2 text-sm text-muted">This passkey wallet has no phrase. A lost device needs the second-device unwrap you set up in production.</p>
        )}
      </div>
      <div className="mt-4">
        <GhostButton onClick={() => openDapp("drainer", "gate")}>Open a simulated drainer</GhostButton>
        <p className="mt-2 text-xs text-pretty text-muted">
          sol-rewards.gift is not in the directory. The signer should scream before you can approve it.
        </p>
      </div>
    </SubPage>
  );
}

function buildSeries(equity: number) {
  let x = 17;
  let v = 100;
  const raw: number[] = [];
  for (let i = 0; i < 30; i += 1) {
    x = (x * 48271) % 2147483647;
    v *= 1 + ((x % 100) - 46) / 1400;
    raw.push(v);
  }
  const last = raw[raw.length - 1] || 1;
  const scale = equity > 0 ? equity / last : 1;
  return raw.map((point, index) => ({ d: String(index + 1), v: point * scale }));
}
