// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleFrameCheck, hostIsSafe, isPrivateAddress, resetFrameCheck, frameCheckUrl, FRAME_RATE_LIMIT } from "@/lib/vela/frame-check.server";

const PUBLIC = "93.184.215.14";
const resolveMap = (m: Record<string, string[]>) => async (h: string) => {
  if (!m[h]) throw new Error("ENOTFOUND");
  return m[h]!;
};
const req = (target: string, ip = "1.2.3.4") =>
  new Request(`https://app.solportalwallet.com/api/frame-check?url=${encodeURIComponent(target)}`, { headers: { "x-forwarded-for": ip, "sec-fetch-site": "same-origin" } });

function fetchSeq(replies: Record<string, () => Response>) {
  const seen: string[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(init?.redirect, "manual", "redirects must never be followed automatically");
    const u = String(input);
    seen.push(u);
    const r = replies[u];
    if (!r) throw new Error(`unexpected fetch ${u}`);
    return r();
  }) as typeof fetch;
  return { fn, seen };
}

describe("frame-check (M1 SSRF hardening)", () => {
  beforeEach(() => resetFrameCheck());

  it("classifies private and reserved addresses", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "not-an-ip"]) {
      assert.ok(isPrivateAddress(a), a);
    }
    for (const a of [PUBLIC, "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) assert.ok(!isPrivateAddress(a), a);
  });

  it("refuses hostnames that resolve to private addresses (DNS rebinding)", async () => {
    const resolve = resolveMap({ "evil.example.com": ["10.0.0.5"], "mixed.example.com": [PUBLIC, "127.0.0.1"], "ok.example.com": [PUBLIC] });
    assert.equal(await hostIsSafe("evil.example.com", resolve), false);
    assert.equal(await hostIsSafe("mixed.example.com", resolve), false);
    assert.equal(await hostIsSafe("nx.example.com", resolve), false);
    assert.equal(await hostIsSafe("localhost", resolve), false);
    assert.equal(await hostIsSafe("ok.example.com", resolve), true);

    const f = fetchSeq({});
    const res = await handleFrameCheck(req("https://evil.example.com/"), { fetch: f.fn, resolve });
    assert.equal(res.status, 400);
    assert.equal(f.seen.length, 0);
  });

  it("re-checks every redirect hop and stops at a private target", async () => {
    const resolve = resolveMap({ "a.example.com": [PUBLIC], "internal.example.com": ["169.254.169.254"] });
    const f = fetchSeq({
      "https://a.example.com/": () => new Response(null, { status: 302, headers: { location: "https://internal.example.com/latest/meta-data" } }),
    });
    const res = await handleFrameCheck(req("https://a.example.com/"), { fetch: f.fn, resolve });
    assert.equal(res.status, 400);
    assert.deepEqual(f.seen, ["https://a.example.com/"]);

    const g = fetchSeq({ "https://a.example.com/x": () => new Response(null, { status: 301, headers: { location: "http://127.0.0.1/" } }) });
    assert.equal((await handleFrameCheck(req("https://a.example.com/x"), { fetch: g.fn, resolve })).status, 400);
  });

  it("follows safe redirects (max 3) and reads only headers", async () => {
    const resolve = resolveMap({ "a.example.com": [PUBLIC], "b.example.com": [PUBLIC] });
    const f = fetchSeq({
      "https://a.example.com/": () => new Response(null, { status: 301, headers: { location: "https://b.example.com/home" } }),
      "https://b.example.com/home": () => new Response("<html>", { status: 200, headers: { "x-frame-options": "DENY" } }),
    });
    const res = await handleFrameCheck(req("https://a.example.com/"), { fetch: f.fn, resolve });
    assert.deepEqual(await res.json(), { embeddable: false });

    const loop = fetchSeq({ "https://a.example.com/loop": () => new Response(null, { status: 302, headers: { location: "/loop" } }) });
    const r2 = await handleFrameCheck(req("https://a.example.com/loop"), { fetch: loop.fn, resolve });
    assert.equal((await r2.json()).uncertain, true);
    assert.equal(loop.seen.length, 4);
  });

  it("rate-limits per IP", async () => {
    const resolve = resolveMap({});
    const f = fetchSeq({});
    for (let i = 0; i < FRAME_RATE_LIMIT; i++) await handleFrameCheck(req(`https://h${i}.example.com/`), { fetch: f.fn, resolve, now: () => 1 });
    assert.equal((await handleFrameCheck(req("https://z.example.com/"), { fetch: f.fn, resolve, now: () => 1 })).status, 429);
    assert.notEqual((await handleFrameCheck(req("https://z.example.com/", "5.5.5.5"), { fetch: f.fn, resolve, now: () => 1 })).status, 429);
  });
  it("https on the default port only, first URL and redirect hops", async () => {
    assert.equal(frameCheckUrl("https://a.example.com/x"), "https://a.example.com/x");
    assert.equal(frameCheckUrl("https://a.example.com:443/x"), "https://a.example.com/x");
    for (const bad of ["http://a.example.com/", "https://a.example.com:8443/", "https://a.example.com:22/", "https://user@a.example.com/", "javascript:alert(1)"]) {
      assert.equal(frameCheckUrl(bad), null, bad);
    }
    const resolve = resolveMap({ "a.example.com": [PUBLIC], "b.example.com": [PUBLIC] });
    for (const bad of ["http://a.example.com/", "https://a.example.com:8443/"]) {
      const f = fetchSeq({});
      assert.equal((await handleFrameCheck(req(bad), { fetch: f.fn, resolve })).status, 400, bad);
      assert.equal(f.seen.length, 0);
    }
    for (const hop of ["http://b.example.com/", "https://b.example.com:8080/"]) {
      resetFrameCheck();
      const f = fetchSeq({ "https://a.example.com/": () => new Response(null, { status: 302, headers: { location: hop } }) });
      assert.equal((await handleFrameCheck(req("https://a.example.com/"), { fetch: f.fn, resolve })).status, 400, hop);
      assert.deepEqual(f.seen, ["https://a.example.com/"]);
    }
  });
});
