// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links redesign + redirect-link banner (Joe 2026-12-22:
 * approved stills "I like it", gold envelope emblem "This", "add a
 * banner now to the redirect link"). Practice/flag-off only: the
 * redesign must never invent a real prize, fee, sign or send path, the
 * banner must stay generic (no id/secret/handle in image, URL or
 * canonical), and illustrative still numbers (17 entered, entry 44)
 * must never hardcode as real — counts come from the snapshot.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { describe, it } from "node:test";
import { DROP_TEST_DESCRIPTION, DROP_TEST_OG_PATH, DROP_TEST_TITLE } from "./drop-test.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const sender = read("../../components/vela/giveaway-practice-sender.tsx");
const practicePage = read("../../components/vela/giveaway-practice-page.tsx");
const entryPage = read("../../components/vela/drop-test-page.tsx");
const ogServer = read("./drop-test-og.server.ts");
const route = read("../../routes/drop-test.$id.tsx");
const moreView = read("../../components/vela/more-view.tsx");
const emblem = read("../../components/vela/giveaway-emblem.tsx") + read("../../components/vela/giveaway-emblem-style.ts");

describe("giveaway redesign (approved stills, Practice only)", () => {
  it("sender header is the centered flame medallion only, serif title, stamped button, entry track", () => {
    // Joe 2026-12-22: "Get rid of the gold envelope" from the sender
    // paired header. The envelope stays on the entry surface
    // (standalone) and the OG banner — pinned below. The More card
    // moved to the ticket-and-chest emblem the same evening.
    assert.match(emblem, /\/more-art\/claimlinks\.webp/, "existing gold envelope emblem, not a redraw");
    assert.match(emblem, /\/solportal-mark\.jpg/, "real SolPortal flame mark");
    assert.doesNotMatch(sender, /GiveawayEnvelopeEmblem|claimlinks\.webp/, "no gold envelope in sender header");
    assert.match(sender, /GiveawayFlameMedallion/);
    assert.match(sender, /justifyContent: "center"[\s\S]{0,200}?<GiveawayFlameMedallion/, "flame medallion centered");
    assert.match(emblem, /Georgia/, "serif title per stills");
    assert.match(sender, /GIVEAWAY_SERIF/);
    assert.match(sender, /Seal a giveaway/);
    assert.match(sender, /Review practice seal/);
    assert.match(sender, /EntryTrack|entry track/i, "1-50 entry track");
    assert.match(sender, /#e0b86a/);
    assert.doesNotMatch(sender, /purple|teal|#7c3aed|#14f195/i);
  });

  it("entry/winner/loser/rules/verify surfaces share the redesign, data-driven counts only", () => {
    assert.match(entryPage, /GiveawayEnvelopeEmblem/, "envelope emblem on entry surface");
    assert.match(entryPage, /GiveawayFlameMedallion/, "flame mark on entry surface");
    assert.match(entryPage, /GIVEAWAY_SERIF/, "serif headings");
    assert.match(entryPage, /snapshot\.count/, "entered count is data-driven");
    assert.doesNotMatch(entryPage, /\b17 entered\b|next entry is #18|Entry 44|entry 44 was/, "still numbers never hardcode as real");
    assert.match(entryPage, /Enter free/);
    assert.match(entryPage, /Read before you enter/, "rules surface");
    assert.match(entryPage, /Verify commitment/, "verify surface");
    assert.match(entryPage, /You opened it/, "winner surface");
    assert.match(entryPage, /Not this envelope/, "loser surface");
  });

  it("honesty copy on every giveaway surface: Practice, no real prize, fee 0, no NJ counsel copy", () => {
    // Joe 2026-12-22: "Remove NJ counsel." Practice/no-real-prize/fee-0
    // honesty and the flag-off gate stay; no legal-clearance copy and no
    // claim that real prizes are cleared or live.
    for (const [name, src] of [
      ["sender", sender],
      ["practicePage", practicePage],
      ["entryPage", entryPage],
    ] as const) {
      assert.match(src, /Practice only|PRACTICE/, name);
      assert.match(src, /no real (money|prize)/i, name);
      assert.doesNotMatch(src, /counsel|new jersey|\bNJ\b/i, `${name} has no NJ counsel copy`);
    }
    for (const [name, src] of [
      ["ogServer", ogServer],
      ["route", route],
    ] as const) {
      assert.doesNotMatch(src, /counsel|new jersey|\bNJ\b/i, `${name} has no NJ counsel copy`);
    }
    assert.match(practicePage, /0\.001|fee is 0|fee: 0/);
    assert.match(entryPage, /SolPortal fee: 0|fee 0|no fee/i);
    for (const src of [sender, practicePage, entryPage]) {
      assert.doesNotMatch(src, /signTransaction|sendTransaction|signMessage|privateKey|mnemonic/i);
    }
  });

  it("More card wears Joe's approved ticket-and-chest emblem, envelope stays on entry/OG only", () => {
    // Joe 2026-12-22 19:26 EST approved the exact still: golden ticket
    // with flame seal rising from an open black treasure chest, black
    // edges, no coin/white. More card only — the sender header flame
    // (#462), entry envelope and OG banner envelope are pinned above
    // and in the banner suite, untouched by this swap.
    assert.match(moreView, /title="Giveaway Links"/);
    assert.match(moreView, /art="giveaway\.svg"[^>]*title="Giveaway Links"|title="Giveaway Links"[^>]*art="giveaway\.svg"/s);
    assert.doesNotMatch(moreView, /art="claimlinks\.webp"[^>]*title="Giveaway Links"|title="Giveaway Links"[^>]*art="claimlinks\.webp"/s, "gold envelope off the More card");
    // Sibling card-art convention: 192px emblem, phone-sized file,
    // inert SVG wrapper around the optimized WebP (binary push path).
    const file = new URL("../../../public/more-art/giveaway.svg", import.meta.url);
    const svg = readFileSync(file, "utf8");
    assert.match(svg, /^<svg[^>]*width="192" height="192"/);
    assert.doesNotMatch(svg, /<text|<script|href="http/);
    assert.ok(statSync(file).size < 16_000, "giveaway.svg stays phone-sized");
    const embedded = svg.match(/data:image\/webp;base64,([A-Za-z0-9+/=]+)/);
    assert.ok(embedded, "embedded WebP emblem");
    const bytes = Buffer.from(embedded[1], "base64");
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      "d3bd0e51ad7e3711535d89bcec2d03d26b567fc2b4eeb4e47fba9201482dd187",
      "approved emblem bytes, resized only — any art swap needs a new Joe approval",
    );
  });
});

describe("giveaway redirect-link banner (OG)", () => {
  it("cache-bust versioned generic banner path, honest title/description lengths", () => {
    assert.equal(DROP_TEST_OG_PATH, "/api/drop-test/og?v=2");
    assert.ok(DROP_TEST_TITLE.length >= 50 && DROP_TEST_TITLE.length <= 60, String(DROP_TEST_TITLE.length));
    assert.ok(DROP_TEST_DESCRIPTION.length >= 140 && DROP_TEST_DESCRIPTION.length <= 155, String(DROP_TEST_DESCRIPTION.length));
    assert.match(DROP_TEST_TITLE, /Practice/i);
    assert.match(DROP_TEST_DESCRIPTION, /no real prize/i);
    assert.match(DROP_TEST_DESCRIPTION, /fee 0|no fee/i);
  });

  it("banner art: envelope emblem + flame logo, Practice/no-real-prize/fee-0 copy, no private data", () => {
    assert.match(ogServer, /GIVEAWAY_OG_ENVELOPE_DATA_URL/, "gold envelope emblem in banner");
    assert.match(ogServer, /GIVEAWAY_OG_MARK_DATA_URL/, "flame logo in banner");
    assert.match(ogServer, /Practice only — no real prize/);
    assert.match(ogServer, /fee 0/);
    assert.match(ogServer, /giveaway\.solportalwallet\.com/);
    assert.doesNotMatch(ogServer, /searchParams|params\.id|snapshot|salt|commitment|winningEntry|handle/i);
  });

  it("route head: server metadata, generic canonical/og:url without the id, noindex", () => {
    assert.match(route, /og:title/);
    assert.match(route, /og:image/);
    assert.match(route, /twitter:card/);
    assert.match(route, /noindex, nofollow/);
    assert.match(route, /rel: "canonical", href: `\$\{SITE\}\/drop-test`/, "canonical is the generic path, never the bearer id");
    assert.doesNotMatch(route, /og:url[^}]*\$\{id\}|canonical[^}]*\$\{id\}/);
    assert.match(route, /DROP_TEST_OG_PATH/);
  });
});
