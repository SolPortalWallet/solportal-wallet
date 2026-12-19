// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  TON_CONNECT_FEATURES, TON_CONNECT_FIRST_EVENT_ID, TON_CONNECT_MAX_PENDING_APPROVALS, TonConnectError, buildConnectEvent, connectErrorEvent, createKeyedSerialChain, disconnectEvent,
  packTonConnectStartParam, parseSendTransaction, parseTonConnectParams, parseTonConnectRpc,
  pruneTonConnectSessions, rpcError, rpcIdIsFresh, rpcResult, signedValidUntil, tonConnectLaunchFromSignedStartParam,
  tonConnectRpcAcceptance,
  tonConnectPlatform, tonProofDomain, unpackTonConnectStartParam, validateTonConnectManifest,
  type TonConnectSession,
} from "./ton-connect.ts";
import { decryptTonConnectMessage, encryptTonConnectMessage, newTonConnectKeyPair } from "./ton-connect-crypto.ts";
import { requireVerifiedTelegramLaunch } from "./mainnet.ts";
import { newMasterKey, openBlob, sealBlob } from "./mainnet-keyring.ts";

const ID = "a".repeat(64);
const OWN = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const request = (items: unknown[] = [{ name: "ton_addr" }]) =>
  JSON.stringify({ manifestUrl: "https://app.example.com/tonconnect-manifest.json", items });
const code = (fn: () => unknown) => {
  try { fn(); } catch (e) { return e instanceof TonConnectError ? e.code : -1; }
  return 0;
};

describe("TON Connect launch links", () => {
  it("round-trips the SDK Telegram startapp packing (not base64)", () => {
    const packed = packTonConnectStartParam({ v: "2", id: ID, r: request([{ name: "ton_addr", network: "-239" }, { name: "ton_proof", payload: "a-b_c.d~e" }]), ret: "none" });
    assert.ok(packed.startsWith("tonconnect-v__2-id__"));
    assert.ok(!packed.includes("%") && !packed.includes("&") && !packed.includes("="));
    const launch = tonConnectLaunchFromSignedStartParam(packed);
    assert.equal(launch?.kind, "connect");
    if (launch?.kind === "connect") {
      assert.equal(launch.dAppId, ID);
      assert.equal(launch.request.proofPayload, "a-b_c.d~e");
      assert.equal(launch.request.manifestUrl, "https://app.example.com/tonconnect-manifest.json");
    }
    assert.equal(unpackTonConnectStartParam("ref-code"), null);
  });

  it("a broken tonconnect start param is a visible error, other start params are not TON Connect", () => {
    assert.equal(tonConnectLaunchFromSignedStartParam("tonconnect-v__9")?.kind, "error");
    assert.equal(tonConnectLaunchFromSignedStartParam("ref-code"), null);
    // A verified normal open carries no signed request: no URL copy can add one,
    // because the parser takes the signed value and nothing else.
    assert.equal(tonConnectLaunchFromSignedStartParam(null), null);
    assert.equal(tonConnectLaunchFromSignedStartParam(undefined), null);
  });

  it("parses a direct query and an existing-session open link", () => {
    const q = new URLSearchParams({ v: "2", id: ID, r: request(), trace_id: "x", e: "ignored" });
    assert.equal(parseTonConnectParams(q)?.kind, "connect");
    assert.deepEqual(parseTonConnectParams(new URLSearchParams({ id: ID })), { kind: "open", dAppId: ID });
    assert.equal(parseTonConnectParams(new URLSearchParams({ ref: "x" })), null);
  });

  it("refuses bad version, id and request shapes with protocol codes", () => {
    assert.deepEqual(parseTonConnectParams(new URLSearchParams({ v: "3", id: ID, r: request() }))?.kind, "error");
    assert.equal((parseTonConnectParams(new URLSearchParams({ v: "3", id: ID, r: request() })) as { code: number }).code, 400);
    assert.equal((parseTonConnectParams(new URLSearchParams({ v: "2", id: "A".repeat(64), r: request() })) as { code: number }).code, 1);
    assert.equal((parseTonConnectParams(new URLSearchParams({ v: "2", id: ID, r: "{" })) as { code: number }).code, 1);
    assert.equal((parseTonConnectParams(new URLSearchParams({ v: "2", id: ID, r: request([{ name: "ton_addr", network: "-3" }]) })) as { code: number }).code, 400, "testnet");
    assert.equal((parseTonConnectParams(new URLSearchParams({ v: "2", id: ID, r: request([{ name: "ton_proof", payload: "x" }]) })) as { code: number }).code, 1, "no ton_addr");
    assert.equal((parseTonConnectParams(new URLSearchParams({ v: "2", id: ID, r: request([{ name: "ton_addr" }, { name: "ton_proof", payload: "x".repeat(129) }]) })) as { code: number }).code, 1);
    assert.equal((parseTonConnectParams(new URLSearchParams({ v: "2", id: ID, r: "x".repeat(4097) })) as { code: number }).code, 1);
  });

  it("keeps unknown items for a per-item 400, and maps platforms conservatively", () => {
    const launch = parseTonConnectParams(new URLSearchParams({ v: "2", id: ID, r: request([{ name: "ton_addr" }, { name: "something_new" }]) }));
    assert.deepEqual(launch?.kind === "connect" ? launch.request.unknownItems : null, ["something_new"]);
    // A web wallet in Telegram's WebView on every OS, never a native app:
    // launch 1443 graded "iphone" Invalid where "browser" was expected.
    for (const tg of ["ios", "android", "macos", "tdesktop", "web", "weba", "", null, undefined, "IPHONE"])
      assert.equal(tonConnectPlatform(tg), "browser", String(tg));
  });
});

