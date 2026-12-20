// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  DROP_TEST_DESCRIPTION,
  DROP_TEST_TITLE,
  decideDropTestEntry,
  dropTestCommitment,
  dropTestKillReasons,
  publicDropTestSnapshot,
  verifyDropTestCommitment,
  type DropTestInternalState,
} from "./drop-test.ts";
import {
  DROP_TEST_CLAIM_LUA,
  DROP_TEST_ENTRY_LUA,
  DROP_TEST_SNAPSHOT_LUA,
  dropTestConfig,
  handleDropTestCounter,
  handleDropTestEntry,
  handleDropTestSeed,
  verifyDropTestTurnstile,
  type DropTestClaimResult,
  type DropTestEntryResult,
  type DropTestStore,
} from "./drop-test.server.ts";
import { MemoryRateStore } from "../rate-store.ts";

const NOW = 1_800_000_000_000;
const ENV = {
  DROP_TEST_ENABLED: "1",
  VERCEL_ENV: "preview",
  NODE_ENV: "production",
  DROP_TEST_TURNSTILE_SITE_KEY: "site-key",
  DROP_TEST_TURNSTILE_SECRET_KEY: "test-only",
  // Built at runtime so no literal credential-shaped fixture sits in the repo.
  DROP_TEST_SEED_TOKEN: "test-only-".repeat(3),
};
const ORIGIN = "https://preview.example";
const FAKE_TOKEN = "test-only";

function internal(overrides: Partial<DropTestInternalState> = {}): DropTestInternalState {
  const id = "test-drop-id-1234567890";
  const salt = "salt-value-1234567890ab";
  return {
    id,
    state: "open",
    count: 0,
    preset: 50,
    rangeMin: 30,
    rangeMax: 50,
    entryCap: 100,
    createdAt: NOW,
    expiresAt: NOW + 600_000,
    claimDeadline: null,
    commitment: dropTestCommitment(id, 30, salt),
    rulesHash: "rules",
    winningEntry: 30,
    salt,
    winnerHash: null,
    ...overrides,
  };
}

/** Serialized in-test store: proves handler outcomes, not the Redis Lua itself. */
class FakeDropTestStore implements DropTestStore {
  record: DropTestInternalState | null = null;
  cookies = new Set<string>();
  ipCounted = new Map<string, number>();
  ipAttempts = new Map<string, number>();
  idem = new Map<string, { cookieHash: string; result: DropTestEntryResult }>();
  budget = 0;
  private chain: Promise<unknown> = Promise.resolve();

  private locked<T>(work: () => T): Promise<T> {
    const run = this.chain.then(work, work);
    this.chain = run.catch(() => {});
    return run;
  }

  async seed(record: DropTestInternalState): Promise<boolean> {
    return this.locked(() => {
      if (this.record) return false;
      this.record = { ...record };
      return true;
    });
  }

  async snapshot(_id: string, now: number): Promise<DropTestInternalState | null> {
    return this.locked(() => {
      if (!this.record) return null;
      this.budget += 1;
      if (this.record.state === "open" && now >= this.record.expiresAt) this.record.state = "expired";
      if (this.record.state === "opened" && this.record.claimDeadline !== null && now >= this.record.claimDeadline) {
        this.record.state = "unclaimed-rollover";
      }
      return { ...this.record };
    });
  }

  async salt(): Promise<string | null> {
    return this.record?.salt ?? null;
  }

  async idempotent(_id: string, key: string, cookieHash: string): Promise<DropTestEntryResult | null> {
    const prior = this.idem.get(key);
    if (!prior) return null;
    if (prior.cookieHash !== cookieHash) {
      return { outcome: "idempotency-conflict", state: this.record?.state ?? "open", count: this.record?.count ?? 0, ordinal: null, winner: false, replay: false };
    }
    return { ...prior.result, replay: true };
  }

