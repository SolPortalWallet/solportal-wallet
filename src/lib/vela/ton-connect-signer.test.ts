// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The keystore half of TON Connect: account, ton_proof, the one payload policy and the
 * multi-message signer. The attack cases are the point — batch caps on sums, opaque
 * payloads, other jettons, a response address that is not this wallet.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import nacl from "tweetnacl";
import {
  decodeTonConnectMessages, signTonConnectWithKey, signTonProofWithKey, signTonTransferWithKey,
  tonConnectAccountWithKey, tonProofDigest, tonProofMessageBytes, tonV4R2AccountId,
} from "./mainnet-multichain.ts";
import { deriveUsdtJettonWallet } from "./ton-usdt-wallet.ts";
import { signedValidUntil } from "./ton-connect.ts";

/** A public test key (32 fixed bytes). Never holds funds. */
const KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const OTHER = "UQAT3OD7z1oIW9VfKvYxjBe5FHytgET5pnlf88Ed-bCnVflu";
const OTHER_EQ = "EQAT3OD7z1oIW9VfKvYxjBe5FHytgET5pnlf88Ed-bCnVaSr";
const RECIPIENT = "UQAEumNikj21IkDvgbqy-BOEmtzF-_FSdifbjqso1feSUMMa";
const TON = 1_000_000_000n;
const now = () => Math.floor(Date.now() / 1000);

async function fixtures() {
  const ton = await import("@ton/core");
  const account = await tonConnectAccountWithKey(KEY);
  const usdtPayload = (args: { units?: bigint; recipient?: string; response?: string; forward?: bigint; custom?: boolean; comment?: string } = {}) => {
    const b = ton.beginCell()
      .storeUint(0x0f8a7ea5, 32).storeUint(7n, 64).storeCoins(args.units ?? 10_000_000n)
      .storeAddress(ton.Address.parse(args.recipient ?? RECIPIENT))
      .storeAddress(ton.Address.parse(args.response ?? account.friendly));
    if (args.custom) b.storeBit(1).storeRef(ton.beginCell().endCell());
    else b.storeBit(0);
    b.storeCoins(args.forward ?? 1n);
    if (args.comment) b.storeBit(1).storeRef(ton.comment(args.comment));
    else b.storeBit(0);
    return b.endCell().toBoc().toString("base64");
  };
  // The real locally derived USDT wallet for this account (vectors in ton-jetton.test.ts).
  const jettonWallet = deriveUsdtJettonWallet(ton, ton.Address.parse(account.friendly)).toString();
  return { ton, account, usdtPayload, jettonWallet };
}
const codeOf = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return typeof (e as { code?: unknown })?.code === "number" ? (e as { code: number }).code : -1; }
  return 0;
};
/** valid_until as actually signed: v4 external body is signature, wallet_id, valid_until, … */
function bocValidUntil(ton: Awaited<ReturnType<typeof fixtures>>["ton"], boc: string): number {
  const body = ton.loadMessage(ton.Cell.fromBase64(boc).beginParse()).body.beginParse();
  body.loadBuffer(64); // signature
  body.loadUint(32); // wallet_id
  return body.loadUint(32);
}

describe("TON Connect account and ton_proof", () => {
  it("raw address, public key and a StateInit whose hash is the account", async () => {
    const { ton, account } = await fixtures();
    assert.match(account.address, /^0:[0-9a-f]{64}$/);
    assert.match(account.publicKey, /^[0-9a-f]{64}$/);
    assert.equal(ton.Cell.fromBase64(account.walletStateInit).hash().toString("hex"), account.address.slice(2));
    assert.equal(ton.Address.parse(account.friendly).toRawString(), account.address);
  });

  it("proof bytes are the protocol's exact layout and the signature verifies", async () => {
    const accountId = tonV4R2AccountId(Uint8Array.from(Buffer.from((await tonConnectAccountWithKey(KEY)).publicKey, "hex")));
    const message = tonProofMessageBytes({ workchain: 0, accountId, domain: "example.com", timestamp: 1_700_000_000, payload: "nonce-1" });
    const hex = Buffer.from(message).toString("hex");
    const expect =
      Buffer.from("ton-proof-item-v2/").toString("hex") +
      "00000000" + // int32BE workchain
      Buffer.from(accountId).toString("hex") +
      "0b000000" + // uint32LE domain length
      Buffer.from("example.com").toString("hex") +
      "00f1536500000000" + // uint64LE 1700000000
      Buffer.from("nonce-1").toString("hex");
    assert.equal(hex, expect);
    const proof = signTonProofWithKey(KEY, { domain: "example.com", payload: "nonce-1", timestamp: 1_700_000_000 });
    assert.deepEqual(proof.domain, { lengthBytes: 11, value: "example.com" });
    assert.equal(typeof proof.timestamp, "number");
    const pub = Uint8Array.from(Buffer.from((await tonConnectAccountWithKey(KEY)).publicKey, "hex"));
    assert.ok(nacl.sign.detached.verify(tonProofDigest(message), Uint8Array.from(Buffer.from(proof.signature, "base64")), pub));
  });

  it("proof bounds are enforced in the keystore", () => {
    for (const args of [
      { domain: "example.com:8443", payload: "x", timestamp: 1 },
      { domain: "127.0.0.1", payload: "x", timestamp: 1 },
      { domain: "localhost", payload: "x", timestamp: 1 },
      { domain: `${"a".repeat(130)}.com`, payload: "x", timestamp: 1 },
      { domain: "example.com", payload: "x".repeat(129), timestamp: 1 },
      { domain: "example.com", payload: "x", timestamp: 0 },
    ]) assert.throws(() => signTonProofWithKey(KEY, args), Error, JSON.stringify(args).slice(0, 60));
  });
});

