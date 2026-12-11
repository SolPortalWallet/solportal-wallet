// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * Audit L1: rate limits must go through the shared RateStore so they persist across
 * Vercel instances. /api/client-error stays an in-memory, best-effort log throttle.
 */
const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

const WIRED = [
  "src/lib/rpc-proxy.server.ts",
  "src/lib/vela/xray-api.server.ts",
  "src/lib/vela/frame-check.server.ts",
  "src/routes/api/swap-build.ts",
  "src/routes/api/support.ts",
  "src/routes/api/devnet-faucet.ts",
  "src/routes/api/devnet.ts",
] as const;

describe("L1 rate-store wiring", () => {
  it("rpc, xray, frame-check, swap-build, support and the faucet import the shared rate store", () => {
    for (const path of WIRED) {
      const src = read(path);
      assert.match(
        src,
        /from\s+["']@\/lib\/rate-store["']|from\s+["']\.\/rate-store(?:\.ts)?["']|from\s+["']\.\.\/rate-store(?:\.ts)?["']/,
        `${path} should import the shared rate store`,
      );
    }
  });

  it("client-error stays memory-only and does not use the shared store", () => {
    const src = read("src/routes/api/client-error.ts");
    // L-01: the pure clientIp helper comes from rate-store; the shared store itself stays out.
    assert.equal(/getRateStore|createRateStore|Redis/.test(src), false, "client-error must not use the shared rate store");
    assert.match(src, /clientIp\(request\)/, "client-error uses the shared client-IP helper");
    assert.match(src, /new Map/, "client-error keeps its in-memory counter");
  });
});
