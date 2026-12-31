// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Adversarial tests for the full-screen TON Send screen's pure rules (UI only).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Address } from "@ton/core";
import {
  MEMO_WARNING, SEND_ASSET_CAP_UNITS, SEND_ASSET_DECIMALS, SEND_CHIP_MIN_UNITS, USDT_GAS_MESSAGE, USDT_GRAM_NEEDED_NANO,
  amountMessage, amountState, balanceToBaseUnits, chipUnits, chipValue, destinationWarning, fromBaseUnits,
  isOwnTonAddress, parseSendAmount, recipientState, sendChipOptions, sendKeypadPress, sendMax, tonSendGate, visibleSendAssets,
  usdValue, usdtGasState, type SendAsset, type SendBalances,
} from "./ton-send-rules.ts";
import type { KeypadKey } from "../telegram/keypad.ts";
import { TON_FEE_RESERVE_NANO, TON_SEND_CAP_NANO, parseTonAmount } from "./ton-send.ts";
import { USDT_GAS_NANO, USDT_SEND_CAP_UNITS, parseUsdtAmount } from "./ton-jetton.ts";

const G = 1_000_000_000n; // 1 GRAM in nanotons
const U = 1_000_000n; // 1 USDT in micro-units
const type = (asset: SendAsset, keys: string, start = "") =>
  [...keys].reduce((v, k) => sendKeypadPress(asset, v, (k === "<" ? "back" : k) as KeypadKey), start);

// Public abandon-phrase vector (also used by ton-send.test.ts); not anyone's funds.
const OWN_UQ = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const OWN = Address.parse(OWN_UQ);
const OWN_EQ = OWN.toString({ bounceable: true, urlSafe: true });
const OWN_RAW = OWN.toRawString();
const OWN_TESTNET = OWN.toString({ bounceable: false, testOnly: true, urlSafe: true });
const OTHER = Address.parse(`0:${"1".repeat(64)}`);
const OTHER_EQ = OTHER.toString({ bounceable: true, urlSafe: true });
const OTHER_UQ = OTHER.toString({ bounceable: false, urlSafe: true });

describe("Send limits on the SHARED keypad (lib/telegram/keypad.ts)", () => {
  it("keeps one dot only; repeated dots are ignored", () => {
    assert.equal(type("GRAM", "1..2.3"), "1.23");
    assert.equal(type("GRAM", "...."), "0.");
    assert.equal(type("USDT", "5.0.0"), "5.00");
  });
  it("leading dot becomes 0.", () => assert.equal(type("GRAM", ".5"), "0.5"));
  it("no leading zeros: 0 then digit replaces, 0 then 0 stays 0", () => {
    assert.equal(type("GRAM", "0"), "0");
    assert.equal(type("GRAM", "000"), "0");
    assert.equal(type("GRAM", "007"), "7");
    assert.equal(type("GRAM", "0.0"), "0.0");
    assert.equal(type("GRAM", "00.05"), "0.05");
  });
  it("GRAM stops at 9 decimals, USDT at 6; extra taps ignored, never rounded", () => {
    assert.equal(type("GRAM", "1.1234567899999"), "1.123456789");
    assert.equal(type("USDT", "1.12345699999"), "1.123456");
    assert.equal(type("USDT", "0.0000009"), "0.000000");
  });
  it("backspace to empty and past empty", () => {
    assert.equal(type("GRAM", "12.5<<<<"), "");
    assert.equal(type("GRAM", "<<<"), "");
    assert.equal(type("GRAM", "1.<"), "1");
    assert.equal(type("GRAM", "0.<"), "0");
  });
  it("huge numbers stop at the existing parser's whole-digit limit", () => {
    assert.equal(type("GRAM", "1".repeat(30)), "1".repeat(9));
    assert.equal(type("USDT", "9".repeat(30)), "9".repeat(12));
    assert.ok(parseTonAmount(type("GRAM", "9".repeat(30))) !== null);
    assert.ok(parseUsdtAmount(type("USDT", "9".repeat(30))) !== null);
  });
  it("over-cap amounts are KEPT (never clamped) and Continue is blocked with a message", () => {
    assert.equal(type("GRAM", "76"), "76");
    assert.equal(type("GRAM", "75.000000001"), "75.000000001");
    const s = amountState("GRAM", "75.000000001", { gramNano: 1000n * G, usdtUnits: null });
    assert.equal(s.kind, "over_cap");
    assert.match(amountMessage("GRAM", s)!, /up to 75 GRAM per send/);
    assert.equal(amountState("USDT", "50.000001", { gramNano: G, usdtUnits: 1000n * U }).kind, "over_cap");
    assert.match(amountMessage("USDT", amountState("USDT", "51", { gramNano: G, usdtUnits: 1000n * U }))!, /up to 50 USDT/);
  });
  it("junk starting values are reset, never trusted", () => {
    for (const junk of ["1e3", "-1", "1..2", " 1", "Infinity", "NaN", "0x10", "1,5"])
      assert.equal(sendKeypadPress("GRAM", junk, "5"), "5", junk);
  });
  it("every keypad value round-trips through the existing parsers exactly", () => {
    const seeds = ["0.000000001", "75", "74.999999999", "0.5", "12.", "1.000000000"];
    for (const v of seeds) {
      const typed = type("GRAM", v);
      const units = parseSendAmount("GRAM", typed);
      assert.equal(units, parseTonAmount(typed.replace(/\.$/, "")), v);
    }
    assert.equal(parseSendAmount("USDT", type("USDT", "0.000001")), 1n);
    assert.equal(parseSendAmount("USDT", type("USDT", "50")), USDT_SEND_CAP_UNITS);
    assert.equal(parseSendAmount("GRAM", "5."), 5n * G);
    assert.equal(parseSendAmount("GRAM", "0"), null);
    assert.equal(parseSendAmount("GRAM", ""), null);
  });
});

