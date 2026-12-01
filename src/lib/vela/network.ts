/**
 * Which wallet a feature (Swap, Incinerator, in-app Browser, Buy) acts on.
 *
 * Regular users always stay on mainnet. A leftover sandbox / devnet preference is migrated
 * to mainnet unless hidden developer mode is on (`?dev=1` or a long-press on the version label).
 * In developer mode the old rules apply: no Mainnet Wallet means sandbox, and the network pill
 * can switch this device back to the Playground. The preference never touches the vault.
 * Mainnet but locked: the feature shows the inline password unlock (MainnetUnlock). The key
 * only ever lives in mainnet.ts memory, never here.
 */
import { useCallback, useEffect, useState } from "react";
import type { Keypair } from "@solana/web3.js";
import type { MainnetWalletRef } from "@/lib/vela/mainnet";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { ensureDeveloperModeSynced, readDeveloperMode } from "@/lib/vela/developer";

export type WalletNetwork = "mainnet" | "sandbox";
export type NetworkPreference = WalletNetwork | null;

/** Plain UI preference, safe to lose. Never the vault key. */
export const NETWORK_PREF_KEY = "solportal.network.pref.v1";
const PREF_EVENT = "solportal:network-pref";

/**
 * Pure rule: regular users are always on mainnet. Sandbox is only used in developer mode
 * (no Mainnet Wallet, or an explicit sandbox preference).
 */
export function resolveNetwork(input: { vaultExists: boolean; preference: NetworkPreference; developerMode?: boolean }): WalletNetwork {
  if (input.developerMode) {
    if (!input.vaultExists) return "sandbox";
    return input.preference === "sandbox" ? "sandbox" : "mainnet";
  }
  return "mainnet";
}

/**
 * Pure rule for the app gate: the tabbed app opens when there is a watched address or a Mainnet
 * Wallet. A leftover Playground wallet only opens the tabs in developer mode, so regular users
 * with only a sandbox wallet still see mainnet onboarding.
 */
export function showWalletApp(input: { sandboxWallet: boolean; watching: boolean; mainnetVault: boolean; developerMode?: boolean }): boolean {
  if (input.watching || input.mainnetVault) return true;
  return Boolean(input.developerMode && input.sandboxWallet);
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

/** More pages that only act on the Playground wallet (simulated stake, demo NFTs, sandbox history). */
const PLAYGROUND_ONLY_ROUTES = new Set(["stake", "activity", "sites", "security", "rewards", "revenue"]);

/**
 * Pure rule: does this More page need a Playground wallet? Buy is Playground-only off Mainnet
 * (on Mainnet it shows its own "coming soon").
 */
export function isPlaygroundOnlyRoute(route: string, network: WalletNetwork): boolean {
  // Buy and Collectibles have their own Mainnet versions.
  if (route === "buy" || route === "collectibles") return network !== "mainnet";
  return PLAYGROUND_ONLY_ROUTES.has(route);
}

export function parsePreference(raw: string | null): NetworkPreference {
  return raw === "mainnet" || raw === "sandbox" ? raw : null;
}

/**
 * Regular users never keep a sandbox / devnet preference: it is cleared whenever we see one,
 * unless hidden developer mode is on (then a sandbox pick with the pill sticks).
 */
export const PREF_RESET_KEY = "solportal.network.pref.reset.v2";

/** Pure rule for the reset: returns the preference to keep, and whether the stored one is cleared. */
export function migratePreference(input: { preference: NetworkPreference; resetDone: boolean; developerMode?: boolean }): { preference: NetworkPreference; clear: boolean } {
  if (input.developerMode) return { preference: input.preference, clear: false };
  if (input.preference === "sandbox") return { preference: null, clear: true };
  return { preference: input.preference, clear: false };
}

function runPreferenceReset(): void {
  try {
    const done = localStorage.getItem(PREF_RESET_KEY) === "1";
    const next = migratePreference({
      preference: parsePreference(localStorage.getItem(NETWORK_PREF_KEY)),
      resetDone: done,
      developerMode: readDeveloperMode(),
    });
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
  /** Hidden developer mode: sandbox / devnet UI and preferences are available. */
  developerMode: boolean;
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

  const [developerMode, setDeveloperMode] = useState(false);

  useEffect(() => {
    let live = true;
    let off: (() => void) | undefined;
    const readPref = () => setPref(readPreference());
    const syncDev = () => {
      setDeveloperMode(ensureDeveloperModeSynced());
      runPreferenceReset();
      readPref();
    };
    syncDev();
    window.addEventListener("solportal:developer-mode", syncDev);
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
      window.removeEventListener("solportal:developer-mode", syncDev);
    };
  }, []);

  const setNetwork = useCallback((network: WalletNetwork) => {
    if (network === "sandbox" && !readDeveloperMode()) return;
    writePreference(network);
    setPref(network);
  }, []);

  const network = resolveNetwork({ vaultExists: Boolean(vault), preference: pref, developerMode });
  return {
    ready,
    network,
    vault,
    mainnetName: vault ? name : null,
    walletCount,
    mainnetAddress: vault?.address ?? null,
    keypair: network === "mainnet" ? keypair : null,
    unlocked: network === "mainnet" && keypair !== null,
    developerMode,
    setNetwork,
  };
}