describe("TON Connect manifest and proof domain", () => {
  const good = { url: "https://app.example.com", name: "Example", iconUrl: "https://app.example.com/icon.png" };
  it("accepts the required shape and refuses the rest as content errors", () => {
    assert.equal(validateTonConnectManifest(good).name, "Example");
    for (const bad of [null, {}, { ...good, url: "http://app.example.com" }, { ...good, name: " " }, { ...good, name: "x".repeat(65) }, { ...good, iconUrl: "data:image/png;base64,x" }, { ...good, privacyPolicyUrl: "http://x.example.com" }])
      assert.equal(code(() => validateTonConnectManifest(bad)), 3, JSON.stringify(bad));
  });
  it("wire wording is canonical and carries no request detail", () => {
    const wire = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof TonConnectError ? [e.code, e.wireMessage] : null; } return null; };
    // Launch 1443 grades this exact string for a fake app URL.
    for (const url of ["http://app.example.com", "https://localhost", "not a url", 7, undefined, "https://user:secret@app.example.com"])
      assert.deepEqual(wire(() => validateTonConnectManifest({ ...good, url })), [3, "App manifest contains invalid app url"], JSON.stringify(url));
    assert.deepEqual(wire(() => validateTonConnectManifest({ ...good, name: " " })), [3, "App manifest content error"]);
    assert.deepEqual(wire(() => validateTonConnectManifest(null)), [3, "App manifest content error"]);
    assert.ok(!JSON.stringify(wire(() => validateTonConnectManifest({ ...good, url: "https://user:secret@app.example.com" }))).includes("secret"), "no URL or credential on the wire");
    // Exact connect_error shape, positive id: id 0 was read as "id is missing".
    assert.equal(TON_CONNECT_FIRST_EVENT_ID, 1);
    assert.deepEqual(connectErrorEvent(TON_CONNECT_FIRST_EVENT_ID, 3, "App manifest contains invalid app url"),
      { event: "connect_error", id: 1, payload: { code: 3, message: "App manifest contains invalid app url" } });
    assert.deepEqual(connectErrorEvent(TON_CONNECT_FIRST_EVENT_ID, 2, "App manifest not found"),
      { event: "connect_error", id: 1, payload: { code: 2, message: "App manifest not found" } });
  });
  it("a proof domain is a plain https hostname only", () => {
    assert.equal(tonProofDomain("https://App.Example.com/path"), "app.example.com");
    for (const bad of ["https://app.example.com:8443", "https://127.0.0.1", "https://localhost", "http://app.example.com", `https://${"a".repeat(130)}.com`])
      assert.equal(code(() => tonProofDomain(bad)), 1, bad);
  });
});

