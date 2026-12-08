// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyTransaction,
  JUPITER_V6,
  matchesActivityFilter,
  parseSignatureList,
  parseTransactionsForAddress,
  WSOL,
} from "@/lib/vela/mainnet-activity";
import { clearMainnetActivityCache, loadMainnetActivity } from "@/lib/vela/mainnet-activity.server";

const ME = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const OTHER = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const JITO = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

function tb(mint: string, ui: number, owner = ME) {
  return { owner, mint, uiTokenAmount: { uiAmount: ui, amount: String(Math.round(ui * 1e9)), decimals: 9 } };
}

function tx(o: {
  sig?: string;
  keys?: string[];
  pre?: number[];
  post?: number[];
  fee?: number;
  preTok?: unknown[];
  postTok?: unknown[];
  programs?: Array<string | { programId: string; parsed?: { type: string } }>;
  err?: unknown;
  blockTime?: number;
}) {
  return {
    blockTime: o.blockTime ?? 1_700_000_000,
    meta: {
      err: o.err ?? null,
      fee: o.fee ?? 5000,
      preBalances: o.pre ?? [1_000_000_000, 0],
      postBalances: o.post ?? [1_000_000_000, 0],
      preTokenBalances: o.preTok ?? [],
      postTokenBalances: o.postTok ?? [],
    },
    transaction: {
      signatures: [o.sig ?? "sig1"],
      message: {
        accountKeys: (o.keys ?? [ME, OTHER]).map((pubkey) => ({ pubkey })),
        instructions: (o.programs ?? [SYSTEM]).map((p) => (typeof p === "string" ? { programId: p } : p)),
      },
    },
  };
}

test("plain SOL send and receive, fee excluded", () => {
  const sent = classifyTransaction(tx({ pre: [1_000_000_000, 0], post: [899_995_000, 100_000_000] }), ME)!;
  assert.equal(sent.kind, "send");
  assert.equal(sent.title, "Sent 0.1 SOL");
  assert.equal(sent.solDelta, -0.1);
  assert.equal(sent.feeSol, 0.000005);
  assert.equal(sent.at, 1_700_000_000_000);

  const got = classifyTransaction(tx({ keys: [OTHER, ME], pre: [5e9, 0], post: [4.75e9 - 5000, 0.25e9] }), ME)!;
  assert.equal(got.kind, "receive");
  assert.equal(got.title, "Received 0.25 SOL");
  assert.equal(got.feeSol, null);
});

test("token send and receive", () => {
  const sent = classifyTransaction(tx({ programs: [TOKEN], preTok: [tb(USDC, 10)], postTok: [tb(USDC, 7.5)], post: [999_995_000, 0] }), ME)!;
  assert.equal(sent.kind, "send");
  assert.equal(sent.title, "Sent 2.5 USDC");
  const got = classifyTransaction(tx({ keys: [OTHER, ME], programs: [TOKEN], preTok: [], postTok: [tb(USDC, 3)], pre: [1e9, 0], post: [1e9 - 5000, 0] }), ME)!;
  assert.equal(got.kind, "receive");
  assert.equal(got.title, "Received 3 USDC");
});

test("Jupiter SOL -> JitoSOL is a stake, back is an unstake, USDC is a swap", () => {
  const stake = classifyTransaction(tx({ programs: [JUPITER_V6], pre: [1e9, 0], post: [0.7e9 - 5000, 0], postTok: [tb(JITO, 0.25)] }), ME)!;
  assert.equal(stake.kind, "stake");
  assert.equal(stake.title, "Staked 0.3 SOL → 0.25 JitoSOL");
  assert.equal(matchesActivityFilter(stake, "stake"), true);

  const unstake = classifyTransaction(tx({ programs: [JUPITER_V6], pre: [1e9, 0], post: [1.24e9 - 5000, 0], preTok: [tb(JITO, 0.2)], postTok: [tb(JITO, 0)] }), ME)!;
  assert.equal(unstake.kind, "unstake");

  const swap = classifyTransaction(tx({ programs: [JUPITER_V6], preTok: [tb(USDC, 0)], postTok: [tb(USDC, 20)], pre: [1e9, 0], post: [0.9e9 - 5000, 0] }), ME)!;
  assert.equal(swap.kind, "swap");
  assert.equal(swap.title, "Swapped 0.1 SOL → 20 USDC");
  assert.equal(matchesActivityFilter(swap, "swaps"), true);
  assert.equal(matchesActivityFilter(swap, "transfers"), false);
});

