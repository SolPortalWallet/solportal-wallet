// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { getHoldings } from "./mainnet.ts";

const ADDRESS = "11111111111111111111111111111111";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

const originalFetch = globalThis.fetch;
const originalWindow = (globalThis as { window?: unknown }).window;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function holdingsReply(): unknown {
  return [
    { jsonrpc: "2.0", id: 1, result: { value: 1_500_000_000 } },
    {
      jsonrpc: "2.0",
      id: 2,
      result: {
        value: [
          {
            pubkey: "Acct1111111111111111111111111111111111111111",
            account: {
              lamports: 2_039_280,
              data: {
                parsed: {
                  info: {
                    mint: USDC,
                    owner: ADDRESS,
                    state: "initialized",
                    tokenAmount: { amount: "2500000", decimals: 6, uiAmount: 2.5 },
                  },
                },
                program: "spl-token",
                space: 165,
              },
            },
          },
        ],
      },
    },
    { jsonrpc: "2.0", id: 3, result: { value: [] } },
  ];
}

function rawRow({ pubkey = "Acct1111111111111111111111111111111111111111", mint = USDC, owner = ADDRESS, amount = "2500000", decimals = 6 }: { pubkey?: unknown; mint?: unknown; owner?: unknown; amount?: unknown; decimals?: unknown } = {}): unknown {
  return { pubkey, account: { lamports: 2_039_280, data: { parsed: { info: { mint, owner, state: "initialized", tokenAmount: { amount, decimals, uiAmount: 2.5 } } } } } };
}

function batchReply(spl: unknown, token2022: unknown = []): unknown {
  return [
    { jsonrpc: "2.0", id: 1, result: { value: 1_500_000_000 } },
    { jsonrpc: "2.0", id: 2, result: { value: spl } },
    { jsonrpc: "2.0", id: 3, result: { value: token2022 } },
  ];
}

