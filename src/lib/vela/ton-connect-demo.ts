// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The TON Connect demo game (/ton-connect-demo): a tiny, honest test dApp that talks to
 * SolPortal the way a real game would, through the OFFICIAL @tonconnect/sdk (pinned exact,
 * loaded only on this route, analytics off). It exists to prove the wallet side shipped in
 * #166 against the real SDK and bridge on a phone. It is not a product, it has no server,
 * no accounts and no keys, and it can never ask for money to go anywhere but the connected
 * wallet itself: every transaction below is built from the connected address, at a fixed
 * amount, with no editable destination or amount anywhere in the UI.
 *
 * The ton_proof verifier here is deliberately independent of the wallet's signing code
 * (mainnet-multichain.ts is not imported): it re-derives the address and public key from
 * the wallet StateInit with @ton/core, checks the standard wallet v4R2 layout, rebuilds
 * the protocol's proof bytes and verifies the Ed25519 signature with tweetnacl, the way
 * docs.ton.org tells a dApp backend to. No @noble import either: those packages are
 * grouped into the keystore chunk (scripts/key-bundle.mjs), and a demo page must never
 * pull key-handling code in.
 *
 * Protocol source: ton-blockchain/ton-connect `spec/` and docs.ton.org, checked 2026-12-11.
 */
import nacl from "tweetnacl";
import { Buffer } from "buffer";
import { TON_CONNECT_BRIDGE, TON_CONNECT_NETWORK } from "./ton-connect.ts";

export const TON_DEMO_ORIGIN = "https://app.solportalwallet.com";
/** The domain a ton_proof for this demo must name: the hostname of manifest.url, exactly. */
export const TON_DEMO_DOMAIN = "app.solportalwallet.com";
export const TON_DEMO_MANIFEST_URL = `${TON_DEMO_ORIGIN}/ton-connect-demo-manifest.json`;
/**
 * The SDK's wallets list, same-origin and SolPortal-only (public/ton-connect-demo-wallets.json),
 * instead of its default https://config.ton.org/wallets-v2.json: the CSP stays closed, no
 * third-party fetch happens, and a restored session can actually find "solportal" in the list
 * (the SDK checks the list before restoring a bridge session). A test pins the file to the
 * constants here.
 */
export const TON_DEMO_WALLETS_LIST = "/ton-connect-demo-wallets.json";
/**
 * The ONE place the wallet's universal link base lives in code. The SDK turns a t.me link
 * into a packed `?startapp=tonconnect-…` link by itself, but that link only opens the Mini
 * App if BotFather has a MAIN Mini App configured for the bot — a menu button is not enough
 * (see docs/ton-connect-demo.md for the check). If the bot ever needs a direct-link path
 * (t.me/SolPortalWalletbot/<app>), change it here and in the wallets JSON the test pins.
 */
export const TON_DEMO_UNIVERSAL_LINK = "https://t.me/SolPortalWalletbot";
export const TON_DEMO_WALLET_SOURCE = { universalLink: TON_DEMO_UNIVERSAL_LINK, bridgeUrl: TON_CONNECT_BRIDGE } as const;

/**
 * Connector options. `analytics: { mode: "off" }` is load-bearing: the SDK defaults to
 * "telemetry" sent to analytics.ton.org, and SolPortal does no tracking. A test pins it
 * and also watches fetch to prove nothing is sent there.
 */
export function tonDemoConnectorOptions() {
  return {
    manifestUrl: TON_DEMO_MANIFEST_URL,
    walletsListSource: TON_DEMO_WALLETS_LIST,
    analytics: { mode: "off" as const },
  };
}

/** The tiny test amount: 0.01 GRAM, as a nanotons string (the protocol's amount shape). */
export const TON_DEMO_TINY_NANO = "10000000";
/**
 * The over-cap test: 76 GRAM to the connected wallet itself. The wallet's beta cap is 75 GRAM
 * in total (enforced in its signer), so this must be refused before any approval sheet. A
 * test pins it above the real cap constant, so a future cap change breaks the test instead
 * of silently turning this into an approvable send.
 */
