// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const control = read("./tool-wallet-back.tsx");
const styles = read("../../styles.css");

const TOOLS = [
  "./token-check-view.tsx",
  "./survival-radar-view.tsx",
  "./xray-view.tsx",
  "./wrapped-view.tsx",
  "./external-incinerator-view.tsx",
];

describe("slim engraved-gold tool back control", () => {
  it("is the one header back control on every standalone tool that had the plain pill", () => {
    for (const tool of TOOLS) {
      const view = read(tool);
      assert.match(view, /<ToolWalletBack[\s/>]/, tool);
      assert.doesNotMatch(view, /h-11 shrink-0 items-center gap-1\.5 rounded-full border/, tool);
    }
  });

  it("gives the tightest header, Survival Radar, room for its title at phone widths", () => {
    const radar = read("./survival-radar-view.tsx");
    assert.match(radar, /max-w-3xl items-center justify-between gap-2 px-4 sm:gap-3 sm:px-5/);
    assert.match(radar, /<Logo className="size-9" \/>/);
  });

  it("keeps the exact destination, a 44px target and an accessible name", () => {
    assert.match(control, /href="\/"/);
    assert.match(control, /aria-label="Back to wallet"/);
    assert.match(control, /\bh-11 min-h-11 shrink-0\b/);
    assert.doesNotMatch(control, /onClick|fetch\(|localStorage|track\(/);
  });

  it("is a slim hairline pill: plain arrow, no coin, glow or gradient label", () => {
    assert.doesNotMatch(control, /tool-wallet-back__coin/);
    assert.match(control, /<ArrowLeft className="size-\[18px\] shrink-0"/);
    assert.match(control, /motion-reduce:transition-none/);
    assert.match(styles, /\.tool-wallet-back:focus-visible/);
    assert.doesNotMatch(styles, /\.tool-wallet-back__coin/);
    const pill = styles.match(/\.tool-wallet-back \{.*?\n\}/s)?.[0] ?? "";
    assert.match(pill, /border: 1px solid rgb\(224 184 106 \/ 0\.55\)/);
    assert.doesNotMatch(pill, /purple|animation|radial-gradient|0 7px 20px/);
    const label = styles.match(/\.tool-wallet-back__label \{.*?\n\}/s)?.[0] ?? "";
    assert.match(label, /color: #e8c578/);
    assert.doesNotMatch(label, /background-clip|color: transparent/);
  });
});