describe("Max, quick buttons and balances (exact base units)", () => {
  const gram = (n: bigint): SendBalances => ({ gramNano: n, usdtUnits: null });
  it("GRAM Max = min(balance − 0.05 fee reserve, 75)", () => {
    assert.equal(TON_FEE_RESERVE_NANO, 50_000_000n);
    assert.equal(sendMax("GRAM", gram(10n * G)), 10n * G - 50_000_000n);
    assert.equal(sendMax("GRAM", gram(1000n * G)), TON_SEND_CAP_NANO);
    assert.equal(sendMax("GRAM", gram(75n * G + 50_000_000n)), TON_SEND_CAP_NANO);
    assert.equal(sendMax("GRAM", gram(75n * G + 49_999_999n)), 75n * G - 1n);
  });
  it("GRAM Max never negative: zero, dust, exactly the reserve", () => {
    for (const b of [0n, 1n, 49_999_999n, 50_000_000n]) assert.equal(sendMax("GRAM", gram(b)), 0n, String(b));
    assert.equal(chipValue("GRAM", "max", gram(0n)), null);
    assert.equal(chipValue("GRAM", 25, gram(50_000_000n)), null);
  });
  it("USDT Max = min(USDT balance, 50), independent of GRAM", () => {
    assert.equal(sendMax("USDT", { gramNano: 0n, usdtUnits: 12_345_678n }), 12_345_678n);
    assert.equal(sendMax("USDT", { gramNano: 0n, usdtUnits: 999n * U }), USDT_SEND_CAP_UNITS);
    assert.equal(sendMax("USDT", { gramNano: null, usdtUnits: 0n }), 0n);
  });
  it("Max never exceeds balance or cap across a sweep", () => {
    for (let i = 0n; i < 2000n; i += 7n) {
      const b = i * 37_000_003n;
      const m = sendMax("GRAM", gram(b))!;
      assert.ok(m >= 0n && m <= TON_SEND_CAP_NANO && (m === 0n || m + TON_FEE_RESERVE_NANO <= b));
      const u = i * 30_001n;
      const mu = sendMax("USDT", { gramNano: G, usdtUnits: u })!;
      assert.ok(mu >= 0n && mu <= USDT_SEND_CAP_UNITS && mu <= u);
    }
  });
  it("percentage chips are exact in nano units, rounded down", () => {
    const b = gram(10n * G + 50_000_000n + 3n); // Max = 10 GRAM + 3 nano
    assert.equal(chipUnits("GRAM", 25, b), (10n * G + 3n) / 4n);
    assert.equal(chipUnits("GRAM", 50, b), (10n * G + 3n) / 2n);
    assert.equal(chipUnits("GRAM", 75, b), ((10n * G + 3n) * 75n) / 100n);
    assert.equal(chipValue("GRAM", 25, b), "2.5");
    assert.equal(chipValue("GRAM", 50, b), "5.000000001");
    assert.equal(chipValue("GRAM", "max", b), "10.000000003");
    const u: SendBalances = { gramNano: G, usdtUnits: 3n };
    assert.equal(chipUnits("USDT", 25, u), 0n);
    assert.equal(chipValue("USDT", 25, u), null);
    assert.equal(chipValue("USDT", "max", u), "0.000003");
  });
  it("chip values are valid keypad strings, parse to the same units, and pass amountState", () => {
    const b: SendBalances = { gramNano: 123_456_789_123n, usdtUnits: 77_777_777n };
    for (const asset of ["GRAM", "USDT"] as const) for (const c of [25, 50, 75, "max"] as const) {
      const v = chipValue(asset, c, b)!;
      assert.equal(type(asset, v), v, `${asset} ${c} is typeable on the keypad`);
      assert.equal(parseSendAmount(asset, v), chipUnits(asset, c, b));
      assert.equal(amountState(asset, v, b).kind, "ok", `${asset} ${c}`);
    }
  });
  it("quick chips hidden when Max is zero or dust; dust chips deduped", () => {
    const labels = (asset: SendAsset, b: SendBalances) => sendChipOptions(asset, b).map((c) => c.label);
    assert.deepEqual(labels("GRAM", { gramNano: 10n * G, usdtUnits: null }), ["25%", "50%", "75%", "Max"]);
    assert.deepEqual(labels("GRAM", { gramNano: 0n, usdtUnits: null }), []);
    assert.deepEqual(labels("GRAM", { gramNano: 50_000_000n, usdtUnits: null }), [], "exactly the fee reserve -> Max 0");
    assert.deepEqual(labels("GRAM", { gramNano: 50_000_000n + SEND_CHIP_MIN_UNITS.GRAM - 1n, usdtUnits: null }), [], "Max below dust floor");
    assert.deepEqual(labels("GRAM", { gramNano: 50_000_000n + SEND_CHIP_MIN_UNITS.GRAM, usdtUnits: null }), ["Max"], "only Max at the floor");
    assert.deepEqual(labels("USDT", { gramNano: G, usdtUnits: 3n }), [], "0.000003 USDT is dust");
    assert.deepEqual(labels("USDT", { gramNano: G, usdtUnits: 20_000n }), ["50%", "75%", "Max"], "25% below floor dropped");
    assert.deepEqual(labels("USDT", { gramNano: G, usdtUnits: null }), []);
    // Deduped: every remaining chip has a distinct amount, in ascending order, never above Max.
    for (let i = 1n; i < 400n; i += 3n) for (const asset of ["GRAM", "USDT"] as const) {
      const b: SendBalances = { gramNano: 50_000_000n + i * 997_001n, usdtUnits: i * 1_003n };
      const opts = sendChipOptions(asset, b);
      const units = opts.map((o) => o.units);
      assert.equal(new Set(units).size, units.length, `${asset} ${i} dup`);
      for (let k = 1; k < units.length; k++) assert.ok(units[k - 1]! < units[k]!);
      for (const o of opts) {
        assert.ok(o.units >= SEND_CHIP_MIN_UNITS[asset] && o.units <= sendMax(asset, b)!);
        assert.equal(parseSendAmount(asset, o.value), o.units);
      }
    }
  });
  it("no quick buttons when the balance is unknown", () => {
    for (const c of [25, 50, 75, "max"] as const) {
      assert.equal(chipUnits("GRAM", c, { gramNano: null, usdtUnits: 5n * U }), null);
      assert.equal(chipUnits("USDT", c, { gramNano: 5n * G, usdtUnits: null }), null);
    }
    assert.equal(sendMax("GRAM", { gramNano: null, usdtUnits: null }), null);
  });
  it("balance strings are truncated, never rounded up; junk is unknown, not zero", () => {
    assert.equal(balanceToBaseUnits("1.9999999999", 9), 1_999_999_999n);
    assert.equal(balanceToBaseUnits("12345678", 0), 12_345_678n);
    for (const j of [null, undefined, "", "1e9", "-1", "abc", "1.2.3", " 1"]) assert.equal(balanceToBaseUnits(j as string, 9), null);
    assert.equal(fromBaseUnits(1n, 9), "0.000000001");
    assert.equal(fromBaseUnits(75n * G, 9), "75");
  });
});

