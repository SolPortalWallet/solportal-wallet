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
});
