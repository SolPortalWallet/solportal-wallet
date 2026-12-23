// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Which wallet a feature (Swap, Incinerator, in-app Browser, Buy) acts on.
 *
 * - No Mainnet Wallet on this device: everything stays in the sandbox / devnet, exactly as before.
 * - A Mainnet Wallet exists: features use it by default ("mainnet"), unless the user switched
 *   this device back to the sandbox with the network pill. The choice is a plain preference in
 *   localStorage; it never touches the vault.
 * - Mainnet but locked: the feature shows the inline password unlock (MainnetUnlock). The key
 *   only ever lives in mainnet.ts memory, never here.
 */
import { useCallback, useEffect, useState } from "react";
import type { Keypair } from "@solana/web3.js";
import type { MainnetWalletRef } from "@/lib/vela/mainnet";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
// Detection only (mini-app.ts imports nothing), so this can't cycle back through telegram/mode.ts.
import { openedInTelegram } from "@/lib/telegram/mini-app";

export type WalletNetwork = "mainnet" | "sandbox";
export type NetworkPreference = WalletNetwork | null;

/** Plain UI preference, safe to lose. Never the vault key. */
export const NETWORK_PREF_KEY = "solportal.network.pref.v1";
const PREF_EVENT = "solportal:network-pref";

/**
 * Pure rule: mainnet whenever a Mainnet Wallet exists, unless the user picked the sandbox.
 * Telegram has no Playground: with a Mainnet Wallet it is always mainnet, whatever preference the
 * web left on this device (the stored preference itself is never rewritten here, so the web still
 * finds its own pick). With no Mainnet Wallet this stays "sandbox" internally; the app gate
 * (appGate) is what keeps Telegram on wallet set up instead of ever showing that sandbox.
 */
export function resolveNetwork(input: { vaultExists: boolean; preference: NetworkPreference; telegram?: boolean }): WalletNetwork {
  if (!input.vaultExists) return "sandbox";
  if (input.telegram) return "mainnet";
  return input.preference === "sandbox" ? "sandbox" : "mainnet";
}

/**
 * Pure rule for the app gate: the tabbed app opens when there is anything to show, a Playground
 * (sandbox) wallet, a watched address, or a Mainnet Wallet. Only a device with none of them sees
 * onboarding, so a mainnet-only user never has to make a Playground wallet first.
 */
export function showWalletApp(input: { sandboxWallet: boolean; watching: boolean; mainnetVault: boolean }): boolean {
  return input.sandboxWallet || input.watching || input.mainnetVault;
}

export type AppGate = "app" | "telegram-setup" | "onboarding";

/**
 * Pure rule for the whole app gate. Telegram opens the tabbed app only for a real Mainnet Wallet:
 * a Playground wallet or a watched address left on this device by the web never opens it there,
 * and without a Mainnet Wallet Telegram gets its own TON-first set up (no Practice mode, no Watch).
 * Outside Telegram this is exactly showWalletApp, as before.
 */
export function appGate(input: { telegram: boolean; sandboxWallet: boolean; watching: boolean; mainnetVault: boolean }): AppGate {
  if (input.telegram) return input.mainnetVault ? "app" : "telegram-setup";
  return showWalletApp(input) ? "app" : "onboarding";
}

/**
 * Whether a Mainnet Wallet is on this device, for the gate. Until the lazy mainnet module has read
 * the vault list (`ready`), trust the synchronous localStorage hint so a mainnet-only user doesn't
 * see onboarding flash on every load; after that, the live list wins (removing the last wallet).
 */
export function mainnetVaultPresent(input: { ready: boolean; vault: boolean; hint: boolean }): boolean {
  return input.ready ? input.vault : input.hint;
}

/**
 * Pure rule: a sandbox-only screen has nothing to act on. True on the Playground side with no
 * Playground wallet and no watched address (a mainnet-only user who switched the pill).
 */
