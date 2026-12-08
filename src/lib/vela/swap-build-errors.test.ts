// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { upstreamErrorText } from "@/lib/vela/swap-build.server";

const FB = "No route for this swap right now.";

test("L6: short plain Jupiter errors pass through", () => {
  assert.equal(upstreamErrorText("Could not find any route", FB), "Could not find any route");
  assert.equal(upstreamErrorText("Amount is too small (min 0.001)", FB), "Amount is too small (min 0.001)");
});

test("L6: URLs, stacks, JSON, keys and long text become the fallback", () => {
  for (const bad of [
    "fetch failed https://mainnet.helius-rpc.com/?api-key=abc",
    "TypeError: x is undefined\n    at build (/var/task/index.mjs:1:2)",
    '{"code":500,"msg":"internal"}',
    "invalid api_key header",
    "<html>502 Bad Gateway</html>",
    "x".repeat(121),
    "",
    "   ",
  ]) {
    assert.equal(upstreamErrorText(bad, FB), FB, bad);
  }
  assert.equal(upstreamErrorText(undefined, FB), FB);
  assert.equal(upstreamErrorText({ message: "obj" }, FB), FB);
});
