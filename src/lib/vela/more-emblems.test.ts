// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * More emblems Option 1 (Joe approved the exact still 2026-12-26 00:47 EST):
 * Solomon Pass, Claim Links and Staking cards wear the engraved-gold vault
 * emblems from the approved still. More cards only — the shared assets stay
 * where they were: /solomon-pass.svg still serves the Explore banner and the
 * /solomon-pass OG image, CLAIM_ENVELOPE_DATA_URL still serves the claim
 * pages and the Telegram Claim GRAM card, and claimlinks.webp still serves
 * the Giveaway entry emblem. The twins that move with their card are the
 * surfaces wearing the exact same stake emblem: the Earn & Buy "Stake" row
 * on the same More page, the Telegram Tools-for-Solana "Stake SOL" row and
 * the Telegram Stake page header tile. Copy, layout, order and
 * destinations are pinned unchanged,
 * including the stale Solomon Pass "coming soon" subtitle (flagged to Joe,
 * separate decision). Emblems are inert SVG wrappers around optimized WebP
 * (the #439/#464 binary-push pattern), hash-pinned so any art swap needs a
 * new Joe approval.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { describe, it } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const moreView = read("../../components/vela/more-view.tsx");
const telegramAssets = read("../../components/vela/telegram-assets.tsx");

const EMBLEMS = [
  { file: "solomon-pass-emblem.svg", sha256: "c6d11d2b08204c0ab19b6e9bc82af67b6a6b434a12b2c8701dc811ebdb2d68c0" },
  { file: "claim-links-emblem.svg", sha256: "213df19f4e5ca7a70bdf92a99b1a2e29a2b34960c59ecc9eb3a8b5e0bb1df543" },
  { file: "stake-emblem.svg", sha256: "62654f089c6961be679e6268b3a739b7e3b11251f5490e472c1c63e139e6bd0b" },
] as const;

describe("More emblems Option 1 (Joe-approved still 2026-12-26)", () => {
  it("Solomon Pass card wears the new emblem, copy and destination unchanged", () => {
    assert.match(
      moreView,
      /show\.solomonPass && !telegram \? <SolanaToolCard art="solomon-pass-emblem\.svg" icon=\{Crown\} title="Solomon Pass" subtitle="NFT tiers with fee perks — coming soon" onClick=\{\(\) => window\.location\.assign\("\/solomon-pass"\)\} \/> : null\}/,
    );
    assert.doesNotMatch(moreView, /artSrc="\/solomon-pass\.svg"/, "tier-card art off the More card");
  });

  it("Claim Links card wears the straight centered envelope emblem, copy unchanged", () => {
    assert.match(
      moreView,
      /show\.solanaExtras \? <SolanaToolCard art="claim-links-emblem\.svg" icon=\{Send\} title="Claim Links" subtitle=\{onMainnet \? "Send SOL by DM — no address needed" : "Practice: seal practice SOL in a link"\} onClick=\{\(\) => setMore\("claim-links"\)\} \/> : null\}/,
    );
    // The wide envelope data URL still serves the Telegram Claim GRAM card.
    assert.match(moreView, /<TonToolCard artSrc=\{CLAIM_ENVELOPE_DATA_URL\} icon=\{Send\} title="Claim GRAM"/);
  });

  it("Staking cards (Practice + mainnet) and the Telegram Stake SOL row share the new emblem", () => {
    assert.match(
      moreView,
      /ready && !onMainnet && show\.solanaStake && wallet \? <SolanaToolCard art="stake-emblem\.svg" icon=\{Layers\} title="Staking" subtitle="Practice: simulated SOL staking" onClick=\{\(\) => setMore\("stake"\)\} \/> : null\}/,
    );
    assert.match(
      moreView,
      /ready && onMainnet && show\.solanaStake && mainnetVault \? <SolanaToolCard art="stake-emblem\.svg" icon=\{Layers\} title="Staking" subtitle="Stake SOL: JitoSOL, mSOL, JupSOL" onClick=\{\(\) => setMore\("stake"\)\} \/> : null\}/,
    );
    assert.doesNotMatch(moreView, /art="stake\.webp"/, "blue crown clip-art off the More cards");
    assert.match(telegramAssets, /<SettingsRow art="stake-emblem\.svg" icon=\{Layers\} tone="sky" title="Stake SOL" subtitle="Liquid staking in the app"/);
    // Same emblem, same page: the Earn & Buy Stake row and the Telegram
    // Stake page header tile (its comment calls it the Assets row's tile).
    assert.match(moreView, /art="stake-emblem\.svg" icon=\{Layers\}\n\s+tone="sky"\n\s+title="Stake"/);
    assert.match(
      read("../../components/vela/mainnet-more.tsx"),
      /<IconTile icon=\{Layers\} tone="sky" size="lg" art="stake-emblem\.svg" \/>/,
    );
    for (const src of [moreView, telegramAssets]) assert.doesNotMatch(src, /art="stake"/, "no surface left on the old stake emblem");
  });

  it("neighbour cards and shared twins untouched; Telegram Solomon row wears the emblem (twin, Joe-approved 2026-12-27)", () => {
    assert.match(moreView, /art="xray-dragon\.svg" icon=\{ScanLine\} title="Wallet X-ray"/);
    assert.match(moreView, /art="tokencheck\.webp" icon=\{ShieldCheck\} title="Token Check"/);
    assert.equal(moreView.split('art="giveaway.svg"').length - 1, 2, "Giveaway emblem unchanged, both cards");
    // Explore banner + OG keep the tier-card art; claim pages keep the wide
    // envelope; Giveaway entry keeps claimlinks.webp.
    assert.match(read("../../components/vela/explore-banners.tsx"), /image: "\/solomon-pass\.svg"/);
    assert.match(read("../../routes/solomon-pass.tsx"), /og:image", content: `\$\{SITE\}\/solomon-pass\.svg`/);
    assert.match(read("../../components/vela/claim-view.tsx"), /CLAIM_ENVELOPE_DATA_URL/);
    assert.match(read("../../components/vela/giveaway-emblem.tsx"), /src="\/more-art\/claimlinks\.webp"/);
    // Telegram Solomon Pass row now wears the same emblem as the web More
    // card (Telegram twin, Joe-approved 2026-12-27); door unchanged.
    assert.match(
      telegramAssets,
      /<SettingsRow art="solomon-pass-emblem\.svg" icon=\{Crown\} tone="gold" title="Solomon Pass" subtitle="NFT tiers with fee perks — coming soon" onClick=\{\(\) => window\.location\.assign\("\/solomon-pass"\)\} \/>/,
    );
  });

  it("emblem files are inert, square, phone-sized and hash-pinned to the approved art", () => {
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
        `${file} approved emblem bytes, resized only — any art swap needs a new Joe approval`,
      );
    }
  });
});
