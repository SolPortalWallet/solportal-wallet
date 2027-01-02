// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Buffer } from "buffer";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import {
  buildSplSendTx, checkSplSendCap, checkSplSendTx, formatUnits, parseSplMint, parseSplTokenAccount,
  parseUnits, splSendAsset, splSendEligible, splSendGatedReason, splSourceAta, splTransferFee, validateSplDestination, SPL_SEND_GATED, SPL_SEND_REGISTRY,
  type SplSendIntent, type SplSendPlan,
} from "@/lib/vela/spl-send";
import { coinDetailDoors } from "@/lib/vela/coin-detail";
import { mapJupiterSearch } from "@/lib/vela/token-picker";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const from = Keypair.generate().publicKey.toBase58();
const to = Keypair.generate().publicKey.toBase58();
const asset = splSendAsset(USDC)!;
const intent: SplSendIntent = { asset, from, destination: to, amountUnits: 10_000n, expiresAtMs: Date.now() + 60_000 };
const destAta = validateSplDestination(intent);
assert.equal(destAta.ok, true);
const plan: SplSendPlan = {
  intent, sourceAta: splSourceAta(asset, from).toBase58(),
  destinationAta: destAta.ok ? destAta.value.ata.toBase58() : "", createDestinationAta: true,
  units: 60_000, microLamports: 10_000,
};
const blockhash = Keypair.generate().publicKey.toBase58();

function mintData(decimals: number, exts: Array<[number, Buffer]> = []): Buffer {
  if (!exts.length) { const b = Buffer.alloc(82); b[44] = decimals; b[45] = 1; return b; }
  const parts = exts.map(([t, v]) => { const h = Buffer.alloc(4); h.writeUInt16LE(t, 0); h.writeUInt16LE(v.length, 2); return Buffer.concat([h, v]); });
  const b = Buffer.concat([Buffer.alloc(166), ...parts]);
  b[44] = decimals; b[45] = 1; b[165] = 1;
  return b;
}
function tokenData(mint: string, owner: string, amount: bigint, state = 1): Buffer {
  const b = Buffer.alloc(165);
  new PublicKey(mint).toBuffer().copy(b, 0);
  new PublicKey(owner).toBuffer().copy(b, 32);
  b.writeBigUInt64LE(amount, 64);
  b[108] = state;
  return b;
}

