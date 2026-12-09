// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleTelegramStats } from "./telegram-stats.ts";
import { MemoryBotStatsStore } from "@/lib/telegram/bot-stats.server";

// Test-only admin secret passed via deps.env, never the real one.
const ADMIN = "test-cron-secret";
const ENV = { CRON_SECRET: ADMIN };
const NOW = Date.UTC(2026, 11, 9, 12);
const get = (auth?: string) =>
  new Request("https://app.solportalwallet.com/api/telegram-stats", { headers: auth ? { authorization: auth } : {} });

describe("GET /api/telegram-stats", () => {
  it("401 without or with the wrong secret", async () => {
    const store = new MemoryBotStatsStore();
    assert.equal((await handleTelegramStats(get(), { env: ENV, store, now: NOW })).status, 401);
    assert.equal((await handleTelegramStats(get("Bearer nope"), { env: ENV, store, now: NOW })).status, 401);
    assert.equal((await handleTelegramStats(get(ADMIN), { env: ENV, store, now: NOW })).status, 401);
  });

  it("503 when CRON_SECRET is not configured", async () => {
    assert.equal((await handleTelegramStats(get(`Bearer ${ADMIN}`), { env: {}, now: NOW })).status, 503);
  });

  it("returns 30 days of totals for the admin, no-store", async () => {
    const store = new MemoryBotStatsStore();
    await store.incr("2026-12-09", { users: 3, messages: 7, starts: 2 });
    const res = await handleTelegramStats(get(`Bearer ${ADMIN}`), { env: ENV, store, now: NOW });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = (await res.json()) as { ok: boolean; days: unknown[] };
    assert.equal(body.ok, true);
    assert.equal(body.days.length, 30);
    assert.deepEqual(body.days[0], { day: "2026-12-09", users: 3, messages: 7, starts: 2 });
  });
});
