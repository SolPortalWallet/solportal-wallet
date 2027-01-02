// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { openSealedPhrases, sealedPhraseStorage, type SealedPhrase } from "@/lib/vela/sandbox-phrase-seal";
import { GLOBAL_SKIN_KEY, type CardSkinId } from "@/lib/vela/card-skins";
import { addressFromPhrase, fakeSignature, randomAddress } from "@/lib/vela/crypto";
import { dappById } from "@/lib/vela/dapps";
import { formatAmt, uid } from "@/lib/vela/format";
import { bridgeAllowedForUrl, liveLoadAllowed, planExternalOpen } from "@/lib/vela/browser-gate";
import type { TxIntent } from "@/lib/vela/provider";
import type { NativeStakePosition } from "@/lib/vela/stake";
import { preferSwapOutput } from "@/lib/vela/incinerator";
import type { XchainDestination, XchainDirection } from "@/lib/vela/xchain-targets";
import { claimReward, EMPTY_REWARDS, newerRewards, type Rewards } from "@/lib/vela/rewards";
import { toastInstance } from "@/lib/vela/toast";
import { PRACTICE_BANNER_DISMISS_KEYS, PRACTICE_CLAIM_BONK, PRACTICE_CLAIM_FEE_PCT, PRACTICE_CLAIM_PUMP, PRACTICE_CLAIM_SOL, type PracticeClaimPhase } from "@/lib/vela/practice-pitch";
import {
  applyPracticeReverseXchainCredit,
  applyPracticeXchainCredit,
  sanitizePracticeAppliedIds,
  sanitizePracticeChainHoldings,
  type PracticeChainHoldings,
  type PracticeReverseCredit,
  type PracticeXchainCredit,
  type PracticeXchainOutcome,
} from "@/lib/vela/xchain-practice";
import {
  holdingKeyFor,
  setCustomTokens,
  STARTER_HOLDINGS,
  STARTER_NFTS,
  INCOMING_NFTS,
  tokenBySymbol,
  tokenLookup,
  type CustomToken,
  type Nft,
} from "@/lib/vela/tokens";

export type WalletMode = "seed" | "passkey" | "imported";

export type Wallet = {
  mode: WalletMode;
  address: string;
  phrase: string[] | null;
  /** The phrase as saved: AES-GCM under a non-extractable per-browser key (audit L4). `phrase` is filled from it after load. */
  phraseSealed?: SealedPhrase;
  createdAt: number;
  /** false when the user skipped the phrase backup at creation; missing means backed up (older wallets). */
  backedUp?: boolean;
};

export type ActivityKind = "swap" | "send" | "receive" | "stake" | "buy" | "dapp" | "nft" | "message" | "incinerate";

export type ActivityItem = {
  id: string;
  kind: ActivityKind;
  title: string;
  detail: string;
  usd: number;
  ts: number;
};

export type ConnectedSite = {
  origin: string;
  name: string;
  at: number;
};

export type Bookmark = {
  id: string;
  name: string;
  origin: string;
  dappId: string;
};

export type Revenue = {
  swapFeesUsd: number;
  stakeRevUsd: number;
  onrampRevUsd: number;
};

export type Tab = "home" | "explore" | "swap" | "market" | "more";
export type MoreRoute =
  | "root"
  | "devnet"
  | "mainnet"
  | "incinerator"
  | "activity"
  | "stake"
  | "buy"
  | "sites"
  | "pro"
  | "security"
  | "collectibles"
  | "watch"
  | "support"
  | "revenue"
  | "rewards"
  | "claim-links"
  | "giveaway-links"
  | "invite"
  | "assets"
  | "solana-market"
  | "ton-contacts"
  | "tg-claim-gram";
/** Screen that opened the cross-chain panel, recorded for the panel. Cancel lands Home regardless (cancelHomeState). */
export type XchainReturn = "ton-home" | "assets" | "market";

/**
 * Where every flow-level Cancel / Close / Back / backdrop dismiss lands
 * (Joe, 2026-12-22: "redirect to home if u cancel instead of that black
 * screen", "on all of them"). Sheets used to close to whatever scrolled
 * screen was underneath and the shell scroll never reset, so Cancel could
 * land on a mostly-black scrolled page. One rule for every surface, Practice
 * and mainnet: Home at the top, every overlay intent cleared. This moves no
 * money and signs nothing — it only navigates. `homeResetSeq` re-asks the
 * shell to scroll Home to the top even when Home was already the tab.
 * Sub-step dismissals (token picker, chart details, Back inside a confirm)
 * return to their parent flow instead; they never stranded anyone blank.
 * Coin detail/sheet exit is one of those (Joe, 2027-01-02: exit keeps the
 * same Market screen) — it closes only its overlay, never this state.
 */
export function cancelHomeState(homeResetSeq: number) {
  return {
    tab: "home" as Tab,
    more: "root" as MoreRoute,
    sheet: null,
    browser: null,
    xchainTarget: null,
    xchainReturn: null,
    xchainDirection: null,
    practiceXchainTarget: null,
    practiceXchainReverse: false,
    mainnetAction: null,
    mainnetReceiveChain: null,
    mainnetReceiveCoin: null,
    mainnetEthSwap: null,
    claimLinkToken: null,
    mainnetSendMint: null,
    swapPrefill: null,
    homeResetSeq,
  };
}

export type Priority = "low" | "fast" | "protect";

export type BrowserState = {
  dappId: string;
  url: string;
  stage: "gate" | "site" | "live" | "self";
  /** May the Mainnet bridge mount for this page? Decided by browser-gate.ts before loading; a gate can only turn it off, never on. */
  bridge: boolean;
};

export type SwapPrefill = {
  input: string;
  output: string;
  /** Buy flow from a coin sheet: keep this input/output pair as given and focus the amount. */
  buy?: boolean;
  /** Sell flow from the Market coin sheet: the exact token pays, pinned SOL/USDC receives, amount cleared. Its own branch — buy resolves only the output exactly. */
  sell?: boolean;
  token?: {
    symbol: string;
    name: string;
    mint: string;
    decimals: number;
    priceUsd: number | null;
    image?: string | null;
  };
};

export type Sheet =
  | null
  | { kind: "send"; mint?: string }
  /** Practice ETH <-> ETH Market 5 Uniswap swap, simulated; exact registry id + direction. */
  | { kind: "eth-swap"; assetId: string; direction: "buy" | "sell" }
  /** BNB PancakeSwap swap (Joe, 2027-01-01): exact pinned BEP-20 id + direction; practice simulated. */
  | { kind: "bnb-swap"; assetId: "bsc.usdt" | "bsc.usdc" | "bsc.aster" | "bsc.cake" | "bsc.twt"; direction: "bnb-to-coin" | "coin-to-bnb"; practice: boolean }
  | { kind: "receive"; coinId?: string }
  | { kind: "sign"; intent: TxIntent }
  /** Practice swap approved (Joe, 2026-12-29): gold-check sheet mirroring mainnet Success, exact amounts, no fake tx. Done lands Home. */
  | { kind: "practice-swap-success"; input: string; output: string; amountIn: number; amountOut: number }
  | { kind: "connect"; dappId: string; next: TxIntent | { redirect: "swap" } | null }
  | { kind: "url" }
  | { kind: "wallets" }
  | { kind: "add-wallet" }
  | { kind: "card-skin" }
  | { kind: "backup" }
  | { kind: "nft"; id: string }
  | { kind: "asset"; token: AssetSheetToken; amount: number; /** Exact proven digits, null = unknown; missing keeps the legacy numeric amount. */ amountText?: string | null; viewOnly?: boolean };

