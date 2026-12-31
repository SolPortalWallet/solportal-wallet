// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleBtcSend } from "./btc-send.server.ts";
import { bytesToHex, serializeBtcTx, validateBtcDestination, type BtcTxPlan } from "./btc-send.ts";

const req = (body: unknown) => new Request("https://app.solportalwallet.com/api/btc-send", {
  method: "POST",
  headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
  body: JSON.stringify(body),
});
const dest = validateBtcDestination("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4");
const plan: BtcTxPlan = {
  inputs: [{ txid: "11".repeat(32), vout: 1, valueSats: 50_000n, confirmed: true }],
  outputs: [{ valueSats: 5_000n, script: dest.ok ? dest.value.script : new Uint8Array() }],
};
const sig = new Uint8Array(71).fill(0x30); sig[70] = 0x01;
const pub = new Uint8Array(33).fill(0x02);
const rawTx = bytesToHex(serializeBtcTx(plan, [[sig, pub]]));

describe("btc-send server proxy", () => {
  it("normalizes utxos/fees from both operators", async () => {
    const fetchMock = (async (url: string) => {
      if (url.includes("/utxo")) return Response.json([{ txid: "11".repeat(32), vout: 1, value: 50_000, status: { confirmed: true } }]);
      if (url.includes("fees/recommended")) return Response.json({ halfHourFee: 12 });
      if (url.includes("fee-estimates")) return Response.json({ "3": 11.5 });
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    const utxos = await handleBtcSend(req({ source: "primary", action: "utxos", address: "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu" }), { fetch: fetchMock });
    assert.equal(utxos.status, 200);
    const feeA = await (await handleBtcSend(req({ source: "primary", action: "fees" }), { fetch: fetchMock })).json() as { result: { feeRateSatVb: number } };
    const feeB = await (await handleBtcSend(req({ source: "secondary", action: "fees" }), { fetch: fetchMock })).json() as { result: { feeRateSatVb: number } };
    assert.equal(feeA.result.feeRateSatVb, 12);
    assert.equal(feeB.result.feeRateSatVb, 11.5);
  });
  it("refuses secondary broadcast, junk actions and non-shape relay", async () => {
    const fetchMock = (async () => Response.json({})) as typeof fetch;
    assert.equal((await handleBtcSend(req({ source: "secondary", action: "broadcast", rawTx }), { fetch: fetchMock })).status, 400);
    assert.equal((await handleBtcSend(req({ source: "primary", action: "sendraw", rawTx }), { fetch: fetchMock })).status, 400);
    assert.equal((await handleBtcSend(req({ source: "primary", action: "broadcast", rawTx: "deadbeef" }), { fetch: fetchMock })).status, 400);
    assert.equal((await handleBtcSend(req({ source: "primary", action: "utxos", address: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kg3g4ty" }), { fetch: fetchMock })).status, 400);
  });
  it("broadcast forwards exact signed bytes to primary only", async () => {
    let seen = "";
    const fetchMock = (async (url: string, init?: RequestInit) => {
      seen = `${url} ${String(init?.body)}`;
      return new Response("22".repeat(32));
    }) as typeof fetch;
    const res = await handleBtcSend(req({ source: "primary", action: "broadcast", rawTx }), { fetch: fetchMock });
    assert.equal(res.status, 200);
    assert.ok(seen.startsWith("https://mempool.space/api/tx "));
    assert.ok(seen.endsWith(rawTx));
  });
});