describe("TON Connect payload policy (sheet and signer, one function)", () => {
  it("plain, comment and USDT decode to exactly what the sheet shows", async () => {
    const { ton, account, usdtPayload, jettonWallet } = await fixtures();
    const decoded = await decodeTonConnectMessages([
      { address: OTHER, amountNano: TON, payload: null },
      { address: OTHER_EQ, amountNano: 2n * TON, payload: ton.comment("hello").toBoc().toString("base64") },
      { address: jettonWallet, amountNano: 100_000_000n, payload: usdtPayload({ comment: "rent" }) },
    ], { ownAddress: account.friendly, usdtJettonWallet: jettonWallet });
    assert.deepEqual(decoded.map((m) => [m.kind, m.bounce]), [["plain", false], ["comment", true], ["usdt", true]]);
    assert.equal(decoded[1]!.comment, "hello");
    assert.equal(decoded[2]!.usdt?.units, 10_000_000n);
    assert.equal(decoded[2]!.usdt?.recipient, RECIPIENT);
    assert.equal(decoded[2]!.comment, "rent");
  });

  it("batch caps are on the sums: splitting buys nothing", async () => {
    const { account, usdtPayload, jettonWallet } = await fixtures();
    const ctx = { ownAddress: account.friendly, usdtJettonWallet: jettonWallet };
    assert.equal(await codeOf(decodeTonConnectMessages([
      { address: OTHER, amountNano: 40n * TON, payload: null },
      { address: OTHER, amountNano: 40n * TON, payload: null },
    ], ctx)), 1, "80 GRAM split in two");
    assert.equal(await codeOf(decodeTonConnectMessages([
      { address: jettonWallet, amountNano: 100_000_000n, payload: usdtPayload({ units: 26_000_000n }) },
      { address: jettonWallet, amountNano: 100_000_000n, payload: usdtPayload({ units: 26_000_000n }) },
    ], ctx)), 1, "52 USDT split in two");
    assert.equal((await decodeTonConnectMessages([{ address: OTHER, amountNano: 75n * TON, payload: null }], ctx)).length, 1, "exactly at the cap");
    assert.equal(await codeOf(decodeTonConnectMessages([{ address: OTHER, amountNano: 100_000n * TON, payload: null }], ctx)), 1, "Test Runner insufficient-balance amount hits the cap as 1");
    assert.equal(await codeOf(decodeTonConnectMessages(Array(5).fill({ address: OTHER, amountNano: TON, payload: null }), ctx)), 400, "5 messages");
    assert.equal(await codeOf(decodeTonConnectMessages([{ address: OTHER, amountNano: 0n, payload: null }], ctx)), 1);
  });

  it("refuses raw and testnet addresses and opaque payloads; plain/comment self-sends pass", async () => {
    const { ton, account, jettonWallet } = await fixtures();
    const ctx = { ownAddress: account.friendly, usdtJettonWallet: jettonWallet };
    assert.equal(await codeOf(decodeTonConnectMessages([{ address: `0:${"d".repeat(64)}`, amountNano: TON, payload: null }], ctx)), 1, "raw form");
    const testnet = ton.Address.parse(OTHER).toString({ testOnly: true });
    assert.equal(await codeOf(decodeTonConnectMessages([{ address: testnet, amountNano: TON, payload: null }], ctx)), 1, "testnet address");
    // Self plain/comment: allowed under the same caps (the demo game's only destination).
    assert.equal((await decodeTonConnectMessages([{ address: account.friendly, amountNano: TON, payload: null }], ctx))[0]!.kind, "plain", "self plain");
    assert.equal((await decodeTonConnectMessages([{ address: account.friendly, amountNano: TON, payload: ton.comment("me").toBoc().toString("base64") }], ctx))[0]!.comment, "me", "self comment");
    assert.equal(await codeOf(decodeTonConnectMessages([{ address: account.friendly, amountNano: 76n * TON, payload: null }], ctx)), 1, "self is still capped");
    const opaque = ton.beginCell().storeUint(0x25938561, 32).storeUint(1, 64).endCell().toBoc().toString("base64"); // a swap-shaped op
    assert.equal(await codeOf(decodeTonConnectMessages([{ address: OTHER_EQ, amountNano: TON, payload: opaque }], ctx)), 400, "contract call");
    const nft = ton.beginCell().storeUint(0x5fcc3d14, 32).storeUint(1, 64).endCell().toBoc().toString("base64");
    // Truncated, so malformed (1); a well-formed TEP-62 is the 400 NFT refusal
    // (ton-connect-decoder-signdata.test.ts). Refused either way.
    assert.equal(await codeOf(decodeTonConnectMessages([{ address: OTHER_EQ, amountNano: TON, payload: nft }], ctx)), 1, "truncated NFT transfer");
    assert.equal(await codeOf(decodeTonConnectMessages([{ address: OTHER, amountNano: TON, payload: ton.comment("x".repeat(257)).toBoc().toString("base64") }], ctx)), 400, "long comment");
    assert.equal(await codeOf(decodeTonConnectMessages([{ address: OTHER, amountNano: TON, payload: ton.comment(" padded ").toBoc().toString("base64") }], ctx)), 400, "sheet must show exactly what is signed");
    assert.equal(await codeOf(decodeTonConnectMessages([{ address: OTHER, amountNano: TON, payload: "aGVsbG8=" }], ctx)), 1, "not a BoC");
  });

  it("USDT only from this wallet's jetton wallet, leftover gas back here, no custom payload", async () => {
    const { ton, account, usdtPayload, jettonWallet } = await fixtures();
    const ctx = { ownAddress: account.friendly, usdtJettonWallet: jettonWallet };
    const msg = (payload: string, address = jettonWallet, amountNano = 100_000_000n) => [{ address, amountNano, payload }];
    assert.equal(await codeOf(decodeTonConnectMessages(msg(usdtPayload(), ton.Address.parse(RECIPIENT).toString({ bounceable: true })), ctx)), 400, "another jetton wallet");
    assert.equal(await codeOf(decodeTonConnectMessages(msg(usdtPayload()), { ...ctx, usdtJettonWallet: null })), 400, "jetton wallet unread");
    assert.equal(await codeOf(decodeTonConnectMessages(msg(usdtPayload({ response: RECIPIENT })), ctx)), 400, "response not own");
    assert.equal(await codeOf(decodeTonConnectMessages(msg(usdtPayload({ custom: true })), ctx)), 400, "custom payload");
    assert.equal(await codeOf(decodeTonConnectMessages(msg(usdtPayload({ forward: 200_000_000n })), ctx)), 1, "forward above attached");
    assert.equal(await codeOf(decodeTonConnectMessages(msg(usdtPayload({ recipient: account.friendly })), ctx)), 1, "USDT to self");
    assert.equal(await codeOf(decodeTonConnectMessages(msg(usdtPayload(), ton.Address.parse(jettonWallet).toString({ bounceable: false })), ctx)), 400, "non-bounceable jetton wallet");
    // A lying server read naming another contract refuses the transaction outright,
    // even when the app's message points at that same wrong contract.
    assert.equal(await codeOf(decodeTonConnectMessages(msg(usdtPayload(), OTHER_EQ), { ...ctx, usdtJettonWallet: OTHER_EQ })), 400, "server-named wallet disagrees with local derivation");
  });
});

