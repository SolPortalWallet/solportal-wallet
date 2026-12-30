// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Audit 2026-12-16: bounded POST bodies. No network, no funds, stubbed sends. */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { readBoundedBody } from "./bounded-body.server.ts";
import { handleClientError, noteClientErrorHit, CLIENT_ERROR_MAX_BODY_BYTES } from "../../routes/api/client-error.ts";
import { handleSupport, SUPPORT_MAX_BODY_BYTES, SUPPORT_MAX_PER_WINDOW } from "../../routes/api/support.ts";
import { handleSwapBuild, SWAP_BUILD_MAX_BODY_BYTES } from "../../routes/api/swap-build.ts";
import { handleDevnetFaucet, FAUCET_MAX_BODY_BYTES } from "../../routes/api/devnet-faucet.ts";
import { handleTransakSession, TRANSAK_MAX_BODY_BYTES } from "./transak.server.ts";
import { handleTonSend, TON_SEND_MAX_BODY_BYTES, TON_SEND_MAX_BODY_CHARS } from "./ton-send.server.ts";

const post = (path: string, body: string, ip: string, headers: Record<string, string> = {}) =>
  new Request(`https://app.solportalwallet.com${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip, "sec-fetch-site": "same-origin", ...headers },
    body,
  });

/** A streamed request with no Content-Length; counts chunks pulled and cancellation. */
function streamed(chunks: string[], headers: Record<string, string> = {}) {
  const state = { pulled: 0, cancelled: false };
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i >= chunks.length) return controller.close();
      state.pulled++;
      controller.enqueue(new TextEncoder().encode(chunks[i++]!));
    },
    cancel() {
      state.cancelled = true;
    },
  }, { highWaterMark: 0 });
  const request = new Request("https://app.solportalwallet.com/api/support", {
    method: "POST",
    headers,
    body: stream,
    duplex: "half",
  } as RequestInit);
  return { request, state };
}

describe("readBoundedBody", () => {
  it("exact boundary passes, one byte over is too-large, cap counts bytes not characters", async () => {
    assert.deepEqual(await readBoundedBody(post("/x", "a".repeat(100), "198.51.100.1"), 100), { ok: true, text: "a".repeat(100) });
    assert.deepEqual(await readBoundedBody(post("/x", "a".repeat(101), "198.51.100.1"), 100), { ok: false, reason: "too-large" });
    // 34 euro signs = 102 UTF-8 bytes.
    assert.deepEqual(await readBoundedBody(post("/x", "€".repeat(34), "198.51.100.1"), 100), { ok: false, reason: "too-large" });
    assert.equal((await readBoundedBody(post("/x", "€".repeat(33), "198.51.100.1"), 100)).ok, true);
  });

  it("declared Content-Length over the cap is refused before reading", async () => {
    const { request, state } = streamed(["x".repeat(50)], { "content-length": "999999" });
    assert.deepEqual(await readBoundedBody(request, 100), { ok: false, reason: "too-large" });
    assert.equal(state.pulled, 0);
  });

  it("missing or lying Content-Length: the stream is cancelled the moment it passes the cap", async () => {
    for (const headers of [{}, { "content-length": "10" }, { "content-length": "not-a-number" }] as Array<Record<string, string>>) {
      const { request, state } = streamed(["a".repeat(60), "b".repeat(60), "c".repeat(60), "d".repeat(60)], headers);
      assert.deepEqual(await readBoundedBody(request, 100), { ok: false, reason: "too-large" });
      assert.equal(state.cancelled, true);
      assert.ok(state.pulled <= 3, `stopped early, pulled ${state.pulled}`);
    }
  });

  it("empty body reads as empty; a broken stream is unreadable, not a throw", async () => {
    assert.deepEqual(await readBoundedBody(new Request("https://app.solportalwallet.com/x", { method: "POST" }), 100), { ok: true, text: "" });
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("dropped"));
      },
    });
    const request = new Request("https://app.solportalwallet.com/x", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    assert.deepEqual(await readBoundedBody(request, 100), { ok: false, reason: "unreadable" });
  });
});

describe("client-error hits map", () => {
  it("window limit holds, expired windows are pruned, rotating IPs cannot pass the hard bound", () => {
    const map = new Map<string, { n: number; t: number }>();
    for (let i = 0; i < 20; i++) assert.equal(noteClientErrorHit(map, "a", 1_000, 3), true);
    assert.equal(noteClientErrorHit(map, "a", 1_000, 3), false, "21st in the window");
    assert.equal(noteClientErrorHit(map, "b", 1_000, 3), true);
    assert.equal(noteClientErrorHit(map, "c", 1_000, 3), true);
    for (let i = 0; i < 500; i++) assert.equal(noteClientErrorHit(map, `rotating-${i}`, 2_000, 3), false);
    assert.equal(map.size, 3, "never above the bound");
    // After the window, expired slots are reclaimed instead of locking everyone out.
    assert.equal(noteClientErrorHit(map, "fresh", 1_000 + 60_000, 3), true);
    assert.ok(map.size <= 3);
    assert.equal(noteClientErrorHit(map, "a", 1_000 + 60_000, 3), true, "an expired window starts again");
  });

  it("route: legit report 204, oversize 413 with nothing logged, malformed/null/empty quiet 204", async () => {
    const logs: string[] = [];
    const real = console.error;
    console.error = (...args: unknown[]) => logs.push(args.join(" "));
    try {
      const legit = JSON.stringify({ message: "boom", stack: "at x (app.js:1:1)", url: "/market" });
      assert.equal((await handleClientError(post("/api/client-error", legit, "198.51.100.10"))).status, 204);
      assert.equal(logs.length, 1);
      const huge = JSON.stringify({ message: "SECRET-MARKER", stack: "x".repeat(CLIENT_ERROR_MAX_BODY_BYTES) });
      assert.equal((await handleClientError(post("/api/client-error", huge, "198.51.100.11"))).status, 413);
      for (const [i, body] of ["{not json", "null", "[1,2]", ""].entries()) {
        assert.equal((await handleClientError(post("/api/client-error", body, `198.51.100.${12 + i}`))).status, 204);
      }
      assert.equal(logs.length, 1, "no oversize or malformed body was logged");
      assert.ok(!logs.join(" ").includes("SECRET-MARKER"));
    } finally {
      console.error = real;
    }
  });
});

describe("bounded routes", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.SUPPORT_EMAIL;
    delete process.env.DEVNET_FAUCET_SECRET;
  });

  it("support: rate limit counts attempts before parsing, so malformed floods end in 429", async () => {
    process.env.SUPPORT_EMAIL = "inbox@example.test";
    delete process.env.RESEND_API_KEY;
    globalThis.fetch = (async () => new Response('{"success":true}')) as unknown as typeof fetch;
    for (let i = 0; i < SUPPORT_MAX_PER_WINDOW; i++) {
      assert.equal((await handleSupport(post("/api/support", "{not json", "198.51.100.20"))).status, 400);
    }
    // Even a valid (or oversized) next body is refused without being parsed.
    assert.equal((await handleSupport(post("/api/support", JSON.stringify({ question: "my swap is stuck please" }), "198.51.100.20"))).status, 429);
    assert.equal((await handleSupport(post("/api/support", "x".repeat(SUPPORT_MAX_BODY_BYTES + 1), "198.51.100.20"))).status, 429);
  });

  it("support: oversize 413, null 400, a long legitimate transcript still sends", async () => {
    process.env.SUPPORT_EMAIL = "inbox@example.test";
    delete process.env.RESEND_API_KEY;
    const sent: string[] = [];
    globalThis.fetch = (async (_u: string, init: RequestInit) => {
      sent.push(String(init.body));
      return new Response('{"success":true}');
    }) as unknown as typeof fetch;
    const huge = JSON.stringify({ question: "help me please", transcript: "x".repeat(SUPPORT_MAX_BODY_BYTES) });
    const res = await handleSupport(post("/api/support", huge, "198.51.100.21"));
    assert.equal(res.status, 413);
    assert.match((await res.json()).error, /too long/);
    assert.equal((await handleSupport(post("/api/support", "null", "198.51.100.22"))).status, 400);
    // 60 full chat rounds of 500-character lines plus the largest fields.
    // Spaced words, not one long run: a 500-char unbroken run is now refused as secret-shaped.
    const line = (word: string, n: number) => Array.from({ length: n }, () => word).join(" ");
    const transcript = Array.from({ length: 60 }, () => `User: ${line("question", 55)}\nBot: ${line("answer", 45)}`).join("\n");
    const legit = JSON.stringify({ question: line("hmm", 380), contact: "me@example.test", topic: "Swap", wallet: "1".repeat(44), transcript, website: "" });
    assert.ok(new TextEncoder().encode(legit).byteLength < SUPPORT_MAX_BODY_BYTES);
    assert.equal((await handleSupport(post("/api/support", legit, "198.51.100.23"))).status, 200);
    assert.equal(sent.length, 1);
  });

  it("swap-build: largest valid-shaped body is far under the cap; boundary 400, oversize 413", async () => {
    const largest = JSON.stringify({
      flow: "stake", inputMint: "1".repeat(44), outputMint: "2".repeat(44),
      amount: "9".repeat(20), slippageBps: 1000, userPublicKey: "3".repeat(44),
    });
    assert.equal(largest.length, 249);
    assert.ok(largest.length * 8 < SWAP_BUILD_MAX_BODY_BYTES);
    // Invalid mints, so nothing reaches the builder: the point is no 413.
    assert.equal((await handleSwapBuild(post("/api/swap-build", largest, "198.51.100.30"))).status, 400);
    const boundary = largest.padEnd(SWAP_BUILD_MAX_BODY_BYTES, " ");
    assert.equal((await handleSwapBuild(post("/api/swap-build", boundary, "198.51.100.30"))).status, 400);
    assert.equal((await handleSwapBuild(post("/api/swap-build", `${boundary} `, "198.51.100.30"))).status, 413);
    assert.equal((await handleSwapBuild(post("/api/swap-build", "", "198.51.100.30"))).status, 400);
    assert.equal((await handleSwapBuild(post("/api/swap-build", "{}", "198.51.100.30", { "content-length": "999999" }))).status, 413);
  });

  it("faucet: legit address sends through the stub, oversize 413 never sends, malformed 400", async () => {
    process.env.DEVNET_FAUCET_SECRET = JSON.stringify([...Keypair.generate().secretKey]);
    let sends = 0;
    const deps = { send: async () => { sends++; return "sig"; } };
    const legit = JSON.stringify({ address: Keypair.generate().publicKey.toBase58() });
    assert.ok(legit.length <= 58 && legit.length < FAUCET_MAX_BODY_BYTES);
    assert.equal((await handleDevnetFaucet(post("/api/devnet-faucet", legit, "198.51.100.40"), deps)).status, 200);
    assert.equal((await handleDevnetFaucet(post("/api/devnet-faucet", "x".repeat(FAUCET_MAX_BODY_BYTES + 1), "198.51.100.41"), deps)).status, 413);
    assert.equal((await handleDevnetFaucet(post("/api/devnet-faucet", "{no", "198.51.100.42"), deps)).status, 400);
    assert.equal(sends, 1);
  });

  it("transak: oversize 413 before any upstream call, malformed keeps 400", async () => {
    const env = { TRANSAK_ENV: "staging", TRANSAK_API_KEY: "k", TRANSAK_API_SECRET: "s" };
    let calls = 0;
    const deps = { env, fetch: (async () => { calls++; return new Response("{}"); }) as unknown as typeof fetch };
    const head = { "sec-fetch-site": "same-origin" };
    assert.equal((await handleTransakSession(post("/api/transak-session", "x".repeat(TRANSAK_MAX_BODY_BYTES + 1), "198.51.100.50", head), deps)).status, 413);
    assert.equal((await handleTransakSession(post("/api/transak-session", "{no", "198.51.100.50", head), deps)).status, 400);
    assert.equal(calls, 0);
  });

  it("ton-send: the 16,384-character contract is exact, multibyte included; streamed overflow 413", async () => {
    const head = { "sec-fetch-site": "same-origin" };
    const deps = { env: {}, fetch: (async () => { throw new Error("must not reach Toncenter"); }) as unknown as typeof fetch };
    const sized = (chars: number, fill: string) => {
      const shell = JSON.stringify({ action: "junk", pad: "" });
      return JSON.stringify({ action: "junk", pad: fill.repeat(chars - shell.length) });
    };
    // Exactly at the old character cap in 3-byte characters: accepted by the
    // bound (then refused as a junk action), never a new 413 for a real send.
    const multibyte = sized(TON_SEND_MAX_BODY_CHARS, "€");
    assert.equal(multibyte.length, TON_SEND_MAX_BODY_CHARS);
    assert.ok(new TextEncoder().encode(multibyte).byteLength <= TON_SEND_MAX_BODY_BYTES);
    assert.equal((await handleTonSend(post("/api/ton-send", multibyte, "198.51.100.60", head), deps)).status, 400);
    assert.equal((await handleTonSend(post("/api/ton-send", sized(TON_SEND_MAX_BODY_CHARS + 1, "x"), "198.51.100.60", head), deps)).status, 413);
    const res = await handleTonSend(post("/api/ton-send", "x".repeat(TON_SEND_MAX_BODY_BYTES + 1), "198.51.100.60", head), deps);
    assert.equal(res.status, 413);
    assert.deepEqual(await res.json(), { error: "Too large." });
    assert.equal((await handleTonSend(post("/api/ton-send", "{no", "198.51.100.60", head), deps)).status, 400);
  });
});
