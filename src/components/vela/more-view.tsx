// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { Suspense, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { lazyWithReload } from "@/lib/vela/chunk-reload";

// After a deploy, an open tab can ask for a chunk that no longer exists; lazyWithReload reloads once (see chunk-reload.ts).
const DevnetPage = lazyWithReload(() => import("@/components/vela/devnet-page"));
const MainnetPage = lazyWithReload(() => import("@/components/vela/mainnet-page"));
const TonContactsPage = lazyWithReload(() => import("@/components/vela/ton-contacts"));
const TonClaimGramPage = lazyWithReload(() => import("@/components/vela/ton-claim-gram-page"));
const ClaimLinksPage = lazyWithReload(() => import("@/components/vela/claim-links-page"));
const PracticeClaimPage = lazyWithReload(() =>
  import("@/components/vela/practice-claim").then((m) => ({ default: m.PracticeClaimPage })),
);
const GiveawayPracticePage = lazyWithReload(() => import("@/components/vela/giveaway-practice-page"));
const GiveawayMainnetPage = lazyWithReload(() => import("@/components/vela/giveaway-mainnet-sender"));
// Referral links are not live yet: the Invite friends page only exists with VITE_REFERRAL_LINKS=true.
const InvitePage = lazyWithReload(() => import("@/components/vela/claim-links-page").then((m) => ({ default: m.InvitePage })));
// Mainnet versions of Stake, Activity, Connected sites and Security (one lazy chunk).
const MainnetStakePage = lazyWithReload(() => import("@/components/vela/mainnet-more").then((m) => ({ default: m.MainnetStakePage })));
const MainnetActivityPage = lazyWithReload(() => import("@/components/vela/mainnet-more").then((m) => ({ default: m.MainnetActivityPage })));
const MainnetSitesPage = lazyWithReload(() => import("@/components/vela/mainnet-more").then((m) => ({ default: m.MainnetSitesPage })));
const MainnetSecurityPage = lazyWithReload(() => import("@/components/vela/mainnet-more").then((m) => ({ default: m.MainnetSecurityPage })));
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  BookUser,
  Check,
  Copy,
  CreditCard,
  Eye,
  FlaskConical,
  Gift,
  GraduationCap,
  History,
  Images,
  Info,
  KeyRound,
  Layers,
  Link2,
  MessageCircle,
  Palette,
  Crown,
  ShieldCheck,
  Trash2,
  WalletCards,
  ScanLine,
  Flame,
  Send,
  UserPlus,
} from "lucide-react";
import { formatUsd, shortAddr } from "@/lib/vela/format";
import { referralLinksEnabled } from "@/lib/vela/claim-flags";
import { CLAIM_ENVELOPE_DATA_URL } from "@/lib/vela/claim-envelope-asset";
import { useVela } from "@/lib/vela/store";
import { cardSkinAfterArtError, resolveCardSkin } from "@/lib/vela/card-skins";
import { tokenLookup } from "@/lib/vela/tokens";
import { useMarket } from "@/lib/vela/use-market";
import { ActivityView } from "@/components/vela/activity-view";
import { LearnGuide } from "@/components/vela/explore-learn";
import { IconTile, PageBar, SettingsGroup, SettingsRow, useRetryingImage } from "@/components/vela/more-ui";
import { AccountAvatar } from "@/components/vela/wallets-sheet";
import { GhostButton, Mark, Overlay, PrimaryButton, SectionLabel } from "@/components/vela/ui";
import { Collectibles } from "@/components/vela/home";
import { NftArt } from "@/components/vela/sheets";
import { StakeView } from "@/components/vela/stake-view";
import { SupportChat } from "@/components/vela/support-chat";
import { ReportProblemRow } from "@/components/vela/report-problem";
import { WatchAddressForm } from "@/components/vela/watch-address";
import { IncineratorCard } from "@/components/vela/incinerator-card";
import type { NftHolding } from "@/lib/vela/helius-parse";
import { isPlaygroundOnlyRoute, moreRouteView, useWalletNetwork } from "@/lib/vela/network";
import { PlaygroundPrompt } from "@/components/vela/playground-prompt";
import { QuantumVaultCard } from "@/components/vela/quantum-vault-card";
import {
  PRACTICE_BUY_COPY,
  PRACTICE_TOKEN_CHECK_RISKY,
  PRACTICE_TOKEN_CHECK_USDC,
  PRACTICE_XRAY,
  practiceBuyScreen,
} from "@/lib/vela/practice-pitch";
import {
  PRACTICE_RESET_ARM_MS,
  PRACTICE_RESET_ARMED_SUBTITLE,
  practiceResetTap,
  type PracticeResetAction,
  type PracticeResetArm,
} from "@/lib/vela/practice-reset-guard";
import { moreRouteAllowed, useTelegramMode, useVisibility } from "@/lib/telegram/mode";
import { TelegramAssetsPage } from "@/components/vela/telegram-assets";
import { TelegramSolanaMarketPage } from "@/components/vela/telegram-market";
import { CoinbaseBuyPage } from "@/components/vela/coinbase-buy";
import { CoinbaseMark } from "@/components/vela/coinbase-mark";


type IconType = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

const APP_VERSION = "Open beta";