describe("spl send registry eligibility", () => {
  it("pinned mints only; copycat/unpriced/native get no door", () => {
    assert.equal(splSendEligible(USDC), true);
    assert.equal(splSendEligible(PYUSD), true);
    assert.equal(splSendEligible("So11111111111111111111111111111111111111112"), false);
    assert.equal(splSendEligible("8mQy1s2uSRri9uaibZRpw5F79QTpqevyou5tfBExtLqj"), false); // DEAD, price 0
    assert.equal(splSendEligible(Keypair.generate().publicKey.toBase58()), false);
    const doors = coinDetailDoors({ kind: "solana", mint: USDC, symbol: "USDC", name: "USD Coin", decimals: 6, icon: null, priceUsd: 1, change24hPct: null }, false);
    assert.equal(doors.move[0]!.action.kind, "send-spl");
    const copycat = coinDetailDoors({ kind: "solana", mint: Keypair.generate().publicKey.toBase58(), symbol: "USDC", name: "USD Coin", decimals: 6, icon: null, priceUsd: 1, change24hPct: null }, false);
    assert.equal(copycat.move[0]!.action.kind, "send-gated");
  });
  it("token-picker uses real Token-2022 program id", () => {
    const rows = mapJupiterSearch([{ id: PYUSD, symbol: "PYUSD", name: "PayPal USD", decimals: 6, tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }]);
    assert.equal(rows[0]!.token2022, true);
    const wrong = mapJupiterSearch([{ id: PYUSD, symbol: "PYUSD", name: "PayPal USD", decimals: 6, tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCxEnQuP7m3" }]);
    assert.equal(wrong[0]!.token2022, false);
  });
});

describe("spl send closed tx decode", () => {
  it("golden shape [CU limit, CU price, createATAIdempotent, transferChecked] passes", () => {
    const tx = buildSplSendTx(plan, blockhash, 100);
    assert.equal(tx.instructions.length, 4);
    assert.deepEqual(tx.instructions.map((i) => i.programId.toBase58()), [
      "ComputeBudget111111111111111111111111111111",
      "ComputeBudget111111111111111111111111111111",
      "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
      asset.programId,
    ]);
    const transfer = tx.instructions[3]!;
    assert.equal(transfer.data[0], 12);
    assert.equal(transfer.data.readBigUInt64LE(1), 10_000n);
    assert.equal(transfer.data[9], 6);
    checkSplSendTx(tx, plan);
    const noCreate = { ...plan, createDestinationAta: false };
    checkSplSendTx(buildSplSendTx(noCreate, blockhash, 100), noCreate);
  });
  it("extra leg / approve / burn / amount tamper refuse", () => {
    const extra = buildSplSendTx(plan, blockhash, 100);
    extra.add(SystemProgram.transfer({ fromPubkey: new PublicKey(from), toPubkey: new PublicKey(to), lamports: 1 }));
    assert.throws(() => checkSplSendTx(extra, plan));
    for (const disc of [4, 6, 8, 9, 15]) { // approve, setAuthority, burn, close, burnChecked
      const tx = buildSplSendTx(plan, blockhash, 100);
      tx.instructions[3] = new TransactionInstruction({ programId: new PublicKey(asset.programId), keys: tx.instructions[3]!.keys, data: Buffer.from([disc, 0, 0, 0, 0, 0, 0, 0, 0, 6]) });
      assert.throws(() => checkSplSendTx(tx, plan), Error, `disc ${disc}`);
    }
    const tampered = buildSplSendTx({ ...plan, intent: { ...intent, amountUnits: 10_001n } }, blockhash, 100);
    assert.throws(() => checkSplSendTx(tampered, plan));
    const wrongDest = buildSplSendTx(plan, blockhash, 100);
    wrongDest.instructions[3]!.keys[2] = { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true };
    assert.throws(() => checkSplSendTx(wrongDest, plan));
  });
});

describe("spl send cap dual lower-wins", () => {
  const now = 1_000_000;
  const price = (solPerUnit: number, atMs = now) => ({ solPerUnit, atMs });
  it("unit ceiling +1 refuses even when value fits; cap+1 value refuses", () => {
    // USDC ceiling 50; price tiny so value fits.
    assert.equal(checkSplSendCap({ asset, amountUnits: 50_000_001n, rentLamports: 0n, prices: [price(0.001), price(0.001)], nowMs: now }).ok, false);
    assert.equal(checkSplSendCap({ asset, amountUnits: 50_000_000n, rentLamports: 0n, prices: [price(0.001), price(0.001)], nowMs: now }).ok, true);
    // 10 USDC at 0.11 SOL each = 1.1 SOL value: over.
    assert.equal(checkSplSendCap({ asset, amountUnits: 10_000_000n, rentLamports: 0n, prices: [price(0.11), price(0.11)], nowMs: now }).ok, false);
    // Rent inside cap: value 0.999 + rent 0.002 SOL = over.
    assert.equal(checkSplSendCap({ asset, amountUnits: 9_990_000n, rentLamports: 2_000_000n, prices: [price(0.1), price(0.1)], nowMs: now }).ok, false);
  });
  it("stale/divergent/unpriced refuse; higher price wins", () => {
    assert.equal(checkSplSendCap({ asset, amountUnits: 1n, rentLamports: 0n, prices: [null, price(0.1)], nowMs: now }).ok, false);
    assert.equal(checkSplSendCap({ asset, amountUnits: 1n, rentLamports: 0n, prices: [price(0.1, now - 120_001), price(0.1)], nowMs: now }).ok, false);
    assert.equal(checkSplSendCap({ asset, amountUnits: 1n, rentLamports: 0n, prices: [price(0.1), price(0.12)], nowMs: now }).ok, false);
    const ok = checkSplSendCap({ asset, amountUnits: 1_000_000n, rentLamports: 0n, prices: [price(0.1), price(0.104)], nowMs: now });
    assert.equal(ok.ok && ok.value.solPerUnit, 0.104);
  });
});

describe("spl send destination rules", () => {
  it("self/mint/program/token-account refuse; off-curve needs ack", () => {
    assert.equal(validateSplDestination({ ...intent, destination: from }).ok, false);
    assert.equal(validateSplDestination({ ...intent, destination: USDC }).ok, false);
    assert.equal(validateSplDestination({ ...intent, destination: asset.programId }).ok, false);
    assert.equal(validateSplDestination({ ...intent, destination: plan.destinationAta }).ok, false);
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("x")], new PublicKey(asset.programId));
    assert.equal(validateSplDestination({ ...intent, destination: pda.toBase58() }).ok, false);
    assert.equal(validateSplDestination({ ...intent, destination: pda.toBase58(), offCurveAck: true }).ok, true);
  });
});

describe("spl mint/account policy", () => {
  const pyusd = splSendAsset(PYUSD)!;
  it("classic mint exact decimals/program only", () => {
    assert.equal(parseSplMint(asset.programId, mintData(6), asset).ok, true);
    assert.equal(parseSplMint(asset.programId, mintData(9), asset).ok, false);
    assert.equal(parseSplMint(pyusd.programId, mintData(6), asset).ok, false);
  });
  it("token-2022 refusals: hook set, permanent delegate, non-transferable, confidential, scaled, interest, paused, unknown, duplicate, malformed", () => {
    const hook = Buffer.alloc(64); Keypair.generate().publicKey.toBuffer().copy(hook, 32);
    assert.equal(parseSplMint(pyusd.programId, mintData(6, [[14, hook]]), pyusd).ok, false);
    assert.equal(parseSplMint(pyusd.programId, mintData(6, [[14, Buffer.alloc(64)]]), pyusd).ok, true);
    for (const t of [12, 9, 4, 16, 24, 25, 10, 99]) {
      assert.equal(parseSplMint(pyusd.programId, mintData(6, [[t, Buffer.alloc(32)]]), pyusd).ok, false, `ext ${t}`);
    }
    const paused = Buffer.alloc(33); paused[32] = 1;
    assert.equal(parseSplMint(pyusd.programId, mintData(6, [[26, paused]]), pyusd).ok, false);
    assert.equal(parseSplMint(pyusd.programId, mintData(6, [[18, Buffer.alloc(64)], [18, Buffer.alloc(64)]]), pyusd).ok, false);
    const malformed = mintData(6, [[18, Buffer.alloc(64)]]); malformed.writeUInt16LE(9999, 168);
    assert.equal(parseSplMint(pyusd.programId, malformed, pyusd).ok, false);
    const frozen = parseSplMint(pyusd.programId, mintData(6, [[6, Buffer.from([2])]]), pyusd);
    assert.equal(frozen.ok && frozen.value.defaultFrozen, true);
  });
  it("transfer fee exact by epoch, capped at maximum", () => {
    const fee = Buffer.alloc(108);
    fee.writeBigUInt64LE(10n, 72); fee.writeBigUInt64LE(5_000n, 80); fee.writeUInt16LE(100, 88); // older epoch10 1% max5000
    fee.writeBigUInt64LE(20n, 90); fee.writeBigUInt64LE(9_000n, 98); fee.writeUInt16LE(200, 106); // newer epoch20 2%
    const mint = parseSplMint(pyusd.programId, mintData(6, [[1, fee]]), pyusd);
    assert.equal(mint.ok, true);
    if (mint.ok) {
      assert.equal(splTransferFee(mint.value, 100_000n, 19n), 1_000n);
      assert.equal(splTransferFee(mint.value, 100_000n, 20n), 2_000n);
      assert.equal(splTransferFee(mint.value, 10_000_000n, 20n), 9_000n);
    }
  });
  it("token account: frozen/wrong mint/wrong program refuse", () => {
    assert.equal(parseSplTokenAccount(asset.programId, tokenData(USDC, from, 5n), asset).ok, true);
    assert.equal(parseSplTokenAccount(asset.programId, tokenData(USDC, from, 5n, 2), asset).ok, false);
    assert.equal(parseSplTokenAccount(asset.programId, tokenData(PYUSD, from, 5n), asset).ok, false);
    assert.equal(parseSplTokenAccount(pyusd.programId, tokenData(USDC, from, 5n), asset).ok, false);
  });
});

describe("spl amount parse/format", () => {
  it("exact bigint, over-precise refuses", () => {
    assert.equal(parseUnits("0.01", 6), 10_000n);
    assert.equal(parseUnits("1.0000001", 6), null);
    assert.equal(parseUnits("0", 6), null);
    assert.equal(formatUnits(10_000n, 6), "0.01");
    assert.equal(formatUnits(50_000_000n, 6), "50");
  });
});

describe("market send groups: all actual Market Solana coins", () => {
  // Web ECOSYSTEM board Jupiter-verified top 30, census 2026-12-31.
  const marketTop30: Array<[string, string]> = [
    ["SOL", "So11111111111111111111111111111111111111112"], ["USDC", USDC],
    ["USDT", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"],
    ["PUMP", "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn"],
    ["USDGO", "72puLt71H93Z9CzHuBRTwFpL4TG3WZUhnoCC7p8gxigu"],
    ["JUP", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"], ["PYUSD", PYUSD],
    ["JLP", "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4"],
    ["JitoSOL", "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn"],
    ["GOHOME", "2Wu1g2ft7qZHfTpfzP3wLdfPeV1is4EwQ3CXBfRYAciD"],
    ["BNSOL", "BNso1VUJnh4zcfpZa6986Ea66P6TCp59hvtNJ8b1X85"],
    ["RENDER", "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof"],
    ["USD1", "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB"],
    ["PST", "59obFNBzyTBGowrkif5uK7ojS58vsuWz3ZCvg6tfZAGw"],
    ["RAY", "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R"],
    ["GRASS", "Grass7B4RdKfBCjTKgSqnXkqjwiGvQyFbuSCUJr3XXjs"],
    ["USDG", "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH"],
    ["PYTH", "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3"],
    ["JupSOL", "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v"],
    ["YZY", "DrZ26cKJDksVRWib3DVVsjo9eeXccc7hKhDJviiYEEZY"],
    ["TRUMP", "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN"],
    ["PENGU", "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv"],
    ["USDe", "DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT"],
    ["jlUSDC", "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D"],
    ["ONyc", "5Y8NV33Vv7WbnLfq3zBcKSdYPrk7g2KoiQoe7M2tcxp5"],
    ["OUSD", "ousd2mJsPEckLHcSCDxyKD7NDGARZcfLbDZkKiatYHB"],
    ["cbBTC", "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij"],
    ["USX", "6FrrzDk5mQARGc1TDYoyVnSyRdds1t4PbtohCD6p3tgG"],
    ["sUSDai", "sUSDai6Y3GxysDEtA9BVcEFTaog6UZpYUVxJiMhAKYE"],
    ["BONK", "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"],
  ];
  it("every Market coin is sendable, native SOL, or gated with a reason", () => {
    assert.equal(marketTop30.length, 30);
    for (const [symbol, mint] of marketTop30) {
      if (symbol === "SOL") continue; // native send door, not SPL
      const eligible = splSendEligible(mint);
      const reason = splSendGatedReason(mint);
      assert.ok(eligible !== (reason !== null), `${symbol}: exactly one of eligible/gated`);
      const door = coinDetailDoors({ kind: "solana", mint, symbol, name: symbol, decimals: 6, icon: null, priceUsd: 1, change24hPct: null }, false);
      assert.equal(door.move[0]!.action.kind, eligible ? "send-spl" : "send-gated", symbol);
      if (reason) assert.match(door.move[0]!.reason ?? "", /isn't offered yet/, symbol);
      const copycat = coinDetailDoors({ kind: "solana", mint: Keypair.generate().publicKey.toBase58(), symbol, name: symbol, decimals: 6, icon: null, priceUsd: 1, change24hPct: null }, false);
      assert.equal(copycat.move[0]!.action.kind, "send-gated", `${symbol} copycat gated`);
    }
    assert.deepEqual(SPL_SEND_GATED.map((r) => r.symbol), ["USDGO", "BNSOL", "USDG", "jlUSDC", "OUSD", "sUSDai"]);
  });
  it("non-Market Batch-1 additions removed; registry is Market-only in batches", () => {
    for (const mint of ["KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS", "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE"])
      assert.equal(splSendEligible(mint), false, mint);
    const marketMints = new Set(marketTop30.map(([, mint]) => mint));
    // Batch 5 is Joe-pinned Market coins beyond the top 30 (2027-01-02).
    for (const mint of ["9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump", "5UUH9RTDiSpq6HKS6bp4NdU9PNJpXRXuiw6ShBTBhgH2", "9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump"])
      marketMints.add(mint);
    for (const row of SPL_SEND_REGISTRY) assert.ok(marketMints.has(row.mint), `${row.symbol} in Market`);
    assert.deepEqual([...new Set(SPL_SEND_REGISTRY.map((r) => r.batch))], [1, 2, 3, 4, 5]);
    assert.equal(splSendAsset("pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn")?.programId, "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
    assert.equal(splSendAsset("cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij")?.unitCeiling, 120_000n);
  });
  it("unit ceiling binds registry coins even when value fits", () => {
    const now = 2_000_000;
    const ray = splSendAsset("4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R")!;
    const price = { solPerUnit: 0.0001, atMs: now };
    assert.equal(checkSplSendCap({ asset: ray, amountUnits: 50_000_001n, rentLamports: 0n, prices: [price, price], nowMs: now }).ok, false);
    assert.equal(checkSplSendCap({ asset: ray, amountUnits: 50_000_000n, rentLamports: 0n, prices: [price, price], nowMs: now }).ok, true);
  });
});
