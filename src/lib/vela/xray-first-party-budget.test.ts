// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { FakeRateStore, setRateStore, resetRateStoreCache } from "../rate-store.ts";
import {
  XRAY_FIRST_PARTY_COLD_LIMIT,
  XRAY_GLOBAL_COLD_LIMIT,
  XRAY_IP_COLD_LIMIT,
  XRAY_PUBLIC_COLD_LIMIT,
  handleXrayRequest,
  isXrayFirstParty,
  resetXrayLimits,
  takeColdScan,
} from "./xray-api.server.ts";

/**
 * Audit M2 limiter extras: a small reserved cold-scan budget for our own
 * pages (Origin or Referer in the allowed origins). The signal is spoofable,
 * so the reserve is small and capped, third parties cannot drain it, and it
 * never grants more than the normal per-IP caps.
 */
const APP = "https://app.solportalwallet.com";
const APEX = "https://solportalwallet.com";
const ALIAS = "https://solportal-wallet.vercel.app";

afterEach(() => {
  setRateStore(null);
  resetRateStoreCache();
  resetXrayLimits();
});

describe("M2 reserved first-party X-ray cold budget", () => {
  it("documents a 100 public + 20 reserved split that still totals the existing 120 global cap", () => {
    assert.equal(XRAY_PUBLIC_COLD_LIMIT, 100);
    assert.equal(XRAY_FIRST_PARTY_COLD_LIMIT, 20);
    assert.equal(XRAY_PUBLIC_COLD_LIMIT + XRAY_FIRST_PARTY_COLD_LIMIT, XRAY_GLOBAL_COLD_LIMIT);
    assert.ok(XRAY_FIRST_PARTY_COLD_LIMIT < XRAY_PUBLIC_COLD_LIMIT);
  });

  it("treats Origin or Referer on the app origin or the request host as first-party, and nothing else", () => {
    const url = `${APP}/api/xray?address=x`;
    assert.equal(isXrayFirstParty(new Request(url, { headers: { origin: APP } })), true);
    assert.equal(isXrayFirstParty(new Request(url, { headers: { referer: `${APP}/xray` } })), true);
    assert.equal(isXrayFirstParty(new Request(url, { headers: { origin: APEX } })), true);
    assert.equal(isXrayFirstParty(new Request(url, { headers: { origin: ALIAS } })), true);
    assert.equal(isXrayFirstParty(new Request(url, { headers: { origin: "https://www.solportalwallet.com" } })), true);
    assert.equal(isXrayFirstParty(new Request(`${APEX}/api/xray?address=x`, { headers: { origin: APEX } })), true);
    assert.equal(isXrayFirstParty(new Request(`${ALIAS}/api/xray?address=x`, { headers: { origin: ALIAS } })), true);
    assert.equal(isXrayFirstParty(new Request("https://solportal-wallet-git-preview.vercel.app/api/xray", { headers: { origin: "https://solportal-wallet-git-preview.vercel.app" } })), true);
    assert.equal(isXrayFirstParty(new Request(url, { headers: { origin: "https://evil.example" } })), false);
    assert.equal(isXrayFirstParty(new Request(url, { headers: { referer: "https://evil.example/xray" } })), false);
    assert.equal(isXrayFirstParty(new Request(url)), false);
    // A spoofed Origin is accepted as a soft signal — the reserve is what stays small.
    assert.equal(isXrayFirstParty(new Request("https://evil.example/api/xray", { headers: { origin: APP } })), true);
  });

  it("lets first-party callers use the reserved 20 after the public 100 is exhausted; third parties cannot", async () => {
    const t = 110_000_000;
    for (let i = 0; i < XRAY_PUBLIC_COLD_LIMIT; i++) {
      assert.equal(await takeColdScan(t + i, { ip: `203.0.113.${i % 200}`, firstParty: false }), true);
    }
    assert.equal(await takeColdScan(t + 500, { ip: "203.0.113.200", firstParty: false }), false, "third parties cannot use the reserve");
    for (let i = 0; i < XRAY_FIRST_PARTY_COLD_LIMIT; i++) {
      assert.equal(await takeColdScan(t + 600 + i, { ip: `198.51.100.${i}`, firstParty: true }), true, `reserved slot ${i}`);
    }
    assert.equal(await takeColdScan(t + 700, { ip: "198.51.100.20", firstParty: true }), false, "the reserved budget is capped at 20");
    assert.equal(await takeColdScan(t + 60_000, { ip: "203.0.113.200", firstParty: false }), true, "public pool refills after a minute");
  });

  it("never lets a first-party (or spoofed) caller exceed the per-IP cold cap", async () => {
    const t = 120_000_000;
    const ip = "198.51.100.9";
    for (let i = 0; i < XRAY_IP_COLD_LIMIT; i++) {
      assert.equal(await takeColdScan(t + i, { ip, firstParty: true }), true);
    }
    assert.equal(await takeColdScan(t + 50, { ip, firstParty: true }), false);
    assert.equal(await takeColdScan(t + 50, { ip: "198.51.100.10", firstParty: true }), true);
  });

  it("handleXrayRequest uses the reserved budget only for first-party Origin or Referer, still under per-IP caps", async () => {
    const deps = {
      now: () => Date.now(),
      rpc: async (method: string) => {
        if (method === "getAccountInfo") {
          return { result: { value: { lamports: 0, owner: "11111111111111111111111111111111", executable: false, space: 0, data: ["", "base64"] } } };
        }
        if (method === "getTokenAccountsByOwner") return { result: { value: [] } };
        if (method === "getSignaturesForAddress") return { result: [] };
        return { result: null };
      },
      prices: async () => [],
    };
    const now = Date.now();
    for (let i = 0; i < XRAY_PUBLIC_COLD_LIMIT; i++) {
      assert.equal(await takeColdScan(now, { ip: `192.0.2.${i % 200}`, firstParty: false }), true);
    }

    const page = (ip: string, headers: Record<string, string>) =>
      new Request(`${APP}/api/xray?address=${Keypair.generate().publicKey.toBase58()}`, {
        headers: { "x-forwarded-for": ip, ...headers },
      });

    const third = await handleXrayRequest(page("203.0.113.10", { origin: "https://evil.example" }), deps);
    assert.equal(third.status, 429);
    assert.equal(((await third.json()) as { code: string }).code, "busy");

    const first = await handleXrayRequest(page("203.0.113.11", { origin: APP }), deps);
    assert.notEqual(first.status, 429);

    const viaReferer = await handleXrayRequest(page("203.0.113.12", { referer: `${APP}/xray` }), deps);
    assert.notEqual(viaReferer.status, 429);
  });

  it("uses xray:coldip:${ip} for the per-IP cold cap so it cannot collide with xray:cold:first-party", async () => {
    const fake = new FakeRateStore();
    setRateStore(fake);
    assert.equal(await takeColdScan(1_000_000, { ip: "1.2.3.4" }), true);
    const keys = fake.calls.flatMap((c) => (c.ops ?? []).map((op) => op.key));
    assert.ok(keys.includes("xray:coldip:1.2.3.4"), `per-IP cold key missing in ${keys.join(",")}`);
    assert.equal(keys.includes("xray:cold:1.2.3.4"), false);
    assert.ok(keys.includes("xray:cold"));
    assert.notEqual("xray:coldip:1.2.3.4", "xray:cold:first-party");

    const reservedFake = new FakeRateStore();
    setRateStore(reservedFake);
    for (let i = 0; i < XRAY_PUBLIC_COLD_LIMIT; i++) {
      assert.equal(await takeColdScan(2_000_000, { ip: `203.0.113.${i % 200}`, firstParty: false }), true);
    }
    assert.equal(await takeColdScan(2_000_000, { ip: "198.51.100.1", firstParty: true }), true);
    const reservedKeys = reservedFake.calls.flatMap((c) => (c.ops ?? []).map((op) => op.key));
    assert.ok(reservedKeys.includes("xray:cold:first-party"));
    assert.ok(reservedKeys.includes("xray:coldip:198.51.100.1"));
    assert.equal(reservedKeys.includes("xray:cold:198.51.100.1"), false);
  });
});