/** Footer of More: SolPortal's public pages, as logos. */
const SOCIAL_LINKS: Array<{ label: string; url: string; path: string }> = [
  {
    label: "SolPortal on X",
    url: "https://x.com/SolPortalWallet",
    path: "M18.9 1.2h3.7l-8 9.2L24 22.8h-7.4l-5.8-7.6-6.6 7.6H.5l8.6-9.8L0 1.2h7.6l5.2 6.9 6.1-6.9zm-1.3 19.4h2L6.5 3.3H4.3l13.3 17.3z",
  },
  {
    label: "SolPortal Telegram channel",
    url: "https://t.me/SolPortalChannel",
    path: "M9.78 18.65l.28-4.23 7.68-6.92c.34-.31-.07-.46-.52-.19L7.74 13.3 3.64 12c-.88-.25-.89-.86.2-1.3l15.97-6.16c.73-.33 1.43.18 1.15 1.3l-2.72 12.81c-.19.91-.74 1.13-1.5.71l-4.14-3.06-1.99 1.93c-.23.23-.42.42-.83.42z",
  },
  {
    label: "Open SolPortal in Telegram",
    url: "https://t.me/SolPortalWalletbot",
    path: "M12 2a10 10 0 100 20 10 10 0 000-20zm4.64 6.8l-1.7 8c-.12.56-.46.7-.93.44l-2.56-1.89-1.24 1.19c-.14.14-.25.25-.51.25l.18-2.6 4.74-4.28c.2-.18-.05-.28-.32-.1l-5.86 3.69-2.52-.79c-.55-.17-.56-.55.12-.81l9.85-3.8c.46-.17.86.11.75.7z",
  },
];
const LST_SYMBOLS = ["JitoSOL", "mSOL", "bSOL", "INF", "JupSOL"] as const;

export function MoreView() {
  const more = useVela((state) => state.more);
  const hasPlayground = useVela((state) => Boolean(state.wallet || state.watchAddress));
  const { network, ready, vault, setNetwork } = useWalletNetwork();
  const telegram = useTelegramMode();
  // Playground-only pages explain instead of showing demo data: with no Playground wallet they offer
  // to make one; on Mainnet with one they offer Practice mode. Stake, Activity, Sites and Security
  // have Mainnet versions, which a Mainnet-only device always gets (see moreRouteView).
  const view = moreRouteView(more, { network, hasPlayground, vaultExists: Boolean(vault) });
  // A Mainnet-only device left on a stale "sandbox" pick: put it back on Mainnet, so the Mainnet page
  // (and its unlock state, which follows the network) is consistent with the rest of the app.
  const staleSandbox = ready && view === "mainnet" && network === "sandbox";
  useEffect(() => {
    if (staleSandbox) setNetwork("mainnet");
  }, [staleSandbox, setNetwork]);

  // Telegram until the vault is read: blank, every page. The network still reads "sandbox" then, and
  // no Playground prompt, demo profile or demo row may flash in the Mini App.
  if (telegram && !ready) return <div className="px-5 pt-5 pb-6" />;

  // Telegram mode: only its allowlist opens there, even from a deep link or a stale route; Assets
  // opens only there.
  if (!moreRouteAllowed(more, telegram)) return <MoreRoot />;
  if (more === "assets") return <TelegramAssetsPage />;
  if (more === "solana-market") return <TelegramSolanaMarketPage />;
  if (more === "ton-contacts") return <Suspense fallback={<PageBar title="TON contacts" />}><TonContactsPage /></Suspense>;
  if (more === "tg-claim-gram") return <Suspense fallback={<PageBar title="Claim GRAM" />}><TonClaimGramPage /></Suspense>;

  // Until the mainnet module has read the vault, the network reads "sandbox": don't flash a Playground prompt.
  if (!ready && isPlaygroundOnlyRoute(more, "sandbox")) return <PageBar title={PLAYGROUND_TITLES[more] ?? ""} />;

  if (view === "create-playground" || view === "practice-mode") return <PlaygroundOnlyPage route={more} gate={view} />;
  if (view === "mainnet") {
    const title = MAINNET_TITLES[more] ?? "Mainnet";
    const Page = more === "stake" ? MainnetStakePage : more === "activity" ? MainnetActivityPage : more === "sites" ? MainnetSitesPage : more === "giveaway-links" ? GiveawayMainnetPage : MainnetSecurityPage;
    return (
      <Suspense fallback={<PageBar title={title} />}>
        <Page />
      </Suspense>
    );
  }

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
  if (more === "claim-links") {
    // Practice gets the simulated claim demo (no signer/server/secret);
    // mainnet and Telegram keep the real claim page untouched.
    if (!telegram && ready && network === "sandbox")
      return (
        <Suspense fallback={<PageBar title="Claim Links — practice" />}>
          <PracticeClaimPage />
        </Suspense>
      );
    return (
      <Suspense fallback={<PageBar title="Claim links" />}>
        <ClaimLinksPage />
      </Suspense>
    );
  }
  if (more === "giveaway-links") {
    // Dual route, separate from Claim Links: Practice gets the simulated
    // sender, mainnet gets the status-gated mainnet sender (flag-off page
    // plainly not-live-yet, cannot seal/sign), Telegram refuses the route.
    // Wrong-room is impossible: the page is chosen by resolved network.
    if (!telegram && ready && network === "sandbox")
      return (
        <Suspense fallback={<PageBar title="Giveaway Links — practice" />}>
          <GiveawayPracticePage />
        </Suspense>
      );
    if (!telegram && ready && network === "mainnet")
      return (
        <Suspense fallback={<PageBar title="Giveaway Links" />}>
          <GiveawayMainnetPage />
        </Suspense>
      );
    return <MoreRoot />;
  }
  if (more === "invite" && referralLinksEnabled())
    return (
      <Suspense fallback={<PageBar title="Invite friends" />}>
        <InvitePage />
      </Suspense>
    );
  if (more === "incinerator") return <IncineratorPage />;
  if (more === "activity") return <ActivityPage />;
  if (more === "stake") return <StakePage />;
  if (more === "watch") return <WatchWalletPage />;
  if (more === "collectibles") return <CollectiblesPage />;
  if (more === "buy") return <BuyPage />;
  if (more === "sites") return <SitesPage />;
  if (more === "security") return <SecurityPage />;
  if (more === "support") return <SupportPage />;
  // Removed Practice pages: a stale route lands on root.
  return <MoreRoot />;
}