describe("amount state against balances", () => {
  it("zero and empty never continue", () => {
    for (const v of ["", "0", "0.", "0.000"]) assert.equal(amountState("GRAM", v, { gramNano: G, usdtUnits: null }).kind, "empty", v);
  });
  it("insufficient GRAM and GRAM that leaves no fee reserve", () => {
    assert.equal(amountState("GRAM", "2", { gramNano: G, usdtUnits: null }).kind, "over_balance");
    assert.equal(amountState("GRAM", "1", { gramNano: G, usdtUnits: null }).kind, "needs_fee");
    assert.equal(amountState("GRAM", "0.95", { gramNano: G, usdtUnits: null }).kind, "ok");
    assert.equal(amountState("GRAM", "0.950000001", { gramNano: G, usdtUnits: null }).kind, "needs_fee");
    assert.equal(amountState("GRAM", "0.1", { gramNano: 0n, usdtUnits: null }).kind, "over_balance");
  });
  it("unknown balance may continue but is never called checked", () => {
    const s = amountState("GRAM", "1", { gramNano: null, usdtUnits: null });
    assert.deepEqual(s, { kind: "ok", units: G, checked: false });
  });
  it("USDT needs ≥ 0.15 GRAM available (gas 0.1 + reserve 0.05)", () => {
    assert.equal(USDT_GRAM_NEEDED_NANO, USDT_GAS_NANO + TON_FEE_RESERVE_NANO);
    assert.equal(USDT_GRAM_NEEDED_NANO, 150_000_000n);
    assert.equal(usdtGasState(0n), "short");
    assert.equal(usdtGasState(149_999_999n), "short");
    assert.equal(usdtGasState(150_000_000n), "ok");
    assert.equal(usdtGasState(null), "unknown");
    const s = amountState("USDT", "10", { gramNano: 0n, usdtUnits: 100n * U });
    assert.equal(s.kind, "needs_gas");
    assert.equal(amountMessage("USDT", s), USDT_GAS_MESSAGE);
    assert.match(USDT_GAS_MESSAGE, /0\.15 GRAM/);
    assert.equal(amountState("USDT", "10", { gramNano: 150_000_000n, usdtUnits: 100n * U }).kind, "ok");
  });
  it("USDT over balance", () => {
    assert.equal(amountState("USDT", "10.000001", { gramNano: G, usdtUnits: 10n * U }).kind, "over_balance");
    assert.equal(amountState("USDT", "10", { gramNano: G, usdtUnits: 10n * U }).kind, "ok");
  });
  it("decimals per asset come from the existing constants", () => {
    assert.equal(SEND_ASSET_DECIMALS.GRAM, 9);
    assert.equal(SEND_ASSET_DECIMALS.USDT, 6);
    assert.equal(SEND_ASSET_CAP_UNITS.GRAM, 75n * G);
    assert.equal(SEND_ASSET_CAP_UNITS.USDT, 50n * U);
  });
});

