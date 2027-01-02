// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Home graph Designer 1 gold thread (Joe-approved still 2027-01-02): line only.
// Solid #e0b86a core, tight halo, no white hot core, no fill mountain, coral
// end dot when down / existing positive color when up. Dragon art, balance,
// pills and every money path stay exactly as they were.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const balanceCard = src("./balance-card.tsx");
const chart = src("./portfolio-chart.tsx");
const history = src("../../lib/vela/use-portfolio-history.ts");
const home = src("./home.tsx");
const mainnetHome = src("./mainnet-home.tsx");

describe("Home graph gold thread", () => {
  it("every balance-card skin draws the solid engraved-gold core, no fill", () => {
    // Light, dark and Classic chart themes all pin the same gold thread.
    assert.equal(balanceCard.split('line: "#e0b86a"').length - 1, 3);
    assert.equal(balanceCard.split("fillOpacity: 0,").length - 1, 3);
    assert.ok(!balanceCard.includes('line: "#6b4a0c"'), "old bronze light line gone");
    assert.ok(!balanceCard.includes('line: "#f0cd85"'), "old pale dark line gone");
    assert.ok(
      !balanceCard.includes("line: null"),
      "Classic no longer flips line color by direction",
    );
  });

  it("halo is tight and gold/bronze, never a white hot core", () => {
    assert.ok(balanceCard.includes('lineShadow: "drop-shadow(0 0 3px rgb(224 184 106 / 0.55))"'));
    assert.ok(
      balanceCard.includes('lineShadow: "drop-shadow(0 0 3px rgb(107 74 12 / 0.45))"'),
      "light skin halo separates gold from light art",
    );
    assert.ok(!balanceCard.includes("drop-shadow(0 0 3px rgb(236 236 232"), "old white halo gone");
    assert.ok(!chart.includes("#fff") && !chart.includes("white"), "no white core in the chart");
  });

  it("end dot: coral when down, existing positive color when up, last point only", () => {
    assert.equal(
      balanceCard.split('endDotDown: "#ff7a5c"').length - 1,
      3,
      "coral down dot on every skin",
    );
    assert.ok(
      balanceCard.includes('endDotUp: "#0b7a3b"'),
      "light skin keeps its existing up green",
    );
    assert.ok(balanceCard.includes('endDotUp: "#4ade80"'), "dark skin keeps its existing up green");
    assert.ok(
      balanceCard.includes('endDotUp: "var(--color-accent)"'),
      "Classic keeps its existing up gold",
    );
    assert.ok(history.includes("endDotUp: string") && history.includes("endDotDown: string"));
    assert.ok(chart.includes("<ReferenceDot"), "end dot drawn on the real last point");
    assert.ok(chart.includes("fill={up ? theme.endDotUp : theme.endDotDown}"));
    assert.ok(
      chart.includes("x={last.t}") && chart.includes("y={last.p}"),
      "dot sits on real history, never invented",
    );
  });

  it("line only in the card: no area fill, tiny right margin so the dot is not clipped", () => {
    assert.ok(chart.includes('fill={theme ? "none" : "url(#portfolioFill)"}'));
    assert.ok(chart.includes("margin={{ top: 6, right: theme ? 6 : 0, bottom: 0, left: 0 }}"));
    assert.ok(
      chart.includes('className={theme ? "-mx-1 h-[60px]" : "h-32"}'),
      "graph band size unchanged",
    );
  });

  it("empty/loading still shows no fake line; ranges and pills untouched", () => {
    assert.ok(chart.includes("series.length > 1 ? ("));
    assert.ok(
      chart.includes('"Loading chart…"') && chart.includes('"Not enough price history yet"'),
    );
    assert.ok(chart.includes("PORTFOLIO_RANGES.map"), "1D/1W/1M/1Y pills unchanged");
    assert.ok(chart.includes("onClick={() => onRange(item)}"));
  });

  it("both twins share the card chart: Practice Home and Mainnet Home", () => {
    assert.ok(
      home.includes(
        "<PortfolioChart history={history} range={range} onRange={setRange} theme={theme} />",
      ),
    );
    assert.ok(
      mainnetHome.includes(
        "<PortfolioChart history={history} range={range} onRange={setRange} theme={theme} />",
      ),
    );
    assert.ok(
      balanceCard.includes("chart(colors.chart)"),
      "skin theme is the only chart styling door",
    );
  });
});