function MoreRoot() {
  const setMore = useVela((state) => state.setMore);
  const setSheet = useVela((state) => state.setSheet);
  const setToast = useVela((state) => state.setToast);
  const wallet = useVela((state) => state.wallet);
  const resetDemoForRecording = useVela((state) => state.resetDemoForRecording);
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
  // Two-tap guard: Reset/Erase clear the ETH/BNB/BTC/GRAM practice coins too,
  // so the first tap only arms the row and names them (practice-reset-guard.ts).
  const [resetArm, setResetArm] = useState<PracticeResetArm | null>(null);
  useEffect(() => {
    if (!resetArm) return;
    const timer = window.setTimeout(() => setResetArm(null), PRACTICE_RESET_ARM_MS);
    return () => window.clearTimeout(timer);
  }, [resetArm]);
  const tapPracticeReset = (action: PracticeResetAction) => {
    const tap = practiceResetTap(resetArm, action, wallet?.address ?? null, Date.now());
    setResetArm(tap.arm);
    if (!tap.execute) return;
    if (action === "reset") resetDemoForRecording();
    else resetWallet();
  };
  const armedReset = resetArm && resetArm.walletAddress === wallet?.address ? resetArm.action : null;
  // Telegram mode: TON-first. Solana lives one tap away under Assets (in-app only); dapp connections, Buy,
  // Invite, the outside-wallet Incinerator and other Solana extras are hidden.
  const show = useVisibility();
  const telegram = useTelegramMode();
  const { network: buyNetwork, ready, vault: mainnetVault, mainnetName, walletCount, practice, setNetwork } = useWalletNetwork();
  const onMainnet = buyNetwork === "mainnet";
  // Mainnet-only device: the profile is the Mainnet Wallet and sandbox numbers stay hidden. In
  // Telegram the profile is the Mainnet Wallet whenever there is one, even if the web also left a
  // Playground wallet or a watched address on this device.
  const mainnetOnly = Boolean(mainnetVault) && (telegram || (!wallet && !watchAddress));

  const watching = activeAccount?.kind === "watch" || (!activeAccount && Boolean(watchAddress));
  const stakedUsd = useMemo(() => {
    if (watching) return 0;
    const price = (symbol: string) => market.tokens[symbol]?.priceUsd ?? tokenLookup(symbol)?.priceUsd ?? 0;
    const native = nativeStakes.reduce((sum, item) => sum + item.amountSol, 0) * price("SOL");
    const lst = LST_SYMBOLS.reduce((sum, symbol) => sum + (holdings[symbol] ?? 0) * price(symbol), 0);
    return native + lst;
  }, [holdings, market.tokens, nativeStakes, watching]);

  // Dynamic, on tap only: key-handling code stays out of the startup graph and
  // More itself makes no network read. Locked/private-key wallets open the
  // read-only page without an address, exactly as the old rows did.
  const openTonPage = (path: "/ton-nfts" | "/ton-xray") => void (async () => {
    const m = await import("@/lib/vela/mainnet").then((x) => x.getMultichainAddresses()).catch(() => null);
    window.location.assign(m?.kind === "ok" ? `${path}?address=${encodeURIComponent(m.addresses.ton)}${path === "/ton-nfts" ? "&own=1" : ""}` : path);
  })();

  // This root reads the vault itself, so it can mount before its own read lands: in Telegram stay
  // blank until then rather than show a Demo badge, demo profile, Revenue or Erase demo wallet.
  if (telegram && !ready) return <div className="px-5 pt-5 pb-6" />;

  return (
    <div className="pb-10">
      <div className="sticky top-0 z-20 flex h-14 items-center justify-between bg-bg px-5">
        <h1 className="text-xl font-semibold tracking-tight">More</h1>
        {buyNetwork === "mainnet" ? (
          <span className="rounded-full border border-[#e0b86a]/60 bg-[#e0b86a]/10 px-3 py-1.5 font-mono text-[10px] font-semibold tracking-widest text-[#e0b86a] uppercase">Mainnet</span>
        ) : telegram ? null : (
          <span className="rounded-full border border-[#5fd4c4]/60 bg-[#5fd4c4]/10 px-3 py-1.5 font-mono text-[10px] font-semibold tracking-widest text-[#5fd4c4] uppercase">Demo</span>
        )}
      </div>

      <div className="px-4">
        {mainnetOnly && mainnetVault ? (
          <ProfileCard
            name={mainnetName ?? "Mainnet Wallet"}
            address={mainnetVault.address}
            addressLabel={telegram ? "Solana" : undefined}
            kindLabel={telegram ? (mainnetVault.kind === "mnemonic" ? "TON wallet in Telegram" : "Private-key wallet · no TON address") : "Mainnet wallet"}
            watching={false}
            switchLabel="Open"
            onSwitch={() => setMore("mainnet")}
            skinned
          />
        ) : (
        <ProfileCard
          name={activeAccount?.name ?? (watching ? "Watched wallet" : "Main Wallet")}
          address={activeAccount?.address ?? watchAddress ?? wallet?.address ?? ""}
          kindLabel={watching ? null : "Demo wallet · practice funds"}
          copyDisabled={!watching}
          watching={watching}
          onSwitch={() => setSheet({ kind: "wallets" })}
          skinned
        />
        )}

        {telegram ? (
          <section className="mt-6" aria-label="TON tools">
            <h2 className="mb-2 px-1 font-mono text-[11px] tracking-[0.14em] text-[#e0b86a] uppercase">TON tools</h2>
            <div className="grid grid-cols-2 gap-3">
              {show.tonXray ? <TonToolCard art="ton-xray-card.svg" icon={ScanLine} title="TON X-ray" subtitle="Any TON address, read-only" onClick={() => openTonPage("/ton-xray")} /> : null}
              {show.jettonCheck ? <TonToolCard art="jetton-check-card.svg" icon={ShieldCheck} title="Jetton Check" subtitle="Check a TON token before you trust it" onClick={() => window.location.assign("/jetton-check")} /> : null}
              {show.tonNfts ? <TonToolCard art="ton-collectibles-card.svg" icon={Images} title="TON Collectibles" subtitle="Your NFTs, or check one gift" onClick={() => openTonPage("/ton-nfts")} /> : null}
              {show.tonContacts ? <TonToolCard art="ton-contacts-card.svg" icon={BookUser} title="TON contacts" subtitle="Saved names, only on this device" onClick={() => setMore("ton-contacts")} /> : null}
              {show.tonClaimGram ? <TonToolCard artSrc={CLAIM_ENVELOPE_DATA_URL} icon={Send} title="Claim GRAM" subtitle="Seal testnet GRAM in a link — DM it" onClick={() => setMore("tg-claim-gram")} /> : null}
            </div>
          </section>
        ) : null}

        {/* Telegram keeps its exact TON-first root: one Solana entry, then the shared Help and
            Settings groups below. Web lists every Solana destination once, by job — the old
            quick-action grid repeated eight of these rows, so it is gone. */}
        {telegram && show.assetsEntry ? (
        <SettingsGroup title="Also in your wallet">
          <SettingsRow art="wallets" icon={WalletCards} tone="emerald" title="Tools for Solana" subtitle="Your Solana wallet and tools, inside the app" onClick={() => setMore("assets")} />
        </SettingsGroup>
        ) : null}

        {/* Web mirrors Telegram More (Joe, 2026-12-14): skinned profile, the home chain's
            tools as engraved cards first, wallet rows below, the other chain secondary.
            Solana emblems are the existing 128/192px art, so they sit as emblems on an
            engraved card instead of being stretched into a blurry scene. */}
        {!telegram && (show.xray || show.tokenCheck || show.solomonPass || show.solanaExtras || show.externalIncinerator) ? (
          <section className="mt-6" aria-label="Solana tools">
            <h2 className="mb-2 px-1 font-mono text-[11px] font-semibold tracking-[0.14em] text-[#e0b86a] uppercase">Solana tools</h2>
            <div className="grid grid-cols-2 gap-3">
              {show.xray && !telegram ? <SolanaToolCard art="xray-dragon.svg" icon={ScanLine} title="Wallet X-ray" subtitle="Safety report card for any address (beta)" onClick={() => window.location.assign(onMainnet ? "/xray" : PRACTICE_XRAY)} /> : null}
              {show.tokenCheck && !telegram ? <SolanaToolCard art="tokencheck.webp" icon={ShieldCheck} title="Token Check" subtitle="See the Trap Map before you swap" onClick={() => window.location.assign(onMainnet ? "/token-check" : PRACTICE_TOKEN_CHECK_USDC)} /> : null}
              {show.solomonPass && !telegram ? <SolanaToolCard art="solomon-pass-emblem.svg" icon={Crown} title="Solomon Pass" subtitle="Bronze enabled · proof checking" onClick={() => window.location.assign("/solomon-pass")} /> : null}
              {show.solanaExtras ? <SolanaToolCard art="claim-links-emblem.svg" icon={Send} title="Claim Links" subtitle={onMainnet ? "Send SOL by DM — no address needed" : "Practice: seal practice SOL in a link"} onClick={() => setMore("claim-links")} /> : null}
              {ready && !onMainnet ? <SolanaToolCard art="giveaway.svg" icon={Gift} title="Giveaway Links" subtitle="Practice: seal a practice prize, fee 0" onClick={() => setMore("giveaway-links")} /> : null}
              {ready && onMainnet ? <SolanaToolCard art="giveaway.svg" icon={Gift} title="Giveaway Links" subtitle="Seal a SOL prize when live, fee 0" onClick={() => setMore("giveaway-links")} /> : null}
              {ready && !onMainnet && show.solanaStake && wallet ? <SolanaToolCard art="stake-emblem.svg" icon={Layers} title="Staking" subtitle="Practice: simulated SOL staking" onClick={() => setMore("stake")} /> : null}
              {ready && onMainnet && show.solanaStake && mainnetVault ? <SolanaToolCard art="stake-emblem.svg" icon={Layers} title="Staking" subtitle="Stake SOL: JitoSOL, mSOL, JupSOL" onClick={() => setMore("stake")} /> : null}
              {show.externalIncinerator ? <SolanaToolCard wide art="incinerator.webp" icon={Flame} title="Incinerator for outside wallets" subtitle="Reclaim rent from an outside wallet (beta)" onClick={() => window.location.assign("/burn")} /> : null}
            </div>
          </section>
        ) : null}

        {!telegram && !onMainnet && wallet ? (
          <div className="mt-3 flex flex-wrap gap-2" aria-label="Practice shortcuts">
            <button type="button" className="min-h-11 rounded-full border border-[#e0b86a]/40 px-3.5 text-xs font-bold text-[#e0b86a]" onClick={() => window.location.assign(PRACTICE_TOKEN_CHECK_USDC)}>
              Token Check · USDC
            </button>
            <button type="button" className="min-h-11 rounded-full border border-[#e0b86a]/40 px-3.5 text-xs font-bold text-[#e0b86a]" onClick={() => window.location.assign(PRACTICE_TOKEN_CHECK_RISKY)}>
              Token Check · risky mint
            </button>
            <button type="button" className="min-h-11 rounded-full border border-[#e0b86a]/40 px-3.5 text-xs font-bold text-[#e0b86a]" onClick={() => window.location.assign(PRACTICE_XRAY)}>
              X-ray · practice return
            </button>
          </div>
        ) : null}

        {!telegram && (show.solanaExtras || show.dappConnections || (show.invite && referralLinksEnabled())) ? (
        <SettingsGroup title="Wallet" emphasis>
          {show.solanaExtras ? (
          <>
          <SettingsRow
            art="activity" icon={History}
            tone="gold"
            title="Activity"
            subtitle={onMainnet ? "Your Mainnet transactions, on Solscan" : "Swaps, dApps, fiat, stake, and burns"}
            value={onMainnet ? undefined : activity.length || undefined}
            onClick={() => setMore("activity")}
          />
          <SettingsRow art="collectibles" icon={Images} tone="rose" title="Collectibles" subtitle={watching ? "NFTs in the watched wallet" : buyNetwork === "mainnet" ? "Your Mainnet Wallet's NFTs" : "NFTs for this wallet"} value={!watching && buyNetwork !== "mainnet" && wallet && nfts.length ? nfts.length : undefined} onClick={() => setMore("collectibles")} />
          </>
          ) : null}
          {show.invite && referralLinksEnabled() ? (
            <SettingsRow icon={UserPlus} tone="sky" title="Invite friends" subtitle="Your wallet's invite link" onClick={() => setMore("invite")} />
          ) : null}
          {show.solanaExtras ? (
          <SettingsRow art="watch" icon={Eye} tone="cyan" title="Watch a wallet" subtitle={watchAddress ? `Watching ${shortAddr(watchAddress)}` : "Live holdings for any public address"} onClick={() => setMore("watch")} />
          ) : null}
          {show.dappConnections ? (
          <SettingsRow
            art="sites" icon={Link2}
            tone="blue"
            title="Connected sites"
            subtitle={onMainnet ? "Mainnet connections end when you close a site" : "Permissions granted in Explore"}
            value={onMainnet ? "None" : connected.length || "None"}
            onClick={() => setMore("sites")}
          />
          ) : null}
        </SettingsGroup>
        ) : null}

        {!telegram && (show.solanaStake || show.buy) ? (
        <SettingsGroup title="Earn & Buy" emphasis>
          {show.solanaStake ? (
          <SettingsRow
            art="stake-emblem.svg" icon={Layers}
            tone="sky"
            title="Stake"
            subtitle={onMainnet ? "Liquid staking: JitoSOL, mSOL, JupSOL and more" : "Liquid or native SOL staking"}
            value={!onMainnet && wallet && stakedUsd > 0.005 ? formatUsd(stakedUsd) : undefined}
            onClick={() => setMore("stake")}
          />
          ) : null}
          {show.buy ? (
          <SettingsRow art="buy" icon={CreditCard} tone="emerald" title={buyNetwork === "mainnet" ? "Buy SOL with Coinbase" : "Buy crypto"} subtitle={buyNetwork === "mainnet" ? "Pick an amount, continue to Coinbase checkout" : "Practice — Coinbase card buy live only on mainnet"} onClick={() => setMore("buy")} />
          ) : null}
        </SettingsGroup>
        ) : null}

        {/* Secondary on web, like Tools for Solana in Telegram: only the existing
            read-only TON routes. TON contacts stay Telegram-only (route refused on
            web), and no TON Connect, signing, custody or marketplace comes with this.
            Bare routes on web: Practice or watch mode must never hand over an unlocked
            session's real TON address, so the user pastes what they want checked. */}
        {!telegram && (show.tonXray || show.jettonCheck || show.tonNfts) ? (
        <SettingsGroup title="Tools for TON" emphasis>
          {show.tonXray ? <SettingsRow art="ton-xray-card.svg" icon={ScanLine} tone="gold" title="TON X-ray" subtitle="Any TON address, read-only" onClick={() => window.location.assign("/ton-xray")} /> : null}
          {show.jettonCheck ? <SettingsRow art="jetton-check-card.svg" icon={ShieldCheck} tone="gold" title="Jetton Check" subtitle="Check a TON token before you trust it" onClick={() => window.location.assign("/jetton-check")} /> : null}
          {show.tonNfts ? <SettingsRow art="ton-collectibles-card.svg" icon={Images} tone="gold" title="TON Collectibles" subtitle="NFTs and Gift Check, read-only" onClick={() => window.location.assign("/ton-nfts")} /> : null}
        </SettingsGroup>
        ) : null}

        <SettingsGroup title="Help" emphasis={!telegram}>
          <SettingsRow art="support" icon={MessageCircle} tone="orange" title="Support chat" subtitle="Help bot and contact the team" onClick={() => setMore("support")} />
          {/* The Solana guide is web only. */}
          {telegram ? null : (
            <>
              <SettingsRow art="learn" icon={GraduationCap} tone="lime" title="SolPortal guide" subtitle="Protect and grow your crypto" onClick={() => setLearn(true)} />
            </>
          )}
          <ReportProblemRow version={APP_VERSION} telegram={telegram} />
          <SettingsRow art="about" icon={Info} tone="slate" title="About SolPortal" value={APP_VERSION} onClick={() => setAbout(true)} />
        </SettingsGroup>

        <SettingsGroup title="Settings & security" emphasis={!telegram}>
          <SettingsRow
            art="security" icon={KeyRound}
            tone="amber"
            title="Recovery & security"
            subtitle={onMainnet ? "Password, Face ID, drainer protection" : wallet?.phrase ? "Recovery phrase, drainer preview" : "Passkey recovery, drainer preview"}
            onClick={() => setMore("security")}
          />
          {/* Telegram: the demo wallets sheet never opens there, so this goes to the Mainnet Wallet
              page, where the real wallets switch and are added. */}
          <SettingsRow
            art="wallets" icon={WalletCards}
            tone="slate"
            title="Manage wallets"
            subtitle={telegram ? "Switch or add a wallet" : "Switch, add, rename, or remove"}
            value={(telegram ? walletCount : accounts.length) || undefined}
            onClick={() => (telegram ? setMore("mainnet") : setSheet({ kind: "wallets" }))}
          />
          <SettingsRow art="cardstyle" icon={Palette} tone="gold" title="Card style" subtitle="Artwork behind your Home balance" value={cardSkinName} onClick={() => setSheet({ kind: "card-skin" })} />
          {mainnetVault && show.practiceMode ? (
            <SettingsRow
              art="practice" icon={FlaskConical}
              tone="lime"
              title="Practice mode"
              subtitle={practice ? "On · simulated funds, nothing broadcasts" : "Playground with simulated funds"}
              value={practice ? "On" : "Off"}
              onClick={() => {
                setNetwork(practice ? "mainnet" : "sandbox");
                setToast(practice ? "Back on Mainnet" : "Practice mode on · practice funds only");
              }}
            />
          ) : null}
        </SettingsGroup>

        {wallet && !onMainnet && !telegram ? (
          <ul className="mt-6 overflow-hidden rounded-card border border-line/70 bg-surface/90">
            <SettingsRow
              icon={FlaskConical}
              tone="lime"
              title="Reset demo for recording"
              subtitle={
                armedReset === "reset"
                  ? PRACTICE_RESET_ARMED_SUBTITLE.reset
                  : "Fresh practice holdings, activity and banners · wallet kept, no phrase shown"
              }
              subtitleWrap={armedReset === "reset"}
              danger={armedReset === "reset"}
              chevron={false}
              onClick={() => tapPracticeReset("reset")}
            />
            <SettingsRow
              icon={Trash2}
              tone="red"
              title="Erase demo wallet"
              subtitle={armedReset === "erase" ? PRACTICE_RESET_ARMED_SUBTITLE.erase : undefined}
              subtitleWrap={armedReset === "erase"}
              danger
              chevron={false}
              onClick={() => tapPracticeReset("erase")}
            />
          </ul>
        ) : null}
        <nav aria-label="SolPortal social links" className="mt-6 flex items-center justify-center gap-4">
          {SOCIAL_LINKS.map((link) => (
            <a
              key={link.label}
              href={link.url}
              target="_blank"
              rel="noreferrer"
              aria-label={link.label}
              title={link.label}
              className="grid size-11 place-items-center rounded-full border border-line/70 bg-surface/90 text-ink transition hover:border-accent/60 hover:text-accent active:scale-95"
            >
              <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true">
                <path d={link.path} />
              </svg>
            </a>
          ))}
        </nav>
        <p className="mt-4 text-center text-xs text-muted">
          <a href="/terms.html" target="_blank" rel="noreferrer" className="hover:text-accent">Terms</a>
          {" · "}
          <a href="/privacy.html" target="_blank" rel="noreferrer" className="hover:text-accent">Privacy</a>
        </p>
      </div>

      {learn && !telegram ? <LearnGuide onClose={() => setLearn(false)} /> : null}
      {about ? (
        <Overlay label="About SolPortal" onClose={() => setAbout(false)}>
          <div className="flex items-center gap-3">
            <Mark className="size-12" />
            <div>
              <h2 className="text-xl font-semibold tracking-tight">SolPortal</h2>
              <p className="font-mono text-xs text-muted">{APP_VERSION}</p>
            </div>
          </div>
          <p className="mt-4 text-sm leading-relaxed text-pretty text-muted">
            {telegram
              ? "A non-custodial TON wallet in Telegram, in beta. Send and receive GRAM (75 GRAM beta cap) and USDT (50 USDT beta cap), and see your balance and activity. Your keys stay on this phone, and the same recovery phrase opens your Solana wallet under Tools for Solana. SolPortal is not independently audited yet, so start small: Solana sends are capped at 1 SOL and swaps at 2 SOL during beta."
              : "A non-custodial Solana wallet, live on Mainnet in beta. Your keys stay on your device, every transaction is previewed before you sign, and sends are capped at 1 SOL (swaps at 2 SOL) while SolPortal is not independently audited yet. The Playground (Demo) lets you practice with practice funds anytime — no real money moves there."}
          </p>
          <p className="mt-4 flex gap-4 text-xs">
            <a href="/terms.html" target="_blank" rel="noreferrer" className="text-accent underline-offset-2 hover:underline">Terms of Service</a>
            <a href="/privacy.html" target="_blank" rel="noreferrer" className="text-accent underline-offset-2 hover:underline">Privacy policy</a>
          </p>
        </Overlay>
      ) : null}
    </div>
  );
}

