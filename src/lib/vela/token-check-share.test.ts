// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COINGECKO_ATTRIBUTION, TOKEN_CHECK_DISCLAIMER, type TokenCheckResponse } from "@/lib/vela/token-check";
import { tokenCheckUrl, tokenCheckXIntentUrl, tokenCheckXText } from "@/lib/vela/token-check-share";

import { base58Encode } from "@/lib/vela/crypto";
const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const result = (over: Partial<TokenCheckResponse> = {}): TokenCheckResponse => ({
  address: MINT, network: "solana", generatedAt: 0, plan: "pro",
  data: {
    address: MINT, name: "Jupiter", symbol: "JUP", imageUrl: null, coingeckoCoinId: "jupiter",
    priceUsd: 0.196, fdvUsd: null, marketCapUsd: null, gtScore: 80, mintAuthority: "no",
    freezeAuthority: "no", isHoneypot: "no", mintCheck: { program: "spl-token", extensions: [], risks: [], unchecked: [] }, holderCount: 824_537, top10Pct: 65, top10Source: "info",
    topHolders: null, trades: null,
    pools: [{ address: base58Encode(new Uint8Array(32).fill(1)), namesCheckedMint: true, counterpartyMint: "So11111111111111111111111111111111111111112", name: "JUP / SOL", dex: "Meteora", liquidityUsd: 3_000_000, createdAt: 0, volume24hUsd: 2_800_000, buys24h: 1000, sells24h: 900, priceChange24hPct: 1 }],
  },
  verdict: {
    level: "careful", label: "Be careful", summary: "Some warning signs on JUP.",
    reasons: [
      { key: "holders", severity: "warn", title: "Top 10 holders own 65%", detail: "Concentrated." },
      { key: "liquidity", severity: "good", title: "Deep liquidity", detail: "Deep." },
    ],
  },
  sources: { info: true, pools: true, topHolders: true, trades: true, mintAccount: true },
  notes: [], attribution: COINGECKO_ATTRIBUTION, disclaimer: TOKEN_CHECK_DISCLAIMER, ...over,
});

test("X summary carries verdict, numbers, biggest warning and attribution", () => {
  const text = tokenCheckXText(result());
  assert.match(text, /JUP on SolPortal Token Check: Be careful/);
  assert.match(text, /Credited liquidity \$3M · Top 10 holders 65%/);
  assert.match(text, /Biggest warning: Top 10 holders own 65%/);
  assert.match(text, /Data provided by CoinGecko\. Not financial advice\./);
  assert.ok(text.length <= 250);
});

test("X intent encodes text and the exact public deep link separately", () => {
  const url = new URL(tokenCheckXIntentUrl(result()));
  assert.equal(`${url.origin}${url.pathname}`, "https://x.com/intent/post");
  assert.equal(url.searchParams.get("url"), `https://app.solportalwallet.com/token-check?address=${MINT}`);
  assert.equal(url.searchParams.get("text"), tokenCheckXText(result()));
  assert.equal(tokenCheckUrl("a b&c"), "https://app.solportalwallet.com/token-check?address=a%20b%26c");
});

test("missing data and long names stay honest and inside X length", () => {
  const r = result();
  r.data = { ...r.data, symbol: "X".repeat(120), top10Pct: null, pools: [] };
  r.verdict = { level: "unknown", label: "Couldn't check", summary: "No data.", reasons: [{ key: "x", severity: "warn", title: "Warning ".repeat(40), detail: "" }] };
  const text = tokenCheckXText(r);
  assert.match(text, /Credited liquidity unknown · Top 10 holders unknown/);
  assert.ok(text.length <= 250, text);
  assert.doesNotMatch(text, /safe|guaranteed|profit/i);
});

test("share headline matches the gated verdict: unverified depth is not credited liquidity", () => {
  const r = result();
  r.data = { ...r.data, pools: [{ ...r.data.pools[0], counterpartyMint: base58Encode(new Uint8Array(32).fill(70)), counterpartyCoinGeckoListed: false, liquidityUsd: 500_000 }] };
  r.verdict = { level: "careful", label: "Be careful", summary: "Some warning signs.", reasons: [{ key: "liquidity", severity: "warn", title: "Liquidity is reported, but not credited", detail: "" }] };
  const text = tokenCheckXText(r);
  assert.match(text, /Token Check: Be careful/);
  assert.match(text, /Credited liquidity unknown/);
  assert.doesNotMatch(text, /\$500K|Looks OK/);
});
