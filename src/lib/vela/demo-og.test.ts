// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Demo OG guards: approved Solomon card, exact ?demo=1 only, generic root untouched. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DEMO_OG_DESCRIPTION,
  DEMO_OG_IMAGE,
  DEMO_OG_TITLE,
  DEMO_OG_URL,
  demoShareMeta,
  isDemoShareSearch,
} from "./demo-og.ts";
import { renderDemoOg } from "./demo-og.server.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const route = read("../../routes/index.tsx");
const ogRoute = read("../../routes/api/demo_.og.ts");
const og = read("./demo-og.server.ts");

// Joe-approved card, 2026-12-22 07:17 EST. Any art change is a new still,
// a new approval and a version bump — this hash must change with it.
const APPROVED_SHA256 = "3f489340c2a87add4270cc7200e32b20050216d55031b7f9f49035349f0ec1d0";
const APPROVED_BYTES = 230_875;

test("demo card only for the exact demo link, as the router parsed it", () => {
  assert.equal(isDemoShareSearch({ demo: 1 }), true);
  assert.equal(isDemoShareSearch({ demo: 1, ref: "abc" }), true, "other params do not block it");
  assert.equal(isDemoShareSearch({ demo: 1, network: "mainnet" }), true);
  for (const search of [
    {},
    { demo: 0 },
    { demo: 2 },
    { demo: "1" },
    { demo: "01" },
    { demo: "yes" },
    { demo: true },
    { demo: [1, 1] },
    { demo: [1, 0] },
    { demo: null },
    { demo: undefined },
    { DEMO: 1 },
    { practice: 1 },
    { ref: "abc" },
  ]) {
    assert.equal(isDemoShareSearch(search), false, JSON.stringify(search));
  }
});

test("demo share meta is the versioned Solomon OG, complete for X", () => {
  assert.equal(DEMO_OG_IMAGE, "https://app.solportalwallet.com/api/demo/og?v=2");
  assert.equal(DEMO_OG_URL, "https://app.solportalwallet.com/?demo=1&v=2");
  const meta = demoShareMeta();
  const byKey = new Map(
    meta.map((m) => [("property" in m ? m.property : m.name) as string, m.content]),
  );
  assert.equal(byKey.get("share-card"), "route", "injector keeps this card, no generic fallback");
  assert.equal(byKey.get("og:type"), "website");
  assert.equal(byKey.get("og:site_name"), "SolPortal");
  assert.equal(byKey.get("og:title"), DEMO_OG_TITLE);
  assert.equal(byKey.get("og:description"), DEMO_OG_DESCRIPTION);
  assert.equal(byKey.get("og:url"), "https://app.solportalwallet.com/?demo=1&v=2");
  assert.equal(byKey.get("og:url"), DEMO_OG_URL);
  assert.equal(byKey.get("og:image"), DEMO_OG_IMAGE);
  assert.equal(byKey.get("og:image:secure_url"), DEMO_OG_IMAGE);
  assert.equal(byKey.get("og:image:type"), "image/jpeg");
  assert.match(byKey.get("og:image:alt") ?? "", /Solomon/);
  assert.match(byKey.get("og:image:alt") ?? "", /no real money/i);
  assert.equal(byKey.get("og:image:width"), "1200");
  assert.equal(byKey.get("og:image:height"), "630");
  assert.equal(byKey.get("twitter:card"), "summary_large_image");
  assert.equal(byKey.get("twitter:title"), DEMO_OG_TITLE);
  assert.equal(byKey.get("twitter:description"), DEMO_OG_DESCRIPTION);
  assert.equal(byKey.get("twitter:image"), DEMO_OG_IMAGE);
  assert.equal(byKey.get("twitter:image:alt"), byKey.get("og:image:alt"));
  assert.ok(!JSON.stringify(meta).includes("/og.jpg"), "generic flame-shield card must not return");
  assert.ok(
    DEMO_OG_TITLE.length >= 50 && DEMO_OG_TITLE.length <= 60,
    `title ${DEMO_OG_TITLE.length} chars`,
  );
  assert.ok(
    DEMO_OG_DESCRIPTION.length >= 140 && DEMO_OG_DESCRIPTION.length <= 155,
    `description ${DEMO_OG_DESCRIPTION.length} chars`,
  );
  assert.match(DEMO_OG_DESCRIPTION, /practice money/i);
  assert.match(DEMO_OG_DESCRIPTION, /no recovery phrase/i);
});

test("root route switches head only for demo; non-demo root keeps generic card", () => {
  assert.match(route, /isDemoShareSearch/);
  assert.match(route, /demoShareMeta\(\)/);
  assert.match(route, /loaderDeps/);
  // Search params pass through exactly as parsed: ref/install/other params
  // riding the root URL are never stripped or re-serialised by this route.
  assert.match(route, /validateSearch: \(search: Record<string, unknown>\) => search/);
  // Demo canonical aligns with og:url (DEMO_OG_URL, ?demo=1&v=2) so X sees
  // one fresh object, not the root generic card it cached for plain
  // ?demo=1; the non-demo canonical stays the root, unchanged.
  assert.match(route, /rel: "canonical", href: demo \? DEMO_OG_URL : `\$\{SITE\}\/`/);
  assert.match(route, /DEMO_OG_URL,/);
  // The generic card is the injector's job for non-demo visits: this route
  // must not hard-code /og.jpg or a share-card opt-out outside the demo meta.
  assert.ok(!route.includes("/og.jpg"), "generic card stays with the platform injector");
  assert.ok(!route.includes("share-card"), "share-card opt-out lives only in demoShareMeta");
});

test("og endpoint is generic: request never read, no personalisation", () => {
  assert.match(ogRoute, /handleDemoOg/);
  assert.ok(
    !/request|searchParams|address|cookie|headers/.test(
      ogRoute.replace(/The request is never read.*/, ""),
    ),
    "no request input",
  );
  assert.match(og, /DEMO_OG_DATA_URL/);
  assert.match(og, /image\/jpeg/);
  assert.ok(
    !/renderCardPng|satori|Resvg|xray-og/.test(og.replace(/satori\/Resvg/, "")),
    "no PNG re-render of the approved JPEG",
  );
  assert.match(og, /max-age=31536000.*immutable/);
});

test("endpoint serves the exact approved JPEG bytes", async () => {
  const res = await renderDemoOg();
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