/** One engraved Solana tool card on web More, mirroring Telegram's TON cards.
 * The existing emblem art is small (128/192px), so it is drawn at emblem size on
 * an engraved gradient, never stretched full-card. Decoration only: same title,
 * copy and tap with or without it, a minimum height that can grow so narrow
 * phones and enlarged text never clip, plain gold icon if art cannot load.
 */
function SolanaToolCard({ art, artSrc, icon: Icon, title, subtitle, onClick, wide = false }: { art?: string; artSrc?: string; icon: IconType; title: string; subtitle: string; onClick: () => void; wide?: boolean }) {
  const src = artSrc ?? `/more-art/${art}`;
  const image = useRetryingImage(src);
  const emblem = image.failed ? (
    <span aria-hidden className="grid size-[4.5rem] shrink-0 place-items-center rounded-2xl border border-[#e0b86a]/40 bg-black/40 text-[#e0b86a]"><Icon className="size-9" aria-hidden /></span>
  ) : (
    <img
      key={image.attempt}
      src={image.src ?? src}
      alt=""
      aria-hidden
      width={192}
      height={192}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={image.onError}
      ref={(node) => {
        if (node?.complete && node.currentSrc && node.naturalWidth === 0) image.onError();
      }}
      className="size-[4.5rem] max-w-full shrink-0 rounded-2xl border border-[#e0b86a]/45 object-cover shadow-[0_6px_18px_rgb(0_0_0/0.5),0_0_18px_rgb(224_184_106/0.14)]"
    />
  );
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative isolate w-full overflow-hidden rounded-card border border-[#e0b86a]/45 [contain:paint] text-left shadow-[inset_0_1px_0_rgb(224_184_106/0.18)] transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e0b86a] active:scale-[0.98] ${wide ? "col-span-2" : "min-h-52"}`}
      style={{ background: "radial-gradient(120% 90% at 50% 0%, #2c2313 0%, #171410 58%, #1d1a14 100%)" }}
    >
      <span aria-hidden className="pointer-events-none absolute inset-1.5 rounded-[calc(var(--radius-card)-6px)] border border-[#e0b86a]/15" />
      {wide ? (
        <span className="relative flex min-h-24 items-center gap-4 p-4">
          {emblem}
          <span className="min-w-0">
            <span className="block text-[16px] leading-tight font-bold tracking-tight text-white">{title}</span>
            <span className="mt-1 block text-xs leading-snug font-medium text-white/75">{subtitle}</span>
          </span>
        </span>
      ) : (
        <span className="relative flex h-full flex-col p-3.5">
          <span className="grid flex-1 place-items-center pt-1">{emblem}</span>
          <span className="block pt-2">
            <span className="block text-[16px] leading-tight font-bold tracking-tight text-white">{title}</span>
            <span className="mt-1 block text-xs leading-snug font-medium text-white/75">{subtitle}</span>
          </span>
        </span>
      )}
    </button>
  );
}

