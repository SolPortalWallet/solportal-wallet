// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { createTgClaimLink, formatGram, parseGramAmount, tgClaimDmText, tgClaimRefreshOutcome, tonTestnetForm } from "./ton-claim-sender.ts";
import { assertTgClaimStoreWritable, checkTgHandle, markTgClaimBroadcast, markTgFundingConfirmed, markTgFundingFailed, readTgClaimState, TG_CLAIM_LINKS_KEY } from "./ton-claim-store.ts";
import { TON_CLAIM_FEE_RESERVE_NANO, TON_CLAIM_FEE_WALLETS, tonClaimAddress } from "./ton-claim-link.ts";
import { TON_CLAIM_TESTNET_SENDER_SUBWALLET, tonFriendlyAddress } from "./ton-address-codec.ts";
import { TON_V4_SUBWALLET, tonV4R2AccountId } from "./ton-v4r2.ts";
import { ed25519 } from "@noble/curves/ed25519.js";
import { Buffer } from "buffer";
import { signTonClaimFundingWithKey } from "./mainnet-multichain.ts";

const FEE = tonClaimAddress(new Uint8Array(32).fill(7), "testnet");
function memStore(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}
const seal = async () => ({ kind: "device" as const, blob: { iv: "aXY=", ct: "Y3Q=" } });
const sender = tonClaimAddress(new Uint8Array(32).fill(9), "testnet");

