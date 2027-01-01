// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * MAIN-world script: registers SolPortal with the Wallet Standard. It does not touch
 * window.solana / window.phantom, so it coexists with Phantom and other wallets.
 * Advertises solana:mainnet and solana:devnet; the service worker only accepts the
 * chain that matches the network selected in the extension (else error 4901).
 */
import { registerWallet } from "@wallet-standard/wallet";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import {
  StandardConnect,
  StandardDisconnect,
  StandardEvents,
  type StandardConnectFeature,
  type StandardDisconnectFeature,
  type StandardEventsFeature,
  type StandardEventsListeners,
  type StandardEventsNames,
} from "@wallet-standard/features";
import {
  SolanaSignAndSendTransaction,
  SolanaSignIn,
  SolanaSignMessage,
  SolanaSignTransaction,
  type SolanaSignAndSendTransactionFeature,
  type SolanaSignAndSendTransactionInput,
  type SolanaSignAndSendTransactionOutput,
  type SolanaSignInFeature,
  type SolanaSignInInput,
  type SolanaSignInOutput,
  type SolanaSignMessageFeature,
  type SolanaSignMessageInput,
  type SolanaSignMessageOutput,
  type SolanaSignTransactionFeature,
  type SolanaSignTransactionInput,
  type SolanaSignTransactionOutput,
} from "@solana/wallet-standard-features";
import { ReadonlyWalletAccount } from "@wallet-standard/wallet";
import { CONTENT_TAG, ERR, INPAGE_TAG, isKnownChain, type ContentResponse, type DappParams } from "../shared/protocol.ts";
import { SUPPORTED_CHAINS } from "../shared/networks.ts";
import { base58Decode } from "../../../src/lib/vela/crypto.ts";
import { ICON } from "./icon.ts";

const CHAINS = SUPPORTED_CHAINS;
const FEATURES = [
  "solana:signAndSendTransaction",
  "solana:signTransaction",
  "solana:signAllTransactions",
  "solana:signMessage",
  "solana:signIn",
] as const;

class WalletError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
    this.name = "WalletError";
  }
}

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s);
}
function unb64(v: string): Uint8Array {
  const s = atob(v);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as ContentResponse;
  if (!data || data.tag !== CONTENT_TAG || typeof data.id !== "string") return;
  const entry = pending.get(data.id);
  if (!entry) return;
  pending.delete(data.id);
  if (data.ok) entry.resolve(data.result);
  else entry.reject(new WalletError(data.error?.code ?? ERR.INTERNAL.code, data.error?.message ?? ERR.INTERNAL.message));
});

function call<T>(params: DappParams): Promise<T> {
  const id = crypto.randomUUID();
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    window.postMessage({ tag: INPAGE_TAG, id, params }, window.location.origin);
  });
}

function assertChain(chain: string | undefined) {
  // Unknown chains fail here; mainnet vs devnet is checked against the selected network in the service worker.
  if (!isKnownChain(chain)) {
    throw new WalletError(ERR.UNSUPPORTED_CHAIN.code, `${ERR.UNSUPPORTED_CHAIN.message} Got ${chain}.`);
  }
}

class SolPortalWallet implements Wallet {
  readonly version = "1.0.0" as const;
  readonly name = "SolPortal";
  readonly icon = ICON;
  readonly chains = CHAINS;
  #accounts: WalletAccount[] = [];
  #listeners: { [E in StandardEventsNames]?: StandardEventsListeners[E][] } = {};

  get accounts() {
    return this.#accounts.slice();
  }

  get features(): StandardConnectFeature &
    StandardDisconnectFeature &
    StandardEventsFeature &
    SolanaSignAndSendTransactionFeature &
    SolanaSignTransactionFeature &
    SolanaSignMessageFeature &
    SolanaSignInFeature &
    Record<"solana:signAllTransactions", { version: "1.0.0"; signAllTransactions: SolanaSignTransactionFeature["solana:signTransaction"]["signTransaction"] }> {
    return {
      [StandardConnect]: { version: "1.0.0", connect: this.#connect },
      [StandardDisconnect]: { version: "1.0.0", disconnect: this.#disconnect },
      [StandardEvents]: { version: "1.0.0", on: this.#on },
      [SolanaSignAndSendTransaction]: {
        version: "1.0.0",
        supportedTransactionVersions: ["legacy", 0],
        signAndSendTransaction: this.#signAndSend,
      },
      [SolanaSignTransaction]: {
        version: "1.0.0",
        supportedTransactionVersions: ["legacy", 0],
        signTransaction: this.#signTransaction,
      },
      // Alias: Wallet Standard expresses signAll as signTransaction(...inputs); kept for callers that look for it.
      "solana:signAllTransactions": { version: "1.0.0", signAllTransactions: this.#signTransaction },
      [SolanaSignMessage]: { version: "1.0.0", signMessage: this.#signMessage },
      [SolanaSignIn]: { version: "1.0.0", signIn: this.#signIn },
    };
  }

  #emit<E extends StandardEventsNames>(event: E, ...args: Parameters<StandardEventsListeners[E]>) {
    // eslint-disable-next-line prefer-spread
    this.#listeners[event]?.forEach((l) => (l as (...a: unknown[]) => void).apply(null, args));
  }

  #on: StandardEventsFeature["standard:events"]["on"] = (event, listener) => {
    const map = this.#listeners as Record<string, Array<(...args: unknown[]) => void>>;
    const fn = listener as (...args: unknown[]) => void;
    (map[event] ??= []).push(fn);
    return () => {
      map[event] = (map[event] ?? []).filter((l) => l !== fn);
    };
  };

  #setAddress(address: string | null) {
    const current = this.#accounts[0]?.address ?? null;
    if (current === address) return;
    this.#accounts = address
      ? [new ReadonlyWalletAccount({ address, publicKey: base58Decode(address), chains: CHAINS, features: FEATURES })]
      : [];
    this.#emit("change", { accounts: this.accounts });
  }

  #account(account: WalletAccount) {
    if (!this.#accounts.some((a) => a.address === account.address)) {
      throw new WalletError(ERR.UNAUTHORIZED.code, ERR.UNAUTHORIZED.message);
    }
  }

  #connect: StandardConnectFeature["standard:connect"]["connect"] = async (input) => {
    const res = await call<{ address: string | null }>({ method: "standard:connect", silent: !!input?.silent });
    if (res?.address) this.#setAddress(res.address);
    return { accounts: this.accounts };
  };

  #disconnect: StandardDisconnectFeature["standard:disconnect"]["disconnect"] = async () => {
    await call({ method: "standard:disconnect" });
    this.#setAddress(null);
  };