/** One full-card engraved TON destination in Telegram More (Joe-approved scenes, 2026-12-13).
 * The picture is decoration only: same title, copy and tap with or without it, a fixed
 * aspect ratio so nothing shifts, and the plain gold icon if the art cannot load. */
function TonToolCard({ art, artSrc, icon: Icon, title, subtitle, onClick }: { art?: string; artSrc?: string; icon: IconType; title: string; subtitle: string; onClick: () => void }) {
  const src = artSrc ?? `/more-art/${art}`;
  const image = useRetryingImage(src);
  return (
    <button
      type="button"
      onClick={onClick}
      className="relative isolate aspect-[5/6] w-full overflow-hidden rounded-card [contain:paint] border border-[#e0b86a]/45 text-left shadow-[inset_0_1px_0_rgb(224_184_106/0.18)] transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e0b86a] active:scale-[0.98]"
      style={{ background: "linear-gradient(145deg, #262014 0%, #171410 58%, #1d1a14 100%)" }}
    >
      {image.failed ? (
        <span aria-hidden className="absolute inset-x-0 top-0 grid h-3/5 place-items-center text-[#e0b86a]"><Icon className="size-10" aria-hidden /></span>
      ) : (
        <img
          key={image.attempt}
          src={image.src ?? src}
          alt=""
          aria-hidden
          width={640}
          height={640}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={image.onError}
          ref={(node) => {
            if (node?.complete && node.currentSrc && node.naturalWidth === 0) image.onError();
          }}
          className="pointer-events-none absolute inset-0 block h-full w-full max-w-full object-cover"
        />
      )}
      <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-3/5" style={{ background: "linear-gradient(to top, rgb(10 8 5 / 0.96) 42%, rgb(10 8 5 / 0.55) 72%, transparent 100%)" }} />
      <span className="absolute inset-x-0 bottom-0 block p-3.5">
        <span className="block text-[16px] leading-tight font-bold tracking-tight text-white">{title}</span>
        <span className="mt-1 block text-xs leading-snug font-medium text-white/75">{subtitle}</span>
      </span>
    </button>
  );
}

