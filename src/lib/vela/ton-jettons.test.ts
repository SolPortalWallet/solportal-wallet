// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Read-only jettons: registry sanity, Toncenter v3 parsers (live-captured shapes),
 *  and the proxy with a fake upstream. No network, no funds, no sending path. */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Address } from "@ton/core";
import {
  PINNED_JETTONS,
  formatPinnedUnits,
  pinnedJetton,
  registryProblems,
} from "./ton-jetton-registry.ts";
import { USDT_MASTER } from "./ton-jetton.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
import {
  parseClientTonJettons,
  parseOtherJettons,
  parsePinnedJettonHoldings,
  parsePinnedJettonTransfers,
  sanitizeJettonText,
} from "./ton-jettons.ts";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { clearTonJettonsCache, handleTonJettons } from "./ton-jettons.server.ts";

const addr = (n: number) => new Address(0, Buffer.alloc(32, n));
const OWNER = addr(1).toString({ bounceable: false });
const OWNER_RAW = tonAddressIdentity(OWNER)!;
const COPYCAT = tonAddressIdentity(addr(2).toString())!;
const OTHER = tonAddressIdentity(addr(3).toString())!;
const USDT_RAW = tonAddressIdentity(USDT_MASTER)!;

describe("pinned registry", () => {
  it("eleven pins (2026-12-13 STON.fi venue change), valid, with per-coin provenance; only USDT is sendable", () => {
    assert.deepEqual(registryProblems(PINNED_JETTONS), []);
    assert.deepEqual(PINNED_JETTONS.map((e) => e.id), ["usdt", "not", "dogs", "fish", "utya", "durev", "mittens", "yoda", "major", "storm", "px", "volya"]);
    assert.equal(pinnedJetton("fish")!.tonAssetsCommit, "d630895c30a2d2adcfcc389bc6945b72ccac9c15");
    assert.equal(pinnedJetton("not")!.tonAssetsCommit, null);
    assert.match(pinnedJetton("mittens")!.sources.join(" "), /whitelist unproven/);
    assert.match(pinnedJetton("yoda")!.sources.join(" "), /trademark\/IP/);
    assert.ok(PINNED_JETTONS.slice(3, 8).every((e) => /mintable=true/.test(e.sources.join(" ")) && /zero-address admin/.test(e.sources.join(" "))));
    assert.equal(pinnedJetton("usdt")!.master, USDT_MASTER);
    assert.equal(pinnedJetton("usdt")!.sendCapUnits, 50_000_000n);
    // Trading is not sending: non-USDT pins carry no send cap, so no
    // plain-send or TON Connect path exists. Rejected coins stay out.
    for (const id of ["not", "dogs", "fish", "utya", "durev", "mittens", "yoda", "major", "storm", "px", "volya"]) {
      assert.equal(pinnedJetton(id)!.status, "read-only");
      assert.equal(pinnedJetton(id)!.sendCapUnits, null);
    }
    for (const id of ["dust", "scale", "labr", "lab", "dyor", "sqd", "paws", "mtonga"]) assert.equal(pinnedJetton(id), null);
  });
  it("duplicate master/id, bad decimals, missing provenance and cap/status mismatches are problems", () => {
    const usdt = PINNED_JETTONS[0]!;
    assert.ok(registryProblems([usdt, usdt]).length >= 2);
    assert.ok(registryProblems([{ ...usdt, decimals: 99 }]).some((p) => p.includes("decimals")));
    assert.ok(registryProblems([{ ...usdt, sources: [] }]).some((p) => p.includes("provenance")));
    assert.ok(registryProblems([{ ...usdt, sendCapUnits: null }]).some((p) => p.includes("cap")));
    assert.ok(
      registryProblems([{ ...usdt, status: "read-only" }]).some((p) => p.includes("read-only")),
    );
    assert.ok(registryProblems([{ ...usdt, master: USDT_RAW }]).some((p) => p.includes("master")));
  });
  it("formats with registry decimals only", () => {
    assert.equal(formatPinnedUnits("12500000", 6), "12.5");
    assert.equal(formatPinnedUnits("1000000000", 9), "1");
    assert.equal(formatPinnedUnits("7", 0), "7");
    assert.equal(formatPinnedUnits("1.5", 6), "—");
  });
});

