import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_XCHAIN_TARGET, XCHAIN_CHAINS, XCHAIN_TARGET_IDS, XCHAIN_TARGETS, isXchainTarget, matchOtherChainCoins, matchTonCoins, parseXchainTarget, targetChain, targetLabel, targetSymbol, targetsOnChain } from "./xchain-targets.ts";
import { XCHAIN_TO, validateXchainRecipient } from "./xchain.ts";

const ids = (q: string) => matchTonCoins(q).map((t) => t.id);

describe("xchain targets whitelist", () => {
  it("is exactly the verified Instaswap ids, with GRAM the default", () => {
    assert.deepEqual([...XCHAIN_TARGET_IDS], ["ton.gram", "ton.ton", "ton.usdt", "eth.eth", "eth.usdc", "eth.usdt", "bsc.bnb", "bsc.usdt", "bsc.usdc", "btc.btc", "base.eth"]);
    for (const id of XCHAIN_TARGET_IDS) assert.equal(XCHAIN_TARGETS[id].chain, id.split(".")[0], id);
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
    assert.equal(parseXchainTarget("ETH.USDT"), "eth.usdt");
    assert.equal(parseXchainTarget("btc.btc"), "btc.btc");
    for (const bad of ["sol.sol", "ton.not", "eth.dai", "tron.usdt", "base.usdc", "bsc.eth", "ton", "eth", 5, {}, ["ton.ton"]]) assert.equal(parseXchainTarget(bad), null, String(bad));
    assert.equal(isXchainTarget("ton.gram"), true);
    assert.equal(isXchainTarget("ton.GRAM"), false);
  });

  it("names a stored target, falling back to GRAM for old swaps", () => {
    assert.equal(targetSymbol("ton.ton"), "TON");
    assert.equal(targetSymbol("ton.usdt"), "USDT");
    assert.equal(targetSymbol(undefined), "GRAM");
    assert.equal(targetSymbol("junk"), "GRAM");
    assert.equal(targetChain(undefined).id, "ton");
    assert.equal(targetLabel("eth.usdt"), "USDT on Ethereum");
    assert.equal(targetLabel("bsc.bnb"), "BNB on BNB Chain");
    assert.equal(targetLabel("base.eth"), "ETH on Base");
    assert.equal(targetLabel("btc.btc"), "BTC on Bitcoin");
  });

  it("groups targets by network", () => {
    assert.deepEqual(targetsOnChain("eth").map((t) => t.id), ["eth.eth", "eth.usdc", "eth.usdt"]);
    assert.deepEqual(targetsOnChain("bsc").map((t) => t.id), ["bsc.bnb", "bsc.usdt", "bsc.usdc"]);
    assert.deepEqual(targetsOnChain("btc").map((t) => t.id), ["btc.btc"]);
    assert.deepEqual(targetsOnChain("base").map((t) => t.id), ["base.eth"]);
    assert.equal(XCHAIN_CHAINS.base.addressKind, "evm");
    assert.equal(XCHAIN_CHAINS.btc.addressKind, "btc");
  });

  it("checks the recipient for the target's network", () => {
    const EVM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
    const TON = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
    const BTC = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
    assert.deepEqual(validateXchainRecipient("eth.eth", ` ${EVM} `), { ok: true, address: EVM, needsServerCheck: true });
    assert.deepEqual(validateXchainRecipient("bsc.usdt", EVM.toLowerCase()), { ok: true, address: EVM.toLowerCase(), needsServerCheck: false });
    assert.deepEqual(validateXchainRecipient("btc.btc", BTC.toUpperCase()), { ok: true, address: BTC, needsServerCheck: false });
    assert.equal(validateXchainRecipient("btc.btc", "bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297").ok, true, "taproot (BIP350 vector)");
    assert.deepEqual(validateXchainRecipient("ton.gram", TON), { ok: true, address: TON, needsServerCheck: false });
    for (const [to, v] of [["eth.eth", TON], ["eth.eth", BTC], ["btc.btc", EVM], ["ton.ton", EVM], ["base.eth", "0x123"], ["btc.btc", "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyv"], ["btc.btc", "bc1QCR8te4kr609gcawutmrza0j4xv80jy8z306fyu"]] as const)
      assert.equal(validateXchainRecipient(to, v).ok, false, `${to} ${v}`);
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
    for (const q of ["", " ", "t", "g", "grams", "tony", "tonyx", "gramz", "usdc", "sol", "eth", "btc"]) assert.deepEqual(ids(q), [], q);
  });
});

describe("matchOtherChainCoins", () => {
  const other = (q: string) => matchOtherChainCoins(q).map((t) => t.id);
  it("finds ETH, BNB, BTC and the stablecoins, labelled by network", () => {
    assert.deepEqual(other("eth"), ["eth.eth", "base.eth", "eth.usdc", "eth.usdt"], "exact symbol first, then Ethereum stablecoins");
    assert.deepEqual(other("ethereum"), ["eth.eth", "eth.usdc", "eth.usdt"]);
    assert.deepEqual(other("bnb"), ["bsc.bnb", "bsc.usdt", "bsc.usdc"]);
    assert.deepEqual(other("btc"), ["btc.btc"]);
    assert.deepEqual(other("Bitcoin"), ["btc.btc"]);
    assert.deepEqual(other("usdt"), ["eth.usdt", "bsc.usdt"]);
    assert.deepEqual(other("usdc"), ["eth.usdc", "bsc.usdc"]);
    assert.deepEqual(other("base"), ["base.eth"]);
  });
  it("never returns TON coins and ignores short or unrelated queries", () => {
    for (const q of ["", "e", "ton", "gram", "sol", "bonk", "ethx"]) assert.deepEqual(other(q), [], q);
  });
});
