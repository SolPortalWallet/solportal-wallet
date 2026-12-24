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
  dropTestCommandBudget,
  publicDropTestSnapshot,
  verifyDropTestCommitment,
  type DropTestInternalState,
} from "./drop-test.ts";
import { dropTestRulesHash } from "./giveaway-verify.ts";
import {
  DROP_TEST_CLAIM_LUA,
  DROP_TEST_CLAIM_WEIGHT,
  DROP_TEST_ENTRY_WEIGHT,
  DROP_TEST_SNAPSHOT_WEIGHT,
  DROP_TEST_ENTRY_LUA,
  DROP_TEST_SNAPSHOT_LUA,
  dropRateStore,
  dropRedisCredentials,
  dropTestConfig,
  getDropTestPageData,
  handleDropTestCounter,
  handleDropTestEntry,
  handleDropTestSeed,
  verifyDropTestTurnstile,
  type DropTestClaimResult,
  type DropTestEntryResult,
  type DropTestStore,
} from "./drop-test.server.ts";
import { MemoryRateStore, type RateStore } from "../rate-store.ts";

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
    rulesVersion: 1,
    entryCap: 100,
    createdAt: NOW,
    expiresAt: NOW + 600_000,
    claimDeadline: null,
    claimWindowMs: 120_000,
    harness: false,
    commitment: dropTestCommitment(id, 30, salt, dropTestRulesHash()),
    rulesHash: "rules",
    winningEntry: 30,
    salt,
    ipSalt: "ip-salt-value-1234567890",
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

  snapshotReads = 0;
  saltReads = 0;

  async snapshot(_id: string, now: number): Promise<DropTestInternalState | null | "paused-budget"> {
    return this.locked(() => {
      this.snapshotReads += 1;
      if (!this.record) return null;
      // Snapshot reads are budget-exempt in the load lane.
      if (this.record.state === "open" && now >= this.record.expiresAt) this.record.state = "expired";
      if (this.record.state === "opened" && this.record.claimDeadline !== null && now >= this.record.claimDeadline) {
        this.record.state = "unclaimed-rollover";
      }
      return { ...this.record };
    });
  }

  async ipSalt(): Promise<string | null> {
    this.saltReads += 1;
    return this.record?.ipSalt ?? null;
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
      this.budget += DROP_TEST_ENTRY_WEIGHT;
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
          this.record.claimDeadline = args.now + this.record.claimWindowMs;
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
      if (this.budget + DROP_TEST_CLAIM_WEIGHT > 5_400) {
        return { outcome: "paused-budget", state: this.record.state, count: this.record.count };
      }
      this.budget += DROP_TEST_CLAIM_WEIGHT;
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

async function seededStore(
  winningEntry = 30,
  seedBody: Record<string, unknown> = {},
): Promise<{ store: FakeDropTestStore; id: string }> {
  const store = new FakeDropTestStore();
  let counter = 0;
  const response = await handleDropTestSeed(
    request("/api/drop-test/seed", {
      method: "POST",
      headers: { "x-drop-test-seed-token": ENV.DROP_TEST_SEED_TOKEN, "content-type": "application/json" },
      body: JSON.stringify(seedBody),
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
  options: { cookie?: string; ip?: string; key?: string; token?: string; now?: number; verified?: boolean; rateStore?: MemoryRateStore; cookieless?: boolean } = {},
): Promise<Response> {
  const cookie = options.cookie ?? `cookie-${options.key ?? "one"}-1234567890abcdef`;
  return handleDropTestEntry(
    request(
      `/api/drop-test/${id}/entry`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...(options.cookieless ? {} : { cookie: `sp_drop_test=${cookie}` }) },
        body: JSON.stringify({
          action: "enter",
          idempotencyKey: options.key ?? "idem-key-1234567890",
          turnstileToken: options.token ?? "token",
        }),
      },
      options.ip,
    ),
    id,
    { env: ENV, now: options.now ?? NOW, store, rateStore: options.rateStore ?? new MemoryRateStore(), verifier: async () => options.verified ?? true },
  );
}

/**
 * Minimal browser cookie jar: stores Set-Cookie with its Path attribute and
 * only sends a cookie when the request path path-matches (RFC 6265 5.1.4).
 * This is what hand-carrying the cookie value cannot prove: a cookie scoped
 * to /api/drop-test is never sent back to the /drop-test/<id> page reload.
 */
class BrowserJar {
  private jar = new Map<string, { value: string; path: string }>();
  store(setCookie: string): void {
    const [pair, ...attrs] = setCookie.split(";").map((part) => part.trim());
    const eq = pair!.indexOf("=");
    const pathAttr = attrs.find((attr) => attr.toLowerCase().startsWith("path="));
    this.jar.set(pair!.slice(0, eq), {
      value: pair!.slice(eq + 1),
      path: pathAttr ? pathAttr.slice(5) : "/",
    });
  }
  headerFor(requestPath: string): string | null {
    const send: string[] = [];
    for (const [name, cookie] of this.jar) {
      const cp = cookie.path;
      const matches =
        requestPath === cp ||
        (requestPath.startsWith(cp) && (cp.endsWith("/") || requestPath[cp.length] === "/"));
      if (matches) send.push(`${name}=${cookie.value}`);
    }
    return send.length ? send.join("; ") : null;
  }
}

async function pageLoad(
  store: FakeDropTestStore,
  id: string,
  jar: BrowserJar,
  ip = "203.0.113.70",
): Promise<{ issued: string; count: number | undefined }> {
  let issued = "";
  const cookie = jar.headerFor(`/drop-test/${id}`);
  const data = await getDropTestPageData(id, {
    env: ENV,
    now: NOW,
    store,
    rateStore: new MemoryRateStore(),
    request: request(`/drop-test/${id}`, { headers: cookie ? { cookie } : {} }, ip),
    setCookieHeader: (value) => { issued = value; },
  });
  if (issued) jar.store(issued);
  return { issued, count: data.snapshot?.count };
}

describe("drop-test pure rules", () => {
  it("commitment verifies and tampering fails", () => {
    const record = internal();
    assert.equal(verifyDropTestCommitment(record.id, 30, record.salt, record.commitment, record.rulesHash), false, "wrong rules hash fails");
    const commitment = dropTestCommitment(record.id, 30, record.salt, dropTestRulesHash());
    assert.equal(verifyDropTestCommitment(record.id, 30, record.salt, commitment, dropTestRulesHash()), true);
    assert.equal(verifyDropTestCommitment(record.id, 31, record.salt, commitment, dropTestRulesHash()), false);
    assert.equal(verifyDropTestCommitment(record.id, 30, "other-salt-1234567890ab", commitment, dropTestRulesHash()), false);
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
    assert.equal(decideDropTestEntry({ ...base, commandBudgetUsed: 5_401 }).outcome, "paused-budget");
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
        redisCommands: 5_401,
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
    assert.equal(dropTestConfig({ ...ENV, VERCEL_ENV: "production" }), null, "production without exact giveaway host refuses");
    assert.equal(dropTestConfig({ ...ENV, VERCEL_ENV: "production" }, "app.solportalwallet.com"), null);
    assert.equal(dropTestConfig({ ...ENV, VERCEL_ENV: "production" }, "solportalwallet.com"), null);
    assert.equal(dropTestConfig({ ...ENV, VERCEL_ENV: "production" }, "giveaway.solportalwallet.com.evil.example"), null);
    assert.equal(dropTestConfig({ ...ENV, VERCEL_ENV: "production", DROP_TEST_FAKE_TURNSTILE: "1" }, "giveaway.solportalwallet.com")?.fakeVerifier, false);
    const giveaway = dropTestConfig({ ...ENV, VERCEL_ENV: "production" }, "giveaway.solportalwallet.com");
    assert.equal(giveaway?.mode, "giveaway");
    assert.equal(giveaway?.linkOrigin, "https://giveaway.solportalwallet.com");
    assert.equal(dropTestConfig(ENV, "anything.example")?.mode, "preview");
    assert.equal(dropTestConfig({ ...ENV, DROP_TEST_ENABLED: "0", VERCEL_ENV: "production" }, "giveaway.solportalwallet.com"), null, "kill switch flag-off refuses giveaway host");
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
        rateStore: new MemoryRateStore(),
      });
      assert.equal(response.status, 200);
      assert.match(response.headers.get("cache-control") ?? "", /s-maxage=5/);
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
          body: JSON.stringify({ action: "claim", turnstileToken: "token", idempotencyKey: `claim-${cookie.slice(7, 15)}-1234567890` }),
        }),
        id,
        { env: ENV, now, store, rateStore: new MemoryRateStore(), verifier: async () => true },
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
      rateStore: new MemoryRateStore(),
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
      ipSalt: async () => { throw new Error("down"); },
      idempotent: async () => { throw new Error("down"); },
      enter: async () => { throw new Error("down"); },
      claim: async () => { throw new Error("down"); },
    };
    assert.equal((await enter(broken as FakeDropTestStore, id)).status, 503);
    assert.equal((await handleDropTestCounter(request(`/api/drop-test/${id}/counter`), id, { env: ENV, now: NOW, store: broken, rateStore: new MemoryRateStore() })).status, 503);
  });

  it("Siteverify binds action and hostname", async () => {
    const config = dropTestConfig(ENV)!;
    const seen: string[] = [];
    const ok = await verifyDropTestTurnstile(
      { token: FAKE_TOKEN, ip: "203.0.113.1", hostname: "preview.example", idempotencyKey: "idem-aaaaaaaaaaaa", action: "drop-test-entry", config },
      async (_url, init) => {
        seen.push(String(init?.body));
        return Response.json({ success: true, action: "drop-test-entry", hostname: "preview.example" });
      },
    );
    assert.equal(ok, true);
    assert.match(seen[0]!, /idempotency_key=idem-aaaaaaaaaaaa/);
    const wrongHost = await verifyDropTestTurnstile(
      { token: FAKE_TOKEN, ip: "203.0.113.1", hostname: "preview.example", idempotencyKey: "idem-aaaaaaaaaaaa", action: "drop-test-entry", config },
      async () => Response.json({ success: true, action: "drop-test-entry", hostname: "evil.example" }),
    );
    assert.equal(wrongHost, false);
  });


  it("M1: invalid-token flood is bucketed before Redis reads", async () => {
    const { store, id } = await seededStore(50);
    const rateStore = new MemoryRateStore();
    for (let i = 0; i < 30; i++) {
      const response = await enter(store, id, {
        key: `idem-flood-${i}-1234567890`,
        ip: "203.0.113.99",
        verified: false,
        rateStore,
      });
      assert.equal(response.status, 403);
    }
    assert.equal(store.saltReads, 30);
    const blocked = await enter(store, id, {
      key: "idem-flood-over-123456",
      ip: "203.0.113.99",
      verified: false,
      rateStore,
    });
    assert.equal(blocked.status, 429, "31st invalid-token attempt is rate-limited");
    assert.equal(store.saltReads, 30, "bucket denial happens before the salt Redis read");
    assert.equal(store.record?.count, 0);
  });

  it("M1: query-busted counter flood is bucketed before snapshot reads", async () => {
    const { store, id } = await seededStore(50);
    const rateStore = new MemoryRateStore();
    for (let i = 0; i < 60; i++) {
      const response = await handleDropTestCounter(
        request(`/api/drop-test/${id}/counter?bust=${i}`, {}, "203.0.113.98"),
        id,
        { env: ENV, now: NOW, store, rateStore },
      );
      assert.equal(response.status, 200);
    }
    const blocked = await handleDropTestCounter(
      request(`/api/drop-test/${id}/counter?bust=over`, {}, "203.0.113.98"),
      id,
      { env: ENV, now: NOW, store, rateStore },
    );
    assert.equal(blocked.status, 429);
    assert.equal(store.snapshotReads, 60, "bucket denial happens before the snapshot Redis read");
  });

  it("M1: snapshot budget-exempt, claim pauses on per-preset budget", async () => {
    const { store, id } = await seededStore(30);
    store.budget = 999_999;
    const counter = await handleDropTestCounter(request(`/api/drop-test/${id}/counter`), id, {
      env: ENV,
      now: NOW,
      store,
      rateStore: new MemoryRateStore(),
    });
    assert.equal(counter.status, 200, "snapshot reads are budget-exempt, polling cannot pause a healthy drop");
    assert.match(counter.headers.get("cache-control") ?? "", /s-maxage=5/);

    const second = await seededStore(30);
    let winnerCookie = "";
    for (let i = 0; i < 30; i++) {
      winnerCookie = `cookie-budget-${i}-1234567890abcd1234`;
      await enter(second.store, second.id, {
        cookie: winnerCookie,
        key: `idem-budget-${i}-1234567890`,
        ip: `192.0.4.${i + 1}`,
      });
    }
    second.store.budget = 5_400 - DROP_TEST_CLAIM_WEIGHT + 1;
    const claim = await handleDropTestEntry(
      request(`/api/drop-test/${second.id}/entry`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `sp_drop_test=${winnerCookie}` },
        body: JSON.stringify({ action: "claim", turnstileToken: "token", idempotencyKey: "claim-budget-1234567890" }),
      }),
      second.id,
      { env: ENV, now: NOW, store: second.store, rateStore: new MemoryRateStore(), verifier: async () => true },
    );
    assert.equal(claim.status, 503);
    assert.equal(((await claim.json()) as { outcome: string }).outcome, "paused-budget");
    assert.equal(second.store.record?.state, "opened", "budget pause does not consume the fake claim");
  });

  it("M2: page load issues the dedupe cookie and counts nothing", async () => {
    const { store, id } = await seededStore(30);
    let setCookie = "";
    const data = await getDropTestPageData(id, {
      env: ENV,
      now: NOW,
      store,
      rateStore: new MemoryRateStore(),
      request: request(`/drop-test/${id}`),
      setCookieHeader: (value) => { setCookie = value; },
    });
    assert.equal(data.snapshot?.count, 0, "page load counts nothing");
    assert.match(setCookie, /^sp_drop_test=[A-Za-z0-9_-]{32,64}; Path=\/;.*HttpOnly/);
    const issued = setCookie.split(";")[0]!.split("=")[1]!;
    // Two taps carrying the page-load cookie: second is a duplicate, and the
    // same cookie can fake-claim if it wins (lost response cannot strand it).
    const first = await enter(store, id, { cookie: issued, key: "idem-page-1-1234567890", ip: "203.0.113.50" });
    assert.equal(((await first.json()) as { outcome: string }).outcome, "counted");
    const second = await enter(store, id, { cookie: issued, key: "idem-page-2-1234567890", ip: "203.0.113.50" });
    assert.equal(((await second.json()) as { outcome: string }).outcome, "duplicate-cookie");
    assert.equal(store.record?.count, 1);
  });

  it("M2: simultaneous cookieless double-tap with one persisted key counts once", async () => {
    const { store, id } = await seededStore(50);
    const rateStore = new MemoryRateStore();
    const sharedKey = "idem-" + "doubletap-".repeat(2);
    const responses = await Promise.all([
      enter(store, id, { cookieless: true, key: sharedKey, ip: "203.0.113.60", rateStore }),
      enter(store, id, { cookieless: true, key: sharedKey, ip: "203.0.113.60", rateStore }),
    ]);
    const outcomes = await Promise.all(
      responses.map(async (r) => ((await r.json()) as { outcome: string }).outcome),
    );
    assert.equal(outcomes.filter((o) => o === "counted").length, 1);
    assert.equal(store.record?.count, 1, "double-tap counted exactly once");
  });

  it("M2 residual: reload keeps one identity (browser cookie path simulation)", async () => {
    const { store, id } = await seededStore(30);
    const jar = new BrowserJar();
    const first = await pageLoad(store, id, jar);
    assert.match(first.issued, /; Path=\/;/, "page-load cookie is root-path");
    assert.equal(first.count, 0, "page load counts nothing");
    // Reload: browser sends the cookie back to the page path, so the server
    // must not mint/overwrite a fresh identity.
    const reload = await pageLoad(store, id, jar);
    assert.equal(reload.issued, "", "second page load carrying issued cookie does not reissue");
    const cookie = jar.headerFor(`/api/drop-test/${id}/entry`)!.split("=")[1]!;
    const entered = await enter(store, id, { cookie, key: "idem-reload-1-1234567890", ip: "203.0.113.70" });
    assert.equal(((await entered.json()) as { outcome: string }).outcome, "counted");
    // Enter -> reload -> enter again with a fresh key: duplicate, not recount.
    const reload2 = await pageLoad(store, id, jar);
    assert.equal(reload2.issued, "", "reload after entry does not rotate identity");
    const again = await enter(store, id, { cookie, key: "idem-reload-2-1234567890", ip: "203.0.113.70" });
    assert.equal(((await again.json()) as { outcome: string }).outcome, "duplicate-cookie");
    assert.equal(store.record?.count, 1);
    // Retained session idempotency key after reload replays, never conflicts.
    const replay = await enter(store, id, { cookie, key: "idem-reload-1-1234567890", ip: "203.0.113.70", verified: false });
    const replayBody = (await replay.json()) as { outcome: string; replay: boolean };
    assert.equal(replay.status, 200);
    assert.equal(replayBody.outcome, "counted");
    assert.equal(replayBody.replay, true);
    assert.equal(store.record?.count, 1);
  });

  it("M2 residual: winner reloads then fake-claims with the same cookie", async () => {
    const { store, id } = await seededStore(30);
    for (let i = 0; i < 29; i += 1) {
      await enter(store, id, {
        cookie: `cookie-fill-${i}-1234567890abcd12345`,
        key: `idem-fill-${i}-1234567890`,
        ip: `192.0.2.${i + 1}`,
      });
    }
    const jar = new BrowserJar();
    await pageLoad(store, id, jar, "203.0.113.71");
    const cookie = jar.headerFor(`/api/drop-test/${id}/entry`)!.split("=")[1]!;
    const entered = await enter(store, id, { cookie, key: "idem-win-reload-1234567", ip: "203.0.113.71" });
    assert.equal(((await entered.json()) as { outcome: string }).outcome, "winner");
    const reload = await pageLoad(store, id, jar, "203.0.113.71");
    assert.equal(reload.issued, "", "winner reload does not strand the claim cookie");
    const claim = await handleDropTestEntry(
      request(`/api/drop-test/${id}/entry`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: jar.headerFor(`/api/drop-test/${id}/entry`)! },
        body: JSON.stringify({ action: "claim", turnstileToken: "token", idempotencyKey: "claim-win-reload-123456" }),
      }, "203.0.113.71"),
      id,
      { env: ENV, now: NOW, store, rateStore: new MemoryRateStore(), verifier: async () => true },
    );
    assert.equal(((await claim.json()) as { outcome: string }).outcome, "claimed-sim");
    assert.equal(store.record?.state, "claimed-sim");
  });

  it("L1r: budget weights cover worst path and seed has a global bucket", async () => {
    assert.ok(DROP_TEST_SNAPSHOT_WEIGHT >= 15, "snapshot weight covers rate eval + transition");
    assert.ok(DROP_TEST_CLAIM_WEIGHT >= 22, "claim weight covers rate eval + transition");
    assert.ok(DROP_TEST_ENTRY_WEIGHT >= 34, "entry weight covers rate eval + pre-reads + Lua");
    // Seed flood from rotating IPs: per-IP bucket never trips, global does.
    const rateStore = new MemoryRateStore();
    const statuses: number[] = [];
    for (let i = 0; i < 21; i += 1) {
      const response = await handleDropTestSeed(
        request("/api/drop-test/seed", {
          method: "POST",
          headers: { "x-drop-test-seed-token": "wrong-token-value-123456", "content-type": "application/json" },
          body: "{}",
        }, `198.51.100.${i + 1}`),
        { env: ENV, now: NOW, store: new FakeDropTestStore(), rateStore },
      );
      statuses.push(response.status);
    }
    assert.deepEqual(statuses.slice(0, 20), Array(20).fill(404), "wrong token refused before global cap");
    assert.equal(statuses[20], 429, "21st seed attempt in window hits the global bucket");
  });

  it("L1: seed record carries a separate never-revealed IP salt", async () => {
    const { store, id } = await seededStore(30);
    assert.ok(store.record?.ipSalt);
    assert.notEqual(store.record?.ipSalt, store.record?.salt);
    const terminal = publicDropTestSnapshot({ ...store.record!, state: "expired" }, NOW);
    assert.deepEqual(Object.keys(terminal.reveal ?? {}).sort(), ["salt", "winningEntry"]);
    assert.equal(JSON.stringify(terminal).includes(store.record!.ipSalt), false, "ipSalt never rides the snapshot");
    void id;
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
    assert.match(server, /drop-test:seed:\$\{hash\(clientIp\(request\)\)\}/);
    assert.doesNotMatch(server, /drop-test:seed:\$\{clientIp/);
    assert.match(server, /guardDropRate/);
    assert.doesNotMatch(server, /Path=\/api\/drop-test/);
    assert.match(server, /drop-test:seed:global/);
    assert.match(server, /createHmac\("sha256", ipSalt\)/);
    assert.doesNotMatch(server, /createHmac\("sha256", salt\)/);
    assert.doesNotMatch(DROP_TEST_SNAPSHOT_LUA, /paused-budget/, "snapshot Lua is budget-exempt");
    assert.match(DROP_TEST_CLAIM_LUA, /paused-budget/);
    assert.doesNotMatch(server, /MemoryRateStore|memory fallback.*count|localStorage/);
    const page = readFileSync(new URL("../../routes/drop-test.$id.tsx", import.meta.url), "utf8");
    assert.match(page, /noindex, nofollow/);
    assert.match(page, /DROP_TEST_OG_PATH/);
    assert.match(page, /visibilityState/);
    assert.match(page, /sessionStorage/);
    assert.match(page, /setResponseHeader\("set-cookie"/);
    assert.doesNotMatch(page, /idempotencyKey: crypto\.randomUUID\(\)/);
    assert.doesNotMatch(page, /wallet connect|private key|recovery phrase/i);
    const ogRoute = readFileSync(new URL("../../routes/api/drop-test_.og.ts", import.meta.url), "utf8");
    assert.doesNotMatch(ogRoute.replace(/\/\*[\s\S]*?\*\//g, ""), /searchParams|params\.id/);
    assert.match(ogRoute, /new URL\(request\.url\)\.hostname/, "OG host gate reads hostname only, never id/count");
  });

  it("hosting: crawler counter reads count zero; giveaway seed link pinned", async () => {
    const { store, id } = await seededStore(50);
    for (const ua of ["Twitterbot/1.0", "TelegramBot (like TwitterBot)", "facebookexternalhit/1.1"]) {
      const res = await handleDropTestCounter(
        request(`/api/drop-test/${id}/counter`, { headers: { "user-agent": ua } }),
        id,
        { env: ENV, now: NOW, store, rateStore: new MemoryRateStore() },
      );
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { snapshot: { count: number } }).snapshot.count, 0);
    }
    assert.equal(store.record?.count, 0, "preview/crawler reads never count");
    const prodStore = new FakeDropTestStore();
    const seeded = await handleDropTestSeed(
      new Request("https://giveaway.solportalwallet.com/api/drop-test/seed", {
        method: "POST",
        headers: { "x-drop-test-seed-token": ENV.DROP_TEST_SEED_TOKEN, "content-type": "application/json", "x-vercel-forwarded-for": "203.0.113.20" },
        body: "{}",
      }),
      { env: { ...ENV, VERCEL_ENV: "production" }, now: NOW, store: prodStore, rateStore: new MemoryRateStore() },
    );
    assert.equal(seeded.status, 201);
    const body = (await seeded.json()) as { id: string; url: string };
    assert.equal(body.url, `https://giveaway.solportalwallet.com/drop-test/${body.id}`);
    const appHost = await handleDropTestSeed(
      new Request("https://app.solportalwallet.com/api/drop-test/seed", {
        method: "POST",
        headers: { "x-drop-test-seed-token": ENV.DROP_TEST_SEED_TOKEN, "content-type": "application/json", "x-vercel-forwarded-for": "203.0.113.21" },
        body: "{}",
      }),
      { env: { ...ENV, VERCEL_ENV: "production" }, now: NOW, store: new FakeDropTestStore(), rateStore: new MemoryRateStore() },
    );
    assert.equal(appHost.status, 404, "wallet origin refuses in production even with seed token");
  });

  it("Stage A harness: deterministic winner 3, claim window bound, verify match/tamper", async () => {
    const { store, id } = await seededStore(30, { winningEntry: 3, claimWindowMs: 900_000 });
    assert.equal(store.record?.winningEntry, 3, "seed-token harness winner overrides random");
    assert.equal(store.record?.harness, true);
    assert.equal(store.record?.claimWindowMs, 900_000);
    const snap0 = publicDropTestSnapshot(store.record!, NOW);
    assert.equal(snap0.harness, true);
    assert.equal(snap0.reveal, null, "harness winner never revealed before terminal");
    let winnerCookie = "";
    for (let i = 0; i < 3; i++) {
      winnerCookie = `cookie-harness-${i}-1234567890abcd12`;
      const res = await enter(store, id, { cookie: winnerCookie, key: `idem-h-${i}-12345678`, ip: `192.0.5.${i + 1}` });
      const body = (await res.json()) as { outcome: string; ordinal: number };
      assert.equal(body.outcome, i === 2 ? "winner" : "counted");
      assert.equal(body.ordinal, i + 1);
    }
    assert.equal(store.record?.state, "opened");
    assert.equal(store.record?.claimDeadline, NOW + 900_000, "harness claim window applied");
    // Claim Turnstile failure claims nothing.
    const failClaim = await handleDropTestEntry(
      request(`/api/drop-test/${id}/entry`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `sp_drop_test=${winnerCookie}` },
        body: JSON.stringify({ action: "claim", turnstileToken: "bad", idempotencyKey: "claim-fail-00000001" }),
      }),
      id,
      { env: ENV, now: NOW, store, rateStore: new MemoryRateStore(), verifier: async (args) => args.action === "drop-test-claim" && args.token === "good" },
    );
    assert.equal(failClaim.status, 403);
    assert.equal(((await failClaim.json()) as { outcome: string }).outcome, "turnstile-failed");
    assert.equal(store.record?.state, "opened", "failed claim Turnstile consumes nothing");
    const goodClaim = await handleDropTestEntry(
      request(`/api/drop-test/${id}/entry`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `sp_drop_test=${winnerCookie}` },
        body: JSON.stringify({ action: "claim", turnstileToken: "good", idempotencyKey: "claim-good-00000001" }),
      }),
      id,
      { env: ENV, now: NOW, store, rateStore: new MemoryRateStore(), verifier: async (args) => args.action === "drop-test-claim" && args.token === "good" },
    );
    assert.equal(((await goodClaim.json()) as { outcome: string }).outcome, "claimed-sim");
    const terminal = publicDropTestSnapshot(store.record!, NOW);
    assert.deepEqual(terminal.reveal, { winningEntry: 3, salt: store.record!.salt });
    assert.equal(
      verifyDropTestCommitment(id, 3, store.record!.salt, terminal.commitment, terminal.rulesHash),
      true,
      "verify-button recomputation matches",
    );
    assert.equal(
      verifyDropTestCommitment(id, 3, "tampered-salt-1234567890", terminal.commitment, terminal.rulesHash),
      false,
      "tampered salt mismatches",
    );
    assert.equal(
      verifyDropTestCommitment(id, 4, store.record!.salt, terminal.commitment, terminal.rulesHash),
      false,
      "moved winner mismatches",
    );
  });

  it("Stage A harness params are seed-token-only and bounded; defaults unchanged", async () => {
    const noToken = await handleDropTestSeed(
      request("/api/drop-test/seed", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ winningEntry: 1, claimWindowMs: 900_000 }),
      }),
      { env: ENV, now: NOW, store: new FakeDropTestStore(), rateStore: new MemoryRateStore() },
    );
    assert.equal(noToken.status, 404, "harness seed without operator token refused");
    for (const bad of [{ winningEntry: 0 }, { winningEntry: 51 }, { winningEntry: 2.5 }, { claimWindowMs: 1_000 }, { claimWindowMs: 3_600_000 }, { prize: 1 }]) {
      const res = await handleDropTestSeed(
        request("/api/drop-test/seed", {
          method: "POST",
          headers: { "x-drop-test-seed-token": ENV.DROP_TEST_SEED_TOKEN, "content-type": "application/json" },
          body: JSON.stringify(bad),
        }),
        { env: ENV, now: NOW, store: new FakeDropTestStore(), rateStore: new MemoryRateStore() },
      );
      assert.equal(res.status, 400, `bounded harness seed rejects ${JSON.stringify(bad)}`);
    }
    const plain = await seededStore(30);
    assert.equal(plain.store.record?.harness, false);
    assert.equal(plain.store.record?.claimWindowMs, 120_000, "default claim window unchanged");
    assert.equal(plain.store.record?.winningEntry, 30);
  });

  it("claim Siteverify binds drop-test-claim action", async () => {
    const config = dropTestConfig(ENV)!;
    const entryTokenOnClaim = await verifyDropTestTurnstile(
      { token: FAKE_TOKEN, ip: "203.0.113.1", hostname: "preview.example", idempotencyKey: "idem-claim-aaaaaaaa", action: "drop-test-claim", config },
      async () => Response.json({ success: true, action: "drop-test-entry", hostname: "preview.example" }),
    );
    assert.equal(entryTokenOnClaim, false, "entry-action token cannot claim");
    const claimToken = await verifyDropTestTurnstile(
      { token: FAKE_TOKEN, ip: "203.0.113.1", hostname: "preview.example", idempotencyKey: "idem-claim-aaaaaaaa", action: "drop-test-claim", config },
      async () => Response.json({ success: true, action: "drop-test-claim", hostname: "preview.example" }),
    );
    assert.equal(claimToken, true);
  });

  it("load: per-preset budget math and isolated Redis pair fail-closed", () => {
    assert.equal(dropTestCommandBudget(50), 5_400);
    assert.equal(dropTestCommandBudget(100), 10_800);
    assert.equal(dropRedisCredentials({}), null);
    assert.equal(dropRedisCredentials({ DROP_TEST_REDIS_REST_API_URL: "https://example.invalid" }), "partial");
    assert.equal(dropRedisCredentials({ DROP_TEST_REDIS_REST_API_TOKEN: "x" }), "partial");
    assert.deepEqual(
      dropRedisCredentials({ DROP_TEST_REDIS_REST_API_URL: "https://example.invalid", DROP_TEST_REDIS_REST_API_TOKEN: "x" }),
      { url: "https://example.invalid", token: "x" },
    );
  });

  it("load: partial isolated pair rate store is unavailable, never shared fallback", async () => {
    for (const env of [
      { DROP_TEST_REDIS_REST_API_URL: "https://example.invalid" },
      { DROP_TEST_REDIS_REST_API_TOKEN: "x" },
    ]) {
      const rate: RateStore = dropRateStore({ env });
      assert.equal(rate.backend, "unavailable", "partial pair must not use shared wallet rate store");
      const denied = await rate.consume(NOW, [{ key: "k", limit: 1, windowMs: 60_000 }]);
      assert.equal(denied.ok, false);
      assert.equal(denied.failedKey, "redis-unavailable");
    }
    // Seed surface fails closed 503 on a partial pair before any store read.
    const seeded = await handleDropTestSeed(
      request("/api/drop-test/seed", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
      { env: { ...ENV, DROP_TEST_REDIS_REST_API_URL: "https://example.invalid" }, now: NOW },
    );
    assert.equal(seeded.status, 503);
  });
});
