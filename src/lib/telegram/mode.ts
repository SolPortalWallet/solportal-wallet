// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram mode. When SolPortal runs inside Telegram as a Mini App it follows Telegram's blockchain
 * guidelines (https://core.telegram.org/bots/blockchain-guidelines): TON is the primary chain. A
 * multichain wallet may still send, receive, swap and stake other chains inside its own screens, but it
 * may not connect dApps or other wallet protocols, embed catalogs of other-chain apps, link out to
 * external apps or sites for non-TON assets, or promote non-TON chains.
 *
 * So in Telegram: Home is TON-first, and an "Assets" entry opens the in-app Solana section (Mainnet
 * Wallet, SOL → GRAM, Solana swaps, staking, cleanup, X-ray, Token Check, Survival Radar). The dApp browser, site
 * connections, external-wallet connections, Explore, the web multichain Market, the web promo banners, Buy, Invite and every link
 * out to a Solana site (explorers, jup.ag, dApps) stay hidden. Outside Telegram Solana leads, with only the existing
 * read-only TON tools secondary in More (2026-12-14).
 *
 * isTelegramMode() is the one switch every screen reads (detection lives in mini-app.ts). What each mode
 * shows is decided by the pure telegramVisibility(), which the tests pin.
 */
import { useEffect, useState } from "react";
import { openedInTelegram, telegramLaunch, telegramSigningAllowed, type TelegramLaunchResult } from "@/lib/telegram/mini-app";
import type { MoreRoute, Sheet, Tab } from "@/lib/vela/store";

/** The rules this mode follows. */
export const TELEGRAM_BLOCKCHAIN_GUIDELINES_URL = "https://core.telegram.org/bots/blockchain-guidelines";

/** True when the page was opened by Telegram as a Mini App (this load or earlier in the session). */
export function isTelegramMode(): boolean {
  if (typeof window === "undefined") return false;
  return openedInTelegram();
}

/**
 * Detected once, remembered for the rest of the page load: a screen mounted later (a tab switch, a
 * lazy chunk) starts from the real value instead of flashing the web version for one render.
 */
let detectedTelegram = false;

/**
 * React view of isTelegramMode(). False during SSR and the first client render of the page (so hydration
 * matches), then the real value right after mount; later mounts start from the remembered value.
 */
export function useTelegramMode(): boolean {
  const [on, setOn] = useState(detectedTelegram);
  useEffect(() => {
    detectedTelegram = isTelegramMode();
    setOn(detectedTelegram);
  }, []);
  return on;
}

/**
 * This launch, but only when the Telegram-only signing surface (TON Connect
 * host) may mount: null until the signed initData has been checked, and null
 * for anything but a server-verified launch (mini-app.ts). The result
 * carries the signed start_param, which is the only Connect request the
 * host may handle.
 */
export function useVerifiedTelegramLaunch(): TelegramLaunchResult | null {
  const [launch, setLaunch] = useState<TelegramLaunchResult | null>(null);
  useEffect(() => {
    let live = true;
    void telegramLaunch().then((r) => { if (live && telegramSigningAllowed(r.state)) setLaunch(r); });
    return () => { live = false; };
  }, []);
  return launch;
}

export type Visibility = {
  /** Bottom-bar tabs, in order. */
  tabs: readonly Tab[];
  /** Home: TON address, balance, receive and history instead of the Solana portfolio. */
  tonHome: boolean;
  /** Home: the Solana portfolio (balance card, assets, Incinerator). */
  solanaHome: boolean;
  /** Web promo banners on Home (Solana cleanup, X-ray, Token Check…). Never in Telegram. */
  homeBanners: boolean;
  /** TON-first highlights on Telegram Home (lib/telegram/banners.ts). Telegram only. */
  tonHomeBanners: boolean;
  /** In-app dapp browser, Explore and "Connected sites" (wallet-standard site approvals). */
  dappConnections: boolean;
  /** Connecting an outside wallet (Phantom, Solflare… via wallet-standard), e.g. X-ray owner actions. */
  externalWallets: boolean;
  /** The "Assets" entry (TON Home and More) that opens the in-app Solana section. Telegram only. */
  assetsEntry: boolean;
  /** Mainnet Wallet: Solana balances, send and receive. */
  solanaWallet: boolean;
  /** The in-app Solana swap screen (Jupiter). A bottom tab on the web; reached from Assets in Telegram. */
  solanaSwap: boolean;
  /** SOL → GRAM and other chains through Instaswap ("Swap to other chains"), in-app. */
  solToTon: boolean;
  /** In-app cleanup: Incinerator / close empty accounts to reclaim rent (the Mainnet Wallet's own). */
  solanaCleanup: boolean;
  /** Incinerator for Phantom & Solflare (/burn), which connects an outside wallet. */
  externalIncinerator: boolean;
  /** Wallet X-ray (in-app page). */
  xray: boolean;
  /** Token Check (in-app page). */
  tokenCheck: boolean;
  /** Survival Radar (in-app page): web Solana settings, and only Tools for Solana in Telegram. */
  survivalRadar: boolean;
  /** Read-only TON Jetton Check: Telegram More/Market, secondary Tools for TON on web. */
  jettonCheck: boolean;
  /** Local-only TON contacts in Telegram More. */
  tonContacts: boolean;
  /** GRAM claim links sender (testnet only, slice 3). Telegram only. */
  tonClaimGram: boolean;
  /** Read-only TON NFTs/Collectibles and Gift Check: Telegram More, secondary on web. */
  tonNfts: boolean;
  /** Read-only TON X-ray entry: Telegram More, secondary Tools for TON on web. */
  tonXray: boolean;
  /** In-app Solana liquid staking (fully in-app: quote, simulate, sign; no outbound links). */
  solanaStake: boolean;
  /** Buy (card on-ramp). */
  buy: boolean;
  /** Invite friends (referral links). */
  invite: boolean;
  /** Other Solana extras not offered in Telegram: Activity page, Watch, Claim links, Wrapped, Collectibles. */
  solanaExtras: boolean;
  /** Practice mode (simulated Solana Playground). */
  practiceMode: boolean;
  /** Links that open outside sites for non-TON assets (Solscan / Solana explorers, etherscan, jup.ag, X share…). */
  outboundLinks: boolean;
};

const ALL_TABS: readonly Tab[] = ["home", "market", "swap", "explore", "more"];
/** Telegram Market is its own TON-first screen (lib/telegram/market.ts), never the web multichain board. */
const TELEGRAM_TABS: readonly Tab[] = ["home", "market", "more"];

/** What the app shows, by mode. Pure: the single place these rules live. */
export function telegramVisibility(telegram: boolean): Visibility {
  if (!telegram) {
    return {
      tabs: ALL_TABS,
      tonHome: false,
      solanaHome: true,
      homeBanners: true,
      tonHomeBanners: false,
      dappConnections: true,
      externalWallets: true,
      assetsEntry: false,
      solanaWallet: true,
      solanaSwap: true,
      solToTon: true,
      solanaCleanup: true,
      externalIncinerator: true,
      xray: true,
      tokenCheck: true,
      survivalRadar: true,
      jettonCheck: true,
      tonContacts: false,
      tonClaimGram: false,
      tonNfts: true,
      tonXray: true,
      solanaStake: true,
      buy: true,
      invite: true,
      solanaExtras: true,
      practiceMode: true,
      outboundLinks: true,
    };
  }
  return {
    tabs: TELEGRAM_TABS,
    tonHome: true,
    solanaHome: false,
    homeBanners: false,
    tonHomeBanners: true,
    dappConnections: false,
    externalWallets: false,
    assetsEntry: true,
    solanaWallet: true,
    solanaSwap: true,
    solToTon: true,
    solanaCleanup: true,
    externalIncinerator: false,
    xray: true,
    tokenCheck: true,
    survivalRadar: true,
    jettonCheck: true,
    tonContacts: true,
    tonClaimGram: true,
    tonNfts: true,
    tonXray: true,
    solanaStake: true,
    buy: false,
    invite: false,
    solanaExtras: false,
    practiceMode: false,
    outboundLinks: false,
  };
}

/**
 * The tab to actually render. A tab hidden in this mode (Explore, opened from a deep link) falls
 * back to Home. In Telegram, Swap is not a bottom tab but is still a screen, opened from Assets.
 */
export function visibleTab(tab: Tab, telegram: boolean): Tab {
  const v = telegramVisibility(telegram);
  if (v.tabs.includes(tab)) return tab;
  if (tab === "swap" && v.solanaSwap) return tab;
  return "home";
}

/**
 * The only More pages Telegram opens: More itself, the in-app Assets section and the Mainnet pages
 * reached from it (wallet, cleanup, stake), Recovery & security, and Support. An allowlist, not a
 * denylist, so a page added later (or a Playground, devnet or promo page reached by a stale route)
 * stays shut in Telegram until someone deliberately lets it in.
 */
const TELEGRAM_ROUTES: ReadonlySet<MoreRoute> = new Set<MoreRoute>(["root", "assets", "solana-market", "mainnet", "incinerator", "stake", "security", "support", "ton-contacts", "tg-claim-gram"]);

/** Pure rule: may this More page open in this mode? A refused one shows More's root instead. Outside Telegram everything opens except Assets and its Solana Market, which are Telegram's own section. */
export function moreRouteAllowed(route: MoreRoute, telegram: boolean): boolean {
  return telegram ? TELEGRAM_ROUTES.has(route) : route !== "assets" && route !== "solana-market" && route !== "ton-contacts" && route !== "tg-claim-gram";
}

/**
 * Where the Incinerator page's back arrow goes. In Telegram cleanup is a Tools for
 * Solana tool, so back returns to that list, never the full Solana wallet screen
 * (phone bug 2026-12-13), however the page was reached. The Solana wallet stays
 * one deliberate tap away in that list, private-key wallets included. On the web
 * the page is opened from the Mainnet Wallet and back returns there, unchanged.
 */
export function incineratorBackRoute(telegram: boolean): MoreRoute {
  return telegram ? "assets" : "mainnet";
}

/**
 * Pure rule: may this sheet open in this mode? No sheet is always fine, and outside Telegram every
 * sheet is unchanged. In Telegram only Card style opens: the rest are Playground sheets (simulated
 * send / receive / sign, demo wallets, the demo phrase backup, collectibles), a dApp connect or
 * link sheet, or the Solana coin sheet, none of which belong in the Mini App.
 */
export function sheetAllowed(sheet: Sheet, telegram: boolean): boolean {
  if (!sheet || !telegram) return true;
  return sheet.kind === "card-skin";
}

/** Shown when the wallet came from a private key: TON is derived from the recovery phrase. */
export const TON_NO_PHRASE_NOTE =
  "TON needs a wallet made from a recovery phrase. This wallet was imported from a private key, so it has no TON address. Create or import a recovery-phrase wallet to use TON.";

export type TonWalletState = "loading" | "ready" | "locked" | "no-phrase";

/** Pure rule: this active wallet cannot have TON in Telegram (a Solana private key has no phrase to derive it from; TON is never derived from that key). */
export function telegramPrivateKeyWallet(telegram: boolean, kind: string): boolean {
  return telegram && kind !== "mnemonic";
}

/**
 * Where activating a wallet (switching to it, or saving it as the active one) lands.
 * A private-key wallet in Telegram goes to TON Home, which shows TON unavailable with
 * switch / phrase-wallet actions, instead of stranding the user on the full Solana
 * wallet screen as if Home had flipped chains. Phrase wallets and the web stay put
 * (null); the Solana screen is still reachable on purpose through Assets / More.
 */
export function walletActivationNavigation(telegram: boolean, kind: string): { tab: Tab; more: MoreRoute } | null {
  return telegramPrivateKeyWallet(telegram, kind) ? { tab: "home", more: "root" } : null;
}

/**
 * Where picking a wallet in the switcher lands. Opened from TON Home, the switcher is a
 * sheet in place and every pick stays on TON Home: a phrase wallet shows its TON, a
 * private-key wallet the TON unavailable state. Everywhere else the activation rule above
 * applies unchanged (the web, and phrase wallets on the Solana screen, stay put).
 */
export function walletSwitcherNavigation(telegram: boolean, kind: string, fromTonHome: boolean): { tab: Tab; more: MoreRoute } | null {
  if (telegram && fromTonHome) return { tab: "home", more: "root" };
  return walletActivationNavigation(telegram, kind);
}

/**
 * Pure rule for the TON Home, from how the wallet's phrase-derived addresses came back: still being
 * read, ready to show, locked (unlock on the spot), or a private-key wallet with no TON address.
 */
export function tonWalletState(kind: "ok" | "locked" | "no-phrase" | null | undefined): TonWalletState {
  if (kind === "ok") return "ready";
  if (kind === "locked" || kind === "no-phrase") return kind;
  return "loading";
}

/** True for a TON explorer link (tonviewer / tonscan), which Telegram mode may still open. */
export function isTonExplorerUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "tonviewer.com" || host.endsWith(".tonviewer.com") || host === "tonscan.org" || host.endsWith(".tonscan.org");
  } catch {
    return false;
  }
}

/** Pure rule: may this mode render a link out to `url`? Outside Telegram always; in Telegram only TON explorers. */
export function outboundLinkAllowed(url: string, telegram: boolean): boolean {
  return telegramVisibility(telegram).outboundLinks || isTonExplorerUrl(url);
}

/** Hook form: visibility for the current mode. */
export function useVisibility(): Visibility {
  return telegramVisibility(useTelegramMode());
}
