// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Outside Solana wallets through the Wallet Standard (Phantom, Solflare, Backpack and any other
 * wallet that registers itself). Browser only. SolPortal never sees a key: it asks the wallet to
 * connect (public key only) and to sign transactions it has already checked.
 */
import { getWallets } from "@wallet-standard/app";
import { assertExternalTerms } from "@/lib/vela/terms-ack";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { StandardConnectFeature, StandardDisconnectFeature } from "@wallet-standard/features";
import type {
  SolanaSignAndSendTransactionFeature,
  SolanaSignTransactionFeature,
} from "@solana/wallet-standard-features";

export const SOLANA_MAINNET_CHAIN = "solana:mainnet";
const CONNECT = "standard:connect";
const DISCONNECT = "standard:disconnect";
const SIGN_TX = "solana:signTransaction";
const SIGN_AND_SEND = "solana:signAndSendTransaction";

/** Shown first, in this order, when detected. Everything else follows by name. */
const PREFERRED = ["Phantom", "Solflare", "Backpack"];

/**
 * What the connected wallet can do. signTransaction is preferred (SolPortal checks the signed
 * bytes and lands them itself); signAndSend is the fallback for wallets that only send.
 */
export type ExternalSigner = {
  signTransaction?: (unsigned: Uint8Array) => Promise<Uint8Array>;
  signAndSend?: (unsigned: Uint8Array) => Promise<Uint8Array>;
};

export type DetectedWallet = { name: string; icon: string; wallet: Wallet };

/**
 * Can this wallet connect and sign a mainnet Solana transaction? SolPortal's own in-app provider (mainnet-only
 * chains) is skipped; the SolPortal browser extension (which also advertises solana:devnet) is allowed.
 */
export function isUsableWallet(w: Pick<Wallet, "name" | "chains" | "features">): boolean {
  if (/^solportal$/i.test(w.name.trim()) && !w.chains.includes("solana:devnet")) return false;
  const features = w.features as Record<string, unknown>;
  if (!features[CONNECT]) return false;
  if (!features[SIGN_TX] && !features[SIGN_AND_SEND]) return false;
  return w.chains.some((c) => c === SOLANA_MAINNET_CHAIN || c === "solana:mainnet-beta");
}

export function sortWallets<T extends { name: string }>(list: T[]): T[] {
  const rank = (n: string) => {
    const i = PREFERRED.findIndex((p) => n.toLowerCase().startsWith(p.toLowerCase()));
    return i < 0 ? PREFERRED.length : i;
  };
  return [...list].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

/** Current usable wallets; `onChange` fires when a wallet registers or unregisters. */
export function watchWallets(onChange: (wallets: DetectedWallet[]) => void): () => void {
  const api = getWallets();
  const emit = () => {
    const seen = new Set<string>();
    const list: DetectedWallet[] = [];
    for (const w of api.get()) {
      if (!isUsableWallet(w) || seen.has(w.name)) continue;
      seen.add(w.name);
      list.push({ name: w.name, icon: w.icon, wallet: w });
    }
    onChange(sortWallets(list));
  };
  emit();
  const offRegister = api.on("register", emit);
  const offUnregister = api.on("unregister", emit);
  return () => {
    offRegister();
    offUnregister();
  };
}

export type ConnectedWallet = {
  name: string;
  icon: string;
  address: string;
  account: WalletAccount;
  wallet: Wallet;
};

/**
 * Asks the wallet to connect. Returns its first Solana account (public key only).
 * Current Terms first, in code: an old, missing or corrupt ack refuses before the
 * wallet is even asked, whatever a screen showed or a ?connect= link wanted.
 */
export async function connectWallet(w: DetectedWallet): Promise<ConnectedWallet> {
  assertExternalTerms();
  const feature = (w.wallet.features as Partial<StandardConnectFeature>)[CONNECT];
  if (!feature) throw new Error(`${w.name} can't connect here.`);
  const { accounts } = await feature.connect();
  const account =
    accounts.find((a) => a.chains.some((c) => c.startsWith("solana:"))) ??
    accounts[0] ??
    w.wallet.accounts[0];
  if (!account) throw new Error(`${w.name} didn't share an account.`);
  return { name: w.name, icon: w.icon, address: account.address, account, wallet: w.wallet };
}

export async function disconnectWallet(c: ConnectedWallet): Promise<void> {
  try {
    await (c.wallet.features as Partial<StandardDisconnectFeature>)[DISCONNECT]?.disconnect();
  } catch {
    /* some wallets don't support disconnect; forgetting the account is enough */
  }
}

/**
 * Signing for the Incinerator. Prefers signTransaction (SolPortal checks and sends the bytes).
 * Every signature re-checks the current Terms, so an ack that went stale after connect
 * (or a signer built before it) still cannot sign. Disconnect stays free.
 */
export function walletSigner(c: ConnectedWallet): ExternalSigner {
  const features = c.wallet.features as Partial<
    SolanaSignTransactionFeature & SolanaSignAndSendTransactionFeature
  >;
  const sign = features[SIGN_TX];
  const signAndSend = features[SIGN_AND_SEND];
  const legacyOk = (versions: readonly unknown[] | undefined) =>
    !versions || versions.includes("legacy");
  const signer: ExternalSigner = {};
  if (sign && legacyOk(sign.supportedTransactionVersions)) {
    signer.signTransaction = async (unsigned) => {
      assertExternalTerms();
      const [out] = await sign.signTransaction({
        account: c.account,
        transaction: unsigned,
        chain: SOLANA_MAINNET_CHAIN,
      });
      if (!out?.signedTransaction)
        throw new Error(`${c.name} didn't return a signed transaction. Nothing was sent.`);
      return out.signedTransaction;
    };
  } else if (signAndSend && legacyOk(signAndSend.supportedTransactionVersions)) {
    signer.signAndSend = async (unsigned) => {
      assertExternalTerms();
      const [out] = await signAndSend.signAndSendTransaction({
        account: c.account,
        transaction: unsigned,
        chain: SOLANA_MAINNET_CHAIN,
        options: { preflightCommitment: "confirmed" },
      });
      if (!out?.signature) throw new Error(`${c.name} didn't return a signature.`);
      return out.signature;
    };
  }
  return signer;
}
