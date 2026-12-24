// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Banner v3 odds guards (Joe-approved banner 1 "Solomon Guardian" +
 * full odds panel, 2026-12-23 21:00 EST): prize renders per-drop from
 * the public envelope, weighted copy only on weighted drops, legacy
 * drops keep truthful 30-50 copy, unknown drops invent no prize, and
 * no secret/count/winner/handle rides the card or its URL. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  GIVEAWAY_MAINNET_OG_PATH,
  giveawayMainnetOgPath,
} from "./giveaway-mainnet.ts";
import {
  giveawayOgCardElement,
  renderGiveawayMainnetOg,
} from "./giveaway-mainnet-og.server.ts";
import {
  MemoryGiveawayStore,
  getGiveawayOgCard,
} from "./giveaway-mainnet.server.ts";
import { GIVEAWAY_HELD_OUTCOME } from "./giveaway-mainnet.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const ogServer = read("./giveaway-mainnet-og.server.ts");
const ogRoute = read("../../routes/api/giveaway_.og.ts");
const route = read("../../routes/giveaway.$id.tsx");

const cardText = (card: Parameters<typeof giveawayOgCardElement>[0]) =>
  JSON.stringify(giveawayOgCardElement(card));

test("OG path cache-busted to v=4; per-drop path carries only the public id", () => {
  assert.equal(GIVEAWAY_MAINNET_OG_PATH, "/api/giveaway/og?v=4");
  const id = "N7vsVH-O0ql0H9GXL7FfglTfsg7ih5g5";
  assert.equal(id.length, 32);
  assert.equal(giveawayMainnetOgPath(id), `/api/giveaway/og?v=4&id=${id}`);
  // Junk ids never ride the URL; generic path instead.
  assert.equal(giveawayMainnetOgPath("x"), "/api/giveaway/og?v=4");
  assert.equal(giveawayMainnetOgPath("../../etc"), "/api/giveaway/og?v=4");
  assert.equal(giveawayMainnetOgPath(null), "/api/giveaway/og?v=4");
  assert.equal(giveawayMainnetOgPath(undefined), "/api/giveaway/og?v=4");
});

test("weighted card: approved banner 1 copy, exact odds, prize per-drop", () => {
  const small = cardText({ prizeLamports: 1_000_000, rulesVersion: 2 });
  assert.match(small, /0\.001 SOL/);
  assert.match(small, /SEALED IN THIS LINK/);
  assert.match(small, /50 entries · Free entry · Fee 0/);
  assert.match(small, /Winner gets the full prize · odds rise as it fills/);
  assert.match(small, /SEALED-SPOT ODDS · ENTRY 1 CAN WIN/);
  for (const pct of ["1%", "5%", "7%", "10%", "15%", "27%", "35%"]) {
    assert.ok(small.includes(`"${pct}"`), `odds ${pct} on card`);
  }
  for (const range of ["1–10", "11–15", "16–20", "21–25", "26–30", "31–40", "41–50"]) {
    assert.ok(small.includes(range), `range ${range} on card`);
  }
  // A different prize renders that prize — never hardcoded 0.001.
  const big = cardText({ prizeLamports: 100_000_000, rulesVersion: 2 });
  assert.match(big, /0\.1 SOL/);
  assert.doesNotMatch(big, /0\.001/);
  const mid = cardText({ prizeLamports: 25_000_000, rulesVersion: 2 });
  assert.match(mid, /0\.025 SOL/);
});

test("legacy card: truthful 30-50 copy, never weighted odds or entry-1-can-win", () => {
  const legacy = cardText({ prizeLamports: 1_000_000, rulesVersion: 1 });
  assert.match(legacy, /0\.001 SOL/);
  assert.match(legacy, /SEALED IN THIS LINK/);
  assert.match(legacy, /30–50/);
  assert.match(legacy, /Entries 1–29 cannot win/);
  assert.doesNotMatch(legacy, /ENTRY 1 CAN WIN|Entry 1 can win/);
  assert.doesNotMatch(legacy, /35%|SEALED-SPOT ODDS/);
});

