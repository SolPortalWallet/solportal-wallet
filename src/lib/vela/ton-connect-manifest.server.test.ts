// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { fetchTonConnectManifest, handleTonConnectManifest } from "./ton-connect-manifest.server.ts";
import { TonConnectError } from "./ton-connect.ts";
import { getRateStore } from "@/lib/rate-store";

const PUBLIC = "93.184.215.14";
const MANIFEST = { url: "https://app.example.com", name: "Example", iconUrl: "https://app.example.com/icon.png" };
const resolveMap = (m: Record<string, string[]>) => async (h: string) => {
  if (!m[h]) throw new Error("ENOTFOUND");
  return m[h]!;
};
const resolve = resolveMap({ "app.example.com": [PUBLIC], "cdn.example.com": [PUBLIC], "evil.example.com": ["10.0.0.5"] });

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
const codeOf = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return e instanceof TonConnectError ? e.code : -1; }
  return 0;
};

describe("TON Connect manifest proxy (SSRF rules)", () => {
  beforeEach(() => getRateStore().reset("tonmanifest:"));

  it("fetches and validates a public https manifest", async () => {
    const { fn } = fetchSeq({ "https://app.example.com/m.json": () => Response.json(MANIFEST) });
    assert.deepEqual(await fetchTonConnectManifest("https://app.example.com/m.json", { fetch: fn, resolve }),
      { manifest: MANIFEST, finalUrl: "https://app.example.com/m.json" });
  });

  it("refuses http, odd ports, credentials, private hosts and private resolutions before fetching", async () => {
    const { fn, seen } = fetchSeq({});
    for (const url of ["http://app.example.com/m.json", "https://app.example.com:8443/m.json", "https://user@app.example.com/m.json", "https://127.0.0.1/m.json", "https://evil.example.com/m.json", "https://missing.example.com/m.json", "not a url"])
      assert.equal(await codeOf(fetchTonConnectManifest(url, { fetch: fn, resolve })), 2, url);
    assert.deepEqual(seen, []);
  });

  it("re-checks every redirect hop and caps the chain", async () => {
    const ok = fetchSeq({
      "https://app.example.com/m.json": () => new Response(null, { status: 302, headers: { location: "https://cdn.example.com/m.json" } }),
      "https://cdn.example.com/m.json": () => Response.json(MANIFEST),
    });
    const redirected = await fetchTonConnectManifest("https://app.example.com/m.json", { fetch: ok.fn, resolve });
    assert.equal(redirected.manifest.name, "Example");
    assert.equal(redirected.finalUrl, "https://cdn.example.com/m.json", "the host that actually served it, not the one asked for");
    const evil = fetchSeq({
      "https://app.example.com/m.json": () => new Response(null, { status: 302, headers: { location: "https://evil.example.com/m.json" } }),
    });
    assert.equal(await codeOf(fetchTonConnectManifest("https://app.example.com/m.json", { fetch: evil.fn, resolve })), 2);
    assert.deepEqual(evil.seen, ["https://app.example.com/m.json"], "the private hop is never fetched");
    const loop = fetchSeq({
      "https://app.example.com/m.json": () => new Response(null, { status: 302, headers: { location: "https://app.example.com/m.json" } }),
    });
    assert.equal(await codeOf(fetchTonConnectManifest("https://app.example.com/m.json", { fetch: loop.fn, resolve })), 2);
    assert.equal(loop.seen.length, 4, "first fetch plus 3 redirects");
  });

  it("bounds the body and refuses non-JSON and bad content as code 3, a 404 as code 2", async () => {
    const big = fetchSeq({ "https://app.example.com/m.json": () => new Response("x".repeat(64 * 1024 + 1)) });
    assert.equal(await codeOf(fetchTonConnectManifest("https://app.example.com/m.json", { fetch: big.fn, resolve })), 3);
    const html = fetchSeq({ "https://app.example.com/m.json": () => new Response("<html>hi</html>") });
    assert.equal(await codeOf(fetchTonConnectManifest("https://app.example.com/m.json", { fetch: html.fn, resolve })), 3);
    const bad = fetchSeq({ "https://app.example.com/m.json": () => Response.json({ url: "https://app.example.com" }) });
    assert.equal(await codeOf(fetchTonConnectManifest("https://app.example.com/m.json", { fetch: bad.fn, resolve })), 3);
    const missing = fetchSeq({ "https://app.example.com/m.json": () => new Response("no", { status: 404 }) });
    assert.equal(await codeOf(fetchTonConnectManifest("https://app.example.com/m.json", { fetch: missing.fn, resolve })), 2);
    // Canonical wire strings travel with the code, so the host can answer the
    // bridge instead of only refusing on the phone (launch 1443 fake manifest).
    const wireOf = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e instanceof TonConnectError ? e.wireMessage : null; } return null; };
    assert.equal(await wireOf(fetchTonConnectManifest("https://app.example.com/m.json", { fetch: missing.fn, resolve })), "App manifest not found");
    const fakeUrl = fetchSeq({ "https://app.example.com/m.json": () => Response.json({ ...MANIFEST, url: "http://fake.example.com" }) });
    assert.equal(await wireOf(fetchTonConnectManifest("https://app.example.com/m.json", { fetch: fakeUrl.fn, resolve })), "App manifest contains invalid app url");
    const res = await handleTonConnectManifest(new Request("https://app.solportalwallet.com/api/ton-connect-manifest", {
      method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "5.6.7.8" },
      body: JSON.stringify({ url: "https://app.example.com/m.json" }),
    }), { fetch: fakeUrl.fn, resolve });
    assert.deepEqual(await res.json(), { error: "That app's manifest isn't valid.", code: 3, wire: "App manifest contains invalid app url" });
  });

  it("the route wants a first-party browser and rate-limits per IP", async () => {
    const { fn } = fetchSeq({ "https://app.example.com/m.json": () => Response.json(MANIFEST) });
    const req = (headers: Record<string, string>) => new Request("https://app.solportalwallet.com/api/ton-connect-manifest", {
      method: "POST", headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ url: "https://app.example.com/m.json" }),
    });
    assert.equal((await handleTonConnectManifest(req({}), { fetch: fn, resolve })).status, 403);
    const first = { "sec-fetch-site": "same-origin", "x-forwarded-for": "1.2.3.4" };
    for (let i = 0; i < 10; i++) assert.equal((await handleTonConnectManifest(req(first), { fetch: fn, resolve })).status, 200);
    assert.equal((await handleTonConnectManifest(req(first), { fetch: fn, resolve })).status, 429);
  });
});
