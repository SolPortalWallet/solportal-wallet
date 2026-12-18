// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Pinned liquid jettons (NOT/DOGS + the 2026-12-13 five): pinned identity, on-chain derivation vectors
 * (2026-12-13, read-only), @dedust/sdk 0.8.7 byte fixtures, and adversarial
 * quote/signer/client/market cases. Fake Toncenter only; no network, no funds. */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ton from "@ton/core";
import { TRADABLE_JETTONS, DEDUST_NATIVE_VAULT, dedustJetton, tradableJetton, type DedustJetton, type TradableJettonId } from "./mainnet-core.ts";
import { JETTON_HISTORY_IDS } from "./ton-jettons.ts";
import { USDT_MASTER, USDT_WALLET_CODE_HASH, USDT_WALLET_CODE_HEX, derivePinnedJettonWallet } from "./ton-usdt-wallet.ts";
import { PINNED_JETTONS, parsePinnedAmount } from "./ton-jetton-registry.ts";
import { evaluateDedustQuote, parseDedustQuoteRequest } from "./dedust-quote.ts";
import { assetCell, dedustQuoteCost, readDedustQuote, type Deps } from "./dedust-quote.server.ts";
import { dedustSwapBody, signDedustTradeWithKey, tonConnectAccountWithKey } from "./mainnet-multichain.ts";
import { checkedTradeQuote, prepareDedustTrade, tradeConfirmation } from "./ton-trade-client.ts";
import { handleTonSend } from "./ton-send.server.ts";
import { FakeRateStore, setRateStore } from "../rate-store.ts";
import { jettonSheetCopy, tradableJettonIdForCoin } from "../telegram/market.ts";
import { parseJettonMaster } from "./jetton-check.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
import { readFileSync } from "node:fs";
import { TONCENTER_COST, toncenterBudgetOps } from "../upstream-budget.server.ts";
import { TON_CODE_BOC_BY_ADDRESS } from "./ton-code-hash-fixtures.ts";

const NOT = dedustJetton("not")!;
const DOGS = dedustJetton("dogs")!;
const USDT = dedustJetton("usdt")!;
const NEW = TRADABLE_JETTONS.slice(3, 8) as DedustJetton[];
const DEDUST_ENTRIES = TRADABLE_JETTONS.filter((e) => e.venue === "dedust") as DedustJetton[];
const DUMMY = "EQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAc3j";