test("generic card invents no prize and makes no version claim", () => {
  const generic = cardText(null);
  assert.doesNotMatch(generic, /\d(\.\d+)? SOL/);
  assert.doesNotMatch(generic, /ENTRY 1 CAN WIN|30–50|cannot win/);
  assert.match(generic, /SEALED IN THIS LINK/);
  assert.match(generic, /Free entry · Fee 0/);
});

test("card + route carry no secret, count, winner, or handle", () => {
  assert.doesNotMatch(ogServer, /winningEntry|salt|commitment|winnerCookie|claimToken|handle|count/i);
  assert.doesNotMatch(ogRoute, /searchParams\.get\("prize"\)|searchParams\.get\("rules"\)/);
  // Entry route: per-drop og:image, generic canonical/og:url (no id).
  assert.match(route, /giveawayMainnetOgPath\(params\.id\)/);
  assert.doesNotMatch(route, /og:url[^}]*\$\{params\.id\}|canonical[^}]*\$\{params\.id\}/);
  // Version-true description/alt from loader snapshot.
  assert.match(route, /loaderData/);
  assert.match(route, /version === GIVEAWAY_RULES_VERSION_WEIGHTED/);
  assert.match(route, /GIVEAWAY_MAINNET_DESCRIPTION_LEGACY/);
});

test("rendered card is a 1200x630 PNG", async () => {
  const res = await renderGiveawayMainnetOg({ prizeLamports: 1_000_000, rulesVersion: 2 });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "png magic");
  assert.equal(bytes.readUInt32BE(16), 1200, "IHDR width");
  assert.equal(bytes.readUInt32BE(20), 630, "IHDR height");
});

test("OG lookup returns only public prize + version; unknown/invalid -> null", async () => {
  const master = Buffer.alloc(32, 7).toString("base64url");
  const env = {
    GIVEAWAY_CUSTODY_ENABLED: "1",
    GIVEAWAY_CUSTODY_MASTER_KEY: master,
    GIVEAWAY_UNCLAIMED_OUTCOME: GIVEAWAY_HELD_OUTCOME,
    DROP_TEST_TURNSTILE_SITE_KEY: "site",
    DROP_TEST_TURNSTILE_SECRET_KEY: "secret",
    VERCEL_ENV: "production",
  };
  const store = new MemoryGiveawayStore();
  const id = "A".repeat(32);
  await store.create({
    id,
    state: "open",
    sender: "sender",
    envelope: "envelope",
    prizeLamports: 25_000_000,
    count: 7,
    winningEntry: 44,
    salt: "salt",
    ipSalt: "ipsalt",
    commitment: "commitment",
    rulesHash: "hash",
    rulesVersion: 2,
    createdAt: 1,
    intentExpiresAt: 2,
    entryExpiresAt: 1_000_000,
    claimDeadline: null,
    fundingSig: null,
    pendingFundingSig: null,
    payoutSig: null,
    payoutAddress: null,
    payoutLamports: null,
    payoutLastValidBlockHeight: null,
    winnerCookieHash: null,
    claimTokenHash: null,
    claimRotations: 0,
    envelopeCipher: "{}",
  } as never);
  const deps = { env, store, now: 10 };
  assert.deepEqual(await getGiveawayOgCard(id, deps as never, "app.solportalwallet.com"), {
    prizeLamports: 25_000_000,
    rulesVersion: 2,
  });
  assert.equal(await getGiveawayOgCard("B".repeat(32), deps as never, "app.solportalwallet.com"), null);
  assert.equal(await getGiveawayOgCard("junk", deps as never, "app.solportalwallet.com"), null);
  assert.equal(await getGiveawayOgCard(id, { env: {}, store } as never, "app.solportalwallet.com"), null);
  // Not open (unfunded/claimed) or past entry expiry: no live-prize card.
  const claimed = await store.get(id);
  await store.create({ ...claimed, id: "C".repeat(32), state: "claimed" } as never);
  assert.equal(await getGiveawayOgCard("C".repeat(32), deps as never, "app.solportalwallet.com"), null);
  await store.create({ ...claimed, id: "D".repeat(32), state: "awaiting-funding" } as never);
  assert.equal(await getGiveawayOgCard("D".repeat(32), deps as never, "app.solportalwallet.com"), null);
  assert.equal(
    await getGiveawayOgCard(id, { ...deps, now: 2_000_000 } as never, "app.solportalwallet.com"),
    null,
  );
});

