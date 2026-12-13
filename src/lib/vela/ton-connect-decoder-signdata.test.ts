// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The narrow TON Connect decoder and SignData text. Pinned byte fixtures first, then the
 * attack shapes: trailing bits/refs/BoC bytes, anycast, non-canonical coins, DEX opcodes
 * at the top and inside a jetton forward payload, an exact TEP-62 that is still refused,
 * and a SignData digest pinned to an independently computed vector.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import nacl from "tweetnacl";
import {
  decodeTonConnectMessages, signTonConnectTextWithKey, tonConnectAccountWithKey,
  tonSignDataTextDigest, tonSignDataTextMessageBytes,
} from "./mainnet-multichain.ts";
import { parseSignData, TonConnectError } from "./ton-connect.ts";
import * as tonCore from "@ton/core";
import { deriveUsdtJettonWallet } from "./ton-usdt-wallet.ts";

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1); // public test key, never funds
const OWN = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
// OWN's real locally derived USDT wallet (vectors in ton-jetton.test.ts).
const JETTON_WALLET_EQ = deriveUsdtJettonWallet(tonCore, tonCore.Address.parse(OWN)).toString();
const RECIPIENT = "UQAEumNikj21IkDvgbqy-BOEmtzF-_FSdifbjqso1feSUMMa";
const CTX = { ownAddress: OWN, usdtJettonWallet: JETTON_WALLET_EQ };
const msg = (payload: string, address = JETTON_WALLET_EQ) => [{ address, amountNano: 100_000_000n, payload }];
const failure = async (p: Promise<unknown>) => {
  try { await p; } catch (e) {
    return { code: typeof (e as { code?: unknown })?.code === "number" ? (e as { code: number }).code : -1, message: e instanceof Error ? e.message : "" };
  }
  return { code: 0, message: "" };
};

/* Byte fixtures, built once with @ton/core and pinned: comment "hello"; TEP-74
 * query 7, 10 USDT to RECIPIENT, response OWN, 1 nanoton forward, comment "rent";
 * TEP-62 query 9, new owner RECIPIENT, response OWN, 0.05 GRAM forward, empty inline. */
const COMMENT_BOC = "te6cckEBAQEACwAAEgAAAABoZWxsb5oNank=";
const TEP74_BOC = "te6cckEBAgEAYQABqA+KfqUAAAAAAAAABzmJaAgACXTGxSR7akSB3wN1ZfAnCTW5i/fipOxPtx1WUavvJKEADNZlrqczmYl6/3XAZztUJJ8GgixhGoomlXvw3wB1335CAwEAEAAAAAByZW50nssZtA==";
const TEP62_BOC = "te6cckEBAQEAVgAAp1/MPRQAAAAAAAAACYAAl0xsUke2pEgd8DdWXwJwk1uYv34qTsT7cdVlGr7yShAAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9+SAX14QCIlvdKE=";

