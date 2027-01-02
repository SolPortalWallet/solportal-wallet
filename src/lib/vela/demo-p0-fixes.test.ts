// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Demo P0 fixes (2027-01-01 live demo audit): artwork scrim/contrast, black
 * image panels, card style applying + preview matching, simulated Receive
 * copy/share/QR safety, and one live price source for rows + total.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { liveRowPriceUsd, practiceBalanceDisplay, practicePriceStamp } from "./practice-balance.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const NOW = 1_800_000_000_000;
const quote = (symbol: string, priceUsd: number, source: "live" | "fallback" = "live") => ({
  symbol,
  mint: `${symbol}-mint`,
  name: symbol,
  priceUsd,
  change24hPct: null,
  image: null,
  source,
});

describe("demo P0: one live price source for rows and total", () => {
  it("row price is live-only: fallback, zero, NaN and missing never price a row", () => {
    assert.equal(liveRowPriceUsd(quote("SOL", 73)), 73);
    assert.equal(liveRowPriceUsd(quote("SOL", 57, "fallback")), null);
    assert.equal(liveRowPriceUsd(quote("SOL", 0)), null);
    assert.equal(liveRowPriceUsd(quote("SOL", Number.NaN)), null);
    assert.equal(liveRowPriceUsd(undefined), null);
  });

  it("rows priced by the live rule sum to the card total; fallback rows are named missing, not summed", () => {
    const holdings = { SOL: 1, USDC: 10, DEAD: 5 };
    const quotes = { SOL: quote("SOL", 73), USDC: quote("USDC", 1), DEAD: quote("DEAD", 57, "fallback") };
    const display = practiceBalanceDisplay({
      holdings,
      quotes,
      chainHoldings: {},
      chainPrices: {},
      live: true,
      updatedAt: NOW,
      now: NOW,
    });
    const rowSum = Object.entries(holdings).reduce((sum, [symbol, amount]) => {
      const price = liveRowPriceUsd(quotes[symbol as keyof typeof quotes]);
      return price === null ? sum : sum + amount * price;
    }, 0);
    assert.equal(display.state, "partial");
    assert.deepEqual(display.missing, ["DEAD"]);
    assert.equal(display.totalUsd, rowSum);
  });

  it("price stamp names live, stale and loading with a timestamp", () => {
    const live = practicePriceStamp({ live: true, updatedAt: NOW, now: NOW + 5_000 });
    assert.equal(live.stale, false);
    assert.match(live.label, /live/i);
    assert.match(live.label, /\d{1,2}:\d{2}/);
    const stale = practicePriceStamp({ live: true, updatedAt: NOW - 121_000, now: NOW });
    assert.equal(stale.stale, true);
    assert.match(stale.label, /stale/i);
    const loading = practicePriceStamp({ live: false, updatedAt: 0, now: NOW });
    assert.equal(loading.stale, true);
    assert.match(loading.label, /loading/i);
    // A future timestamp beyond the freshness window is stale, never live.
    assert.equal(practicePriceStamp({ live: true, updatedAt: NOW + 60_000, now: NOW }).stale, true);
  });

  it("Practice Home rows and stamp use the live rule, not the fallback table", () => {
    const home = read("../../components/vela/home.tsx");
    assert.match(home, /liveRowPriceUsd\(quote\)/);
    assert.match(home, /practicePriceStamp\(/);
    // The held-row render (12-space indent) must not price from the fallback
    // table; the dead-coin visibility filter above it may.
    assert.doesNotMatch(home, /\n {12}const price = quote\?\.priceUsd/);
  });
});

describe("demo P0: simulated Receive can never be copied, shared or scanned", () => {
  const sheets = read("../../components/vela/sheets.tsx");
  const receive = sheets.slice(sheets.indexOf("function ReceiveSheet"), sheets.indexOf("function SendSheet"));

  it("no fake QR grid, no clipboard write, copy/share disabled with DO NOT SEND", () => {
    assert.doesNotMatch(receive, /grid-cols-8/);
    assert.doesNotMatch(receive, /clipboard/);
    assert.match(receive, /DO NOT SEND/);
    assert.match(receive, /disabled/);
    assert.match(receive, /aria-disabled/);
  });

  it("the full simulated address is never rendered for manual copying", () => {
    assert.doesNotMatch(receive, /\{address\}/);
    assert.doesNotMatch(receive, /\{simulated\}/);
    assert.match(receive, /shortAddr\(/);
  });

  it("Practice Home and More profile do not copy the simulated address", () => {
    const home = read("../../components/vela/home.tsx");
    const sandbox = home.slice(home.indexOf("function SandboxHome"), home.indexOf("function WatchedHome"));
    assert.doesNotMatch(sandbox, /clipboard/);
    assert.match(sandbox, /copyDisabled/);
    const more = read("../../components/vela/more-view.tsx");
    assert.match(more, /copyDisabled/);
  });

  it("wallets sheet copy is disabled for simulated accounts, kept for watched public ones", () => {
    // Reachable from the Practice Home identity chip, Explore avatar and
    // More Switch — a warning toast after copying a burn address is not a
    // closed door (Security Reviewer Medium, 2027-01-02).
    const sheet = read("../../components/vela/wallets-sheet.tsx");
    const row = sheet.slice(sheet.indexOf("function AccountRow"), sheet.indexOf("type AddStep"));
    assert.match(row, /const copyDisabled = account\.kind !== "watch";/);
    // The guard runs before any clipboard write, so a simulated address can
    // never reach the clipboard even if the disabled attribute is bypassed.
    const guard = row.indexOf("if (copyDisabled) return;");
    const clipboard = row.indexOf("clipboard");
    assert.ok(guard > -1 && clipboard > guard, "copy guard must precede the clipboard write");
    assert.match(row, /disabled=\{copyDisabled\}/);
    assert.match(row, /aria-disabled=\{copyDisabled \|\| undefined\}/);
    assert.match(row, /aria-label=\{copyDisabled \? "Simulated address — do not send real funds" : "Copy address"\}/);
    assert.match(row, /Do not send/);
    // Watched public addresses keep their copy door; the simulated-copied
    // toast is gone entirely.
    assert.match(row, /Public address copied\./);
    assert.doesNotMatch(row, /Simulated address copied/);
  });
});

describe("demo P0: artwork layering, contrast and black panels", () => {
  it("balance card art sits behind a strong scrim with readable muted text and a filled base", () => {
    const card = read("../../components/vela/balance-card.tsx");
    // Dark scrim is near-opaque where the words sit.
    assert.match(card, /rgb\(9 9 11 \/ 0\.94\)/);
    assert.match(card, /rgb\(236 236 232 \/ 0\.97\)/);
    // Muted labels are raised toward AA on the scrimmed ground.
    assert.match(card, /muted: "rgb\(244 239 230 \/ 0\.84\)"/);
    assert.match(card, /muted: "rgb\(18 18 18 \/ 0\.8\)"/);
    // Filled engraved base under the art: a failed/transparent picture is never a black seam.
    assert.match(card, /data-card-art[\s\S]{0,400}bg-\[linear-gradient/);
  });

  it("card style preview matches Home: same scrim, amount low-left, pick retries failed art", () => {
    const card = read("../../components/vela/balance-card.tsx");
    const sheet = card.slice(card.indexOf("export function CardSkinSheet"));
    assert.match(sheet, /paletteFor\(skin\)\.scrim/);
    assert.match(sheet, /data-skin-preview/);
    // A remembered art failure clears when the pick changes, so the chosen
    // style is retried instead of Home silently staying on Classic.
    assert.match(card, /setFailedSrc\(null\)/);
  });

  it("banner, guide, Solomon tier and staking panels fill instead of blank black", () => {
    const banners = read("../../components/vela/explore-banners.tsx");
    assert.match(banners, /bg-\[radial-gradient\(120%_90%_at_100%_0%/);
    const learn = read("../../components/vela/explore-learn.tsx");
    assert.match(learn, /onError/);
    assert.match(learn, /bg-\[radial-gradient/);
    const pass = read("../../components/vela/solomon-pass-view.tsx");
    assert.match(pass, /aspect-\[720\/550\]/);
    assert.match(pass, /onError/);
    const hero = read("../../components/vela/stake-miner-hero.tsx");
    assert.match(hero, /onError/);
    assert.doesNotMatch(hero, /bg-black"/);
  });

  it("practice-claim artwork hides on error instead of a broken-image icon", () => {
    const claim = read("../../components/vela/practice-claim.tsx");
    // Both Solomon pictures (Home banner + claim page hero) drop out on
    // error; the engraved gradient behind them is the filled fallback.
    assert.equal(claim.split("onError=").length - 1, 2);
    assert.equal(claim.split('currentTarget.style.display = "none"').length - 1, 2);
  });

  it("re-picking the same card style retries failed art, and the toast stays honest", () => {
    const store = read("./store.ts");
    // Every pick bumps an ephemeral sequence, same skin included, so the
    // cards clear a remembered art failure and retry the picture.
    assert.match(store, /cardSkinPickSeq: state\.cardSkinPickSeq \+ 1/);
    const partialize = store.slice(store.indexOf("partialize:"), store.indexOf("merge:"));
    assert.doesNotMatch(partialize, /cardSkinPickSeq/);
    const card = read("../../components/vela/balance-card.tsx");
    assert.match(card, /\[picked\.id, cardSkinPickSeq\]/);
    const more = read("../../components/vela/more-view.tsx");
    assert.match(more, /\[picked\.id, cardSkinPickSeq\]/);
    // A preview picture that failed to load must not toast as applied.
    const sheet = card.slice(card.indexOf("export function CardSkinSheet"));
    assert.match(sheet, /onError=/);
    assert.match(sheet, /couldn't load/);
  });
});
