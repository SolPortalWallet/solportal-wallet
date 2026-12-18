// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  handleImageProxy, sniffImageType, imageProxyRateOps, IMAGE_MAX_BYTES,
  IMAGE_GLOBAL_PER_DAY, IMAGE_GLOBAL_PER_HOUR, IMAGE_GLOBAL_PER_MIN,
  IMAGE_IP_PER_HOUR, IMAGE_IP_PER_MIN, IMAGE_HOUR_MS, IMAGE_DAY_MS,
} from "./image-proxy.server.ts";
import { privateImageSrc } from "./private-image.ts";
import { getRateStore } from "@/lib/rate-store";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const resolve = async (h: string) => {
  if (h === "evil.example.com") return ["10.0.0.5"];
  if (h.endsWith(".example.com")) return ["93.184.215.14"];
  throw new Error("ENOTFOUND");
};
const req = (u: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin", "x-vercel-forwarded-for": "203.0.114.8" }) =>
  new Request(`https://app.solportalwallet.com/api/image?u=${encodeURIComponent(u)}`, { headers });
function fetchSeq(replies: Record<string, () => Response>) {
  const seen: string[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(init?.redirect, "manual");
    const u = String(input); seen.push(u);
    if (!replies[u]) throw new Error(`unexpected ${u}`);
    return replies[u]!();
  }) as typeof fetch;
  return { fn, seen };
}

