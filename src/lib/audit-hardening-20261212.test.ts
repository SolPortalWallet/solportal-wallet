// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "./rate-store.ts";
import { handleTokenLinks, TOKEN_LINKS_LIMIT_GLOBAL, TOKEN_LINKS_LIMIT_PER_IP } from "../routes/api/token-links.ts";

const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const req = (ip: string, mint = MINT) =>
  new Request(`https://app.solportalwallet.com/api/token-links?mint=${mint}`, { headers: { "x-forwarded-for": ip } });
const empty = { website: null, x: null, telegram: null, discord: null };

describe("2026-12-12 audit hardening", () => {
  beforeEach(() => setRateStore(new MemoryRateStore()));
  afterEach(() => { setRateStore(null); resetRateStoreCache(); });

  it("Vercel install runs no dependency scripts", () => {
    const vercel = JSON.parse(read("vercel.json")) as { installCommand: string };
    assert.match(vercel.installCommand, /--ignore-scripts/);
  });

  it("docs name Vercel Analytics and Instaswap deposit custody honestly", () => {
    assert.match(read("SECURITY.md"), /Vercel Web Analytics/);
    assert.doesNotMatch(read("SECURITY.md"), /no analytics or ad-tracking SDK/);
    assert.match(read("README.md"), /Instaswap receives and holds the deposit/);
  });

  it("token-links validates before charging or calling upstream", async () => {
    let calls = 0;
    const res = await handleTokenLinks(req("203.0.113.1", "bad"), 1_000_000, async () => { calls++; return empty; });
    assert.equal(res.status, 400);
    assert.equal(calls, 0);
  });

  it("token-links caps one IP without blocking another", async () => {
    let calls = 0;
    const load = async () => { calls++; return empty; };
    for (let i = 0; i < TOKEN_LINKS_LIMIT_PER_IP; i++) assert.equal((await handleTokenLinks(req("203.0.113.1"), 1_000_000, load)).status, 200);
    const blocked = await handleTokenLinks(req("203.0.113.1"), 1_000_000, load);
    assert.equal(blocked.status, 429);
    assert.equal(calls, TOKEN_LINKS_LIMIT_PER_IP);
    assert.equal((await handleTokenLinks(req("198.51.100.2"), 1_000_000, load)).status, 200);
  });

  it("token-links has a shared global ceiling", async () => {
    let ok = 0;
    for (let i = 0; i < TOKEN_LINKS_LIMIT_GLOBAL + 10; i++) {
      const ip = `10.${Math.floor(i / 250)}.${Math.floor(i / 10) % 25}.${i % 250}`;
      if ((await handleTokenLinks(req(ip), 2_000_000, async () => empty)).status === 200) ok++;
    }
    assert.equal(ok, TOKEN_LINKS_LIMIT_GLOBAL);
  });
});