describe("tradable table and derivation", () => {
  it("twelve ids only (VOLYA v2.1 2026-12-15); USDT byte-identical to #214/#215; registry cannot drift", () => {
    assert.deepEqual(TRADABLE_JETTONS.map((e) => e.id), ["usdt", "not", "dogs", "fish", "utya", "durev", "mittens", "yoda", "major", "storm", "px", "volya"]);
    // Existing three keep status4; the five are standard-code-ref, thin,
    // with the exact researched caps and two shared code cells.
    assert.deepEqual(TRADABLE_JETTONS.map((e) => e.walletLayout), ["status4", "status4", "status4", ...Array(5).fill("standard-code-ref"), "status4", "status4", "status4", "coins-owner-master-bit0"]);
    assert.ok(NEW.every((e) => e.thin && e.decimals === 9));
    assert.deepEqual(NEW.map((e) => e.jettonCapUnits), [8000000000000000000n, 1000000000000n, 7000000000000n, 200000000000000n, 45000000000000n]);
    assert.equal(NEW[0]!.walletCodeHex, NEW[1]!.walletCodeHex); assert.equal(NEW[0]!.walletCodeHex, NEW[3]!.walletCodeHex);
    assert.equal(NEW[2]!.walletCodeHex, NEW[4]!.walletCodeHex); assert.notEqual(NEW[0]!.walletCodeHash, NEW[2]!.walletCodeHash);
    assert.ok(NEW[0]!.walletCodeHash.startsWith("beb068") && NEW[2]!.walletCodeHash.startsWith("a760d6"));
    assert.equal(USDT.master, USDT_MASTER);
    assert.equal(USDT.walletCodeHex, USDT_WALLET_CODE_HEX);
    assert.equal(USDT.walletCodeHash, USDT_WALLET_CODE_HASH);
    assert.equal(USDT.jettonCapUnits, 25_000_000n);
    for (const e of TRADABLE_JETTONS) {
      const r = PINNED_JETTONS.find((x) => x.id === e.id)!;
      assert.equal(r.master, e.master); assert.equal(r.decimals, e.decimals);
      assert.equal(ton.Cell.fromHex(e.walletCodeHex).hash().toString("hex"), e.walletCodeHash);
    }
    for (const bad of ["dust", "scale", "labr", "lab", "dyor", "sqd", "mem", "anon", "open", "mtonga", "virus", "gomining", "cati", "hmstr", "redo", "tston", "stton", "ston", "evaa", "blum", "paws", "NOT", "FISH", NOT.master, NEW[0]!.master, NEW[0]!.pool, "Notcoin", "", 1, null, { id: "not" }])
      assert.equal(tradableJetton(bad), null, JSON.stringify(bad));
  });
  it("2026-12-13 get_wallet_address vectors derive exactly (pool, vault, undeployed)", () => {
    const vectors: [typeof NOT, string, string][] = [
      [NOT, NOT.pool, "EQCS0YRaZAHUXUZVHtg5TqPkHBtDBMMe2sf_hyfov69b6COi"],
      [NOT, NOT.jettonVault, "EQDRD6T6JpAzEONNlx6T3HOIE1youKnoWxHBMkRfbOMHo7zx"],
      [NOT, "EQAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB8Jh", "EQBdWwPb20CYC4zRFASfTefP0r_URRXTTZG9SfMe8yMg8-j9"],
      [NOT, "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "EQAgjpCnRW5qqE6b_ENHRz8n70HYDRgbF4hTCkYTuwcrDbZx"],
      [DOGS, DOGS.pool, "EQDe1jWl8EV085RVUEs3lpsAp7FtlRyyaoqt76qTdzbt4Adn"],
      [DOGS, DOGS.jettonVault, "EQBHaPX2l454ZWbV4jJQJQrabGwiKFC4Iy8CadPIXIENXy1g"],
      [DOGS, "EQAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB8Jh", "EQDFsfAkaVkxcP2mg1muVT1uOixQlC80VUUzN2ZQDpReoEMa"],
      [DOGS, "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "EQAsNqhrgiZGE_Veou8ixhaXxX5vi6nW5qQqNSYcDsYOh3Ns"],
    ];
    for (const [e, owner, wallet] of vectors)
      assert.equal(derivePinnedJettonWallet(ton, e, ton.Address.parse(owner)).toString(), wallet, `${e.id} ${owner}`);
    assert.equal(NOT.walletCodeHash, DOGS.walletCodeHash); // one shared library cell
    assert.throws(() => derivePinnedJettonWallet(ton, NOT, new ton.Address(-1, Buffer.alloc(32))), /workchain 0/);
  });

  it("2026-12-13 five: all 20 standard-code-ref vectors exact; status4 is a different wallet; unknown layout throws", () => {
    const vectors: [TradableJettonId, string, string, string][] = [
      ["fish", "EQBhi3261F0w9I3wqLv3AMuGGB6U-G7666rPMnDALHfUb767", "EQASCbE1qLUpj1fUwZhhOQtt2GBY6D8u5PWubB4QvsDCHtaw", "EQCuSLSDkMtRuiuZyaXRZIFAAwG1FoyBJSnMSYJARq1ftVSG"],
      ["fish", "EQA7_udkPzrx4FwrrEwlZ9jk5OrQBMJZO1MOGxHJxJGsIaLZ", "EQCKyqCWgOE8Vxbn77-4OQYWDOPaiDBY1Fpqx-VYydwjv5NO", "EQBh8kkWPRQnkfrCzpCIloHTrPtemBN12iLHuOLwSGlreSVt"],
      ["fish", "EQAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB8Jh", "EQAllvATUEaCM03zDGgtriybGZkEEw1_KyycCjWDR8I1zGxw", "EQDCERJqXlaUUEDWVhDf8lCee5zOzfT25fuW94Wibha-lSCI"],
      ["fish", "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "EQDuva6mfCigLtK5SvThlMp2RMUkwd9z0DuPfMsN6XzmpDo6", "EQBV_5Kt_6RaM3ikg2wr76Vt4UhrsY2ESFt0aKc6YzpFK4Ti"],
      ["utya", "EQAfBh_H7aVslVbzQNrx6js37dQZz10uAp8uikQwFbd3aUvM", "EQCDVYiZeis72x-bik0li37k2aRgZjZeFEVcVs1Ro8biKePL", "EQD7MZ6vurUlbUn9JsYvjaIS7ziCorJk7h8Yd1LFf1etFosS"],
      ["utya", "EQCnCOnsb2G_I_2Wsmsi1XnGDVH7Y12XjpIdCnT7WSlqNj3u", "EQDCuLx1cXYjABCQfQsKpv22fiVlz8tNW1XVgFMxYX7cs4Zi", "EQD9QgR0vQt1zymJ7C1F_LJ-zJATEKHqkk2wHWWBOw5um9uW"],
      ["utya", "EQAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB8Jh", "EQBxblY1SrIUcJM0UUy-EELhie4ovMXjeOtxit-i068bmOJS", "EQCdaL_BTPXnEcaqtpuBvgMBNyRcEwx61BVrtfg-dR0U8oYv"],
      ["utya", "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "EQDeH3PEcpLSgOAN-PJ9jFAQUvuVlEvpr-6QMaxKY5p3c3jn", "EQBCm4quUcd2H9kow11DrwdT6YzsuXJp-dLS5T6xxH48BgMi"],
      ["durev", "EQCCsJOGdUdSGq0ambJFgSptdHfDPkaQlKlLIKTqtazhhcps", "EQAyLwNoCHe2niNzjmohhFc6qiN5lFodt1kyUltYcS13jJlA", "EQDUkX9cAbpsIcKIlsXGCSJcfsaxe7XD8OD8_nuVgFAD1stU"],
      ["durev", "EQB_0ZmfV8bFhm_J_2tcNvdTuOCGT2i_t4FrTArZhXyxizoW", "EQDlNFwoIXw5_kEnYa6KXYFJqI0c_7ul7v1EWKdf1T3JyyzM", "EQDSVDgXs1NNFFsPdC6eWfG97fYfvW39c8VmEuD2mPi_LHot"],
      ["durev", "EQAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB8Jh", "EQCbEsa7gLaAFjjG8JFBreBxDa5IxaVPKyf3fVyliGEAFkVT", "EQDj5F9Wq6xfZ6khZh6VQd8hVPPqrc3FE-mdTuEhYpuXqoTR"],
      ["durev", "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "EQAzida97cKBrtZIpRUWkldEnxtD7sr4syWUNLWw_EZet2U0", "EQBmduCAnNodrQ5ZCJb8QcWAiz1GQEDQpssK-NYevpPG4dkH"],
      ["mittens", "EQACB70wbAjxLIersc1YwNMsoB4Conx2Yb50bC4LXuWqrHt3", "EQAtBPkc5UhMDKeUy-O1zumUb660aR2miK2i8PgS-dRUJFuy", "EQA9X8V3_G9iuR5zCll2himbq1FFpoOO4mCxPBl9PkNQFLLs"],
      ["mittens", "EQBUeOcBJgpm4sbtvaVt6-030UlgloHRuM27Qnbrn6dVpzgg", "EQA43umanf8yDoVavO-QRLqAIBcsobiI9uVSeFFsJ-Ic_knf", "EQAevMkcsSg5r1AaM0Lrtr8D_rDeVHlFFhdJ9NcEPfYiKPzs"],
      ["mittens", "EQAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB8Jh", "EQC-K7Pjl8gtUR8Od0NGcPvHesnRW6yBbGjvwQhVdKiMK9fo", "EQCIaNmveVopexdB17CyduBxHAKIKEDnaDQ24Y6otLre0jKd"],
      ["mittens", "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "EQB7G3dH5XdzXLZVcbc_OMg3ZbeAEynsRBvpU1dFSCpwNuIQ", "EQDJxNDcMbgQcfp6hvelwrpy7JVxUAAj7v2ct5iSpjW8DVRa"],
      ["yoda", "EQBjBklMBO8hh8cFSeyVNB0GEimYOO9IZ6WDLXjuL45Dsbxu", "EQD16dQXEbY2ecTqI40vk_vZFfO4WYX3rTbowKRmYh2fd6zH", "EQDkgOkl7so6NYboQjpS1RSg4_29Z2saxtKcg_Mjoib1bRWP"],
      ["yoda", "EQCTRA6xPsdt447xfLgJEs12SQ7KOlb9oZ4R1pH0R-4qx6SN", "EQAdb6_aQJCksjs8Wyie8_mPRHl4FeZbchZmn6X8qMx6IIHy", "EQA3heHdJ0suMvoqCTUO8Ha3dcDakqRXlKe8BRzd__Y_iev5"],
      ["yoda", "EQAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB8Jh", "EQAZcsl3VOb-wZNMPyl8Vws3zr2slpDRzoaJDzyLaIaizGEs", "EQB3-7PaPFMBWfJMdTE48Csvd0lL49zWHROZ07fRRfsQ1eJ7"],
      ["yoda", "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "EQCWScocPzODGA-4rcLgng3SR8dJyMYp6qyvmrij2Eh8p_5f", "EQAfjxL4W2FjP_6bXhtbJBdDO0W3DwQ2xPMlhymuN1qs-447"],
    ];
    assert.equal(vectors.length, 20);
    for (const [id, owner, wallet, status4] of vectors) {
      const e = tradableJetton(id)!;
      assert.equal(derivePinnedJettonWallet(ton, e, ton.Address.parse(owner)).toString(), wallet, `${id} ${owner}`);
      // Layout confusion, pinned to the researched addresses: the old
      // layout derives a different contract on every vector, so silently
      // reusing it would have signed to the wrong wallet.
      assert.equal(derivePinnedJettonWallet(ton, { ...e, walletLayout: "status4" }, ton.Address.parse(owner)).toString(), status4, `${id} status4`);
      assert.notEqual(status4, wallet);
    }
    // And the reverse: NOT through the new layout is not NOT's wallet.
    assert.notEqual(
      derivePinnedJettonWallet(ton, { ...NOT, walletLayout: "standard-code-ref" }, ton.Address.parse(NOT.pool)).toString(),
      derivePinnedJettonWallet(ton, NOT, ton.Address.parse(NOT.pool)).toString(),
    );
    assert.throws(() => derivePinnedJettonWallet(ton, { ...NEW[0]!, walletLayout: "guessed" as never }, ton.Address.parse(NEW[0]!.pool)), /Unknown pinned/);
    assert.throws(() => derivePinnedJettonWallet(ton, { ...NEW[0]!, walletLayout: undefined as never }, ton.Address.parse(NEW[0]!.pool)), /Unknown pinned/);
  });
  it("generic parser: 9/6/0 decimals, excess precision and junk refused", () => {
    assert.equal(parsePinnedAmount("80000", 9), NOT.jettonCapUnits);
    assert.equal(parsePinnedAmount("0.000000001", 9), 1n);
    assert.equal(parsePinnedAmount(".5", 6), 500_000n);
    assert.equal(parsePinnedAmount("7", 0), 7n);
    for (const [v, d] of [["1.0000000001", 9], ["1.5", 0], ["-1", 9], ["1e3", 9], ["0", 9], ["1234567890123", 9], ["", 9]] as const)
      assert.equal(parsePinnedAmount(v, d), null, v);
  });
  it("sell caps were at most the 25 GRAM buy cap at review reserves", () => {
    // 2026-12-13 reserves: cap * TON reserve / jetton reserve <= 25 GRAM.
    assert.ok(NOT.jettonCapUnits * 8_802_275_652_450n <= 25_000_000_000n * 28_971_861_054_457_548n);
    assert.ok(DOGS.jettonCapUnits * 10_228_248_693_915n <= 25_000_000_000n * 383_818_861_427_325_281n);
    assert.ok(tradableJetton("fish")!.jettonCapUnits * 62667018505924n <= 25_000_000_000n * 22066621434142282553306n, "fish");
    assert.ok(tradableJetton("utya")!.jettonCapUnits * 25415755419572n <= 25_000_000_000n * 1114606099068575n, "utya");
    assert.ok(tradableJetton("durev")!.jettonCapUnits * 39250755716281n <= 25_000_000_000n * 11312956611401419n, "durev");
    assert.ok(tradableJetton("mittens")!.jettonCapUnits * 8037186763876n <= 25_000_000_000n * 70179419095680239n, "mittens");
    assert.ok(tradableJetton("yoda")!.jettonCapUnits * 16818250462313n <= 25_000_000_000n * 31824760130747078n, "yoda");
  });
  it("FISH BigInt/u64 boundaries: cap fits, reserve exceeds 2^64, estimates at 2^64 refused", () => {
    const FISH = tradableJetton("fish")!;
    assert.equal(FISH.jettonCapUnits, 8_000_000_000_000_000_000n);
    assert.ok(FISH.jettonCapUnits < 2n ** 64n);
    assert.ok(22066621434142282553306n > 2n ** 64n); // review jetton reserve
    assert.equal(parsePinnedAmount("8000000000", 9), FISH.jettonCapUnits);
    assert.equal(parsePinnedAmount("8000000000.000000001", 9), FISH.jettonCapUnits + 1n); // parser exact; caps refuse it
    const ok = (b: unknown) => parseDedustQuoteRequest(b).ok;
    assert.ok(ok({ jettonId: "fish", direction: "JETTON_TO_TON", amountUnits: FISH.jettonCapUnits.toString() })); // 19 digits, inside the 20-digit bound
    assert.ok(!ok({ jettonId: "fish", direction: "JETTON_TO_TON", amountUnits: (FISH.jettonCapUnits + 1n).toString() }));
    assert.ok(!ok({ jettonId: "fish", direction: "JETTON_TO_TON", amountUnits: "1".repeat(21) }));
    assert.ok(!ok({ jettonId: "fish", direction: "TON_TO_JETTON", amountUnits: "25000000001" }));
    const base = {
      request: { jettonId: "fish" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 },
      reserveIn: 62667018505924n, reserveOut: 22066621434142282553306n, assetOut: "jetton" as const,
      amountOut: 351239057551721226n, tradeFee: 2_500_000n, quotedAtMs: 1_000, nowMs: 1_000,
    };
    assert.ok(evaluateDedustQuote(base), "real FISH reserves quote in BigInt, no Number anywhere");
    assert.equal(evaluateDedustQuote({ ...base, amountOut: 2n ** 64n }), null);
    assert.equal(evaluateDedustQuote({ ...base, amountOut: 2n ** 64n + 1n }), null);
  });
});

describe("quote request policy", () => {
  it("caps exact +1 refused; id injection, legacy strings and view-only coins refused", () => {
    const ok = (b: unknown) => parseDedustQuoteRequest(b).ok;
    assert.ok(ok({ jettonId: "not", direction: "TON_TO_JETTON", amountUnits: "25000000000" }));
    assert.ok(!ok({ jettonId: "not", direction: "TON_TO_JETTON", amountUnits: "25000000001" }));
    assert.ok(ok({ jettonId: "not", direction: "JETTON_TO_TON", amountUnits: NOT.jettonCapUnits.toString() }));
    assert.ok(!ok({ jettonId: "not", direction: "JETTON_TO_TON", amountUnits: (NOT.jettonCapUnits + 1n).toString() }));
    assert.ok(ok({ jettonId: "dogs", direction: "JETTON_TO_TON", amountUnits: DOGS.jettonCapUnits.toString() }));
    assert.ok(!ok({ jettonId: "dogs", direction: "JETTON_TO_TON", amountUnits: (DOGS.jettonCapUnits + 1n).toString() }));
    for (const bad of [
      { jettonId: NOT.master, direction: "TON_TO_JETTON", amountUnits: "1" },
      { jettonId: "NOT", direction: "TON_TO_JETTON", amountUnits: "1" },
      { jettonId: "px", direction: "TON_TO_JETTON", amountUnits: "1" },
      { jettonId: "usdt", direction: "TON_TO_USDT", amountUnits: "1" }, // stale bundle, clean refusal
      { direction: "TON_TO_JETTON", amountUnits: "1" },
      { jettonId: "not", direction: "TON_TO_JETTON", amountUnits: "1", slippageBps: 101 },
    ]) assert.ok(!ok(bad), JSON.stringify(bad));
    for (const e of NEW) {
      assert.ok(ok({ jettonId: e.id, direction: "JETTON_TO_TON", amountUnits: e.jettonCapUnits.toString() }), e.id);
      assert.ok(!ok({ jettonId: e.id, direction: "JETTON_TO_TON", amountUnits: (e.jettonCapUnits + 1n).toString() }), e.id);
      assert.ok(ok({ jettonId: e.id, direction: "TON_TO_JETTON", amountUnits: "25000000000" }), e.id);
      assert.ok(!ok({ jettonId: e.id, direction: "TON_TO_JETTON", amountUnits: "25000000001" }), e.id);
      assert.ok(!ok({ jettonId: e.master, direction: "TON_TO_JETTON", amountUnits: "1" }), e.id);
      assert.ok(!ok({ jettonId: e.symbol, direction: "TON_TO_JETTON", amountUnits: "1" }), e.id);
    }
    // Layout/address-shaped extra fields are ignored, never honoured.
    const inj = parseDedustQuoteRequest({ jettonId: "fish", direction: "TON_TO_JETTON", amountUnits: "1", walletLayout: "status4", master: DOGS.master, pool: DOGS.pool, vault: DOGS.jettonVault, recipient: DUMMY, minimumOut: "1", gas: "1" });
    assert.ok(inj.ok && inj.request.jettonId === "fish" && !("walletLayout" in inj.request) && !("pool" in inj.request) && !("minimumOut" in inj.request));
    // Address-shaped extra fields are ignored, never honoured.
    const r = parseDedustQuoteRequest({ jettonId: "not", direction: "TON_TO_JETTON", amountUnits: "1", pool: DOGS.pool, master: DOGS.master });
    assert.ok(r.ok && r.request.jettonId === "not" && !("pool" in r.request));
  });
  it("an estimate the signer cannot sign (>= 2^64) is never shown", () => {
    const base = {
      request: { jettonId: "dogs" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 },
      reserveIn: 10_228_248_693_915n, reserveOut: 383_818_861_427_325_281n, assetOut: "jetton" as const,
      amountOut: 37_427_910_817_270n, tradeFee: 2_500_000n, quotedAtMs: 1_000, nowMs: 1_000,
    };
    assert.ok(evaluateDedustQuote(base));
    assert.equal(evaluateDedustQuote({ ...base, reserveOut: 2n ** 80n, amountOut: 2n ** 64n }), null);
  });
});

/** Fake Toncenter for all eight pools, real 2026-12-13 reserves/estimates. */
const REAL = {
  usdt: { reserves: [257_073_453_824_574n, 199_801_526_818n], out: 776_435n, fee: 1_000_000n },
  not: { reserves: [8_802_275_652_450n, 28_971_861_054_457_548n], out: 3_282_805_259_061n, fee: 2_500_000n },
  dogs: { reserves: [10_228_248_693_915n, 383_818_861_427_325_281n], out: 37_427_910_817_270n, fee: 2_500_000n },
  fish: { reserves: [62667018505924n, 22066621434142282553306n], out: 351239057551721226n, fee: 2500000n },
  utya: { reserves: [25415755419572n, 1114606099068575n], out: 43743572884n, fee: 2500000n },
  durev: { reserves: [39250755716281n, 11312956611401419n], out: 287494781639n, fee: 2500000n },
  mittens: { reserves: [8037186763876n, 70179419095680239n], out: 8708928316378n, fee: 2500000n },
  yoda: { reserves: [16818250462313n, 31824760130747078n], out: 1887432678414n, fee: 2500000n },
} as const;
const cell = (c: { toBoc(): Buffer }) => ({ type: "cell", value: c.toBoc().toString("base64") });
const addrCell = (a: string) => cell(ton.beginCell().storeAddress(ton.Address.parse(a)).endCell());
const num = (n: bigint) => ({ type: "num", value: `0x${n.toString(16)}` });
function fakeQuote(over: { pool?: string; assets?: unknown[]; estimateOut?: bigint } = {}) {
  const calls: string[] = [];
  const byAsset = new Map(DEDUST_ENTRIES.map((e) => [assetCell(ton, "jetton", e).toBoc().toString("base64"), e]));
  const nativeSlice = assetCell(ton, "native", USDT).toBoc().toString("base64");
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    const json = (v: unknown) => ({ status: 200, json: async () => v });
    if (String(url).includes("getAddressInformation")) {
      calls.push("getAddressInformation");
      return json({ ok: true, result: { state: "active", balance: "0", code: TON_CODE_BOC_BY_ADDRESS[new URL(String(url)).searchParams.get("address") ?? ""] } });
    }
    const b = JSON.parse(init?.body ?? "{}") as { method: string; address: string; stack: { value?: string }[] };
    calls.push(b.method);
    const entry = DEDUST_ENTRIES.find((e) => e.pool === b.address || e.jettonVault === b.address)
      ?? byAsset.get(b.stack[2]?.value ?? "") ?? byAsset.get(b.stack[0]?.value ?? "") ?? USDT;
    switch (b.method) {
      case "get_pool_address": return json({ exit_code: 0, stack: [addrCell(over.pool ?? entry.pool)] });
      case "get_vault_address": return json({ exit_code: 0, stack: [addrCell(b.stack[0]?.value === nativeSlice ? DEDUST_NATIVE_VAULT : entry.jettonVault)] });
      case "get_assets": return json({ exit_code: 0, stack: over.assets ?? [cell(assetCell(ton, "native", entry)), cell(assetCell(ton, "jetton", entry))] });
      case "is_stable": return json({ exit_code: 0, stack: [num(0n)] });
      case "is_ready": return json({ exit_code: 0, stack: [{ type: "num", value: "-0x1" }] });
      case "get_reserves": return json({ exit_code: 0, stack: REAL[entry.id as keyof typeof REAL].reserves.map(num) });
      case "estimate_swap_out": return json({ exit_code: 0, stack: b.stack[0]?.value === nativeSlice
        ? [cell(assetCell(ton, "jetton", entry)), num(over.estimateOut ?? REAL[entry.id as keyof typeof REAL].out), num(REAL[entry.id as keyof typeof REAL].fee)]
        // Sell: constant-product on the real reserves, 0.25% fee, exact
        // BigInt (the NOT case still lands on 909,092,080 / 7,500,000,000).
        : (() => { const amt = BigInt(b.stack[1]?.value ?? "0"); const fee = (amt * 25n) / 10_000n;
            const [rt, rj] = REAL[entry.id as keyof typeof REAL].reserves;
            return [cell(assetCell(ton, "native", entry)), num(((amt - fee) * rt) / (rj + amt - fee)), num(fee)]; })() });
      default: return json({ exit_code: 11, stack: [] });
    }
  }) as unknown as typeof fetch;
  return { calls, deps: { fetch: fetchFn, now: 1_700_000_000_000, env: {}, cache: new Map(), sleep: async () => {} } satisfies Deps };
}
const buy = (id: TradableJettonId) => ({ jettonId: id, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 });

describe("quote server, per entry", () => {
  it("NOT and DOGS quote from real reserves, pinned pool/vault/caps", async () => {
    for (const e of [NOT, DOGS]) {
      const q = await readDedustQuote(fakeQuote().deps, buy(e.id));
      assert.ok(q && q !== "rate-limited" && q !== "sell-cap" && q !== "code-changed", e.id);
      assert.equal(q.jettonId, e.id); assert.equal(q.pool, e.pool); assert.equal(q.vault, DEDUST_NATIVE_VAULT);
      assert.equal(q.amountOut, REAL[e.id as keyof typeof REAL].out.toString());
      assert.deepEqual(q.caps, { ton: 25, jettonUnits: e.jettonCapUnits.toString() });
      assert.ok(checkedTradeQuote(q, buy(e.id), 1_700_000_000_000));
      // Pool/vault/id substitution refuses client-side.
      for (const bad of [{ ...q, pool: DOGS.pool === q.pool ? NOT.pool : DOGS.pool }, { ...q, jettonId: "usdt" }, { ...q, caps: { ton: 25, jettonUnits: "1" } }])
        assert.throws(() => checkedTradeQuote(bad, buy(e.id), 1_700_000_000_000), /didn't check out/);
    }
  });
  it("NOT sell uses the jetton vault and reversed reserves", async () => {
    const q = await readDedustQuote(fakeQuote().deps, { jettonId: "not", direction: "JETTON_TO_TON", amountIn: 3_000_000_000_000n, slippageBps: 50 });
    assert.ok(q && q !== "rate-limited" && q !== "sell-cap" && q !== "code-changed");
    assert.equal(q.vault, NOT.jettonVault);
    assert.equal(q.reserveIn, REAL.not.reserves[1].toString());
    assert.equal(q.amountOut, "909092080");
  });
  it("the five quote from real reserves both ways; FISH reserve over 2^64 stays exact", async () => {
    for (const e of NEW) {
      const q = await readDedustQuote(fakeQuote().deps, buy(e.id));
      assert.ok(q && q !== "rate-limited" && q !== "sell-cap" && q !== "code-changed", e.id);
      assert.equal(q.pool, e.pool); assert.equal(q.vault, DEDUST_NATIVE_VAULT);
      assert.equal(q.amountOut, REAL[e.id as keyof typeof REAL].out.toString());
      assert.equal(q.reserveOut, REAL[e.id as keyof typeof REAL].reserves[1].toString());
      assert.ok(checkedTradeQuote(q, buy(e.id), 1_700_000_000_000));
      assert.throws(() => checkedTradeQuote({ ...q, pool: NOT.pool }, buy(e.id), 1_700_000_000_000), /didn't check out/);
      const sellIn = e.jettonCapUnits / 10n;
      const sq = await readDedustQuote(fakeQuote().deps, { jettonId: e.id, direction: "JETTON_TO_TON", amountIn: sellIn, slippageBps: 50 });
      assert.ok(sq && sq !== "rate-limited" && sq !== "sell-cap" && sq !== "code-changed", `${e.id} sell`);
      assert.equal(sq.vault, e.jettonVault); assert.equal(sq.reserveIn, REAL[e.id as keyof typeof REAL].reserves[1].toString());
    }
    // A lying factory naming NOT's pool for FISH is no quote at all.
    assert.equal(await readDedustQuote(fakeQuote({ pool: NOT.pool }).deps, buy("fish")), null);
  });
  it("lying factory pool, another pinned jetton in the pool, lying estimate: no quote", async () => {
    assert.equal(await readDedustQuote(fakeQuote({ pool: DOGS.pool }).deps, buy("not")), null);
    const dogsAssets = [cell(assetCell(ton, "native", NOT)), cell(assetCell(ton, "jetton", DOGS))];
    assert.equal(await readDedustQuote(fakeQuote({ assets: dogsAssets }).deps, buy("not")), null);
    assert.equal(await readDedustQuote(fakeQuote({ estimateOut: 1_000_000_000_000n }).deps, buy("not")), null); // far under spot
  });
  it("identity cache is per entry: warm USDT does not warm NOT", async () => {
    const { calls, deps } = fakeQuote();
    await readDedustQuote(deps, buy("usdt"));
    assert.equal(dedustQuoteCost(deps, 1_700_000_000_000, "usdt"), 7);
    assert.equal(dedustQuoteCost(deps, 1_700_000_000_000, "not"), 12);
    assert.equal(calls.length, 12, "the cold USDT quote spent exactly its charged 12");
    await readDedustQuote(deps, buy("not"));
    assert.equal(calls.filter((c) => c === "get_pool_address").length, 2);
  });
});

describe("signer: SDK fixtures and caps", () => {
  // @dedust/sdk 0.8.7 output captured 2026-12-13 (dummy sender, query 12345,
  // deadline 2000000000); the same harness reproduced the #215 USDT fixture
  // byte-for-byte first. Native + forward are SDK cells; the TEP-74 wrapper
  // is the standard body around the SDK forward.
  it("NOT/DOGS bodies byte-identical to the SDK", () => {
    const cases = [
      [NOT, 3_266_391_233_766n, "957bc9ad7187901ced51137761c4b57a21bfa6addac301404a6ff8e5147fee9b",
        3_000_000_000_000n, 900_000_000n, "0756db64795a494ae0ba46b3089763973069623bee60ab547f0dc08759ca53c8", "e49263cc30f5319450918a2fbf917c0cdcb9d8f99debea630660bc4a8c50e593"],
      [DOGS, 37_240_771_266_133n, "1c730e43d3eabc59f034873d9ff66834facf684e57c109f427c65372eb945f86",
        30_000_000_000_000n, 790_000_000n, "247303b40d5a2eb84bdf00af5fb1a53ef94e7ac37e3f03c3d9ea39ee3ccee420", "c49811d2bc7d73e4baecb9ffd8128f9cc30c4647151304c6b2bf247fddbc66a2"],
    ] as const;
    for (const [e, limit, nativeHash, sellIn, sellLimit, fwdHash, bodyHash] of cases) {
      const n = dedustSwapBody(ton, ton.Address.parse(DUMMY), e, { direction: "TON_TO_JETTON", amountIn: 1_000_000_000n, minimumOut: limit, queryId: 12345n, deadline: 2_000_000_000 });
      assert.equal(n.body.hash().toString("hex"), nativeHash, e.id);
      const j = dedustSwapBody(ton, ton.Address.parse(DUMMY), e, { direction: "JETTON_TO_TON", amountIn: sellIn, minimumOut: sellLimit, queryId: 12345n, deadline: 2_000_000_000 });
      assert.equal(j.forward!.hash().toString("hex"), fwdHash, e.id);
      assert.equal(j.body.hash().toString("hex"), bodyHash, e.id);
    }
  });

  it("the five: bodies byte-identical to the SDK", () => {
    // Same @dedust/sdk 0.8.7 harness (dummy sender, query 12345, deadline
    // 2000000000), rerun 2026-12-13 after first reproducing the #215 USDT
    // native/forward/body hashes byte-for-byte. Buy limit is the reviewed
    // 1 GRAM estimate at 0.5% slippage; sell is a tenth of the cap.
    const cases: [TradableJettonId, bigint, string, bigint, bigint, string, string][] = [
      ["fish", 349482862263962619n, "d7bebd1f5dca6f9d9eb42755cc5262506cd5f50d67e4059005b24e9e3930a693", 800000000000000000n, 2000000000n, "bf18664eee379c0ec4a7cbedf74a398dbb5a472f9cc61f2656771ffb2c42bcbb", "bcd79440b93bef13d5b2dbea0d8d7ee5f2f5d7c7ee0ebf15b2953cd3cac6485e"],
      ["utya", 43524855019n, "e22e345ab27bed6accd60515c0ca6293ab162a210f872d44b8a26765102a602a", 100000000000n, 2000000000n, "a0ce18c4814ea5de3a275ca3b8c73c128e612b68f8d8fe10ec881de6f1cc2e52", "c93d834b406f6f02d87da1b3cd7a6928634595e0f7efc978a39dfd4de0fc9603"],
      ["durev", 286057307730n, "498e73ca301e3daefac4fe0b4ff5ae4e4432faa9bfff0896d39b36465e26f17c", 700000000000n, 2000000000n, "78fb8986896b79246fa08594605c10d5a2783563e2284bd12f4ee35683ce6f19", "49a4daa484cce1f5beb1757753d2d5c254ad43a2c7df6954c3609c2e929a3e26"],
      ["mittens", 8665383674796n, "7be1fdf0d8861de714a2dfee0120c96e16e83c9ec25ccec738cade62c1606c26", 20000000000000n, 2000000000n, "d41a696c29f059a8413ae44f2ed38a9ac28095078113f1d57fdc590bd0cfc189", "6476e0bad2ddc8777f44e54807a9ba831e942b58e692dde6e778df5ef3fddec7"],
      ["yoda", 1877995515021n, "ccd326fccb28b1cb0f5c45709113d0b25f5e55bfd6015325e521257d24a87481", 4500000000000n, 2000000000n, "6050893e58f677eb89c909924f5cccdb70dec92c542ae384a88fcc5875c80b51", "65151da024335c6f120328478328de050a4f7c25df8f0259be7301144c67a44a"],
    ];
    for (const [id, limit, nativeHash, sellIn, sellLimit, fwdHash, bodyHash] of cases) {
      const e = dedustJetton(id)!;
      const n = dedustSwapBody(ton, ton.Address.parse(DUMMY), e, { direction: "TON_TO_JETTON", amountIn: 1_000_000_000n, minimumOut: limit, queryId: 12345n, deadline: 2_000_000_000 });
      assert.equal(n.body.hash().toString("hex"), nativeHash, id);
      const j = dedustSwapBody(ton, ton.Address.parse(DUMMY), e, { direction: "JETTON_TO_TON", amountIn: sellIn, minimumOut: sellLimit, queryId: 12345n, deadline: 2_000_000_000 });
      assert.equal(j.forward!.hash().toString("hex"), fwdHash, id);
      assert.equal(j.body.hash().toString("hex"), bodyHash, id);
    }
  });
  const key = new Uint8Array(32).fill(1);
  const NOW = 2_000_000_000 - 240;
  const realNow = Date.now;
  before(() => { Date.now = () => NOW * 1000; });
  after(() => { Date.now = realNow; });
  const base = { jettonId: "not" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, estimatedOut: 3_282_805_259_061n, slippageBps: 50, queryId: 42n, seqno: 3, validUntil: NOW + 120, deadline: NOW + 240, deploy: false };
  it("caps exact +1 refused both coins/directions; unknown id and address refused", async () => {
    assert.ok((await signDedustTradeWithKey(key, { ...base, amountIn: 25_000_000_000n })).boc);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, amountIn: 25_000_000_001n }), /25 GRAM/);
    for (const e of [NOT, DOGS]) {
      const sell = { ...base, jettonId: e.id, direction: "JETTON_TO_TON" as const, estimatedOut: 20_000_000_000n };
      assert.ok((await signDedustTradeWithKey(key, { ...sell, amountIn: e.jettonCapUnits })).boc, e.id);
      await assert.rejects(signDedustTradeWithKey(key, { ...sell, amountIn: e.jettonCapUnits + 1n }), new RegExp(e.symbol));
    }
    await assert.rejects(signDedustTradeWithKey(key, { ...base, jettonId: "px" as never }), /Only GRAM with/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, jettonId: NOT.master as never }), /Only GRAM with/);
  });
  it("sell signs to the OWN locally derived wallet, fixed attach, own recipient", async () => {
    const own = (await tonConnectAccountWithKey(key)).friendly;
    const s = await signDedustTradeWithKey(key, { ...base, direction: "JETTON_TO_TON", amountIn: 3_000_000_000_000n, estimatedOut: 900_000_000n });
    assert.equal(s.destination, derivePinnedJettonWallet(ton, NOT, ton.Address.parse(own)).toString());
    assert.equal(s.valueNano, "300000000");
    assert.equal(s.minimumOut, "895500000");
  });
  it("the five: signer caps exact +1, own standard-code-ref wallet, u64 estimate refused", async () => {
    const own = (await tonConnectAccountWithKey(key)).friendly;
    for (const e of NEW) {
      const sell = { ...base, jettonId: e.id, direction: "JETTON_TO_TON" as const, estimatedOut: 20_000_000_000n };
      const signed = await signDedustTradeWithKey(key, { ...sell, amountIn: e.jettonCapUnits });
      assert.equal(signed.destination, derivePinnedJettonWallet(ton, e, ton.Address.parse(own)).toString(), e.id);
      assert.equal(signed.valueNano, "300000000");
      await assert.rejects(signDedustTradeWithKey(key, { ...sell, amountIn: e.jettonCapUnits + 1n }), /Beta cap/, e.id);
      await assert.rejects(signDedustTradeWithKey(key, { ...base, jettonId: e.id, amountIn: 25_000_000_001n }), /25 GRAM/, e.id);
    }
    await assert.rejects(signDedustTradeWithKey(key, { ...base, jettonId: "fish", estimatedOut: 2n ** 64n }), /Bad quote/);
    assert.ok((await signDedustTradeWithKey(key, { ...base, jettonId: "fish", estimatedOut: 2n ** 64n - 1n })).boc);
    for (const bad of ["dyor", "lab", "labr", "scale", NEW[0]!.master, "FISH"])
      await assert.rejects(signDedustTradeWithKey(key, { ...base, jettonId: bad as never }), /Only GRAM with/, bad);
  });
});

describe("client, balance action, market", () => {
  it("confirmation: refund shape and payout-without-drop never settle", () => {
    const b = { outer: "confirmed" as const, direction: "JETTON_TO_TON" as const, amountIn: 3_000_000_000_000n, minimumOut: 895_500_000n, beforeJettonUnits: 5_000_000_000_000n, currentJettonUnits: 5_000_000_000_000n, payout: false, deadlineSeconds: 2_000, nowSeconds: 1_500 };
    assert.equal(tradeConfirmation({ ...b, nowSeconds: 2_001 }), "unknown");
    assert.equal(tradeConfirmation({ ...b, payout: true }), "pending");
    assert.equal(tradeConfirmation({ ...b, payout: true, currentJettonUnits: 2_000_000_000_000n }), "confirmed");
  });
  it("id injection and non-Telegram refuse before any call; undeployed sell quotes only", async () => {
    let calls = 0;
    const deps = {
      api: async (body: Record<string, unknown>) => {
        calls++;
        return body.action === "state"
          ? { state: "active", balanceNano: "10000000000", seqno: 3, lastLt: "10", syncUtime: 1_000, destinationState: null }
          : { jettonWallet: DUMMY, units: "0", deployed: false, id: body.id };
      },
      quoteApi: async () => { calls++; return {}; },
      launch: async () => ({ state: "verified" as const, user: null, startParam: null }),
    };
    await assert.rejects(prepareDedustTrade({ from: DUMMY, jettonId: NOT.master as never, direction: "TON_TO_JETTON", amountIn: 1n, slippageBps: 50 }, deps), /Only GRAM with/);
    assert.equal(calls, 0);
    await assert.rejects(
      prepareDedustTrade({ from: DUMMY, jettonId: "not", direction: "TON_TO_JETTON", amountIn: 1n, slippageBps: 50 },
        { ...deps, launch: async () => ({ state: "absent" as const, user: null, startParam: null }) }), /inside Telegram only/);
    assert.equal(calls, 0);
    // Undeployed (proven zero) sell: the real quote comes back quote-only.
    const q = await readDedustQuote(fakeQuote().deps, { jettonId: "not", direction: "JETTON_TO_TON", amountIn: 3_000_000_000_000n, slippageBps: 50 });
    assert.ok(q && q !== "rate-limited" && q !== "sell-cap" && q !== "code-changed");
    const review = await prepareDedustTrade({ from: DUMMY, jettonId: "not", direction: "JETTON_TO_TON", amountIn: 3_000_000_000_000n, slippageBps: 50 },
      { ...deps, quoteApi: async () => q, nowMs: () => 1_700_000_000_000 });
    assert.equal(review.quote.amountOut, "909092080");
    assert.match(review.balanceError ?? "", /Not enough NOT: you need 3000 NOT; you have 0 NOT\./);
  });
  it("jetton balance action: id only before budget, undeployed proven zero, lying RPC closed", async () => {
    setRateStore(new FakeRateStore());
    const owner = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
    const jw = derivePinnedJettonWallet(ton, NOT, ton.Address.parse(owner)).toString();
    let upstream = 0; let named = jw;
    const fetchFn = (async (url: string, init?: { body?: string }) => {
      upstream++;
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
      if (String(url).includes("getAddressInformation")) return json({ ok: true, result: { state: "uninitialized", balance: "0", last_transaction_id: { lt: "0" }, sync_utime: 1 } });
      const b = JSON.parse(init?.body ?? "{}") as { method: string; address: string };
      assert.equal(b.address, NOT.master);
      return json({ exit_code: 0, stack: [addrCell(named)] });
    }) as unknown as typeof fetch;
    const req = (body: unknown) => new Request("https://app.solportalwallet.com/api/ton-send", { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) });
    const deps = { fetch: fetchFn, env: {}, sleep: async () => {} };
    for (const bad of [NOT.master, "dyor", "NOT", 1, null])
      assert.equal((await handleTonSend(req({ action: "jetton", id: bad, address: owner }), deps)).status, 400);
    assert.equal(upstream, 0);
    const ok = await handleTonSend(req({ action: "jetton", id: "not", address: owner }), deps);
    assert.deepEqual(await ok.json(), { jettonWallet: jw, units: "0", deployed: false, id: "not" });
    named = DUMMY;
    assert.equal((await handleTonSend(req({ action: "jetton", id: "not", address: owner }), deps)).status, 502);
    setRateStore(null);
  });
  it("Market: pinned identity trades, copycats and feed pools never trade", () => {
    assert.equal(tradableJettonIdForCoin({ network: "ton", address: NOT.master }), "not");
    assert.equal(tradableJettonIdForCoin({ network: "ton", address: ton.Address.parse(DOGS.master).toString({ bounceable: false }) }), "dogs");
    assert.equal(tradableJettonIdForCoin({ network: "ton", address: NOT.pool }), null); // a pool is not a master
    assert.equal(tradableJettonIdForCoin({ network: "ton", address: DUMMY }), null); // copycat, whatever its symbol
    assert.equal(tradableJettonIdForCoin({ network: "sol", address: NOT.master }), null);
    assert.match(jettonSheetCopy({ network: "ton", address: NOT.master }), /thin, volatile/);
    assert.match(jettonSheetCopy({ network: "ton", address: DUMMY }), /isn't in SolPortal's tradable list/);
    for (const e of NEW) {
      assert.equal(tradableJettonIdForCoin({ network: "ton", address: e.master }), e.id);
      assert.equal(tradableJettonIdForCoin({ network: "ton", address: e.pool }), null);
      assert.match(jettonSheetCopy({ network: "ton", address: e.master }), /thin, volatile/);
    }
  });
  it("Home: no plain jetton boxes or Show buttons; Market rows carry holdings, Trade and USDT Send", () => {
    const home = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
    const market = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(home, /TRADABLE_JETTONS\.map|-show|loadPinnedHolding|showHolding/);
    // The one gold Trade entry stays; proven zeros show, Send needs a real balance, and
    // USDT Send is handed to its Market sheet (holder or unknown read).
    assert.match(home, /data-testid="ton-trade-entry"/);
    assert.match(home, /usdtWallet && BigInt\(usdtWallet\.units\) > 0n/);
    assert.match(home, /onSendUsdt=\{usdtWallet === null \|\| \(usdtWallet && BigInt\(usdtWallet\.units\) > 0n\) \? \(\) => setSendOpen\(TON_SEND_FROM_MARKET_USDT\) : undefined\}/);
    assert.match(market, /data-testid="ton-usdt-send-entry"/);
    assert.match(market, /tradeId === "usdt" \? onSendUsdt : undefined/);
    assert.match(market, /tonMarketBalanceText\(coin, proven\)/);
  });
  it("budget: uncached cold Home + prepare + execute + one charged retry fits the per-IP minute", () => {
    // Review 2026-12-13 blocking case, summed from the real charge table
    // every route imports (asserted below), not copied literals. Automatic
    // cold Home only: pinned display balances ride the jettons wallets
    // answer already charged below, so no jettonWallet
    // read for them here. Confirm polls are after the broadcast; a denied
    // poll reads pending and polls again, it cannot unsend or mislabel it.
    const c = TONCENTER_COST;
    // No wallet graph on Home for now (2026-12-13): its 14 worst-case units
    // are not spent on mount/refresh; the dormant route still charges them.
    const home = c.chainBalance + c.history + c.jettonWallet /* USDT */ +
      (c.jettonsBase + JETTON_HISTORY_IDS.length);
    const prepare = c.state + c.jettonWallet + dedustQuoteCost({ cache: new Map() }, 1_700_000_000_000, "not");
    const execute = c.state + c.jettonWallet + c.dedustQuoteWarm + c.fee + c.broadcast;
    const perIp = toncenterBudgetOps("send", 1, {}, "203.0.113.7")
      .find((o) => o.key === "upstream:toncenter:ip:203.0.113.7" && o.windowMs === 60_000)!;
    assert.equal(home, 13); // balance 3 + history 3 + USDT 3 + jettons 4; graph 14 removed
    assert.equal(prepare, 17); // state 2 + jetton 3 + cold quote 12 (master code, 2026-12-16)
    assert.equal(execute, 14); // state 2 + jetton 3 + warm quote 7 + fee + broadcast
    assert.equal(home + prepare + execute + c.retry, 45);
    assert.ok(4 * home <= perIp.limit, "four uncached cold Homes fit one per-IP minute");
    assert.ok(home + prepare + execute + c.retry < perIp.limit,
      `${home}+${prepare}+${execute}+${c.retry} must stay under ${perIp.limit}/min`);
    // Market-first mount (2026-12-15): its one shared read is Home's three
    // balance reads without history — GRAM chain balance, USDT's contract
    // read, the one jettons answer — never one read per coin, and a quote
    // tap plus execute still fits the same per-IP minute.
    const market = c.chainBalance + c.jettonWallet /* USDT */ +
      (c.jettonsBase + JETTON_HISTORY_IDS.length);
    assert.equal(market, 10); // balance 3 + USDT 3 + jettons 4
    assert.equal(market + prepare + execute + c.retry, 42);
    assert.ok(market + prepare + execute + c.retry < perIp.limit,
      `${market}+${prepare}+${execute}+${c.retry} must stay under ${perIp.limit}/min`);
    // Twelve pins (VOLYA included), same cold Home: history stays three coins and holdings
    // ride the wallets answer. 
    assert.equal(PINNED_JETTONS.length, 12);
    assert.deepEqual([...JETTON_HISTORY_IDS], ["usdt", "not", "dogs"]);
    // TON X-ray and collectibles now fit that same minute too.
    assert.equal(home + c.tonXrayCore + prepare + execute + c.retry, 47);
    assert.ok(home + c.tonXrayCore + c.tonXrayActivity + c.nfts + prepare + execute + c.retry <= perIp.limit);
    assert.equal(home + c.tonXrayCore + c.tonXrayActivity + c.nfts + prepare + execute + c.retry, 50);
    // Restoring the graph would put cold Home back to 27 and the trade minute to 59.
    assert.equal(home + c.balanceGraphDay, 27);
    for (const [file, names] of [
      ["./chain-balance.server.ts", ["chainBalance"]],
      ["./ton-history.server.ts", ["history"]],
      ["./ton-jettons.server.ts", ["jettonsBase"]],
      ["../telegram/ton-balance-history.server.ts", ["balanceGraphDay", "balanceGraph"]],
      ["./ton-send.server.ts", ["state", "fee", "broadcast", "confirm", "jettonWallet", "retry"]],
      ["./dedust-quote.server.ts", ["dedustQuoteWarm", "dedustQuoteCold", "retry"]],
      ["./stonfi-quote.server.ts", ["stonfiQuote", "stonfiQuoteV21", "retry"]],
      ["./ton-xray.server.ts", ["tonXrayCore", "tonXrayActivity"]],
      ["./ton-gift-check.server.ts", ["giftCheck"]],
    ] as const) {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      for (const n of names) assert.match(src, new RegExp(`TONCENTER_COST\\.${n}\\b`), `${file} charges ${n}`);
    }
    const homeSrc = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(homeSrc, /fetchPinnedJettonWallet|loadPinnedHolding/, "no auto pinned contract read on mount");
    assert.match(homeSrc, /useTonJettons/, "holdings share the one jettons read");
  });
  it("Jetton Check: NOT gets registry identity but no USDT exemptions", () => {
    const json = { jetton_masters: [{ address: tonAddressIdentity(NOT.master), total_supply: "102452655868343930134", mintable: true, admin_address: null, jetton_content: {} }], metadata: {} };
    const p = parseJettonMaster(json, NOT.master)!;
    assert.equal(p.symbol, "NOT"); assert.equal(p.decimals, 9); assert.equal(p.officialPinned, false);
  });
});
