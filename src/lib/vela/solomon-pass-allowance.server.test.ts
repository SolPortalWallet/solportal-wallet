// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

import assert from "node:assert/strict";

import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";

import { describe, it } from "node:test";

import {
  RESERVATION_TTL_MS,
  allowanceMessage,
  allowanceTransition,
  base58Encode,
  parseAllowanceState,
  serializeAllowanceState,
  type AllowanceRequest,
  type AllowanceState,
} from "./solomon-pass-allowance.ts";

import {
  ALLOWANCE_LUA,
  MemoryAllowanceStore,
  RedisAllowanceStore,
  UnavailableAllowanceStore,
  createAllowanceStore,
  verifyAllowanceSignature,
} from "./solomon-pass-allowance.server.ts";

const NOW = Date.UTC(2026, 11, 25, 17, 0, 0);
const MINT = base58Encode(new Uint8Array(32).fill(7));

type Signer = { wallet: string; sign: (req: AllowanceRequest) => AllowanceRequest };

function makeSigner(): Signer {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = (publicKey as KeyObject).export({ format: "der", type: "spki" }) as Buffer;
  const wallet = base58Encode(new Uint8Array(der.subarray(der.length - 32)));
  return {
    wallet,
    sign: (req) => ({
      ...req,
      wallet,
      signature: base58Encode(
        new Uint8Array(cryptoSign(null, Buffer.from(allowanceMessage({ ...req, wallet }), "utf8"), privateKey)),
      ),
    }),
  };
}

function baseReq(over: Partial<AllowanceRequest> = {}): AllowanceRequest {
  return {
    action: "reserve",
    mint: MINT,
    wallet: "",
    month: "2026-12",
    reservationId: "reservation-0001",
    accounts: 3,
    feeLamports: 120_000,
    expiresAtMs: NOW + RESERVATION_TTL_MS,
    signature: "",
    holderVerifiedAtMs: NOW,
    ...over,
  };
}

describe("wallet-signed reservation", () => {
  it("accepts the holder's signature and refuses tampering and griefing", async () => {
    const holder = makeSigner();
    const attacker = makeSigner();
    const store = new MemoryAllowanceStore();
    const signed = holder.sign(baseReq());
    assert.equal(verifyAllowanceSignature(signed), true);
    assert.equal((await store.apply(signed, NOW)).code, "reserved");

    // Tamper after signing: fee, accounts, month, mint, action all break it.
    for (const over of [
      { feeLamports: 499_999 },
      { accounts: 10 },
      { month: "2026-11" },
      { mint: base58Encode(new Uint8Array(32).fill(8)) },
      { action: "release" as const },
      { reservationId: "reservation-9999" },
    ]) {
      assert.equal(verifyAllowanceSignature({ ...signed, ...over }), false, JSON.stringify(over));
    }

    // Griefing: knowing the public mint, an attacker signs with their own
    // key but names the holder's wallet — refused before any state change.
    const grief = attacker.sign(baseReq({ action: "release" }));
    const forged = { ...grief, wallet: holder.wallet };
    assert.equal((await store.apply(forged, NOW)).code, "invalid");
    assert.equal(store.peek(MINT, "2026-12")?.kind, "reserved");

    // Replaying the reserve after its signed expiry is refused.
    assert.equal((await store.apply(signed, NOW + RESERVATION_TTL_MS + 120_000)).code, "invalid");
  });

  it("reserve → commit uses the month; release after commit cannot un-use it", async () => {
    const holder = makeSigner();
    const store = new MemoryAllowanceStore();
    assert.equal((await store.apply(holder.sign(baseReq()), NOW)).waiveFee, true);
    const commit = holder.sign(baseReq({ action: "commit" }));
    assert.equal((await store.apply(commit, NOW + 60_000)).code, "committed");
    assert.equal((await store.apply(commit, NOW + 61_000)).code, "already_committed_same");
    const again = holder.sign(baseReq({ reservationId: "reservation-0002", holderVerifiedAtMs: NOW + 62_000 }));
    const refused = await store.apply(again, NOW + 62_000);
    assert.equal(refused.code, "used");
    assert.equal(refused.waiveFee, false);
    assert.equal(refused.blockReclaim, false); // normal fee, reclaim proceeds
    const release = holder.sign(baseReq({ action: "release", holderVerifiedAtMs: NOW + 63_000 }));
    assert.equal((await store.apply(release, NOW + 63_000)).code, "already_committed_same");
  });

  it("release frees the slot for a fresh reservation in the same month", async () => {
    const holder = makeSigner();
    const store = new MemoryAllowanceStore();
    await store.apply(holder.sign(baseReq()), NOW);
    const release = holder.sign(baseReq({ action: "release" }));
    assert.equal((await store.apply(release, NOW + 1000)).code, "released");
    const fresh = holder.sign(baseReq({ reservationId: "reservation-0002", holderVerifiedAtMs: NOW + 2000 }));
    assert.equal((await store.apply(fresh, NOW + 2000)).code, "reserved");
  });

  it("race: 50 concurrent reserves for one mint, exactly one waiver", async () => {
    const store = new MemoryAllowanceStore();
    const racers = Array.from({ length: 50 }, (_, i) => {
      const signer = makeSigner();
      return signer.sign(baseReq({ reservationId: `reservation-${String(i).padStart(4, "0")}` }));
    });
    const decisions = await Promise.all(racers.map((req) => store.apply(req, NOW)));
    assert.equal(decisions.filter((d) => d.waiveFee).length, 1);
    assert.equal(decisions.filter((d) => d.code === "active_other").length, 49);
    assert.ok(decisions.every((d) => d.blockReclaim === false));
  });
});

