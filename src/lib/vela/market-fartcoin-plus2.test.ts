// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * FARTCOIN + TROLL + ANSEM pinned Solana Market coins (Joe, 2027-01-02:
 * "Add fart coin and find 2 more to add"). Exact mints verified live
 * 2027-01-02: Jupiter verified, no mint/freeze authority; FARTCOIN/TROLL
 * classic SPL, ANSEM Token-2022 with metadataPointer+tokenMetadata only.
 * Copycat mints wearing these symbols get no row, no logo, no door.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { Buffer } from "buffer";
import { Keypair } from "@solana/web3.js";
import { PINNED_SOLANA_MARKET_COINS, pinnedSolanaMarketCoin } from "@/lib/vela/pinned-solana-market";
import { parseJupiterVerifiedTop30 } from "@/lib/vela/ecosystem-top30";
import { checkSplSendCap, parseSplMint, splSendAsset, splSendEligible } from "@/lib/vela/spl-send";
import { sendPickerMintLogo } from "@/lib/vela/send-picker";
import { coinDetailDoors } from "@/lib/vela/coin-detail";
import { mainnetPortfolio } from "@/lib/vela/mainnet-portfolio";

const FARTCOIN = "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump";
const TROLL = "5UUH9RTDiSpq6HKS6bp4NdU9PNJpXRXuiw6ShBTBhgH2";
const ANSEM = "9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump";
const SPL = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
// Jupiter token-icon webp bytes, fetched 2027-01-02; the icon URL itself is
// content-addressed by this hash, so a silent logo swap fails here.
const LOGO_WEBP_SHA256: Record<string, string> = {
  [FARTCOIN]: "9143de2479fd1d3cb732b764234b75fd68a505993b7ff091d20eace5147452d2",
  [TROLL]: "d156878cdc5d1ed967323d5ac73de0c4618d0c7b5d25dffefa5f585a8ab05662",
  [ANSEM]: "510af3dbeae5584cb642ce07f7ffd3cb856999e54df4dad0182944e898687d51",
};
const LOGO_SVG_SHA256: Record<string, string> = {
  [FARTCOIN]: "5a516e03a0f80b1438f00237079fb480e7d4cf69616eb129ea996269945757fa",
  [TROLL]: "e9013b96c8260946259df39518762d82c8830807f9f33e3bbe79c82c290f50a8",
  [ANSEM]: "755f525161ada6ce325acd9a9ff84f37598791004d4415a40cd274f93a2e8102",
};

function jupRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: Keypair.generate().publicKey.toBase58(), symbol: "XYZ", name: "XYZ Coin", decimals: 6,
    isVerified: true, usdPrice: 1, mcap: 1_000_000, liquidity: 100_000, icon: "https://example.com/x.webp",
    stats1h: { priceChange: 1, buyVolume: 30, sellVolume: 10, numBuys: 3, numSells: 1 },
    stats24h: { priceChange: -2, buyVolume: 300, sellVolume: 100, numBuys: 30, numSells: 10 },
    ...over,
  };
}
function mintData(decimals: number, exts: Array<[number, Buffer]> = []): Buffer {
  if (!exts.length) { const b = Buffer.alloc(82); b[44] = decimals; b[45] = 1; return b; }
  const parts = exts.map(([t, v]) => { const h = Buffer.alloc(4); h.writeUInt16LE(t, 0); h.writeUInt16LE(v.length, 2); return Buffer.concat([h, v]); });
  const b = Buffer.concat([Buffer.alloc(166), ...parts]);
  b[44] = decimals; b[45] = 1; b[165] = 1;
  return b;
}

