// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Weighted odds Option 2 (Joe 2026-12-23): 50 entries; sealed spot ranges
 * 1-10:1%, 11-15:5%, 16-20:7%, 21-25:10%, 26-30:15%, 31-40:27%,
 * 41-50:35%. Rules versioning is the crux: existing envelopes (no
 * rulesVersion field) keep legacy 30-50 rules for entry/claim/verify;
 * new seals get weighted v2. The commitment binds version+odds through
 * rulesHash, so an envelope cannot verify under the other table.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  GIVEAWAY_RULES_VERSION_LEGACY,
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  GIVEAWAY_WEIGHTED_BUCKETS,
  GIVEAWAY_WEIGHTED_TOTAL_WEIGHT,
  drawWeightedSpot,
  giveawaySpotRange,
  isGiveawaySpot,
  weightedSpotForIndex,
} from "./giveaway-odds.ts";
import {
  GIVEAWAY_MAINNET_DESCRIPTION,
  GIVEAWAY_MAINNET_OG_PATH,
  GIVEAWAY_MAINNET_RULES,
  giveawayMainnetRules,
  publicGiveawaySnapshot,
  type GiveawayMainnetInternal,
} from "./giveaway-mainnet.ts";
import {
  dropTestRulesHash,
  mainnetRulesHash,
  mainnetRulesText,
  verifyDropTestSnapshotCommitment,
  verifyGiveawayMainnetCommitment,
  verifyGiveawayMainnetSnapshot,
} from "./giveaway-verify.ts";
import { DROP_TEST_CLAIM_WINDOW_MS, dropTestCommitment } from "./drop-test.ts";
import {
  GIVEAWAY_PRACTICE_RULES,
  giveawayPracticeRules,
  giveawaySenderSummary,
} from "./giveaway-practice.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const ID = "AbCdEfGhIjKlMnOpQrStUvWx";
const SALT = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab";

function internal(over: Partial<GiveawayMainnetInternal> = {}): GiveawayMainnetInternal {
  return {
    id: ID,
    state: "open",
    sender: "11111111111111111111111111111111",
    envelope: "11111111111111111111111111111112",
    prizeLamports: 1_000_000,
    count: 5,
    winningEntry: 40,
    salt: SALT,
    ipSalt: SALT,
    commitment: "x".repeat(64),
    rulesHash: mainnetRulesHash(GIVEAWAY_RULES_VERSION_LEGACY),
    rulesVersion: GIVEAWAY_RULES_VERSION_LEGACY,
    createdAt: 1,
    intentExpiresAt: 2,
    entryExpiresAt: 3,
    claimDeadline: null,
    fundingSig: "sig",
    pendingFundingSig: "sig",
    payoutSig: null,
    payoutAddress: null,
    payoutLamports: null,
    payoutLastValidBlockHeight: null,
    winnerCookieHash: null,
    claimTokenHash: null,
    claimRotations: 0,
    envelopeCipher: "{}",
    ...over,
  };
}

