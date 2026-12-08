// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import {
  XRAY_HOURLY_WINDOW_MS,
  XRAY_IP_COLD_LIMIT,
  XRAY_IP_HOURLY_LIMIT,
  XRAY_RATE_LIMIT,
  XRAY_RATE_WINDOW_MS,
  handleXrayRequest,
  resetXrayLimits,
  takeColdScan,
  takeXrayIpScan,
} from "./xray-api.server.ts";

/**
 * Audit M2 limiter extras: a per-IP cold-scan cap and an hourly per-IP cap,
 * both enforced through the shared RateStore. These sit under the existing
 * 12 scans/IP/minute and 120 global cold scans/minute so one caller cannot
 * burn the shared Helius budget.
 */
afterEach(() => resetXrayLimits());

describe("M2 per-IP X-ray caps", () => {
  it("documents a per-IP cold cap of 6/min and an hourly cap of 60, under the existing 12/min", () => {
    assert.equal(XRAY_IP_COLD_LIMIT, 6);
    assert.equal(XRAY_IP_HOURLY_LIMIT, 60);
    assert.equal(XRAY_HOURLY_WINDOW_MS, 60 * 60_000);
    assert.ok(XRAY_IP_COLD_LIMIT <= XRAY_RATE_LIMIT);
    assert.ok(XRAY_IP_HOURLY_LIMIT <= XRAY_RATE_LIMIT * (XRAY_HOURLY_WINDOW_MS / XRAY_RATE_WINDOW_MS));
    // Five minutes at the 12/min ceiling fills the hourly cap.
    assert.equal(XRAY_RATE_LIMIT * 5, XRAY_IP_HOURLY_LIMIT);
  });

  it("takeColdScan enforces the per-IP cold cap through the RateStore, leaving other IPs and the global pool alone", async () => {
    const t = 80_000_000;
    for (let i = 0; i < XRAY_IP_COLD_LIMIT; i++) {
      assert.equal(await takeColdScan(t + i, { ip: "10.0.0.1" }), true);
    }
    assert.equal(await takeColdScan(t + 100, { ip: "10.0.0.1" }), false);
    assert.equal(await takeColdScan(t + 100, { ip: "10.0.0.2" }), true, "a different IP keeps its own cold budget");
    assert.equal(await takeColdScan(t + XRAY_RATE_WINDOW_MS, { ip: "10.0.0.1" }), true, "the per-IP cold window refills after a minute");
  });

  it("takeXrayIpScan enforces 12/min and 60/hour all-or-nothing through the RateStore", async () => {
    const ip = "10.1.1.1";
    let now = 90_000_000;
    for (let minute = 0; minute < 5; minute++) {
      for (let i = 0; i < XRAY_RATE_LIMIT; i++) {
        assert.equal((await takeXrayIpScan(ip, now + i)).ok, true, `minute ${minute} scan ${i} should pass`);
      }
      assert.equal((await takeXrayIpScan(ip, now + 50)).ok, false, "the 12/min cap still applies inside a minute");
      now += XRAY_RATE_WINDOW_MS;
    }
    const hourly = await takeXrayIpScan(ip, now);
    assert.equal(hourly.ok, false, "the 61st scan in an hour is refused even after the per-minute window resets");
    assert.ok((hourly.retryAfterSec ?? 0) >= 1);
    assert.equal((await takeXrayIpScan("10.1.1.2", now)).ok, true, "a different IP is unaffected");
    assert.equal((await takeXrayIpScan(ip, 90_000_000 + XRAY_HOURLY_WINDOW_MS)).ok, true, "the hourly window refills");
  });

  it("handleXrayRequest applies the per-IP cold cap with 429 rate_limited; cache hits skip it", async () => {
    const req = (address: string, ip: string) =>
      new Request(`https://app.solportalwallet.com/api/xray?address=${address}`, {
        headers: { "x-forwarded-for": ip },
      });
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

    for (let i = 0; i < XRAY_IP_COLD_LIMIT; i++) {
      const res = await handleXrayRequest(req(Keypair.generate().publicKey.toBase58(), "8.8.8.8"), deps);
      assert.notEqual(res.status, 429, `cold scan ${i} should be under the per-IP cap`);
    }
    const limited = await handleXrayRequest(req(Keypair.generate().publicKey.toBase58(), "8.8.8.8"), deps);
    assert.equal(limited.status, 429);
    assert.equal(((await limited.json()) as { code: string }).code, "rate_limited");
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    const otherIp = await handleXrayRequest(req(Keypair.generate().publicKey.toBase58(), "8.8.8.9"), deps);
    assert.notEqual(otherIp.status, 429);

    const wallet = Keypair.generate().publicKey.toBase58();
    const first = await handleXrayRequest(req(wallet, "9.9.9.9"), deps);
    assert.equal(first.status, 200);
    for (let i = 0; i < XRAY_IP_COLD_LIMIT + 1; i++) {
      const warm = await handleXrayRequest(req(wallet, "9.9.9.9"), deps);
      assert.equal(warm.status, 200, "warm hits must not trip the per-IP cold cap");
    }
  });
});
