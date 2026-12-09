// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore, FakeRateStore } from "@/lib/rate-store";
import {
  anonUserHash,
  MemoryBotStatsStore,
  readBotStats,
  recordBotActivity,
  utcDay,
  DEDUPE_TTL_MS,
  type BotStatsStore,
} from "./bot-stats.server.ts";

const SECRET = "test-only-secret";
const DAY1 = Date.UTC(2026, 11, 9, 10, 0, 0);
const DAY2 = DAY1 + 24 * 60 * 60 * 1000;
const USER = 987654321;

describe("telegram bot anonymous daily count", () => {
  it("dedupes users within a UTC day and counts messages and /start", async () => {
    const store = new MemoryBotStatsStore();
    const rate = new MemoryRateStore();
    await recordBotActivity(SECRET, USER, true, DAY1, { store, rate });
    await recordBotActivity(SECRET, USER, false, DAY1 + 60_000, { store, rate });
    await recordBotActivity(SECRET, USER, false, DAY1 + 120_000, { store, rate });
    await recordBotActivity(SECRET, 111, true, DAY1 + 180_000, { store, rate });
    assert.deepEqual(await store.get(utcDay(DAY1)), { users: 2, messages: 4, starts: 2 });
  });

  it("counts the same user again on the next UTC day (salt rotates)", async () => {
    const store = new MemoryBotStatsStore();
    const rate = new MemoryRateStore();
    await recordBotActivity(SECRET, USER, false, DAY1, { store, rate });
    await recordBotActivity(SECRET, USER, false, DAY2, { store, rate });
    assert.equal((await store.get(utcDay(DAY1))).users, 1);
    assert.equal((await store.get(utcDay(DAY2))).users, 1);
    assert.notEqual(anonUserHash(SECRET, utcDay(DAY1), USER), anonUserHash(SECRET, utcDay(DAY2), USER));
  });

  it("stores no raw user id: dedupe key is a day-scoped hash with ~48h expiry; totals hold only numbers", async () => {
    const store = new MemoryBotStatsStore();
    const rate = new FakeRateStore();
    await recordBotActivity(SECRET, USER, true, DAY1, { store, rate });
    const ops = rate.calls.flatMap((c) => c.ops ?? []);
    assert.equal(ops.length, 1);
    const key = ops[0]!.key;
    assert.ok(!key.includes(String(USER)), "raw id must not appear in the key");
    assert.ok(!key.includes(SECRET), "secret must not appear in the key");
    assert.match(key, /^tgdau:2026-12-09:[0-9a-f]{32}$/);
    assert.equal(ops[0]!.windowMs, DEDUPE_TTL_MS);
    const dump = JSON.stringify([...store.days.entries()]);
    assert.ok(!dump.includes(String(USER)));
    assert.deepEqual(Object.keys(store.days.get("2026-12-09")!).sort(), ["messages", "starts", "users"]);
  });

  it("fails open: a throwing or hanging store never throws", async () => {
    const throwing: BotStatsStore = { incr: async () => { throw new Error("down"); }, get: async () => { throw new Error("down"); } };
    await recordBotActivity(SECRET, USER, true, DAY1, { store: throwing, rate: new MemoryRateStore() });
    const hanging: BotStatsStore = { incr: () => new Promise(() => {}), get: async () => ({ users: 0, messages: 0, starts: 0 }) };
    const t0 = Date.now();
    await recordBotActivity(SECRET, USER, true, DAY1, { store: hanging, rate: new MemoryRateStore(), timeoutMs: 50 });
    assert.ok(Date.now() - t0 < 1000);
    await recordBotActivity(undefined, USER, true, DAY1, { store: throwing });
  });

  it("readBotStats returns the last 30 UTC days, newest first, zero-filled", async () => {
    const store = new MemoryBotStatsStore();
    await recordBotActivity(SECRET, USER, true, DAY1, { store, rate: new MemoryRateStore() });
    const rows = await readBotStats(DAY2, 30, store);
    assert.equal(rows.length, 30);
    assert.deepEqual(rows[0], { day: "2026-12-10", users: 0, messages: 0, starts: 0 });
    assert.deepEqual(rows[1], { day: "2026-12-09", users: 1, messages: 1, starts: 1 });
  });
});
