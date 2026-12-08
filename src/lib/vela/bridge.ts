// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * In-app browser <-> page bridge (postMessage). The iframe never gets keys: it posts a request,
 * the host shows an approval sheet, signs in memory and posts back only the result.
 *
 * A page joins by including SolPortal's inpage bridge (PROVIDER_BRIDGE_EXAMPLE in provider.ts,
 * or /bridge-test.html). Browsers don't let a web app inject scripts into another site's iframe,
 * so a third-party dApp that doesn't include it can't see this wallet; it keeps "Open in Safari".
 *
 * Chain advertisement: mainnet only when the Mainnet Wallet is the active network. The sandbox
 * advertises nothing (the live browser never signed anything in the sandbox, and still doesn't).
 */
import type { WalletNetwork } from "@/lib/vela/network";

export const BRIDGE_METHODS = [
  "standard:connect",
  "standard:disconnect",
  "solana:signMessage",
  "solana:signTransaction",
  "solana:signAllTransactions",
  "solana:signAndSendTransaction",
] as const;
export type BridgeMethod = (typeof BRIDGE_METHODS)[number];

export const MAINNET_CHAIN = "solana:mainnet";

export const ERR_REJECTED = { code: 4001, message: "User rejected the request." } as const;
export const ERR_UNAUTHORIZED = { code: 4100, message: "Connect first: the user hasn't approved this site." } as const;
export const ERR_CHAIN = { code: 4901, message: "SolPortal's in-app browser signs on solana:mainnet only." } as const;
export const ERR_INVALID = { code: -32602, message: "Invalid request." } as const;
export const ERR_UNAVAILABLE = { code: 4900, message: "No Mainnet Wallet is active in SolPortal." } as const;
export const ERR_BUSY = { code: -32002, message: "Another request is waiting for the user." } as const;

export type BridgeError = { code: number; message: string };

export type BridgeRequest = {
  source: "vela-inpage";
  id: string;
  method: BridgeMethod;
  /** signMessage: { message: base64 }; signTransaction(s): { transactions: base64[] }; signAndSend: { transaction: base64 }. */
  payload: { message?: string; transactions?: string[]; transaction?: string; chain?: string } | undefined;
};

export type HostMessage =
  | { source: "vela-host"; type: "wallet"; chains: string[]; name: "SolPortal"; accounts: string[] }
  | { source: "vela-host"; id: string; ok: true; result: unknown }
  | { source: "vela-host"; id: string; ok: false; error: BridgeError };

export function advertisedChains(network: WalletNetwork): string[] {
  return network === "mainnet" ? [MAINNET_CHAIN] : [];
}

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Validates what an iframe posted. Anything else is ignored (returns null). */
export function parseBridgeRequest(data: unknown): BridgeRequest | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.source !== "vela-inpage" || typeof d.id !== "string" || !d.id || d.id.length > 64) return null;
  if (!BRIDGE_METHODS.includes(d.method as BridgeMethod)) return null;
  const p = (d.payload ?? undefined) as Record<string, unknown> | undefined;
  if (p !== undefined && (typeof p !== "object" || p === null)) return null;
  if (p?.chain !== undefined && typeof p.chain !== "string") return null;
  switch (d.method) {
    case "solana:signMessage":
      if (typeof p?.message !== "string" || p.message.length > 20_000 || !B64.test(p.message)) return null;
      break;
    case "solana:signTransaction":
    case "solana:signAllTransactions":
      if (!Array.isArray(p?.transactions) || !p.transactions.length || p.transactions.length > 20) return null;
      if (!p.transactions.every((t) => typeof t === "string" && t.length < 4_000 && B64.test(t))) return null;
      break;
    case "solana:signAndSendTransaction":
      if (typeof p?.transaction !== "string" || p.transaction.length >= 4_000 || !B64.test(p.transaction)) return null;
      break;
  }
  return { source: "vela-inpage", id: d.id, method: d.method as BridgeMethod, payload: p as BridgeRequest["payload"] };
}

/** null when the request may go on; else the error to post back. */
export function checkBridgeChain(chain: string | undefined, network: WalletNetwork): BridgeError | null {
  if (network !== "mainnet") return ERR_UNAVAILABLE;
  if (chain === undefined || chain === MAINNET_CHAIN) return null;
  return ERR_CHAIN;
}

export function rejectMessage(id: string, error: BridgeError = ERR_REJECTED): HostMessage {
  return { source: "vela-host", id, ok: false, error };
}

export function okMessage(id: string, result: unknown): HostMessage {
  return { source: "vela-host", id, ok: true, result };
}

/** Text shown for a message to sign: UTF-8 when printable, else hex. */
export function messagePreview(bytes: Uint8Array): { text: string; utf8: boolean } {
  let text = "";
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = "";
  }
  // eslint-disable-next-line no-control-regex
  if (text && !/[\u0000-\u0008\u000e-\u001f\u007f]/.test(text)) return { text, utf8: true };
  return { text: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""), utf8: false };
}

export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}
