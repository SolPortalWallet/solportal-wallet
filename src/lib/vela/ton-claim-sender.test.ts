// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { createTgClaimLink, formatGram, parseGramAmount, tgClaimDmText, tonTestnetForm } from "./ton-claim-sender.ts";
import { assertTgClaimStoreWritable, checkTgHandle, readTgClaimState, TG_CLAIM_LINKS_KEY } from "./ton-claim-store.ts";
import { tonClaimAddress } from "./ton-claim-link.ts";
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
      "const pending = copyTextNow(tgClaimDmText(sealed.amountNano, sealed.url)); // synchronous start, inside the tap",
      "const pending = copyTextLater(async () => {",
      "Copy failed — long-press the address above",
      "Copied — paste it in the faucet",
    ]) assert.ok(page.includes(pin), pin);
    // copyAgain must not be async: an await before the clipboard call ends the tap window.
    assert.ok(!/async function copyAgain/.test(page));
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
  it("fee unpinned refuses before pending record (no junk)", async () => {
    const store = memStore();
    await assert.rejects(createTgClaimLink(base, {
      store, seal, seed: new Uint8Array(32).fill(3),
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
    assert.equal(broadcasts, 1);
    const s = readTgClaimState(store);
    assert.equal(s.kind !== "corrupt" && s.records[0]?.funding, "pending");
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

describe("funding signer", () => {
  const key = new Uint8Array(32).fill(11);
  const dest = tonClaimAddress(new Uint8Array(32).fill(3), "testnet");
  it("refuses entirely while fee wallet unpinned (not a live oracle)", async () => {
    const soon = Math.floor(Date.now() / 1000) + 120;
    await assert.rejects(signTonClaimFundingWithKey(key, {
      legs: [{ to: dest, valueNano: 1_050_000_000n, bounce: false }, { to: FEE, valueNano: 5_000_000n, bounce: false }],
      seqno: 0, validUntil: soon, deploy: true,
    }), /not open yet/);
  });
});