test("wSOL wrap accounts fold into the SOL side of a swap", () => {
  const swap = classifyTransaction(
    tx({ programs: [JUPITER_V6], preTok: [tb(USDC, 20)], postTok: [tb(USDC, 0), tb(WSOL, 0)], pre: [1e9, 0], post: [1.1e9 - 5000, 0] }),
    ME,
  )!;
  assert.equal(swap.kind, "swap");
  assert.equal(swap.tokens.some((t) => t.mint === WSOL), false);
});

test("closing token accounts is a cleanup (Incinerator)", () => {
  const c = classifyTransaction(
    tx({ programs: [{ programId: TOKEN, parsed: { type: "closeAccount" } }, { programId: TOKEN, parsed: { type: "closeAccount" } }], pre: [1e9, 0], post: [1.004e9, 0] }),
    ME,
  )!;
  assert.equal(c.kind, "cleanup");
  assert.equal(c.title, "Closed 2 token accounts");
});

test("unknown program is an app interaction; a failed tx says so", () => {
  const app = classifyTransaction(tx({ programs: ["whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"], pre: [1e9, 0], post: [1e9 - 5000, 0] }), ME)!;
  assert.equal(app.kind, "app");
  const failed = classifyTransaction(tx({ err: { InstructionError: [0, "Custom"] } }), ME)!;
  assert.equal(failed.ok, false);
  assert.equal(failed.title, "Failed transaction");
});

test("junk is skipped, never thrown", () => {
  assert.equal(classifyTransaction(null, ME), null);
  assert.equal(classifyTransaction({ transaction: {} }, ME), null);
  assert.equal(parseTransactionsForAddress({ error: { message: "nope" } }, ME), null);
  assert.equal(parseTransactionsForAddress({ result: {} }, ME), null);
  assert.deepEqual(parseTransactionsForAddress({ result: { data: [null, tx({ sig: "a" })] } }, ME)?.map((i) => i.signature), ["a"]);
});

test("signature fallback rows", () => {
  const rows = parseSignatureList({ result: [{ signature: "s1", blockTime: 10, err: null }, { signature: "s2", blockTime: null, err: { x: 1 } }, { nope: 1 }] });
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0]!.ok, rows[0]!.at, rows[0]!.kind], [true, 10_000, "other"]);
  assert.deepEqual([rows[1]!.ok, rows[1]!.at, rows[1]!.title], [false, null, "Failed transaction"]);
});

test("server: parsed history first, signatures as the fallback, cached briefly", async () => {
  clearMainnetActivityCache();
  const calls: string[] = [];
  const parsed = await loadMainnetActivity(
    ME,
    async (method) => {
      calls.push(method);
      return { result: { data: [tx({ sig: "p1" })] } };
    },
    1_000,
  );
  assert.equal(parsed.parsed, true);
  assert.deepEqual(parsed.items.map((i) => i.signature), ["p1"]);
  // Cached within the TTL.
  await loadMainnetActivity(ME, async (m) => (calls.push(m), {}), 2_000);
  assert.deepEqual(calls, ["getTransactionsForAddress"]);

  clearMainnetActivityCache();
  const fallback = await loadMainnetActivity(
    ME,
    async (method) => {
      calls.push(method);
      if (method === "getTransactionsForAddress") return { error: { code: -32601, message: "Method not found" } };
      return { result: [{ signature: "s1", blockTime: 1, err: null }] };
    },
    1_000,
  );
  assert.equal(fallback.parsed, false);
  assert.deepEqual(fallback.items.map((i) => i.signature), ["s1"]);

  clearMainnetActivityCache();
  await assert.rejects(
    loadMainnetActivity(ME, async () => {
      throw new Error("HELIUS_UNAVAILABLE");
    }),
    /HELIUS_UNAVAILABLE/,
  );
  clearMainnetActivityCache();
});
