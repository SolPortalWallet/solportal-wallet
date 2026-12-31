// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Own-address guard for native GRAM and USDT sends: identity (workchain + 32-byte hash), never
 * string. Real signers with a fixed test key, fake /api/ton-send — no network, no funds.
 * Every own form must reach the signing function and the broadcast ZERO times.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as tonCore from "@ton/core";
import { Address } from "@ton/core";
import { signTonJettonWithKey, signTonTransferWithKey, tonConnectAccountWithKey } from "./mainnet-multichain.ts";
import { executeTonTransfer, prepareTonTransfer, type TonWalletState } from "./ton-send-client.ts";
import { executeUsdtTransfer, prepareUsdtTransfer } from "./ton-jetton-client.ts";
import { deriveUsdtJettonWallet } from "./ton-jetton.ts";
import { isOwnTonAddress } from "./ton-send.ts";
import { tonAccountId } from "./ton-parse.ts";

const KEY = new Uint8Array(32).fill(1);
const OWN_UQ = "UQDvr_S6wiD4iy6Y6x2c_8yjv-O2bs4xp9bFiQ0w39evpYZV"; // v4R2 of KEY (pinned in ton-send.test.ts)
const own = Address.parse(OWN_UQ);
const OTHER = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";

const OWN_FORMS: Record<string, string> = {
  "EQ (bounceable)": own.toString({ bounceable: true }),
  "UQ (non-bounceable)": own.toString({ bounceable: false }),
  "EQ, standard base64 alphabet": own.toString({ bounceable: true, urlSafe: false }),
  "UQ, standard base64 alphabet": own.toString({ bounceable: false, urlSafe: false }),
  "raw 0:<hex>": own.toRawString(),
  "testnet bounceable": own.toString({ bounceable: true, testOnly: true }),
  "testnet non-bounceable": own.toString({ bounceable: false, testOnly: true }),
};
/** Same 32-byte hash, masterchain: a DIFFERENT account. */
const SAME_HASH_MASTERCHAIN = new Address(-1, own.hash).toString({ bounceable: false });
/** One base64 character changed: checksum no longer matches. */
const BAD_CHECKSUM = OWN_FORMS["EQ (bounceable)"]!.slice(0, 47) + (OWN_FORMS["EQ (bounceable)"]!.endsWith("A") ? "B" : "A");
const UNPARSABLE = "not-a-ton-address";

