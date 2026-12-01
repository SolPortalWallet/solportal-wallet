/**
 * Which wallet a feature (Swap, Incinerator, in-app Browser, Buy) acts on.
 *
 * - No Mainnet Wallet on this device: everything stays in the sandbox / devnet, exactly as before.
 * - A Mainnet Wallet exists: features use it by default ("mainnet"), unless the user switched
 *   this device back to the sandbox with the network pill. The choice is a plain preference in
 *   localStorage; it never touches the vault.
 * - Mainnet but locked: the feature shows the inline password unlock (MainnetUnlock). The key
 *   only ever lives in mainnet.ts memory, never here.
 *
 * SANDBOX_UI_ENABLED hides the Playground / Devnet switch and entry points in the web app
 * without deleting that code. When it is false, every user is on mainnet (a saved sandbox
 * preference is ignored). Flip it to true to bring the switch back.
 */
import { useCallback, useEffect, useState } from "react";
import type { Keypair } from "@solana/web3.js";
import type { MainnetWalletRef } from "@/lib/vela/mainnet";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";

export type WalletNetwork = "mainnet" | "sandbox";
export type NetworkPreference = WalletNetwork | null;

/** Web-app Playground / Devnet UI. False = mainnet only; the hidden code stays in the repo. */
export const SANDBOX_UI_ENABLED = false;

/** Plain UI preference, safe to lose. Never the vault key. */
export const NETWORK_PREF_KEY = "solportal.network.pref.v1";
const PREF_EVENT = "solportal:network-pref";

/** Pure rule: mainnet whenever a Mainnet Wallet exists, unless the user picked the sandbox. */
export function resolveNetwork(input: { vaultExists: boolean; preference: NetworkPreference; sandboxUiEnabled?: boolean }): WalletNetwork {
  if (!(input.sandboxUiEnabled ?? SANDBOX_UI_ENABLED)) return "mainnet";
  if (!input.vaultExists) return "sandbox";
  return input.preference === "sandbox" ? "sandbox" : "mainnet";
}

/** Network pill and other Playground / Devnet entry points in the web app. */
export function showNetworkSwitch(sandboxUiEnabled: boolean = SANDBOX_UI_ENABLED): boolean {
  return sandboxUiEnabled;
}

/**
 * Pure rule for the app gate: the tabbed app opens when there is anything to show, a Playground
 * (sandbox) wallet, a watched address, or a Mainnet Wallet. Only a device with none of them sees
 * onboarding, so a mainnet-only user never has to make a Playground wallet first.
 */
export function showWalletApp(input: { sandboxWallet: boolean; watching: boolean; mainnetVault: boolean; sandboxUiEnabled?: boolean }): boolean {
  if (!(input.sandboxUiEnabled ?? SANDBOX_UI_ENABLED)) return input.watching || input.mainnetVault;
  return input.sandboxWallet || input.watching || input.mainnetVault;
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

  useEffect(() => {
    let live = true;
    let off: (() => void) | undefined;
    const readPref = () => setPref(readPreference());
    runPreferenceReset();
    readPref();
    // Route a leftover sandbox pick to mainnet while the Playground UI is hidden.
    if (!SANDBOX_UI_ENABLED && readPreference() === "sandbox") {
      writePreference("mainnet");
      readPref();
    }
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

  const network = resolveNetwork({ vaultExists: Boolean(vault), preference: pref });
  return {
    ready,
    network,
    vault,
    mainnetName: vault ? name : null,
    walletCount,
    mainnetAddress: vault?.address ?? null,
    keypair: network === "mainnet" ? keypair : null,
    unlocked: network === "mainnet" && keypair !== null,
    setNetwork,
  };
}