describe("weighted odds table (Option 2 exact)", () => {
  it("buckets, percents and integer weights sum exactly", () => {
    assert.deepEqual(
      GIVEAWAY_WEIGHTED_BUCKETS.map((b) => [b.min, b.max, b.percent]),
      [
        [1, 10, 1],
        [11, 15, 5],
        [16, 20, 7],
        [21, 25, 10],
        [26, 30, 15],
        [31, 40, 27],
        [41, 50, 35],
      ],
    );
    assert.equal(GIVEAWAY_WEIGHTED_BUCKETS.reduce((s, b) => s + b.percent, 0), 100);
    assert.equal(GIVEAWAY_WEIGHTED_TOTAL_WEIGHT, 1000);
    assert.equal(
      GIVEAWAY_WEIGHTED_BUCKETS.reduce((s, b) => s + (b.max - b.min + 1) * b.weightPerEntry, 0),
      1000,
    );
    // Average opening 33.975 (~34.0); opens by 10:1%, 25:23%, 40:65%, 50:100%.
    let weightedSum = 0;
    for (let spot = 1; spot <= 50; spot++) {
      const bucket = GIVEAWAY_WEIGHTED_BUCKETS.find((b) => spot >= b.min && spot <= b.max)!;
      weightedSum += spot * bucket.weightPerEntry;
    }
    assert.equal(weightedSum / 1000, 33.975);
    const by = (n: number) =>
      GIVEAWAY_WEIGHTED_BUCKETS.filter((b) => b.max <= n).reduce((s, b) => s + b.percent, 0);
    assert.equal(by(10), 1);
    assert.equal(by(25), 23);
    assert.equal(by(40), 65);
    assert.equal(by(50), 100);
  });

  it("every weight index maps inside 1-50 with exact bucket counts", () => {
    const counts = new Map<number, number>();
    for (let r = 0; r < 1000; r++) {
      const spot = weightedSpotForIndex(r);
      assert.ok(spot >= 1 && spot <= 50, `index ${r} -> ${spot}`);
      counts.set(spot, (counts.get(spot) ?? 0) + 1);
    }
    for (const bucket of GIVEAWAY_WEIGHTED_BUCKETS) {
      for (let spot = bucket.min; spot <= bucket.max; spot++) {
        assert.equal(counts.get(spot), bucket.weightPerEntry, `spot ${spot}`);
      }
    }
    assert.throws(() => weightedSpotForIndex(-1));
    assert.throws(() => weightedSpotForIndex(1000));
    assert.throws(() => weightedSpotForIndex(1.5));
  });

  it("boundary spots land on the exact cumulative edges", () => {
    // Cumulative weights: 1-10:10, 11-15:60, 16-20:130, 21-25:230,
    // 26-30:380, 31-40:650, 41-50:1000.
    const edges: Array<[number, number]> = [
      [0, 1], [9, 10], [10, 11], [59, 15], [60, 16], [129, 20], [130, 21],
      [229, 25], [230, 26], [379, 30], [380, 31], [649, 40], [650, 41], [999, 50],
    ];
    for (const [r, spot] of edges) assert.equal(weightedSpotForIndex(r), spot, `index ${r}`);
  });

  it("draw uses rejection sampling: values at/above the limit are redrawn, no modulo bias", () => {
    const limit = Math.floor(2 ** 32 / 1000) * 1000;
    const seq = [limit, 2 ** 32 - 1, limit - 1];
    let i = 0;
    // limit-1 mod 1000 = 999 -> spot 50; first two draws must be rejected.
    assert.equal(drawWeightedSpot(() => seq[i++]), 50);
    assert.equal(i, 3);
    assert.equal(drawWeightedSpot(() => 0), 1);
    assert.throws(() => drawWeightedSpot(() => -1));
    assert.throws(() => drawWeightedSpot(() => 2 ** 32));
    assert.throws(() => drawWeightedSpot(() => 1.5));
  });

  it("spot ranges per version", () => {
    assert.deepEqual(giveawaySpotRange(GIVEAWAY_RULES_VERSION_LEGACY), { min: 30, max: 50 });
    assert.deepEqual(giveawaySpotRange(GIVEAWAY_RULES_VERSION_WEIGHTED), { min: 1, max: 50 });
    assert.equal(isGiveawaySpot(GIVEAWAY_RULES_VERSION_LEGACY, 29), false);
    assert.equal(isGiveawaySpot(GIVEAWAY_RULES_VERSION_LEGACY, 30), true);
    assert.equal(isGiveawaySpot(GIVEAWAY_RULES_VERSION_WEIGHTED, 1), true);
    assert.equal(isGiveawaySpot(GIVEAWAY_RULES_VERSION_WEIGHTED, 51), false);
    assert.equal(isGiveawaySpot(GIVEAWAY_RULES_VERSION_WEIGHTED, 0), false);
  });
});