  async enter(args: { id: string; now: number; cookieHash: string; ipHash: string; idempotencyKey: string }): Promise<DropTestEntryResult> {
    return this.locked(() => {
      if (!this.record) return { outcome: "not-found", state: "not-found", count: 0, ordinal: null, winner: false, replay: false };
      this.budget += 8;
      const prior = this.idem.get(args.idempotencyKey);
      if (prior) {
        return prior.cookieHash === args.cookieHash
          ? { ...prior.result, replay: true }
          : { outcome: "idempotency-conflict", state: this.record.state, count: this.record.count, ordinal: null, winner: false, replay: false };
      }
      const attempts = this.ipAttempts.get(args.ipHash) ?? 0;
      const decision = decideDropTestEntry({
        state: this.record.state,
        count: this.record.count,
        winningEntry: this.record.winningEntry,
        now: args.now,
        expiresAt: this.record.expiresAt,
        claimDeadline: this.record.claimDeadline,
        cookieSeen: this.cookies.has(args.cookieHash),
        ipCounted: this.ipCounted.get(args.ipHash) ?? 0,
        ipAttempts: attempts,
        commandBudgetUsed: this.budget,
      });
      this.ipAttempts.set(args.ipHash, attempts + 1);
      this.record.state = decision.state;
      this.record.count = decision.count;
      if (decision.outcome === "counted" || decision.outcome === "winner") {
        this.cookies.add(args.cookieHash);
        this.ipCounted.set(args.ipHash, (this.ipCounted.get(args.ipHash) ?? 0) + 1);
        if (decision.outcome === "winner") {
          this.record.winnerHash = args.cookieHash;
          this.record.claimDeadline = args.now + 120_000;
        }
      }
      const result: DropTestEntryResult = {
        outcome: decision.outcome,
        state: decision.state,
        count: decision.count,
        ordinal: decision.ordinal,
        winner: decision.outcome === "winner",
        replay: false,
      };
      if (!["rate-limited-ip", "paused-budget"].includes(result.outcome)) {
        this.idem.set(args.idempotencyKey, { cookieHash: args.cookieHash, result });
      }
      return result;
    });
  }

  async claim(args: { id: string; now: number; cookieHash: string }): Promise<DropTestClaimResult> {
    return this.locked(() => {
      if (!this.record) return { outcome: "not-found", state: "not-found", count: 0 };
      if (this.record.state === "opened" && this.record.claimDeadline !== null && args.now >= this.record.claimDeadline) {
        this.record.state = "unclaimed-rollover";
      }
      if (this.record.state === "claimed-sim" && this.record.winnerHash === args.cookieHash) {
        return { outcome: "already-claimed-sim", state: this.record.state, count: this.record.count };
      }
      if (this.record.state !== "opened") return { outcome: "closed", state: this.record.state, count: this.record.count };
      if (this.record.winnerHash !== args.cookieHash) return { outcome: "not-winner", state: this.record.state, count: this.record.count };
      this.record.state = "claimed-sim";
      return { outcome: "claimed-sim", state: this.record.state, count: this.record.count };
    });
  }
}

