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
  it("exact 1% fee math, winner full", () => {
    assert.equal(giveawayFeeLamports(1_000_000n), 10_000n, "0.001 SOL prize fee 0.00001 SOL");
    assert.equal(giveawayFeeLamports(10_000_000n), 100_000n);
    assert.equal(giveawayFeeLamports(100_000_000n), 1_000_000n);
    assert.equal(giveawayFeeLamports(1_000_001n), 10_001n, "ceiling lamports");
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
    assert.equal(ok.ok && ok.senderTotalLamports, 1_010_000n);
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

  it("rules hash binds caps, fee, clocks, outcome; no charity in code", () => {
    const text = giveawayRulesText("rollover-next-envelope");
    assert.match(text, /feeBps=100/);
    assert.match(text, /minLamports=1000000/);
    assert.doesNotMatch(text, /charity/i);
    assert.notEqual(giveawayRulesHash("rollover-next-envelope"), giveawayRulesHash("counsel-approved-outcome"));
  });

  it("envelope seal/reveal roundtrip, wrong state and tamper reveal nothing", () => {
    assert.equal(giveawayCustodyEnabled({}), false, "flag-off by default");
    assert.equal(giveawayCustodyEnabled(ENV), true);
    assert.equal(sealGiveawaySecret("drop-1", "secret-value", {}), null, "missing master key fails closed");
    const envelope = sealGiveawaySecret("drop-1", "secret-value", ENV)!;
    assert.equal(JSON.stringify(envelope).includes("secret-value"), false, "ciphertext carries no plaintext");
    assert.equal(revealGiveawaySecret("drop-1", envelope, "open", ENV), null, "decrypt outside winner state refused");
    assert.equal(revealGiveawaySecret("drop-1", envelope, "revealed", ENV), null, "second reveal refused by state");
    assert.equal(revealGiveawaySecret("drop-2", envelope, "opened", ENV), null, "AAD binds drop id");
    const tampered = { ...envelope, ciphertext: Buffer.from("tampered!!").toString("base64url") };
    assert.equal(revealGiveawaySecret("drop-1", tampered, "opened", ENV), null);
    assert.equal(revealGiveawaySecret("drop-1", envelope, "opened", ENV), "secret-value");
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
      "drop-1",
      1_000_000n,
    );
    assert.equal(result.outcome, "reserved");
    assert.deepEqual(seen[1], ["giveaway:custody:aggregate-lamports", "giveaway:custody:drops"]);
    assert.deepEqual(seen[2], ["drop-1", 1_000_000, 500_000_000, 5]);
  });
});
