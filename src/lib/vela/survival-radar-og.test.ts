// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Survival Radar OG guards: approved Solomon card, generic, metadata only. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderSurvivalRadarOg } from "./survival-radar-og.server.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const route = read("../../routes/survival-radar.tsx");
const ogRoute = read("../../routes/api/survival-radar_.og.ts");
const og = read("./survival-radar-og.server.ts");

// Joe-approved card, 2026-12-22 06:17 EST. Any art change is a new still,
// a new approval and a version bump — this hash must change with it.
const APPROVED_SHA256 = "cb21f5ab71fc7a293ceaaf22f1f16f6ee62f86068765beda2428d76eb33910b9";
const APPROVED_BYTES = 223_669;

test("survival-radar share card is the versioned Solomon OG, not generic flame shield", () => {
  assert.match(route, /\/api\/survival-radar\/og\?v=1/);
  assert.ok(!route.includes("/og.jpg"), "generic flame-shield card must not return");
  assert.match(route, /og:image:secure_url/);
  assert.match(route, /og:image:type", content: "image\/jpeg"/);
  assert.match(route, /og:image:alt", content: OG_ALT/);
  assert.match(route, /og:image:width", content: "1200"/);
  assert.match(route, /og:image:height", content: "630"/);
  assert.match(route, /twitter:card", content: "summary_large_image"/);
  assert.match(route, /twitter:image", content: OG_IMAGE/);
  assert.match(route, /twitter:image:alt", content: OG_ALT/);
  assert.match(route, /Solomon/);
  assert.match(route, /share-card/);
  const description = route.match(/const DESCRIPTION =\s*"([^"]+)"/)?.[1] ?? "";
  assert.ok(
    description.length >= 140 && description.length <= 155,
    `description ${description.length} chars`,
  );
  assert.match(description, /CoinGecko/);
});

test("og endpoint is generic: request never read, no personalisation", () => {
  assert.match(ogRoute, /handleSurvivalRadarOg/);
  assert.ok(
    !/request|searchParams|address|cookie|headers/.test(
      ogRoute.replace(/The request is never read.*/, ""),
    ),
    "no request input",
  );
  assert.match(og, /SURVIVAL_RADAR_OG_DATA_URL/);
  assert.match(og, /image\/jpeg/);
  assert.ok(
    !/renderCardPng|satori|Resvg|xray-og/.test(og.replace(/satori\/Resvg/, "")),
    "no PNG re-render of the approved JPEG",
  );
  assert.match(og, /max-age=31536000.*immutable/);
});

test("endpoint serves the exact approved JPEG bytes", async () => {
  const res = await renderSurvivalRadarOg();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match(res.headers.get("cache-control") ?? "", /immutable/);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.equal(bytes.byteLength, APPROVED_BYTES);
  assert.equal(res.headers.get("content-length"), String(APPROVED_BYTES));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), APPROVED_SHA256);
  // JPEG SOI marker, not a repainted PNG.
  assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
});
