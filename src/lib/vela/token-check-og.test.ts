// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Token Check OG guards: premium Solomon card, generic, metadata only. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const route = read("../../routes/token-check.tsx");
const ogRoute = read("../../routes/api/token-check_.og.ts");
const og = read("./token-check-og.server.ts");

test("token-check share card is the versioned Solomon OG, not generic flame shield", () => {
  assert.match(route, /\/api\/token-check\/og\?v=1/);
  assert.ok(!route.includes("/og.jpg"), "generic flame-shield card must not return");
  assert.match(route, /og:image:alt/);
  assert.match(route, /Solomon/);
  assert.match(route, /share-card/);
});

test("og endpoint is generic: request never read, no token personalisation", () => {
  assert.match(ogRoute, /handleTokenCheckOg/);
  assert.ok(!/request|searchParams|address/.test(ogRoute.replace(/The request is never read.*/, "")), "no request input");
  assert.match(og, /TOKEN_CHECK_OG_DATA_URL/);
  assert.match(og, /OG_CACHE_SIGNED/);
});
