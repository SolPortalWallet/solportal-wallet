// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { MemoryLedger, setLedger } from "./xchain.server.ts";
import { type SwapRecord } from "./xchain.ts";
import {
  NOT_FOUND_ERROR,
  PARTNER_LINK_IP_PER_MIN,
  handlePartnerLinkStats,
  hashPartnerKey,
  parsePartnerKeyMap,
  refForPartnerKey,
} from "./partner-link.server.ts";
import { PARTNER_KEY_HEADER } from "./partner-link.ts";

const ORIGIN = "https://app.solportalwallet.com";
const NOW = Date.UTC(2026, 11, 7, 12);
const DEC = Date.UTC(2026, 11, 3);
const SHAQ_KEY = randomBytes(32).toString("base64url");
const OTHER_KEY = randomBytes(32).toString("base64url");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const env = { XCHAIN_PARTNER_KEYS: JSON.stringify({ [sha(SHAQ_KEY)]: "Shaq", [sha(OTHER_KEY)]: "gameb" }) };

const rec = (id: string, ref: string | null, state: SwapRecord["state"], extra: Partial<SwapRecord> = {}): SwapRecord => ({
  id,
  ref,
  amountSol: 0.5,
  depositUsd: 31,
  feeUsd: 0.2,
  affiliateUsd: 0.01,
  subFeeUsd: 0.09,
  estimatedOut: 38,
  createdAt: DEC,
  state,
  updatedAt: DEC,
  ownerToken: `OWNER_${id}`,
  subAffiliateId: `SUB_${ref}`,
  ...extra,
});