describe("TON Connect signer", () => {
  it("one plain message is byte-for-byte the plain-send signer (v4 layout pinned)", async () => {
    const validUntil = now() + 120;
    const connect = await signTonConnectWithKey(KEY, {
      messages: [{ address: OTHER, amountNano: TON, payload: null }],
      usdtJettonWallet: null, seqno: 3, validUntil, deploy: false,
    });
    const plain = await signTonTransferWithKey(KEY, {
      destination: OTHER, amountNano: TON, bounce: false, comment: null, seqno: 3, validUntil, deploy: false,
    });
    assert.equal(connect.boc, plain.boc);
    assert.equal(connect.from, plain.from);
  });

  it("several messages ride one v4 body, a ref each, deploy included when asked", async () => {
    const { ton } = await fixtures();
    const signed = await signTonConnectWithKey(KEY, {
      messages: [
        { address: OTHER, amountNano: TON, payload: null },
        { address: RECIPIENT, amountNano: 2n * TON, payload: ton.comment("two").toBoc().toString("base64") },
      ],
      usdtJettonWallet: null, seqno: 0, validUntil: now() + 120, deploy: true,
    });
    assert.equal(ton.Cell.fromBase64(signed.estimateBody).refs.length, 2);
    assert.ok(signed.initCode && signed.initData);
    assert.equal(ton.Cell.fromBoc(Buffer.from(signed.boc, "base64")).length, 1);
  });

  it("the BoC carries the requested valid_until exactly, under and over 5 minutes", async () => {
    const { ton, usdtPayload, jettonWallet } = await fixtures();
    const t = now();
    const native: { address: string; amountNano: bigint; payload: string | null }[] = [{ address: OTHER, amountNano: TON, payload: null }];
    const sign = (validUntil: number, messages = native, usdtJettonWallet: string | null = null) =>
      signTonConnectWithKey(KEY, { messages, usdtJettonWallet, seqno: 3, validUntil, deploy: false });
    // Launch 1443 graded both of these wrong when the wallet substituted now+120.
    assert.equal(bocValidUntil(ton, (await sign(signedValidUntil(t + 180, t))).boc), t + 180, "<5 minutes exact in the BoC");
    assert.equal(bocValidUntil(ton, (await sign(signedValidUntil(t + 600, t))).boc), t + 600, ">5 minutes exact in the BoC");
    assert.equal(bocValidUntil(ton, (await sign(signedValidUntil(null, t))).boc), t + 120, "absent keeps the 120s default");
    assert.equal(bocValidUntil(ton, (await sign(signedValidUntil(t + 900, t))).boc), t + 900, "900s boundary exact");
    assert.equal(bocValidUntil(ton, (await sign(signedValidUntil(t + 86_400, t))).boc), t + 900, "far-future capped, never a day-long signature");
    const usdt = [{ address: jettonWallet, amountNano: 100_000_000n, payload: usdtPayload() }];
    assert.equal(bocValidUntil(ton, (await sign(signedValidUntil(t + 600, t), usdt, jettonWallet)).boc), t + 600, "USDT path exact too");
    // In-app sends keep their own tighter bound: +600s is Connect-only.
    await assert.rejects(signTonTransferWithKey(KEY, {
      destination: OTHER, amountNano: TON, bounce: false, comment: null, seqno: 3, validUntil: now() + 600, deploy: false,
    }), Error, "plain in-app send unchanged");
  });

  it("the signer itself refuses over-cap, opaque and expired, whatever the caller checked", async () => {
    const { ton } = await fixtures();
    const base = { usdtJettonWallet: null, seqno: 1, validUntil: now() + 120, deploy: false };
    assert.equal(await codeOf(signTonConnectWithKey(KEY, { ...base, messages: [{ address: OTHER, amountNano: 76n * TON, payload: null }] })), 1, "signer cap");
    const opaque = ton.beginCell().storeUint(0x25938561, 32).endCell().toBoc().toString("base64");
    assert.equal(await codeOf(signTonConnectWithKey(KEY, { ...base, messages: [{ address: OTHER_EQ, amountNano: TON, payload: opaque }] })), 400);
    assert.equal(await codeOf(signTonConnectWithKey(KEY, { ...base, validUntil: now() - 600, messages: [{ address: OTHER, amountNano: TON, payload: null }] })), 1, "expired");
    assert.equal(await codeOf(signTonConnectWithKey(KEY, { ...base, validUntil: now(), messages: [{ address: OTHER, amountNano: TON, payload: null }] })), 1, "expired at signing, no grace");
    assert.equal(await codeOf(signTonConnectWithKey(KEY, { ...base, validUntil: now() + 15, messages: [{ address: OTHER, amountNano: TON, payload: null }] })), 1, "about to expire at signing");
    assert.equal(await codeOf(signTonConnectWithKey(KEY, { ...base, validUntil: now() + 86_400, messages: [{ address: OTHER, amountNano: TON, payload: null }] })), 1, "a day-long signature");
    assert.equal(await codeOf(signTonConnectWithKey(KEY, { ...base, validUntil: now() + 960, messages: [{ address: OTHER, amountNano: TON, payload: null }] })), 1, "past the 900s keystore bound, whatever the caller computed");
    assert.equal(await codeOf(signTonConnectWithKey(KEY, { ...base, validUntil: now() + 600.5, messages: [{ address: OTHER, amountNano: TON, payload: null }] })), 1, "float expiry at the signer");
  });
});

