// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_XCHAIN_TARGET, TON_ONLY_XCHAIN_ID, XCHAIN_CHAINS, XCHAIN_TARGET_IDS, XCHAIN_TARGETS, chainForXchainId, destinationForTarget, isXchainTarget, matchOtherChainCoins, matchTonCoins, parseXchainTarget, parseXchainToId, resolveXchainTo, targetChain, targetLabel, targetSymbol, targetsOnChain, xchainPanelDestination, xchainPanelIdAllowed } from "./xchain-targets.ts";
import { XCHAIN_TO, validateXchainRecipient } from "./xchain.ts";

const ids = (q: string) => matchTonCoins(q).map((t) => t.id);

describe("xchain targets whitelist", () => {
  it("is exactly the verified Instaswap ids, with GRAM the default", () => {
    assert.deepEqual([...XCHAIN_TARGET_IDS], ["ton.gram", "ton.ton", "ton.usdt", "eth.eth", "eth.usdc", "eth.usdt", "bsc.bnb", "bsc.usdt", "bsc.usdc", "bsc.aster", "bsc.cake", "bsc.twt", "btc.btc"]);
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
    assert.equal(targetSymbol("ton.ton"), "GRAM");
    assert.equal(targetSymbol("ton.usdt"), "USDT");
    assert.equal(targetSymbol(undefined), "GRAM");
    assert.equal(targetSymbol("junk"), "GRAM");
    assert.equal(targetChain(undefined).id, "ton");
    assert.equal(targetLabel("eth.usdt"), "USDT on Ethereum");
    assert.equal(targetLabel("bsc.bnb"), "BNB on BNB Chain");
    assert.equal(targetLabel("base.eth"), "ETH on Base");
    assert.equal(targetLabel("btc.btc"), "BTC on Bitcoin");
    assert.equal(targetSymbol("eth.pepe"), "PEPE");
    assert.equal(targetLabel("eth.pepe"), "PEPE on Ethereum");
    assert.equal(targetChain("eth.pepe").id, "eth");
    assert.equal(chainForXchainId("arb.usdc"), null);
  });

  it("gates a destination id: format and network first, list membership second", () => {
    assert.equal(parseXchainToId(undefined), "ton.gram");
    assert.equal(parseXchainToId(" ETH.PEPE "), "eth.pepe");
    for (const bad of ["sol.sol", "tron.usdt", "arb.usdc", "ton", "eth", "eth.", 5, {}]) assert.equal(parseXchainToId(bad), null, String(bad));
    const list = new Set(["eth.pepe", "eth.dai", "ton.gram", "eth.eth", "ton.usdt"]);
    assert.equal(resolveXchainTo("eth.pepe", list), null, "big coins only: listed random coins refuse");
    assert.equal(resolveXchainTo("eth.eth", list), "eth.eth");
    assert.equal(resolveXchainTo("eth.usdt", list), null, "registry stable refuses when Instaswap list does not carry it");
    assert.equal(resolveXchainTo("ton.usdt", list), "ton.usdt", "Telegram SOL -> USDT on TON stays");
    assert.equal(resolveXchainTo("eth.usdt", null), "eth.usdt", "no list: pinned registry stable passes (Batch 1)");
    assert.equal(resolveXchainTo("eth.eth", null), "eth.eth", "no list: big natives still pass");
    assert.equal(resolveXchainTo("eth.pepe", null), null);
    assert.deepEqual(destinationForTarget("eth.usdt"), { id: "eth.usdt", chain: "eth", symbol: "USDT", name: "Tether USD on Ethereum", native: false });
  });

  it("groups targets by network", () => {
    assert.deepEqual(targetsOnChain("eth").map((t) => t.id), ["eth.eth", "eth.usdc", "eth.usdt"]);
    assert.deepEqual(targetsOnChain("bsc").map((t) => t.id), ["bsc.bnb", "bsc.usdt", "bsc.usdc", "bsc.aster", "bsc.cake", "bsc.twt"]);
    assert.deepEqual(targetsOnChain("ton").map((t) => t.id), ["ton.gram"]);
    assert.deepEqual(targetsOnChain("ton", true).map((t) => t.id), ["ton.gram", "ton.usdt"], "Telegram chips unchanged");
    assert.deepEqual(targetsOnChain("btc").map((t) => t.id), ["btc.btc"]);
    assert.equal(XCHAIN_CHAINS.btc.addressKind, "btc");
  });

  it("checks the recipient for the target's network", () => {
    const EVM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
    const TON = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
    const BTC = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
    assert.deepEqual(validateXchainRecipient("eth", ` ${EVM} `), { ok: true, address: EVM, needsServerCheck: true });
    assert.deepEqual(validateXchainRecipient("bsc", EVM.toLowerCase()), { ok: true, address: EVM.toLowerCase(), needsServerCheck: false });
    assert.deepEqual(validateXchainRecipient("btc", BTC.toUpperCase()), { ok: true, address: BTC, needsServerCheck: false });
    assert.equal(validateXchainRecipient("btc", "bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297").ok, true, "taproot (BIP350 vector)");
    assert.deepEqual(validateXchainRecipient("ton", TON), { ok: true, address: TON, needsServerCheck: false });
    for (const [chain, v] of [["eth", TON], ["eth", BTC], ["btc", EVM], ["ton", EVM], ["btc", "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyv"], ["btc", "bc1QCR8te4kr609gcawutmrza0j4xv80jy8z306fyu"]] as const)
      assert.equal(validateXchainRecipient(chain, v).ok, false, `${chain} ${v}`);
  });
});

