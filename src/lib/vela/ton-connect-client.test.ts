// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { executeTonConnectTx, postTonConnectMessage } from "./ton-connect-client.ts";
import { decryptTonConnectMessage, newTonConnectKeyPair } from "./ton-connect-crypto.ts";
import type { DecodedTonConnectMessage } from "./mainnet.ts";

const OWN = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const OTHER = "UQAT3OD7z1oIW9VfKvYxjBe5FHytgET5pnlf88Ed-bCnVflu";
const decoded: DecodedTonConnectMessage[] = [{ address: OTHER, amountNano: 1_000_000_000n, bounce: false, kind: "plain", comment: null, deploysContract: false, usdt: null }];
const request = { validUntil: null, messages: [{ address: OTHER, amountNano: 1_000_000_000n, payload: null, stateInit: null }] };

function fakeApi(args: { balance?: string; fee?: string | null; outcome?: string; state?: string } = {}) {
  const calls: string[] = [];
  const api = async (body: Record<string, unknown>) => {
    calls.push(String(body.action));
    if (body.action === "state") return { state: args.state ?? "active", balanceNano: args.balance ?? "5000000000", seqno: 4, lastLt: "1", syncUtime: null, destinationState: null };
    if (body.action === "fee") return { feeNano: args.fee === undefined ? "5000000" : args.fee };
    if (body.action === "broadcast") return { outcome: args.outcome ?? "accepted" };
    throw new Error(`unexpected ${String(body.action)}`);
  };
  return { api, calls };
}
const sign = async () => ({ boc: "signed-boc", estimateBody: "unsigned", bodyHash: "c".repeat(64), initCode: null, initData: null, from: OWN });

describe("TON Connect execution", () => {
  it("fresh state, one broadcast, the BoC back", async () => {
    const { api, calls } = fakeApi();
    const out = await executeTonConnectTx({ tonAddress: OWN, request, decoded }, { api, sign, nowSeconds: () => 1000 });
    assert.deepEqual(out, { boc: "signed-boc", outcome: "accepted" });
    assert.deepEqual(calls, ["state", "fee", "broadcast"]);
  });

  it("an unknown broadcast returns the BoC and is never resent", async () => {
    const { api, calls } = fakeApi({ outcome: "unknown" });
    const out = await executeTonConnectTx({ tonAddress: OWN, request, decoded }, { api, sign, nowSeconds: () => 1000 });
    assert.equal(out.outcome, "unknown");
    assert.equal(calls.filter((c) => c === "broadcast").length, 1);
  });

  it("rejected, frozen, short balance and a wild fee all refuse before any second try", async () => {
    await assert.rejects(executeTonConnectTx({ tonAddress: OWN, request, decoded }, { api: fakeApi({ outcome: "rejected" }).api, sign, nowSeconds: () => 1000 }), /refused/);
    await assert.rejects(executeTonConnectTx({ tonAddress: OWN, request, decoded }, { api: fakeApi({ state: "frozen" }).api, sign, nowSeconds: () => 1000 }), /frozen/);
    const short = fakeApi({ balance: "1000000000" });
    await assert.rejects(executeTonConnectTx({ tonAddress: OWN, request, decoded }, { api: short.api, sign, nowSeconds: () => 1000 }), /Not enough GRAM/);
    assert.deepEqual(short.calls, ["state"], "nothing signed or broadcast");
    const wild = fakeApi({ fee: "500000000" });
    await assert.rejects(executeTonConnectTx({ tonAddress: OWN, request, decoded }, { api: wild.api, sign, nowSeconds: () => 1000 }), /fee is unusually high/);
    assert.ok(!wild.calls.includes("broadcast"));
    const missing = fakeApi({ fee: null });
    await assert.rejects(executeTonConnectTx({ tonAddress: OWN, request, decoded }, { api: missing.api, sign, nowSeconds: () => 1000, sleep: async () => {} }), /Couldn't check the TON network fee/);
    assert.ok(!missing.calls.includes("broadcast"), "no estimate, no broadcast");
  });

  it("bridge posts are base64 ciphertext to the official bridge, ttl and all", async () => {
    const wallet = newTonConnectKeyPair();
    const app = newTonConnectKeyPair();
    let seen: { url: string; body: string } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url: String(url), body: String(init.body) };
      return new Response("ok");
    }) as typeof fetch;
    await postTonConnectMessage({ walletClientId: wallet.clientId, secretKey: wallet.secretKey, dAppId: app.clientId, value: { event: "disconnect", id: 1, payload: {} }, fetch: fakeFetch });
    assert.equal(seen!.url, `https://connect.ton.org/bridge/message?client_id=${wallet.clientId}&to=${app.clientId}&ttl=300`);
    assert.ok(!seen!.body.includes("disconnect"), "ciphertext only");
    assert.deepEqual(decryptTonConnectMessage({ from: wallet.clientId, message: seen!.body }, app.secretKey, wallet.clientId), { event: "disconnect", id: 1, payload: {} });
  });
});