const walletRow = (jetton: string, balance: string, owner = OWNER_RAW) => ({
  address: tonAddressIdentity(addr(9).toString()),
  balance,
  owner,
  jetton,
  last_transaction_lt: "5",
  code_hash: "x".repeat(44),
  data_hash: "y".repeat(44),
});

describe("unverified discovery", () => {
  it("copycat USDT stays unverified raw units with full master; pinned/zero/foreign/duplicate dropped", () => {
    const rows = parseOtherJettons(
      {
        jetton_wallets: [
          walletRow(COPYCAT, "999000000"),
          walletRow(USDT_RAW, "5000000"), // pinned: read through its own contract
          walletRow(OTHER, "0"),
          walletRow(OTHER, "10", tonAddressIdentity(addr(4).toString())!),
          walletRow(COPYCAT, "1"), // duplicate master
          walletRow(OTHER, "not-digits"),
        ],
        metadata: {
          [COPYCAT]: {
            is_indexed: true,
            token_info: [
              {
                type: "jetton_masters",
                name: "Tether USD",
                symbol: "USDT",
                is_scam: true,
                extra: { decimals: "6" },
              },
            ],
          },
        },
        address_book: {
          [COPYCAT]: { user_friendly: addr(2).toString(), domain: null, interfaces: [] },
        },
      },
      OWNER,
    )!;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.master, addr(2).toString()); // full address, not the pinned one
    assert.notEqual(rows[0]!.master, USDT_MASTER);
    assert.equal(rows[0]!.units, "999000000"); // raw: indexer decimals ignored
    assert.equal(rows[0]!.indexerScam, true);
  });
  it("address book cannot rename a master to a different account; malformed answer is null", () => {
    const rows = parseOtherJettons(
      {
        jetton_wallets: [walletRow(COPYCAT, "5")],
        metadata: {},
        address_book: { [COPYCAT]: { user_friendly: USDT_MASTER } },
      },
      OWNER,
    )!;
    assert.equal(rows[0]!.master, COPYCAT);
    assert.equal(parseOtherJettons({ jetton_wallets: "nope" }, OWNER), null);
    assert.equal(parseOtherJettons(null, OWNER), null);
    assert.deepEqual(parseOtherJettons({ jetton_wallets: [] }, OWNER), []);
  });
  it("live uppercase metadata/address-book keys resolve; conflicting spellings refused", () => {
    // Toncenter keys records 0:<UPPERCASE hex> live; identity is lowercase.
    // A master with hex letters is the regression (0202… fixtures hid it).
    const master = `0:${"ab".repeat(32)}`;
    const meta = { token_info: [{ type: "jetton_masters", symbol: "ZAZA", name: "Zaza Coin", is_scam: false }] };
    const rows = parseOtherJettons({
      jetton_wallets: [walletRow(master.toUpperCase(), "8459000000000")],
      metadata: { [master.toUpperCase()]: meta },
      address_book: { [master.toUpperCase()]: { user_friendly: new Address(0, Buffer.from(master.slice(2), "hex")).toString() } },
    }, OWNER)!;
    assert.equal(rows[0]!.symbol, "ZAZA"); assert.equal(rows[0]!.name, "Zaza Coin");
    assert.equal(rows[0]!.master.length, 48); assert.equal(rows[0]!.units, "8459000000000");
    const clash = parseOtherJettons({
      jetton_wallets: [walletRow(master, "1")],
      metadata: { [master]: meta, [master.toUpperCase()]: { token_info: [{ type: "jetton_masters", symbol: "EVIL" }] } },
      address_book: {},
    }, OWNER)!;
    assert.equal(clash[0]!.symbol, null); // disagreement proves no name
    // Live spam symbol: unlock site never reaches an unverified row; scam in
    // either spelling survives, and a bad-checksum address book is refused.
    const spam = parseOtherJettons({
      jetton_wallets: [walletRow(master, "1")],
      metadata: { [master.toUpperCase()]: { token_info: [{ type: "jetton_masters", symbol: "USDT - unlocker.click", name: "https://phish.example/x @scammer", is_scam: true }] } },
      address_book: { [master.toUpperCase()]: { user_friendly: `${new Address(0, Buffer.from(master.slice(2), "hex")).toString().slice(0, -1)}A` } },
    }, OWNER)!;
    assert.equal(spam[0]!.symbol, "USDT"); assert.equal(spam[0]!.name, null);
    assert.equal(spam[0]!.indexerScam, true); assert.equal(spam[0]!.master, master);
  });
  it("row cap applies", () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      walletRow(tonAddressIdentity(addr(10 + i).toString())!, "1"),
    );
    assert.equal(parseOtherJettons({ jetton_wallets: many }, OWNER)!.length, 25);
  });
  it("sanitizes bidi/control/zero-width text and caps length", () => {
    assert.equal(sanitizeJettonText("US\u202eDT\u200b\u0007", 16), "USDT");
    assert.equal(sanitizeJettonText("  a \n b  ", 16), "a b");
    assert.equal(sanitizeJettonText("\u202e\u200b", 16), null);
    assert.equal(sanitizeJettonText(42, 16), null);
    assert.equal([...sanitizeJettonText("x".repeat(100), 16)!].length, 16);
    // Shared sanitizer keeps domains for copycat detection / Ston.fi.
    assert.equal(sanitizeJettonText("Ston.fi", 32), "Ston.fi");
    assert.equal(sanitizeJettonText("USDT.io", 16), "USDT.io");
    assert.equal(sanitizeJettonText("SUR-3.5", 16), "SUR-3.5");
  });
});

