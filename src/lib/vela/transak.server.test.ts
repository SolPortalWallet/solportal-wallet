// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { handleTransakSession, handleTransakStatus, resetTransakToken, transakConfig, TRANSAK_STAGING } from "@/lib/vela/transak.server";

const env = { TRANSAK_ENV: "staging", TRANSAK_API_KEY: "key-1", TRANSAK_API_SECRET: "secret-1" };
const address = Keypair.generate().publicKey.toBase58();

function req(body: unknown, ip = "203.0.113.9", headers: Record<string, string> = { "sec-fetch-site": "same-origin" }): Request {
  return new Request("https://app.solportalwallet.com/api/transak-session", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip, ...headers },
    body: JSON.stringify(body),
  });
}

type Call = { url: string; init: RequestInit };
function fakeFetch(widgetUrl = `${TRANSAK_STAGING.widgetOrigin}?apiKey=key-1&sessionId=abc`) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    if (String(url) === TRANSAK_STAGING.tokenUrl) {
      return Response.json({ data: { accessToken: "tok", expiresAt: Math.floor(Date.now() / 1000) + 7 * 86400 } });
    }
    return Response.json({ data: { widgetUrl } });
  }) as typeof fetch;
  return { fn, calls };
}

beforeEach(() => resetTransakToken());

test("config is off unless TRANSAK_ENV=staging with key and secret", () => {
  assert.equal(transakConfig({}), null);
  assert.equal(transakConfig({ ...env, TRANSAK_ENV: "production" }), null);
  assert.equal(transakConfig({ ...env, TRANSAK_API_SECRET: "" }), null);
  assert.deepEqual(transakConfig(env), { apiKey: "key-1", apiSecret: "secret-1", referrerDomain: "app.solportalwallet.com" });
});

test("status never exposes keys", async () => {
  const text = await handleTransakStatus({ env }).text();
  assert.ok(!text.includes("key-1") && !text.includes("secret-1"));
  assert.equal(JSON.parse(text).enabled, true);
});

test("off returns 503", async () => {
  const res = await handleTransakSession(req({ address, usd: 25 }), { env: {} });
  assert.equal(res.status, 503);
});

test("creates a staging widget URL; secret goes only to the token call", async () => {
  const { fn, calls } = fakeFetch();
  const res = await handleTransakSession(req({ address, usd: 25 }), { env, fetch: fn });
  assert.equal(res.status, 200);
  assert.match((await res.json()).widgetUrl, /^https:\/\/global-stg\.transak\.com/);
  assert.equal(calls.length, 2);
  const session = calls[1]!;
  assert.equal(session.url, TRANSAK_STAGING.sessionUrl);
  const headers = session.init.headers as Record<string, string>;
  assert.equal(headers["access-token"], "tok");
  assert.equal(headers["x-user-ip"], undefined, "spoofable x-forwarded-for is never forwarded (M7)");
  assert.ok(!JSON.stringify(session.init).includes("secret-1"));
  const params = JSON.parse(String(session.init.body)).widgetParams;
  assert.equal(params.walletAddress, address);
  assert.equal(params.network, "solana");
  assert.equal(params.cryptoCurrencyCode, "SOL");
  assert.equal(params.fiatAmount, 25);
});

test("reuses the partner token", async () => {
  const { fn, calls } = fakeFetch();
  await handleTransakSession(req({ address, usd: 25 }, "203.0.113.10"), { env, fetch: fn });
  await handleTransakSession(req({ address, usd: 50 }, "203.0.113.10"), { env, fetch: fn });
  assert.equal(calls.filter((c) => c.url === TRANSAK_STAGING.tokenUrl).length, 1);
});

test("rejects bad address and amount", async () => {
  const { fn } = fakeFetch();
  assert.equal((await handleTransakSession(req({ address: "nope", usd: 25 }), { env, fetch: fn })).status, 400);
  assert.equal((await handleTransakSession(req({ address, usd: 0 }), { env, fetch: fn })).status, 400);
  assert.equal((await handleTransakSession(req({ address, usd: 999_999 }), { env, fetch: fn })).status, 400);
});

test("refuses a widget URL that is not Transak staging", async () => {
  const { fn } = fakeFetch("https://evil.example/?x=1");
  const res = await handleTransakSession(req({ address, usd: 25 }, "203.0.113.11"), { env, fetch: fn });
  assert.equal(res.status, 502);
});

test("rate limits per IP", async () => {
  const { fn } = fakeFetch();
  let last = 200;
  for (let i = 0; i < 12; i++) last = (await handleTransakSession(req({ address, usd: 25 }, "198.51.100.7"), { env, fetch: fn })).status;
  assert.equal(last, 429);
});

test("a cross-site POST is refused 403 before Transak is contacted (M-01)", async () => {
  const { fn, calls } = fakeFetch();
  const crossSite = await handleTransakSession(
    req({ address, usd: 25 }, "203.0.113.20", { "sec-fetch-site": "cross-site", origin: "https://evil.example" }),
    { env, fetch: fn },
  );
  assert.equal(crossSite.status, 403);
  const bare = await handleTransakSession(req({ address, usd: 25 }, "203.0.113.21", {}), { env, fetch: fn });
  assert.equal(bare.status, 403, "no browser headers at all is refused too");
  assert.equal(calls.length, 0, "Transak is never contacted");
});