function req(opts: { header?: string; body?: unknown; ip?: string; site?: string | null } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": opts.ip ?? "203.0.113.7" };
  if (opts.site !== null) headers["sec-fetch-site"] = opts.site ?? "same-origin";
  if (opts.header !== undefined) headers[PARTNER_KEY_HEADER] = opts.header;
  return new Request(`${ORIGIN}/api/partner/link-stats`, {
    method: "POST",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}

async function expectNotFound(res: Response) {
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { error: NOT_FOUND_ERROR });
}

describe("partner stats link", () => {
  const warns: unknown[][] = [];
  const origWarn = console.warn;
  beforeEach(async () => {
    warns.length = 0;
    console.warn = (...a: unknown[]) => void warns.push(a);
    setRateStore(new MemoryRateStore());
    const ledger = new MemoryLedger();
    setLedger(ledger);
    for (const r of [rec("TXS1", "shaq", "complete"), rec("TXS2", "shaq", "awaiting_deposit"), rec("TXB1", "gameb", "complete", { depositUsd: 999 })]) await ledger.put(r);
  });
  afterEach(() => {
    console.warn = origWarn;
    setRateStore(null);
    resetRateStoreCache();
    setLedger(null);
  });

  it("hashes keys with sha256 hex and looks up the ref", () => {
    assert.equal(hashPartnerKey("abc"), sha("abc"));
    const map = parsePartnerKeyMap(env.XCHAIN_PARTNER_KEYS);
    assert.equal(map.size, 2);
    assert.equal(refForPartnerKey(SHAQ_KEY, map), "shaq");
    assert.equal(refForPartnerKey(OTHER_KEY, map), "gameb");
  });

  it("rejects wrong, malformed and missing keys", () => {
    const map = parsePartnerKeyMap(env.XCHAIN_PARTNER_KEYS);
    assert.equal(refForPartnerKey(randomBytes(32).toString("base64url"), map), null);
    assert.equal(refForPartnerKey(sha(SHAQ_KEY), map), null, "the hash itself is not a key");
    assert.equal(refForPartnerKey(`${SHAQ_KEY}x`, map), null);
    assert.equal(refForPartnerKey("", map), null);
    assert.equal(refForPartnerKey(undefined, map), null);
    assert.equal(refForPartnerKey({ key: SHAQ_KEY }, map), null);
    assert.equal(refForPartnerKey(SHAQ_KEY, new Map()), null);
  });

  it("parses the env defensively and never logs its value", () => {
    assert.equal(parsePartnerKeyMap(undefined).size, 0);
    assert.equal(parsePartnerKeyMap("  ").size, 0);
    const secretish = `{"${sha(SHAQ_KEY)}":"shaq"`; // truncated JSON
    assert.equal(parsePartnerKeyMap(secretish).size, 0);
    assert.equal(parsePartnerKeyMap(`["${sha(SHAQ_KEY)}"]`).size, 0);
    assert.equal(parsePartnerKeyMap("shaq=abc").size, 0);
    assert.equal(warns.length, 3);
    assert.ok(!JSON.stringify(warns).includes(sha(SHAQ_KEY)), "warning must not include the env value");
  });

  it("validates hashes and ref codes", () => {
    const H = sha(SHAQ_KEY);
    const m = parsePartnerKeyMap(
      JSON.stringify({ [H.toUpperCase()]: " Shaq ", abc: "gamea", [sha("x")]: "bad code!", [sha("y")]: "a", [sha("z")]: 5, ["g".repeat(64)]: "gamec" }),
    );
    assert.deepEqual([...m], [[H, "shaq"]]);
  });

  it("POST returns only the key's own stats, with no-store, from header or body", async () => {
    const res = await handlePartnerLinkStats(req({ header: SHAQ_KEY }), { env, now: NOW });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    const body = await res.json();
    assert.equal(body.stats.ref, "shaq");
    assert.deepEqual(body.stats.thisMonth, { month: "2026-12", swapsStarted: 2, swapsCompleted: 1, volumeUsd: 31, earningsUsd: 0.09, claimFees: { month: "2026-12", claims: 0, solRaw: "0", usdcRaw: "0", bonkRaw: "0", pumpRaw: "0" } });
    const text = JSON.stringify(body);
    for (const leak of ["gameb", "TXS1", "TXB1", "OWNER_", "SUB_", "999", SHAQ_KEY, sha(SHAQ_KEY)]) assert.ok(!text.includes(leak), leak);

    const viaBody = await (await handlePartnerLinkStats(req({ body: { key: OTHER_KEY } }), { env, now: NOW })).json();
    assert.equal(viaBody.stats.ref, "gameb");
  });

  it("every failure is the same 404", async () => {
    await expectNotFound(await handlePartnerLinkStats(req({ header: randomBytes(32).toString("base64url") }), { env, now: NOW }));
    await expectNotFound(await handlePartnerLinkStats(req({}), { env, now: NOW }));
    await expectNotFound(await handlePartnerLinkStats(req({ body: { key: 42 } }), { env, now: NOW }));
    await expectNotFound(await handlePartnerLinkStats(req({ header: SHAQ_KEY }), { env: {}, now: NOW }));
    await expectNotFound(await handlePartnerLinkStats(req({ header: SHAQ_KEY }), { env: { XCHAIN_PARTNER_KEYS: "{bad" }, now: NOW }));
    await expectNotFound(await handlePartnerLinkStats(req({ header: SHAQ_KEY, site: "cross-site" }), { env, now: NOW }));
    await expectNotFound(await handlePartnerLinkStats(req({ header: SHAQ_KEY, site: null }), { env, now: NOW }));
  });

  it(`rate-limits each IP to ${PARTNER_LINK_IP_PER_MIN} per minute, valid key or not`, async () => {
    for (let i = 0; i < PARTNER_LINK_IP_PER_MIN; i++) {
      const r = await handlePartnerLinkStats(req({ header: "wrong-key-wrong-key-wrong-key-wrong-key-00" }), { env, now: NOW });
      assert.equal(r.status, 404);
    }
    const blocked = await handlePartnerLinkStats(req({ header: SHAQ_KEY }), { env, now: NOW });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("cache-control"), "no-store");
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
    const otherIp = await handlePartnerLinkStats(req({ header: SHAQ_KEY, ip: "198.51.100.9" }), { env, now: NOW });
    assert.equal(otherIp.status, 200);
    const later = await handlePartnerLinkStats(req({ header: SHAQ_KEY }), { env, now: NOW + 61_000 });
    assert.equal(later.status, 200);
  });
});