export type AccountKind = WalletMode | "watch";

export type AccountSnapshot = {
  holdings: Record<string, number>;
  /** Credited practice coins on other chains (Practice Home only; never a real balance). */
  practiceChainHoldings: PracticeChainHoldings;
  /** Simulated cross-chain run ids already mirrored, so a replay never double-credits. */
  practiceXchainAppliedIds: string[];
  nfts: Nft[];
  activity: ActivityItem[];
  connected: ConnectedSite[];
  nativeStakes: NativeStakePosition[];
  incineratedMints: string[];
};

/** One entry in "My wallets". Sandbox wallets keep their balances in `snapshot` while inactive. */
export type Account = {
  id: string;
  name: string;
  kind: AccountKind;
  address: string;
  wallet: Wallet | null;
  snapshot: AccountSnapshot | null;
  createdAt: number;
};

/** A starred coin. Shared by every wallet in this browser; prices are fetched live. */
export type WatchItem = {
  /** Solana mint, or for a coin on another chain a "network:address" key (see watchKey). */
  mint: string;
  symbol: string;
  name: string;
  /** Proven decimals, or null when the feed did not prove them. Never guessed. */
  decimals: number | null;
  image: string | null;
  addedAt: number;
  /** Market network id ("eth", "bsc", "base"…). Missing = Solana (older saved items). */
  network?: string;
  /** Other-chain coin: where tapping it opens Swap to other chains (null when Instaswap doesn't list it). */
  xchain?: XchainDestination | null;
  /** Other-chain coin: last seen price / change / cap from the Market, shown until it is seen again. */
  priceUsd?: number | null;
  change24hPct?: number | null;
  marketCapUsd?: number | null;
};

export type AssetSheetToken = {
  symbol: string;
  name: string;
  mint: string;
  decimals: number;
  priceUsd: number | null;
  change24hPct?: number | null;
  image?: string | null;
};

type Persisted = {
  wallet: Wallet | null;
  accounts: Account[];
  activeAccountId: string | null;
  holdings: Record<string, number>;
  practiceChainHoldings: PracticeChainHoldings;
  practiceXchainAppliedIds: string[];
  nfts: Nft[];
  activity: ActivityItem[];
  connected: ConnectedSite[];
  bookmarks: Bookmark[];
  recents: string[];
  revenue: Revenue;
  pro: boolean;
  priority: Priority;
  nativeStakes: NativeStakePosition[];
  incineratedMints: string[];
  watchlist: WatchItem[];
  /** Tokens learned at runtime (e.g. bought by mint in Swap). Metadata only; shared by every wallet. */
  customTokens: CustomToken[];
  /** Balance-card skin per account id (GLOBAL_SKIN_KEY when no account). */
  cardSkins: Record<string, CardSkinId>;
  /** Daily check-in streak and unused free trades. */
  rewards: Rewards;
};

type Ephemeral = {
  hydrated: boolean;
  tab: Tab;
  more: MoreRoute;
  sheet: Sheet;
  browser: BrowserState | null;
  toast: string | null;
  /** Instance counter for the toast above; a re-shown message restarts its expiry (toast.ts). Never persisted. */
  toastSeq: number;
  lastSignature: string | null;
  watchAddress: string | null;
  swapPrefill: SwapPrefill | null;
  /** Coin on another chain (TON, Ethereum, BNB Chain, Bitcoin, Base) picked in the Swap token picker or the Market: the mainnet wallet opens Swap to other chains on it. */
  xchainTarget: XchainDestination | null;
  /** Screen that opened that panel. Recorded for the panel; Cancel/close lands Home regardless (cancelHomeState). */
  xchainReturn: XchainReturn | null;
  /** Direction that panel should open in, when the entry named one (GRAM Sell to SOL). Null = forward, as every older entry. The panel re-checks it against its coin and mode. */
  xchainDirection: XchainDirection | null;
  /** Practice (sandbox) Swap to other chains destination, session only. Set only by Practice-gated doors; never persisted, never mainnet. */
  practiceXchainTarget: XchainDestination | null;
  /** Practice panel opens flipped (coin -> SOL, simulated) when the Sell door named it; session only. */
  practiceXchainReverse: boolean;
  /** Home's Send / Receive: open that sheet on the Mainnet Wallet, then go back to Home when it closes. */
  mainnetAction: "send" | "receive" | null;
  /** Receive network preselected by the door that opened it (coin detail companion/GRAM); session only. */
  mainnetReceiveChain: "sol" | "eth" | "bsc" | "btc" | "ton" | null;
  /** Exact coin preselected by the Receive door (id + symbol + icon); session only, never persisted. */
  mainnetReceiveCoin: { id: string; symbol: string; icon: string | null } | null;
  /** Claim Links token preselected by the door that opened it (coin detail USDC/BONK); session only, consumed on open. */
  claimLinkToken: "SOL" | "USDC" | "BONK" | "PUMP" | "ETH" | "BNB" | "BTC" | null;
  /** Registry mint preselected for SPL send by coin door/picker; session only. */
  mainnetSendMint: string | null;
  /** ETH Market 5 Uniswap swap door (exact registry id + direction); session only, consumed on open. */
  mainnetEthSwap: { assetId: string; direction: "buy" | "sell" } | null;
  /** Simulated Practice claim phase; session only, reset with the demo. */
  practiceClaimPhase: PracticeClaimPhase;
  /** Bumped by every cancelToHome so the shell scrolls Home to the top. Never persisted. */
  homeResetSeq: number;
  /** Bumped when a Practice swap is approved so Swap clears its amount (Joe double-bought off the retained amount, 2026-12-29). Never persisted. */
  swapAmountResetSeq: number;
  /** Bumped when a Practice stake/unstake is approved so Stake clears its amount behind the result. Never persisted. */
  stakeAmountResetSeq: number;
};