describe("tg claim sender pure", () => {
  it("parses/formats GRAM exact, refuses excess precision", () => {
    assert.equal(parseGramAmount("1.5"), 1_500_000_000n);
    assert.equal(parseGramAmount(".1"), 100_000_000n);
    assert.equal(parseGramAmount(" .25 "), 250_000_000n);
    assert.equal(parseGramAmount("1."), 1_000_000_000n);
    assert.equal(parseGramAmount(".000000001"), 1n);
    assert.equal(parseGramAmount("0.000000001"), 1n);
    assert.equal(parseGramAmount("24.95"), 24_950_000_000n);
    assert.equal(parseGramAmount("1.0000000001"), null);
    assert.equal(parseGramAmount(".1234567891"), null);
    for (const bad of ["", ".", "0", "0.0", ".0", "-1", "+1", "1e2", "1,5", "1.2.3", "1 0", "abc"])
      assert.equal(parseGramAmount(bad), null, bad);
    assert.equal(formatGram(1_500_000_000n), "1.5");
    assert.match(tgClaimDmText(1_000_000_000n, "https://x/claim-ton#t1tAAA"), /anyone with this link can claim it/);
  });
  it("page clears stale error on amount/preset/handle/note edit and Back", () => {
    const page = readFileSync(new URL("../../components/vela/ton-claim-gram-page.tsx", import.meta.url), "utf8");
    for (const pin of [
      "setAmount(String(p)); setError(null)",
      "setAmount(e.target.value); setError(null)",
      "setHandle(e.target.value); setError(null)",
      "setNote(e.target.value); setError(null)",
      'setStep("send"); setError(null); }}>Back',
    ]) assert.ok(page.includes(pin), pin);
  });
  it("page copies go through the iOS-safe helper, never raw clipboard (Telegram webview)", () => {
    const page = readFileSync(new URL("../../components/vela/ton-claim-gram-page.tsx", import.meta.url), "utf8");
    assert.ok(!/navigator\.clipboard/.test(page), "raw clipboard write fails silently in Telegram iOS webview");
    assert.ok(!/async function copyText\(/.test(page), "old await-then-copy helper is gone");
    for (const pin of [
      "const pending = copyTextNow(sender); // synchronous start, inside the tap",
      'const pending = copyTextNow(tgClaimDmText(sealed.amountNano, sealed.url, "mainnet")); // synchronous start, inside the tap',
      "const pending = copyTextLater(async () => {",
      "Copy failed — long-press the address above",
      "Copied — send GRAM to it",
    ]) assert.ok(page.includes(pin), pin);
    // copyAgain must not be async: an await before the clipboard call ends the tap window.
    assert.ok(!/async function copyAgain/.test(page));
    // Seal is enabled now the fee wallet is pinned; testnet wording stays exact.
    assert.ok(!page.includes("TON_CLAIM_FEE_WALLET"), "no fee-pin gate left on the page");
    assert.ok(!page.includes("sealing opens once"), "gate copy removed");
    assert.ok(page.includes('disabled={busy} onClick={() => void seal()}'), "Seal enabled");
    assert.ok(page.includes("Seal <em"));
    assert.ok(page.includes("in a DM."));
    assert.ok(!page.includes("TESTNET · NOT REAL GRAM"));
    assert.ok(page.includes("10 GRAM MAX"));
    // Pending reconciliation wired: outcome helper + mark confirmed + refresh.
    for (const pin of ["tgClaimRefreshOutcome(rec, deriveTonClaimStatus(state))",
      "markTgFundingConfirmed(localStorage, rec.id)", "markTgFundingFailed(localStorage, rec.id)",
      "if (changed) refreshRecords();", 'refreshing ? "Checking…" : "Refresh status"',
      "still pending, wait a minute and tap Refresh again", "some checks failed — try again in a minute",
      "that seal didn't land — marked Not sent, seal it again", "refreshingRef.current || busy"])
      assert.ok(page.includes(pin), pin);
    assert.match(page, /function copyAgain\(rec: TgClaimRecord\) \{/);
  });
  it("handle label validated, reserved refused", () => {
    assert.deepEqual(checkTgHandle("@valid_name"), { ok: true, handle: "@valid_name" });
    assert.equal(checkTgHandle("@telegram").ok, false);
    assert.equal(checkTgHandle("@ab").ok, false);
    assert.deepEqual(checkTgHandle(""), { ok: true, handle: null });
  });
  it("testnet form flips flag, same account", () => {
    const t = tonTestnetForm(sender);
    assert.equal(t, sender);
  });
});

describe("tg claim store", () => {
  it("canary refuses silent-drop storage", () => {
    const drop = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    assert.throws(() => assertTgClaimStoreWritable(drop), /can't save/);
  });
  it("corrupt preserved, reads corrupt", () => {
    const s = memStore({ [TG_CLAIM_LINKS_KEY]: "{nope" });
    assert.equal(readTgClaimState(s).kind, "corrupt");
    assert.throws(() => assertTgClaimStoreWritable(s), /could not be read/);
    assert.equal(s.map.get(TG_CLAIM_LINKS_KEY), "{nope");
  });
});

describe("createTgClaimLink", () => {
  const base = { amountNano: 1_000_000_000n, handle: "@friend_name", note: "", senderAddress: sender };
  it("explicit feeWallet:null pin override refuses before pending record (no junk)", async () => {
    const store = memStore();
    await assert.rejects(createTgClaimLink(base, {
      store, seal, seed: new Uint8Array(32).fill(3), pins: { feeWallet: null },
      signFunding: async () => { throw new Error("must not sign"); },
    }), /fee wallet not pinned/);
    assert.equal(readTgClaimState(store).kind, "empty");
  });
  it("pending before signing, confirmed marks funding, legs exact in confirm", async () => {
    const store = memStore();
    let pendingAtSign = false;
    const api = async (body: Record<string, unknown>) => {
      if (body.action === "state") return { state: "active", balanceNano: "5000000000", lastLt: "10", seqno: 4, syncUtime: null };
      if (body.action === "fee") return { feeNano: "10000000" };
      if (body.action === "broadcast") return { outcome: "accepted" };
      if (body.action === "confirm") return { txs: [{ lt: "11", hash: "h", inBodyHash: "bh", outs: [
        { destination: tonClaimAddress(new Uint8Array(32).fill(3), "testnet"), valueNano: "1050000000" },
        { destination: FEE, valueNano: "5000000" },
      ] }] };
      throw new Error("bad action");
    };
    const r = await createTgClaimLink(base, {
      store, seal, api, seed: new Uint8Array(32).fill(3), pins: { feeWallet: FEE }, sleep: async () => {},
      signFunding: async (args) => {
        const s = readTgClaimState(store);
        pendingAtSign = s.kind !== "corrupt" && s.records[0]?.funding === "pending";
        assert.equal(args.legs.length, 2);
        assert.equal(args.legs[0]!.valueNano, 1_050_000_000n);
        return { boc: "b", estimateBody: "e", bodyHash: "bh", initCode: null, initData: null, from: sender };
      },
    });
    assert.equal(pendingAtSign, true);
    assert.equal(r.status, "confirmed");
    assert.match(r.url, /^https:\/\/app\.solportalwallet\.com\/claim-ton#t1t/);
    const s = readTgClaimState(store);
    assert.equal(s.kind !== "corrupt" && s.records[0]?.funding, "confirmed");
  });
  it("default production pin: legs pay the pinned testnet fee wallet", async () => {
    const store = memStore();
    const api = async (body: Record<string, unknown>) => {
      if (body.action === "state") return { state: "active", balanceNano: "5000000000", lastLt: "10", seqno: 4, syncUtime: null };
      if (body.action === "fee") return { feeNano: "10000000" };
      if (body.action === "broadcast") return { outcome: "accepted" };
      if (body.action === "confirm") return { txs: [{ lt: "11", hash: "h", inBodyHash: "bh", outs: [
        { destination: tonClaimAddress(new Uint8Array(32).fill(6), "testnet"), valueNano: "1050000000" },
        { destination: TON_CLAIM_FEE_WALLETS.testnet, valueNano: "5000000" },
      ] }] };
      throw new Error("bad action");
    };
    const r = await createTgClaimLink(base, {
      store, seal, api, seed: new Uint8Array(32).fill(6), sleep: async () => {},
      signFunding: async (args) => {
        assert.deepEqual(args.legs[1], { to: TON_CLAIM_FEE_WALLETS.testnet, valueNano: 5_000_000n, bounce: false });
        return { boc: "b", estimateBody: "e", bodyHash: "bh", initCode: null, initData: null, from: sender };
      },
    });
    assert.equal(r.status, "confirmed");
  });
  it("ambiguous broadcast stays pending unknown, never resent", async () => {
    const store = memStore();
    let broadcasts = 0;
    const api = async (body: Record<string, unknown>) => {
      if (body.action === "state") return { state: "active", balanceNano: "5000000000", lastLt: "10", seqno: 4, syncUtime: null };
      if (body.action === "fee") return { feeNano: "10000000" };
      if (body.action === "broadcast") { broadcasts++; return { outcome: "unknown" }; }
      return { txs: [] };
    };
    const r = await createTgClaimLink(base, {
      store, seal, api, seed: new Uint8Array(32).fill(4), pins: { feeWallet: FEE }, sleep: async () => {}, polls: 2,
      signFunding: async () => ({ boc: "b", estimateBody: "e", bodyHash: "bh", initCode: null, initData: null, from: sender }),
    });
    assert.equal(r.status, "unknown");
    assert.equal(r.status === "unknown" && r.reason, "unknown");
    assert.equal(broadcasts, 1);
    const s = readTgClaimState(store);
    assert.equal(s.kind !== "corrupt" && s.records[0]?.funding, "pending");
    assert.ok(s.kind !== "corrupt" && typeof s.records[0]?.validUntil === "number" && s.records[0]!.validUntil! > 0,
      "expiry stamped before broadcast so Refresh can resolve it");
  });
  it("provably-not-sent marks record failed, never copyable pending", async () => {
    const store = memStore();
    const api = async () => ({ state: "active", balanceNano: "0", seqno: 0, lastLt: "0" });
    await assert.rejects(createTgClaimLink(base, {
      store, seal, api, seed: new Uint8Array(32).fill(5), pins: { feeWallet: FEE },
      signFunding: async () => { throw new Error("no"); },
    }), /Not enough testnet GRAM/);
    const s = readTgClaimState(store);
    assert.equal(s.kind !== "corrupt" && s.records[0]?.funding, "failed");
  });
  it("device clock far ahead of chain refuses before signing, record failed", async () => {
    const store = memStore();
    const api = async (body: Record<string, unknown>) => {
      if (body.action === "state") return { state: "active", balanceNano: "5000000000", lastLt: "10", seqno: 4, syncUtime: 1_700_000_000 };
      throw new Error("must not reach fee/broadcast");
    };
    await assert.rejects(createTgClaimLink(base, {
      store, seal, api, seed: new Uint8Array(32).fill(8), pins: { feeWallet: FEE }, sleep: async () => {},
      nowSeconds: () => 1_700_000_000 + 3600,
      signFunding: async () => { throw new Error("must not sign"); },
    }), /clock disagree/);
    const s = readTgClaimState(store);
    assert.equal(s.kind !== "corrupt" && s.records[0]?.funding, "failed");
  });
  it("store transitions are conditional: confirmed can never be overwritten failed", async () => {
    const store = memStore();
    const api = async (body: Record<string, unknown>) => {
      if (body.action === "state") return { state: "active", balanceNano: "5000000000", lastLt: "10", seqno: 4, syncUtime: null };
      if (body.action === "fee") return { feeNano: "10000000" };
      if (body.action === "broadcast") return { outcome: "unknown" };
      return { txs: [] };
    };
    const r = await createTgClaimLink(base, {
      store, seal, api, seed: new Uint8Array(32).fill(12), pins: { feeWallet: FEE }, sleep: async () => {}, polls: 1,
      signFunding: async () => ({ boc: "b", estimateBody: "e", bodyHash: "bh", initCode: null, initData: null, from: sender }),
    });
    assert.equal(markTgFundingConfirmed(store, r.record.id), true);
    assert.equal(markTgFundingFailed(store, r.record.id), false);
    assert.equal(markTgFundingConfirmed(store, r.record.id), false);
    assert.throws(() => markTgClaimBroadcast(store, "missing", 1, 1), /nothing was sent/);
    const s = readTgClaimState(store);
    assert.equal(s.kind !== "corrupt" && s.records[0]?.funding, "confirmed");
  });
  it("over-cap and min refused", async () => {
    const store = memStore();
    await assert.rejects(createTgClaimLink({ ...base, amountNano: 25_000_000_000n }, {
      store, seal, pins: { feeWallet: FEE }, signFunding: async () => { throw new Error("no"); },
    }), /beta limit/);
    await assert.rejects(createTgClaimLink({ ...base, amountNano: 50_000_000n }, {
      store, seal, pins: { feeWallet: FEE }, signFunding: async () => { throw new Error("no"); },
    }), /start at 0.1/);
  });
});

describe("pending reconciliation (must-fix A)", () => {
  const amount = 100_000_000n; // 0.1 GRAM
  const placed = amount + TON_CLAIM_FEE_RESERVE_NANO;
  const NOW = 1_800_000_000_000;
  const rec = (funding: "pending" | "confirmed" | "failed", takenBack = false, extra: { createdAt?: number; validUntil?: number; broadcastAt?: number } = {}) =>
    ({ funding, takenBack, amountNano: amount.toString(), createdAt: extra.createdAt ?? NOW, validUntil: extra.validUntil, broadcastAt: extra.broadcastAt });
  const empty = (syncUtime: number | null = Math.floor(NOW / 1000) + 3600, accountState: "nonexist" | "uninit" | "active" = "nonexist") =>
    ({ kind: "empty" as const, accountState, syncUtime, seqno: accountState === "active" ? 1 : 0 });
  const waiting = (balanceNano: bigint) => ({ kind: "waiting" as const, balanceNano, deploy: true, seqno: 0, lastLt: "1" });
  it("pending + exact placed (or more) confirms; dust below stays Pending", () => {
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending"), waiting(placed), NOW), { confirm: true, fail: false, label: "Waiting" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending"), waiting(placed + 1n), NOW), { confirm: true, fail: false, label: "Waiting" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending"), waiting(placed - 1n), NOW), { confirm: false, fail: false, label: "Pending" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending"), waiting(1n), NOW), { confirm: false, fail: false, label: "Pending" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending"), waiting(amount), NOW), { confirm: false, fail: false, label: "Pending" });
  });
  it("empty/frozen pending stays Pending before expiry, never failed from a read alone", () => {
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending"), empty(), NOW), { confirm: false, fail: false, label: "Pending" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending"), { kind: "frozen", balanceNano: placed }, NOW + 60 * 60_000),
      { confirm: false, fail: false, label: "Pending" });
    // Dust after expiry is not empty: stays Pending, never guessed dead.
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending"), waiting(1n), NOW + 60 * 60_000),
      { confirm: false, fail: false, label: "Pending" });
  });
  it("empty + expired marks Not sent; funded + expired still confirms (funded wins)", () => {
    const validUntil = Math.floor(NOW / 1000) + 120;
    const afterGrace = NOW + 15 * 60_000 + 1; // past max(validUntil+5m, createdAt+15m)
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending", false, { validUntil }), empty(), afterGrace),
      { confirm: false, fail: true, label: "Not sent" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending", false, { validUntil }), empty(), afterGrace - 2),
      { confirm: false, fail: false, label: "Pending" });
    // Stale/null chain sync, or active-but-drained, never proves Not sent.
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending", false, { validUntil }), empty(validUntil - 10), afterGrace),
      { confirm: false, fail: false, label: "Pending" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending", false, { validUntil }), empty(null), afterGrace),
      { confirm: false, fail: false, label: "Pending" });
    // Active + 0 + seqno>=1 = funded then swept (no-destroy): terminal Claimed, never Not sent/Pending.
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending", false, { validUntil }), empty(undefined, "active"), afterGrace),
      { confirm: false, fail: false, label: "Claimed" });
    // Tampered past validUntil cannot fail before createdAt/broadcast bounds.
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending", false, { validUntil: 1, broadcastAt: NOW }), empty(), NOW + 60_000),
      { confirm: false, fail: false, label: "Pending" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending", false, { validUntil }), waiting(placed), afterGrace),
      { confirm: true, fail: false, label: "Waiting" });
  });
  it("old record without validUntil resolves by createdAt + 15 min fallback", () => {
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending"), empty(), NOW + 15 * 60_000 + 1),
      { confirm: false, fail: true, label: "Not sent" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending"), empty(), NOW + 15 * 60_000 - 1),
      { confirm: false, fail: false, label: "Pending" });
  });
  it("failed/taken-back untouched even when funded/expired; confirmed labels unchanged", () => {
    const later = NOW + 60 * 60_000;
    assert.deepEqual(tgClaimRefreshOutcome(rec("failed"), waiting(placed), later), { confirm: false, fail: false, label: "Not sent" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("confirmed", true), waiting(placed), later), { confirm: false, fail: false, label: "Taken back" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("pending", true), empty(), later), { confirm: false, fail: false, label: "Taken back" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("confirmed"), waiting(placed), later), { confirm: false, fail: false, label: "Waiting" });
    assert.deepEqual(tgClaimRefreshOutcome(rec("confirmed"), empty(), later), { confirm: false, fail: false, label: "Claimed" });
    // Frozen is unknown, never Claimed.
    assert.deepEqual(tgClaimRefreshOutcome(rec("confirmed"), { kind: "frozen", balanceNano: placed }, later), { confirm: false, fail: false, label: "Check failed" });
  });
});

