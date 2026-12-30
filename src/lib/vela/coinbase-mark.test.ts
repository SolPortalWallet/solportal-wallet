// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Coinbase Buy surfaces use official blue/white mark, not green card", () => {
  const mark = read("../../components/vela/coinbase-mark.tsx");
  assert.match(mark, /bg-\[#0052ff\]/);
  assert.match(mark, /aria-label="Coinbase"/);
  assert.match(mark, />coinbase</);
  for (const path of ["../../components/vela/coinbase-buy.tsx", "../../components/vela/more-view.tsx"]) {
    const source = read(path);
    assert.match(source, /<CoinbaseMark \/>/);
    assert.doesNotMatch(source, /IconTile icon=\{CreditCard\} tone="emerald" size="lg"/);
  }
});
