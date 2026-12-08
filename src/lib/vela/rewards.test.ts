// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Pin the zone so local-day logic (and the DST case) is tested as Joe's phone sees it.
process.env.TZ = "America/New_York";

import { test } from "node:test";
import assert from "node:assert/strict";
import { claimReward, dayKey, EMPTY_REWARDS, formatClaimDay, newerRewards, nextRewardDay, rewardStatus, type Rewards } from "@/lib/vela/rewards";

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
const claimed = (lastClaim: string, streak: number, freeTrades = 0): Rewards => ({ streak, lastClaim, freeTrades });

test("dayKey is the local calendar day", () => {
  assert.equal(dayKey(at(2026, 11, 29, 0, 5)), "2026-11-29");
  assert.equal(dayKey(at(2026, 11, 29, 23, 59)), "2026-11-29");
});

test("first claim is Day 1", () => {
  assert.deepEqual(rewardStatus(EMPTY_REWARDS, at(2026, 11, 28)), { day: 1, claimable: true });
  const r = claimReward(EMPTY_REWARDS, at(2026, 11, 28));
  assert.deepEqual(r, { next: claimed("2026-11-28", 1, 1), gained: 1 });
});

test("Nov 28 then Nov 29 is Day 2", () => {
  const day1 = claimReward(EMPTY_REWARDS, at(2026, 11, 28, 22))!.next;
  assert.deepEqual(rewardStatus(day1, at(2026, 11, 29, 7)), { day: 2, claimable: true });
  const day2 = claimReward(day1, at(2026, 11, 29, 7))!;
  assert.equal(day2.next.streak, 2);
  assert.equal(day2.next.freeTrades, 2);
});

test("late night then just after midnight still continues", () => {
  const day1 = claimReward(EMPTY_REWARDS, at(2026, 11, 28, 23, 58))!.next;
  assert.deepEqual(rewardStatus(day1, at(2026, 11, 29, 0, 1)), { day: 2, claimable: true });
});

test("Nov 30 then Dec 1 continues across the month boundary", () => {
  assert.deepEqual(rewardStatus(claimed("2026-11-30", 3), at(2026, 12, 1)), { day: 4, claimable: true });
});

test("Dec 31 then Jan 1 continues across the year boundary", () => {
  assert.deepEqual(rewardStatus(claimed("2026-12-31", 2), at(2027, 1, 1)), { day: 3, claimable: true });
});

test("across the DST change (Nov 1 2026, America/New_York) continues", () => {
  assert.deepEqual(rewardStatus(claimed("2026-10-31", 1), at(2026, 11, 1, 1, 30)), { day: 2, claimable: true });
  assert.deepEqual(rewardStatus(claimed("2027-03-13", 1), at(2027, 3, 14, 3, 30)), { day: 2, claimable: true });
});

test("a gap of two days restarts at Day 1, unused free trades stay", () => {
  const status = rewardStatus(claimed("2026-11-27", 1, 1), at(2026, 11, 29));
  assert.deepEqual(status, { day: 1, claimable: true });
  const r = claimReward(claimed("2026-11-27", 1, 1), at(2026, 11, 29))!;
  assert.deepEqual(r.next, claimed("2026-11-29", 1, 2));
});

test("after Day 7 the next day starts again at Day 1", () => {
  assert.deepEqual(rewardStatus(claimed("2026-11-28", 7), at(2026, 11, 29)), { day: 1, claimable: true });
});

test("Day 7 pays 5", () => {
  assert.equal(claimReward(claimed("2026-11-28", 6), at(2026, 11, 29))!.gained, 5);
});

test("same day is not claimable twice", () => {
  const r = claimed("2026-11-29", 2, 2);
  assert.deepEqual(rewardStatus(r, at(2026, 11, 29, 23)), { day: 2, claimable: false });
  assert.equal(claimReward(r, at(2026, 11, 29, 23)), null);
});

test("nextRewardDay: what tomorrow brings", () => {
  assert.equal(nextRewardDay(claimed("2026-11-29", 2), at(2026, 11, 29)), 3);
  assert.equal(nextRewardDay(claimed("2026-11-29", 7), at(2026, 11, 29)), 1);
  assert.equal(nextRewardDay(claimed("2026-11-28", 2), at(2026, 11, 29)), 1); // not claimed yet today
});

test("formatClaimDay reads the key as a local day", () => {
  assert.equal(formatClaimDay("2026-11-28"), "Sat, Nov 28");
  assert.equal(formatClaimDay(null), null);
  assert.equal(formatClaimDay("garbage"), null);
});

test("newerRewards keeps the later check-in on hydration", () => {
  const saved = claimed("2026-11-28", 1, 1);
  const fresh = claimed("2026-11-29", 2, 2);
  assert.deepEqual(newerRewards(saved, fresh), fresh);
  assert.deepEqual(newerRewards(fresh, saved), fresh);
  assert.deepEqual(newerRewards(saved, EMPTY_REWARDS), saved); // defaults never overwrite a saved streak
  assert.deepEqual(newerRewards(undefined, EMPTY_REWARDS), EMPTY_REWARDS);
  assert.deepEqual(newerRewards({ junk: 1 }, fresh), fresh);
  // Same day: saved wins (it carries free trades spent since).
  assert.deepEqual(newerRewards(claimed("2026-11-29", 2, 0), claimed("2026-11-29", 2, 2)), claimed("2026-11-29", 2, 0));
});