describe("funding signer", () => {
  const key = new Uint8Array(32).fill(11);
  const dest = tonClaimAddress(new Uint8Array(32).fill(3), "testnet");
  const pin = TON_CLAIM_FEE_WALLETS.testnet;
  const pub = ed25519.getPublicKey(key);
  const senderAddr = tonFriendlyAddress(tonV4R2AccountId(pub, TON_CLAIM_TESTNET_SENDER_SUBWALLET), { testOnly: true });
  const mainTestnet = tonFriendlyAddress(tonV4R2AccountId(pub, TON_V4_SUBWALLET), { testOnly: true });
  const legs = (claimTo = dest, feeTo = pin, partnerTo?: string) => [
    { to: claimTo, valueNano: 1_050_000_000n, bounce: false },
    { to: feeTo, valueNano: 5_000_000n, bounce: false },
    ...(partnerTo ? [{ to: partnerTo, valueNano: 2_500_000n, bounce: false }] : []),
  ];
  it("signs exact legs incl. pinned fee leg: BoC decodes, from is testnet sender, mode 1, expiry bound", async () => {
    const soon = Math.floor(Date.now() / 1000) + 120;
    const signed = await signTonClaimFundingWithKey(key, { legs: legs(), seqno: 0, validUntil: soon, deploy: true });
    assert.equal(signed.from, senderAddr);
    const ton = await import("@ton/core");
    const msg = ton.loadMessage(ton.Cell.fromBoc(Buffer.from(signed.boc, "base64"))[0]!.beginParse());
    assert.equal(msg.info.type, "external-in");
    if (msg.info.type === "external-in")
      assert.equal(msg.info.dest.toString({ testOnly: true, bounceable: false }), senderAddr);
    assert.ok(msg.init?.code && msg.init?.data, "deploy carries StateInit");
    const body = msg.body.beginParse();
    body.loadBuffer(64);
    assert.equal(body.loadUint(32), TON_CLAIM_TESTNET_SENDER_SUBWALLET);
    assert.equal(body.loadUint(32), soon);
    assert.equal(body.loadUint(32), 0);
    assert.equal(body.loadUint(8), 0);
    const want = [{ to: dest, valueNano: 1_050_000_000n }, { to: pin, valueNano: 5_000_000n }];
    for (const w of want) {
      assert.equal(body.loadUint(8), 1, "mode 1, no ignore-errors");
      const internal = ton.loadMessageRelaxed(body.loadRef().beginParse());
      assert.equal(internal.info.type, "internal");
      if (internal.info.type === "internal") {
        assert.equal(internal.info.bounce, false);
        assert.equal(internal.info.value.coins, w.valueNano);
        assert.equal(internal.info.dest.toString({ testOnly: true, bounceable: false }), w.to);
      }
    }
    // A third (partner) leg refuses while the partner map is empty/inert:
    // activation must teach the signer the pin+share in the same PR.
    const partner = tonClaimAddress(new Uint8Array(32).fill(21), "testnet");
    await assert.rejects(signTonClaimFundingWithKey(key,
      { legs: legs(dest, pin, partner), seqno: 1, validUntil: soon, deploy: false }), /changed since review/);
    await assert.rejects(signTonClaimFundingWithKey(key,
      { legs: legs(), seqno: 0, validUntil: soon + 10_000, deploy: true }), /expiry/);
  });
  it("refuses wrong fee account, fee leg to claim, claim/partner to pin or main account", async () => {
    const soon = Math.floor(Date.now() / 1000) + 120;
    const partner = tonClaimAddress(new Uint8Array(32).fill(21), "testnet");
    for (const bad of [
      legs(dest, FEE),               // wrong fee account
      legs(dest, dest),              // fee leg to claim address
      legs(pin, pin),                // claim leg to fee wallet
      legs(mainTestnet, pin),        // claim leg to main account
      legs(dest, pin, pin),          // partner leg to fee wallet
      legs(dest, pin, mainTestnet),  // partner leg to main account
      legs(dest, pin, dest),         // partner leg to claim address
      legs(dest, pin, partner).slice(0, 1), // one leg only
    ]) await assert.rejects(signTonClaimFundingWithKey(key,
      { legs: bad, seqno: 0, validUntil: soon, deploy: true }), /changed since review/);
  });
  it("refuses mainnet-flagged and bounceable legs in any position, incl. pin forms", async () => {
    const soon = Math.floor(Date.now() / 1000) + 120;
    const ton = await import("@ton/core");
    const form = (a: string, testOnly: boolean, bounceable: boolean) =>
      ton.Address.parse(a).toString({ testOnly, bounceable });
    for (const bad of [
      legs(form(dest, false, false), pin),                    // mainnet claim leg
      legs(dest, TON_CLAIM_FEE_WALLETS.mainnet),              // UQ pin form
      legs(dest, form(pin, false, true)),                     // EQ pin form
      legs(dest, form(pin, true, true)),                      // bounceable testnet pin form
      legs(form(dest, true, true), pin),                      // bounceable claim leg
    ]) await assert.rejects(signTonClaimFundingWithKey(key,
      { legs: bad, seqno: 0, validUntil: soon, deploy: true }), /changed since review/);
  });
  it("refuses over-cap total, bounce=true, zero value and any leg funding the sender in any form", async () => {
    const soon = Math.floor(Date.now() / 1000) + 120;
    const ton = await import("@ton/core");
    const form = (a: string, testOnly: boolean, bounceable: boolean) =>
      ton.Address.parse(a).toString({ testOnly, bounceable });
    await assert.rejects(signTonClaimFundingWithKey(key, { legs: [
      { to: dest, valueNano: 25_000_000_000n, bounce: false },
      { to: pin, valueNano: 125_000_000n, bounce: false },
    ], seqno: 0, validUntil: soon, deploy: true }), /beta limit/);
    for (const bad of [
      [{ to: dest, valueNano: 1_050_000_000n, bounce: true }, { to: pin, valueNano: 5_000_000n, bounce: false }],
      [{ to: dest, valueNano: 0n, bounce: false }, { to: pin, valueNano: 5_000_000n, bounce: false }],
      legs(senderAddr, pin),
      legs(dest, pin, senderAddr),
    ]) await assert.rejects(signTonClaimFundingWithKey(key,
      { legs: bad, seqno: 0, validUntil: soon, deploy: true }), /changed since review/);
    for (const bad of [legs(form(senderAddr, false, false), pin), legs(form(senderAddr, true, true), pin)])
      await assert.rejects(signTonClaimFundingWithKey(key,
        { legs: bad, seqno: 0, validUntil: soon, deploy: true }), /changed since review/);
  });
});
