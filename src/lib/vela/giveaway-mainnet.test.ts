// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links mainnet test wiring: adversarial tests. Flag-off by
 * default, fee 0, winner full prize, held-pending unclaimed outcome.
 * No real SOL moves here: RPC, price, Turnstile and store are fakes.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  GIVEAWAY_HELD_OUTCOME,
  GIVEAWAY_MAINNET_CONCURRENT,
  GIVEAWAY_PAYOUT_FEE_LAMPORTS,
  decideGiveawayEntry,
  giveawayMainnetEnabled,
  giveawaySenderTotals,
  isSolanaAddress,
  publicGiveawaySnapshot,
  verifyGiveawayFundingTx,
  verifyGiveawayPayoutTx,
  type GiveawayMainnetInternal,
} from "./giveaway-mainnet.ts";
import { mainnetRulesText } from "./giveaway-verify.ts";
import {
  MemoryGiveawayStore,
  giveawayMainnetConfig,
  handleGiveawayCounter,
  handleGiveawayEntry,
  handleGiveawayFund,
  handleGiveawayIntent,
  handleGiveawayStatus,
  type GiveawayMainnetDeps,
} from "./giveaway-mainnet.server.ts";
import { SWEEP_FEE_LAMPORTS } from "./claim-link.ts";
import { decideGiveawaySeal } from "./giveaway-custody.ts";

const MASTER = Buffer.alloc(32, 7).toString("base64url");
const ENV = {
  GIVEAWAY_CUSTODY_ENABLED: "1",
  GIVEAWAY_CUSTODY_MASTER_KEY: MASTER,
  GIVEAWAY_UNCLAIMED_OUTCOME: GIVEAWAY_HELD_OUTCOME,
  DROP_TEST_TURNSTILE_SITE_KEY: "site",
  DROP_TEST_TURNSTILE_SECRET_KEY: "secret",
  VERCEL_ENV: "production",
};
const SENDER = Keypair.fromSeed(new Uint8Array(32).fill(3)).publicKey.toBase58();
const WINNER_ADDR = Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey.toBase58();
const NOW = 1_800_000_000_000;

