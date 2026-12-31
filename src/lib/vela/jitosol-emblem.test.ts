// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { TOKEN_MAP, TOKENS, tokenMarkImageCandidates } from "./tokens.ts";

const JITOSOL_MINT = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const JITOSOL_IMAGE = "/tokens/jitosol-v1.svg";
const JITOSOL_SHA256 = "e20ee15a9582c62d2257b5fe306e3619ba2d14d745341dbc6498f14429bd9730";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("JitoSOL emblem identity", () => {
  it("pins the local emblem only to the exact-mint JitoSOL row", () => {
    assert.equal(TOKEN_MAP.JitoSOL.mint, JITOSOL_MINT);
    assert.equal(TOKEN_MAP.JitoSOL.image, JITOSOL_IMAGE);
    assert.deepEqual(
      TOKENS.filter((token) => token.image).map((token) => token.symbol),
      ["JitoSOL"],
    );
  });

  it("orders passed, pinned, market, then custom art and deduplicates", () => {
    assert.deepEqual(
      tokenMarkImageCandidates("JitoSOL", "https://example.com/passed.png", "https://example.com/market.png", "/custom.png"),
      ["https://example.com/passed.png", JITOSOL_IMAGE, "https://example.com/market.png", "/custom.png"],
    );
    assert.deepEqual(tokenMarkImageCandidates("JitoSOL", JITOSOL_IMAGE, JITOSOL_IMAGE, JITOSOL_IMAGE), [JITOSOL_IMAGE]);
  });

  it("keeps pinned art available after a broken passed image", () => {
    const candidates = tokenMarkImageCandidates("JitoSOL", "https://example.com/broken.png", null, null);
    assert.deepEqual(candidates, ["https://example.com/broken.png", JITOSOL_IMAGE]);

    const ui = read("../../components/vela/ui.tsx");
    assert.match(ui, /onError=\{\(\) => setCandidateIndex\(\(index\) => index \+ 1\)\}/);
    assert.match(ui, /const image = candidates\[candidateIndex\] \?\? null;/);
  });

  it("does not let unknown or copycat symbols inherit JitoSOL art", () => {
    for (const symbol of ["JitoSOL-Ab12", "jitosol", "JITOSOL", "UNKNOWN", "constructor", "toString"]) {
      assert.deepEqual(tokenMarkImageCandidates(symbol, null, null, null), [], symbol);
    }
  });

  it("replaces coin detail's hardcoded J with the shared JitoSOL mark", () => {
    const detail = read("../../components/vela/coin-detail.tsx");
    assert.match(detail, /<TokenMark symbol="JitoSOL" borderClassName="border-\[#e0b86a\]\/50" \/>/);
    assert.doesNotMatch(detail, />J<\/span>/);
    assert.match(detail, /Stake SOL with Jito/);
    assert.match(detail, /Practice · simulated JitoSOL/);
    assert.match(detail, /JitoSOL liquid staking/);
  });

  it("records the exact local asset bytes and nominative-use notice", () => {
    const svg = readFileSync(new URL("../../../public/tokens/jitosol-v1.svg", import.meta.url), "utf8");
    const embedded = svg.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/);
    assert.ok(embedded, "SVG embeds the exact PNG bytes");
    const asset = Buffer.from(embedded[1]!, "base64");
    assert.equal(createHash("sha256").update(asset).digest("hex"), JITOSOL_SHA256);
    assert.equal(asset.readUInt32BE(16), 256);
    assert.equal(asset.readUInt32BE(20), 256);

    const notices = read("../../../THIRD_PARTY_NOTICES.md");
    assert.match(notices, /public\/tokens\/jitosol-v1\.svg/);
    assert.match(notices, /storage\.googleapis\.com\/token-metadata\/JitoSOL-256\.png/);
    assert.match(notices, new RegExp(JITOSOL_MINT));
    assert.match(notices, /Retrieved 2026-12-30/);
    assert.match(notices, /Jito Foundation material/);
    assert.match(notices, /nominative identification/);
    assert.match(notices, /No partnership, sponsorship, approval,\s+endorsement/);
  });
});