describe("rules versioning binds the odds table", () => {
  it("legacy rules text is byte-identical to the live drop's v1 text", () => {
    assert.match(mainnetRulesText(GIVEAWAY_RULES_VERSION_LEGACY), /^solportal-giveaway-mainnet-v1\|/);
    assert.match(mainnetRulesText(GIVEAWAY_RULES_VERSION_LEGACY), /\|range=30-50\|/);
    assert.doesNotMatch(mainnetRulesText(GIVEAWAY_RULES_VERSION_LEGACY), /weighted/);
  });

  it("weighted rules text binds version and the full odds table; default is weighted", () => {
    const text = mainnetRulesText(GIVEAWAY_RULES_VERSION_WEIGHTED);
    assert.match(text, /^solportal-giveaway-mainnet-v2\|/);
    assert.match(text, /odds=weighted:1-10:1,11-15:5,16-20:7,21-25:10,26-30:15,31-40:27,41-50:35/);
    assert.match(text, /feeBps=0/);
    assert.equal(mainnetRulesText(), text);
    assert.notEqual(
      mainnetRulesHash(GIVEAWAY_RULES_VERSION_LEGACY),
      mainnetRulesHash(GIVEAWAY_RULES_VERSION_WEIGHTED),
    );
  });

  it("old envelope verifies under legacy only; new under weighted only (incl. overlap spot)", () => {
    for (const spot of [1, 10, 29, 30, 40, 50]) {
      const legacyCommitment = dropTestCommitment(ID, spot, SALT, mainnetRulesHash(1));
      const weightedCommitment = dropTestCommitment(ID, spot, SALT, mainnetRulesHash(2));
      if (spot >= 30) {
        assert.equal(verifyGiveawayMainnetCommitment(ID, spot, SALT, legacyCommitment, 1), true);
      } else {
        // A legacy envelope can never hold a spot below 30.
        assert.equal(verifyGiveawayMainnetCommitment(ID, spot, SALT, legacyCommitment, 1), false);
      }
      assert.equal(verifyGiveawayMainnetCommitment(ID, spot, SALT, legacyCommitment, 2), false);
      assert.equal(verifyGiveawayMainnetCommitment(ID, spot, SALT, weightedCommitment, 2), true);
      assert.equal(verifyGiveawayMainnetCommitment(ID, spot, SALT, weightedCommitment, 1), false);
    }
    // Tampered spot/salt never verifies under either version.
    const c = dropTestCommitment(ID, 41, SALT, mainnetRulesHash(2));
    assert.equal(verifyGiveawayMainnetCommitment(ID, 42, SALT, c, 2), false);
    assert.equal(verifyGiveawayMainnetCommitment(ID, 51, SALT, c, 2), false);
    assert.equal(verifyGiveawayMainnetCommitment(ID, 0, SALT, c, 2), false);
  });

  it("snapshot carries rulesVersion and version range; legacy record stays 30-50", () => {
    const legacy = publicGiveawaySnapshot(internal(), 10);
    assert.equal(legacy.rulesVersion, 1);
    assert.equal(legacy.rangeMin, 30);
    assert.equal(legacy.rangeMax, 50);
    const weighted = publicGiveawaySnapshot(
      internal({ rulesVersion: 2, rulesHash: mainnetRulesHash(2), winningEntry: 3 }),
      10,
    );
    assert.equal(weighted.rulesVersion, 2);
    assert.equal(weighted.rangeMin, 1);
    assert.equal(weighted.rangeMax, 50);
  });
});