export function needsPlaygroundWallet(input: { network: WalletNetwork; sandboxWallet: boolean; watching: boolean }): boolean {
  return input.network === "sandbox" && !input.sandboxWallet && !input.watching;
}

export type HomeScreen = "ton" | "blank" | "watch" | "mainnet" | "playground-empty" | "sandbox";

/**
 * Pure rule for which Home renders. Telegram is TON or nothing: the TON Home once the Mainnet
 * Wallet's address is read, blank until then, so a watched address, a Playground wallet or a
 * stale sandbox preference can never put a Solana or demo Home inside Telegram. Outside Telegram
 * this is the order Home always had: watched address, Mainnet Wallet, blank while a Mainnet
 * Wallet on this device is still being read (`vaultHint`), the no-Playground-wallet prompt, then
 * the sandbox.
 */
export function homeScreen(input: {
  telegram: boolean;
  mainnetAddress: boolean;
  watching: boolean;
  network: WalletNetwork;
  ready: boolean;
  vaultHint: boolean;
  sandboxWallet: boolean;
}): HomeScreen {
  if (input.telegram) return input.mainnetAddress ? "ton" : "blank";
  if (input.watching) return "watch";
  if (input.network === "mainnet" && input.mainnetAddress) return "mainnet";
  if (!input.ready && input.vaultHint) return "blank";
  if (needsPlaygroundWallet({ network: input.network, sandboxWallet: input.sandboxWallet, watching: false })) return "playground-empty";
  return "sandbox";
}

/**
 * More pages that exist only in the Playground (Practice mode). Revenue
 * and Daily rewards were removed from Practice (2026-12-21).
 * Buy/Collectibles/dual routes are handled below.
 */
const PLAYGROUND_ONLY_ROUTES = new Set<string>([]);
/**
 * More pages with a Playground version and a Mainnet version (liquid
 * stake, real history, sites, security, Giveaway Links). Giveaway Links
 * mainnet version is status-gated server-side and flag-off by default;
 * the Practice version never seals or signs. Telegram refuses the route.
 */
const DUAL_ROUTES = new Set(["stake", "activity", "sites", "security", "giveaway-links"]);

/**
 * Pure rule: does this More page need a Playground wallet on this network? On Mainnet none do;
 * Stake, Activity, Connected sites and Security have Mainnet versions.
 * On the Playground side every sandbox page does. Buy and Collectibles have their own Mainnet versions.
 */
export function isPlaygroundOnlyRoute(route: string, network: WalletNetwork): boolean {
  if (network === "mainnet") return PLAYGROUND_ONLY_ROUTES.has(route);
  return route === "buy" || route === "collectibles" || PLAYGROUND_ONLY_ROUTES.has(route) || DUAL_ROUTES.has(route);
}

/** Pure rule: this More page shows its Mainnet version (needs the Mainnet side and a Mainnet Wallet). */
export function isMainnetRoute(route: string, network: WalletNetwork): boolean {
  return network === "mainnet" && DUAL_ROUTES.has(route);
}

export type PlaygroundGate = "open" | "create-playground" | "practice-mode";

/**
 * Pure rule for a More page before it renders:
 * - "open": render it (a Mainnet version, or the Practice page with a Practice wallet on that side);
 * - "create-playground": Playground-only and this device has no Playground wallet (offer to make one);
 * - "practice-mode": Playground-only, a Playground wallet exists but Mainnet is active (offer Practice mode).
 */
export function playgroundGate(route: string, input: { network: WalletNetwork; hasPlayground: boolean }): PlaygroundGate {
  if (!isPlaygroundOnlyRoute(route, input.network)) return "open";
  if (!input.hasPlayground) return "create-playground";
  return input.network === "mainnet" ? "practice-mode" : "open";
}

export type MoreRouteView = "mainnet" | PlaygroundGate;