describe("TON Connect events, RPC and sendTransaction structure", () => {
  it("builds the connect reply the spec asks for, features and all", () => {
    const event = buildConnectEvent({
      id: 0,
      account: { address: `0:${"b".repeat(64)}`, publicKey: "c".repeat(64), walletStateInit: "te6ccg==", friendly: OWN },
      proof: { timestamp: 123, domain: { lengthBytes: 11, value: "example.com" }, signature: "c2ln", payload: "p" },
      unknownItems: ["something_new"],
      platform: "browser",
    }) as { event: string; id: number; payload: { items: Record<string, unknown>[]; device: Record<string, unknown> } };
    assert.equal(event.event, "connect");
    assert.deepEqual(event.payload.items[0], { name: "ton_addr", address: `0:${"b".repeat(64)}`, network: "-239", publicKey: "c".repeat(64), walletStateInit: "te6ccg==" });
    assert.equal((event.payload.items[1]!.proof as { timestamp: unknown }).timestamp, 123, "number, not the spec text's string");
    assert.deepEqual(event.payload.items[2], { name: "something_new", error: { code: 400, message: "Not supported by SolPortal beta." } });
    assert.deepEqual(event.payload.device, { platform: "browser", appName: "solportal", appVersion: "beta", maxProtocolVersion: 2, features: TON_CONNECT_FEATURES });
    assert.deepEqual(TON_CONNECT_FEATURES, [{ name: "SendTransaction", maxMessages: 4, extraCurrencySupported: false }, { name: "SignData", types: ["text"] }], "text only, never binary/cell");
    assert.deepEqual(connectErrorEvent(0, 300, "no"), { event: "connect_error", id: 0, payload: { code: 300, message: "no" } });
    assert.deepEqual(disconnectEvent(2), { event: "disconnect", id: 2, payload: {} });
    assert.deepEqual(rpcResult("7", "boc"), { result: "boc", id: "7" });
    assert.deepEqual(rpcError("7", 300, "no"), { error: { code: 300, message: "no" }, id: "7" });
  });

  it("RPC ids are numeric strings and strictly increasing", () => {
    assert.deepEqual(parseTonConnectRpc({ method: "disconnect", params: [], id: "3" }), { method: "disconnect", params: [], id: "3" });
    for (const bad of [{ method: "x", params: [], id: 3 }, { method: "x", params: [1], id: "3" }, { method: "x", id: "3" }, null])
      assert.equal(parseTonConnectRpc(bad), null);
    assert.ok(rpcIdIsFresh(null, "0"));
    assert.ok(rpcIdIsFresh("9", "10"));
    assert.ok(!rpcIdIsFresh("10", "10"));
    assert.ok(!rpcIdIsFresh("10", "9"));
  });

  it("acceptance: duplicate drops, flood caps at 4 queued + 1 active, disconnect bypasses", async () => {
    const rpc = (method: string, id: number) => ({ method, params: [], id: String(id) });
    const decide = (lastRpcId: string | null, method: string, id: number, pendingApprovals = 0) =>
      tonConnectRpcAcceptance({ lastRpcId, rpc: rpc(method, id), pendingApprovals });
    assert.equal(decide(null, "sendTransaction", 1), "queue");
    assert.equal(decide("1", "sendTransaction", 1), "drop", "same id twice");
    assert.equal(decide("5", "sendTransaction", 4), "drop", "older id after newer");
    assert.equal(decide("5", "disconnect", 5), "drop", "stale disconnect still drops");
    assert.equal(decide(null, "sendTransaction", 1, TON_CONNECT_MAX_PENDING_APPROVALS - 1), "queue");
    assert.equal(decide(null, "sendTransaction", 1, TON_CONNECT_MAX_PENDING_APPROVALS), "refuse-busy");
    assert.equal(decide(null, "signData", 1, 99), "refuse-busy");
    assert.equal(decide(null, "disconnect", 1, 99), "disconnect", "never capped");
    assert.equal(decide(null, "signMessage", 1, 99), "refuse-unsupported", "no queue slot for junk");

    // Host pattern: serialized check -> persist -> queue. Two concurrent
    // deliveries of one id queue exactly one approval; a flood queues the
    // cap and refuses the rest; disconnect during the flood still lands.
    const serial = createKeyedSerialChain();
    let lastRpcId: string | null = null;
    const queued: string[] = [];
    const refused: string[] = [];
    let disconnected = false;
    const accept = (method: string, id: number) => serial("session", async () => {
      const decision = tonConnectRpcAcceptance({
        lastRpcId, rpc: rpc(method, id), pendingApprovals: queued.length,
      });
      if (decision === "drop") return;
      await new Promise((r) => setTimeout(r, 1)); // persist window the race lived in
      lastRpcId = String(id);
      if (decision === "queue") queued.push(String(id));
      else if (decision === "disconnect") disconnected = true;
      else refused.push(String(id));
    });
    await Promise.all([accept("sendTransaction", 1), accept("sendTransaction", 1)]);
    assert.deepEqual(queued, ["1"], "one approval for one id, delivered twice at once");
    await Promise.all(Array.from({ length: 20 }, (_, i) => accept("sendTransaction", i + 2)));
    assert.equal(queued.length, TON_CONNECT_MAX_PENDING_APPROVALS, "flood bounded");
    assert.equal(refused.length, 20 - (TON_CONNECT_MAX_PENDING_APPROVALS - 1));
    await accept("disconnect", 100);
    assert.ok(disconnected, "disconnect processed during flood");
    assert.equal(lastRpcId, "100", "ids never regress");
    // A failed task does not poison the chain for the next delivery.
    await assert.rejects(serial("session", async () => { throw new Error("persist failed"); }));
    await accept("sendTransaction", 101);
    assert.equal(lastRpcId, "101");
  });

  it("verified-launch gate: only verified passes, every other verdict refuses", async () => {
    const launch = (state: string) => async () => ({ state, user: null, startParam: null }) as never;
    await requireVerifiedTelegramLaunch("no", launch("verified"));
    for (const state of ["absent", "invalid", "unavailable"])
      await assert.rejects(requireVerifiedTelegramLaunch("inside Telegram only", launch(state)), /inside Telegram only/, state);
    await assert.rejects(
      requireVerifiedTelegramLaunch("inside Telegram only", async () => { throw new Error("auth down"); }),
      /inside Telegram only/, "throwing verdict refuses, never proceeds");
  });

  const tx = (v: unknown) => () => parseSendTransaction([JSON.stringify(v)], OWN, 1000);
  const msg = { address: OWN, amount: "1000000000" };
  it("accepts plain and stateInit messages and refuses items, extra currencies, testnet and a wrong from", () => {
    const ok = parseSendTransaction([JSON.stringify({ valid_until: 2000, network: "-239", from: OWN, messages: [msg] })], OWN, 1000);
    assert.equal(ok.messages[0]!.amountNano, 1_000_000_000n);
    assert.equal(code(tx({ items: [], messages: [msg] })), 400);
    assert.equal(parseSendTransaction([JSON.stringify({ messages: [{ ...msg, stateInit: "te6ccg==" }] })], OWN).messages[0]!.stateInit, "te6ccg==", "signer checks the BoC and address");
    assert.equal(code(tx({ messages: [{ ...msg, stateInit: "" }] })), 1);
    assert.equal(code(tx({ messages: [{ ...msg, stateInit: 7 }] })), 1);
    assert.equal(code(tx({ messages: [{ ...msg, stateInit: "A".repeat(16388) }] })), 1);
    assert.equal(code(tx({ messages: [{ ...msg, extra_currency: { 1: "2" } }] })), 400);
    // Test Runner launch 1443: wrong network is a bad request, never 400.
    for (const network of ["-3", -239, -3, null, true, "mainnet"])
      assert.equal(code(tx({ network, messages: [msg] })), 1, `network ${JSON.stringify(network)}`);
    assert.equal(code(tx({ from: "UQAT3OD7z1oIW9VfKvYxjBe5FHytgET5pnlf88Ed-bCnVflu", messages: [msg] })), 1);
    assert.equal(code(tx({ messages: Array(5).fill(msg) })), 400);
    assert.equal(code(tx({ messages: [{ ...msg, amount: "1.5" }] })), 1);
    assert.equal(code(tx({ messages: [] })), 1);
  });

  it("requested expiry is exact to 900s, absent defaults to 120s, far-future is capped", () => {
    // Launch 1443: +180s (<5 min) and +600s (>5 min, the official-docs value) were
    // silently rewritten to +120s and the BoCs graded wrong. Both must stay exact.
    assert.equal(signedValidUntil(null, 1000), 1120, "absent keeps the plain-send default");
    assert.equal(signedValidUntil(1180, 1000), 1180, "<5 minutes exact");
    assert.equal(signedValidUntil(1300, 1000), 1300, "5 minutes exact");
    assert.equal(signedValidUntil(1600, 1000), 1600, ">5 minutes exact");
    assert.equal(signedValidUntil(1900, 1000), 1900, "900s boundary exact");
    assert.equal(signedValidUntil(1901, 1000), 1900, "one past the boundary caps");
    assert.equal(signedValidUntil(4600, 1000), 1900, "an hour-long app request caps, never refuses");
    assert.equal(signedValidUntil(0xffffffff, 1000), 1900, "uint32 max caps, never truncates");
    assert.equal(code(() => signedValidUntil(0x100000000, 1000)), 1, "past uint32 is a bad request");
    assert.equal(code(() => signedValidUntil(1060.5, 1000)), 1, "float");
    assert.equal(code(() => signedValidUntil(Number.NaN, 1000)), 1, "NaN");
    assert.equal(code(() => signedValidUntil(1000, 1000)), 1);
    assert.equal(code(() => signedValidUntil(1015, 1000)), 1, "within 15s, no grace");
    assert.equal(signedValidUntil(1016, 1000), 1016);
    // Parser refuses expiry before decode, balance or an approval sheet.
    for (const valid_until of [999, 1000, 1015])
      assert.equal(code(tx({ valid_until, messages: [msg] })), 1, `expired ${valid_until}`);
    assert.equal(parseSendTransaction([JSON.stringify({ valid_until: 1016, messages: [msg] })], OWN, 1000).validUntil, 1016);
    for (const valid_until of ["1060", 1060.5, null, 0, -5, 0x100000000, true])
      assert.equal(code(tx({ valid_until, messages: [msg] })), 1, `bad expiry ${JSON.stringify(valid_until)}`);
  });
});

