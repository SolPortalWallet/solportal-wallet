// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  XRAY_BAD_INPUT_CACHE_CONTROL,
  XRAY_MAX_ADDRESS_PARAM,
  handleXrayPreflight,
  handleXrayRequest,
  resetXrayLimits,
} from "@/lib/vela/xray-api.server";

const WALLET = "GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c";

function preflight(method: string | null, origin = "https://some-bot.example"): Request {
  const headers: Record<string, string> = { origin };
  if (method) headers["access-control-request-method"] = method;
  return new Request("https://example.test/api/xray?address=x", { method: "OPTIONS", headers });
}

test("M2: preflight offers GET only and refuses other methods", () => {
  const ok = handleXrayPreflight(preflight("GET"));
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("access-control-allow-origin"), "*", "public API stays public");
  assert.equal(ok.headers.get("access-control-allow-methods"), "GET, OPTIONS");
  assert.equal(ok.headers.get("access-control-allow-credentials"), null, "never credentials");
  for (const method of ["POST", "PUT", "DELETE", "patch"]) {
    const res = handleXrayPreflight(preflight(method));
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get("allow"), "GET, OPTIONS");
  }
  assert.equal(handleXrayPreflight().status, 204, "a bare OPTIONS still answers");
  assert.equal(handleXrayPreflight(preflight(null)).status, 204);
});

test("M2: Retry-After is readable by browser callers", () => {
  assert.equal(handleXrayPreflight().headers.get("access-control-expose-headers"), "Retry-After");
});

test("M2: bad input is refused before any limiter or scan, and is CDN-cacheable", async () => {
  resetXrayLimits();
  const cases = [
    "https://example.test/api/xray",
    "https://example.test/api/xray?address=",
    "https://example.test/api/xray?address=not-an-address",
    `https://example.test/api/xray?address=${"1".repeat(XRAY_MAX_ADDRESS_PARAM + 1)}`,
    `https://example.test/api/xray?address=${WALLET}&address=${WALLET}`,
  ];
  for (const url of cases) {
    const res = await handleXrayRequest(
      new Request(url, { headers: { "x-forwarded-for": "7.7.7.7" } }),
    );
    assert.equal(res.status, 400, url);
    assert.equal(res.headers.get("cache-control"), XRAY_BAD_INPUT_CACHE_CONTROL, url);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const body = (await res.json()) as { code: string; error: string };
    assert.equal(body.code, "invalid_address");
    assert.ok(body.error.length > 0);
  }
  resetXrayLimits();
});
