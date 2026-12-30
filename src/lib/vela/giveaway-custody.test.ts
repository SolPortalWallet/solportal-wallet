// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import {
  canDecryptGiveaway,
  canTransitionGiveaway,
  decideGiveawaySeal,
  giveawayFeeLamports,
  giveawayRulesHash,
  giveawayRulesText,
} from "./giveaway-custody.ts";
import {
  GIVEAWAY_RELEASE_LUA,
  GIVEAWAY_RESERVE_LUA,
  giveawayCustodyEnabled,
  reserveGiveawayCustody,
  revealGiveawaySecret,
  sealGiveawaySecret,
} from "./giveaway-custody.server.ts";

const ENV = {
  GIVEAWAY_CUSTODY_ENABLED: "1",
  GIVEAWAY_CUSTODY_MASTER_KEY: randomBytes(32).toString("base64url"),
};

describe("giveaway custody core", () => {
  it("no fee at any prize, winner full (Joe 2026-12-22)", () => {
    assert.equal(giveawayFeeLamports(1_000_000n), 0n, "0.001 SOL prize, fee 0");
    assert.equal(giveawayFeeLamports(10_000_000n), 0n);
    assert.equal(giveawayFeeLamports(100_000_000n), 0n);
    assert.equal(giveawayFeeLamports(1_000_001n), 0n, "no ceiling rounding leg");
  });

  it("seal decision caps: min, max SOL, max USD, aggregate, concurrent", () => {
    const base = { solUsdCents: 20_000n, aggregateLiveLamports: 0n, concurrentDrops: 0 };
    assert.deepEqual(decideGiveawaySeal({ ...base, prizeLamports: 999_999n }), { ok: false, reason: "below-min" });
    assert.equal(decideGiveawaySeal({ ...base, prizeLamports: 1_000_000n }).ok, true, "min 0.001 SOL allowed");
    assert.deepEqual(decideGiveawaySeal({ ...base, prizeLamports: 100_000_001n }), { ok: false, reason: "above-max-sol" });
    assert.deepEqual(
      decideGiveawaySeal({ ...base, solUsdCents: 30_000n, prizeLamports: 100_000_000n }),
      { ok: false, reason: "above-max-usd" },
      "$25 cap binds below 0.1 SOL at $300 SOL",
    );
    assert.deepEqual(
      decideGiveawaySeal({ ...base, aggregateLiveLamports: 450_000_000n, prizeLamports: 100_000_000n }),
      { ok: false, reason: "aggregate-cap" },
    );
    assert.deepEqual(
      decideGiveawaySeal({ ...base, concurrentDrops: 5, prizeLamports: 1_000_000n }),
      { ok: false, reason: "too-many-drops" },
    );
    const ok = decideGiveawaySeal({ ...base, prizeLamports: 1_000_000n });
    assert.equal(ok.ok && ok.feeLamports, 0n);
    assert.equal(ok.ok && ok.senderTotalLamports, 1_000_000n, "sender total is prize alone");
  });

  it("state machine and decrypt gate", () => {
    assert.equal(canTransitionGiveaway("open", "opened"), true);
    assert.equal(canTransitionGiveaway("opened", "revealed"), true);
    assert.equal(canTransitionGiveaway("revealed", "claimed"), true);
    assert.equal(canTransitionGiveaway("claimed", "open"), false);
    assert.equal(canDecryptGiveaway("opened"), true);
    for (const state of ["sealed", "open", "revealed", "claimed", "unclaimed"] as const) {
      assert.equal(canDecryptGiveaway(state), false, `no decrypt from ${state}`);
    }
  });

  it("rules hash binds caps, no-fee, clocks, outcome; no charity in code", () => {
    const text = giveawayRulesText("rollover-next-envelope");
    assert.match(text, /feeBps=0/);
    assert.match(text, /no-fee/);
    assert.doesNotMatch(text, /feeOnTop/);
    assert.match(text, /minLamports=1000000/);
    assert.doesNotMatch(text, /charity/i);
    assert.notEqual(giveawayRulesHash("rollover-next-envelope"), giveawayRulesHash("counsel-approved-outcome"));
  });

  it("envelope seal/reveal roundtrip, wrong state and tamper reveal nothing", () => {
    assert.equal(giveawayCustodyEnabled({}), false, "flag-off by default");
    assert.equal(giveawayCustodyEnabled(ENV), true);
    assert.equal(sealGiveawaySecret("drop-1-abcdefghijklmnopqrstuvwxy", "secret-value", {}), null, "missing master key fails closed");
    const keyOnly = { GIVEAWAY_CUSTODY_MASTER_KEY: ENV.GIVEAWAY_CUSTODY_MASTER_KEY };
    assert.equal(sealGiveawaySecret("drop-1-abcdefghijklmnopqrstuvwxy", "secret-value", keyOnly), null, "flag-off seals nothing even with master key");
    assert.equal(
      sealGiveawaySecret("drop-1-abcdefghijklmnopqrstuvwxy", "secret-value", { ...ENV, GIVEAWAY_CUSTODY_ENABLED: "0" }),
      null,
      "explicit flag 0 seals nothing",
    );
    const envelope = sealGiveawaySecret("drop-1-abcdefghijklmnopqrstuvwxy", "secret-value", ENV)!;
    assert.equal(JSON.stringify(envelope).includes("secret-value"), false, "ciphertext carries no plaintext");
    assert.equal(revealGiveawaySecret("drop-1-abcdefghijklmnopqrstuvwxy", envelope, "open", ENV), null, "decrypt outside winner state refused");
    assert.equal(revealGiveawaySecret("drop-1-abcdefghijklmnopqrstuvwxy", envelope, "revealed", ENV), null, "second reveal refused by state");
    assert.equal(revealGiveawaySecret("drop-2-abcdefghijklmnopqrstuvwxy", envelope, "opened", ENV), null, "AAD binds drop id");
    const tampered = { ...envelope, ciphertext: Buffer.from("tampered!!").toString("base64url") };
    assert.equal(revealGiveawaySecret("drop-1-abcdefghijklmnopqrstuvwxy", tampered, "opened", ENV), null);
    assert.equal(
      revealGiveawaySecret("drop-1-abcdefghijklmnopqrstuvwxy", envelope, "opened", { GIVEAWAY_CUSTODY_MASTER_KEY: ENV.GIVEAWAY_CUSTODY_MASTER_KEY }),
      null,
      "flag-off reveals nothing even with master key",
    );
    assert.equal(revealGiveawaySecret("drop-1-abcdefghijklmnopqrstuvwxy", envelope, "opened", ENV), "secret-value");
  });

  it("aggregate reservation Lua is capped, separate-prefix, idempotent-shaped", async () => {
    assert.match(GIVEAWAY_RESERVE_LUA, /aggregateCap/);
    assert.match(GIVEAWAY_RELEASE_LUA, /HDEL/);
    assert.doesNotMatch(GIVEAWAY_RESERVE_LUA + GIVEAWAY_RELEASE_LUA, /claim:|rl:|sendTransaction/);
    const seen: unknown[] = [];
    const result = await reserveGiveawayCustody(
      async (script, keys, args) => {
        seen.push(script, keys, args);
        return ["reserved", 1_000_000, 1];
      },
      "drop-1-abcdefghijklmnopqrstuvwxy",
      1_000_000n,
    );
    assert.equal(result.outcome, "reserved");
    assert.deepEqual(seen[1], ["giveaway:custody:aggregate-lamports", "giveaway:custody:drops", "giveaway:custody:intent-ips"]);
    assert.deepEqual(seen[2], ["drop-1-abcdefghijklmnopqrstuvwxy", 1_000_000, 500_000_000, 5, 1_000_000, 100_000_000, "", 0, 0, "giveaway:mainnet:"]);
    assert.match(GIVEAWAY_RESERVE_LUA, /minPrize/);
    assert.match(GIVEAWAY_RESERVE_LUA, /invalid/);
  });

  it("reserve validates prize bounds and drop id before Redis", async () => {
    let calls = 0;
    const evalRedis = async () => {
      calls += 1;
      return ["reserved", 0, 0];
    };
    const id = "drop-1-abcdefghijklmnopqrstuvwxy";
    for (const [dropId, prize] of [
      [id, 0n],
      [id, -1_000_000n],
      [id, 999_999n],
      [id, 100_000_001n],
      ["drop-1", 1_000_000n],
      ["bad id with spaces padding12345", 1_000_000n],
      ["", 1_000_000n],
    ] as const) {
      const result = await reserveGiveawayCustody(evalRedis, dropId, prize);
      assert.equal(result.outcome, "invalid", `${dropId} ${prize}`);
    }
    assert.equal(calls, 0, "invalid reserve never reaches Redis");
  });
});
