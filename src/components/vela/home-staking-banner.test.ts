// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Joe 2027-01-02: the Home carousel's Incinerator banner is replaced by the
 * Designer 3 Solomon staking banner, same first slot and slide size as the
 * others. Explore keeps its Incinerator banner, Telegram keeps its TON-first
 * slides, and the Incinerator page/More doors stay alive. The tap uses the
 * same setMore("stake") door as the More Staking card, so MoreView resolves
 * mainnet vs simulated Practice by network. No APY/profit promise.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { moreRouteView } from "../../lib/vela/network.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const banners = read("./explore-banners.tsx");
const home = banners.slice(banners.indexOf("function useHomeBanners"), banners.indexOf("function useBanners"));
const explore = banners.slice(banners.indexOf("function useBanners"), banners.indexOf("/** Home banners"));

describe("Home staking banner replaces Incinerator slide", () => {
  it("Home first slide is the approved Designer 3 copy, art and staking door", () => {
    assert.match(home, /id: "staking"/);
    assert.match(home, /kicker: "STAKING"/);
    assert.match(home, /title: "Stake your SOL\."/);
    assert.match(home, /body: "JitoSOL · mSOL · JupSOL — right in your wallet\."/);
    assert.match(home, /cta: "Open Staking"/);
    assert.match(home, /image: "\/banners\/staking-solomon\.svg"/);
    // Same door as the More Staking card; MoreView picks the version.
    assert.match(home, /go: \(\) => setMore\("stake"\)/);
    // Same slot: staking first, then X-ray, then Claim Links mail.
    assert.ok(home.indexOf('id: "staking"') < home.indexOf('id: "xray"'));
    assert.ok(home.indexOf('id: "xray"') < home.indexOf('id: "claim-links-mail"'));
    // The Incinerator slide is gone from Home only, with no yield promise.
    assert.doesNotMatch(home, /incinerate|Turn dead coins|Burn dust/);
    assert.doesNotMatch(home, /APY|apy|%|profit|earn/i);
  });

  it("staking door resolves mainnet vs simulated Practice by network", () => {
    assert.equal(moreRouteView("stake", { network: "mainnet", hasPlayground: true, vaultExists: true }), "mainnet");
    assert.equal(moreRouteView("stake", { network: "mainnet", hasPlayground: false, vaultExists: true }), "mainnet");
    // Practice with a Playground wallet opens the simulated StakePage.
    assert.equal(moreRouteView("stake", { network: "sandbox", hasPlayground: true, vaultExists: true }), "open");
    assert.equal(moreRouteView("stake", { network: "sandbox", hasPlayground: true, vaultExists: false }), "open");
    // No Playground wallet and no vault: create-Playground prompt, never a signer.
    assert.equal(moreRouteView("stake", { network: "sandbox", hasPlayground: false, vaultExists: false }), "create-playground");
  });

  it("Explore, Telegram and the Incinerator doors are untouched", () => {
    assert.match(explore, /id: "incinerate"/);
    assert.match(explore, /title: "Turn dead coins into SOL"/);
    assert.doesNotMatch(read("../../lib/telegram/banners.ts"), /Stake your SOL|staking-solomon/);
    assert.match(read("./home.tsx"), /id="incinerator"/);
    assert.match(read("./mainnet-home.tsx"), /id="incinerator"/);
    assert.match(read("./more-view.tsx"), /more === "incinerator"\) return <IncineratorPage \/>/);
    assert.match(banners, /aspect-\[1000\/558\] min-h-\[11\.75rem\]/);
  });

  it("staking art asset ships inert at the other banners' 1000x558 size", () => {
    const path = fileURLToPath(new URL("../../../public/banners/staking-solomon.svg", import.meta.url));
    const svg = readFileSync(path, "utf8");
    // Sibling banner assets are 40-97KB; the approved still optimized into
    // the same range, never the raw 526KB PNG.
    assert.ok(statSync(path).size > 10_000 && statSync(path).size < 100_000, "asset size in sibling range");
    assert.match(svg, /width="1000" height="558"/);
    assert.doesNotMatch(svg, /<script|href="(?!data:image\/webp;base64,)/);
    // Hash-pinned so the approved Solomon art cannot silently swap.
    assert.equal(
      createHash("sha256").update(svg).digest("hex"),
      "9690ffb487f314b356a232d2500b4e5eeade5021639b036dcb83030ea9c8f546",
    );
    // Same SVG-wrapped webp pattern as claim-links-mail.svg.
    const encoded = svg.match(/data:image\/webp;base64,([A-Za-z0-9+/=]+)/)?.[1];
    assert.ok(encoded, "embedded webp present");
    const buf = Buffer.from(encoded, "base64");
    assert.equal(buf.toString("ascii", 0, 4), "RIFF");
    const chunk = buf.toString("ascii", 12, 16);
    let width = 0;
    let height = 0;
    if (chunk === "VP8 ") {
      width = buf.readUInt16LE(26) & 0x3fff;
      height = buf.readUInt16LE(28) & 0x3fff;
    } else if (chunk === "VP8X") {
      width = 1 + buf.readUIntLE(24, 3);
      height = 1 + buf.readUIntLE(27, 3);
    } else if (chunk === "VP8L") {
      const bits = buf.readUInt32LE(21);
      width = 1 + (bits & 0x3fff);
      height = 1 + ((bits >> 14) & 0x3fff);
    }
    assert.equal(width, 1000);
    assert.equal(height, 558);
  });
});
