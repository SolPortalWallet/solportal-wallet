// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

// Joe, 2027-01-02: "When you click a coin in market and press exit it
// takes you to the Home Screen can we fix it to keep on same market
// screen". Coin detail/sheet exit is a sub-step dismissal back to the
// screen that opened it (like Home detail's setDetail(null)), not a
// flow-level Cancel — it must not run cancelToHome, which switches the
// tab to Home and resets shell scroll. Closing only the overlay keeps
// the Market tab mounted, so network/query/board state and scroll
// position survive the exit exactly as they were.
describe("coin exit returns to the opening screen", () => {
  it("both Market coin doors close in place, never Home", () => {
    const view = read("../../components/vela/market-view.tsx");
    // Solana credited door and other-chain (ETH/BNB/BTC/GRAM) door.
    assert.match(view, /onClose=\{\(\) => \{ setToast\(null\); setDoor\(null\); \}\}/, "Solana door closes in place");
    assert.match(view, /onClose=\{\(\) => \{ setToast\(null\); setOtherDoor\(null\); \}\}/, "other-chain door closes in place");
    assert.doesNotMatch(view, /cancelToHome/, "Market view never cancels Home on coin exit");
    // The context that must survive lives in this component; it only
    // survives because closing the overlay neither unmounts it nor
    // switches the tab.
    assert.match(view, /const \[network, setNetwork\] = useState\(DEFAULT_MARKET_NETWORK\)/);
    assert.match(view, /const \[query, setQuery\] = useState\(""\)/);
  });

  it("the coin asset sheet closes in place from Market, Explore or Home", () => {
    const sheet = read("../../components/vela/asset-sheet.tsx");
    assert.match(sheet, /<Overlay label=\{`\$\{token\.name\} price`\} onClose=\{\(\) => setSheet\(null\)\}>/);
    assert.doesNotMatch(sheet, /cancelToHome/, "asset sheet exit keeps the opening tab");
  });

  it("Home coin detail already closes in place (origin twin, unchanged)", () => {
    for (const rel of ["../../components/vela/home.tsx", "../../components/vela/mainnet-home.tsx"]) {
      assert.match(read(rel), /onClose=\{\(\) => setDetail\(null\)\}/, rel);
    }
  });
});