function request(path: string, init: RequestInit = {}, ip = "203.0.113.10"): Request {
  return new Request(`${ORIGIN}${path}`, {
    ...init,
    headers: {
      origin: ORIGIN,
      "x-vercel-forwarded-for": ip,
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

async function seededStore(winningEntry = 30): Promise<{ store: FakeDropTestStore; id: string }> {
  const store = new FakeDropTestStore();
  let counter = 0;
  const response = await handleDropTestSeed(
    request("/api/drop-test/seed", {
      method: "POST",
      headers: { "x-drop-test-seed-token": ENV.DROP_TEST_SEED_TOKEN, "content-type": "application/json" },
      body: "{}",
    }),
    {
      env: ENV,
      now: NOW,
      store,
      rateStore: new MemoryRateStore(),
      randomBytes: (n) => new Uint8Array(n).fill(++counter),
      randomWinningEntry: () => winningEntry,
    },
  );
  assert.equal(response.status, 201);
  const body = (await response.json()) as { id: string; snapshot: { reveal: unknown } };
  assert.equal(body.snapshot.reveal, null, "seed response never reveals winning entry or salt");
  return { store, id: body.id };
}

function enter(
  store: FakeDropTestStore,
  id: string,
  options: { cookie?: string; ip?: string; key?: string; token?: string; now?: number; verified?: boolean } = {},
): Promise<Response> {
  const cookie = options.cookie ?? `cookie-${options.key ?? "one"}-1234567890abcdef`;
  return handleDropTestEntry(
    request(
      `/api/drop-test/${id}/entry`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `sp_drop_test=${cookie}` },
        body: JSON.stringify({
          action: "enter",
          idempotencyKey: options.key ?? "idem-key-1234567890",
          turnstileToken: options.token ?? "token",
        }),
      },
      options.ip,
    ),
    id,
    { env: ENV, now: options.now ?? NOW, store, verifier: async () => options.verified ?? true },
  );
}

describe("drop-test pure rules", () => {
  it("commitment verifies and tampering fails", () => {
    const record = internal();
    assert.equal(verifyDropTestCommitment(record.id, 30, record.salt, record.commitment, record.rulesHash), false, "wrong rules hash fails");
    const commitment = dropTestCommitment(record.id, 30, record.salt);
    assert.equal(verifyDropTestCommitment(record.id, 30, record.salt, commitment), true);
    assert.equal(verifyDropTestCommitment(record.id, 31, record.salt, commitment), false);
    assert.equal(verifyDropTestCommitment(record.id, 30, "other-salt-1234567890ab", commitment), false);
  });

  it("reveal stays hidden until terminal", () => {
    assert.equal(publicDropTestSnapshot(internal(), NOW).reveal, null);
    assert.equal(publicDropTestSnapshot(internal({ state: "opened", claimDeadline: NOW + 1000 }), NOW).reveal, null);
    assert.deepEqual(publicDropTestSnapshot(internal(), NOW + 600_000).reveal, {
      winningEntry: 30,
      salt: "salt-value-1234567890ab",
    });
  });

  it("decision table covers duplicate, shared NAT limit, budget, cap and expiry", () => {
    const base = {
      state: "open" as const,
      count: 10,
      winningEntry: 30,
      now: NOW,
      expiresAt: NOW + 600_000,
      claimDeadline: null,
      cookieSeen: false,
      ipCounted: 0,
      ipAttempts: 0,
      commandBudgetUsed: 0,
    };
    assert.equal(decideDropTestEntry({ ...base, cookieSeen: true }).outcome, "duplicate-cookie");
    assert.equal(decideDropTestEntry({ ...base, ipCounted: 2 }).outcome, "counted", "shared NAT humans under limit count");
    assert.equal(decideDropTestEntry({ ...base, ipCounted: 3 }).outcome, "duplicate-ip");
    assert.equal(decideDropTestEntry({ ...base, ipAttempts: 20 }).outcome, "rate-limited-ip");
    assert.equal(decideDropTestEntry({ ...base, commandBudgetUsed: 5_000 }).outcome, "paused-budget");
    assert.equal(decideDropTestEntry({ ...base, count: 100 }).outcome, "cap-reached");
    assert.equal(decideDropTestEntry({ ...base, now: NOW + 600_000 }).outcome, "closed-expired");
    assert.equal(decideDropTestEntry({ ...base, count: 29 }).outcome, "winner");
  });

  it("kill criteria name every failed gate", () => {
    assert.deepEqual(
      dropTestKillReasons({
        previewOrCrawlerCounted: 1,
        countedEntries: 50,
        countedDuplicates: 3,
        sharedNatHumansBlocked: 1,
        turnstilePassRateByWebview: { x: 0.8 },
        burstWinners: 2,
        redisCommands: 5_001,
        commitmentVerified: false,
        cloneWarningUnderstood: false,
        disputesResolvable: false,
      }).length,
      9,
    );
  });

  it("metadata lengths fit the SEO gate", () => {
    assert.ok(DROP_TEST_TITLE.length >= 50 && DROP_TEST_TITLE.length <= 60, String(DROP_TEST_TITLE.length));
    assert.ok(DROP_TEST_DESCRIPTION.length >= 140 && DROP_TEST_DESCRIPTION.length <= 155, String(DROP_TEST_DESCRIPTION.length));
  });
});

describe("drop-test config and handlers", () => {
  it("flag-off, production and fake-Preview all refuse", () => {
    assert.equal(dropTestConfig({ ...ENV, DROP_TEST_ENABLED: "0" }), null);
    assert.equal(dropTestConfig({ ...ENV, VERCEL_ENV: "production" }), null);
    assert.equal(dropTestConfig({ ...ENV, RATE_STORE_FAIL_OPEN: "1" }), null);
    assert.equal(dropTestConfig({ ...ENV, DROP_TEST_FAKE_TURNSTILE: "1" })?.fakeVerifier, false, "fake verifier never arms Preview");
    assert.equal(dropTestConfig({ DROP_TEST_ENABLED: "1", DROP_TEST_FAKE_TURNSTILE: "1", DROP_TEST_SEED_TOKEN: ENV.DROP_TEST_SEED_TOKEN })?.fakeVerifier, true);
  });

  it("seed requires the operator token and counter GET never counts", async () => {
    const store = new FakeDropTestStore();
    const denied = await handleDropTestSeed(
      request("/api/drop-test/seed", { method: "POST", body: "{}" }),
      { env: ENV, now: NOW, store, rateStore: new MemoryRateStore() },
    );
    assert.equal(denied.status, 404);
    const { id } = await seededStore();
    const seeded = await seededStore();
    void store;
    void id;
    for (let i = 0; i < 5; i++) {
      const response = await handleDropTestCounter(request(`/api/drop-test/${seeded.id}/counter`), seeded.id, {
        env: ENV,
        now: NOW,
        store: seeded.store,
      });
      assert.equal(response.status, 200);
      assert.match(response.headers.get("cache-control") ?? "", /s-maxage=2/);
      assert.equal(((await response.json()) as { snapshot: { count: number } }).snapshot.count, 0);
    }
  });

  it("Turnstile failure counts nothing and sets no cookie", async () => {
    const { store, id } = await seededStore();
    const response = await enter(store, id, { verified: false });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(store.record?.count, 0);
  });

  it("duplicate cookie, shared-NAT limit, replay and conflict are distinct", async () => {
    const { store, id } = await seededStore(50);
    const first = await enter(store, id, { cookie: "cookie-alpha-1234567890abcd12345", key: "idem-alpha-1234567890", ip: "203.0.113.20" });
    assert.equal(((await first.json()) as { outcome: string }).outcome, "counted");
    const replay = await enter(store, id, { cookie: "cookie-alpha-1234567890abcd12345", key: "idem-alpha-1234567890", ip: "203.0.113.20", verified: false });
    const replayBody = (await replay.json()) as { outcome: string; replay: boolean };
    assert.equal(replayBody.outcome, "counted");
    assert.equal(replayBody.replay, true, "idempotent replay returns original without recounting or re-verifying");
    const conflict = await enter(store, id, { cookie: "cookie-other-1234567890abcd12345", key: "idem-alpha-1234567890", ip: "203.0.113.21" });
    assert.equal(conflict.status, 409);
    const duplicate = await enter(store, id, { cookie: "cookie-alpha-1234567890abcd12345", key: "idem-beta-1234567890", ip: "203.0.113.22" });
    assert.equal(((await duplicate.json()) as { outcome: string }).outcome, "duplicate-cookie");
    for (const suffix of ["b", "c"]) {
      const response = await enter(store, id, {
        cookie: `cookie-${suffix}-1234567890abcdefgh12345`,
        key: `idem-${suffix}-1234567890`,
        ip: "203.0.113.20",
      });
      assert.equal(((await response.json()) as { outcome: string }).outcome, "counted", "shared NAT under limit counts");
    }
    const fourthCookie = "cookie-" + "d".repeat(26);
    const fourth = await enter(store, id, { cookie: fourthCookie, key: "idem-d-aaaaaaaaaa", ip: "203.0.113.20" });
    assert.equal(((await fourth.json()) as { outcome: string }).outcome, "duplicate-ip");
    assert.equal(store.record?.count, 3);
  });

  it("200-POST burst crowns exactly one winner in the serialized fake store", async () => {
    const { store, id } = await seededStore(30);
    const responses = await Promise.all(
      Array.from({ length: 200 }, (_, i) =>
        enter(store, id, {
          cookie: `cookie-burst-${i}-1234567890abcd12345`,
          key: `idem-burst-${i}-1234567890`,
          ip: `198.51.100.${i % 250}`,
        }),
      ),
    );
    const bodies = await Promise.all(responses.map((r) => r.json() as Promise<{ outcome: string }>));
    assert.equal(bodies.filter((b) => b.outcome === "winner").length, 1);
    assert.equal(bodies.filter((b) => b.outcome === "counted").length, 29);
    assert.equal(store.record?.count, 30);
    assert.equal(store.record?.state, "opened");
  });

  it("winner fake-claims, non-winner cannot, unclaimed rolls over", async () => {
    const { store, id } = await seededStore(30);
    let winnerCookie = "";
    for (let i = 0; i < 30; i++) {
      winnerCookie = `cookie-win-${i}-1234567890abcd12345`;
      await enter(store, id, { cookie: winnerCookie, key: `idem-win-${i}-1234567890`, ip: `192.0.2.${i + 1}` });
    }
    const claim = (cookie: string, now = NOW) =>
      handleDropTestEntry(
        request(`/api/drop-test/${id}/entry`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: `sp_drop_test=${cookie}` },
          body: JSON.stringify({ action: "claim", idempotencyKey: `claim-${cookie.slice(7, 15)}-1234567890` }),
        }),
        id,
        { env: ENV, now, store, verifier: async () => true },
      );
    assert.equal(((await (await claim("cookie-loser-1234567890abcd12345")).json()) as { outcome: string }).outcome, "not-winner");
    assert.equal(((await (await claim(winnerCookie)).json()) as { outcome: string }).outcome, "claimed-sim");
    assert.equal(((await (await claim(winnerCookie)).json()) as { outcome: string }).outcome, "already-claimed-sim");

    const second = await seededStore(30);
    for (let i = 0; i < 30; i++) {
      await enter(second.store, second.id, {
        cookie: `cookie-roll-${i}-1234567890abcd12345`,
        key: `idem-roll-${i}-1234567890`,
        ip: `192.0.3.${i + 1}`,
      });
    }
    const counter = await handleDropTestCounter(request(`/api/drop-test/${second.id}/counter`), second.id, {
      env: ENV,
      now: NOW + 120_000,
      store: second.store,
    });
    const snapshot = ((await counter.json()) as { snapshot: { state: string; reveal: unknown } }).snapshot;
    assert.equal(snapshot.state, "unclaimed-rollover");
    assert.ok(snapshot.reveal);
  });

  it("store outage fails closed with 503", async () => {
    const { id } = await seededStore();
    const broken: DropTestStore = {
      seed: async () => { throw new Error("down"); },
      snapshot: async () => { throw new Error("down"); },
      salt: async () => { throw new Error("down"); },
      idempotent: async () => { throw new Error("down"); },
      enter: async () => { throw new Error("down"); },
      claim: async () => { throw new Error("down"); },
    };
    assert.equal((await enter(broken as FakeDropTestStore, id)).status, 503);
    assert.equal((await handleDropTestCounter(request(`/api/drop-test/${id}/counter`), id, { env: ENV, now: NOW, store: broken })).status, 503);
  });

  it("Siteverify binds action and hostname", async () => {
    const config = dropTestConfig(ENV)!;
    const seen: string[] = [];
    const ok = await verifyDropTestTurnstile(
      { token: FAKE_TOKEN, ip: "203.0.113.1", hostname: "preview.example", idempotencyKey: "idem-aaaaaaaaaaaa", config },
      async (_url, init) => {
        seen.push(String(init?.body));
        return Response.json({ success: true, action: "drop-test-entry", hostname: "preview.example" });
      },
    );
    assert.equal(ok, true);
    assert.match(seen[0]!, /idempotency_key=idem-aaaaaaaaaaaa/);
    const wrongHost = await verifyDropTestTurnstile(
      { token: FAKE_TOKEN, ip: "203.0.113.1", hostname: "preview.example", idempotencyKey: "idem-aaaaaaaaaaaa", config },
      async () => Response.json({ success: true, action: "drop-test-entry", hostname: "evil.example" }),
    );
    assert.equal(wrongHost, false);
  });

  it("Lua and route guards keep the test isolated", () => {
    for (const script of [DROP_TEST_ENTRY_LUA, DROP_TEST_CLAIM_LUA, DROP_TEST_SNAPSHOT_LUA]) {
      assert.match(script, /transition/);
      assert.doesNotMatch(script, /claim:|rl:|sendTransaction|private|seed phrase/i);
    }
    assert.match(DROP_TEST_ENTRY_LUA, /SISMEMBER/);
    assert.match(DROP_TEST_ENTRY_LUA, /HINCRBY.*ipHash|HINCRBY", KEYS\[4\]/);
    const server = readFileSync(new URL("./drop-test.server.ts", import.meta.url), "utf8");
    assert.match(server, /drop-test:\$\{id\}/);
    assert.match(server, /drop-test:seed:/);
    assert.doesNotMatch(server, /MemoryRateStore|memory fallback.*count|localStorage/);
    const page = readFileSync(new URL("../../routes/drop-test.$id.tsx", import.meta.url), "utf8");
    assert.match(page, /noindex, nofollow/);
    assert.match(page, /DROP_TEST_OG_PATH/);
    assert.match(page, /visibilityState/);
    assert.doesNotMatch(page, /wallet connect|private key|recovery phrase/i);
    const ogRoute = readFileSync(new URL("../../routes/api/drop-test_.og.ts", import.meta.url), "utf8");
    assert.doesNotMatch(ogRoute.replace(/\/\*[\s\S]*?\*\//g, ""), /searchParams|request\.url/);
  });
});