describe("getHoldings", () => {
  let calls: Array<{ url: string; body: unknown }>;

  beforeEach(() => {
    calls = [];
    (globalThis as { window: unknown }).window = { location: { origin: "https://app.solportalwallet.com" } };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window: unknown }).window = originalWindow;
  });

  it("sends balance + both token programs as ONE batched request and parses it", async () => {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return jsonResponse(holdingsReply());
    }) as typeof fetch;

    const holdings = await getHoldings(ADDRESS);
    assert.equal(calls.length, 1, "one HTTP request, not three");
    assert.equal(calls[0].url, "https://app.solportalwallet.com/api/rpc");
    const batch = calls[0].body as Array<{ method: string; params: unknown[] }>;
    assert.deepEqual(
      batch.map((c) => c.method),
      ["getBalance", "getTokenAccountsByOwner", "getTokenAccountsByOwner"],
    );
    assert.deepEqual(batch[0].params, [ADDRESS, { commitment: "confirmed" }]);
    assert.deepEqual(batch[1].params, [ADDRESS, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    assert.deepEqual(batch[2].params, [ADDRESS, { programId: TOKEN_2022_PROGRAM }, { encoding: "jsonParsed", commitment: "confirmed" }]);

    assert.equal(holdings.solLamports, 1_500_000_000);
    assert.equal(holdings.tokens.length, 1);
    assert.equal(holdings.tokens[0]?.mint, USDC);
    assert.equal(holdings.tokens[0]?.uiAmount, 2.5);
    assert.equal(holdings.tokens[0]?.programId, TOKEN_PROGRAM);
    assert.equal(holdings.tokens[0]?.account, "Acct1111111111111111111111111111111111111111");
    assert.equal(holdings.tokensComplete, true);
  });

  it("retries a 429 with a short backoff instead of failing Home", async () => {
    let attempts = 0;
    globalThis.fetch = (async () => {
      attempts += 1;
      return attempts < 2 ? jsonResponse({ error: "rate limited" }, 429) : jsonResponse(holdingsReply());
    }) as typeof fetch;

    const holdings = await getHoldings(ADDRESS);
    assert.equal(holdings.solLamports, 1_500_000_000);
    assert.equal(attempts, 2);
  });

  it("rejects when one leg of the batch errors", async () => {
    globalThis.fetch = (async () =>
      jsonResponse([
        { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "boom" } },
        { jsonrpc: "2.0", id: 2, result: { value: [] } },
        { jsonrpc: "2.0", id: 3, result: { value: [] } },
      ])) as typeof fetch;
    await assert.rejects(() => getHoldings(ADDRESS), /no balance/);
  });
  it("tokensComplete: both raw replies readable whole, unique accounts, this owner only", async () => {
    const answer = (body: unknown) => {
      globalThis.fetch = (async () => jsonResponse(body)) as typeof fetch;
      return getHoldings(ADDRESS);
    };
    assert.equal((await answer(batchReply([], []))).tokensComplete, true, "two empty arrays prove an absent mint is 0");
    const both = await answer(batchReply([rawRow()], [rawRow({ pubkey: "Acct2222222222222222222222222222222222222222", amount: "1", decimals: 9 })]));
    assert.equal(both.tokensComplete, true);
    assert.equal(both.tokens.length, 2);
    // Readable whole even when a row's decimals are past what a balance
    // line will show: absence is still proven, that coin alone dashes.
    assert.equal((await answer(batchReply([rawRow({ decimals: 19 })]))).tokensComplete, true);
  });

  it("tokensComplete false on any malformed, duplicate or foreign row; readable rows still return", async () => {
    const cases: Array<[string, unknown, unknown?]> = [
      ["SPL value not an array", null],
      ["Token-2022 value not an array", [], { value: [] }],
      ["dropped malformed row", [rawRow(), {}]],
      ["missing tokenAmount", [{ pubkey: "Acct1", account: { data: { parsed: { info: { mint: USDC, owner: ADDRESS } } } } }]],
      ["duplicate pubkey in one program", [rawRow(), rawRow()]],
      ["duplicate pubkey across programs", [rawRow()], [rawRow()]],
      ["empty pubkey", [rawRow({ pubkey: "" })]],
      ["numeric pubkey", [rawRow({ pubkey: 7 })]],
      ["wrong owner", [rawRow({ owner: "SomeoneElse1111111111111111111111111111111" })]],
      ["owner defaulted by the parser", [rawRow({ owner: null })]],
      ["empty mint", [rawRow({ mint: "" })]],
      ["numeric mint", [rawRow({ mint: 7 })]],
      ["fractional amount", [rawRow({ amount: "1.5" })]],
      ["negative amount", [rawRow({ amount: "-1" })]],
      ["empty amount", [rawRow({ amount: "" })]],
      ["numeric amount", [rawRow({ amount: 5 })]],
      ["amount defaulted by the parser", [rawRow({ amount: null })]],
      ["fractional decimals", [rawRow({ decimals: 6.5 })]],
      ["negative decimals", [rawRow({ decimals: -1 })]],
      ["string decimals", [rawRow({ decimals: "6" })]],
      ["decimals defaulted by the parser", [rawRow({ decimals: null })]],
    ];
    for (const [name, spl, token2022] of cases) {
      globalThis.fetch = (async () => jsonResponse(batchReply(spl, token2022 ?? []))) as typeof fetch;
      const holdings = await getHoldings(ADDRESS);
      assert.equal(holdings.tokensComplete, false, name);
      assert.equal(holdings.solLamports, 1_500_000_000, `${name}: native SOL still reads`);
    }
    // Other callers keep exactly what they had: the readable rows.
    globalThis.fetch = (async () => jsonResponse(batchReply([rawRow(), {}]))) as typeof fetch;
    const partial = await getHoldings(ADDRESS);
    assert.equal(partial.tokens.length, 1);
    assert.equal(partial.tokens[0]?.mint, USDC);
  });
});
