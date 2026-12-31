// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { FakeRateStore, rateLimitIp, setRateStore, resetRateStoreCache } from "./rate-store.ts";
import { handleRpcProxy, resetRpcRateLimit } from "./rpc-proxy.server.ts";
import { handleFrameCheck, resetFrameCheck } from "./vela/frame-check.server.ts";
import { handleXrayRequest, resetXrayLimits } from "./vela/xray-api.server.ts";
import { handleSwapBuild } from "../routes/api/swap-build.ts";
import { handleSupport } from "../routes/api/support.ts";
import { handleDevnetFaucet, FAUCET_COOLDOWN_MS } from "../routes/api/devnet-faucet.ts";
import { Keypair } from "@solana/web3.js";

/**
 * Audit M2 limiter extras: every limiter key groups IPv6 clients by /64 so
 * one allocated prefix cannot spread across 2^64 addresses. IPv4 is unchanged.
 */
const originalKey = process.env.HELIUS_API_KEY;
const originalOrigins = process.env.RPC_ALLOWED_ORIGINS;
const originalSupport = process.env.SUPPORT_EMAIL;
const originalFaucet = process.env.DEVNET_FAUCET_SECRET;
const KEY = "test-secret-helius-key";
const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  setRateStore(null);
  resetRateStoreCache();
  resetRpcRateLimit();
  resetXrayLimits();
  resetFrameCheck();
  restore("HELIUS_API_KEY", originalKey);
  restore("RPC_ALLOWED_ORIGINS", originalOrigins);
  restore("SUPPORT_EMAIL", originalSupport);
  restore("DEVNET_FAUCET_SECRET", originalFaucet);
});