  #signTransaction = async (...inputs: readonly SolanaSignTransactionInput[]): Promise<readonly SolanaSignTransactionOutput[]> => {
    if (inputs.length === 0) return [];
    inputs.forEach((i) => {
      assertChain(i.chain);
      this.#account(i.account);
    });
    const chain = inputs.find((i) => i.chain !== undefined)?.chain;
    if (inputs.some((i) => i.chain !== undefined && i.chain !== chain)) {
      throw new WalletError(ERR.INVALID.code, "All transactions in one request must use the same chain.");
    }
    const res = await call<{ signedTransactions: string[] }>({
      method: inputs.length > 1 ? "solana:signAllTransactions" : "solana:signTransaction",
      transactions: inputs.map((i) => b64(i.transaction)),
      chain,
    });
    return res.signedTransactions.map((t) => ({ signedTransaction: unb64(t) }));
  };

  #signAndSend = async (
    ...inputs: readonly SolanaSignAndSendTransactionInput[]
  ): Promise<readonly SolanaSignAndSendTransactionOutput[]> => {
    const outputs: SolanaSignAndSendTransactionOutput[] = [];
    for (const input of inputs) {
      assertChain(input.chain);
      this.#account(input.account);
      const res = await call<{ signature: string }>({
        method: "solana:signAndSendTransaction",
        transaction: b64(input.transaction),
        chain: input.chain,
        options: input.options
          ? {
              skipPreflight: input.options.skipPreflight,
              maxRetries: input.options.maxRetries,
              preflightCommitment: input.options.preflightCommitment,
              minContextSlot: input.options.minContextSlot,
            }
          : undefined,
      });
      outputs.push({ signature: base58Decode(res.signature) });
    }
    return outputs;
  };

  #signMessage = async (...inputs: readonly SolanaSignMessageInput[]): Promise<readonly SolanaSignMessageOutput[]> => {
    const outputs: SolanaSignMessageOutput[] = [];
    for (const input of inputs) {
      this.#account(input.account);
      const res = await call<{ signedMessage: string; signature: string }>({
        method: "solana:signMessage",
        message: b64(input.message),
      });
      outputs.push({ signedMessage: unb64(res.signedMessage), signature: unb64(res.signature), signatureType: "ed25519" });
    }
    return outputs;
  };

  #signIn = async (...inputs: readonly SolanaSignInInput[]): Promise<readonly SolanaSignInOutput[]> => {
    const outputs: SolanaSignInOutput[] = [];
    for (const input of inputs) {
      if (input.useOffchainMessage) {
        throw new WalletError(ERR.INVALID.code, "SolPortal does not support offchain-message sign-in yet.");
      }
      // Only the named SIWS fields cross to the extension; the service worker
      // forces domain/address/Chain ID and refuses spoofed or expired fields.
      const res = await call<{ address: string; signedMessage: string; signature: string }>({
        method: "solana:signIn",
        input: {
          domain: input.domain,
          address: input.address,
          statement: input.statement,
          uri: input.uri,
          version: input.version,
          chainId: input.chainId,
          nonce: input.nonce,
          issuedAt: input.issuedAt,
          expirationTime: input.expirationTime,
          notBefore: input.notBefore,
          requestId: input.requestId,
          resources: input.resources ? [...input.resources] : undefined,
        },
      });
      this.#setAddress(res.address);
      outputs.push({
        account: this.#accounts[0]!,
        signedMessage: unb64(res.signedMessage),
        signature: unb64(res.signature),
        signatureType: "ed25519",
      });
    }
    return outputs;
  };
}

registerWallet(new SolPortalWallet());