type Actions = {
  setHydrated: (value: boolean) => void;
  setTab: (tab: Tab) => void;
  setMore: (more: MoreRoute) => void;
  setSheet: (sheet: Sheet) => void;
  /** Cancel / Close / Back from any flow: land on Home at the top (cancelHomeState). */
  cancelToHome: () => void;
  setToast: (toast: string | null) => void;
  createWallet: (mode: WalletMode, phrase: string[] | null, name?: string, backedUp?: boolean) => Promise<void>;
  /** Mark the live wallet's recovery phrase as backed up (after the 3-word check). */
  markBackedUp: () => void;
  addWatchAccount: (address: string, name?: string) => void;
  switchAccount: (id: string) => void;
  renameAccount: (id: string, name: string) => void;
  removeAccount: (id: string) => void;
  resetWallet: () => void;
  restoreSandbox: () => void;
  openDapp: (dappId: string, stage?: "gate" | "site" | "live") => void;
  /** Load the gated page live when the local rules allow it; `bridge: false` downgrades to no wallet (blocklist unavailable). */
  goLive: (bridge?: boolean) => void;
  openExternal: (url: string) => void;
  closeBrowser: () => void;
  acceptGate: () => void;
  toggleBookmark: (dappId: string) => void;
  connectSite: (dappId: string) => void;
  revokeSite: (origin: string) => void;
  approve: (intent: TxIntent) => void;
  /** Done on the Practice swap approved sheet: land Home like mainnet Success Close. */
  finishPracticeSwapSuccess: () => void;
  /** Sandbox: a friend sends this wallet one of the demo NFTs. */
  receiveNft: () => void;
  reject: () => void;
  setPro: (pro: boolean) => void;
  setPriority: (priority: Priority) => void;
  setWatchAddress: (address: string | null) => void;
  openSwap: (from?: string | SwapPrefill) => void;
  clearSwapPrefill: () => void;
  /** Open the mainnet wallet's Swap to other chains (Instaswap) panel with this coin selected. */
  openXchain: (target: XchainDestination, back?: XchainReturn | null, direction?: XchainDirection | null) => void;
  clearXchainTarget: () => void;
  /** Open the simulated Practice panel (no order, no signer, no server quote). */
  openPracticeXchain: (target: XchainDestination, reverse?: boolean) => void;
  clearPracticeXchain: () => void;
  openMainnetAction: (action: "send" | "receive", receiveChain?: "sol" | "eth" | "bsc" | "btc" | "ton", sendMint?: string, receiveCoin?: { id: string; symbol: string; icon: string | null }) => void;
  clearMainnetAction: () => void;
  /** Open the mainnet ETH Uniswap swap panel for one pinned ETH Market 5 coin. */
  openMainnetEthSwap: (assetId: string, direction: "buy" | "sell") => void;
  clearMainnetEthSwap: () => void;
  /** Open Claim Links with this token preselected (exact-identity doors only). */
  openClaimLinks: (token: "SOL" | "USDC" | "BONK" | "PUMP" | "ETH" | "BNB" | "BTC") => void;
  clearClaimLinkToken: () => void;
  toggleWatch: (item: Omit<WatchItem, "addedAt">) => void;
  /** Refresh USD prices of runtime tokens from /api/prices. */
  refreshCustomPrices: () => Promise<void>;
  setCardSkin: (skin: CardSkinId) => void;
  /** Claim today's check-in reward; returns the free trades gained, or 0 when already claimed. */
  claimDaily: () => number;
  setPracticeClaimPhase: (phase: PracticeClaimPhase) => void;
  /** Mirror a simulated Practice claim in practice holdings/activity. No signer, no server. */
  applyPracticeClaim: (kind: "seal" | "claim" | "take-back", token?: "SOL" | "BONK" | "PUMP") => void;
  /**
   * Mirror a finished simulated cross-chain swap in Practice balances: debit
   * practice SOL once and credit the practice coin on Practice Home.
   * Idempotent by run id; refused whole on replay mismatch, unknown units,
   * insufficient practice SOL, watching, or no Playground wallet.
   */
  applyPracticeXchain: (credit: PracticeXchainCredit) => PracticeXchainOutcome;
  applyPracticeReverseXchain: (credit: PracticeReverseCredit) => PracticeXchainOutcome;
  /** Reset demo for recording: fresh holdings/activity/banners state, wallet kept, no phrase shown. */
  resetDemoForRecording: () => void;
};

/** Register a runtime token; returns its holdings key (reuses an existing key for the same mint). */
function registerCustom(list: CustomToken[], token: CustomToken): { list: CustomToken[]; key: string } {
  const sameMint = list.find((item) => item.mint === token.mint);
  if (sameMint) {
    const next = list.map((item) => (item.mint === token.mint ? { ...item, ...token, symbol: item.symbol, priceUsd: token.priceUsd || item.priceUsd } : item));
    return { list: next, key: sameMint.symbol };
  }
  const known = tokenLookup(token.symbol);
  if (known && known.mint === token.mint) return { list, key: known.symbol };
  const key = holdingKeyFor(token.symbol, token.mint, (candidate) => tokenLookup(candidate) ?? list.find((item) => item.symbol === candidate) ?? null);
  return { list: [...list, { ...token, symbol: key }].slice(-200), key };
}

const EMPTY_REVENUE: Revenue = { swapFeesUsd: 0, stakeRevUsd: 0, onrampRevUsd: 0 };

function seedActivity(now: number): ActivityItem[] {
  return [
    {
      id: uid(),
      kind: "receive",
      title: "Received SOL",
      detail: "From a sandbox faucet",
      usd: 1784,
      ts: now - 1000 * 60 * 60 * 26,
    },
    {
      id: uid(),
      kind: "swap",
      title: "Swapped SOL → USDC",
      detail: "Jupiter · 85 bps to treasury",
      usd: -420,
      ts: now - 1000 * 60 * 50,
    },
    {
      id: uid(),
      kind: "dapp",
      title: "Connected Drift",
      detail: "No tokens moved",
      usd: 0,
      ts: now - 1000 * 60 * 12,
    },
  ];
}

function pushActivity(list: ActivityItem[], item: Omit<ActivityItem, "id" | "ts">): ActivityItem[] {
  return [{ ...item, id: uid(), ts: Date.now() }, ...list].slice(0, 40);
}

function applyDeltas(holdings: Record<string, number>, deltas: Record<string, number>) {
  const next = { ...holdings };
  for (const [symbol, delta] of Object.entries(deltas)) {
    next[symbol] = Math.max(0, (next[symbol] ?? 0) + delta);
  }
  return next;
}

function snapshotOf(state: Persisted): AccountSnapshot {
  return {
    holdings: state.holdings,
    practiceChainHoldings: state.practiceChainHoldings,
    practiceXchainAppliedIds: state.practiceXchainAppliedIds,
    nfts: state.nfts,
    activity: state.activity,
    connected: state.connected,
    nativeStakes: state.nativeStakes,
    incineratedMints: state.incineratedMints,
  };
}

/** Write the live top-level balances back into the sandbox account they belong to. */
function captureLive(state: Persisted): Account[] {
  const live = state.wallet?.address;
  if (!live) return state.accounts;
  return state.accounts.map((account) =>
    account.kind !== "watch" && account.address === live ? { ...account, snapshot: snapshotOf(state) } : account,
  );
}