describe("TON Connect narrow decoder", () => {
  it("pinned comment and TEP-74 fixtures decode exactly; the pinned TEP-62 is refused as an NFT", async () => {
    const [comment, usdt] = await decodeTonConnectMessages([
      { address: RECIPIENT, amountNano: 1_000_000_000n, payload: COMMENT_BOC },
      ...msg(TEP74_BOC),
    ], CTX);
    assert.equal(comment!.comment, "hello");
    assert.deepEqual([usdt!.kind, usdt!.usdt?.units, usdt!.usdt?.recipient, usdt!.usdt?.forwardNano, usdt!.comment],
      ["usdt", 10_000_000n, RECIPIENT, 1n, "rent"]);
    const nft = await failure(decodeTonConnectMessages(msg(TEP62_BOC), CTX));
    assert.equal(nft.code, 400);
    assert.match(nft.message, /NFT transfers/);
  });

  it("DEX swap opcodes refuse by name, at the top and inside a jetton forward payload", async () => {
    const ton = await import("@ton/core");
    for (const op of [0xea06185d, 0xe3a0d482, 0x6664de2a, 0x25938561]) {
      const boc = ton.beginCell().storeUint(op, 32).storeUint(1n, 64).endCell().toBoc().toString("base64");
      const f = await failure(decodeTonConnectMessages(msg(boc), CTX));
      assert.deepEqual([f.code, /DEX swaps/.test(f.message)], [400, true], op.toString(16));
    }
    const tep74 = (forward: (b: ReturnType<typeof ton.beginCell>) => void) => {
      const b = ton.beginCell().storeUint(0x0f8a7ea5, 32).storeUint(7n, 64).storeCoins(10_000_000n)
        .storeAddress(ton.Address.parse(RECIPIENT)).storeAddress(ton.Address.parse(OWN))
        .storeBit(0).storeCoins(1n);
      forward(b);
      return b.endCell().toBoc().toString("base64");
    };
    // DeDust jetton swap as a forward ref, STON.fi v2 inline: a USDT transfer on the
    // outside is still a swap, and still refused.
    const ref = tep74((b) => b.storeBit(1).storeRef(ton.beginCell().storeUint(0xe3a0d482, 32).endCell()));
    assert.match((await failure(decodeTonConnectMessages(msg(ref), CTX))).message, /DEX swaps/);
    const inline = tep74((b) => b.storeBit(0).storeUint(0x6664de2a, 32));
    assert.match((await failure(decodeTonConnectMessages(msg(inline), CTX))).message, /DEX swaps/);
    const unknownForward = tep74((b) => b.storeBit(1).storeRef(ton.beginCell().storeUint(0x12345678, 32).endCell()));
    assert.equal((await failure(decodeTonConnectMessages(msg(unknownForward), CTX))).code, 400, "unknown forward");
    const unknown = ton.beginCell().storeUint(0x12345678, 32).endCell().toBoc().toString("base64");
    assert.equal((await failure(decodeTonConnectMessages(msg(unknown), CTX))).code, 400, "unknown opcode");
  });

  it("trailing bits, refs and BoC bytes, anycast and non-canonical coins all refuse", async () => {
    const ton = await import("@ton/core");
    const base = () => ton.beginCell().storeUint(0x0f8a7ea5, 32).storeUint(7n, 64).storeCoins(10_000_000n)
      .storeAddress(ton.Address.parse(RECIPIENT)).storeAddress(ton.Address.parse(OWN))
      .storeBit(0).storeCoins(1n);
    const boc = (b: ReturnType<typeof ton.beginCell>) => b.endCell().toBoc().toString("base64");
    assert.equal((await failure(decodeTonConnectMessages(msg(boc(base().storeBit(1).storeRef(ton.comment("x")).storeBit(1))), CTX))).code, 400, "trailing bit");
    assert.equal((await failure(decodeTonConnectMessages(msg(boc(base().storeBit(1).storeRef(ton.comment("x")).storeRef(ton.beginCell().endCell()))), CTX))).code, 400, "trailing ref");
    const twoRefs = ton.beginCell().storeUint(0, 32).storeBuffer(Buffer.from("hi"))
      .storeRef(ton.beginCell().endCell()).storeRef(ton.beginCell().endCell()).endCell().toBoc().toString("base64");
    assert.equal((await failure(decodeTonConnectMessages(msg(twoRefs, RECIPIENT), CTX))).code, 400, "comment with two refs");
    // A non-CRC BoC with bytes stuck on the end (@ton/core alone would ignore them),
    // while the same cell with index and/or CRC is accepted exactly.
    const plain = ton.comment("hi").toBoc({ crc32: false });
    assert.equal((await failure(decodeTonConnectMessages(msg(Buffer.concat([plain, Buffer.from([0])]).toString("base64"), RECIPIENT), CTX))).code, 1, "trailing BoC byte");
    for (const opts of [{ crc32: false }, { idx: true, crc32: false }, { idx: true, crc32: true }, { crc32: true }])
      assert.equal((await decodeTonConnectMessages(msg(ton.comment("hi").toBoc(opts).toString("base64"), RECIPIENT), CTX))[0]!.comment, "hi", JSON.stringify(opts));
    // Anycast recipient: addr_std, anycast bit, depth 1, prefix 1 — the sheet must never
    // show a rewritten address for the cell being signed.
    const anycast = ton.beginCell().storeUint(0x0f8a7ea5, 32).storeUint(7n, 64).storeCoins(10_000_000n)
      .storeUint(2, 2).storeBit(1).storeUint(1, 5).storeBit(1).storeInt(0, 8).storeBuffer(Buffer.alloc(32, 7))
      .storeAddress(ton.Address.parse(OWN)).storeBit(0).storeCoins(1n).storeBit(0);
    assert.match((await failure(decodeTonConnectMessages(msg(boc(anycast)), CTX))).message, /anycast/);
    const nonCanonical = ton.beginCell().storeUint(0x0f8a7ea5, 32).storeUint(7n, 64)
      .storeUint(2, 4).storeUint(1, 16) // VarUInteger 16 with a leading zero byte
      .storeAddress(ton.Address.parse(RECIPIENT)).storeAddress(ton.Address.parse(OWN))
      .storeBit(0).storeCoins(1n).storeBit(0);
    assert.equal((await failure(decodeTonConnectMessages(msg(boc(nonCanonical)), CTX))).code, 1, "non-canonical coins");
    // Depth bound: a comment hiding a ten-cell ref chain.
    let chain = ton.beginCell().endCell();
    for (let i = 0; i < 10; i++) chain = ton.beginCell().storeRef(chain).endCell();
    const deep = ton.beginCell().storeUint(0, 32).storeRef(chain).endCell().toBoc().toString("base64");
    assert.equal((await failure(decodeTonConnectMessages(msg(deep, RECIPIENT), CTX))).code, 400, "too deep");
  });

  it("TEP-62 with custom and forward refs is a clean NFT refusal; a trailing one is unreadable", async () => {
    const ton = await import("@ton/core");
    const nft = (trailing: boolean) => {
      const b = ton.beginCell().storeUint(0x5fcc3d14, 32).storeUint(9n, 64)
        .storeAddress(ton.Address.parse(RECIPIENT)).storeUint(0, 2) // response: none
        .storeBit(1).storeRef(ton.beginCell().storeUint(1, 8).endCell())
        .storeCoins(50_000_000n).storeBit(1).storeRef(ton.comment("yours"));
      if (trailing) b.storeBit(1);
      return b.endCell().toBoc().toString("base64");
    };
    assert.equal((await failure(decodeTonConnectMessages(msg(nft(false)), CTX))).code, 400);
    assert.equal((await failure(decodeTonConnectMessages(msg(nft(true)), CTX))).code, 1, "trailing bit");
    const short = ton.beginCell().storeUint(0x5fcc3d14, 32).endCell().toBoc().toString("base64");
    assert.equal((await failure(decodeTonConnectMessages(msg(short), CTX))).code, 1, "truncated NFT");
  });
});

