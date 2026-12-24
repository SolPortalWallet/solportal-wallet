// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Banner guards: per-drop OG (v4 = Joe-approved banner 1 Solomon
 * Guardian + odds, 2026-12-23 21:00 EST; detail guards in
 * giveaway-banner-v3-odds.test.ts) + sender live screen with Post on X.
 * No private data in banner/URL. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GIVEAWAY_MAINNET_OG_PATH } from "./giveaway-mainnet.ts";
import { renderGiveawayMainnetOg } from "./giveaway-mainnet-og.server.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const ogServer = read("./giveaway-mainnet-og.server.ts");
const route = read("../../routes/giveaway.$id.tsx");
const sender = read("../../components/vela/giveaway-mainnet-sender.tsx");

test("OG path cache-busted to v=4 and route declares png + Solomon alt", () => {
  assert.equal(GIVEAWAY_MAINNET_OG_PATH, "/api/giveaway/og?v=4");
  assert.match(route, /og:image:type", content: "image\/png"/);
  assert.match(route, /Solomon guarding a sealed prize chest/);
  assert.doesNotMatch(route, /gold envelope emblem/);
  // Generic canonical/og:url: never the drop id.
  assert.doesNotMatch(route, /og:url[^}]*\$\{params\.id\}|canonical[^}]*\$\{params\.id\}/);
});

test("banner renders approved Guardian card 1200x630 png, no envelope tile, no private input", async () => {
  assert.doesNotMatch(ogServer, /GIVEAWAY_OG_ENVELOPE_DATA_URL|GIVEAWAY_OG_MARK_DATA_URL|Sealed envelope/);
  assert.doesNotMatch(ogServer, /searchParams|params\.id|salt|commitment|winningEntry|handle/i);
  const res = await renderGiveawayMainnetOg({ prizeLamports: 1_000_000, rulesVersion: 2 });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "png magic");
  assert.equal(bytes.readUInt32BE(16), 1200, "IHDR width");
  assert.equal(bytes.readUInt32BE(20), 630, "IHDR height");
});

test("sender live state: headline, entries card, Post on X primary, Copy secondary, Done quiet", () => {
  assert.match(sender, /Your giveaway is live/);
  assert.match(sender, /ENTRIES/);
  assert.match(sender, /\/ 50/);
  assert.match(sender, /Post on X/);
  assert.match(sender, /x\.com\/intent\/post/);
  assert.match(sender, /Opens X with your link ready — you tap Post\./);
  assert.match(sender, /Copy entry link/);
  assert.match(sender, /Done — seal another/);
  assert.match(sender, /more-art\/giveaway\.svg/, "ticket-chest emblem on live screen");
  // Post on X opens composer only: plain anchor, no auto-post call.
  assert.doesNotMatch(sender, /api\.x\.com|twitter\.com\/intent\/tweet.*fetch|postTweet/i);
  // Fee/caps copy untouched.
  assert.match(sender, /fee 0/);
});

test("live chrome binds to server state; stored link validated and display derived", () => {
  assert.match(sender, /dropState === "open"/);
  assert.match(sender, /status\?\.enabled/);
  assert.match(sender, /no longer open for entries/);
  assert.match(sender, /giveaway\.solportalwallet\.com/);
  assert.match(sender, /sealedDisplayUrl/);
  assert.doesNotMatch(sender, />\s*app\.solportalwallet\.com\/giveaway\/…/);
  assert.match(sender, /Number\.isInteger\(parsed\.prizeLamports\)/);
});