describe("rateLimitIp (M2 IPv6 /64 grouping)", () => {
  it("leaves IPv4 addresses unchanged", () => {
    assert.equal(rateLimitIp("1.2.3.4"), "1.2.3.4");
    assert.equal(rateLimitIp("255.255.255.255"), "255.255.255.255");
    assert.equal(rateLimitIp("unknown"), "unknown");
  });

  it("maps unparseable or invalid client IPs to a shared unknown key, not the raw value", () => {
    const unknown = "unknown";
    assert.equal(rateLimitIp("local"), unknown);
    assert.equal(rateLimitIp(""), unknown);
    assert.equal(rateLimitIp("   "), unknown);
    assert.equal(rateLimitIp("not-an-ip"), unknown);
    assert.equal(rateLimitIp("first-party"), unknown);
    const long = "x".repeat(500);
    assert.equal(rateLimitIp(long), unknown);
    assert.ok(rateLimitIp(long).length < 20, "the fallback key must stay short");
  });

  it("rejects invalid IPv4 octets, including in the ::ffff: mapped dotted form", () => {
    const unknown = "unknown";
    assert.equal(rateLimitIp("999.1.1.1"), unknown);
    assert.equal(rateLimitIp("1.2.3.256"), unknown);
    assert.equal(rateLimitIp("::ffff:999.1.1.1"), unknown);
    assert.equal(rateLimitIp("::ffff:1.2.3.256"), unknown);
    assert.equal(rateLimitIp("::ffff:1.2.3.4"), "1.2.3.4");
  });

  it("treats IPv4-mapped IPv6 as IPv4, not as an IPv6 /64", () => {
    assert.equal(rateLimitIp("::ffff:1.2.3.4"), "1.2.3.4");
    assert.equal(rateLimitIp("::FFFF:1.2.3.4"), "1.2.3.4");
    assert.equal(rateLimitIp("0:0:0:0:0:ffff:102:304"), "1.2.3.4");
  });

  it("groups IPv6 addresses by /64, ignoring the interface identifier", () => {
    const a = rateLimitIp("2001:db8:abcd:0012:1234:5678:9abc:def0");
    const b = rateLimitIp("2001:db8:abcd:12:0000::2");
    const c = rateLimitIp("2001:DB8:ABCD:12:ffff:ffff:ffff:ffff");
    assert.equal(a, b);
    assert.equal(b, c);
    assert.equal(a, "2001:db8:abcd:12::/64");
    assert.notEqual(rateLimitIp("2001:db8:abcd:13::1"), a);
  });

  it("strips zone IDs and accepts compressed IPv6", () => {
    assert.equal(rateLimitIp("fe80::1%eth0"), rateLimitIp("fe80::1"));
    assert.equal(rateLimitIp("fe80::1%eth0"), "fe80::/64");
    assert.equal(rateLimitIp("::1"), "::/64");
  });

  it("rpc, xray, frame-check, swap-build, support and the faucet key IPv6 clients by /64", async () => {
    const fake = new FakeRateStore();
    setRateStore(fake);
    const ip = "2001:db8:aaaa:1:abcd::9";
    const grouped = rateLimitIp(ip);
    assert.match(grouped, /\/64$/);

    process.env.HELIUS_API_KEY = KEY;
    process.env.RPC_ALLOWED_ORIGINS = EXT;
    const rpcFetch = (async () =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    await handleRpcProxy(
      new Request("https://app.solportalwallet.com/api/rpc", {
        method: "POST",
        headers: { origin: EXT, "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: ["AAAA"] }),
      }),
      { fetch: rpcFetch, now: () => 1_000_000 },
    );
    assert.ok(fake.calls.some((c) => c.method === "consume" && (c.ops ?? []).some((op) => op.key.includes(grouped) && !op.key.includes("abcd::9"))));

    fake.calls.length = 0;
    await handleXrayRequest(
      new Request(`https://app.solportalwallet.com/api/xray?address=${Keypair.generate().publicKey.toBase58()}`, {
        headers: { "x-forwarded-for": ip },
      }),
    );
    assert.ok(fake.calls.some((c) => (c.ops ?? []).some((op) => op.key.startsWith("xray:") && op.key.includes(grouped))));

    fake.calls.length = 0;
    await handleFrameCheck(
      new Request("https://app.solportalwallet.com/api/frame-check?url=https://example.com/", {
        headers: { "x-forwarded-for": ip, "sec-fetch-site": "same-origin" },
      }),
      { fetch: (async () => new Response(null, { status: 204 })) as typeof fetch, resolve: async () => ["93.184.215.14"], now: () => 3_000_000 },
    );
    assert.ok(fake.calls.some((c) => (c.ops ?? []).some((op) => op.key.includes(grouped) && op.key.startsWith("frame:"))));

    fake.calls.length = 0;
    await handleSwapBuild(
      new Request("https://app.solportalwallet.com/api/swap-build", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: "{}",
      }),
    );
    assert.ok(fake.calls.some((c) => (c.ops ?? []).some((op) => op.key.includes(grouped) && op.key.startsWith("swap:"))));

    fake.calls.length = 0;
    process.env.SUPPORT_EMAIL = "owner@example.com";
    const prev = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ success: true }), { status: 200 })) as typeof fetch;
    try {
      await handleSupport(
        new Request("https://app.solportalwallet.com/api/support", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": ip },
          body: JSON.stringify({ question: "How do I back up my wallet safely?" }),
        }),
      );
    } finally {
      globalThis.fetch = prev;
    }
    assert.ok(fake.calls.some((c) => (c.ops ?? []).some((op) => op.key.includes(grouped) && op.key.startsWith("support:"))));

    fake.calls.length = 0;
    process.env.DEVNET_FAUCET_SECRET = JSON.stringify(Array.from(Keypair.generate().secretKey));
    await handleDevnetFaucet(
      new Request("https://app.solportalwallet.com/api/devnet-faucet", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip, "sec-fetch-site": "same-origin" },
        body: JSON.stringify({ address: Keypair.generate().publicKey.toBase58() }),
      }),
      { now: () => 4_000_000, send: async () => { throw new Error("do not send"); } },
    );
    assert.ok(fake.calls.some((c) => c.method === "peek" && (c.ops ?? []).some((op) => op.key.includes(grouped) && op.windowMs === FAUCET_COOLDOWN_MS)));
  });
});