describe("TON Connect stateInit", () => {
  // Official ton-connect demo EchoContract vector (demo-dapp-with-wallet TxForm):
  // its StateInit hash is exactly this recipient. Test Runner uses the same address.
  const ECHO = "EQCKWpx7cNMpvmcN5ObM5lLUZHZRFKqYA4xmw9jOry0ZsF9M";
  const INIT = "te6cckEBBAEAOgACATQCAQAAART/APSkE/S88sgLAwBI0wHQ0wMBcbCRW+D6QDBwgBDIywVYzxYh+gLLagHPFsmAQPsAlxCarA==";

  it("official Echo vector decodes, warns, and the signed message carries the same init", async () => {
    const { ton, account } = await fixtures();
    const ctx = { ownAddress: account.friendly, usdtJettonWallet: null };
    const msg = { address: ECHO, amountNano: 1000n, payload: ton.comment("Hello world!").toBoc().toString("base64"), stateInit: INIT };
    const decoded = await decodeTonConnectMessages([msg], ctx);
    assert.deepEqual([decoded[0]!.kind, decoded[0]!.comment, decoded[0]!.deploysContract], ["comment", "Hello world!", true]);
    assert.equal((await decodeTonConnectMessages([{ ...msg, payload: null }], ctx))[0]!.kind, "plain");
    const t = now();
    const signed = await signTonConnectWithKey(KEY, { messages: [msg], usdtJettonWallet: null, seqno: 3, validUntil: signedValidUntil(t + 600, t), deploy: false });
    assert.equal(bocValidUntil(ton, signed.boc), t + 600, "stateInit path carries the requested valid_until exactly");
    const internal = ton.loadMessageRelaxed(ton.Cell.fromBase64(signed.estimateBody).refs[0]!.beginParse());
    assert.equal(internal.info.type, "internal");
    assert.ok(internal.init?.code && internal.init.data);
    const rebuilt = ton.beginCell().store(ton.storeStateInit(internal.init)).endCell();
    assert.equal(rebuilt.hash().toString("hex"), ton.Cell.fromBase64(INIT).hash().toString("hex"));
    assert.equal(rebuilt.hash().toString("hex"), ton.Address.parse(ECHO).hash.toString("hex"));
  });

  it("mismatch, malformed, split, missing code, contract/USDT payloads and caps refuse", async () => {
    const { ton, account, usdtPayload, jettonWallet } = await fixtures();
    const ctx = { ownAddress: account.friendly, usdtJettonWallet: jettonWallet };
    const msg = { address: ECHO, amountNano: 1000n, payload: null, stateInit: INIT };
    assert.equal(await codeOf(decodeTonConnectMessages([{ ...msg, address: OTHER_EQ }], ctx)), 1, "init for another address");
    assert.equal(await codeOf(decodeTonConnectMessages([{ ...msg, stateInit: "te6c" }], ctx)), 1, "not a BoC");
    const trailing = Buffer.concat([Buffer.from(INIT, "base64"), Buffer.from([0])]).toString("base64");
    assert.equal(await codeOf(decodeTonConnectMessages([{ ...msg, stateInit: trailing }], ctx)), 1, "trailing bytes");
    const make = (init: Parameters<typeof ton.storeStateInit>[0]) => {
      const cell = ton.beginCell().store(ton.storeStateInit(init)).endCell();
      return { address: new ton.Address(0, cell.hash()).toString(), stateInit: cell.toBoc().toString("base64") };
    };
    const code = ton.beginCell().storeUint(1, 8).endCell(), data = ton.beginCell().endCell();
    assert.equal(await codeOf(decodeTonConnectMessages([{ ...msg, ...make({ code, data, splitDepth: 1 }) }], ctx)), 400, "split depth");
    assert.equal(await codeOf(decodeTonConnectMessages([{ ...msg, ...make({ data }) }], ctx)), 1, "no code");
    const opaque = ton.beginCell().storeUint(0x25938561, 32).endCell().toBoc().toString("base64");
    assert.equal(await codeOf(decodeTonConnectMessages([{ ...msg, payload: opaque }], ctx)), 400, "contract call beside init");
    assert.equal(await codeOf(decodeTonConnectMessages([{ ...msg, payload: usdtPayload() }], ctx)), 400, "USDT beside init");
    assert.equal(await codeOf(decodeTonConnectMessages([{ ...msg, amountNano: 76n * TON }], ctx)), 1, "cap unchanged");
    assert.equal(await codeOf(decodeTonConnectMessages([{ ...msg, amountNano: 0n }], ctx)), 1, "amount 0 still refused");
  });
});
