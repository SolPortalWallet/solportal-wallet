// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import {
  handleDevnetFaucet, faucetAttemptOps, FAUCET_COOLDOWN_MS, FAUCET_DAY_MS,
  FAUCET_GLOBAL_ATTEMPTS_PER_DAY, FAUCET_GLOBAL_ATTEMPTS_PER_HOUR,
  FAUCET_HELIUS_CALLS, FAUCET_IP_ATTEMPTS_PER_HOUR, FAUCET_RESERVATION_MS,
} from "./devnet-faucet.ts";
import { getRateStore } from "@/lib/rate-store";

// A throwaway devnet keypair so faucetKey() accepts it; send() is always
// stubbed, nothing broadcasts and no RPC is called.
process.env.DEVNET_FAUCET_SECRET = JSON.stringify([...Keypair.generate().secretKey]);

const T = 1_700_000_000_000;
const addr = () => Keypair.generate().publicKey.toBase58();
const req = (address: string, ip = "203.0.113.8") =>
  new Request("https://app.solportalwallet.com/api/devnet-faucet", {
    method: "POST",
    headers: { "content-type": "application/json", "x-vercel-forwarded-for": ip, "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ address }),
  });
const err = async (r: Response) => ((await r.json()) as { error?: string }).error;

describe("devnet faucet quota", () => {
  beforeEach(() => {
    getRateStore().reset("faucet:");
    getRateStore().reset("upstream:");
  });

  it("parallel requests cannot race a drip: one reservation wins, one send", async () => {
    let sends = 0;
    const deps = {
      now: () => T,
      helius: false,
      // Hold the send open so every rival really is in flight at once.
      send: async () => { sends++; await new Promise((r) => setTimeout(r, 20)); return "sig"; },
    };
    const a = addr();
    const same = await Promise.all(Array.from({ length: 10 }, () => handleDevnetFaucet(req(a), deps)));
    assert.equal(same.filter((r) => r.status === 200).length, 1);
    assert.equal(same.filter((r) => r.status === 429).length, 9);
    assert.equal(sends, 1);

    // Different IPs, one address: the address reservation holds.
    getRateStore().reset("faucet:");
    const b = addr();
    const byAddr = await Promise.all(Array.from({ length: 6 }, (_, i) => handleDevnetFaucet(req(b, `198.51.100.${i + 1}`), deps)));
    assert.equal(byAddr.filter((r) => r.status === 200).length, 1);
    assert.equal(sends, 2);

    // One IP, fresh addresses: the IP reservation holds.
    getRateStore().reset("faucet:");
    const byIp = await Promise.all(Array.from({ length: 6 }, () => handleDevnetFaucet(req(addr(), "192.0.2.7"), deps)));
    assert.equal(byIp.filter((r) => r.status === 200).length, 1);
    assert.equal(sends, 3);
  });

  it("a failed send holds only the 2-minute reservation, never the hour cooldown", async () => {
    let sends = 0;
    let fail = true;
    const at = (now: number) => ({
      now: () => now, helius: false,
      send: async () => { sends++; if (fail) throw new Error("rpc down"); return "sig"; },
    });
    const a = addr();
    assert.equal((await handleDevnetFaucet(req(a), at(T))).status, 502);
    const held = await handleDevnetFaucet(req(a), at(T + 60_000));
    assert.equal(held.status, 429);
    assert.equal(await err(held), "in-progress");
    assert.ok(Number(held.headers.get("retry-after")) >= 1);
    assert.equal(sends, 1, "the reservation denies before any RPC");
    fail = false;
    assert.equal((await handleDevnetFaucet(req(a), at(T + FAUCET_RESERVATION_MS + 1))).status, 200);
    assert.equal(sends, 2);
  });

  it("success starts the hour cooldown for IP and address, then frees both", async () => {
    let sends = 0;
    const at = (now: number) => ({ now: () => now, helius: false, send: async () => { sends++; return "sig"; } });
    const a = addr();
    assert.equal((await handleDevnetFaucet(req(a), at(T))).status, 200);
    const later = T + FAUCET_RESERVATION_MS + 1;
    assert.equal(await err(await handleDevnetFaucet(req(addr()), at(later))), "cooldown", "same IP, fresh address");
    assert.equal(await err(await handleDevnetFaucet(req(a, "198.51.100.4"), at(later))), "cooldown", "same address, fresh IP");
    assert.equal(sends, 1);
    assert.equal((await handleDevnetFaucet(req(a), at(T + FAUCET_COOLDOWN_MS + 1))).status, 200);
    assert.equal(sends, 2);
  });

  it("per-IP attempts cap failed sends before any RPC", async () => {
    let sends = 0;
    const at = (now: number) => ({
      now: () => now, helius: false,
      send: async () => { sends++; throw new Error("rpc down"); },
    });
    for (let i = 0; i < FAUCET_IP_ATTEMPTS_PER_HOUR; i++)
      assert.equal((await handleDevnetFaucet(req(addr()), at(T + i * (FAUCET_RESERVATION_MS + 1)))).status, 502, `attempt ${i}`);
    const denied = await handleDevnetFaucet(req(addr()), at(T + FAUCET_IP_ATTEMPTS_PER_HOUR * (FAUCET_RESERVATION_MS + 1)));
    assert.equal(denied.status, 429);
    assert.equal(await err(denied), "rate-limited");
    assert.equal(sends, FAUCET_IP_ATTEMPTS_PER_HOUR);
  });

  it("spent global hour or day denies a fresh caller and charges nothing", async () => {
    let sends = 0;
    const deps = { now: () => T, helius: false, send: async () => { sends++; return "sig"; } };
    const cases: Array<[string, number, number]> = [
      ["faucet:attempt:global:hour", FAUCET_GLOBAL_ATTEMPTS_PER_HOUR, FAUCET_COOLDOWN_MS],
      ["faucet:attempt:global:day", FAUCET_GLOBAL_ATTEMPTS_PER_DAY, FAUCET_DAY_MS],
    ];
    for (const [key, limit, windowMs] of cases) {
      getRateStore().reset("faucet:");
      assert.equal((await getRateStore().consume(T, [{ key, limit, windowMs, n: limit }])).ok, true, key);
      const denied = await handleDevnetFaucet(req(addr(), "192.0.2.9"), deps);
      assert.equal(denied.status, 429, key);
      assert.equal(await err(denied), "rate-limited", key);
      const peek = await getRateStore().peek(T, [{ key: "faucet:attempt:ip:192.0.2.9", limit: FAUCET_IP_ATTEMPTS_PER_HOUR, windowMs: FAUCET_COOLDOWN_MS }]);
      assert.equal(peek.remaining, FAUCET_IP_ATTEMPTS_PER_HOUR - 1, `${key} denial must not charge the caller`);
    }
    assert.equal(sends, 0);
  });

  it("Helius attempts spend the shared budget for the 3 named calls; public RPC spends none", async () => {
    const ops = faucetAttemptOps("203.0.113.8", addr(), true);
    const upstream = ops.filter((o) => o.key.startsWith("upstream:"));
    assert.equal(upstream.length, 3, "minute + hour + day");
    assert.ok(upstream.every((o) => o.n === FAUCET_HELIUS_CALLS));
    assert.equal(faucetAttemptOps("203.0.113.8", addr(), false).some((o) => o.key.startsWith("upstream:")), false);

    let sends = 0;
    const deps = { now: () => T, helius: true, send: async () => { sends++; return "sig"; } };
    assert.equal((await handleDevnetFaucet(req(addr()), deps)).status, 200);
    const minute = upstream.find((o) => o.key === "upstream:helius")!;
    const peek = await getRateStore().peek(T, [{ key: minute.key, limit: minute.limit, windowMs: minute.windowMs }]);
    assert.equal(peek.remaining, minute.limit - FAUCET_HELIUS_CALLS - 1, "3 calls spent, peek asks for 1 more");

    // A spent shared Helius budget denies the faucet before any RPC.
    getRateStore().reset("faucet:");
    getRateStore().reset("upstream:");
    await getRateStore().consume(T, [{ key: minute.key, limit: minute.limit, windowMs: minute.windowMs, n: minute.limit }]);
    const denied = await handleDevnetFaucet(req(addr(), "192.0.2.11"), deps);
    assert.equal(denied.status, 429);
    assert.equal(await err(denied), "rate-limited");
    assert.equal(sends, 1);
  });

  it("faucet-empty still charges the attempt; malformed and oversize charge nothing", async () => {
    let sends = 0;
    const empty = {
      now: () => T, helius: false,
      send: async () => { sends++; const e = new Error("faucet-empty"); e.name = "FaucetEmpty"; throw e; },
    };
    const a = addr();
    assert.equal((await handleDevnetFaucet(req(a), empty)).status, 503);
    assert.equal(await err(await handleDevnetFaucet(req(a), empty)), "in-progress");
    assert.equal(sends, 1);

    getRateStore().reset("faucet:");
    const bad = (body: string) => new Request("https://app.solportalwallet.com/api/devnet-faucet", {
      method: "POST", headers: { "x-vercel-forwarded-for": "192.0.2.13", "sec-fetch-site": "same-origin" }, body,
    });
    assert.equal((await handleDevnetFaucet(bad("{no"), empty)).status, 400);
    assert.equal((await handleDevnetFaucet(bad("x".repeat(2048)), empty)).status, 413);
    const peek = await getRateStore().peek(T, [{ key: "faucet:attempt:global:hour", limit: FAUCET_GLOBAL_ATTEMPTS_PER_HOUR, windowMs: FAUCET_COOLDOWN_MS }]);
    assert.equal(peek.remaining, FAUCET_GLOBAL_ATTEMPTS_PER_HOUR - 1, "no RPC, no charge");
    assert.equal(sends, 1);
  });
});
