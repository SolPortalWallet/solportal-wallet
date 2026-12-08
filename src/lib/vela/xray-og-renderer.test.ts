// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { OG_CACHE_FALLBACK, OG_H, OG_W, renderXrayOg } from "./xray-og.server.ts";

/**
 * X-ray share card renderer (follow-up to audit finding M7): the card renders with satori ≥ 0.33.5
 * (GHSA-wx4j-mvgx-mqwp, improper SVG escaping in older satori) and resvg directly, not through @vercel/og,
 * whose 0.x line pins the vulnerable satori.
 */
const root = new URL("../../../", import.meta.url);
const require = createRequire(root);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

function atLeast(version: string, min: string): boolean {
  const a = version.split("-")[0]!.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

function pngSize(bytes: Uint8Array): { width: number; height: number } {
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "PNG signature");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

describe("x-ray share card renderer", () => {
  it("uses satori >= 0.33.5 directly and no longer depends on @vercel/og", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies?: Record<string, string> };
    assert.equal(pkg.dependencies?.["@vercel/og"], undefined, "package.json still depends on @vercel/og");
    assert.ok(pkg.dependencies?.satori, "package.json must declare satori directly");
    const installed = (JSON.parse(readFileSync(require.resolve("satori/package.json"), "utf8")) as { version: string }).version;
    assert.ok(atLeast(installed, "0.33.5"), `satori ${installed} is older than 0.33.5`);
  });

  it("the card module imports satori and resvg, not @vercel/og", () => {
    const src = read("src/lib/vela/xray-og.server.ts");
    assert.ok(!/from\s+["']@vercel\/og["']/.test(src), "xray-og.server.ts still imports @vercel/og");
    assert.ok(/(?:from\s+|import\(\s*)["']satori["']/.test(src), "xray-og.server.ts must import satori");
    assert.ok(/(?:from\s+|import\(\s*)["']@resvg\/resvg-(?:js|wasm)["']/.test(src), "xray-og.server.ts must import resvg");
  });

  it("renders the fallback card as a valid 1200×630 PNG", async () => {
    assert.deepEqual([OG_W, OG_H], [1200, 630]);
    const res = await renderXrayOg(null);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.equal(res.headers.get("cache-control"), OG_CACHE_FALLBACK);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual(pngSize(bytes), { width: OG_W, height: OG_H });
    assert.ok(bytes.length > 20_000, "card looks blank");
  });
});
