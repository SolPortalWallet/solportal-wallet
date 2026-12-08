// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "./rate-store.ts";
import {
  API_GUARD_GLOBAL_PER_MIN,
  API_GUARD_IP_PER_MIN,
  guardPaidRoute,
  isFirstPartyBrowserRequest,
  ROUTE_COST,
} from "./api-guard.server.ts";

const URL_ = "https://app.solportalwallet.com/api/wallet?address=x";
const req = (headers: Record<string, string>) => new Request(URL_, { headers });
const app = (ip = "203.0.113.7") => req({ "sec-fetch-site": "same-origin", "x-forwarded-for": ip });

describe("paid route guard (audit H1)", () => {
  beforeEach(() => setRateStore(new MemoryRateStore()));
  afterEach(() => {
    setRateStore(null);
    resetRateStoreCache();
  });

  it("accepts the app's own same-origin fetch and older browsers with an app Origin or Referer", () => {
    assert.equal(isFirstPartyBrowserRequest(app()), true);
    assert.equal(isFirstPartyBrowserRequest(req({ origin: "https://app.solportalwallet.com" })), true);
    assert.equal(isFirstPartyBrowserRequest(req({ referer: "https://app.solportalwallet.com/xray" })), true);
  });

  it("refuses bare scripts and other sites", async () => {
    assert.equal(isFirstPartyBrowserRequest(req({})), false);
    assert.equal(isFirstPartyBrowserRequest(req({ "sec-fetch-site": "cross-site" })), false);
    assert.equal(isFirstPartyBrowserRequest(req({ "sec-fetch-site": "cross-site", origin: "https://evil.example" })), false);
    assert.equal(isFirstPartyBrowserRequest(req({ referer: "https://evil.example/page" })), false);
    const res = await guardPaidRoute(req({}), "wallet");
    assert.equal(res?.status, 403);
  });

  it("caps one IP per minute, weighted by route cost, without blocking another IP", async () => {
    const now = 1_000_000;
    const allowed = Math.floor(API_GUARD_IP_PER_MIN / ROUTE_COST["stake-wallet"]);
    for (let i = 0; i < allowed; i++) assert.equal(await guardPaidRoute(app(), "stake-wallet", now), null, `call ${i}`);
    const blocked = await guardPaidRoute(app(), "stake-wallet", now);
    assert.equal(blocked?.status, 429);
    assert.ok(Number(blocked?.headers.get("retry-after")) >= 1);
    assert.equal(await guardPaidRoute(app("198.51.100.9"), "wallet", now), null);
    // the window resets
    assert.equal(await guardPaidRoute(app(), "wallet", now + 61_000), null);
  });

  it("caps total upstream spend across all IPs", async () => {
    const now = 2_000_000;
    let ok = 0;
    for (let i = 0; i < API_GUARD_GLOBAL_PER_MIN + 5; i++) {
      const r = await guardPaidRoute(app(`10.0.${Math.floor(i / 250)}.${i % 250}`), "wallet", now);
      if (r === null) ok++;
      else assert.equal(r.status, 429);
    }
    assert.equal(ok, API_GUARD_GLOBAL_PER_MIN);
  });
});
