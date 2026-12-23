// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Banner guards: generic OG (v3 = Joe-approved weighted-odds Option 2
 * still, 2026-12-23 00:49 EST) + sender live screen with Post on X.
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

test("OG path cache-busted to v=3 and route declares jpeg + ticket-chest alt", () => {
  assert.equal(GIVEAWAY_MAINNET_OG_PATH, "/api/giveaway/og?v=3");
  assert.match(route, /og:image:type", content: "image\/jpeg"/);
  assert.match(route, /ticket-in-chest|50 entries\. One sealed spot/);
  assert.doesNotMatch(route, /gold envelope emblem/);
  // Generic canonical/og:url: never the drop id.
  assert.doesNotMatch(route, /og:url[^}]*\$\{id\}|canonical[^}]*\$\{id\}/);
});

test("banner serves approved generic 1200x630 jpeg, no envelope tile, no request input", async () => {
  assert.doesNotMatch(ogServer, /GIVEAWAY_OG_ENVELOPE_DATA_URL|GIVEAWAY_OG_MARK_DATA_URL|Sealed envelope/);
  assert.doesNotMatch(ogServer, /searchParams|params\.id|snapshot|salt|commitment|winningEntry|handle/i);
  const res = await renderGiveawayMainnetOg();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  const bytes = Buffer.from(await res.arrayBuffer());
  const { createHash } = await import("node:crypto");
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    "aa7224ca566a01f9cebf9d40eb48e57ea78113c041e13385da282469f1a687d2",
    "approved Option 2 banner bytes — any art swap needs a new Joe approval + version bump",
  );
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8, "jpeg magic");
  // Walk jpeg segments to SOF0/SOF2 for dimensions.
  let off = 2;
  let dims: [number, number] | null = null;
  while (off + 9 < bytes.length) {
    assert.equal(bytes[off], 0xff);
    const marker = bytes[off + 1];
    const len = bytes.readUInt16BE(off + 2);
    if (marker === 0xc0 || marker === 0xc2) {
      dims = [bytes.readUInt16BE(off + 7), bytes.readUInt16BE(off + 5)];
      break;
    }
    off += 2 + len;
  }
  assert.deepEqual(dims, [1200, 630]);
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
