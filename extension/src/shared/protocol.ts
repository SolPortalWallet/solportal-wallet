// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Messages between inpage <-> content <-> service worker <-> extension pages. */
import { isSignInInput, type SignInInput } from "./sign-in.ts";
export type { SignInInput };

export { DEVNET_RPC, MAINNET_RPC } from "./networks.ts";
export const DEVNET_CHAIN = "solana:devnet" as const;
export const MAINNET_CHAIN = "solana:mainnet" as const;
export const FAUCET_URL = "https://faucet.solana.com";
export const AUTO_LOCK_MINUTES = 15;

/** Tags on window.postMessage between the MAIN-world inpage script and the content script. */
export const INPAGE_TAG = "solportal:inpage";
export const CONTENT_TAG = "solportal:content";

export const DAPP_METHODS = [
  "standard:connect",
  "standard:disconnect",
  "solana:signMessage",
  "solana:signTransaction",
  "solana:signAllTransactions",
  "solana:signAndSendTransaction",
  "solana:signIn",
] as const;
export type DappMethod = (typeof DAPP_METHODS)[number];

/** EIP-1193 / Phantom-style codes so dApps show the right message. */
export const ERR = {
  USER_REJECTED: { code: 4001, message: "User rejected the request." },
  UNAUTHORIZED: { code: 4100, message: "The requested method and/or account has not been authorized by the user." },
  UNSUPPORTED_CHAIN: {
    code: 4901,
    message: "SolPortal supports solana:mainnet and solana:devnet only.",
  },
  INVALID: { code: -32602, message: "Invalid request." },
  INTERNAL: { code: -32603, message: "Internal error." },
} as const;

export type WalletError = { code: number; message: string };

/** Serializable params (Uint8Array -> base64) as they cross the content script. */
export type DappParams =
  | { method: "standard:connect"; silent?: boolean }
  | { method: "standard:disconnect" }
  | { method: "solana:signMessage"; message: string; chain?: string }
  | {
      method: "solana:signTransaction" | "solana:signAllTransactions";
      transactions: string[];
      chain?: string;
    }
  | { method: "solana:signIn"; input: SignInInput }
  | {
      method: "solana:signAndSendTransaction";
      transaction: string;
      chain?: string;
      options?: { skipPreflight?: boolean; maxRetries?: number; preflightCommitment?: string; minContextSlot?: number };
    };

export type InpageRequest = { tag: typeof INPAGE_TAG; id: string; params: DappParams };
export type ContentResponse = {
  tag: typeof CONTENT_TAG;
  id: string;
  ok: boolean;
  result?: unknown;
  error?: WalletError;
};

/** Content script -> service worker */
export type DappRequestMsg = { type: "dapp:request"; id: string; params: DappParams };
/** Service worker -> content script (tabs.sendMessage) */
export type DappResultMsg = { type: "dapp:result"; id: string; ok: boolean; result?: unknown; error?: WalletError };

export type SignAndSendOptions = Extract<DappParams, { method: "solana:signAndSendTransaction" }>["options"];

/**
 * Audit hardening (2026-12-12): a dApp does not get to turn off RPC preflight.
 * SolPortal has already simulated the exact transaction for approval; preflight is
 * the independent last check before broadcast. Other caller options are bounded
 * because protocol input crosses an untrusted page boundary.
 */
export function forcedSendOptions(options: SignAndSendOptions) {
  const retries = options?.maxRetries;
  const slot = options?.minContextSlot;
  return {
    skipPreflight: false,
    maxRetries: Number.isSafeInteger(retries) ? Math.min(5, Math.max(0, retries as number)) : undefined,
    preflightCommitment: "confirmed" as const,
    minContextSlot: Number.isSafeInteger(slot) && (slot as number) >= 0 ? slot : undefined,
  };
}

/** Chains SolPortal knows (whether a request may run also depends on the selected network: see checkChain). */
export function isKnownChain(chain: string | undefined): boolean {
  return chain === undefined || chain === DEVNET_CHAIN || chain === MAINNET_CHAIN;
}

export function isDappParams(value: unknown): value is DappParams {
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, unknown>;
  if (!DAPP_METHODS.includes(p.method as DappMethod)) return false;
  if (p.chain !== undefined && typeof p.chain !== "string") return false;
  switch (p.method) {
    case "solana:signMessage":
      return typeof p.message === "string" && p.message.length < 1_000_000;
    case "solana:signTransaction":
    case "solana:signAllTransactions":
      return (
        Array.isArray(p.transactions) &&
        p.transactions.length > 0 &&
        p.transactions.length <= 50 &&
        p.transactions.every((t) => typeof t === "string" && t.length < 10_000)
      );
    case "solana:signAndSendTransaction":
      return typeof p.transaction === "string" && p.transaction.length < 10_000;
    case "solana:signIn":
      return isSignInInput(p.input);
    default:
      return true;
  }
}

export function isInpageRequest(value: unknown): value is InpageRequest {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v.tag === INPAGE_TAG && typeof v.id === "string" && v.id.length <= 64 && isDappParams(v.params);
}