const transfer = (over: Record<string, unknown> = {}) => ({
  query_id: "1",
  source: tonAddressIdentity(addr(5).toString()),
  destination: OWNER_RAW,
  amount: "12500000",
  source_wallet: tonAddressIdentity(addr(6).toString()),
  jetton_master: USDT_RAW,
  transaction_hash: Buffer.alloc(32, 7).toString("base64"),
  transaction_lt: "100",
  transaction_now: 1_765_000_000,
  transaction_aborted: false,
  response_destination: OWNER_RAW,
  custom_payload: null,
  decoded_custom_payload: null,
  forward_ton_amount: "1",
  forward_payload: null,
  decoded_forward_payload: null,
  trace_id: "t".repeat(44),
  ...over,
});

describe("pinned jetton history", () => {
  const usdt = pinnedJetton("usdt")!;
  it("direction, units and counterparty; aborted/wrong-master/foreign/dup dropped, comments never pass", () => {
    const rows = parsePinnedJettonTransfers(
      {
        jetton_transfers: [
          transfer({ decoded_forward_payload: { comment: "https://phish.example" } }),
          transfer(), // duplicate
          transfer({
            transaction_lt: "101",
            transaction_hash: Buffer.alloc(32, 8).toString("base64"),
            source: OWNER_RAW,
            destination: tonAddressIdentity(addr(5).toString()),
            amount: "1000000",
          }),
          transfer({ transaction_lt: "102", transaction_aborted: true }),
          transfer({ transaction_lt: "103", jetton_master: COPYCAT }),
          transfer({ transaction_lt: "104", destination: tonAddressIdentity(addr(4).toString()) }),
        ],
        address_book: {},
      },
      OWNER,
      usdt,
    )!;
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((r) => r.direction).sort(), ["in", "out"]);
    assert.ok(!JSON.stringify(rows).includes("phish"));
    assert.equal(rows.find((r) => r.direction === "in")!.units, "12500000");
  });
  it("malformed answer is null, empty is empty", () => {
    assert.equal(parsePinnedJettonTransfers({}, OWNER, usdt), null);
    assert.deepEqual(parsePinnedJettonTransfers({ jetton_transfers: [] }, OWNER, usdt), []);
  });
  it("client keeps only well-formed rows", () => {
    const reply = parseClientTonJettons({
      other: [
        { master: COPYCAT, symbol: "X", name: null, units: "5", indexerScam: false },
        { master: "nope" },
      ],
      history: "nope",
      pinned: { not: "5", fish: "8000000000000000000", dogs: "0", usdt: "999", junk: "1", dyor: "1" },
    });
    assert.equal(reply.other!.length, 1);
    assert.equal(reply.history, null);
    assert.deepEqual(reply.pinned, { not: "5", dogs: "0", fish: "8000000000000000000" }); // proven zero kept; USDT, junk and rejected keys dropped
    assert.equal(parseClientTonJettons({}).pinned, null); // missing is unavailable, never zero
  });
});