/**
 * Fake Redis eval honouring the Lua contract: one key, the transition
 * applied atomically (synchronously) after an async hop, {code, state}
 * returned. Proves the store layer under concurrency; real Upstash
 * execution of ALLOWANCE_LUA stays unproven until the wiring PR.
 */
function fakeRedis() {
  const states = new Map<string, AllowanceState>();
  const calls: { keys: string[]; args: (string | number)[] }[] = [];
  return {
    calls,
    states,
    async eval(_script: string, keys: string[], args: (string | number)[]) {
      calls.push({ keys, args });
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 3));
      const [action, reservationId, wallet, nowMs, expiresAtMs, feeLamports, accounts, txSignature] = args;
      const t = allowanceTransition(
        states.get(keys[0]!) ?? null,
        {
          action: action as AllowanceRequest["action"],
          reservationId: String(reservationId),
          wallet: String(wallet),
          expiresAtMs: Number(expiresAtMs),
          feeLamports: Number(feeLamports),
          accounts: Number(accounts),
          txSignature: String(txSignature) || undefined,
        },
        Number(nowMs),
      );
      if (t.next) states.set(keys[0]!, t.next);
      else states.delete(keys[0]!);
      return [t.code, t.next ? serializeAllowanceState(t.next) : ""];
    },
  };
}

describe("Redis allowance store", () => {
  it("one eval on the mint+month key; race still yields exactly one waiver", async () => {
    const redis = fakeRedis();
    const store = new RedisAllowanceStore(redis);
    const racers = Array.from({ length: 50 }, (_, i) => {
      const signer = makeSigner();
      return signer.sign(baseReq({ reservationId: `reservation-${String(i).padStart(4, "0")}` }));
    });
    const decisions = await Promise.all(racers.map((req) => store.apply(req, NOW)));
    assert.equal(decisions.filter((d) => d.waiveFee).length, 1);
    assert.equal(redis.calls.length, 50);
    assert.ok(redis.calls.every((c) => c.keys.length === 1 && c.keys[0] === `sp:allow:v1:${MINT}:2026-12`));
  });

  it("bad signature never reaches Redis; errors and garbage fail to normal fee", async () => {
    const holder = makeSigner();
    const signed = holder.sign(baseReq());
    const redis = fakeRedis();
    const store = new RedisAllowanceStore(redis);
    assert.equal((await store.apply({ ...signed, feeLamports: 1 }, NOW)).code, "invalid");
    assert.equal(redis.calls.length, 0);

    const throwing = new RedisAllowanceStore({
      eval: async () => {
        throw new Error("redis down");
      },
    });
    const down = await throwing.apply(signed, NOW);
    assert.deepEqual([down.code, down.waiveFee, down.blockReclaim], ["unavailable", false, false]);

    const garbage = new RedisAllowanceStore({ eval: async () => ["reserved", "not-a-state"] });
    assert.equal((await garbage.apply(signed, NOW)).code, "unavailable");

    const lying = new RedisAllowanceStore({
      eval: async () => [
        "reserved",
        serializeAllowanceState({
          kind: "reserved",
          reservationId: "reservation-9999",
          wallet: signed.wallet,
          expiresAtMs: NOW + RESERVATION_TTL_MS,
          feeLamports: 120_000,
          accounts: 3,
        }),
      ],
    });
    assert.equal((await lying.apply(signed, NOW)).waiveFee, false);

    const hanging = new RedisAllowanceStore({ eval: () => new Promise(() => {}) }, 20);
    assert.equal((await hanging.apply(signed, NOW)).code, "unavailable");
  });

  it("Lua script is single-key atomic and mirrors every transition code", () => {
    assert.match(ALLOWANCE_LUA, /redis\.call\("GET", KEYS\[1\]\)/);
    assert.match(ALLOWANCE_LUA, /redis\.call\("SET", KEYS\[1\], next, "PX", ttl\)/);
    assert.match(ALLOWANCE_LUA, /redis\.call\("DEL", KEYS\[1\]\)/);
    assert.doesNotMatch(ALLOWANCE_LUA, /KEYS\[2\]/);
    for (const code of [
      "reserved",
      "already_reserved_same",
      "reserved_replaced_expired",
      "committed",
      "already_committed_same",
      "released",
      "active_other",
      "used",
      "mismatch",
      "not_found",
      "unavailable",
    ]) {
      assert.ok(ALLOWANCE_LUA.includes(`"${code}"`), code);
    }
    // Stored state the script writes parses back through the pure parser.
    const stored = parseAllowanceState(`r|reservation-0001|${MINT}|${NOW + RESERVATION_TTL_MS}|120000|3`);
    assert.equal(stored?.kind, "reserved");
  });
});

describe("gate", () => {
  it("flag off is gated_off; production without Redis is unavailable, never memory", async () => {
    const holder = makeSigner();
    const signed = holder.sign(baseReq());
    const off = createAllowanceStore({});
    assert.equal(off.backend, "unavailable");
    const d = await off.apply(signed, NOW);
    assert.deepEqual([d.code, d.waiveFee, d.blockReclaim], ["gated_off", false, false]);

    const prod = createAllowanceStore({ SOLOMON_PASS_ALLOWANCE_LEDGER: "1", VERCEL_ENV: "production" });
    assert.equal(prod.backend, "unavailable");
    assert.equal((await prod.apply(signed, NOW)).code, "unavailable");

    const dev = createAllowanceStore({ SOLOMON_PASS_ALLOWANCE_LEDGER: "1" });
    assert.equal(dev.backend, "memory");

    const explicit = new UnavailableAllowanceStore();
    assert.equal((await explicit.apply(signed, NOW)).blockReclaim, false);
  });
});
