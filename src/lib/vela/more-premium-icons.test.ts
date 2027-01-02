// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * More premium icons, Designer 5 (Joe picked the exact still 2027-01-02):
 * the web WALLET & MORE grid's two flat icons become engraved-gold emblems —
 * GRAM tools wears the tiny gold dragon curled around a gem, wing folded as
 * a paper plane; Report a problem wears the dragon claw gripping a cracked
 * coin. Only those two tiles change: the other seven tiles, labels, order,
 * layout, top SOLANA TOOLS cards, SECURITY and Telegram More are untouched,
 * and both tiles keep their exact handler (GRAM tools still leaves for the
 * existing Telegram bot; Report a problem opens the same report sheet).
 * The flat Gem/Bug glyphs remain only as the load-failure fallback every
 * MoreTile carries. Telegram's Report a problem row and the mainnet page's
 * Gem glyph are deliberately not part of this change. Emblems are inert
 * SVG wrappers around resized WebP (the #439/#464 binary-push pattern),
 * hash-pinned so any art swap needs a new Joe approval.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { describe, it } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const moreView = read("../../components/vela/more-view.tsx");
const root = moreView.slice(moreView.indexOf("function MoreRoot()"), moreView.indexOf("function SolanaToolCard"));
const webBottom = root.slice(root.indexOf('aria-label="Wallet and more"'), root.indexOf('title="Help"'));
const telegramBottom = root.slice(root.indexOf('title="Help"'));

const EMBLEMS = [
  { file: "gram-tools-emblem.svg", sha256: "2c83048e17e05a93483fc5488cc78f51a4a0e823e3729ad60621a3e9fe92397f" },
  { file: "report-problem-emblem.svg", sha256: "7494938957739b887fc9c72e9c33c6105a084c67e108f1fa28cbd975a144e6ae" },
] as const;

describe("More premium icons Designer 5 (Joe-approved still 2027-01-02)", () => {
  it("GRAM tools tile wears the dragon-and-gem emblem, door unchanged", () => {
    assert.ok(
      webBottom.includes(
        '<MoreTile art="gram-tools-emblem.svg" icon={Gem} title="GRAM tools" subtitle="in Telegram" href={TELEGRAM_BOT_URL} />',
      ),
      "GRAM tools tile: Designer 5 emblem, same label and Telegram bot door",
    );
    assert.match(moreView, /const TELEGRAM_BOT_URL = "https:\/\/t\.me\/SolPortalWalletbot";/);
  });

  it("Report a problem tile wears the claw-and-cracked-coin emblem, handler unchanged", () => {
    assert.ok(
      webBottom.includes(
        'renderTrigger={(open) => <MoreTile art="report-problem-emblem.svg" icon={Bug} title="Report a problem" subtitle="Nothing is sent" onClick={open} />}',
      ),
      "Report a problem tile: Designer 5 emblem, same label and report-sheet handler",
    );
  });

  it("the other seven drawer tiles keep their exact art, labels and order", () => {
    const tiles = [
      '<MoreTile art="activity" icon={History} title="Activity"',
      '<MoreTile art="collectibles" icon={Images} title="Collectibles" subtitle="NFTs"',
      '<MoreTile art="watch" icon={Eye} title="Watch a wallet" subtitle="Any address"',
      'title="GRAM tools" subtitle="in Telegram"',
      '<MoreTile art="buy" icon={CreditCard} title="Buy SOL"',
      '<MoreTile art="support" icon={MessageCircle} title="Support chat" subtitle="Chat the team"',
      '<MoreTile art="learn" icon={GraduationCap} title="SolPortal guide" subtitle="Learn safely"',
      'title="Report a problem" subtitle="Nothing is sent"',
      '<MoreTile art="about" icon={Info} title="About SolPortal"',
    ];
    const at = tiles.map((x) => webBottom.indexOf(x));
    assert.ok(at.every((x) => x >= 0), tiles.join(", "));
    assert.deepEqual([...at].sort((a, b) => a - b), at, "nine tiles, still order");
    assert.match(webBottom, /grid grid-cols-3 gap-2\.5/);
  });

  it("Telegram More and the shared flat glyphs elsewhere stay untouched", () => {
    assert.ok(!telegramBottom.includes("gram-tools-emblem"), "no GRAM emblem in Telegram More");
    assert.ok(!telegramBottom.includes("report-problem-emblem"), "no Report emblem in Telegram More");
    // Telegram's Report a problem row keeps its flat Bug glyph (out of scope).
    assert.match(
      read("../../components/vela/report-problem.tsx"),
      /<SettingsRow icon=\{Bug\} tone="gold" title="Report a problem"/,
    );
    assert.equal(moreView.split('art="gram-tools-emblem.svg"').length - 1, 1, "one GRAM emblem use");
    assert.equal(moreView.split('art="report-problem-emblem.svg"').length - 1, 1, "one Report emblem use");
  });

  it("emblem files are inert, square, phone-sized and hash-pinned to Designer 5's art", () => {
    for (const { file, sha256 } of EMBLEMS) {
      const url = new URL(`../../../public/more-art/${file}`, import.meta.url);
      const svg = readFileSync(url, "utf8");
      assert.match(svg, /^<svg[^>]*width="256" height="256" viewBox="0 0 256 256"/, file);
      assert.doesNotMatch(svg, /<text|<script|href="http|on\w+=/i, `${file} inert`);
      assert.ok(statSync(url).size < 64_000, `${file} stays phone-sized`);
      const embedded = svg.match(/data:image\/webp;base64,([A-Za-z0-9+/=]+)/);
      assert.ok(embedded, `${file} embedded WebP`);
      const bytes = Buffer.from(embedded[1], "base64");
      assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF", file);
      assert.equal(bytes.subarray(8, 12).toString("ascii"), "WEBP", file);
      assert.equal(
        createHash("sha256").update(bytes).digest("hex"),
        sha256,
        `${file} Designer 5 bytes, resized only — any art swap needs a new Joe approval`,
      );
    }
  });
});
