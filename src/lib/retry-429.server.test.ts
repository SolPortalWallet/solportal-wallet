// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RETRY_429_ATTEMPTS, RETRY_429_BACKOFF_MS, with429Retry, withTransientRetry } from "./retry-429.server.ts";

const noSleep = async (_ms: number) => {};

describe("with429Retry", () => {
  it("retries a 429 with a short backoff and returns the first success", async () => {
    const sleeps: number[] = [];
    let attempts = 0;
    const res = await with429Retry(
      async () => {
        attempts += 1;
        return new Response("{}", { status: attempts < 3 ? 429 : 200 });
      },
      async (ms) => {
        sleeps.push(ms);
      },
    );
    assert.equal(res.status, 200);
    assert.equal(attempts, 3);
    assert.deepEqual(sleeps, [...RETRY_429_BACKOFF_MS]);
  });

  it("gives up after RETRY_429_ATTEMPTS and returns the last 429", async () => {
    let attempts = 0;
    const res = await with429Retry(async () => {
      attempts += 1;
      return new Response("{}", { status: 429 });
    }, noSleep);
    assert.equal(res.status, 429);
    assert.equal(attempts, RETRY_429_ATTEMPTS);
  });

  it("does not retry any other status", async () => {
    let attempts = 0;
    const res = await with429Retry(async () => {
      attempts += 1;
      return new Response("{}", { status: 500 });
    }, noSleep);
    assert.equal(res.status, 500);
    assert.equal(attempts, 1);
  });
});

describe("withTransientRetry (read-only GETs)", () => {
  it("retries 429/5xx/throws, bounded, and returns the first success", async () => {
    let n = 0;
    const res = await withTransientRetry(async () => { n++; if (n === 1) throw new Error("net"); return new Response("{}", { status: n === 2 ? 503 : 200 }); }, { sleep: noSleep });
    assert.equal(res.status, 200); assert.equal(n, 3);
  });
  it("never retries other 4xx, respects a long Retry-After, gives up bounded", async () => {
    let n = 0;
    assert.equal((await withTransientRetry(async () => { n++; return new Response("{}", { status: 400 }); }, { sleep: noSleep })).status, 400);
    assert.equal(n, 1);
    n = 0;
    assert.equal((await withTransientRetry(async () => { n++; return new Response("{}", { status: 429, headers: { "retry-after": "60" } }); }, { sleep: noSleep })).status, 429);
    assert.equal(n, 1);
    n = 0;
    assert.equal((await withTransientRetry(async () => { n++; return new Response("{}", { status: 429 }); }, { sleep: noSleep })).status, 429);
    assert.equal(n, 3);
  });
});