export const TON_DEMO_OVER_CAP_NANO = "76000000000";
export const TON_DEMO_COMMENT = "SolPortal demo test";
/** How long a request stays askable: the bridge keeps queued messages about this long. */
export const TON_DEMO_REQUEST_SECONDS = 300;
/** A proof older (or further in the future) than this is not accepted. */
export const TON_DEMO_PROOF_WINDOW_SECONDS = 300;

async function loadTonCore() {
  const g = globalThis as { Buffer?: unknown };
  if (!g.Buffer) g.Buffer = Buffer;
  return import("@ton/core");
}

/** A fresh single-use ton_proof payload: 128 random bits, well under the wallet's 128-byte bound. */
export function newTonDemoProofPayload(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `solportal-demo-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/* ---------------- fixed transactions (self only, fixed amounts) ---------------- */

export type TonDemoTxKind = "tiny" | "comment" | "opaque" | "over-cap";
export type TonDemoTransaction = {
  validUntil: number;
  network: string;
  from: string;
  messages: { address: string; amount: string; payload?: string }[];
};

/**
 * The only transactions this demo can build. The destination is always the connected
 * wallet's own address (raw `0:<hex>` from the connect reply, converted to the friendly
 * non-bounceable form the wallet signs), the amount is fixed per test, and there is no
 * parameter for either — a bug or a tampered page state cannot retarget it. Even the two
 * tests the wallet must refuse (a hidden contract call, an over-cap amount) point at the
 * connected wallet itself, so the worst case of a wallet bug is money sent to yourself.
 */
export async function buildTonDemoTransaction(kind: TonDemoTxKind, rawAddress: string, nowSeconds: number): Promise<TonDemoTransaction> {
  if (!/^0:[0-9a-fA-F]{64}$/.test(rawAddress)) throw new Error("The connected address isn't a TON mainnet address.");
  const ton = await loadTonCore();
  const self = ton.Address.parseRaw(rawAddress.toLowerCase()).toString({ bounceable: false, testOnly: false });
  const message: TonDemoTransaction["messages"][number] =
    kind === "over-cap"
      ? { address: self, amount: TON_DEMO_OVER_CAP_NANO }
      : { address: self, amount: TON_DEMO_TINY_NANO };
  if (kind === "comment") message.payload = ton.comment(TON_DEMO_COMMENT).toBoc().toString("base64");
  // A hidden contract call: an opcode the wallet does not know, with junk behind it. The
  // wallet's payload policy must refuse it before any sheet (error 400), never show it as
  // a plain send.
  if (kind === "opaque")
    message.payload = ton.beginCell().storeUint(0xdeadbeef, 32).storeUint(1n, 64).storeCoins(1n).endCell().toBoc().toString("base64");
  return {
    validUntil: nowSeconds + TON_DEMO_REQUEST_SECONDS,
    network: TON_CONNECT_NETWORK, // "-239", mainnet, a string in the protocol
    from: rawAddress.toLowerCase(),
    messages: [message],
  };
}

/* ---------------- ton_proof verification (independent of the wallet) ---------------- */

/** Hash of the standard wallet v4R2 code cell (the same public constant every TON library embeds). */
const V4R2_CODE_HASH = "feb5ff6820e2ff0d9483e7e0d62c817d846789fb4ae580c878866d959dabd5c0";

export type TonDemoProof = {
  timestamp: number | string;
  domain: { lengthBytes: number; value: string };
  signature: string;
  payload: string;
};
export type TonDemoProofResult =
  | { ok: true; address: string; friendly: string; publicKey: string }
  | { ok: false; reason: string };

const fail = (reason: string): TonDemoProofResult => ({ ok: false, reason });
const sha256 = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/**
 * Verify one ton_proof the way a real dApp backend should, trusting nothing the wallet
 * claimed: the address and public key come from the StateInit itself (standard v4R2 code,
 * seqno/wallet_id/public_key/plugins data), the claimed address must match that derivation,
 * the domain must be exactly this demo's, the timestamp must be fresh (number or string —
 * the spec text says string, wallets send a number), the payload must be the single-use one
 * this page issued (consumed on the attempt, so a replay never verifies twice), and the
 * Ed25519 signature must verify over the protocol's exact bytes:
 * sha256(0xFF 0xFF ++ "ton-connect" ++ sha256("ton-proof-item-v2/" ++ int32BE(workchain)
 * ++ account hash ++ uint32LE(domain bytes) ++ domain ++ uint64LE(timestamp) ++ payload)).
 */
export async function verifyTonDemoProof(args: {
  address: string;
  publicKey?: string;
  walletStateInit: string;
  proof: TonDemoProof;
  expectedPayload: string;
  usedPayloads: Set<string>;
  nowSeconds: number;
  domain?: string;
}): Promise<TonDemoProofResult> {
  const { proof } = args;
  const domain = args.domain ?? TON_DEMO_DOMAIN;
  if (proof.payload !== args.expectedPayload) return fail("The proof payload is not the one this page issued.");
  if (args.usedPayloads.has(proof.payload)) return fail("That proof payload was already used (replay).");
  args.usedPayloads.add(proof.payload); // single-use: consumed even if the rest fails

  const timestamp = typeof proof.timestamp === "string" && /^\d{1,12}$/.test(proof.timestamp) ? Number(proof.timestamp) : proof.timestamp;
  if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp)) return fail("The proof timestamp isn't a time.");
  if (Math.abs(args.nowSeconds - timestamp) > TON_DEMO_PROOF_WINDOW_SECONDS) return fail("The proof is too old (or from the future).");
  if (proof.domain?.value !== domain) return fail("The proof is for a different domain.");
  if (proof.domain.lengthBytes !== new TextEncoder().encode(domain).length) return fail("The proof domain length doesn't match.");

  const ton = await loadTonCore();
  let stateInitCell, stateInit;
  try {
    stateInitCell = ton.Cell.fromBase64(args.walletStateInit);
    stateInit = ton.loadStateInit(stateInitCell.beginParse());
  } catch { return fail("The wallet StateInit couldn't be read."); }
  if (!stateInit.code || !stateInit.data || stateInit.splitDepth !== undefined || stateInit.special || stateInit.libraries)
    return fail("The StateInit isn't a plain wallet.");
  if (stateInit.code.hash().toString("hex") !== V4R2_CODE_HASH) return fail("The wallet code isn't standard v4R2.");

  // The address IS the StateInit hash; a claimed address that differs is a lie, not a detail.
  const accountId = new Uint8Array(stateInitCell.hash());
  const address = `0:${stateInitCell.hash().toString("hex")}`;
  if (args.address.toLowerCase() !== address) return fail("The claimed address doesn't match the StateInit.");

  // v4R2 data: seqno:uint32, wallet_id:uint32, public_key:bits256, plugins:HashmapE.
  let publicKey: Uint8Array;
  try {
    const data = stateInit.data.beginParse();
    data.loadUint(32); // seqno (0 in a connect StateInit; the value is part of the hash either way)
    data.loadUint(32); // wallet_id
    publicKey = new Uint8Array(data.loadBuffer(32));
    if (data.remainingBits !== 1 || data.loadBit() !== false || data.remainingRefs !== 0)
      return fail("The wallet data isn't the v4R2 layout.");
  } catch { return fail("The wallet data couldn't be read."); }
  const publicKeyHex = Buffer.from(publicKey).toString("hex");
  if (args.publicKey && args.publicKey.toLowerCase() !== publicKeyHex) return fail("The claimed public key doesn't match the StateInit.");

  let signature: Uint8Array;
  try { signature = new Uint8Array(Buffer.from(proof.signature, "base64")); } catch { return fail("The signature couldn't be read."); }
  if (signature.length !== 64) return fail("The signature is the wrong size.");

  const enc = new TextEncoder();
  const domainBytes = enc.encode(domain);
  const workchain = new Uint8Array(4); // int32BE(0)
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, domainBytes.length, true);
  const time = new Uint8Array(8);
  new DataView(time.buffer).setBigUint64(0, BigInt(timestamp), true);
  const message = concat(enc.encode("ton-proof-item-v2/"), workchain, accountId, length, domainBytes, time, enc.encode(proof.payload));
  const digest = await sha256(concat(Uint8Array.of(0xff, 0xff), enc.encode("ton-connect"), await sha256(message)));
  if (!nacl.sign.detached.verify(digest, signature, publicKey)) return fail("The signature doesn't verify.");

  return {
    ok: true,
    address,
    friendly: ton.Address.parseRaw(address).toString({ bounceable: false, testOnly: false }),
    publicKey: publicKeyHex,
  };
}
