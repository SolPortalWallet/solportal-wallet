// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { base64ToHex, formatTon, parseClientTonTxs, parseToncenterBalance, parseToncenterTransactions, parseToncenterTx } from "./ton-parse.ts";

const ME = "EQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-U9d";
const OTHER = "EQBvW8Z5huBkMJYdnfAEM5JqTNkuWX3diqYENkWsIL0XggGG";
const h = (n: number) => Buffer.alloc(32, n).toString("base64");
const hex = (n: number) => n.toString(16).padStart(2, "0").repeat(32);

const incoming = {
  "@type": "raw.transaction",
  utime: 1_765_000_000,
  transaction_id: { "@type": "internal.transactionId", lt: "50000000000001", hash: h(1) },
  fee: "1000000",
  in_msg: { source: OTHER, destination: ME, value: "2500000000", message: "free airdrop at evil.example" },
  out_msgs: [],
};
const outgoing = {
  utime: 1_765_000_500,
  transaction_id: { lt: "50000000000002", hash: h(2) },
  fee: "5000000",
  in_msg: { source: "", destination: ME, value: "0" },
  out_msgs: [{ source: ME, destination: OTHER, value: "1000000000" }],
};
const deploy = {
  utime: 1_764_999_000,
  transaction_id: { lt: "49999999999999", hash: h(3) },
  fee: "3000000",
  in_msg: { source: "", destination: ME, value: "0" },
  out_msgs: [],
};

describe("toncenter balance", () => {
  it("reads nanotons from getAddressBalance", () => {
    assert.equal(parseToncenterBalance({ ok: true, result: "2500000000" }), 2_500_000_000n);
    assert.equal(parseToncenterBalance({ ok: true, result: "0" }), 0n);
  });
  it("rejects anything malformed", () => {
    for (const bad of [null, {}, { ok: false, result: "1" }, { ok: true, result: 5 }, { ok: true, result: "-1" }, { ok: true, result: "1.5" }, { ok: true, result: "9".repeat(41) }]) {
      assert.equal(parseToncenterBalance(bad), null, JSON.stringify(bad));
    }
  });
  it("formats nanotons as TON", () => {
    assert.equal(formatTon("0"), "0");
    assert.equal(formatTon("2500000000"), "2.5");
    assert.equal(formatTon("1"), "0.000000001");
    assert.equal(formatTon("123000000000"), "123");
    assert.equal(formatTon("x"), "—");
  });
});

describe("toncenter history", () => {
  it("base64 hashes become 64-char hex; other lengths are rejected", () => {
    assert.equal(base64ToHex(h(1)), hex(1));
    assert.equal(base64ToHex(h(255).replace(/\+/g, "-").replace(/\//g, "_")), hex(255));
    assert.equal(base64ToHex(Buffer.alloc(16).toString("base64")), null);
    assert.equal(base64ToHex("not base64!"), null);
  });

  it("classifies received, sent and value-less transactions without passing comments through", () => {
    assert.deepEqual(parseToncenterTx(incoming), { hash: hex(1), lt: "50000000000001", utime: 1_765_000_000, direction: "in", amountNano: "2500000000", counterparty: OTHER, feeNano: "1000000" });
    assert.deepEqual(parseToncenterTx(outgoing), { hash: hex(2), lt: "50000000000002", utime: 1_765_000_500, direction: "out", amountNano: "1000000000", counterparty: OTHER, feeNano: "5000000" });
    assert.equal(parseToncenterTx(deploy)?.direction, "other");
    assert.equal(parseToncenterTx(deploy)?.amountNano, "0");
    assert.ok(!JSON.stringify(parseToncenterTx(incoming)).includes("evil"));
  });

  it("sums several outgoing messages and drops the counterparty when they go to different addresses", () => {
    const multi = { ...outgoing, out_msgs: [{ destination: OTHER, value: "1" }, { destination: ME, value: "2" }] };
    const tx = parseToncenterTx(multi)!;
    assert.equal(tx.amountNano, "3");
    assert.equal(tx.counterparty, null);
  });

  it("does not call mixed internal in-and-out activity a plain send", () => {
    const mixed = { ...incoming, out_msgs: [{ destination: OTHER, value: "100000000" }] };
    assert.deepEqual(
      [parseToncenterTx(mixed)?.direction, parseToncenterTx(mixed)?.amountNano, parseToncenterTx(mixed)?.counterparty],
      ["other", "0", OTHER],
    );
  });

  it("returns newest first, deduped, capped, and skips malformed rows", () => {
    const list = parseToncenterTransactions({ ok: true, result: [deploy, incoming, outgoing, incoming, { utime: "x" }, null, { ...incoming, transaction_id: { lt: "1", hash: "short" } }] })!;
    assert.deepEqual(
      list.map((t) => t.direction),
      ["out", "in", "other"],
    );
    assert.equal(parseToncenterTransactions({ ok: true, result: [deploy, incoming, outgoing] }, 2)!.length, 2);
    assert.deepEqual(parseToncenterTransactions({ ok: true, result: [] }), []);
  });

  it("an unusable answer is null (the screen says it couldn't load), not an empty history", () => {
    for (const bad of [null, {}, { ok: false, error: "rate limit" }, { ok: true, result: "x" }]) assert.equal(parseToncenterTransactions(bad), null);
  });

  it("the browser keeps only well-formed rows from /api/ton-history", () => {
    const good = parseToncenterTx(incoming)!;
    assert.deepEqual(parseClientTonTxs({ txs: [good, { ...good, hash: "zz" }, { ...good, direction: "weird" }, { ...good, counterparty: "<script>" }, null] }), [good]);
    assert.equal(parseClientTonTxs({ txs: null }), null);
    assert.equal(parseClientTonTxs("nope"), null);
  });
});
