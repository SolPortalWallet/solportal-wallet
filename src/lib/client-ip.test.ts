// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  RedisRateStore,
  clientIp,
  createRateStore,
  isProductionEnv,
  rateStoreFailOpen,
  rawClientIp,
  resetRateStoreCache,
} from "./rate-store.ts";

/** Manus audit 2026-12-11 L-01: one client-IP helper, production always fail-closed. */
const req = (headers: Record<string, string>) =>
  new Request("https://app.solportalwallet.com/api/x", { headers });

describe("clientIp / rawClientIp", () => {
  it("prefers Vercel's trusted header, then x-forwarded-for, then x-real-ip", () => {
    assert.equal(
      clientIp(
        req({
          "x-vercel-forwarded-for": "203.0.113.1",
          "x-forwarded-for": "198.51.100.2",
          "x-real-ip": "192.0.2.3",
        }),
      ),
      "203.0.113.1",
    );
    assert.equal(
      clientIp(req({ "x-forwarded-for": "198.51.100.2", "x-real-ip": "192.0.2.3" })),
      "198.51.100.2",
    );
    assert.equal(clientIp(req({ "x-real-ip": "192.0.2.3" })), "192.0.2.3");
  });

  it("takes the first list entry, trimmed, from whichever header wins", () => {
    assert.equal(
      rawClientIp(req({ "x-vercel-forwarded-for": " 203.0.113.1 , 10.0.0.1" })),
      "203.0.113.1",
    );
    assert.equal(rawClientIp(req({ "x-forwarded-for": "198.51.100.2, 10.0.0.1" })), "198.51.100.2");
    assert.equal(
      rawClientIp(req({ "x-vercel-forwarded-for": "  ", "x-forwarded-for": "198.51.100.2" })),
      "198.51.100.2",
    );
  });

  it("keeps the existing normalization: IPv6 /64, mapped IPv4, garbage and missing share unknown", () => {
    assert.equal(
      clientIp(req({ "x-vercel-forwarded-for": "2001:db8:1:2:3:4:5:6" })),
      clientIp(req({ "x-forwarded-for": "2001:db8:1:2:ffff::1" })),
    );
    assert.match(clientIp(req({ "x-forwarded-for": "2001:db8:1:2:3:4:5:6" })), /\/64$/);
    assert.equal(clientIp(req({ "x-forwarded-for": "::ffff:203.0.113.9" })), "203.0.113.9");
    assert.equal(clientIp(req({ "x-forwarded-for": "not-an-ip" })), "unknown");
    assert.equal(clientIp(req({})), "unknown");
    assert.equal(rawClientIp(req({})), "");
  });
});

describe("production fail-closed (L-01)", () => {
  it("detects production by NODE_ENV, refined by VERCEL_ENV", () => {
    assert.equal(isProductionEnv({ NODE_ENV: "production" }), true);
    assert.equal(isProductionEnv({ NODE_ENV: "production", VERCEL_ENV: "preview" }), false);
    assert.equal(isProductionEnv({ NODE_ENV: "production", VERCEL_ENV: "production" }), true);
    assert.equal(isProductionEnv({}), false);
  });

  it("ignores RATE_STORE_FAIL_OPEN in production only", () => {
    assert.equal(rateStoreFailOpen({ NODE_ENV: "production", RATE_STORE_FAIL_OPEN: "1" }), false);
    assert.equal(rateStoreFailOpen({ VERCEL_ENV: "production", RATE_STORE_FAIL_OPEN: "1" }), false);
    assert.equal(rateStoreFailOpen({ NODE_ENV: "development", RATE_STORE_FAIL_OPEN: "1" }), true);
    assert.equal(rateStoreFailOpen({ NODE_ENV: "development" }), false);
  });

  it("a Redis outage denies in production even with RATE_STORE_FAIL_OPEN=1", async () => {
    const down = async () => {
      throw new Error("down");
    };
    const op = { key: "ip:1.2.3.4", limit: 100, windowMs: 60_000 };
    const prod = new RedisRateStore({
      execute: down,
      env: { NODE_ENV: "production", RATE_STORE_FAIL_OPEN: "1" },
    });
    const refused = await prod.consume(1, [op]);
    assert.equal(refused.ok, false);
    assert.equal(refused.failedKey, "redis-unavailable");
    const dev = new RedisRateStore({
      execute: down,
      env: { NODE_ENV: "development", RATE_STORE_FAIL_OPEN: "1" },
    });
    assert.equal((await dev.consume(1, [op])).ok, true, "outside production the flag still works");
  });

  it("warns once, without values, when shared Redis is missing in production", () => {
    resetRateStoreCache();
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => void warns.push(a.join(" "));
    try {
      assert.equal(createRateStore({ NODE_ENV: "production" }).backend, "unavailable", "production without Redis denies, never per-instance memory");
      createRateStore({ NODE_ENV: "production" });
      createRateStore({ NODE_ENV: "development" });
    } finally {
      console.warn = orig;
      resetRateStoreCache();
    }
    assert.equal(warns.length, 1);
    assert.match(warns[0]!, /shared Redis is not configured in production/);
  });
});
