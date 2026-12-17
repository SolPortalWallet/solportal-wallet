// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Claim design guards: presets only fill the field, the preview is generic, age is never expiry. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CLAIM_OG_PATH, claimPresets, claimRowAge, claimTakeBackReminder } from "./claim-design.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const page = read("../../components/vela/claim-links-page.tsx");
const view = read("../../components/vela/claim-view.tsx");
const route = read("../../routes/claim.tsx");
const ogRoute = read("../../routes/api/claim_.og.ts");
const og = read("./claim-og.server.ts");

test("presets are plain field values inside the existing checks", () => {
  assert.deepEqual(claimPresets("USDC").map((p) => p.value), ["5", "10", "25"]);
  assert.deepEqual(claimPresets("SOL").map((p) => p.value), ["0.05", "0.1", "0.25"]);
  assert.match(page, /onClick=\{\(\) => setAmount\(preset\.value\)\}/);
  assert.equal(page.match(/preset\.value/g)?.length, 3, "pressed state twice and the field fill only");
  assert.match(page, /checkClaimAmount\(\{ network, token, amountRaw, solPriceUsd: solPrice, mainnetEnabled: mainnetOn \}\)/);
});

test("first screen pops honestly, by selected network", () => {
  assert.match(page, /data-testid="claim-hero"/);
  assert.match(page, /Send SOL or USDC with a sealed link\./);
  assert.match(page, /"0\.5 SOL beta cap"/);
  assert.match(page, /"Test tokens, no value"/);
  assert.match(page, /<ClaimHero network=\{network\} \/>/);
  assert.match(page, /No links yet/);
  assert.ok(!/devnet-only for now: test tokens/.test(page), "paragraph wall gone");
});

test("row age is a local reminder, never expiry or auto-return", () => {
  const now = Date.UTC(2026, 11, 16, 12);
  assert.equal(claimRowAge(now, now), "made today");
  assert.equal(claimRowAge(now - 86_400_000, now), "made yesterday");
  assert.equal(claimRowAge(now - 3 * 86_400_000, now), "made 3 days ago");
  assert.equal(claimRowAge(now + 86_400_000, now), "made today", "a future clock never makes negative age");
  assert.equal(claimTakeBackReminder(now - 3 * 86_400_000, now, true), "Still waiting — take it back?");
  assert.equal(claimTakeBackReminder(now - 3 * 86_400_000, now, false), null);
  assert.equal(claimTakeBackReminder(now - 86_400_000, now, true), null);
  for (const src of [page, view]) assert.ok(!/expires|auto-return|automatically returned/i.test(src.replace(/no expiry/gi, "")));
});

test("generic dragon preview takes no input and carries nothing personal", () => {
  assert.equal(CLAIM_OG_PATH, "/api/claim/og?v=1");
  assert.match(route, /og:image/);
  assert.match(route, /"1200"/);
  assert.match(route, /noindex/);
  assert.match(route, /no-referrer/);
  assert.match(route, /"share-card", content: "route"/);
  assert.ok(!/searchParams|request\.url|headers/.test(ogRoute.replace(/\/\*[\s\S]*?\*\//g, "")), "the request is never read");
  assert.match(og, /export function claimCardElement\(\): OgElement/);
  assert.match(og, /SolPortal claim link/);
  assert.ok(!/amount|handle|sender|secret|fragment|address/i.test(og.replace(/\/\*\*[\s\S]*?\*\//g, "")), "no personal field in code");
});

test("claim wallet rows keep a real gap and 48px targets", () => {
  assert.match(view, /min-h-12 w-full items-center justify-between gap-3/);
  assert.match(view, /shrink-0 text-right text-xs/);
  assert.ok(!/animate-|confetti/.test(view));
});

test("no client code ships a Helius key URL; dead customRpc is gone", () => {
  const roots = ["../../", "../../../extension/src/"];
  const offenders: string[] = [];
  for (const root of roots) {
    const base = fileURLToPath(new URL(root, import.meta.url));
    for (const entry of readdirSync(base, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(ts|tsx)$/.test(entry.name)) continue;
      const path = `${entry.parentPath}/${entry.name}`;
      if (/\.server\.|\.test\.|routes\/api\//.test(path)) continue;
      if (/helius-rpc\.com\/\?api-key=/.test(readFileSync(path, "utf8"))) offenders.push(path);
    }
  }
  assert.deepEqual(offenders, []);
  assert.ok(!/customRpc/.test(read("./store.ts")));
});