describe("/api/ton-jettons", () => {
  beforeEach(() => {
    resetRateStoreCache();
    setRateStore(new MemoryRateStore());
    clearTonJettonsCache();
  });
  const get = (q: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) =>
    new Request(`https://app.solportalwallet.com/api/ton-jettons?${q}`, { headers });
  function fake(mode: "ok" | "429" | "throw") {
    const calls: string[] = [];
    const f = (async (url: string | URL) => {
      calls.push(String(url));
      if (mode === "throw") throw new Error("down");
      if (mode === "429") return new Response("{}", { status: 429 });
      const body = String(url).includes("/jetton/wallets")
        ? { jetton_wallets: [walletRow(COPYCAT, "5"), walletRow(tonAddressIdentity(pinnedJetton("not")!.master)!, "3000000000000")], metadata: {}, address_book: {} }
        : { jetton_transfers: [transfer()], address_book: {} };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    return { calls, f };
  }
  it("sequential v3 reads for the owner and pinned masters, cached", async () => {
    const { calls, f } = fake("ok");
    const res = await handleTonJettons(get(`address=${OWNER}`), { fetch: f, env: {}, sleep: async () => {} });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { other: unknown[]; history: unknown[]; pinned: unknown };
    assert.equal(body.other.length, 1);
    assert.equal((body.pinned as Record<string,string>).not, "3000000000000"); assert.equal((body.pinned as Record<string,string>).dogs, "0"); // same complete wallets answer, no extra read
    assert.equal(body.history.length, 1);
    assert.match(
      calls[0]!,
      /\/api\/v3\/jetton\/wallets\?owner_address=.+&exclude_zero_balance=true&limit=100/,
    );
    assert.match(
      calls[1]!,
      /\/api\/v3\/jetton\/transfers\?owner_address=.+&jetton_master=EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs&/,
    );
    await handleTonJettons(get(`address=${OWNER}`), { fetch: f, env: {}, sleep: async () => {} });
    assert.equal(calls.length, 4); // wallets + three history coins only, eleven pins or not, cached after
  });
  it("429/failure is null parts, never zero or empty", async () => {
    for (const mode of ["429", "throw"] as const) {
      clearTonJettonsCache();
      const { f } = fake(mode);
      const body = (await (
        await handleTonJettons(get(`address=${OWNER}`), { fetch: f, env: {}, sleep: async () => {} })
      ).json()) as Record<string, unknown>;
      assert.equal(body.other, null);
      assert.equal(body.history, null);
      assert.equal(body.pinned, null);
    }
  });
  it("rejects bad/raw addresses and cross-site callers without upstream calls", async () => {
    const { calls, f } = fake("ok");
    assert.equal((await handleTonJettons(get("address=nope"), { fetch: f, env: {}, sleep: async () => {} })).status, 400);
    assert.equal(
      (
        await handleTonJettons(get(`address=${OWNER}`, { "sec-fetch-site": "cross-site" }), {
          fetch: f,
          env: {},
        })
      ).status,
      403,
    );
    assert.equal(calls.length, 0);
  });
  it("UI is collapsed, view-only and indexer-labelled", async () => {
    const ui = await readFile(
      new URL("../../components/vela/ton-jettons-section.tsx", import.meta.url),
      "utf8",
    );
    assert.ok(ui.includes("<details"));
    assert.ok(ui.includes("Other tokens — unverified"));
    assert.ok(ui.includes("from the Toncenter indexer"));
    assert.ok(!/>Send</.test(ui) && !ui.includes("onClick"));
  });
});

describe("pinned display holdings from the wallets answer", () => {
  const NOT_RAW = tonAddressIdentity(pinnedJetton("not")!.master)!;
  const DOGS_RAW = tonAddressIdentity(pinnedJetton("dogs")!.master)!;
  it("NOT/DOGS by exact master; a complete answer proves absent zeros, USDT/copycat never count", () => {
    const out = parsePinnedJettonHoldings({ jetton_wallets: [
      walletRow(NOT_RAW, "3000000000000"),
      walletRow(DOGS_RAW, "0"),
      walletRow(USDT_RAW, "5000000"), // sendable: contract read only, never the indexer
      walletRow(COPYCAT, "999000000"),
    ] }, OWNER);
    assert.equal(out!.not, "3000000000000"); assert.equal(out!.dogs, "0"); assert.equal(out!.fish, "0");
    assert.equal(Object.keys(out!).length, 11); // every non-USDT pin, no USDT
    // Foreign or malformed rows make absence unprovable: no zeros claimed.
    assert.deepEqual(parsePinnedJettonHoldings({ jetton_wallets: [
      walletRow(NOT_RAW, "5", tonAddressIdentity(addr(4).toString())!),
      walletRow(DOGS_RAW, "not-digits"),
    ] }, OWNER), {});
    // Friendly forms of the same master match; a complete empty answer is all zero.
    assert.equal(parsePinnedJettonHoldings({ jetton_wallets: [walletRow(pinnedJetton("dogs")!.master, "7")] }, OWNER)!.dogs, "7");
    assert.deepEqual(Object.values(parsePinnedJettonHoldings({ jetton_wallets: [] }, OWNER)!), Array(11).fill("0"));
    // A full page may be truncated: absent pins stay unknown, never zero.
    const full = Array.from({ length: 100 }, (_, i) => walletRow(tonAddressIdentity(addr(10 + (i % 50)).toString())!, "1"));
    assert.deepEqual(parsePinnedJettonHoldings({ jetton_wallets: full }, OWNER), {});
  });
  it("all ten non-USDT pins from the same answer; copycat and unverified stay separate", () => {
    const rows = PINNED_JETTONS.slice(1).map((e, i) => walletRow(tonAddressIdentity(e.master)!, String(i + 11)));
    const out = parsePinnedJettonHoldings({ jetton_wallets: [...rows, walletRow(COPYCAT, "999"), walletRow(USDT_RAW, "5")] }, OWNER)!;
    assert.deepEqual(Object.keys(out).sort(), ["dogs", "durev", "fish", "major", "mittens", "not", "px", "storm", "utya", "volya", "yoda"]);
    // The owned unverified copycat is still visible as other, raw and view-only.
    const other = parseOtherJettons({ jetton_wallets: [...rows, walletRow(COPYCAT, "999")], metadata: {}, address_book: {} }, OWNER)!;
    assert.deepEqual(other.map((r) => r.units), ["999"]);
    // A client answer smuggling a pinned master into "other" is dropped.
    assert.deepEqual(parseClientTonJettons({ other: [{ master: pinnedJetton("fish")!.master, symbol: "FISH", name: null, units: "5", indexerScam: false }], history: [], pinned: {} }).other, []);
  });
  it("conflicting duplicates drop the id; malformed answer is null", () => {
    const conflict = parsePinnedJettonHoldings({ jetton_wallets: [walletRow(NOT_RAW, "5"), walletRow(NOT_RAW, "6"), walletRow(DOGS_RAW, "7")] }, OWNER)!;
    assert.equal(conflict.not, undefined); assert.equal(conflict.dogs, "7"); assert.equal(conflict.fish, "0"); // one bad coin never poisons the rest
    assert.equal(parsePinnedJettonHoldings({ jetton_wallets: [walletRow(NOT_RAW, "5"), walletRow(NOT_RAW, "5")] }, OWNER)!.not, "5");
    const FISH_RAW = tonAddressIdentity(pinnedJetton("fish")!.master)!;
    const fishBad = parsePinnedJettonHoldings({ jetton_wallets: [walletRow(FISH_RAW, "5"), walletRow(FISH_RAW, "6"), walletRow(NOT_RAW, "7")] }, OWNER)!;
    assert.equal(fishBad.fish, undefined); assert.equal(fishBad.not, "7");
    assert.equal(parsePinnedJettonHoldings({ jetton_wallets: "nope" }, OWNER), null);
    assert.equal(parsePinnedJettonHoldings(null, OWNER), null);
  });
});