describe("matchTonCoins", () => {
  it("finds GRAM by symbol, name or alias; USDT on TON stays Telegram-only", () => {
    assert.deepEqual(ids("ton"), ["ton.gram"]);
    assert.deepEqual(ids("TONCOIN"), ["ton.gram"]);
    assert.deepEqual(ids("gram"), ["ton.gram"]);
    assert.deepEqual(ids("$GRAM"), ["ton.gram"]);
    assert.deepEqual(ids("usdt"), [], "USDT on TON is Telegram-only, never offered on web");
    assert.deepEqual(ids("tether"), []);
    assert.deepEqual(ids("usdt  on ton"), []);
    assert.deepEqual(ids("gr"), ["ton.gram"]);
  });

  it("ignores one-letter queries and longer lookalike words", () => {
    for (const q of ["", " ", "t", "g", "grams", "tony", "tonyx", "gramz", "usdc", "sol", "eth", "btc"]) assert.deepEqual(ids(q), [], q);
  });
});

describe("matchOtherChainCoins", () => {
  const other = (q: string) => matchOtherChainCoins(q).map((t) => t.id);
  it("finds big natives plus pinned registry coins, labelled by network", () => {
    assert.deepEqual(other("eth"), ["eth.eth", "eth.usdc", "eth.usdt"]);
    assert.deepEqual(other("ethereum"), ["eth.eth", "eth.usdc", "eth.usdt"]);
    assert.deepEqual(other("bnb"), ["bsc.bnb", "bsc.usdt", "bsc.usdc", "bsc.aster", "bsc.cake", "bsc.twt"]);
    assert.deepEqual(other("btc"), ["btc.btc"]);
    assert.deepEqual(other("Bitcoin"), ["btc.btc"]);
    assert.deepEqual(other("usdt"), ["eth.usdt", "bsc.usdt"], "pinned Ethereum + BNB Chain USDT, labelled by network");
    assert.deepEqual(other("usdc"), ["eth.usdc", "bsc.usdc"]);
    assert.deepEqual(other("aster"), ["bsc.aster"]);
    assert.deepEqual(other("cake"), ["bsc.cake"]);
    assert.deepEqual(other("pancakeswap"), ["bsc.cake"]);
    assert.deepEqual(other("twt"), ["bsc.twt"]);
    assert.deepEqual(other("trust wallet"), ["bsc.twt"]);
    assert.deepEqual(other("base"), [], "Base removed: no search row");
  });
  it("never returns TON coins and ignores short or unrelated queries", () => {
    for (const q of ["", "e", "ton", "gram", "sol", "bonk", "ethx"]) assert.deepEqual(other(q), [], q);
  });
});

describe("TON-only cross-chain panel", () => {
  const pepe = { id: "eth.pepe", chain: "eth", symbol: "PEPE", name: "Pepe on Ethereum", native: false } as const;

  it("coerces every curated coin and a Market coin to native TON", () => {
    assert.equal(TON_ONLY_XCHAIN_ID, "ton.ton");
    const nativeTon = { id: "ton.ton", chain: "ton", symbol: "GRAM", name: "Gram", native: true };
    for (const id of XCHAIN_TARGET_IDS) {
      assert.deepEqual(xchainPanelDestination(destinationForTarget(id), true), nativeTon, id);
    }
    assert.deepEqual(xchainPanelDestination(pepe, true), nativeTon, "eth.pepe");
  });

  it("outside TON-only mode the picked destination comes back exactly as given", () => {
    for (const id of XCHAIN_TARGET_IDS) {
      const picked = destinationForTarget(id);
      assert.equal(xchainPanelDestination(picked), picked, id);
      assert.equal(xchainPanelDestination(picked, false), picked, id);
    }
    assert.equal(xchainPanelDestination(pepe), pepe);
    assert.equal(xchainPanelDestination(pepe, false), pepe);
  });

  it("history in TON-only mode keeps native TON and refuses GRAM, USDT, ETH, Market and unlabelled swaps", () => {
    assert.equal(xchainPanelIdAllowed("ton.ton", true), true);
    for (const id of ["ton.gram", "ton.usdt", "eth.eth", "eth.pepe", undefined]) {
      assert.equal(xchainPanelIdAllowed(id, true), false, String(id));
    }
    // The web panel's history is unchanged, old unlabelled swaps included.
    for (const id of ["ton.ton", "ton.gram", "ton.usdt", "eth.eth", "eth.pepe", undefined]) {
      assert.equal(xchainPanelIdAllowed(id), true, String(id));
      assert.equal(xchainPanelIdAllowed(id, false), true, String(id));
    }
  });
});