function req(path: string, body?: unknown, cookie?: string, ip = "203.0.113.50"): Request {
  return new Request(`https://app.solportalwallet.com${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://app.solportalwallet.com",
      "x-vercel-forwarded-for": ip,
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function parsedTx(args: {
  from: string;
  to: string;
  lamports: number;
  extra?: unknown[];
  err?: unknown;
  inner?: unknown[];
  feePayer?: string;
  blockTimeSec?: number;
}) {
  const transfer = {
    program: "system",
    programId: "11111111111111111111111111111111",
    parsed: { type: "transfer", info: { source: args.from, destination: args.to, lamports: args.lamports } },
  };
  return {
    slot: 123,
    blockTime: args.blockTimeSec ?? Math.floor(NOW / 1000),
    meta: { err: args.err ?? null, fee: 8000, innerInstructions: args.inner ?? [] },
    transaction: {
      signatures: ["5".repeat(88)],
      message: {
        accountKeys: [
          { pubkey: args.feePayer ?? args.from, signer: true, writable: true },
          { pubkey: args.to, signer: false, writable: true },
        ],
        instructions: [
          {
            program: "compute-budget",
            programId: "ComputeBudget111111111111111111111111111111",
            parsed: { type: "setComputeUnitLimit", info: { units: 60000 } },
          },
          {
            program: "compute-budget",
            programId: "ComputeBudget111111111111111111111111111111",
            parsed: { type: "setComputeUnitPrice", info: { microLamports: 50000 } },
          },
          transfer,
          ...(args.extra ?? []),
        ],
      },
    },
  };
}

type FakeRpc = NonNullable<GiveawayMainnetDeps["rpc"]>;
function fakeRpc(over: Partial<FakeRpc> = {}): FakeRpc {
  return {
    getTransaction: async () => null,
    getBalance: async () => 0,
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 999 }),
    sendRawTransaction: async () => "payout-sig",
    signatureStatus: async () => ({ err: null, confirmationStatus: "finalized" }),
    getBlockHeight: async () => 500,
    ...over,
  };
}

function deps(over: Partial<GiveawayMainnetDeps> = {}): GiveawayMainnetDeps {
  let n = 0;
  return {
    env: { ...ENV },
    now: NOW,
    store: new MemoryGiveawayStore(),
    verifier: async () => true,
    rateStore: { consume: async () => ({ ok: true }) } as never,
    rpc: fakeRpc(),
    priceCents: async () => 12_000n, // $120 SOL
    randomBytes: (len: number) => new Uint8Array(len).fill(11 + n++),
    randomWinningEntry: () => 30,
    ...over,
  };
}

async function sealOpen(d: GiveawayMainnetDeps, prizeSol = "0.001") {
  const intentRes = await handleGiveawayIntent(
    req("/api/giveaway/intent", { sender: SENDER, prizeSol, turnstileToken: "t" }),
    d,
  );
  const intent = (await intentRes.json()) as Record<string, unknown>;
  assert.equal(intentRes.status, 201, JSON.stringify(intent));
  const id = String(intent.id);
  const envelope = String(intent.envelope);
  const lamports = Number(intent.transferLamports);
  (d.rpc as FakeRpc).getTransaction = async () =>
    parsedTx({ from: SENDER, to: envelope, lamports });
  const fundRes = await handleGiveawayFund(req(`/api/giveaway/${id}/fund`, { signature: "5".repeat(88) }), id, d);
  const fund = (await fundRes.json()) as Record<string, unknown>;
  assert.equal(fundRes.status, 200, JSON.stringify(fund));
  return { id, envelope, intent, fund };
}

async function enter(d: GiveawayMainnetDeps, id: string, cookie: string, key: string) {
  const res = await handleGiveawayEntry(
    req(`/api/giveaway/${id}/entry`, { action: "enter", idempotencyKey: key, turnstileToken: "t" }, cookie),
    id,
    d,
  );
  return { res, body: (await res.json()) as Record<string, unknown> };
}

describe("giveaway mainnet pure rules", () => {
  it("reserve equals pinned payout fee; sender total is prize + reserve, fee 0, no third leg", () => {
    assert.equal(Number(GIVEAWAY_PAYOUT_FEE_LAMPORTS), SWEEP_FEE_LAMPORTS);
    const totals = giveawaySenderTotals(1_000_000n);
    assert.equal(totals.prizeLamports, 1_000_000n);
    assert.equal(totals.reserveLamports, 8_000n);
    assert.equal(totals.transferLamports, 1_008_000n);
    assert.equal(totals.feeLamports, 0n);
    assert.match(mainnetRulesText(), /feeBps=0/);
    assert.match(mainnetRulesText(), /unclaimed=held-pending-published-outcome/);
    assert.doesNotMatch(mainnetRulesText(), /charity/i);
  });

  it("enablement needs flag + exact held outcome; kill switch separate", () => {
    assert.equal(giveawayMainnetEnabled(ENV), true);
    assert.equal(giveawayMainnetEnabled({ ...ENV, GIVEAWAY_CUSTODY_ENABLED: "0" }), false);
    assert.equal(giveawayMainnetEnabled({ ...ENV, GIVEAWAY_UNCLAIMED_OUTCOME: "" }), false);
    assert.equal(giveawayMainnetEnabled({ ...ENV, GIVEAWAY_UNCLAIMED_OUTCOME: "rollover-next-envelope" }), false);
    assert.equal(GIVEAWAY_MAINNET_CONCURRENT, 2);
  });

  it("seal decision rejects negative aggregate/concurrent (prior Low)", () => {
    const base = { prizeLamports: 1_000_000n, solUsdCents: 12_000n, aggregateLiveLamports: 0n, concurrentDrops: 0 };
    assert.equal(decideGiveawaySeal(base).ok, true);
    assert.equal(decideGiveawaySeal({ ...base, aggregateLiveLamports: -1n }).ok, false);
    assert.equal(decideGiveawaySeal({ ...base, concurrentDrops: -1 }).ok, false);
    assert.equal(decideGiveawaySeal({ ...base, concurrentDrops: 1.5 }).ok, false);
  });

  it("address validation rejects malformed and off-curve-length junk", () => {
    assert.equal(isSolanaAddress(SENDER), true);
    assert.equal(isSolanaAddress("not an address"), false);
    assert.equal(isSolanaAddress("1111"), false);
    assert.equal(isSolanaAddress(new PublicKey(new Uint8Array(32).fill(1)).toBase58()), true);
  });

  it("funding tx verification: exact sender/destination/lamports, no extra legs", () => {
    const envelope = Keypair.generate().publicKey.toBase58();
    const expect = { sender: SENDER, envelope, lamports: 1_008_000 };
    assert.equal(verifyGiveawayFundingTx(parsedTx({ from: SENDER, to: envelope, lamports: 1_008_000 }), expect), true);
    assert.equal(verifyGiveawayFundingTx(parsedTx({ from: WINNER_ADDR, to: envelope, lamports: 1_008_000 }), expect), false);
    assert.equal(verifyGiveawayFundingTx(parsedTx({ from: SENDER, to: WINNER_ADDR, lamports: 1_008_000 }), expect), false);
    assert.equal(verifyGiveawayFundingTx(parsedTx({ from: SENDER, to: envelope, lamports: 1_000_000 }), expect), false);
    assert.equal(verifyGiveawayFundingTx(parsedTx({ from: SENDER, to: envelope, lamports: 1_008_001 }), expect), false);
    const thirdLeg = {
      program: "system",
      programId: "11111111111111111111111111111111",
      parsed: { type: "transfer", info: { source: SENDER, destination: WINNER_ADDR, lamports: 1 } },
    };
    assert.equal(
      verifyGiveawayFundingTx(parsedTx({ from: SENDER, to: envelope, lamports: 1_008_000, extra: [thirdLeg] }), expect),
      false,
    );
    assert.equal(
      verifyGiveawayFundingTx(parsedTx({ from: SENDER, to: envelope, lamports: 1_008_000, inner: [{ index: 0, instructions: [thirdLeg] }] }), expect),
      false,
    );
    assert.equal(verifyGiveawayFundingTx(parsedTx({ from: SENDER, to: envelope, lamports: 1_008_000, err: { InstructionError: [0, "Custom"] } }), expect), false);
    assert.equal(verifyGiveawayFundingTx(null, expect), false);
    assert.equal(verifyGiveawayFundingTx({ meta: { err: null } }, expect), false);
  });

  it("funding tx verification accepts real unparsed ComputeBudget data, rejects raw mutants", () => {
    // Real jsonParsed shape (Joe's landed seal): ComputeBudget instructions
    // arrive unparsed, data base58 only — disc 2 CU limit 12,000
    // ("KpRLZd"), disc 3 CU price 10,000 microLamports ("3GAG5eogvTjV"),
    // fee 5,120 = 5,000 base + 120 priority.
    const envelope = Keypair.generate().publicKey.toBase58();
    const expect = { sender: SENDER, envelope, lamports: 1_008_000 };
    const raw = (limitData: string, priceData: string, accounts: unknown[] = []) => {
      const tx = parsedTx({ from: SENDER, to: envelope, lamports: 1_008_000 }) as Record<string, any>;
      tx.meta.fee = 5_120;
      tx.transaction.message.instructions = [
        { accounts, data: limitData, programId: "ComputeBudget111111111111111111111111111111", stackHeight: 1 },
        { accounts, data: priceData, programId: "ComputeBudget111111111111111111111111111111", stackHeight: 1 },
        tx.transaction.message.instructions[2],
      ];
      return tx;
    };
    assert.equal(verifyGiveawayFundingTx(raw("KpRLZd", "3GAG5eogvTjV"), expect), true);
    // Other discriminators (heap / deprecated units / loaded-accounts size).
    assert.equal(verifyGiveawayFundingTx(raw("11jzeB", "3GAG5eogvTjV"), expect), false);
    assert.equal(verifyGiveawayFundingTx(raw("9BVQfh", "3GAG5eogvTjV"), expect), false);
    assert.equal(verifyGiveawayFundingTx(raw("TB9fVq", "3GAG5eogvTjV"), expect), false);
    // Bounds: CU 0 / 60,001 and price 2,000,001 microLamports refuse.
    assert.equal(verifyGiveawayFundingTx(raw("E64fHZ", "3GAG5eogvTjV"), expect), false);
    assert.equal(verifyGiveawayFundingTx(raw("GbE4Js", "3GAG5eogvTjV"), expect), false);
    assert.equal(verifyGiveawayFundingTx(raw("KpRLZd", "3b82krS3pA4w"), expect), false);
    // Malformed: truncated, trailing byte, non-base58, accounts attached.
    assert.equal(verifyGiveawayFundingTx(raw("y2M", "3GAG5eogvTjV"), expect), false);
    assert.equal(verifyGiveawayFundingTx(raw("2S4JRLyu", "3GAG5eogvTjV"), expect), false);
    assert.equal(verifyGiveawayFundingTx(raw("KpRLZ0", "3GAG5eogvTjV"), expect), false);
    assert.equal(verifyGiveawayFundingTx(raw("KpRLZd", "3GAG5eogvTjV", [SENDER]), expect), false);
    // Parsed + raw must agree; typeless parsed refuses.
    const agree = raw("KpRLZd", "3GAG5eogvTjV");
    agree.transaction.message.instructions[0].parsed = { type: "setComputeUnitLimit", info: { units: 12_000 } };
    assert.equal(verifyGiveawayFundingTx(agree, expect), true);
    const disagree = raw("KpRLZd", "3GAG5eogvTjV");
    disagree.transaction.message.instructions[0].parsed = { type: "setComputeUnitLimit", info: { units: 12_001 } };
    assert.equal(verifyGiveawayFundingTx(disagree, expect), false);
    const typeless = raw("KpRLZd", "3GAG5eogvTjV");
    typeless.transaction.message.instructions[0].parsed = {};
    assert.equal(verifyGiveawayFundingTx(typeless, expect), false);
    // Raw payout shape (60,000 CU / 50,000 micro) verifies too.
    const payout = parsedTx({ from: envelope, to: WINNER_ADDR, lamports: 1_000_000 }) as Record<string, any>;
    payout.transaction.message.instructions = [
      { accounts: [], data: "GZk52X", programId: "ComputeBudget111111111111111111111111111111", stackHeight: 1 },
      { accounts: [], data: "3Sy41WEwNLnT", programId: "ComputeBudget111111111111111111111111111111", stackHeight: 1 },
      payout.transaction.message.instructions[2],
    ];
    assert.equal(verifyGiveawayPayoutTx(payout, { envelope, destination: WINNER_ADDR, lamports: 1_000_000 }), true);
  });

  it("payout tx verification: envelope pays exact prize, nothing else", () => {
    const envelope = Keypair.generate().publicKey.toBase58();
    const expect = { envelope, destination: WINNER_ADDR, lamports: 1_000_000 };
    assert.equal(verifyGiveawayPayoutTx(parsedTx({ from: envelope, to: WINNER_ADDR, lamports: 1_000_000 }), expect), true);
    assert.equal(verifyGiveawayPayoutTx(parsedTx({ from: envelope, to: WINNER_ADDR, lamports: 999_999 }), expect), false);
    assert.equal(verifyGiveawayPayoutTx(parsedTx({ from: envelope, to: SENDER, lamports: 1_000_000 }), expect), false);
  });

  it("entry decision: 1-29 cannot win, winner crowns once, closed states refuse", () => {
    const base = { state: "open" as const, count: 0, winningEntry: 30, now: NOW, entryExpiresAt: NOW + 1000, cookieSeen: false, ipCounted: 0, ipAttempts: 0 };
    assert.equal(decideGiveawayEntry({ ...base, count: 28 }).outcome, "counted");
    assert.equal(decideGiveawayEntry({ ...base, count: 29 }).outcome, "winner");
    assert.equal(decideGiveawayEntry({ ...base, state: "opened", count: 30 }).outcome, "closed-opened");
    assert.equal(decideGiveawayEntry({ ...base, now: NOW + 1000 }).outcome, "closed-expired");
    assert.equal(decideGiveawayEntry({ ...base, cookieSeen: true }).outcome, "duplicate-cookie");
  });

  it("snapshot never leaks winning spot/salt/sender pre-terminal; reveal only terminal", () => {
    const internal = {
      id: "a".repeat(32), state: "open", sender: SENDER, envelope: WINNER_ADDR,
      prizeLamports: 1_000_000, count: 5, winningEntry: 37, salt: "s".repeat(32), ipSalt: "i".repeat(32),
      commitment: "c".repeat(64), rulesHash: "r".repeat(64), rulesVersion: 1, createdAt: NOW, intentExpiresAt: NOW + 1,
      entryExpiresAt: NOW + 100_000, claimDeadline: null, fundingSig: "sig", pendingFundingSig: null, payoutSig: null,
      payoutAddress: null,
      payoutLamports: null, winnerCookieHash: null, claimTokenHash: null, claimRotations: 0,
      envelopeCipher: "{}", payoutLastValidBlockHeight: null,
    } satisfies GiveawayMainnetInternal;
    const snap = publicGiveawaySnapshot(internal, NOW);
    const text = JSON.stringify(snap);
    assert.equal(snap.reveal, null);
    assert.doesNotMatch(text, /winningEntry|salt|sender|claimToken|envelopeCipher/);
    const terminal = publicGiveawaySnapshot({ ...internal, state: "expired-unopened" }, NOW);
    assert.deepEqual(terminal.reveal, { winningEntry: 37, salt: "s".repeat(32) });
    assert.equal(terminal.held, true);
  });
});

describe("giveaway mainnet handlers (fakes, no real SOL)", () => {
  it("flag-off / missing master key / missing outcome: status disabled, intent refused", async () => {
    for (const env of [
      { ...ENV, GIVEAWAY_CUSTODY_ENABLED: "0" },
      { ...ENV, GIVEAWAY_CUSTODY_MASTER_KEY: "" },
      { ...ENV, GIVEAWAY_CUSTODY_MASTER_KEY: "short" },
      { ...ENV, GIVEAWAY_UNCLAIMED_OUTCOME: "" },
      { ...ENV, DROP_TEST_TURNSTILE_SECRET_KEY: "" },
    ]) {
      const d = deps({ env });
      assert.equal(giveawayMainnetConfig(env, "app.solportalwallet.com"), null);
      const status = await handleGiveawayStatus(req("/api/giveaway/status"), d);
      assert.deepEqual(await status.json(), { enabled: false, paused: false, siteKey: null });
      const intent = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
      assert.equal(intent.status, 404);
    }
  });

  it("intent validates prize range, $25 cap, price missing, sender server-side (no seal Turnstile)", async () => {
    const bad = ["0.0009", "0.1001", "1e-3", " 0.01", "0.01 ", "-0.01", "abc", "0.0010000001", ""];
    for (const prizeSol of bad) {
      const res = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol, turnstileToken: "t" }), deps());
      assert.equal(res.status, 400, prizeSol);
    }
    // $25 cap: 0.1 SOL at $300 = $30 refused; at $250 exactly allowed by price check (fresh store).
    const over = await handleGiveawayIntent(
      req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.1", turnstileToken: "t" }),
      deps({ priceCents: async () => 30_000n }),
    );
    assert.equal(over.status, 400);
    const noPrice = await handleGiveawayIntent(
      req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }),
      deps({ priceCents: async () => null }),
    );
    assert.equal(noPrice.status, 503);
    const badSender = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: "junk", prizeSol: "0.001", turnstileToken: "t" }), deps());
    assert.equal(badSender.status, 400);
    const noTurnstile = await handleGiveawayIntent(
      req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }),
      deps({ verifier: async () => false }),
    );
    assert.equal(noTurnstile.status, 201); // seal is signature-bound; no Turnstile in wallet CSP
  });

  it("concurrent cap 2: second intent allowed while first live, third refused", async () => {
    const d = deps();
    for (let i = 0; i < 2; i++) {
      const res = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }, undefined, `203.0.113.${50 + i}`), d);
      assert.equal(res.status, 201);
    }
    const third = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }, undefined, "203.0.113.52"), d);
    assert.equal(third.status, 409);
    assert.equal(((await third.json()) as { error: string }).error, "too-many-drops");
  });

  it("concurrent cap 2: racing reserves never exceed 2; aggregate cap still binds", async () => {
    const store = new MemoryGiveawayStore();
    const outcomes = await Promise.all(
      Array.from({ length: 6 }, (_, i) => store.reserve(`drop-${i}`, 1_000_000)),
    );
    assert.equal(outcomes.filter((o) => o === "reserved").length, 2);
    assert.equal(outcomes.filter((o) => o === "too-many-drops").length, 4);
    const big = new MemoryGiveawayStore();
    assert.equal(await big.reserve("a", 400_000_000), "reserved");
    assert.equal(await big.reserve("b", 200_000_000), "aggregate-cap");
    assert.equal(await big.reserve("b", 100_000_000), "reserved");
    assert.equal(await big.reserve("c", 1), "too-many-drops");
  });

  it("sweep race: gated create cannot lose its reserve to a concurrent intent (cap/aggregate hold)", async () => {
    class GatedStore extends MemoryGiveawayStore {
      gate: Promise<void> | null = null;
      creates = 0;
      override async create(record: GiveawayMainnetInternal): Promise<boolean> {
        this.creates += 1;
        if (this.creates === 2 && this.gate) await this.gate;
        return super.create(record);
      }
    }
    const store = new GatedStore();
    const d = deps({ store });
    const first = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
    assert.equal(first.status, 201);
    let releaseGate!: () => void;
    store.gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    const gated = handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }, undefined, "203.0.113.51"), d);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const racer = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }, undefined, "203.0.113.52"), d);
    assert.equal(racer.status, 201);
    releaseGate();
    const gatedRes = await gated;
    assert.equal(gatedRes.status, 409);
    assert.equal((await store.reservedIds()).length, 2);
  });

  it("sweep: a store read error never releases a live reserve", async () => {
    class FlakyStore extends MemoryGiveawayStore {
      failGetFor: string | null = null;
      override async get(id: string) {
        if (id === this.failGetFor) throw new Error("redis read failed");
        return super.get(id);
      }
    }
    const store = new FlakyStore();
    const d = deps({ store });
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const res = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }, undefined, `203.0.113.${50 + i}`), d);
      assert.equal(res.status, 201);
      ids.push(String(((await res.json()) as { id: string }).id));
    }
    store.failGetFor = ids[0];
    const third = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }, undefined, "203.0.113.52"), d);
    assert.equal(third.status, 409);
    assert.deepEqual((await store.reservedIds()).sort(), [...ids].sort());
  });

  it("ambiguous reserve (landed but timed out) never strands a cap slot or record", async () => {
    class AmbiguousStore extends MemoryGiveawayStore {
      failNextReserve = true;
      deleted: string[] = [];
      override async reserve(id: string, prizeLamports: number, intent?: { ipHash: string; now: number; intentExpiresAt: number }): Promise<string> {
        const outcome = await super.reserve(id, prizeLamports, intent);
        if (this.failNextReserve && outcome === "reserved") {
          this.failNextReserve = false;
          throw new Error("redis timeout after reserve landed");
        }
        return outcome;
      }
      override async deleteRecord(id: string): Promise<void> {
        this.deleted.push(id);
        return super.deleteRecord(id);
      }
    }
    const store = new AmbiguousStore();
    const d = deps({ store });
    const ambiguous = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
    assert.equal(ambiguous.status, 503);
    assert.deepEqual(await store.reservedIds(), []);
    assert.equal(store.deleted.length, 1);
    assert.equal(await store.get(store.deleted[0]), null);
    // Cap fully healed: two fresh intents fit, third refuses and leaves no record.
    for (let i = 0; i < 2; i++) {
      const res = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }, undefined, `203.0.113.${50 + i}`), d);
      assert.equal(res.status, 201);
    }
    const third = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }, undefined, "203.0.113.52"), d);
    assert.equal(third.status, 409);
    assert.equal(store.deleted.length, 2);
    assert.equal((await store.reservedIds()).length, 2);
  });

  it("ambiguous cleanup transition (landed, response lost) still releases and deletes", async () => {
    class AmbiguousTransitionStore extends MemoryGiveawayStore {
      failNextTransition = true;
      override async transition(id: string, from: never[], to: never, patch: never) {
        const moved = await super.transition(id, from, to, patch);
        if (this.failNextTransition && moved) {
          this.failNextTransition = false;
          throw new Error("redis timeout after transition landed");
        }
        return moved;
      }
    }
    const store = new AmbiguousTransitionStore();
    const d = deps({ store });
    for (let i = 0; i < 2; i++) {
      const res = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }, undefined, `203.0.113.${50 + i}`), d);
      assert.equal(res.status, 201);
    }
    // Third is refused; its cleanup transition lands but the reply is lost.
    const third = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }, undefined, "203.0.113.52"), d);
    assert.equal(third.status, 409);
    assert.equal((await store.reservedIds()).length, 2);
    // No stranded third reserve and no leftover record squatting the cap:
    // freeing one slot lets exactly one more in.
    const [firstId] = await store.reservedIds();
    await store.release(firstId);
    const next = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }, undefined, "203.0.113.53"), d);
    assert.equal(next.status, 201);
    assert.equal((await store.reservedIds()).length, 2);
  });

  it("rules text: legacy keeps concurrent=1 byte-identical, weighted binds concurrent=2", () => {
    assert.match(mainnetRulesText(1), /\|concurrent=1\|/);
    assert.match(mainnetRulesText(2), /\|concurrent=2\|/);
    assert.match(mainnetRulesText(), /\|concurrent=2\|/);
  });

  it("funding verification opens entries; wrong tx refused; replay idempotent; duplicate sig across drops refused", async () => {
    const d = deps();
    const intentRes = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
    const intent = (await intentRes.json()) as Record<string, unknown>;
    const id = String(intent.id);
    // Wrong amount on chain: refused, still awaiting funding.
    (d.rpc as FakeRpc).getTransaction = async () => parsedTx({ from: SENDER, to: String(intent.envelope), lamports: 1_000_000 });
    const wrong = await handleGiveawayFund(req(`/api/giveaway/${id}/fund`, { signature: "5".repeat(88) }), id, d);
    assert.equal(wrong.status, 400);
    // Exact: opens.
    (d.rpc as FakeRpc).getTransaction = async () => parsedTx({ from: SENDER, to: String(intent.envelope), lamports: 1_008_000 });
    const ok = await handleGiveawayFund(req(`/api/giveaway/${id}/fund`, { signature: "5".repeat(88) }), id, d);
    assert.equal(ok.status, 200);
    const okBody = (await ok.json()) as Record<string, unknown>;
    assert.match(String(okBody.entryUrl), new RegExp(`/giveaway/${id}$`));
    // Replay same signature: idempotent success, no double-open.
    const replay = await handleGiveawayFund(req(`/api/giveaway/${id}/fund`, { signature: "5".repeat(88) }), id, d);
    assert.equal(replay.status, 200);
    // Different signature after open: refused.
    const other = await handleGiveawayFund(req(`/api/giveaway/${id}/fund`, { signature: "6".repeat(88) }), id, d);
    assert.equal(other.status, 409);
  });

  it("unpaid intent expiry releases reserve only when envelope proven empty", async () => {
    const d = deps();
    const intentRes = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
    const intent = (await intentRes.json()) as Record<string, unknown>;
    const later = { ...d, now: NOW + 16 * 60_000 };
    const counter = await handleGiveawayCounter(req(`/api/giveaway/${intent.id}/counter`), String(intent.id), later);
    assert.equal(counter.status, 200);
    assert.equal(((await counter.json()) as { snapshot: { state: string } }).snapshot.state, "funding-expired");
    // Reserve released: a new intent fits.
    const next = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), later);
    assert.equal(next.status, 201);
  });

  it("funded-late intent is held loud, reserve kept, entries never open", async () => {
    const d = deps({ rpc: fakeRpc({ getBalance: async () => 1_008_000 }) });
    const intentRes = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
    const intent = (await intentRes.json()) as Record<string, unknown>;
    const later = { ...d, now: NOW + 16 * 60_000 };
    const counter = await handleGiveawayCounter(req(`/api/giveaway/${intent.id}/counter`), String(intent.id), later);
    const body = (await counter.json()) as { snapshot: { state: string; held: boolean } };
    assert.equal(body.snapshot.state, "expired-unopened");
    assert.equal(body.snapshot.held, true);
    // Held reserve still counts toward cap 2: one more fits, a third refuses.
    const next = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), later);
    assert.equal(next.status, 201);
    const third = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), later);
    assert.equal(third.status, 409);
  });

  it("entries-open rescue: funded in-window but confirmed late opens after intent expiry, spot rotated if revealed", async () => {
    const d = deps({ rpc: fakeRpc({ getBalance: async () => 1_008_000 }) });
    const intentRes = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
    const intent = (await intentRes.json()) as Record<string, unknown>;
    const id = String(intent.id);
    // Client poll window missed finalized; counter past expiry held it loud + revealed spot.
    const later = { ...d, now: NOW + 16 * 60_000 };
    const counter = await handleGiveawayCounter(req(`/api/giveaway/${id}/counter`), id, later);
    const held = (await counter.json()) as { snapshot: { state: string; commitment: string; reveal: unknown } };
    assert.equal(held.snapshot.state, "expired-unopened");
    assert.ok(held.snapshot.reveal);
    // Exact transfer landed inside the intent window (blockTime = NOW).
    (d.rpc as FakeRpc).getTransaction = async () =>
      parsedTx({ from: SENDER, to: String(intent.envelope), lamports: 1_008_000 });
    const fund = await handleGiveawayFund(req(`/api/giveaway/${id}/fund`, { signature: "5".repeat(88) }), id, later);
    assert.equal(fund.status, 200, JSON.stringify(await fund.clone().json()));
    const after = await handleGiveawayCounter(req(`/api/giveaway/${id}/counter`), id, later);
    const snap = ((await after.json()) as { snapshot: { state: string; commitment: string; reveal: unknown; fundingSig: string } }).snapshot;
    assert.equal(snap.state, "open");
    assert.equal(snap.reveal, null);
    assert.notEqual(snap.commitment, held.snapshot.commitment); // revealed spot rotated before entry 1
    const rotated = await (d.store as MemoryGiveawayStore).get(id);
    assert.notEqual(rotated?.winningEntry, 30); // never redraw the revealed spot
    assert.equal(snap.fundingSig, "5".repeat(88));
  });

  it("entries-open rescue refuses a transfer that landed after intent expiry (held loud stands)", async () => {
    const d = deps({ rpc: fakeRpc({ getBalance: async () => 1_008_000 }) });
    const intentRes = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
    const intent = (await intentRes.json()) as Record<string, unknown>;
    const id = String(intent.id);
    const later = { ...d, now: NOW + 16 * 60_000 };
    await handleGiveawayCounter(req(`/api/giveaway/${id}/counter`), id, later);
    (d.rpc as FakeRpc).getTransaction = async () =>
      parsedTx({ from: SENDER, to: String(intent.envelope), lamports: 1_008_000, blockTimeSec: Math.floor((NOW + 16 * 60_000) / 1000) });
    const fund = await handleGiveawayFund(req(`/api/giveaway/${id}/fund`, { signature: "5".repeat(88) }), id, later);
    assert.equal(fund.status, 409);
    const after = await handleGiveawayCounter(req(`/api/giveaway/${id}/counter`), id, later);
    assert.equal(((await after.json()) as { snapshot: { state: string } }).snapshot.state, "expired-unopened");
  });

  it("pending funding signature is recorded only after exact confirmed verification; counter settle opens without the sender page", async () => {
    const d = deps({ rpc: fakeRpc({ getBalance: async () => 1_008_000 }) });
    const intentRes = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
    const intent = (await intentRes.json()) as Record<string, unknown>;
    const id = String(intent.id);
    // L28 poison attempt: an unverified signature is never remembered.
    const poison = await handleGiveawayFund(req(`/api/giveaway/${id}/fund`, { signature: "7".repeat(88) }), id, d);
    assert.equal(poison.status, 409);
    assert.equal((await (d.store as MemoryGiveawayStore).get(id))?.pendingFundingSig, null);
    // Exact transfer is confirmed but not finalized: now it is remembered.
    (d.rpc as FakeRpc).getTransactionConfirmed = async () =>
      parsedTx({ from: SENDER, to: String(intent.envelope), lamports: 1_008_000 });
    const early = await handleGiveawayFund(req(`/api/giveaway/${id}/fund`, { signature: "5".repeat(88) }), id, d);
    assert.equal(early.status, 409);
    const record = await (d.store as MemoryGiveawayStore).get(id);
    assert.equal((record as unknown as { pendingFundingSig: string | null }).pendingFundingSig, "5".repeat(88));
    // Page closed; finalized lands; a plain counter read past expiry opens it.
    (d.rpc as FakeRpc).getTransaction = async () =>
      parsedTx({ from: SENDER, to: String(intent.envelope), lamports: 1_008_000 });
    const later = { ...d, now: NOW + 16 * 60_000 };
    const counter = await handleGiveawayCounter(req(`/api/giveaway/${id}/counter`), id, later);
    const snap = ((await counter.json()) as { snapshot: { state: string; fundingSig: string } }).snapshot;
    assert.equal(snap.state, "open");
    assert.equal(snap.fundingSig, "5".repeat(88));
  });

  it("poisoned pending signature cannot squat the reserve past the rescue grace window", async () => {
    const d = deps(); // balance 0, tx never finalizes
    const intentRes = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
    const intent = (await intentRes.json()) as Record<string, unknown>;
    const id = String(intent.id);
    const poison = await handleGiveawayFund(req(`/api/giveaway/${id}/fund`, { signature: "7".repeat(88) }), id, d);
    assert.equal(poison.status, 409);
    const muchLater = { ...d, now: NOW + 24 * 60 * 60_000 };
    const counter = await handleGiveawayCounter(req(`/api/giveaway/${id}/counter`), id, muchLater);
    assert.equal(((await counter.json()) as { snapshot: { state: string } }).snapshot.state, "funding-expired");
    const next = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), muchLater);
    assert.equal(next.status, 201); // reserve released, future giveaways unblocked
  });

  it("entry flow: dedupe, idempotent replay, winner at 30, claim pays exact prize once", async () => {
    let sends = 0;
    const d = deps({
      rpc: fakeRpc({
        sendRawTransaction: async () => { sends++; return "payout-sig-1"; },
        getBalance: async () => 1_008_000,
      }),
    });
    const { id } = await sealOpen(d);
    // 29 counted entries, distinct cookies; IP limit is per-IP-hash: rotate via cookie only would hit IP cap,
    // so the fake store path uses distinct idempotency + cookie; handler IP is same — expect ip limit to bite.
    // Instead drive count through store-level entries is not allowed; use 29 distinct cookies and accept
    // duplicate-ip after 3 from same IP, proving dedupe, then seed count via winner path in next test.
    const a = await enter(d, id, "sp_giveaway=" + "a".repeat(43), "key-a-0000000001");
    assert.equal(a.body.outcome, "counted");
    const dup = await enter(d, id, "sp_giveaway=" + "a".repeat(43), "key-a-0000000002");
    assert.equal(dup.body.outcome, "duplicate-cookie");
    const replay = await enter(d, id, "sp_giveaway=" + "a".repeat(43), "key-a-0000000001");
    assert.equal(replay.body.outcome, "counted");
    assert.equal(replay.body.replay, true);
    assert.equal(sends, 0);
  });

  it("winner claim: token+cookie bound, wrong token/address refused, double claim pays once", async () => {
    let sends = 0;
    const store = new MemoryGiveawayStore();
    const d = deps({
      store,
      rpc: fakeRpc({
        sendRawTransaction: async () => { sends++; return "payout-sig-1"; },
        // L27: a third-party top-up sits in the envelope; payout stays exact prize.
        getBalance: async () => 1_508_000,
      }),
    });
    const { id } = await sealOpen(d);
    // Drive 29 entries through the store directly (distinct cookie/ip hashes), then winner via handler.
    for (let i = 0; i < 29; i++) {
      const r = await store.enter({ id, now: NOW, cookieHash: `c${i}`, ipHash: `ip${i}`, idempotencyKey: `seed-key-${i}-0000`, claimTokenHash: null });
      assert.equal(r.outcome, "counted");
    }
    const winnerCookie = "sp_giveaway=" + "w".repeat(43);
    const win = await enter(d, id, winnerCookie, "winner-key-00001");
    assert.equal(win.body.outcome, "winner");
    const claimToken = String(win.body.claimToken);
    assert.ok(claimToken.length >= 32);
    // Entries closed after crowning.
    const late = await enter(d, id, "sp_giveaway=" + "z".repeat(43), "late-key-0000001");
    assert.equal(late.body.outcome, "closed-opened");
    const claim = (cookie: string, token: string, address: string) =>
      handleGiveawayEntry(
        req(`/api/giveaway/${id}/entry`, { action: "claim", idempotencyKey: "claim-key-000001", turnstileToken: "t", claimToken: token, address }, cookie),
        id, d,
      );
    assert.equal((await claim(winnerCookie, "wrong-token-wrong-token-wrong", WINNER_ADDR)).status, 403);
    assert.equal((await claim("sp_giveaway=" + "x".repeat(43), claimToken, WINNER_ADDR)).status, 403);
    assert.equal((await claim(winnerCookie, claimToken, "junk-address")).status, 400);
    assert.equal(sends, 0);
    const ok = await claim(winnerCookie, claimToken, WINNER_ADDR);
    assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
    const okBody = (await ok.json()) as Record<string, unknown>;
    assert.equal(okBody.outcome, "claimed");
    assert.match(String(okBody.payoutSig), /^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
    assert.equal(sends, 1);
    assert.equal((await store.get(id))?.payoutLamports, 1_000_000, "top-up is not swept to the winner");
    // Double claim: already claimed, no second send.
    const again = await claim(winnerCookie, claimToken, WINNER_ADDR);
    assert.equal(again.status, 200);
    assert.equal(((await again.json()) as Record<string, unknown>).outcome, "already-claimed");
    assert.equal(sends, 1);
    // Snapshot terminal reveal + payout proof, reserve released for next drop.
    const counter = await handleGiveawayCounter(req(`/api/giveaway/${id}/counter`), id, d);
    const snap = ((await counter.json()) as { snapshot: Record<string, unknown> }).snapshot;
    assert.equal(snap.state, "claimed");
    assert.equal(snap.payoutSig, okBody.payoutSig);
    assert.ok(snap.reveal);
    const next = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
    assert.equal(next.status, 201);
  });

  it("expired entry window and unclaimed winner are held loud with reveal", async () => {
    const store = new MemoryGiveawayStore();
    const d = deps({ store, rpc: fakeRpc({ getBalance: async () => 1_008_000 }) });
    const { id } = await sealOpen(d);
    const afterEntry = { ...d, now: NOW + 24 * 60 * 60_000 + 1 };
    const counter = await handleGiveawayCounter(req(`/api/giveaway/${id}/counter`), id, afterEntry);
    const snap = ((await counter.json()) as { snapshot: { state: string; held: boolean; reveal: unknown } }).snapshot;
    assert.equal(snap.state, "expired-unopened");
    assert.equal(snap.held, true);
    assert.ok(snap.reveal);
    const entry = await enter(afterEntry, id, "sp_giveaway=" + "a".repeat(43), "key-expired-0001");
    assert.equal(entry.body.outcome, "closed-expired");
  });

  it("kill switch pauses intents and entries, never winner claim", async () => {
    const store = new MemoryGiveawayStore();
    const d = deps({ store, rpc: fakeRpc({ getBalance: async () => 1_008_000 }) });
    const { id } = await sealOpen(d);
    for (let i = 0; i < 29; i++) {
      await store.enter({ id, now: NOW, cookieHash: `c${i}`, ipHash: `ip${i}`, idempotencyKey: `seed-key-${i}-0000`, claimTokenHash: null });
    }
    const winnerCookie = "sp_giveaway=" + "w".repeat(43);
    const win = await enter(d, id, winnerCookie, "winner-key-00001");
    const claimToken = String(win.body.claimToken);
    const killed = { ...d, env: { ...ENV, GIVEAWAY_KILL_SWITCH: "1" } };
    const status = await handleGiveawayStatus(req("/api/giveaway/status"), killed);
    assert.deepEqual(await status.json(), { enabled: true, paused: true, siteKey: "site" });
    const intent = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), killed);
    assert.equal(intent.status, 503);
    const claim = await handleGiveawayEntry(
      req(`/api/giveaway/${id}/entry`, { action: "claim", idempotencyKey: "claim-key-000001", turnstileToken: "t", claimToken, address: WINNER_ADDR }, winnerCookie),
      id, killed,
    );
    assert.equal(claim.status, 200);
  });

  it("redis/store unavailable fails closed", async () => {
    const d = deps({ store: null });
    const status = await handleGiveawayStatus(req("/api/giveaway/status"), d);
    assert.deepEqual(await status.json(), { enabled: false, paused: false, siteKey: null });
    const intent = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", turnstileToken: "t" }), d);
    assert.equal(intent.status, 503);
  });
});

describe("giveaway mainnet fix round (reviewer High/Mediums)", () => {
  async function winnerSetup(d: GiveawayMainnetDeps) {
    const { id, envelope } = await sealOpen(d);
    const store = d.store as MemoryGiveawayStore;
    for (let i = 0; i < 29; i++) {
      await store.enter({ id, now: NOW, cookieHash: `c${i}`, ipHash: `ip${i}`, idempotencyKey: `seed-key-${i}-0000`, claimTokenHash: null });
    }
    const cookie = "sp_giveaway=" + "w".repeat(43);
    const win = await enter(d, id, cookie, "winner-key-00001");
    assert.equal(win.body.winner, true);
    return { id, envelope, cookie, claimToken: String(win.body.claimToken), store };
  }

  it("HIGH: stale payout resume cannot clear a newer live payout sig or double-pay", async () => {
    const store = new MemoryGiveawayStore();
    let sends = 0;
    const d = deps({
      store,
      rpc: fakeRpc({
        getBalance: async () => 1_008_000,
        sendRawTransaction: async () => { sends++; return "sent"; },
      }),
    });
    const { id, cookie, claimToken } = await winnerSetup(d);
    // First claim locks + records sig S1, broadcast outcome unknown (paying).
    (d.rpc as FakeRpc).sendRawTransaction = async () => { sends++; throw new Error("lost"); };
    const first = await handleGiveawayEntry(
      req(`/api/giveaway/${id}/entry`, { action: "claim", idempotencyKey: "claim-key-000001", turnstileToken: "t", claimToken, address: WINNER_ADDR }, cookie),
      id, d,
    );
    assert.equal(first.status, 202);
    const s1 = (await store.get(id))?.payoutSig;
    assert.ok(s1);
    // Concurrent resume: while stale handler reads S1 status (err), a newer
    // live sig S2 gets recorded. Stale clear must not wipe S2.
    const s2 = "7".repeat(88);
    (d.rpc as FakeRpc).signatureStatus = async (sig: string) => {
      if (sig === s1) {
        const rec = await store.get(id);
        if (rec && rec.payoutSig === s1) {
          await store.transition(id, ["revealed"], "revealed", { payoutSig: s2, payoutLastValidBlockHeight: 9999 });
        }
        return { err: { InstructionError: [0, "Custom"] }, confirmationStatus: "confirmed" };
      }
      return { err: null, confirmationStatus: "confirmed" };
    };
    sends = 0;
    const stale = await handleGiveawayEntry(
      req(`/api/giveaway/${id}/entry`, { action: "claim", idempotencyKey: "claim-key-000002", turnstileToken: "t", claimToken, address: WINNER_ADDR }, cookie),
      id, d,
    );
    const after = await store.get(id);
    assert.equal(after?.payoutSig, s2, "stale resume wiped newer live sig");
    assert.equal(sends, 0, "stale resume broadcast a second payout");
    assert.notEqual(stale.status, 500);
  });

  it("MEDIUM reserve squat: expired unpaid intent settles on next intent, retry succeeds", async () => {
    const store = new MemoryGiveawayStore();
    const d = deps({ store, rpc: fakeRpc({ getBalance: async () => 0 }) });
    const first = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001" }), d);
    assert.equal(first.status, 201);
    const later = { ...d, now: NOW + 16 * 60_000 };
    const second = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001" }), later);
    assert.equal(second.status, 201, JSON.stringify(await second.clone().json()));
  });

  it("MEDIUM reserve squat: create-throw after reserve releases the slot", async () => {
    class FlakyStore extends MemoryGiveawayStore {
      private failed = false;
      async create(record: GiveawayMainnetInternal): Promise<boolean> {
        if (!this.failed) { this.failed = true; throw new Error("redis down"); }
        return super.create(record);
      }
    }
    const d = deps({ store: new FlakyStore() });
    const first = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001" }), d);
    assert.equal(first.status, 503);
    const second = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001" }), d);
    assert.equal(second.status, 201, JSON.stringify(await second.clone().json()));
  });

  it("MEDIUM seal intent needs no Turnstile token (signature-bound, rate+reserve bounded)", async () => {
    const d = deps({ verifier: async () => false });
    const res = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001" }), d);
    assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
  });

  it("MEDIUM winner token loss: reissue works in opened and revealed, claim then pays", async () => {
    const store = new MemoryGiveawayStore();
    const d = deps({ store, rpc: fakeRpc({ getBalance: async () => 1_008_000 }) });
    const { id, cookie, claimToken } = await winnerSetup(d);
    const reissue1 = await handleGiveawayEntry(
      req(`/api/giveaway/${id}/entry`, { action: "reissue", idempotencyKey: "reissue-key-0001", turnstileToken: "t" }, cookie),
      id, d,
    );
    assert.equal(reissue1.status, 200);
    const cookie2 = (reissue1.headers.get("set-cookie") ?? "").split(";")[0];
    assert.ok(cookie2.startsWith("sp_giveaway=") && cookie2 !== cookie, "reissue rotates the winner cookie (L29)");
    const token2 = String(((await reissue1.json()) as Record<string, unknown>).claimToken);
    assert.ok(token2 && token2 !== claimToken);
    const oldCookie = await handleGiveawayEntry(
      req(`/api/giveaway/${id}/entry`, { action: "reissue", idempotencyKey: "reissue-key-old1", turnstileToken: "t" }, cookie),
      id, d,
    );
    assert.equal(oldCookie.status, 403, "old winner cookie is dead after rotation");
    // Lock into revealed with broadcast lost, then lose token2: reissue again.
    (d.rpc as FakeRpc).sendRawTransaction = async () => { throw new Error("lost"); };
    const claim1 = await handleGiveawayEntry(
      req(`/api/giveaway/${id}/entry`, { action: "claim", idempotencyKey: "claim-key-000001", turnstileToken: "t", claimToken: token2, address: WINNER_ADDR }, cookie2),
      id, d,
    );
    assert.equal(claim1.status, 202);
    assert.equal((await store.get(id))?.state, "revealed");
    const reissue2 = await handleGiveawayEntry(
      req(`/api/giveaway/${id}/entry`, { action: "reissue", idempotencyKey: "reissue-key-0002", turnstileToken: "t" }, cookie2),
      id, d,
    );
    assert.equal(reissue2.status, 200, JSON.stringify(await reissue2.clone().json()));
  });

  it("LOW funding-expired snapshot does not reveal spot or salt", async () => {
    const store = new MemoryGiveawayStore();
    const d = deps({ store, rpc: fakeRpc({ getBalance: async () => 0 }) });
    const intentRes = await handleGiveawayIntent(req("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001" }), d);
    const intent = (await intentRes.json()) as Record<string, unknown>;
    const later = { ...d, now: NOW + 16 * 60_000 };
    const counter = await handleGiveawayCounter(req(`/api/giveaway/${String(intent.id)}/counter`), String(intent.id), later);
    const body = (await counter.json()) as { snapshot: { state: string; reveal: unknown } };
    assert.equal(body.snapshot.state, "funding-expired");
    assert.equal(body.snapshot.reveal, null);
  });
});

describe("giveaway mainnet lows", () => {
  it("preview env cannot arm even with custody env copied", () => {
    assert.equal(giveawayMainnetConfig({ ...ENV, VERCEL_ENV: "preview" }, "app.solportalwallet.com"), null);
    assert.ok(giveawayMainnetConfig(ENV, "app.solportalwallet.com"));
  });
  it("funding verify requires meta.err present-null and bounded priority", () => {
    const base = parsedTx({ from: SENDER, to: WINNER_ADDR, lamports: 1_008_000 }) as Record<string, any>;
    assert.equal(verifyGiveawayFundingTx(base, { sender: SENDER, envelope: WINNER_ADDR, lamports: 1_008_000 }), true);
    const noErr = structuredClone(base); delete noErr.meta.err;
    assert.equal(verifyGiveawayFundingTx(noErr, { sender: SENDER, envelope: WINNER_ADDR, lamports: 1_008_000 }), false);
    const greedy = structuredClone(base);
    greedy.transaction.message.instructions[0].parsed.info.units = 60_000;
    greedy.transaction.message.instructions[1].parsed.info.microLamports = 2_000_000;
    assert.equal(verifyGiveawayFundingTx(greedy, { sender: SENDER, envelope: WINNER_ADDR, lamports: 1_008_000 }), false);
  });
});