describe("recipient checks", () => {
  const FROM = OWN_UQ;
  it("refuses raw, testnet, typo'd and junk addresses with the existing words", () => {
    const raw = recipientState(OTHER.toRawString(), FROM);
    assert.equal(raw.ok, false);
    assert.match((raw as { error: string }).error, /not the raw form/);
    const test = recipientState(OTHER.toString({ testOnly: true, urlSafe: true }), FROM);
    assert.equal(test.ok, false);
    assert.match((test as { error: string }).error, /testnet/i);
    const typo = recipientState(`${OTHER_UQ.slice(0, -1)}${OTHER_UQ.endsWith("A") ? "B" : "A"}`, FROM);
    assert.equal(typo.ok, false);
    for (const junk of ["nope", "<script>alert(1)</script>", "UQ", "0:zz"]) assert.equal(recipientState(junk, FROM).ok, false, junk);
    assert.deepEqual(recipientState("   ", FROM), { ok: false, error: null });
  });
  it("accepts bounceable EQ and non-bounceable UQ of another wallet", () => {
    const eq = recipientState(OTHER_EQ, FROM);
    const uq = recipientState(OTHER_UQ, FROM);
    assert.ok(eq.ok && eq.bounceable === true);
    assert.ok(uq.ok && uq.bounceable === false);
  });
  it("own wallet in EQ, UQ (and raw/testnet identity) all count as own", () => {
    assert.ok(isOwnTonAddress(OWN_UQ, OWN_UQ));
    assert.ok(isOwnTonAddress(OWN_EQ, OWN_UQ));
    assert.ok(isOwnTonAddress(OWN_UQ, OWN_EQ));
    assert.ok(isOwnTonAddress(OWN_RAW, OWN_UQ));
    assert.ok(isOwnTonAddress(OWN_TESTNET, OWN_UQ));
    assert.ok(!isOwnTonAddress(OTHER_EQ, OWN_UQ));
    assert.ok(!isOwnTonAddress("junk", OWN_UQ));
    for (const own of [OWN_UQ, OWN_EQ]) {
      const r = recipientState(own, OWN_UQ);
      assert.deepEqual(r, { ok: false, error: "That's this wallet's own TON address." }, own);
    }
  });
});