describe("TON Connect session crypto and storage", () => {
  it("nacl.box round trip; tamper, wrong peer and a lying envelope all discard", () => {
    const wallet = newTonConnectKeyPair();
    const app = newTonConnectKeyPair();
    const other = newTonConnectKeyPair();
    const wire = encryptTonConnectMessage({ method: "disconnect", params: [], id: "1" }, app.secretKey, wallet.clientId);
    assert.deepEqual(decryptTonConnectMessage({ from: app.clientId, message: wire }, wallet.secretKey, app.clientId), { method: "disconnect", params: [], id: "1" });
    assert.equal(decryptTonConnectMessage({ from: other.clientId, message: wire }, wallet.secretKey, app.clientId), null, "envelope from anyone else");
    assert.equal(decryptTonConnectMessage({ from: app.clientId, message: wire }, wallet.secretKey, other.clientId), null, "wrong peer");
    const tampered = Buffer.from(wire, "base64");
    tampered[tampered.length - 1] ^= 1;
    assert.equal(decryptTonConnectMessage({ from: app.clientId, message: tampered.toString("base64") }, wallet.secretKey, app.clientId), null);
    assert.notEqual(encryptTonConnectMessage({ a: 1 }, app.secretKey, wallet.clientId), encryptTonConnectMessage({ a: 1 }, app.secretKey, wallet.clientId), "fresh nonce");
  });

  it("sessions seal under the master key, bound to their purpose", async () => {
    const mk = newMasterKey();
    const blob = await sealBlob(mk, "solportal.ton-connect.sessions.v1", "[{\"v\":1}]");
    assert.equal(await openBlob(mk, "solportal.ton-connect.sessions.v1", blob), "[{\"v\":1}]");
    await assert.rejects(openBlob(mk, "other-purpose", blob));
    await assert.rejects(openBlob(newMasterKey(), "solportal.ton-connect.sessions.v1", blob));
    assert.ok(!JSON.stringify(blob).includes("[{"));
  });

  it("idle sessions expire at 90 days and the list is capped", () => {
    const base = { v: 1, lastUsedAt: 0 } as TonConnectSession;
    const now = 100 * 24 * 60 * 60 * 1000;
    assert.equal(pruneTonConnectSessions([{ ...base, lastUsedAt: now }], now).length, 1);
    assert.equal(pruneTonConnectSessions([base], now).length, 0);
    assert.equal(pruneTonConnectSessions(Array.from({ length: 12 }, (_, i) => ({ ...base, lastUsedAt: now, manifestUrl: `https://a${i}.example/m.json` })), now).length, 10);
    // Same wallet + manifest, new client id per attempt: one row, newest wins; another wallet keeps its own.
    const app = { ...base, solAddress: "S", tonAddress: "T", manifestUrl: "https://app.example/m.json" };
    const deduped = pruneTonConnectSessions([
      { ...app, dAppId: "old", lastUsedAt: now - 1000 },
      { ...app, dAppId: "new", lastUsedAt: now },
      { ...app, dAppId: "other", solAddress: "S2", lastUsedAt: now },
    ], now);
    assert.deepEqual(deduped.map((s) => s.dAppId).sort(), ["new", "other"]);
  });
});
