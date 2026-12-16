// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { cleanBlocklist, isBlocklistHost } from "../extension/scripts/blocklist-clean.mjs";

test("template preview bridge is gone from the wallet", () => {
  for (const f of ["src/lib/preview-embedder-origin.ts", "src/lib/preview-host-bridge.ts", "src/components/preview-host-bridge.tsx"]) {
    assert.equal(existsSync(f), false, f);
  }
  assert.doesNotMatch(readFileSync("src/routes/__root.tsx", "utf8"), /PreviewHostBridge|grok-preview-bridge/);
});

test("partner login payload is never written to or read from web storage", () => {
  const src = readFileSync("src/components/vela/partner-view.tsx", "utf8");
  assert.doesNotMatch(src, /sessionStorage\.(setItem|getItem)|localStorage/);
  assert.match(src, /loginRef/);
});

test("blocklist floor applies after cleaning, junk padding refused", () => {
  const real = Array.from({ length: 120 }, (_, i) => `scam-${i}.example.com`);
  assert.equal(cleanBlocklist([...real, "SCAM-1.example.com", "scam-2.example.com."]).length, 120);
  assert.throws(() => cleanBlocklist([...real.slice(0, 50), ...Array.from({ length: 500 }, (_, i) => `https://junk${i}.example.com/x`)]), /cleaned blocklist size/);
  assert.throws(() => cleanBlocklist("nope"), /not an array/);
  for (const bad of ["https://a.com", "a.com:443", "a.com/x", "user@a.com", "a b.com", "a..com", "localhost", "", 7, null, "-.com", `${"a".repeat(64)}.com`]) {
    assert.equal(isBlocklistHost(bad), false, String(bad));
  }
  for (const ok of ["-magiceden.io", "xn--80ak6aa92e.com", "Honey-Token.Vercel.App", "a.com."]) assert.equal(isBlocklistHost(ok), true, ok);
});

test("today's shipped snapshot survives cleaning whole", () => {
  const src = readFileSync("extension/src/shared/blocklist-snapshot.ts", "utf8");
  const hosts = JSON.parse(src.slice(src.indexOf("= [") + 2, src.lastIndexOf("];") + 1));
  assert.deepEqual(cleanBlocklist(hosts), [...hosts].sort());
});