test("per-drop card short-caches; generic immutable; renders memoized", async () => {
  const perDrop = await renderGiveawayMainnetOg(
    { prizeLamports: 1_000_000, rulesVersion: 2 },
    { perDrop: true },
  );
  assert.match(perDrop.headers.get("cache-control") ?? "", /s-maxage=120/);
  assert.doesNotMatch(perDrop.headers.get("cache-control") ?? "", /immutable/);
  const generic = await renderGiveawayMainnetOg(null);
  assert.match(generic.headers.get("cache-control") ?? "", /immutable/);
  // Memo: identical card renders byte-identical without a fresh render.
  const again = await renderGiveawayMainnetOg({ prizeLamports: 1_000_000, rulesVersion: 2 });
  assert.deepEqual(
    Buffer.from(await again.arrayBuffer()),
    Buffer.from(await perDrop.arrayBuffer()),
  );
  // Route passes perDrop for any id so a pre-open fetch cannot poison.
  assert.match(ogRoute, /perDrop: Boolean\(id\)/);
  // Head copy gated on live state, not version alone.
  assert.match(route, /snapshot\?\.state === "open" && !loaderData\?\.paused/);
});

test("paused kill switch and NaN expiry fail closed to generic", async () => {
  const master = Buffer.alloc(32, 7).toString("base64url");
  const baseEnv = {
    GIVEAWAY_CUSTODY_ENABLED: "1",
    GIVEAWAY_CUSTODY_MASTER_KEY: master,
    GIVEAWAY_UNCLAIMED_OUTCOME: GIVEAWAY_HELD_OUTCOME,
    DROP_TEST_TURNSTILE_SITE_KEY: "site",
    DROP_TEST_TURNSTILE_SECRET_KEY: "secret",
    VERCEL_ENV: "production",
  };
  const store = new MemoryGiveawayStore();
  const rec = {
    state: "open", sender: "s", envelope: "e", prizeLamports: 1_000_000,
    count: 0, winningEntry: 44, salt: "salt", ipSalt: "ipsalt",
    commitment: "c", rulesHash: "h", rulesVersion: 2, createdAt: 1,
    intentExpiresAt: 2, entryExpiresAt: 1_000_000, claimDeadline: null,
    fundingSig: null, pendingFundingSig: null, payoutSig: null,
    payoutAddress: null, payoutLamports: null,
    payoutLastValidBlockHeight: null, winnerCookieHash: null,
    claimTokenHash: null, claimRotations: 0, envelopeCipher: "{}",
  };
  await store.create({ ...rec, id: "E".repeat(32) } as never);
  await store.create({ ...rec, id: "F".repeat(32), entryExpiresAt: Number.NaN } as never);
  const paused = { env: { ...baseEnv, GIVEAWAY_KILL_SWITCH: "1" }, store, now: 10 };
  assert.equal(await getGiveawayOgCard("E".repeat(32), paused as never, "app.solportalwallet.com"), null);
  const live = { env: baseEnv, store, now: 10 };
  assert.equal(await getGiveawayOgCard("F".repeat(32), live as never, "app.solportalwallet.com"), null);
});

test("parallel cold renders share one in-flight render", async () => {
  // Fresh prize key never rendered in this process: 5 parallel calls
  // must all resolve to identical bytes via the in-flight memo.
  const card = { prizeLamports: 3_000_000, rulesVersion: 2 as const };
  const results = await Promise.all(
    Array.from({ length: 5 }, () => renderGiveawayMainnetOg(card, { perDrop: true })),
  );
  const bodies = await Promise.all(results.map(async (r) => Buffer.from(await r.arrayBuffer())));
  for (const b of bodies) assert.deepEqual(b, bodies[0]);
  assert.match(ogServer, /ogInFlight/);
  assert.match(ogServer, /Serve stale, refresh once/);
});
