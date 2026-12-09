// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Wallet } from "@wallet-standard/base";
import { Keypair } from "@solana/web3.js";
import { encodeClaimFragment, newClaimSeed } from "@/lib/vela/claim-link";
import {
  WALLET_DOWNLOAD_URLS,
  claimBrowseDeepLink,
  connectForAddress,
  devnetWalletHint,
  disconnectQuietly,
  findClaimWallet,
  fullClaimUrl,
  matchesClaimWallet,
  pickClaimWallets,
  shortAddress,
} from "@/lib/vela/claim-wallets";

const SIGN_METHODS = ["solana:signTransaction", "solana:signAndSendTransaction", "solana:signMessage", "solana:signAllTransactions", "solana:signIn"];

/** A fake Wallet Standard wallet. Every signing method records the call and throws. */
function fakeWallet(name: string, chains: string[], address = Keypair.generate().publicKey.toBase58()) {
  const calls: string[] = [];
  const features: Record<string, unknown> = {
    "standard:connect": {
      version: "1.0.0",
      connect: async () => {
        calls.push("standard:connect");
        return { accounts: [{ address, publicKey: new Uint8Array(32), chains, features: [] }] };
      },
    },
    "standard:disconnect": { version: "1.0.0", disconnect: async () => void calls.push("standard:disconnect") },
  };
  for (const m of SIGN_METHODS) {
    const fn = async () => {
      calls.push(m);
      throw new Error(`${m} must never be called on /claim`);
    };
    features[m] = { version: "1.0.0", signTransaction: fn, signAndSendTransaction: fn, signMessage: fn, signAllTransactions: fn, signIn: fn };
  }
  const wallet = { version: "1.0.0", name, icon: "data:image/svg+xml;base64,", chains, features, accounts: [] } as unknown as Wallet;
  return { wallet, calls, address };
}

test("discovery picks each wallet by name", () => {
  const backpack = fakeWallet("Backpack", ["solana:mainnet"]).wallet;
  const phantom = fakeWallet("Phantom", ["solana:mainnet", "solana:devnet"]).wallet;
  const solflare = fakeWallet("Solflare", ["solana:mainnet", "solana:devnet"]).wallet;
  const ext = fakeWallet("SolPortal", ["solana:mainnet", "solana:devnet"]).wallet;
  const picked = pickClaimWallets([backpack, solflare, ext, phantom]);
  assert.equal(picked.Phantom, phantom);
  assert.equal(picked.Solflare, solflare);
  assert.equal(picked.SolPortal, ext);
});

test("discovery: missing wallets are null, look-alike names don't match", () => {
  const fake = fakeWallet("Phantom Clone", ["solana:mainnet"]).wallet;
  const picked = pickClaimWallets([fake]);
  assert.equal(picked.Phantom, null);
  assert.equal(picked.Solflare, null);
  assert.equal(picked.SolPortal, null);
  assert.equal(findClaimWallet([fakeWallet("phantom", ["solana:mainnet"]).wallet], "Phantom")?.name, "phantom");
});

test("SolPortal in-app dApp provider (mainnet only) is not the extension", () => {
  assert.equal(matchesClaimWallet(fakeWallet("SolPortal", ["solana:mainnet"]).wallet, "SolPortal"), false);
  assert.equal(matchesClaimWallet(fakeWallet("SolPortal", ["solana:mainnet", "solana:devnet"]).wallet, "SolPortal"), true);
});

test("a wallet without standard:connect or a Solana chain is skipped", () => {
  const noConnect = { name: "Phantom", chains: ["solana:mainnet"], features: { "solana:signTransaction": {} } };
  assert.equal(matchesClaimWallet(noConnect as never, "Phantom"), false);
  assert.equal(matchesClaimWallet(fakeWallet("Phantom", ["ethereum:1"]).wallet, "Phantom"), false);
});

test("connecting reads the public address only; no signing method is called", async () => {
  const { wallet, calls, address } = fakeWallet("Phantom", ["solana:devnet"]);
  assert.equal(await connectForAddress(wallet), address);
  await disconnectQuietly(wallet);
  assert.deepEqual(calls, ["standard:connect", "standard:disconnect"]);
  for (const m of SIGN_METHODS) assert.ok(!calls.includes(m), `${m} was called`);
});