function freshSnapshot(now: number): AccountSnapshot {
  return {
    holdings: { ...STARTER_HOLDINGS },
    practiceChainHoldings: {},
    practiceXchainAppliedIds: [],
    nfts: [...STARTER_NFTS],
    activity: seedActivity(now),
    connected: [],
    nativeStakes: [],
    incineratedMints: [],
  };
}

function accountGroup(kind: AccountKind): "Wallet" | "Imported" | "Watched" {
  return kind === "watch" ? "Watched" : kind === "imported" ? "Imported" : "Wallet";
}

function defaultName(accounts: Account[], kind: AccountKind): string {
  if (accounts.length === 0) return "Main Wallet";
  const group = accountGroup(kind);
  const count = accounts.filter((account) => accountGroup(account.kind) === group).length;
  return `${group} ${count + 1}`;
}

export function priorityFeeSol(priority: Priority): number {
  if (priority === "protect") return 0.0002;
  if (priority === "fast") return 0.00005;
  return 0.000005;
}

const phraseStorage = sealedPhraseStorage(() => localStorage);

/**
 * After load, fill each sealed sandbox phrase back into memory. Applied only to wallets that still
 * have no plain phrase and the same address, so a wallet created meanwhile is never overwritten.
 */
export async function restoreSealedPhrases(): Promise<void> {
  const before = useVela.getState();
  const opened = await openSealedPhrases([before.wallet, ...before.accounts.map((a) => a.wallet)]);
  if (!opened.size) return;
  const fill = (w: Wallet | null): Wallet | null => {
    if (!w || w.phrase) return w;
    const words = opened.get(w.address);
    return words ? { ...w, phrase: words } : w;
  };
  useVela.setState((state) => ({
    wallet: fill(state.wallet),
    accounts: state.accounts.map((a) => (a.wallet && !a.wallet.phrase && opened.has(a.wallet.address) ? { ...a, wallet: fill(a.wallet) } : a)),
  }));
}

/** Intents already approved this session; identity-keyed so a double tap on one review applies once. */
const approvedIntents = new WeakSet<TxIntent>();

