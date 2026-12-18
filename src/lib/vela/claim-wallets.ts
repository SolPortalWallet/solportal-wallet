// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * /claim: "where should the claimed funds go?" helpers.
 *
 * The receiver can pick SolPortal, Phantom or Solflare. We find installed wallets through the
 * Wallet Standard and ask them ONLY for their public address (standard:connect). Nothing here ever
 * asks a wallet to sign: the claim is signed in memory by the link's one-time key (claim-client.ts),
 * and the wallet is just the destination.
 *
 * When Phantom or Solflare isn't installed, the only outside link is the official download page.
 * There is deliberately NO wallet "browse" deep link (audit A-M2, 2026-12-16): it URL-encoded the
 * whole claim URL, bearer secret included, into a third-party URL path, and encoding is not
 * encryption — an unintercepted link could land in third-party logs. The secret never rides in
 * any third-party URL path or query; on a phone the receiver pastes their wallet address instead.
 */
import { getWallets } from "@wallet-standard/app";
import type { Wallet } from "@wallet-standard/base";
import type { StandardConnectFeature, StandardDisconnectFeature } from "@wallet-standard/features";

export type ClaimWalletName = "SolPortal" | "Phantom" | "Solflare";
export const CLAIM_WALLET_NAMES: readonly ClaimWalletName[] = ["SolPortal", "Phantom", "Solflare"];

const CONNECT = "standard:connect";
const DISCONNECT = "standard:disconnect";

/** Official download pages (desktop, wallet not installed). */
export const WALLET_DOWNLOAD_URLS: Record<"Phantom" | "Solflare", string> = {
  Phantom: "https://phantom.com/download",
  Solflare: "https://solflare.com/download",
};

type WalletLike = Pick<Wallet, "name" | "chains" | "features">;

/**
 * Is `w` the wallet called `name`, usable as a claim destination? Needs standard:connect and a Solana
 * chain. Signing features are NOT required (we never sign with it). For "SolPortal" only the browser
 * extension counts (it advertises solana:devnet); SolPortal's own in-app dApp provider
 * (mainnet-only) is skipped, since the in-app wallet is read directly instead.
 */
export function matchesClaimWallet(w: WalletLike, name: ClaimWalletName): boolean {
  const n = w.name.trim().toLowerCase();
  if (n !== name.toLowerCase()) return false;
  if (!(w.features as Record<string, unknown>)[CONNECT]) return false;
  if (!w.chains.some((c) => c.startsWith("solana:"))) return false;
  if (name === "SolPortal" && !w.chains.includes("solana:devnet")) return false;
  return true;
}

/** Picks the installed wallet called `name` from a Wallet Standard list (first match wins). */
export function findClaimWallet<T extends WalletLike>(wallets: readonly T[], name: ClaimWalletName): T | null {
  return wallets.find((w) => matchesClaimWallet(w, name)) ?? null;
}

export type ClaimWallets = Record<ClaimWalletName, Wallet | null>;

export function pickClaimWallets(wallets: readonly Wallet[]): ClaimWallets {
  return {
    SolPortal: findClaimWallet(wallets, "SolPortal"),
    Phantom: findClaimWallet(wallets, "Phantom"),
    Solflare: findClaimWallet(wallets, "Solflare"),
  };
}

/** Installed SolPortal / Phantom / Solflare; `onChange` fires as wallets register or unregister. */
export function watchClaimWallets(onChange: (w: ClaimWallets) => void): () => void {
  const api = getWallets();
  const emit = () => onChange(pickClaimWallets(api.get()));
  emit();
  const offRegister = api.on("register", emit);
  const offUnregister = api.on("unregister", emit);
  return () => {
    offRegister();
    offUnregister();
  };
}

/**
 * Asks the wallet to connect and returns its Solana address. Calls standard:connect and nothing
 * else: no signTransaction, signMessage or signAndSend, ever.
 */
export async function connectForAddress(wallet: Wallet): Promise<string> {
  const feature = (wallet.features as Partial<StandardConnectFeature>)[CONNECT];
  if (!feature) throw new Error(`${wallet.name} can't connect here.`);
  const { accounts } = await feature.connect();
  const account = accounts.find((a) => a.chains.some((c) => c.startsWith("solana:"))) ?? accounts[0] ?? wallet.accounts[0];
  if (!account?.address) throw new Error(`${wallet.name} didn't share an address.`);
  return account.address;
}

/** Best-effort disconnect when the user taps Change (some wallets don't support it). */
export async function disconnectQuietly(wallet: Wallet | null | undefined): Promise<void> {
  try {
    await (wallet?.features as Partial<StandardDisconnectFeature> | undefined)?.[DISCONNECT]?.disconnect();
  } catch {
    /* forgetting the address is enough */
  }
}

/** First 4 … last 4. */
export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}

/** Shown after connecting an outside wallet to a devnet link. */
export function devnetWalletHint(wallet: string): string {
  if (wallet === "Phantom") return "These funds are on Solana devnet (test SOL). To see them in Phantom, turn on Testnet mode in its Developer settings and pick Solana Devnet.";
  if (wallet === "Solflare") return "These funds are on Solana devnet (test SOL). To see them in Solflare, switch its network to Devnet in Settings.";
  return `These funds are on Solana devnet (test SOL). Set ${wallet} to devnet to see them.`;
}