describe("isOwnTonAddress / tonAccountId (identity, not string)", () => {
  it("every form of the own account is own", () => {
    for (const [name, v] of Object.entries(OWN_FORMS)) assert.equal(isOwnTonAddress(OWN_UQ, v), true, name);
    // and in reverse: the own address given in any form
    for (const [name, v] of Object.entries(OWN_FORMS)) assert.equal(isOwnTonAddress(v, OWN_UQ), true, `own as ${name}`);
  });
  it("a different account is not own", () => {
    assert.equal(isOwnTonAddress(OWN_UQ, OTHER), false);
  });
  it("same hash on workchain -1 is a different account", () => {
    assert.equal(isOwnTonAddress(OWN_UQ, SAME_HASH_MASTERCHAIN), false);
    assert.equal(isOwnTonAddress(OWN_UQ, `-1:${own.hash.toString("hex")}`), false);
    assert.notEqual(tonAccountId(SAME_HASH_MASTERCHAIN), tonAccountId(OWN_UQ));
  });
  it("fails closed on bad checksum and unparsable input, on either side", () => {
    assert.equal(tonAccountId(BAD_CHECKSUM), null);
    assert.equal(tonAccountId(UNPARSABLE), null);
    assert.throws(() => isOwnTonAddress(OWN_UQ, BAD_CHECKSUM), /valid TON address/);
    assert.throws(() => isOwnTonAddress(OWN_UQ, UNPARSABLE), /valid TON address/);
    assert.throws(() => isOwnTonAddress(BAD_CHECKSUM, OTHER), /Couldn't read this wallet/);
    assert.throws(() => isOwnTonAddress(UNPARSABLE, OTHER), /Couldn't read this wallet/);
  });
});

// The signer bounds expiry to device time; pin the clock.
const NOW = 1_800_000_000 - 120;
const realNow = Date.now;

describe("signTonTransferWithKey refuses its own address (signer level)", () => {
  before(() => { Date.now = () => NOW * 1000; });
  after(() => { Date.now = realNow; });
  const base = { amountNano: 1_000_000n, bounce: false, comment: null, seqno: 1, validUntil: NOW + 120, deploy: false };
  it("own EQ/UQ (both alphabets) refused as own; raw/testnet refused by the existing format rules", async () => {
    for (const [name, destination] of Object.entries(OWN_FORMS)) {
      const expected = name.startsWith("raw") ? /full TON/ : name.startsWith("testnet") ? /testnet/ : /own TON address/;
      await assert.rejects(signTonTransferWithKey(KEY, { ...base, destination }), expected, name);
    }
  });
  it("a different real address still signs", async () => {
    const s = await signTonTransferWithKey(KEY, { ...base, destination: OTHER });
    assert.ok(s.boc);
    assert.equal(s.from, OWN_UQ);
  });
  it("same hash on workchain -1 is refused by the workchain-0 rule, not as own", async () => {
    await assert.rejects(signTonTransferWithKey(KEY, { ...base, destination: SAME_HASH_MASTERCHAIN }), /workchain 0/);
  });
  it("bad checksum and unparsable destinations are refused", async () => {
    await assert.rejects(signTonTransferWithKey(KEY, { ...base, destination: BAD_CHECKSUM }), /valid TON address/);
    await assert.rejects(signTonTransferWithKey(KEY, { ...base, destination: UNPARSABLE }), /full TON/);
  });
});

/** Fake /api/ton-send + the REAL signer behind a counting spy. */
const STATE: TonWalletState = { state: "active", balanceNano: "100000000000", seqno: 1, lastLt: "10", syncUtime: null, destinationState: "active" };
function nativeHarness() {
  let now = NOW;
  const counts = new Map<string, number>();
  let signs = 0;
  const deps = {
    api: async (body: Record<string, unknown>) => {
      const a = String(body.action); counts.set(a, (counts.get(a) ?? 0) + 1);
      if (a === "state") return STATE;
      if (a === "fee") return { feeNano: "5000000" };
      if (a === "broadcast") return { outcome: "accepted" };
      return { seqno: 2, windowComplete: true, txs: [] };
    },
    sign: async (args: Parameters<typeof signTonTransferWithKey>[1]) => { signs++; return signTonTransferWithKey(KEY, args); },
    sleep: async (ms: number) => { now += ms / 1000; },
    nowSeconds: () => now,
  };
  return { deps, signs: () => signs, count: (a: string) => counts.get(a) ?? 0, apiCalls: () => [...counts.values()].reduce((x, y) => x + y, 0) };
}

describe("executeTonTransfer / prepareTonTransfer refuse own address (client level)", () => {
  before(() => { Date.now = () => NOW * 1000; });
  after(() => { Date.now = realNow; });
  for (const [name, destination] of Object.entries(OWN_FORMS)) {
    it(`own ${name}: zero signs, zero broadcasts, zero API calls`, async () => {
      const h = nativeHarness();
      await assert.rejects(executeTonTransfer({ from: OWN_UQ, destination, amountNano: 1_000_000n }, h.deps));
      await assert.rejects(prepareTonTransfer({ from: OWN_UQ, destination, amountNano: 1_000_000n }, h.deps));
      assert.equal(h.signs(), 0);
      assert.equal(h.count("broadcast"), 0);
      assert.equal(h.apiCalls(), 0);
    });
  }
  it("own EQ refused with the own-address error", async () => {
    const h = nativeHarness();
    await assert.rejects(executeTonTransfer({ from: OWN_UQ, destination: OWN_FORMS["EQ (bounceable)"]!, amountNano: 1_000_000n }, h.deps), /own TON address/);
  });
  it("a different real address proceeds to sign and broadcast once", async () => {
    const h = nativeHarness();
    await executeTonTransfer({ from: OWN_UQ, destination: OTHER, amountNano: 1_000_000n }, h.deps);
    assert.equal(h.signs(), 1);
    assert.equal(h.count("broadcast"), 1);
  });
  it("same hash on workchain -1, bad checksum, unparsable: refused with no sign or broadcast", async () => {
    for (const destination of [SAME_HASH_MASTERCHAIN, BAD_CHECKSUM, UNPARSABLE]) {
      const h = nativeHarness();
      await assert.rejects(executeTonTransfer({ from: OWN_UQ, destination, amountNano: 1_000_000n }, h.deps), destination);
      assert.equal(h.signs(), 0, destination);
      assert.equal(h.count("broadcast"), 0, destination);
    }
  });
  it("an unreadable own address fails closed before any API call", async () => {
    const h = nativeHarness();
    await assert.rejects(executeTonTransfer({ from: BAD_CHECKSUM, destination: OTHER, amountNano: 1_000_000n }, h.deps), /Couldn't read this wallet/);
    assert.equal(h.signs(), 0);
    assert.equal(h.apiCalls(), 0);
  });
});

describe("USDT: signer and client refuse own address", () => {
  let jettonWallet = "";
  before(async () => {
    Date.now = () => NOW * 1000;
    jettonWallet = deriveUsdtJettonWallet(tonCore, Address.parse((await tonConnectAccountWithKey(KEY)).friendly)).toString();
  });
  after(() => { Date.now = realNow; });
  const args = () => ({ prices: [{ solPerUnit: 0.1, atMs: NOW * 1000 }, { solPerUnit: 0.1, atMs: NOW * 1000 }] as const, nowMs: NOW * 1000, jettonWallet, amountUnits: 1_000_000n, queryId: 7n, comment: null, seqno: 1, validUntil: NOW + 120, deploy: false });

  it("signer (already identity-checked): own EQ/UQ refused as own, raw/testnet by format rules", async () => {
    for (const [name, destination] of Object.entries(OWN_FORMS)) {
      const expected = name.startsWith("raw") ? /full TON/ : name.startsWith("testnet") ? /testnet/ : /own TON address/;
      await assert.rejects(signTonJettonWithKey(KEY, { ...args(), destination }), expected, name);
    }
    await assert.rejects(signTonJettonWithKey(KEY, { ...args(), destination: BAD_CHECKSUM }), /valid TON address/);
    assert.ok((await signTonJettonWithKey(KEY, { ...args(), destination: OTHER })).boc);
  });

  function usdtHarness() {
    let now = NOW;
    const counts = new Map<string, number>();
    let signs = 0;
    const deps = {
      api: async (body: Record<string, unknown>) => {
        const a = String(body.action); const n = (counts.get(a) ?? 0) + 1; counts.set(a, n);
        if (a === "state") return STATE;
        if (a === "jetton") return { id: "usdt", jettonWallet, units: n === 1 ? "40000000" : "39000000", deployed: true };
        if (a === "fee") return { feeNano: "5000000" };
        if (a === "broadcast") return { outcome: "accepted" };
        return { seqno: 2, windowComplete: true, txs: [] };
      },
      sign: async (a: Omit<Parameters<typeof signTonJettonWithKey>[1], "prices" | "nowMs">) => { signs++; return signTonJettonWithKey(KEY, { ...a, prices: [{ solPerUnit: 0.1, atMs: NOW * 1000 }, { solPerUnit: 0.1, atMs: NOW * 1000 }], nowMs: NOW * 1000 }); },
      sleep: async (ms: number) => { now += ms / 1000; },
      nowSeconds: () => now,
      queryId: () => 7n,
      fetchPrices: async () => [{ solPerUnit: 0.1, atMs: NOW * 1000 }, { solPerUnit: 0.1, atMs: NOW * 1000 }] as const,
      nowMs: () => NOW * 1000,
    };
    return { deps, signs: () => signs, count: (a: string) => counts.get(a) ?? 0 };
  }
  for (const [name, destination] of Object.entries(OWN_FORMS)) {
    it(`client, own ${name}: zero signs, zero broadcasts`, async () => {
      const h = usdtHarness();
      await assert.rejects(executeUsdtTransfer({ from: OWN_UQ, destination, amountUnits: 1_000_000n }, h.deps));
      await assert.rejects(prepareUsdtTransfer({ from: OWN_UQ, destination, amountUnits: 1_000_000n }, h.deps));
      assert.equal(h.signs(), 0);
      assert.equal(h.count("broadcast"), 0);
    });
  }
  it("client, a different real address proceeds to sign and broadcast once", async () => {
    const h = usdtHarness();
    await executeUsdtTransfer({ from: OWN_UQ, destination: OTHER, amountUnits: 1_000_000n }, h.deps);
    assert.equal(h.signs(), 1);
    assert.equal(h.count("broadcast"), 1);
  });
  it("client, workchain -1 / bad checksum / unparsable: no sign or broadcast", async () => {
    for (const destination of [SAME_HASH_MASTERCHAIN, BAD_CHECKSUM, UNPARSABLE]) {
      const h = usdtHarness();
      await assert.rejects(executeUsdtTransfer({ from: OWN_UQ, destination, amountUnits: 1_000_000n }, h.deps), destination);
      assert.equal(h.signs(), 0, destination);
      assert.equal(h.count("broadcast"), 0, destination);
    }
  });
});