export const useVela = create<Persisted & Ephemeral & Actions>()(
  persist(
    (set, get) => ({
      wallet: null,
      accounts: [],
      activeAccountId: null,
      holdings: { ...STARTER_HOLDINGS },
      practiceChainHoldings: {},
      practiceXchainAppliedIds: [],
      nfts: [...STARTER_NFTS],
      activity: [],
      connected: [],
      bookmarks: [],
      recents: [],
      revenue: { ...EMPTY_REVENUE },
      pro: false,
      priority: "fast",
      nativeStakes: [],
      incineratedMints: [],
      watchlist: [],
      customTokens: [],
      cardSkins: {},
      rewards: { ...EMPTY_REWARDS },
      hydrated: false,
      tab: "home",
      more: "root",
      sheet: null,
      browser: null,
      toast: null,
      toastSeq: 0,
      lastSignature: null,
      watchAddress: null,
      swapPrefill: null,
      xchainTarget: null,
      xchainReturn: null,
      xchainDirection: null,
      practiceXchainTarget: null,
      practiceXchainReverse: false,
      mainnetAction: null,
      mainnetReceiveChain: null,
    mainnetReceiveCoin: null,
      mainnetEthSwap: null,
      claimLinkToken: null,
      mainnetSendMint: null,
      practiceClaimPhase: "ready",
      homeResetSeq: 0,
      swapAmountResetSeq: 0,
      stakeAmountResetSeq: 0,

      setHydrated: (hydrated) => set({ hydrated }),
      claimDaily: () => {
        // Never claim against the default (empty) rewards before the saved ones are loaded.
        if (!useVela.persist.hasHydrated()) return 0;
        const result = claimReward(get().rewards ?? EMPTY_REWARDS);
        if (!result) return 0;
        set({
          rewards: result.next,
          toast: `Day ${result.next.streak} claimed: +${result.gained} free trade${result.gained === 1 ? "" : "s"}`,
        });
        return result.gained;
      },
      setCardSkin: (skin) =>
        set((state) => ({
          // Remember per wallet, and as the global fallback for wallets that never picked one.
          cardSkins: { ...state.cardSkins, [GLOBAL_SKIN_KEY]: skin, ...(state.activeAccountId ? { [state.activeAccountId]: skin } : {}) },
        })),
      // Bottom-nav taps always land on that tab's root. Preserving a More
      // subroute here made More-from-Staking highlight More while leaving
      // Staking on screen; subroutes open through setMore instead.
      setTab: (tab) => set({ tab, more: "root" }),
      setMore: (more) => set({ more, tab: "more" }),
      setSheet: (sheet) => set({ sheet }),
      cancelToHome: () => set((state) => cancelHomeState(state.homeResetSeq + 1)),
      setToast: (toast) => set((state) => toastInstance(state.toastSeq, toast)),

      markBackedUp: () => {
        const state = get();
        if (!state.wallet) return;
        const wallet: Wallet = { ...state.wallet, backedUp: true };
        const accounts = state.accounts.map((account) =>
          account.wallet && account.address === wallet.address ? { ...account, wallet } : account,
        );
        set({ wallet, accounts, sheet: null, toast: "Recovery phrase backed up" });
      },
      createWallet: async (mode, phrase, name, backedUp) => {
        const address = phrase ? await addressFromPhrase(phrase.join(" ")) : randomAddress();
        const now = Date.now();
        const state = get();
        const accounts = captureLive(state);
        const existing = accounts.find((account) => account.kind !== "watch" && account.address === address);
        if (existing) {
          set({ accounts });
          get().switchAccount(existing.id);
          set({ toast: "That wallet is already added" });
          return;
        }
        const wallet: Wallet = { mode, address, phrase, createdAt: now, ...(backedUp === false ? { backedUp: false } : {}) };
        const account: Account = {
          id: uid(),
          name: name?.trim() || defaultName(accounts, mode),
          kind: mode,
          address,
          wallet,
          snapshot: null,
          createdAt: now,
        };
        const fresh = freshSnapshot(now);
        set({
          wallet,
          accounts: [...accounts, account],
          activeAccountId: account.id,
          ...fresh,
          bookmarks: state.wallet ? state.bookmarks : [],
          recents: state.wallet ? state.recents : [],
          revenue: state.wallet ? state.revenue : { ...EMPTY_REVENUE },
          watchAddress: null,
          tab: "home",
          more: "root",
          sheet: null,
          browser: null,
        });
      },

      addWatchAccount: (address, name) => {
        const state = get();
        const accounts = captureLive(state);
        const existing = accounts.find((account) => account.kind === "watch" && account.address === address);
        if (existing) {
          set({ accounts, activeAccountId: existing.id, watchAddress: address, tab: "home", more: "root", sheet: null });
          return;
        }
        const account: Account = {
          id: uid(),
          name: name?.trim() || defaultName(accounts, "watch"),
          kind: "watch",
          address,
          wallet: null,
          snapshot: null,
          createdAt: Date.now(),
        };
        set({
          accounts: [...accounts, account],
          activeAccountId: account.id,
          watchAddress: address,
          tab: "home",
          more: "root",
          sheet: null,
        });
      },

      switchAccount: (id) => {
        const state = get();
        const target = state.accounts.find((account) => account.id === id);
        if (!target) return;
        const accounts = captureLive(state);
        if (target.kind === "watch") {
          set({ accounts, activeAccountId: id, watchAddress: target.address, tab: "home", more: "root", sheet: null });
          return;
        }
        const saved = accounts.find((account) => account.id === id)!;
        const isLive = state.wallet?.address === target.address;
        const snapshot = isLive ? snapshotOf(state) : (saved.snapshot ?? freshSnapshot(Date.now()));
        set({
          accounts,
          activeAccountId: id,
          wallet: target.wallet,
          ...snapshot,
          // Snapshots saved before practice chain credits existed carry neither
          // field; default empty so the previous wallet's credits never leak across.
          practiceChainHoldings: sanitizePracticeChainHoldings(snapshot.practiceChainHoldings),
          practiceXchainAppliedIds: sanitizePracticeAppliedIds(snapshot.practiceXchainAppliedIds),
          watchAddress: null,
          tab: "home",
          more: "root",
          sheet: null,
          browser: null,
        });
      },

      renameAccount: (id, name) => {
        const trimmed = name.trim().slice(0, 32);
        if (!trimmed) return;
        set({ accounts: get().accounts.map((account) => (account.id === id ? { ...account, name: trimmed } : account)) });
      },

      removeAccount: (id) => {
        const state = get();
        const target = state.accounts.find((account) => account.id === id);
        if (!target) return;
        const sandboxCount = state.accounts.filter((account) => account.kind !== "watch").length;
        if (target.kind !== "watch" && sandboxCount <= 1) {
          set({ toast: "Keep at least one wallet. Use Erase sandbox wallet to start over." });
          return;
        }
        const accounts = captureLive(state).filter((account) => account.id !== id);
        set({ accounts, toast: `Removed ${target.name}` });
        const removingLive = target.kind !== "watch" && state.wallet?.address === target.address;
        if (removingLive) {
          const next = accounts.find((account) => account.kind !== "watch")!;
          get().switchAccount(next.id);
          set({ sheet: { kind: "wallets" } });
          return;
        }
        if (state.activeAccountId === id) {
          const live = accounts.find((account) => account.kind !== "watch" && account.address === state.wallet?.address);
          set({ activeAccountId: live?.id ?? null, watchAddress: null });
        }
      },

      resetWallet: () =>
        set({
          wallet: null,
          accounts: [],
          activeAccountId: null,
          holdings: { ...STARTER_HOLDINGS },
          practiceChainHoldings: {},
          practiceXchainAppliedIds: [],
          nfts: [...STARTER_NFTS],
          activity: [],
          connected: [],
          bookmarks: [],
          recents: [],
          revenue: { ...EMPTY_REVENUE },
          nativeStakes: [],
          incineratedMints: [],
          pro: false,
          watchAddress: null,
          sheet: null,
          browser: null,
          tab: "home",
          more: "root",
        }),

      restoreSandbox: () =>
        set({
          holdings: { ...STARTER_HOLDINGS },
          practiceChainHoldings: {},
          practiceXchainAppliedIds: [],
          nfts: [...STARTER_NFTS],
          nativeStakes: [],
          incineratedMints: [],
          toast: "Sandbox balances restored",
        }),

      setPracticeClaimPhase: (practiceClaimPhase) => set({ practiceClaimPhase }),

      applyPracticeClaim: (kind, token = "SOL") => {
        const state = get();
        if (!state.wallet || state.watchAddress) return;
        const amount = token === "BONK" ? PRACTICE_CLAIM_BONK : token === "PUMP" ? PRACTICE_CLAIM_PUMP : PRACTICE_CLAIM_SOL;
        const fee = (amount * PRACTICE_CLAIM_FEE_PCT) / 100;
        const delta = kind === "seal" ? -(amount + fee) : amount;
        const holdings = applyDeltas(state.holdings, { [token]: delta });
        const title =
          kind === "seal" ? "Sealed a practice claim link" : kind === "claim" ? "Claimed a practice link" : "Took back a practice link";
        set({
          holdings,
          activity: pushActivity(state.activity, {
            kind: kind === "seal" ? "send" : "receive",
            title,
            detail: `Practice · ${amount.toLocaleString("en-US")} ${token} · simulated, nothing broadcasts`,
            usd: 0,
          }),
        });
      },

      applyPracticeXchain: (credit) => {
        const state = get();
        if (!state.wallet || state.watchAddress) return "refused";
        const result = applyPracticeXchainCredit(
          { sol: state.holdings.SOL ?? null, chainHoldings: state.practiceChainHoldings, appliedIds: state.practiceXchainAppliedIds },
          credit,
        );
        if (result.outcome !== "credited" && result.outcome !== "debited") return result.outcome;
        const symbol = credit.target.symbol.toUpperCase();
        set({
          holdings: { ...state.holdings, SOL: result.sol ?? 0 },
          practiceChainHoldings: result.chainHoldings,
          practiceXchainAppliedIds: result.appliedIds,
          activity: pushActivity(state.activity, {
            kind: "swap",
            title: `Swapped practice SOL \u2192 ${symbol}`,
            detail:
              result.outcome === "credited"
                ? `Practice \u00b7 ${credit.amountSol} SOL \u2192 ${formatAmt(credit.estimatedOut ?? 0)} ${symbol} on Practice Home \u00b7 simulated, nothing broadcasts`
                : `Practice \u00b7 ${credit.amountSol} SOL \u2192 ${symbol} at the address entered \u00b7 simulated, nothing broadcasts`,
            usd: 0,
          }),
        });
        return result.outcome;
      },

      applyPracticeReverseXchain: (credit) => {
        const state = get();
        if (!state.wallet || state.watchAddress) return "refused";
        const result = applyPracticeReverseXchainCredit(
          { sol: state.holdings.SOL ?? null, chainHoldings: state.practiceChainHoldings, appliedIds: state.practiceXchainAppliedIds },
          credit,
        );
        if (result.outcome !== "credited") return result.outcome;
        const symbol = credit.source.symbol.toUpperCase();
        set({
          holdings: { ...state.holdings, SOL: result.sol ?? 0 },
          practiceChainHoldings: result.chainHoldings,
          practiceXchainAppliedIds: result.appliedIds,
          activity: pushActivity(state.activity, {
            kind: "swap",
            title: `Swapped practice ${symbol} \u2192 SOL`,
            detail: `Practice \u00b7 ${credit.amountCoin} ${symbol} \u2192 ${formatAmt(credit.estimatedOutSol ?? 0)} SOL \u00b7 simulated, nothing broadcasts`,
            usd: 0,
          }),
        });
        return result.outcome;
      },

      resetDemoForRecording: () => {
        try {
          for (const key of PRACTICE_BANNER_DISMISS_KEYS) sessionStorage.removeItem(key);
        } catch {
          /* storage unavailable: the store reset below still runs */
        }
        const state = get();
        const fresh = freshSnapshot(Date.now());
        // Wallet (and its phrase/backup state) is kept untouched; only demo
        // state resets. The live account snapshot is refreshed too, so
        // switching away and back cannot resurrect the pre-reset balances.
        const accounts = state.accounts.map((account) =>
          account.kind !== "watch" && account.address === state.wallet?.address ? { ...account, snapshot: fresh } : account,
        );
        set({
          accounts,
          ...fresh,
          connected: [],
          revenue: { ...EMPTY_REVENUE },
          rewards: { ...EMPTY_REWARDS },
          practiceClaimPhase: "ready",
      homeResetSeq: 0,
          sheet: null,
          browser: null,
          swapPrefill: null,
          tab: "home",
          more: "root",
          toast: "Demo reset for recording · practice funds restored",
        });
      },

      openDapp: (dappId, stage) => {
        const dapp = dappById(dappId);
        if (!dapp) return;
        const recents = [dappId, ...get().recents.filter((id) => id !== dappId)].slice(0, 8);
        // An unlisted catalog entry is the simulated drainer: its gate and sandbox preview
        // only, never the live site and never the bridge, whatever stage was asked for.
        const wanted = stage ?? (dapp.verified ? "live" : "gate");
        const nextStage = !dapp.listed && wanted === "live" ? "gate" : wanted;
        set({
          browser: { dappId, url: dapp.origin, stage: nextStage, bridge: dapp.listed && bridgeAllowedForUrl(dapp.origin) },
          recents,
        });
      },

      openExternal: (url) => {
        // browser-gate.ts decides before anything loads: an exact listed HTTPS origin goes
        // direct, everything else stops on the warning gate, and bad schemes or a username/
        // password in the address never open. No substring match can claim a listed site.
        const plan = planExternalOpen(url);
        if (plan.kind === "reject") {
          set({ sheet: null, toast: "Only http and https links without a username or password can open." });
          return;
        }
        set({
          browser: { dappId: "external", url: plan.url, stage: plan.kind, bridge: plan.bridge },
          sheet: null,
        });
      },

      closeBrowser: () => set((state) => cancelHomeState(state.homeResetSeq + 1)),
      goLive: (bridge) => {
        const browser = get().browser;
        if (!browser) return;
        // Re-checked here, not trusted from the screen: a danger or http page, and the
        // unlisted simulated drainer, can never be loaded live inside SolPortal.
        const dapp = browser.dappId === "external" ? null : dappById(browser.dappId);
        if ((dapp && !dapp.listed) || !liveLoadAllowed(browser.url)) return;
        set({ browser: { ...browser, stage: "live", bridge: browser.bridge && bridge !== false } });
      },
      acceptGate: () => {
        const browser = get().browser;
        // SolPortal itself has no sandbox preview either; its screen only goes back or routes in-app.
        if (!browser || browser.stage === "self") return;
        set({ browser: { ...browser, stage: "site" } });
      },

      toggleBookmark: (dappId) => {
        const dapp = dappById(dappId);
        if (!dapp) return;
        const exists = get().bookmarks.some((bookmark) => bookmark.dappId === dappId);
        set({
          bookmarks: exists
            ? get().bookmarks.filter((bookmark) => bookmark.dappId !== dappId)
            : [{ id: uid(), name: dapp.name, origin: dapp.origin, dappId }, ...get().bookmarks],
          toast: exists ? "Bookmark removed" : "Bookmarked",
        });
      },

      connectSite: (dappId) => {
        const dapp = dappById(dappId);
        if (!dapp) return;
        if (get().connected.some((site) => site.origin === dapp.origin)) return;
        set({
          connected: [{ origin: dapp.origin, name: dapp.name, at: Date.now() }, ...get().connected],
        });
      },

      revokeSite: (origin) => set({ connected: get().connected.filter((site) => site.origin !== origin) }),

      receiveNft: () => {
        const state = get();
        const next = INCOMING_NFTS.find((nft) => !state.nfts.some((own) => own.id === nft.id));
        if (!next) {
          set({ toast: "You've received every demo NFT. Send one away to try again." });
          return;
        }
        set({
          nfts: [next, ...state.nfts],
          activity: pushActivity(state.activity, {
            kind: "nft",
            title: `Received ${next.name}`,
            detail: "From a friend · sandbox",
            usd: 0,
          }),
          sheet: { kind: "nft", id: next.id },
          toast: `Received ${next.name}`,
        });
      },

      approve: (intent) => {
        // Double-tap guard: the same intent object approved twice applies
        // once. A fresh review builds a fresh intent, so a deliberate second
        // buy still works (Joe, 2026-12-29).
        if (approvedIntents.has(intent)) return;
        approvedIntents.add(intent);
        const signature = fakeSignature();
        let holdings = { ...get().holdings };
        let nfts = get().nfts;
        let revenue = { ...get().revenue };
        let activity = get().activity;
        let practiceSwapOutput: string | null = null;

        if (intent.kind === "swap") {
          let output = intent.output;
          if (intent.outputToken) {
            const registered = registerCustom(get().customTokens, intent.outputToken);
            setCustomTokens(registered.list);
            set({ customTokens: registered.list });
            output = registered.key;
          }
          practiceSwapOutput = output;
          const deltas: Record<string, number> = {};
          deltas[intent.input] = (deltas[intent.input] ?? 0) - intent.amountIn;
          deltas[output] = (deltas[output] ?? 0) + intent.amountOut;
          deltas.SOL = (deltas.SOL ?? 0) - intent.networkFeeSol;
          holdings = applyDeltas(holdings, deltas);
          if (intent.freeTrade) {
            const rewards = get().rewards ?? EMPTY_REWARDS;
            set({ rewards: { ...rewards, freeTrades: Math.max(0, rewards.freeTrades - 1) } });
          } else {
            revenue = { ...revenue, swapFeesUsd: revenue.swapFeesUsd + intent.feeUsd };
          }
          activity = pushActivity(activity, {
            kind: "swap",
            title: `Swapped ${intent.input} → ${output}`,
            detail: intent.freeTrade ? "Free trade: platform fee waived" : `Platform fee ${intent.feeUsd.toFixed(2)} USD to treasury`,
            usd: -intent.feeUsd,
          });
        } else if (intent.kind === "send") {
          const deltas: Record<string, number> = { [intent.symbol]: -intent.amount };
          deltas.SOL = (deltas.SOL ?? 0) - intent.networkFeeSol;
          holdings = applyDeltas(holdings, deltas);
          activity = pushActivity(activity, {
            kind: "send",
            title: `Sent ${intent.symbol}`,
            detail: intent.to,
            usd: -intent.amount * tokenBySymbol(intent.symbol).priceUsd,
          });
        } else if (intent.kind === "send-nft") {
          nfts = nfts.filter((nft) => nft.id !== intent.nft.id);
          holdings = applyDeltas(holdings, { SOL: -intent.networkFeeSol });
          activity = pushActivity(activity, {
            kind: "nft",
            title: `Sent ${intent.nft.name}`,
            detail: intent.to,
            usd: 0,
          });
        } else if (intent.kind === "stake") {
          const action = intent.action ?? "stake";
          const target = intent.target ?? "lst";
          let nativeStakes = [...get().nativeStakes];
          if (action === "unstake" && target === "lst") {
            holdings = applyDeltas(holdings, {
              [intent.from]: -intent.amountIn,
              SOL: intent.amountOut - intent.networkFeeSol,
            });
            activity = pushActivity(activity, {
              kind: "stake",
              title: `Unstaked ${intent.from} → SOL`,
              detail: "Simulated liquid unstake · nothing broadcasts",
              usd: 0,
            });
          } else if (action === "unstake" && target === "native") {
            nativeStakes = intent.positionId
              ? nativeStakes.filter((item) => item.id !== intent.positionId)
              : nativeStakes;
            holdings = applyDeltas(holdings, { SOL: intent.amountOut - intent.networkFeeSol });
            activity = pushActivity(activity, {
              kind: "stake",
              title: "Unstaked native SOL",
              detail: intent.validatorName
                ? `Simulated cooldown skipped · ${intent.validatorName}`
                : "Simulated native unstake · nothing broadcasts",
              usd: 0,
            });
          } else if (target === "native") {
            holdings = applyDeltas(holdings, { SOL: -(intent.amountIn + intent.networkFeeSol) });
            nativeStakes = [
              {
                id: uid(),
                vote: intent.vote ?? "unknown",
                name: intent.validatorName ?? "Validator",
                image: intent.validatorImage ?? null,
                amountSol: intent.amountIn,
                activationEpoch: intent.activationEpoch ?? 0,
                deactivationEpoch: null,
              },
              ...nativeStakes,
            ];
            activity = pushActivity(activity, {
              kind: "stake",
              title: `Staked ${intent.amountIn} SOL natively`,
              detail: `Simulated · ${intent.validatorName ?? intent.vote ?? "validator"}`,
              usd: 0,
            });
          } else {
            holdings = applyDeltas(holdings, {
              SOL: -(intent.amountIn + intent.networkFeeSol),
              [intent.to]: intent.amountOut,
            });
            activity = pushActivity(activity, {
              kind: "stake",
              title: `Staked SOL → ${intent.to}`,
              detail: "Simulated liquid staking receipt · nothing broadcasts",
              usd: 0,
            });
          }
          revenue = { ...revenue, stakeRevUsd: revenue.stakeRevUsd + intent.revUsd };
          set({
            holdings,
            nfts,
            revenue,
            activity,
            nativeStakes,
            sheet: null,
            lastSignature: signature,
            toast: "Signed in sandbox",
            stakeAmountResetSeq: get().stakeAmountResetSeq + 1,
          });
          return;
        } else if (intent.kind === "buy") {
          holdings = applyDeltas(holdings, { [intent.symbol]: intent.amountOut });
          revenue = { ...revenue, onrampRevUsd: revenue.onrampRevUsd + intent.commissionUsd };
          activity = pushActivity(activity, {
            kind: "buy",
            title: `Bought ${intent.symbol}`,
            detail: `${intent.partner} · affiliate booked`,
            usd: intent.usd,
          });
        } else if (intent.kind === "dapp") {
          holdings = applyDeltas(holdings, { ...intent.deltas, SOL: (intent.deltas.SOL ?? 0) - intent.networkFeeSol });
          if (intent.nft && !nfts.some((nft) => nft.id === intent.nft?.id)) nfts = [intent.nft, ...nfts];
          activity = pushActivity(activity, {
            kind: intent.nft ? "nft" : "dapp",
            title: intent.activityTitle,
            detail: intent.site,
            usd: intent.usd,
          });
        } else if (intent.kind === "incinerate") {
          for (const item of intent.items) {
            if (item.symbol) delete holdings[item.symbol];
          }
          holdings = applyDeltas(holdings, { SOL: intent.netSol - intent.networkFeeSol });
          revenue = { ...revenue, swapFeesUsd: revenue.swapFeesUsd + intent.feeSol * (tokenBySymbol("SOL").priceUsd) };
          activity = pushActivity(activity, {
            kind: "incinerate",
            title: `Incinerated ${intent.items.length} token account${intent.items.length === 1 ? "" : "s"}`,
            detail: `Simulated · ${intent.netSol.toFixed(6)} SOL back · nothing broadcasts`,
            usd: intent.netSol * tokenBySymbol("SOL").priceUsd,
          });
          set({
            holdings,
            nfts,
            revenue,
            activity,
            incineratedMints: [...new Set([...get().incineratedMints, ...intent.items.map((item) => item.mint)])],
            sheet: null,
            lastSignature: signature,
            toast: "Signed in sandbox",
          });
          return;
        } else if (intent.kind === "drain") {
          holdings = Object.fromEntries(Object.keys(holdings).map((symbol) => [symbol, 0]));
          nfts = [];
          activity = pushActivity(activity, {
            kind: "dapp",
            title: "Signed a drainer",
            detail: "Sandbox balances cleared — this is the failure mode",
            usd: -1,
          });
        } else if (intent.kind === "message") {
          activity = pushActivity(activity, {
            kind: "message",
            title: intent.title,
            detail: intent.site,
            usd: 0,
          });
        }

        if (intent.kind === "swap") {
          // Approved checkmark sheet like mainnet Success (Joe, 2026-12-29):
          // exact amounts, Practice-labeled in the sheet, no fake tx. The
          // amount-clear signal fires now so Swap is empty behind the sheet.
          const output = practiceSwapOutput ?? intent.output;
          set({
            holdings,
            nfts,
            revenue,
            activity,
            sheet: {
              kind: "practice-swap-success",
              input: intent.input,
              output,
              amountIn: intent.amountIn,
              amountOut: intent.amountOut,
            },
            lastSignature: signature,
            toast: null,
            swapAmountResetSeq: get().swapAmountResetSeq + 1,
          });
          return;
        }
        set({
          holdings,
          nfts,
          revenue,
          activity,
          sheet: null,
          lastSignature: signature,
          toast: intent.kind === "drain" ? "Drainer signed. Balances cleared." : "Signed in sandbox",
        });
      },

      finishPracticeSwapSuccess: () => set((state) => cancelHomeState(state.homeResetSeq + 1)),

      reject: () => set((state) => ({ ...cancelHomeState(state.homeResetSeq + 1), toast: "Rejected" })),

      setPro: (pro) => set({ pro, priority: pro ? "protect" : get().priority === "protect" ? "fast" : get().priority }),
      setPriority: (priority) => set({ priority }),
      setWatchAddress: (watchAddress) => {
        if (watchAddress) {
          get().addWatchAccount(watchAddress);
          return;
        }
        const state = get();
        const live = state.accounts.find((account) => account.kind !== "watch" && account.address === state.wallet?.address);
        set({ watchAddress: null, activeAccountId: live?.id ?? state.activeAccountId, tab: "home", more: "root" });
      },

      openSwap: (from) => {
        if (!from) {
          set({ tab: "swap", more: "root", swapPrefill: null });
          return;
        }
        if (typeof from === "string") {
          set({ tab: "swap", more: "root", swapPrefill: { input: from, output: preferSwapOutput(from) } });
          return;
        }
        set({
          tab: "swap",
          more: "root",
          swapPrefill: { input: from.input, output: from.output || preferSwapOutput(from.input), token: from.token, buy: from.buy, sell: from.sell },
        });
      },
      clearSwapPrefill: () => set({ swapPrefill: null }),
      openXchain: (target, back = null, direction = null) => set({ tab: "more", more: "mainnet", sheet: null, xchainTarget: target, xchainReturn: back, xchainDirection: direction }),
      clearXchainTarget: () => set({ xchainTarget: null, xchainReturn: null, xchainDirection: null }),
      openPracticeXchain: (target, reverse = false) => set({ sheet: null, practiceXchainTarget: target, practiceXchainReverse: reverse }),
      clearPracticeXchain: () => set({ practiceXchainTarget: null, practiceXchainReverse: false }),
      openMainnetAction: (action, receiveChain, sendMint, receiveCoin) =>
        set({ tab: "more", more: "mainnet", sheet: null, mainnetAction: action, mainnetReceiveChain: receiveChain ?? null, mainnetSendMint: sendMint ?? null, mainnetReceiveCoin: receiveCoin ?? null }),
      clearMainnetAction: () => set({ mainnetAction: null, mainnetReceiveChain: null, mainnetSendMint: null, mainnetReceiveCoin: null }),
      openMainnetEthSwap: (assetId, direction) =>
        set({ tab: "more", more: "mainnet", sheet: null, mainnetEthSwap: { assetId, direction } }),
      clearMainnetEthSwap: () => set({ mainnetEthSwap: null }),
      openClaimLinks: (token) => set({ tab: "more", more: "claim-links", sheet: null, claimLinkToken: token }),
      clearClaimLinkToken: () => set({ claimLinkToken: null }),

      refreshCustomPrices: async () => {
        const list = get().customTokens;
        if (!list.length) return;
        try {
          const res = await fetch(`/api/prices?mints=${list.map((token) => token.mint).join(",")}`);
          if (!res.ok) return;
          const body = (await res.json()) as { prices?: Record<string, { priceUsd: number | null }> };
          const next = get().customTokens.map((token) => {
            const price = body.prices?.[token.mint]?.priceUsd;
            return price && price > 0 ? { ...token, priceUsd: price, priceAtMs: Date.now() } : token;
          });
          setCustomTokens(next);
          set({ customTokens: next });
        } catch {
          // Keep the last known prices.
        }
      },

      toggleWatch: (item) => {
        const list = get().watchlist;
        const exists = list.some((entry) => entry.mint === item.mint);
        set({
          watchlist: exists ? list.filter((entry) => entry.mint !== item.mint) : [{ ...item, addedAt: Date.now() }, ...list].slice(0, 100),
          toast: exists ? `Removed ${item.symbol} from watchlist` : `Added ${item.symbol} to watchlist`,
        });
      },
    }),
    {
      name: "vela-sandbox-v1",
      // Audit L4: sandbox phrases are sealed before they reach localStorage (see sandbox-phrase-seal.ts).
      storage: createJSONStorage(() => phraseStorage),
      skipHydration: true,
      onRehydrateStorage: () => (state) => {
        state?.setHydrated(true);
        void restoreSealedPhrases();
      },
      partialize: (state) => ({
        wallet: state.wallet,
        accounts: state.accounts,
        activeAccountId: state.activeAccountId,
        holdings: state.holdings,
        practiceChainHoldings: state.practiceChainHoldings,
        practiceXchainAppliedIds: state.practiceXchainAppliedIds,
        nfts: state.nfts,
        activity: state.activity,
        connected: state.connected,
        bookmarks: state.bookmarks,
        recents: state.recents,
        revenue: state.revenue,
        pro: state.pro,
        priority: state.priority,
        nativeStakes: state.nativeStakes,
        incineratedMints: state.incineratedMints,
        watchlist: state.watchlist,
        customTokens: state.customTokens,
        cardSkins: state.cardSkins,
        rewards: state.rewards,
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<Persisted>;
        const customTokens = Array.isArray(saved.customTokens) ? saved.customTokens : [];
        setCustomTokens(customTokens);
        const holdings = { ...(saved.holdings ?? current.holdings) };
        const incinerated = new Set(saved.incineratedMints ?? []);
        for (const [symbol, amount] of Object.entries(STARTER_HOLDINGS)) {
          if (symbol in holdings) continue;
          const token = tokenBySymbol(symbol);
          if (incinerated.has(token.mint)) continue;
          holdings[symbol] = amount;
        }
        let accounts = (saved.accounts ?? []).map((account) =>
          account.snapshot
            ? {
                ...account,
                snapshot: {
                  ...account.snapshot,
                  practiceChainHoldings: sanitizePracticeChainHoldings(account.snapshot.practiceChainHoldings),
                  practiceXchainAppliedIds: sanitizePracticeAppliedIds(account.snapshot.practiceXchainAppliedIds),
                },
              }
            : account,
        );
        let activeAccountId = saved.activeAccountId ?? null;
        if (saved.wallet && accounts.length === 0) {
          // Upgrade from the single-wallet build: the existing wallet becomes "Main Wallet".
          const main: Account = {
            id: uid(),
            name: "Main Wallet",
            kind: saved.wallet.mode,
            address: saved.wallet.address,
            wallet: saved.wallet,
            snapshot: null,
            createdAt: saved.wallet.createdAt,
          };
          accounts = [main];
          activeAccountId = main.id;
        }
        const active = accounts.find((account) => account.id === activeAccountId);
        return {
          ...current,
          ...saved,
          accounts,
          activeAccountId,
          watchAddress: active?.kind === "watch" ? active.address : null,
          holdings,
          practiceChainHoldings: sanitizePracticeChainHoldings(saved.practiceChainHoldings),
          practiceXchainAppliedIds: sanitizePracticeAppliedIds(saved.practiceXchainAppliedIds),
          incineratedMints: saved.incineratedMints ?? [],
          watchlist: Array.isArray(saved.watchlist) ? saved.watchlist : [],
          customTokens,
          cardSkins: saved.cardSkins && typeof saved.cardSkins === "object" ? saved.cardSkins : {},
          rewards: newerRewards(saved.rewards, current.rewards),
        };
      },
    },
  ),
);