/**
 * Pure rule for which version of a More page to render (MoreView uses this, not playgroundGate):
 * - "mainnet": the Mainnet version of Stake, Activity, Connected sites or Recovery & security;
 * - otherwise the playgroundGate result for the Playground version.
 *
 * A device with a Mainnet Wallet and NO Playground wallet always gets the Mainnet version of those
 * pages, even when the stored network preference says "sandbox". That preference is device-wide and
 * sticky (localStorage): the Practice link on the Mainnet Security and Stake pages, or a cancelled
 * "Create a Playground wallet", leaves it on, and the Playground version of the page then had
 * nothing to show but the "Playground only" prompt. With a Playground wallet on the device, Practice
 * mode still opens the Playground versions as before.
 */
export function moreRouteView(route: string, input: { network: WalletNetwork; hasPlayground: boolean; vaultExists: boolean }): MoreRouteView {
  // Giveaway Links is stricter than the other dual routes: its mainnet
  // version seals real SOL, so it opens only on the resolved mainnet
  // network. A sandbox device with a vault but no Playground wallet gets
  // the create-Playground prompt, never the mainnet sender behind a
  // Practice-labelled card (wrong-room guard, both directions).
  if (route === "giveaway-links") {
    if (input.network === "mainnet") return "mainnet";
    return playgroundGate(route, input);
  }
  if (input.vaultExists && DUAL_ROUTES.has(route) && (input.network === "mainnet" || !input.hasPlayground)) return "mainnet";
  return playgroundGate(route, input);
}

/**
 * Pure rule: the "Practice" link on a Mainnet page switches the device to the Playground. Only offer it
 * when there is a Playground wallet to land on; otherwise it led to a dead-end "Playground only" prompt.
 */
export function showPracticeLink(input: { hasPlayground: boolean }): boolean {
  return input.hasPlayground;
}

/**
 * Practice mode: on a device with a Mainnet Wallet the Playground is tucked away. The Mainnet /
 * Sandbox pill is hidden while Mainnet is active and only shows in Practice mode (Playground side),
 * so the user can get back. Practice mode is turned on from More › Settings & security.
 * A device with no Mainnet Wallet is all Playground, as before (no pill either).
 */
export function practiceModeOn(input: { vaultExists: boolean; network: WalletNetwork }): boolean {
  return input.vaultExists && input.network === "sandbox";
}

/** Pure rule: show the Mainnet / Sandbox pill only in Practice mode. */
export function showNetworkPill(input: { vaultExists: boolean; network: WalletNetwork }): boolean {
  return practiceModeOn(input);
}

export function parsePreference(raw: string | null): NetworkPreference {
  return raw === "mainnet" || raw === "sandbox" ? raw : null;
}

/**
 * One-time reset (Nov 2026): a "sandbox" pick left over from earlier testing kept Swap and the
 * Incinerator on the sandbox after the Mainnet Wallet existed. Drop that stale pick once per device;
 * a later pick of "sandbox" with the pill sticks as before.
 */
export const PREF_RESET_KEY = "solportal.network.pref.reset.v2";

/** Pure rule for the reset: returns the preference to keep, and whether the stored one is cleared. */
export function migratePreference(input: { preference: NetworkPreference; resetDone: boolean }): { preference: NetworkPreference; clear: boolean } {
  if (input.resetDone) return { preference: input.preference, clear: false };
  return input.preference === "sandbox" ? { preference: null, clear: true } : { preference: input.preference, clear: false };
}

function runPreferenceReset(): void {
  try {
    const done = localStorage.getItem(PREF_RESET_KEY) === "1";
    const next = migratePreference({ preference: parsePreference(localStorage.getItem(NETWORK_PREF_KEY)), resetDone: done });
    if (next.clear) localStorage.removeItem(NETWORK_PREF_KEY);
    if (!done) localStorage.setItem(PREF_RESET_KEY, "1");
  } catch {
    /* private mode: nothing to reset */
  }
}

export function readPreference(): NetworkPreference {
  try {
    return parsePreference(localStorage.getItem(NETWORK_PREF_KEY));
  } catch {
    return null;
  }
}