test("connect fails cleanly when the wallet shares no account", async () => {
  const { wallet } = fakeWallet("Solflare", ["solana:devnet"]);
  (wallet.features as Record<string, unknown>)["standard:connect"] = { version: "1.0.0", connect: async () => ({ accounts: [] }) };
  await assert.rejects(connectForAddress(wallet), /didn't share an address/);
});

test("deep links encode the full claim URL (fragment included) and the origin", () => {
  const origin = "https://app.solportalwallet.com";
  const url = fullClaimUrl(origin, "?ref=sp-abcdefghij", "c1dSECRET");
  assert.equal(url, "https://app.solportalwallet.com/claim?ref=sp-abcdefghij#c1dSECRET");
  const enc = "https%3A%2F%2Fapp.solportalwallet.com%2Fclaim%3Fref%3Dsp-abcdefghij%23c1dSECRET";
  const ref = "https%3A%2F%2Fapp.solportalwallet.com";
  assert.equal(claimBrowseDeepLink("Phantom", url, origin), `https://phantom.app/ul/browse/${enc}?ref=${ref}`);
  assert.equal(claimBrowseDeepLink("Solflare", url, origin), `https://solflare.com/ul/v1/browse/${enc}?ref=${ref}`);
  // Round trip: the wallet gets back exactly the claim URL.
  const path = claimBrowseDeepLink("Phantom", url, origin).split("/ul/browse/")[1]!.split("?ref=")[0]!;
  assert.equal(decodeURIComponent(path), url);
  // No raw '#' survives in the deep link, so the secret can't be cut off or treated as the deep link's own fragment.
  assert.ok(!claimBrowseDeepLink("Solflare", url, origin).includes("#"));
});

test("fullClaimUrl drops an empty query", () => {
  assert.equal(fullClaimUrl("https://x.test", "", "c1dA"), "https://x.test/claim#c1dA");
  assert.equal(fullClaimUrl("https://x.test", "?", "c1dA"), "https://x.test/claim#c1dA");
});

test("download links are the official pages", () => {
  assert.equal(WALLET_DOWNLOAD_URLS.Phantom, "https://phantom.com/download");
  assert.equal(WALLET_DOWNLOAD_URLS.Solflare, "https://solflare.com/download");
});

test("shortAddress and devnet hint", () => {
  assert.equal(shortAddress("ABCDEFGHJKLMNPQRSTUV"), "ABCD…STUV");
  assert.match(devnetWalletHint("Phantom"), /devnet/i);
  assert.match(devnetWalletHint("Solflare"), /devnet/i);
});

// --- the secret never reaches fetch or the console ---------------------------------------------

const seen: string[] = [];
const orig = { fetch: globalThis.fetch, log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
beforeEach(() => {
  seen.length = 0;
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    seen.push(`fetch ${String(input)} ${String(init?.body ?? "")}`);
    return new Response("{}");
  }) as typeof fetch;
  for (const k of ["log", "info", "warn", "error", "debug"] as const) console[k] = (...a: unknown[]) => void seen.push(`${k} ${a.map(String).join(" ")}`);
});
afterEach(() => {
  globalThis.fetch = orig.fetch;
  Object.assign(console, orig);
});

test("secret never goes to fetch or the console during discover, connect and deep-link build", async () => {
  const fragment = encodeClaimFragment({ network: "devnet", seed: newClaimSeed() }, false);
  const { wallet } = fakeWallet("Phantom", ["solana:devnet"]);
  const picked = pickClaimWallets([wallet]);
  await connectForAddress(picked.Phantom!);
  const origin = "https://app.solportalwallet.com";
  const link = claimBrowseDeepLink("Solflare", fullClaimUrl(origin, "", fragment), origin);
  assert.ok(decodeURIComponent(link).includes(fragment));
  assert.deepEqual(seen, [], "nothing was fetched or logged");
});

test("claim page and wallet helpers contain no logging and no fetch", () => {
  for (const rel of ["../../components/vela/claim-view.tsx", "./claim-wallets.ts"]) {
    const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
    assert.ok(!/console\.\w+\(/.test(src), `${rel} logs`);
    assert.ok(!/\bfetch\(/.test(src), `${rel} calls fetch`);
    assert.ok(!/sendBeacon|localStorage\.setItem|sessionStorage/.test(src), `${rel} stores or beacons`);
  }
});

test("claim page never calls a signing feature on a connected wallet", () => {
  const src = readFileSync(fileURLToPath(new URL("../../components/vela/claim-view.tsx", import.meta.url)), "utf8");
  for (const m of [...SIGN_METHODS, "walletSigner", "signTransaction(", "signMessage("]) assert.ok(!src.includes(m), `claim-view references ${m}`);
});
