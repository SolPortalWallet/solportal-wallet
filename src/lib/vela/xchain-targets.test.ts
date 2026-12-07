import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_XCHAIN_TARGET, XCHAIN_TARGET_IDS, XCHAIN_TARGETS, isXchainTarget, matchTonCoins, parseXchainTarget, targetSymbol } from "./xchain-targets.ts";
import { XCHAIN_TO } from "./xchain.ts";

const ids = (q: string) => matchTonCoins(q).map((t) => t.id);

describe("xchain targets whitelist", () => {
  it("is exactly GRAM, TON and USDT on TON, with GRAM the default", () => {
    assert.deepEqual([...XCHAIN_TARGET_IDS], ["ton.gram", "ton.ton", "ton.usdt"]);
    assert.equal(DEFAULT_XCHAIN_TARGET, "ton.gram");
    assert.equal(XCHAIN_TO, "ton.gram", "back-compat export unchanged");
    for (const id of XCHAIN_TARGET_IDS) assert.equal(XCHAIN_TARGETS[id].id, id);
  });

  it("parses request targets: missing -> GRAM, whitelisted -> itself, anything else -> null", () => {
    assert.equal(parseXchainTarget(undefined), "ton.gram");
    assert.equal(parseXchainTarget(null), "ton.gram");
    assert.equal(parseXchainTarget(""), "ton.gram");
    assert.equal(parseXchainTarget("ton.ton"), "ton.ton");
    assert.equal(parseXchainTarget(" TON.USDT "), "ton.usdt");
    for (const bad of ["sol.sol", "ton.not", "eth.usdt", "ton", 5, {}, ["ton.ton"]]) assert.equal(parseXchainTarget(bad), null, String(bad));
    assert.equal(isXchainTarget("ton.gram"), true);
    assert.equal(isXchainTarget("ton.GRAM"), false);
  });

  it("names a stored target, falling back to GRAM for old swaps", () => {
    assert.equal(targetSymbol("ton.ton"), "TON");
    assert.equal(targetSymbol("ton.usdt"), "USDT");
    assert.equal(targetSymbol(undefined), "GRAM");
    assert.equal(targetSymbol("junk"), "GRAM");
  });
});

describe("matchTonCoins", () => {
  it("finds the real TON coins by symbol, name or alias", () => {
    assert.deepEqual(ids("ton"), ["ton.ton"]);
    assert.deepEqual(ids("TONCOIN"), ["ton.ton"]);
    assert.deepEqual(ids("gram"), ["ton.gram"]);
    assert.deepEqual(ids("$GRAM"), ["ton.gram"]);
    assert.deepEqual(ids("usdt"), ["ton.usdt"]);
    assert.deepEqual(ids("tether"), ["ton.usdt"]);
    assert.deepEqual(ids("usdt  on ton"), ["ton.usdt"]);
    assert.deepEqual(ids("gr"), ["ton.gram"]);
  });

  it("ignores one-letter queries and longer lookalike words", () => {
    for (const q of ["", " ", "t", "g", "grams", "tony", "tonyx", "gramz", "usdc", "sol"]) assert.deepEqual(ids(q), [], q);
  });
});