describe("SignData text only", () => {
  it("digest is the official big-endian layout, pinned to an independent vector", () => {
    // Computed outside this codebase (Python hashlib/struct): workchain 0, account
    // 00..1f, example.com, 1700000000, "hello".
    const message = tonSignDataTextMessageBytes({
      workchain: 0, accountId: Uint8Array.from({ length: 32 }, (_, i) => i),
      domain: "example.com", timestamp: 1_700_000_000, text: "hello",
    });
    assert.equal(Buffer.from(message).toString("hex"),
      "ffff746f6e2d636f6e6e6563742f7369676e2d646174612f00000000000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f0000000b6578616d706c652e636f6d000000006553f1007478740000000568656c6c6f");
    assert.equal(Buffer.from(tonSignDataTextDigest(message)).toString("hex"),
      "1ff29d961aa9d317258f5b578461b89ef456bbd9db896bcdc7a30fcd7d5296c9");
  });

  it("signs for the session wallet and domain, and the signature verifies only there", async () => {
    const account = await tonConnectAccountWithKey(KEY);
    const timestamp = Math.floor(Date.now() / 1000);
    const signed = signTonConnectTextWithKey(KEY, { domain: "app.example.com", text: "Log in?\nCode 42", timestamp, expectedAddress: account.friendly });
    assert.deepEqual([signed.address, signed.timestamp, signed.domain], [account.address, timestamp, "app.example.com"]);
    const accountId = Uint8Array.from(Buffer.from(account.address.slice(2), "hex"));
    const pub = Uint8Array.from(Buffer.from(account.publicKey, "hex"));
    const sig = Uint8Array.from(Buffer.from(signed.signature, "base64"));
    const digestFor = (domain: string, text: string) =>
      tonSignDataTextDigest(tonSignDataTextMessageBytes({ workchain: 0, accountId, domain, timestamp, text }));
    assert.ok(nacl.sign.detached.verify(digestFor("app.example.com", "Log in?\nCode 42"), sig, pub));
    assert.ok(!nacl.sign.detached.verify(digestFor("evil.example.com", "Log in?\nCode 42"), sig, pub), "domain-bound");
    assert.ok(!nacl.sign.detached.verify(digestFor("app.example.com", "Log in?"), sig, pub), "text-bound");
  });

  it("keystore bounds: bytes not characters, hidden characters, wallet, time, domain", async () => {
    const account = await tonConnectAccountWithKey(KEY);
    const now = Math.floor(Date.now() / 1000);
    const ok = { domain: "app.example.com", timestamp: now, expectedAddress: account.friendly };
    assert.ok(signTonConnectTextWithKey(KEY, { ...ok, text: "é".repeat(512) }).signature, "exactly 1,024 UTF-8 bytes");
    const code = (args: Parameters<typeof signTonConnectTextWithKey>[1]) => {
      try { signTonConnectTextWithKey(KEY, args); } catch (e) { return (e as { code?: number }).code ?? -1; }
      return 0;
    };
    assert.equal(code({ ...ok, text: "é".repeat(513) }), 400, "1,026 bytes, never truncated");
    assert.equal(code({ ...ok, text: "" }), 1);
    for (const text of ["a\u202eb", "a\u200bb", "a\rb", "a\u0007b", "a\ufeffb"]) assert.equal(code({ ...ok, text }), 400, JSON.stringify(text));
    assert.equal(code({ ...ok, text: "a\ud800b" }), 1, "unpaired surrogate");
    assert.equal(code({ ...ok, text: "hi", expectedAddress: OWN }), 1, "another wallet");
    assert.equal(code({ ...ok, text: "hi", timestamp: now - 3600 }), 1, "backdated");
    assert.equal(code({ ...ok, text: "hi", timestamp: now + 3600 }), 1, "future-dated");
    assert.equal(code({ ...ok, text: "hi", domain: "app.example.com:8443" }), 1);
  });

  it("parser: text only, mainnet, own wallet, no unrecognised fields, payload echoed", async () => {
    const account = await tonConnectAccountWithKey(KEY);
    const parse = (v: unknown) => () => parseSignData([JSON.stringify(v)], account.friendly);
    const code = (fn: () => unknown) => {
      try { fn(); } catch (e) { return e instanceof TonConnectError ? e.code : -1; }
      return 0;
    };
    const request = parse({ type: "text", text: "hello", network: "-239", from: account.address })();
    assert.deepEqual(request.payload, { type: "text", text: "hello", network: "-239", from: account.address }, "raw from, echoed verbatim");
    assert.equal(code(parse({ type: "binary", bytes: "aGk=" })), 400);
    assert.equal(code(parse({ type: "cell", schema: "x", cell: "te6c" })), 400);
    assert.equal(code(parse({ type: "text", text: "hi", network: "-3" })), 400, "testnet");
    assert.equal(code(parse({ type: "text", text: "hi", from: OWN })), 1, "wrong wallet");
    assert.equal(code(parse({ type: "text", text: "hi", extra: true })), 1, "unrecognised field");
    assert.equal(code(parse({ type: "text", text: "x".repeat(1025) })), 400);
    assert.equal(code(() => parseSignData([], account.friendly)), 1);
    assert.equal(code(() => parseSignData(["{"], account.friendly)), 1);
  });
});