function ProfileCard({
  name,
  address,
  addressLabel,
  kindLabel,
  watching,
  onSwitch,
  switchLabel = "Switch",
  skinned = false,
  copyDisabled = false,
}: {
  name: string;
  address: string;
  addressLabel?: string;
  kindLabel: string | null;
  watching: boolean;
  onSwitch: () => void;
  switchLabel?: string;
  /** Wear the main wallet card's chosen paint, smaller (Telegram first, web since 2026-12-14). */
  skinned?: boolean;
  /** Simulated/demo address: named, never copyable — real funds sent there burn. */
  copyDisabled?: boolean;
}) {
  const setToast = useVela((state) => state.setToast);
  const [copied, setCopied] = useState(false);
  // The same global/per-wallet pick the main balance card draws, with the same soft
  // fallback: artwork that cannot load drops to Classic, never a broken picture.
  const picked = useVela((state) => resolveCardSkin(state.cardSkins, state.activeAccountId));
  const cardSkinPickSeq = useVela((state) => state.cardSkinPickSeq);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const skin = skinned ? cardSkinAfterArtError(picked, failedSrc) : null;
  useEffect(() => {
    setFailedSrc(null);
  }, [picked.id, cardSkinPickSeq]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    if (!address || copyDisabled) return;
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
      className="relative isolate mt-1 overflow-hidden rounded-card border border-[#e0b86a]/25 p-4 [contain:paint]"
      style={{ background: "linear-gradient(135deg, #1d1a14 0%, #15130f 55%, #262014 100%)" }}
      data-skin={skin?.id}
    >
      {skin?.src ? (
        <div data-profile-card-art aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit] [contain:paint]">
          <img
            key={skin.id}
            src={skin.src}
            alt=""
            loading="eager"
            decoding="async"
            onError={() => setFailedSrc(skin.src)}
            ref={(node) => {
              if (node?.complete && node.currentSrc && node.naturalWidth === 0) setFailedSrc(skin.src);
            }}
            className="block size-full max-w-full object-cover object-[72%_18%] opacity-40"
          />
          {/* Heavier than the balance card's scrim: this card is small and every line is text,
              and the light Cathedral Guard must stay readable under light type too. Art shows right. */}
          <div
            className="absolute inset-0"
            style={{
              background:
                "linear-gradient(90deg, rgb(9 9 11 / 0.97) 0%, rgb(9 9 11 / 0.94) 52%, rgb(9 9 11 / 0.78) 82%, rgb(9 9 11 / 0.62) 100%), linear-gradient(0deg, rgb(9 9 11 / 0.9) 0%, rgb(9 9 11 / 0.55) 55%, rgb(9 9 11 / 0.3) 100%)",
            }}
          />
        </div>
      ) : null}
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
            disabled={copyDisabled}
            aria-disabled={copyDisabled || undefined}
            aria-label={copyDisabled ? "Simulated address — do not send real funds" : addressLabel ? `Copy ${addressLabel} address` : "Copy address"}
            className="mt-0.5 inline-flex items-center gap-1.5 rounded-md font-mono text-xs text-muted active:text-fg disabled:cursor-not-allowed"
          >
            {addressLabel ? <span className="font-sans">{addressLabel}</span> : null}
            {address ? shortAddr(address) : "No address"}
            {copyDisabled ? (
              <span className="font-sans text-[10px] font-bold tracking-wide uppercase">Do not send</span>
            ) : copied ? (
              <Check className="size-3.5 text-emerald-300" aria-hidden />
            ) : (
              <Copy className="size-3.5" aria-hidden />
            )}
            {copied && !copyDisabled ? <span className="font-sans text-emerald-300">Copied</span> : null}
          </button>
        </div>
        <button
          type="button"
          onClick={onSwitch}
          className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-medium text-[#e0b86a] active:bg-[#e0b86a]/20 ${skin?.src ? "border-[#e0b86a]/50 bg-black/45 backdrop-blur-sm" : "border-[#e0b86a]/40 bg-[#e0b86a]/10"}`}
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



const PLAYGROUND_TITLES: Record<string, string> = {
  "giveaway-links": "Giveaway Links",
  stake: "Stake",
  collectibles: "Collectibles",
  activity: "Activity",
  sites: "Connected sites",
  security: "Security",
  buy: "Buy crypto",
};

const MAINNET_TITLES: Record<string, string> = {
  "giveaway-links": "Giveaway Links",
  stake: "Stake",
  activity: "Activity",
  sites: "Connected sites",
  security: "Security",
};

const PRACTICE_DETAIL: Record<string, string> = {};

function PlaygroundOnlyPage({ route, gate }: { route: string; gate: "create-playground" | "practice-mode" }) {
  const { vault, setNetwork } = useWalletNetwork();
  const title = PLAYGROUND_TITLES[route] ?? "Playground";
  if (gate === "practice-mode") {
    return (
      <SubPage title={title}>
        <div className="rounded-card border border-line bg-surface p-4">
          <div className="flex items-start gap-3">
            <IconTile icon={FlaskConical} tone="lime" />
            <div className="min-w-0">
              <p className="font-semibold">Practice mode only</p>
              <p className="mt-1 text-sm text-pretty text-muted">{PRACTICE_DETAIL[route] ?? "This runs in Practice with practice funds. Nothing broadcasts."}</p>
            </div>
          </div>
          <div className="mt-4">
            <PrimaryButton onClick={() => setNetwork("sandbox")}>Open in Practice mode</PrimaryButton>
          </div>
        </div>
      </SubPage>
    );
  }
  return (
    <SubPage title={title}>
      <PlaygroundPrompt mainnet={Boolean(vault)} />
    </SubPage>
  );
}

function SubPage({ title, children, backdrop }: { title: string; children: ReactNode; backdrop?: boolean }) {
  return (
    <div className={backdrop ? "buy-portal-bg" : undefined}>
      <PageBar title={title} />
      <div className="px-5 pt-4 pb-8">{children}</div>
    </div>
  );
}

/** Mainnet Incinerator as its own page. Back lands Home like every flow cancel (Joe, 2026-12-22), never the Solana wallet screen. */
function IncineratorPage() {
  // Telegram mode: no outside-wallet Incinerator row (it connects an outside wallet).
  const show = useVisibility();
  return (
    <div>
      <PageBar title="Incinerator" />
      <div className="px-5 pb-8">
        <IncineratorCard />
        {show.externalIncinerator ? (
        <a href="/burn" className="mt-4 flex items-center justify-between gap-3 rounded-card border border-[#e0b86a]/40 bg-surface px-4 py-3">
          <span>
            <span className="block text-base font-bold">Using an outside wallet?</span>
            <span className="block text-sm font-medium text-fg/85">Run the Incinerator with your outside wallet. Currently in beta.</span>
          </span>
          <Flame className="size-5 shrink-0 text-[#e0b86a]" aria-hidden />
        </a>
        ) : null}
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

function SupportPage() {
  return (
    <SubPage title="Support">
      <SupportChat />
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

/** Server Coinbase mode when configured. Null while checking and on any error. */
function useCoinbaseStaging(): "staging" | "production" | null {
  const [enabled, setEnabled] = useState<"staging" | "production" | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/coinbase-session", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : { enabled: false }))
      .then((body: { enabled?: boolean; mode?: string }) => live && setEnabled(body.enabled === true && (body.mode === "staging" || body.mode === "production") ? body.mode : null))
      .catch(() => live && setEnabled(null));
    return () => {
      live = false;
    };
  }, []);
  return enabled;
}

function BuyPage() {
  const { ready, network } = useWalletNetwork();
  if (!ready) return <SubPage title="Buy" backdrop>{null}</SubPage>;
  // Option A (Joe, 2026-12-21): Practice Buy is an honest screen only. No
  // MoonPay/Transak test-card detour, no Coinbase session, no checkout.
  if (practiceBuyScreen(network) === "practice") return <PracticeBuyPage />;
  return <MainnetBuyPage />;
}

function MainnetBuyPage() {
  const coinbase = useCoinbaseStaging();
  if (coinbase) return <CoinbaseBuyPage mode={coinbase} />;
  return <BuyComingSoon />;
}

/** Practice: Coinbase card buy is live only on mainnet. Nothing opens here. */
function PracticeBuyPage() {
  const setMore = useVela((state) => state.setMore);
  const openSwap = useVela((state) => state.openSwap);
  return (
    <SubPage title={PRACTICE_BUY_COPY.title} backdrop>
      <div className="rounded-card border border-[#e0b86a]/35 bg-surface px-4 py-6 text-center">
        <div className="flex justify-center"><CoinbaseMark /></div>
        <p className="mt-3 font-mono text-[11px] font-bold tracking-[0.18em] text-[#5fd4c4] uppercase">Demo · Practice</p>
        <p className="mt-2 text-lg font-semibold">Coinbase card buy is live only on mainnet</p>
        <p className="mt-2 text-sm text-pretty text-muted">{PRACTICE_BUY_COPY.body}</p>
        <p className="mt-2 text-sm text-pretty text-muted">{PRACTICE_BUY_COPY.detail}</p>
      </div>
      <div className="mt-4 flex flex-col gap-2">
        <PrimaryButton onClick={() => openSwap()}>Practice a swap instead</PrimaryButton>
        <GhostButton onClick={() => setMore("claim-links")}>Seal a practice claim link</GhostButton>
      </div>
    </SubPage>
  );
}

/** Mainnet fallback when Coinbase Buy is not configured/available: nothing opens, nothing is charged. */
function BuyComingSoon() {
  return (
    <SubPage title="Buy" backdrop>
      <div className="rounded-card border border-line bg-surface px-4 py-6 text-center">
        <div className="flex justify-center"><CoinbaseMark /></div>
        <p className="mt-3 text-lg font-semibold">Buy SOL with Coinbase</p>
        <p className="mt-2 text-sm text-pretty text-muted">
          Coinbase card buy isn&apos;t available here right now, so nothing opens and nothing is charged. To fund your Mainnet Wallet, send SOL to its address from another wallet or exchange.
        </p>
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
      <QuantumVaultCard />
    </SubPage>
  );
}

