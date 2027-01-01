// Minimal test dApp: discovers wallets via @wallet-standard/app and exposes helpers for the smoke test.
import { getWallets } from "@wallet-standard/app";
import type { Wallet } from "@wallet-standard/base";

const { get, on } = getWallets();
const w = window as unknown as Record<string, unknown>;
const find = (): Wallet | undefined => get().find((x) => x.name.startsWith("SolPortal"));
type Feat = Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>>;
const feat = () => find()!.features as unknown as Feat;
const err = (e: unknown) => ({ error: { code: (e as { code?: number }).code, message: (e as Error).message } });
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

on("register", () => (document.title = `wallets:${get().length}`));
w.__wallets = () =>
  get().map((x) => ({ name: x.name, chains: [...x.chains], features: Object.keys(x.features), icon: x.icon.slice(0, 22) }));
w.__hasWindowSolana = () => ({ solana: "solana" in window, phantom: "phantom" in window });
w.__connect = async (silent = false) => {
  try {
    const r = (await feat()["standard:connect"].connect({ silent })) as { accounts: { address: string }[] };
    return { accounts: r.accounts.map((a) => a.address) };
  } catch (e) {
    return err(e);
  }
};
w.__disconnect = async () => feat()["standard:disconnect"].disconnect().then(() => ({ ok: true }), err);
w.__signMessage = async (text: string) => {
  try {
    const account = find()!.accounts[0];
    const [out] = (await feat()["solana:signMessage"].signMessage({ account, message: new TextEncoder().encode(text) })) as {
      signature: Uint8Array;
    }[];
    return { sigLen: out!.signature.length, sig: b64(out!.signature) };
  } catch (e) {
    return err(e);
  }
};
w.__signTx = async (txB64: string, chain?: string) => {
  try {
    const account = find()!.accounts[0];
    const [out] = (await feat()["solana:signTransaction"].signTransaction({ account, transaction: unb64(txB64), chain })) as {
      signedTransaction: Uint8Array;
    }[];
    return { signed: b64(out!.signedTransaction) };
  } catch (e) {
    return err(e);
  }
};
w.__signAndSend = async (txB64: string, chain: string) => {
  try {
    const account = find()!.accounts[0];
    await feat()["solana:signAndSendTransaction"].signAndSendTransaction({ account, transaction: unb64(txB64), chain });
    return { ok: true };
  } catch (e) {
    return err(e);
  }
};

w.__signIn = async (input: Record<string, unknown>) => {
  try {
    const [out] = (await feat()["solana:signIn"].signIn(input)) as {
      account: { address: string };
      signedMessage: Uint8Array;
      signature: Uint8Array;
    }[];
    return {
      account: out!.account.address,
      sigLen: out!.signature.length,
      message: new TextDecoder().decode(out!.signedMessage),
    };
  } catch (e) {
    return err(e);
  }
};