describe("version-appropriate copy", () => {
  it("new-drop rules show the weighted table, no guaranteed-lose wording", () => {
    const joined = GIVEAWAY_MAINNET_RULES.join("\n");
    assert.match(joined, /Entry 1 can win\. Odds rise as it fills\./);
    for (const row of ["1–10: 1%", "11–15: 5%", "16–20: 7%", "21–25: 10%", "26–30: 15%", "31–40: 27%", "41–50: 35%"]) {
      assert.ok(joined.includes(row), row);
    }
    assert.doesNotMatch(joined, /cannot win|30–50|30-50/);
    assert.deepEqual(giveawayMainnetRules(2), GIVEAWAY_MAINNET_RULES);
  });

  it("legacy rules keep the truthful old wording for the live drop", () => {
    const joined = giveawayMainnetRules(1).join("\n");
    assert.match(joined, /One sealed entry spot 30-50 opens it, locked before entry 1\./);
    assert.match(joined, /Entries 1-29 cannot win\./);
  });

  it("Practice rules mirror weighted; legacy practice wording preserved", () => {
    assert.match(GIVEAWAY_PRACTICE_RULES.join("\n"), /Entry 1 can win\. Odds rise as it fills\./);
    assert.doesNotMatch(GIVEAWAY_PRACTICE_RULES.join("\n"), /cannot open|30-50/);
    assert.match(giveawayPracticeRules(1).join("\n"), /Entries 1-29 cannot open it\./);
    const summary = giveawaySenderSummary(1_000_000n).join("\n");
    assert.match(summary, /Entry 1 can win/);
    assert.doesNotMatch(summary, /cannot open|spot 30-50/);
    assert.match(summary, /SolPortal fee: 0/);
  });

  it("generic OG is v=4 and description states weighted truth, no private data", () => {
    assert.equal(GIVEAWAY_MAINNET_OG_PATH, "/api/giveaway/og?v=4");
    assert.match(GIVEAWAY_MAINNET_DESCRIPTION, /Entry 1 can win/);
    assert.doesNotMatch(GIVEAWAY_MAINNET_DESCRIPTION, /cannot win|30-50/);
  });

  it("server wires weighted draw for new seals and same-version redraw on rescue", () => {
    const server = read("./giveaway-mainnet.server.ts");
    assert.match(server, /drawWeightedSpot/);
    assert.match(server, /rulesVersion: GIVEAWAY_RULES_VERSION_WEIGHTED/);
    // Rescue rotation redraws under the record's own version, never upgrades it.
    assert.match(server, /record\.rulesVersion/);
    assert.doesNotMatch(server, /randomInt\(GIVEAWAY_MAINNET_RANGE_MIN/);
    const dropServer = read("./drop-test.server.ts");
    assert.match(dropServer, /drawWeightedSpot/);
  });

  it("entry/sender surfaces switch copy by snapshot rulesVersion", () => {
    const entry = read("../../components/vela/giveaway-mainnet-entry.tsx");
    assert.match(entry, /snapshot\.rulesVersion/);
    assert.match(entry, /giveawayMainnetRules\(/);
    const sender = read("../../components/vela/giveaway-mainnet-sender.tsx");
    assert.match(sender, /sealedRulesVersion/);
    assert.match(sender, /GIVEAWAY_WEIGHTED_HEADLINE/);
    // Legacy Post-on-X copy still exists for the live old drop.
    assert.match(sender, /One sealed spot 30–50/);
  });
});

describe("server: new seals weighted, legacy envelopes untouched", () => {
  it("intent seals v2 and entry 1 can win; legacy record still enters under v1", async () => {
    const { Keypair } = await import("@solana/web3.js");
    const { GIVEAWAY_HELD_OUTCOME } = await import("./giveaway-mainnet.ts");
    const { MemoryGiveawayStore, handleGiveawayCounter, handleGiveawayEntry, handleGiveawayFund, handleGiveawayIntent } =
      await import("./giveaway-mainnet.server.ts");
    const NOW = 1_800_000_000_000;
    const sender = Keypair.fromSeed(new Uint8Array(32).fill(3)).publicKey.toBase58();
    const env = {
      GIVEAWAY_CUSTODY_ENABLED: "1",
      GIVEAWAY_CUSTODY_MASTER_KEY: Buffer.alloc(32, 7).toString("base64url"),
      GIVEAWAY_UNCLAIMED_OUTCOME: GIVEAWAY_HELD_OUTCOME,
      DROP_TEST_TURNSTILE_SITE_KEY: "site",
      DROP_TEST_TURNSTILE_SECRET_KEY: "secret",
      VERCEL_ENV: "production",
    };
    const req = (path: string, body?: unknown, cookie?: string) =>
      new Request(`https://app.solportalwallet.com${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://app.solportalwallet.com",
          "x-vercel-forwarded-for": "203.0.113.60",
          ...(cookie ? { cookie } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    let n = 0;
    const store = new MemoryGiveawayStore();
    const deps = {
      env,
      now: NOW,
      store,
      verifier: async () => true,
      rateStore: { consume: async () => ({ ok: true }) } as never,
      priceCents: async () => 12_000n,
      randomBytes: (len: number) => new Uint8Array(len).fill(11 + n++),
      randomWinningEntry: () => 1, // weighted: entry 1 can win
      rpc: {
        getTransaction: async () => null as unknown,
        getBalance: async () => 0,
        getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 999 }),
        sendRawTransaction: async () => "payout-sig",
        signatureStatus: async () => ({ err: null, confirmationStatus: "finalized" }),
        getBlockHeight: async () => 500,
      },
    };
    const intentRes = await handleGiveawayIntent(
      req("/api/giveaway/intent", { sender, prizeSol: "0.001" }),
      deps as never,
    );
    const intent = (await intentRes.json()) as Record<string, unknown>;
    assert.equal(intentRes.status, 201, JSON.stringify(intent));
    assert.equal(intent.rulesVersion, 2);
    assert.equal(intent.rulesHash, mainnetRulesHash(2));
    const id = String(intent.id);
    const record = await store.get(id);
    assert.equal(record?.rulesVersion, 2);
    assert.equal(record?.winningEntry, 1);
    assert.equal(
      verifyGiveawayMainnetCommitment(id, 1, record!.salt, record!.commitment, 2),
      true,
    );
    assert.equal(
      verifyGiveawayMainnetCommitment(id, 1, record!.salt, record!.commitment, 1),
      false,
    );
    // Fund exactly, then entry 1 wins under weighted rules.
    deps.rpc.getTransaction = async () => ({
      slot: 1,
      blockTime: Math.floor(NOW / 1000),
      meta: { err: null, fee: 8000, innerInstructions: [] },
      transaction: {
        signatures: ["5".repeat(88)],
        message: {
          accountKeys: [
            { pubkey: sender, signer: true, writable: true },
            { pubkey: String(intent.envelope), signer: false, writable: true },
          ],
          instructions: [
            {
              program: "system",
              programId: "11111111111111111111111111111111",
              parsed: {
                type: "transfer",
                info: { source: sender, destination: String(intent.envelope), lamports: Number(intent.transferLamports) },
              },
            },
          ],
        },
      },
    });
    const fundRes = await handleGiveawayFund(
      req(`/api/giveaway/${id}/fund`, { signature: "5".repeat(88) }),
      id,
      deps as never,
    );
    assert.equal(fundRes.status, 200, await fundRes.clone().text());
    const entryRes = await handleGiveawayEntry(
      req(`/api/giveaway/${id}/entry`, { action: "enter", idempotencyKey: "weighted-key-0001", turnstileToken: "t" }, "sp_giveaway=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
      id,
      deps as never,
    );
    const entry = (await entryRes.json()) as Record<string, unknown>;
    assert.equal(entry.outcome, "winner", JSON.stringify(entry));
    assert.equal(entry.ordinal, 1);

    // Legacy envelope (live-drop shape): v1, spot 40, 5 entered. Counter
    // and entry keep working under old rules after the weighted deploy.
    const legacyStore = new MemoryGiveawayStore();
    const legacy = internal({
      id: "LegacyDropId_0123456789abcdefghi",
      count: 5,
      winningEntry: 40,
      entryExpiresAt: NOW + 60_000,
      intentExpiresAt: NOW - 60_000,
      commitment: dropTestCommitment("LegacyDropId_0123456789abcdefghi", 40, SALT, mainnetRulesHash(1)),
    });
    await legacyStore.create(legacy);
    const legacyDeps = { ...deps, store: legacyStore };
    const counterRes = await handleGiveawayCounter(
      req(`/api/giveaway/${legacy.id}/counter`),
      legacy.id,
      legacyDeps as never,
    );
    assert.equal(counterRes.status, 200, await counterRes.clone().text());
    const counter = (await counterRes.json()) as { snapshot: Record<string, unknown> };
    assert.equal(counter.snapshot.rulesVersion, 1);
    assert.equal(counter.snapshot.rangeMin, 30);
    assert.equal(counter.snapshot.count, 5);
    const legacyEntryRes = await handleGiveawayEntry(
      req(`/api/giveaway/${legacy.id}/entry`, { action: "enter", idempotencyKey: "legacy-key-000001", turnstileToken: "t" }, "sp_giveaway=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
      legacy.id,
      legacyDeps as never,
    );
    const legacyEntry = (await legacyEntryRes.json()) as Record<string, unknown>;
    assert.equal(legacyEntry.outcome, "counted", JSON.stringify(legacyEntry));
    assert.equal(legacyEntry.ordinal, 6);
    const after = await legacyStore.get(legacy.id);
    assert.equal(after?.rulesVersion, 1);
    assert.equal(after?.winningEntry, 40);
  });
});

describe("UI verify path binds claimed rulesVersion (review Medium, PR #469)", () => {
  // The exact snapshot-level functions the Verify buttons call: a stored
  // rulesHash alone must never verify a reveal under a claimed version
  // whose recomputed rules hash differs.
  const mainnetSnap = (over: Record<string, unknown>) => ({
    id: ID,
    commitment: "",
    rulesHash: "",
    rulesVersion: 1 as const,
    reveal: { winningEntry: 40, salt: SALT },
    ...over,
  });

  it("mainnet entry verify: correct v1 and v2 match; legacy shown as v2 does not", () => {
    const legacyCommitment = dropTestCommitment(ID, 40, SALT, mainnetRulesHash(1));
    const weightedCommitment = dropTestCommitment(ID, 40, SALT, mainnetRulesHash(2));
    // Correct legacy (live drop truth) and correct weighted both verify.
    assert.equal(
      verifyGiveawayMainnetSnapshot(
        mainnetSnap({ commitment: legacyCommitment, rulesHash: mainnetRulesHash(1), rulesVersion: 1 }),
      ),
      true,
    );
    assert.equal(
      verifyGiveawayMainnetSnapshot(
        mainnetSnap({ commitment: weightedCommitment, rulesHash: mainnetRulesHash(2), rulesVersion: 2 }),
      ),
      true,
    );
    // Tampered: legacy commitment + legacy hash, but snapshot claims v2
    // (weighted table shown) — must NOT verify match.
    assert.equal(
      verifyGiveawayMainnetSnapshot(
        mainnetSnap({ commitment: legacyCommitment, rulesHash: mainnetRulesHash(1), rulesVersion: 2 }),
      ),
      false,
    );
    // Reverse tamper: weighted commitment + hash claimed as legacy v1.
    assert.equal(
      verifyGiveawayMainnetSnapshot(
        mainnetSnap({ commitment: weightedCommitment, rulesHash: mainnetRulesHash(2), rulesVersion: 1 }),
      ),
      false,
    );
    // Stored hash disagrees with claimed version even if commitment is v2.
    assert.equal(
      verifyGiveawayMainnetSnapshot(
        mainnetSnap({ commitment: weightedCommitment, rulesHash: mainnetRulesHash(1), rulesVersion: 2 }),
      ),
      false,
    );
    // No reveal never matches.
    assert.equal(
      verifyGiveawayMainnetSnapshot(
        mainnetSnap({ commitment: legacyCommitment, rulesHash: mainnetRulesHash(1), reveal: null }),
      ),
      false,
    );
  });

  it("practice verify: correct v1/v2/harness match; legacy shown as v2 does not", () => {
    const snap = (over: Record<string, unknown>) => ({
      id: ID,
      commitment: "",
      rulesHash: "",
      rulesVersion: 1 as const,
      claimWindowMs: DROP_TEST_CLAIM_WINDOW_MS,
      harness: false,
      reveal: { winningEntry: 40, salt: SALT },
      ...over,
    });
    const legacyHash = dropTestRulesHash(DROP_TEST_CLAIM_WINDOW_MS, false, 1);
    const weightedHash = dropTestRulesHash(DROP_TEST_CLAIM_WINDOW_MS, false, 2);
    const legacyCommitment = dropTestCommitment(ID, 40, SALT, legacyHash);
    const weightedCommitment = dropTestCommitment(ID, 40, SALT, weightedHash);
    assert.equal(
      verifyDropTestSnapshotCommitment(snap({ commitment: legacyCommitment, rulesHash: legacyHash, rulesVersion: 1 })),
      true,
    );
    assert.equal(
      verifyDropTestSnapshotCommitment(
        snap({ commitment: weightedCommitment, rulesHash: weightedHash, rulesVersion: 2 }),
      ),
      true,
    );
    // Tampered: legacy commitment + legacy hash claimed as v2.
    assert.equal(
      verifyDropTestSnapshotCommitment(snap({ commitment: legacyCommitment, rulesHash: legacyHash, rulesVersion: 2 })),
      false,
    );
    // Stored hash disagrees with claimed version.
    assert.equal(
      verifyDropTestSnapshotCommitment(
        snap({ commitment: weightedCommitment, rulesHash: legacyHash, rulesVersion: 2 }),
      ),
      false,
    );
    // Harness variant binds claim window + harness flag from the snapshot.
    const harnessHash = dropTestRulesHash(60_000, true, 2);
    const harnessCommitment = dropTestCommitment(ID, 3, SALT, harnessHash);
    const harnessSnap = {
      commitment: harnessCommitment,
      rulesHash: harnessHash,
      rulesVersion: 2 as const,
      claimWindowMs: 60_000,
      harness: true,
      reveal: { winningEntry: 3, salt: SALT },
    };
    assert.equal(verifyDropTestSnapshotCommitment(snap(harnessSnap)), true);
    assert.equal(
      verifyDropTestSnapshotCommitment(snap({ ...harnessSnap, claimWindowMs: DROP_TEST_CLAIM_WINDOW_MS })),
      false,
    );
    assert.equal(verifyDropTestSnapshotCommitment(snap({ ...harnessSnap, harness: false })), false);
  });

  it("both Verify buttons call the snapshot verify, never stored-hash recompute", () => {
    const entry = read("../../components/vela/giveaway-mainnet-entry.tsx");
    assert.match(entry, /verifyGiveawayMainnetSnapshot\(snapshot\)/);
    assert.doesNotMatch(entry, /verifyDropTestCommitmentHex/);
    const practice = read("../../components/vela/drop-test-page.tsx");
    assert.match(practice, /verifyDropTestSnapshotCommitment\(snapshot\)/);
    assert.doesNotMatch(practice, /verifyDropTestCommitmentHex/);
  });
});