describe("image privacy", () => {
  beforeEach(() => getRateStore().reset("imageproxy:"));

  it("proxies only plain https, leaves local/data/blob alone", () => {
    assert.equal(privateImageSrc("https://cdn.example.com/a.png?x=1"), "/api/image?u=https%3A%2F%2Fcdn.example.com%2Fa.png%3Fx%3D1");
    assert.equal(privateImageSrc("/tokens/ton.svg"), "/tokens/ton.svg");
    assert.equal(privateImageSrc("data:image/png;base64,x"), "data:image/png;base64,x");
    assert.equal(privateImageSrc("blob:https://app/x"), "blob:https://app/x");
    for (const bad of ["http://cdn.example.com/a.png", "//cdn.example.com/a.png", "https://u@cdn.example.com/a.png", "https://cdn.example.com:8443/a.png", "javascript:x", "data:text/html,x"])
      assert.equal(privateImageSrc(bad), null, bad);
  });

  it("sniffs bytes, refuses HTML disguised as an image", () => {
    assert.equal(sniffImageType(PNG), "image/png");
    assert.equal(sniffImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), "image/svg+xml");
    assert.equal(sniffImageType(new TextEncoder().encode("<html><svg></svg></html>")), null);
    assert.equal(sniffImageType(new TextEncoder().encode("not an image")), null);
  });

  it("serves cached, nosniff, sandboxed bytes and ignores upstream content type", async () => {
    const { fn } = fetchSeq({ "https://cdn.example.com/a.png": () => new Response(PNG as BodyInit, { headers: { "content-type": "text/html" } }) });
    const r = await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: fn, resolve });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.match(r.headers.get("content-security-policy")!, /sandbox/);
    assert.match(r.headers.get("cache-control")!, /s-maxage=604800/);
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()), PNG);
  });

  it("refuses cross-site, private, odd-port and credentialed targets before fetching", async () => {
    const { fn, seen } = fetchSeq({});
    assert.equal((await handleImageProxy(req("https://cdn.example.com/a.png", { "sec-fetch-site": "cross-site" }), { fetch: fn, resolve })).status, 403);
    for (const u of ["https://evil.example.com/a.png", "https://127.0.0.1/a.png", "https://cdn.example.com:8443/a.png", "https://u@cdn.example.com/a.png", "http://cdn.example.com/a.png"])
      assert.equal((await handleImageProxy(req(u), { fetch: fn, resolve })).status, 400, u);
    assert.deepEqual(seen, []);
  });

  it("re-checks redirects, caps chains, size and non-images", async () => {
    const evil = fetchSeq({ "https://cdn.example.com/a.png": () => new Response(null, { status: 302, headers: { location: "https://evil.example.com/x.png" } }) });
    assert.equal((await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: evil.fn, resolve })).status, 400);
    assert.deepEqual(evil.seen, ["https://cdn.example.com/a.png"]);
    const loop = fetchSeq({ "https://cdn.example.com/a.png": () => new Response(null, { status: 302, headers: { location: "/a.png" } }) });
    assert.equal((await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: loop.fn, resolve })).status, 502);
    assert.equal(loop.seen.length, 4);
    const big = fetchSeq({ "https://cdn.example.com/a.png": () => new Response(new Uint8Array(IMAGE_MAX_BYTES + 1) as BodyInit) });
    assert.equal((await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: big.fn, resolve })).status, 415);
    const html = fetchSeq({ "https://cdn.example.com/a.png": () => new Response("<html>hi</html>", { headers: { "content-type": "image/png" } }) });
    assert.equal((await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: html.fn, resolve })).status, 415);
  });

  it("rate-limits one IP with graceful art, no upstream fetch and no caching", async () => {
    const { fn, seen } = fetchSeq({ "https://cdn.example.com/a.png": () => new Response(PNG as BodyInit) });
    for (let i = 0; i < 300; i++) assert.equal((await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: fn, resolve, now: 1_000_000 })).status, 200);
    const denied = await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: fn, resolve, now: 1_000_000 });
    // Honest 429, renderable body: the HTML standard has img ignore the
    // response status when deciding whether the body is a valid image.
    assert.equal(denied.status, 429);
    assert.equal(denied.headers.get("content-type"), "image/svg+xml");
    assert.equal(denied.headers.get("cache-control"), "no-store");
    assert.equal(denied.headers.get("x-solportal-image-fallback"), "rate-limited");
    assert.ok(Number(denied.headers.get("retry-after")) >= 1);
    const tile = await denied.text();
    assert.match(tile, /^<svg /);
    assert.ok(!tile.includes("cdn.example.com"), "the tile carries nothing from the requested URL");
    assert.ok(tile.length < 512);
    assert.equal(seen.length, 300, "a denied miss fetches nothing upstream");
  });

  it("miss ceilings are exact: minute kept, IP hour cut, global hour and day added", () => {
    assert.deepEqual(imageProxyRateOps("203.0.114.8"), [
      { key: "imageproxy:global", limit: 3_000, windowMs: 60_000 },
      { key: "imageproxy:global:hour", limit: 15_000, windowMs: 3_600_000 },
      { key: "imageproxy:global:day", limit: 60_000, windowMs: 86_400_000 },
      { key: "imageproxy:203.0.114.8", limit: 300, windowMs: 60_000 },
      { key: "imageproxy:hour:203.0.114.8", limit: 1_200, windowMs: 3_600_000 },
    ]);
    assert.equal(IMAGE_MAX_BYTES, 3 * 1024 * 1024, "NFT art cap is not cut blind");
    // The documented worst-case egress, recomputed: 3 MiB a miss.
    const gib = (misses: number) => (misses * IMAGE_MAX_BYTES) / 1024 ** 3;
    assert.ok(Math.abs(gib(IMAGE_GLOBAL_PER_MIN * 60) - 527.3) < 0.1, "before: 527 GiB/hour");
    assert.ok(Math.abs(gib(IMAGE_GLOBAL_PER_MIN * 60 * 24) / 1024 - 12.4) < 0.1, "before: 12.4 TiB/day");
    assert.ok(Math.abs(gib(IMAGE_GLOBAL_PER_HOUR) - 43.9) < 0.1);
    assert.ok(Math.abs(gib(IMAGE_GLOBAL_PER_DAY) - 175.8) < 0.1);
    assert.ok(Math.abs(gib(IMAGE_IP_PER_HOUR) - 3.5) < 0.1);
    assert.equal(IMAGE_IP_PER_MIN, 300);
  });

  it("a legit screen-shaped cold burst still passes", async () => {
    const { fn } = fetchSeq({ "https://cdn.example.com/a.png": () => new Response(PNG as BodyInit) });
    // One cold minute: 80-coin Market + 24-item NFT page + 12 headlines +
    // 40 trending, then every Telegram failure retried twice over.
    const minute = 80 + 24 + 12 + 40 + 40;
    assert.ok(minute < IMAGE_IP_PER_MIN);
    for (let i = 0; i < minute; i++) {
      const r = await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: fn, resolve, now: 2_000_000 });
      assert.equal(r.headers.get("content-type"), "image/png", `miss ${i} should be real art`);
    }
    // And a heavy cold hour of about 900 misses fits the cut IP hour.
    assert.ok(900 < IMAGE_IP_PER_HOUR);
    await getRateStore().consume(2_000_000, [{ key: "imageproxy:hour:203.0.114.8", limit: IMAGE_IP_PER_HOUR, windowMs: IMAGE_HOUR_MS, n: 900 - minute }]);
    const r = await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: fn, resolve, now: 2_000_000 + 61_000 });
    assert.equal(r.headers.get("content-type"), "image/png");
  });

  it("spent IP hour, global hour or global day each deny a fresh caller, charging nothing", async () => {
    const now = 3_000_000;
    const { fn, seen } = fetchSeq({ "https://cdn.example.com/a.png": () => new Response(PNG as BodyInit) });
    const spend = (key: string, limit: number, windowMs: number) => getRateStore().consume(now, [{ key, limit, windowMs, n: limit }]);
    const cases: Array<[string, number, number]> = [
      ["imageproxy:hour:203.0.114.8", IMAGE_IP_PER_HOUR, IMAGE_HOUR_MS],
      ["imageproxy:global:hour", IMAGE_GLOBAL_PER_HOUR, IMAGE_HOUR_MS],
      ["imageproxy:global:day", IMAGE_GLOBAL_PER_DAY, IMAGE_DAY_MS],
    ];
    for (const [key, limit, windowMs] of cases) {
      getRateStore().reset("imageproxy:");
      assert.equal((await spend(key, limit, windowMs)).ok, true, key);
      const denied = await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: fn, resolve, now });
      assert.equal(denied.status, 429, key);
      assert.equal(denied.headers.get("x-solportal-image-fallback"), "rate-limited", key);
      // Atomic: the denial charged no other counter.
      const peek = await getRateStore().peek(now, [{ key: "imageproxy:203.0.114.8", limit: IMAGE_IP_PER_MIN, windowMs: 60_000 }]);
      assert.equal(peek.remaining, IMAGE_IP_PER_MIN - 1, `${key} denial must not charge the IP minute`);
    }
    assert.deepEqual(seen, [], "no ceiling denial reaches the issuer");
    // A different IP is not punished for one IP's spent hour.
    getRateStore().reset("imageproxy:");
    await spend("imageproxy:hour:203.0.114.8", IMAGE_IP_PER_HOUR, IMAGE_HOUR_MS);
    const other = await handleImageProxy(
      req("https://cdn.example.com/a.png", { "sec-fetch-site": "same-origin", "x-vercel-forwarded-for": "198.51.100.9" }),
      { fetch: fn, resolve, now },
    );
    assert.equal(other.headers.get("content-type"), "image/png");
  });

  it("dynamic remote-art components use the helper", () => {
    for (const f of ["ui", "explore-ui", "home", "sheets", "stake-view", "telegram-market", "token-check-ui", "ton-connect-host", "ton-nfts-view", "market-board", "market-view", "news-section"]) {
      const s = readFileSync(new URL(`../../components/vela/${f}.tsx`, import.meta.url), "utf8");
      assert.match(s, /privateImageSrc/, f);
      assert.match(s, /referrerPolicy="no-referrer"/, f);
    }
  });
});
