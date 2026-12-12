// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleImageProxy, sniffImageType, IMAGE_MAX_BYTES } from "./image-proxy.server.ts";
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

  it("rate-limits one IP", async () => {
    const { fn } = fetchSeq({ "https://cdn.example.com/a.png": () => new Response(PNG as BodyInit) });
    for (let i = 0; i < 300; i++) assert.equal((await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: fn, resolve, now: 1_000_000 })).status, 200);
    assert.equal((await handleImageProxy(req("https://cdn.example.com/a.png"), { fetch: fn, resolve, now: 1_000_000 })).status, 429);
  });

  it("dynamic remote-art components use the helper", () => {
    for (const f of ["ui", "explore-ui", "home", "sheets", "stake-view", "telegram-market", "token-check-ui", "ton-connect-host", "ton-nfts-view", "market-board", "market-view", "news-section"]) {
      const s = readFileSync(new URL(`../../components/vela/${f}.tsx`, import.meta.url), "utf8");
      assert.match(s, /privateImageSrc/, f);
      assert.match(s, /referrerPolicy="no-referrer"/, f);
    }
  });
});