describe("gates, warnings and USD", () => {
  it("locked, private-key and loading wallets never reach the send flow", () => {
    assert.equal(tonSendGate("ready", true), "ready");
    assert.equal(tonSendGate("ready", false), "locked");
    assert.equal(tonSendGate("locked", true), "locked");
    assert.equal(tonSendGate("locked", false), "locked");
    assert.equal(tonSendGate("no-phrase", true), "no-phrase");
    assert.equal(tonSendGate("loading", true), "loading");
  });
  it("unused/frozen destination warnings come only from prepare data", () => {
    assert.match(destinationWarning("uninitialized", false)!, /never been used/);
    assert.match(destinationWarning("nonexist", true)!, /bounces the GRAM back/);
    assert.match(destinationWarning("frozen", false)!, /frozen/);
    assert.equal(destinationWarning("active", true), null);
    assert.equal(destinationWarning(null, true), null);
    assert.equal(destinationWarning(undefined, false), null);
  });
  it("memo warning says public and exchange", () => {
    assert.match(MEMO_WARNING, /public/);
    assert.match(MEMO_WARNING, /exchange/);
  });
  it("USD only from a real price string; USDT never assumed $1", () => {
    assert.equal(usdValue(10n * U, 6, undefined), null);
    assert.equal(usdValue(10n * U, 6, null), null);
    for (const junk of ["", "NaN", "1e3", "-1", "$1", "1,000", "0", "0.0", "0.000000", "-0.5"]) assert.equal(usdValue(10n * U, 6, junk), null, junk);
    assert.equal(usdValue(10n * U, 6, "0.9987"), "$9.98");
    assert.equal(usdValue(3n * G + 333_333_333n, 9, "5.4321"), "$18.10");
    assert.equal(usdValue(1n, 9, "5"), "$0.00");
    assert.equal(usdValue(1_000_000n * G, 9, "1.5"), "$1,500,000.00");
  });
});


describe("Telegram picker: GRAM first, held jettons only, search finds the rest", () => {
  it("unheld and unknown jettons stay out of the list", () => {
    assert.deepEqual(visibleSendAssets({ gramNano: G, usdtUnits: 0n, jettonUnits: { not: 0n, dogs: null } }, "", "GRAM"), ["GRAM"]);
    assert.deepEqual(visibleSendAssets({ gramNano: null, usdtUnits: null }, "", "GRAM"), ["GRAM"]);
  });
  it("held jettons show after GRAM; selected coin never strands", () => {
    assert.deepEqual(visibleSendAssets({ gramNano: G, usdtUnits: 0n, jettonUnits: { not: 5_000_000_000n, dogs: 0n } }, "", "GRAM"), ["GRAM", "not"]);
    assert.deepEqual(visibleSendAssets({ gramNano: G, usdtUnits: null }, "", "volya"), ["GRAM", "volya"]);
  });
  it("search reveals unheld pinned jettons by symbol or name", () => {
    assert.deepEqual(visibleSendAssets({ gramNano: G, usdtUnits: null }, "vol", "GRAM"), ["GRAM", "volya"]);
    assert.ok(visibleSendAssets({ gramNano: G, usdtUnits: null }, "notcoin", "GRAM").includes("not"));
    assert.deepEqual(visibleSendAssets({ gramNano: G, usdtUnits: null }, "zzz", "GRAM"), ["GRAM"]);
  });
});