export function writePreference(pref: WalletNetwork): void {
  try {
    localStorage.setItem(NETWORK_PREF_KEY, pref);
  } catch {
    /* private mode: stays for this session only via the event below */
  }
  window.dispatchEvent(new Event(PREF_EVENT));
}

export type WalletNetworkState = {
  /** null until read on the client (SSR / first paint). */
  ready: boolean;
  network: WalletNetwork;
  /** The active Mainnet Wallet (address + kind), readable without unlocking. */
  vault: MainnetWalletRef | null;
  /** Name of the active Mainnet Wallet (several can live on one device). */
  mainnetName: string | null;
  /** How many Mainnet Wallets are on this device. */
  walletCount: number;
  /** The ACTIVE mainnet address, readable without unlocking (it is stored next to the ciphertext). */
  mainnetAddress: string | null;
  /** The unlocked key for `mainnetAddress`, or null while locked. Never persist or log it. */
  keypair: Keypair | null;
  unlocked: boolean;
  /** Practice mode (Playground side on a device with a Mainnet Wallet). */
  practice: boolean;
  /** Show the Mainnet / Sandbox pill (only in Practice mode). */
  showPill: boolean;
  setNetwork: (network: WalletNetwork) => void;
};

/**
 * Live view of the wallet network for a feature. Lazily imports mainnet.ts so pages that never
 * touch mainnet don't pull web3.js session code into their first paint.
 */
export function useWalletNetwork(): WalletNetworkState {
  const [vault, setVault] = useState<MainnetWalletRef | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [walletCount, setWalletCount] = useState(0);
  const [keypair, setKeypair] = useState<Keypair | null>(null);
  const [pref, setPref] = useState<NetworkPreference>(null);
  const [ready, setReady] = useState(false);
  const [telegram, setTelegram] = useState(false);

  useEffect(() => {
    // Read synchronously at the start of the effect, before the lazy mainnet module can resolve,
    // so the first render that knows about a vault already resolves Telegram to mainnet.
    setTelegram(openedInTelegram());
    let live = true;
    let off: (() => void) | undefined;
    const readPref = () => setPref(readPreference());
    runPreferenceReset();
    readPref();
    void loadMainnet().then((m) => {
      if (!live) return;
      const sync = () => {
        const active = m.readActiveWallet();
        const v = active ? { address: active.address, kind: active.kind } : null;
        setVault(v);
        setName(active?.name ?? null);
        setWalletCount(m.readWallets().length);
        const kp = m.getSession();
        setKeypair(kp && v && kp.publicKey.toBase58() === v.address ? kp : null);
      };
      sync();
      setReady(true);
      const unsub = m.onSessionChange(sync);
      const onStorage = () => {
        sync();
        readPref();
      };
      window.addEventListener("storage", onStorage);
      window.addEventListener(PREF_EVENT, readPref);
      off = () => {
        unsub();
        window.removeEventListener("storage", onStorage);
        window.removeEventListener(PREF_EVENT, readPref);
      };
    });
    return () => {
      live = false;
      off?.();
    };
  }, []);

  const setNetwork = useCallback((network: WalletNetwork) => {
    writePreference(network);
    setPref(network);
  }, []);

  // Telegram ignores the stored preference (see resolveNetwork) without ever overwriting it.
  const network = resolveNetwork({ vaultExists: Boolean(vault), preference: pref, telegram });
  return {
    ready,
    network,
    vault,
    mainnetName: vault ? name : null,
    walletCount,
    mainnetAddress: vault?.address ?? null,
    keypair: network === "mainnet" ? keypair : null,
    unlocked: network === "mainnet" && keypair !== null,
    practice: practiceModeOn({ vaultExists: Boolean(vault), network }),
    showPill: showNetworkPill({ vaultExists: Boolean(vault), network }),
    setNetwork,
  };
}