describe("FARTCOIN/TROLL/ANSEM pinned identity", () => {
  it("exact mints, symbols, decimals, programs and ceilings are pinned", () => {
    assert.deepEqual(PINNED_SOLANA_MARKET_COINS.map((c) => c.mint), [FARTCOIN, TROLL, ANSEM]);
    // Ceilings sized near 1 SOL ($57.41 on 2027-01-02): FARTCOIN 900 x $0.0635,
    // TROLL 2,000 x $0.0266, ANSEM 3,500 x $0.0155. The 1 SOL-equivalent cap
    // still binds below the ceiling when prices move.
    const want: Record<string, { symbol: string; programId: string; ceiling: bigint }> = {
      [FARTCOIN]: { symbol: "FARTCOIN", programId: SPL, ceiling: 900_000_000n },
      [TROLL]: { symbol: "TROLL", programId: SPL, ceiling: 2_000_000_000n },
      [ANSEM]: { symbol: "ANSEM", programId: T22, ceiling: 3_500_000_000n },
    };
    for (const mint of [FARTCOIN, TROLL, ANSEM]) {
      const asset = splSendAsset(mint);
      assert.ok(asset, mint);
      assert.equal(asset.symbol, want[mint]!.symbol);
      assert.equal(asset.decimals, 6);
      assert.equal(asset.programId, want[mint]!.programId);
      assert.equal(asset.unitCeiling, want[mint]!.ceiling);
      assert.equal(pinnedSolanaMarketCoin(mint)?.symbol, want[mint]!.symbol);
    }
  });
  it("copycat mint with the same symbol gets no asset, logo or door", () => {
    const copycat = Keypair.generate().publicKey.toBase58();
    assert.equal(splSendEligible(copycat), false);
    assert.equal(pinnedSolanaMarketCoin(copycat), null);
    assert.equal(sendPickerMintLogo(copycat), null);
    const doors = coinDetailDoors(
      { kind: "solana", mint: copycat, symbol: "FARTCOIN", name: "Fartcoin", decimals: 6, icon: null, priceUsd: 0.06, change24hPct: null }, false);
    assert.equal(doors.move[0]!.action.kind, "send-gated");
    assert.equal(doors.move.some((d) => d.action.kind === "send-by-link"), false);
  });
  it("coin detail: Send + Receive open, no claim-link door for these three", () => {
    for (const [mint, symbol] of [[FARTCOIN, "FARTCOIN"], [TROLL, "TROLL"], [ANSEM, "ANSEM"]] as const) {
      const doors = coinDetailDoors(
        { kind: "solana", mint, symbol, name: symbol, decimals: 6, icon: null, priceUsd: 0.05, change24hPct: null }, false);
      assert.equal(doors.move[0]!.action.kind, "send-spl", symbol);
      assert.equal(doors.move[1]!.action.kind, "receive", symbol);
      assert.equal(doors.move.some((d) => d.action.kind === "send-by-link"), false, symbol);
    }
  });
  it("real logos are hash-pinned local files keyed by exact mint", () => {
    for (const mint of [FARTCOIN, TROLL, ANSEM]) {
      const path = `/tokens/market/${mint}.svg`;
      assert.equal(sendPickerMintLogo(mint), path);
      assert.equal(pinnedSolanaMarketCoin(mint)?.icon, path);
      const svg = readFileSync(new URL(`../../../public${path}`, import.meta.url), "utf8");
      assert.equal(createHash("sha256").update(svg).digest("hex"), LOGO_SVG_SHA256[mint], mint);
      const b64 = /base64,([A-Za-z0-9+/=]+)/.exec(svg)?.[1] ?? "";
      assert.equal(createHash("sha256").update(Buffer.from(b64, "base64")).digest("hex"), LOGO_WEBP_SHA256[mint], mint);
      assert.doesNotMatch(svg, /<script|on\w+=|href="(?!data:image\/webp)/, "inert wrapper");
    }
  });
});

describe("FARTCOIN/TROLL/ANSEM guaranteed Market row", () => {
  it("pinned rows list beyond the top 30 with feed stats and pinned logo", () => {
    const filler = Array.from({ length: 35 }, (_, i) =>
      jupRow({ symbol: `FILL${i}`, mcap: 5_000_000_000 - i * 1_000_000, liquidity: 50_000_000 }));
    const coins = parseJupiterVerifiedTop30([
      ...filler,
      jupRow({ id: FARTCOIN, symbol: "Fartcoin", name: "Fartcoin", mcap: 63_000_000, liquidity: 2_000_000, usdPrice: 0.0635 }),
      jupRow({ id: TROLL, symbol: "TROLL", name: "TROLL", mcap: 26_000_000, liquidity: 1_000_000, usdPrice: 0.0266 }),
      jupRow({ id: ANSEM, symbol: "ANSEM", name: "The Black Bull", mcap: 15_000_000, liquidity: 600_000, usdPrice: 0.0155 }),
    ]);
    assert.equal(coins.length, 33);
    for (const [mint, symbol, price] of [[FARTCOIN, "FARTCOIN", 0.0635], [TROLL, "TROLL", 0.0266], [ANSEM, "ANSEM", 0.0155]] as const) {
      const row = coins.find((c) => c.address === mint);
      assert.ok(row, symbol);
      assert.equal(row.symbol, symbol);
      assert.equal(row.priceUsd, price);
      assert.equal(row.image, `/tokens/market/${mint}.svg`);
      assert.equal(row.decimals, 6);
      assert.equal(row.verified, true);
    }
    assert.deepEqual(coins.map((c) => c.rank), Array.from({ length: 33 }, (_, i) => i));
  });
  it("feed miss still lists all three as honest dash rows; copycat never lists", () => {
    const copycat = Keypair.generate().publicKey.toBase58();
    const coins = parseJupiterVerifiedTop30([
      jupRow({ id: copycat, symbol: "FARTCOIN", name: "Fartcoin", mcap: 900_000_000, liquidity: 5_000_000 }),
      jupRow({ symbol: "USDC", mcap: 50_000_000_000, liquidity: 300_000_000 }),
    ]);
    const fart = coins.filter((c) => c.symbol.toLowerCase() === "fartcoin");
    assert.equal(fart.length, 1, "one FARTCOIN row and it is the pinned mint");
    assert.equal(fart[0]!.address, FARTCOIN);
    assert.equal(fart[0]!.priceUsd, null, "dash, never the copycat price");
    assert.equal(coins.some((c) => c.address === copycat), false);
    for (const mint of [TROLL, ANSEM]) {
      const row = coins.find((c) => c.address === mint);
      assert.ok(row, mint);
      assert.equal(row.priceUsd, null);
      assert.equal(row.marketCapUsd, null);
      assert.equal(row.image, `/tokens/market/${mint}.svg`);
    }
  });
  it("unverified or bad-row pinned feed data dashes instead of borrowing stats", () => {
    const coins = parseJupiterVerifiedTop30([
      jupRow({ symbol: "USDC", mcap: 50_000_000_000, liquidity: 300_000_000 }),
      jupRow({ id: ANSEM, symbol: "ANSEM", isVerified: false, mcap: 15_000_000, liquidity: 600_000, usdPrice: 0.0155 }),
    ]);
    const row = coins.find((c) => c.address === ANSEM);
    assert.ok(row);
    assert.equal(row.priceUsd, null);
  });
});

describe("FARTCOIN/TROLL/ANSEM send caps and mint gate", () => {
  const now = 1_000_000;
  const price = (solPerUnit: number, atMs = now) => ({ solPerUnit, atMs });
  it("dual cap: ceiling+1 and value over 1 SOL refuse; stale/unpriced refuse", () => {
    for (const mint of [FARTCOIN, TROLL, ANSEM]) {
      const asset = splSendAsset(mint)!;
      assert.equal(checkSplSendCap({ asset, amountUnits: asset.unitCeiling + 1n, rentLamports: 0n, prices: [price(0.0001), price(0.0001)], nowMs: now }).ok, false, mint);
      assert.equal(checkSplSendCap({ asset, amountUnits: asset.unitCeiling, rentLamports: 0n, prices: [price(0.0001), price(0.0001)], nowMs: now }).ok, true, mint);
      // Half the ceiling priced over 1 SOL of value refuses on value alone.
      assert.equal(checkSplSendCap({ asset, amountUnits: asset.unitCeiling / 2n, rentLamports: 0n, prices: [price(0.01), price(0.01)], nowMs: now }).ok, false, mint);
      assert.equal(checkSplSendCap({ asset, amountUnits: 1n, rentLamports: 0n, prices: [null, price(0.001)], nowMs: now }).ok, false, mint);
      assert.equal(checkSplSendCap({ asset, amountUnits: 1n, rentLamports: 0n, prices: [price(0.001, now - 120_001), price(0.001)], nowMs: now }).ok, false, mint);
    }
  });
  it("classic SPL mints refuse live mint/freeze authority and wrong shape", () => {
    for (const mint of [FARTCOIN, TROLL]) {
      const asset = splSendAsset(mint)!;
      assert.equal(parseSplMint(SPL, mintData(6), asset).ok, true, mint);
      const mintAuth = mintData(6); mintAuth[0] = 1;
      assert.equal(parseSplMint(SPL, mintAuth, asset).ok, false, `${mint} mint authority`);
      const freezeAuth = mintData(6); freezeAuth[46] = 1;
      assert.equal(parseSplMint(SPL, freezeAuth, asset).ok, false, `${mint} freeze authority`);
      assert.equal(parseSplMint(T22, mintData(6), asset).ok, false, `${mint} wrong program`);
      assert.equal(parseSplMint(SPL, mintData(9), asset).ok, false, `${mint} wrong decimals`);
    }
  });
  it("ANSEM admits metadata-only Token-2022 and refuses every dangerous extension", () => {
    const asset = splSendAsset(ANSEM)!;
    const meta = mintData(6, [[18, Buffer.alloc(64)], [19, Buffer.alloc(80)]]);
    assert.equal(parseSplMint(T22, meta, asset).ok, true, "metadataPointer+tokenMetadata");
    const fee = Buffer.alloc(108); fee.writeUInt16LE(50, 72 + 16); // older schedule 0.5%
    const feeNewer = Buffer.alloc(108); feeNewer.writeUInt16LE(50, 90 + 16);
    const hook = Buffer.alloc(64); hook[32] = 1; // hook program set
    const cases: Array<[string, Buffer]> = [
      ["nonzero transfer fee (older)", mintData(6, [[1, fee]])],
      ["nonzero transfer fee (newer)", mintData(6, [[1, feeNewer]])],
      ["transfer hook set", mintData(6, [[14, hook]])],
      ["permanent delegate", mintData(6, [[12, Buffer.alloc(32)]])],
      ["non-transferable", mintData(6, [[9, Buffer.alloc(0)]])],
      ["confidential", mintData(6, [[4, Buffer.alloc(65)]])],
      ["pausable", mintData(6, [[26, Buffer.alloc(33)]])],
      ["default frozen", mintData(6, [[6, Buffer.from([2])]])],
      ["scaled UI", mintData(6, [[25, Buffer.alloc(17)]])],
      ["interest-bearing", mintData(6, [[10, Buffer.alloc(52)]])],
      ["unknown extension", mintData(6, [[99, Buffer.alloc(4)]])],
      ["duplicate extension", mintData(6, [[18, Buffer.alloc(64)], [18, Buffer.alloc(64)]])],
    ];
    for (const [label, data] of cases) assert.equal(parseSplMint(T22, data, asset).ok, false, label);
    const freezeAuth = mintData(6, [[18, Buffer.alloc(64)]]); freezeAuth[46] = 1;
    assert.equal(parseSplMint(T22, freezeAuth, asset).ok, false, "live freeze authority");
    const mintAuth = mintData(6, [[18, Buffer.alloc(64)]]); mintAuth[0] = 1;
    assert.equal(parseSplMint(T22, mintAuth, asset).ok, false, "live mint authority");
    assert.equal(parseSplMint(SPL, mintData(6), asset).ok, false, "wrong program");
  });
});

describe("FARTCOIN/TROLL/ANSEM Home balance detection", () => {
  it("a held balance lists with pinned name/logo; copycat holding keeps its own identity", () => {
    const copycat = Keypair.generate().publicKey.toBase58();
    const portfolio = mainnetPortfolio({
      solLamports: 1_000_000_000,
      sol: { priceUsd: 57.41, icon: null, change24hPct: null },
      tokens: [
        { account: "a1", mint: FARTCOIN, amountRaw: "100000000", uiAmount: 100, decimals: 6 },
        { account: "a2", mint: ANSEM, amountRaw: "500000000", uiAmount: 500, decimals: 6 },
        { account: "a3", mint: copycat, amountRaw: "100000000", uiAmount: 100, decimals: 6 },
      ],
      meta: {
        [FARTCOIN]: { symbol: "Fartcoin", name: "Fartcoin", icon: "https://example.com/remote.webp", priceUsd: 0.0635 },
        [copycat]: { symbol: "FARTCOIN", name: "Fartcoin", icon: "https://example.com/copy.webp", priceUsd: 0.01 },
      },
    });
    const fart = portfolio.rows.find((r) => r.mint === FARTCOIN);
    assert.ok(fart);
    assert.equal(fart.symbol, "FARTCOIN");
    assert.equal(fart.icon, `/tokens/market/${FARTCOIN}.svg`);
    assert.equal(fart.usd, 100 * 0.0635);
    const ansem = portfolio.rows.find((r) => r.mint === ANSEM);
    assert.ok(ansem, "held ANSEM is never invisible even with no meta");
    assert.equal(ansem.symbol, "ANSEM");
    assert.equal(ansem.name, "The Black Bull");
    assert.equal(ansem.icon, `/tokens/market/${ANSEM}.svg`);
    assert.equal(ansem.usd, null, "unpriced held dashes, never a guess");
    const copy = portfolio.rows.find((r) => r.mint === copycat);
    assert.ok(copy);
    assert.notEqual(copy.icon, `/tokens/market/${FARTCOIN}.svg`);
  });
});
