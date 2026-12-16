// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatPriceUsd } from "@/lib/vela/format";

test("coin prices are plain decimals, never scientific notation (BONK $1.82e-6)", () => {
  assert.equal(formatPriceUsd(0.00000182), "$0.00000182");
  assert.equal(formatPriceUsd(0.0000421), "$0.0000421");
  assert.equal(formatPriceUsd(0.00009999), "$0.0001000");
  assert.equal(formatPriceUsd(1e-12), "$0.000000000001");
  assert.equal(formatPriceUsd(1e-15), "< $0.000000000001");
  assert.equal(formatPriceUsd(0.196), "$0.1960");
  assert.equal(formatPriceUsd(1), "$1");
  assert.equal(formatPriceUsd(142.375), "$142.375");
  assert.equal(formatPriceUsd(123456.7), "$123,456.7");
  assert.equal(formatPriceUsd(0), "$0.00");
  for (const junk of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, -1]) assert.equal(formatPriceUsd(junk), "—", String(junk));
  for (const p of [1e-15, 1e-12, 1.82e-6, 0.00009999, 0.5, 999999]) assert.doesNotMatch(formatPriceUsd(p), /e[+-]/i, String(p));
});
