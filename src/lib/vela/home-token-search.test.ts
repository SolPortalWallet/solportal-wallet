// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { filterHomeSearchResults, shouldSearchHomeTokens } from "@/lib/vela/home-token-search";
import type { PickerToken } from "@/lib/vela/token-picker";

const FH1 = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const FH2 = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const BONK = FH1;

function tok(partial: Partial<PickerToken>): PickerToken {
  return { mint: FH1, symbol: "FH", name: "Fh Coin", decimals: 6, icon: null, verified: true, priceUsd: 1, ...partial };
}

describe("home wider token search", () => {
  it("searches from 2 chars, never for a pasted mint or 1 char", () => {
    assert.equal(shouldSearchHomeTokens("fh"), true);
    assert.equal(shouldSearchHomeTokens(" f "), false);
    assert.equal(shouldSearchHomeTokens(""), false);
    assert.equal(shouldSearchHomeTokens(BONK), false);
  });

  it("verified only: unverified duplicate symbols never list on name/symbol search", () => {
    const out = filterHomeSearchResults(
      [tok({}), tok({ mint: FH2, verified: false, priceUsd: 999 })],
      [],
      "fh",
    );
    assert.deepEqual(out.map((t) => t.mint), [FH1]);
  });

  it("keeps verified duplicates, disambiguated by mint, deduped by mint", () => {
    const out = filterHomeSearchResults([tok({}), tok({ mint: FH2 }), tok({})], [], "fh");
    assert.deepEqual(out.map((t) => t.mint), [FH1, FH2]);
  });

  it("excludes mints already shown as held/default rows", () => {
    const out = filterHomeSearchResults([tok({}), tok({ mint: FH2 })], [FH1], "fh");
    assert.deepEqual(out.map((t) => t.mint), [FH2]);
  });

  it("drops malformed rows and non-matches; caps the list", () => {
    const junk = [
      tok({ mint: "not-a-mint" }),
      tok({ mint: FH2, symbol: "ZZZ", name: "Other" }),
      null,
      { mint: FH2 },
    ] as unknown as PickerToken[];
    assert.deepEqual(filterHomeSearchResults(junk, [], "fh"), []);
    const mints = [FH1, FH2, "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "So11111111111111111111111111111111111111112", "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1"];
    const many = mints.map((mint) => tok({ mint }));
    assert.ok(filterHomeSearchResults(many, [], "fh").length <= 8);
  });

  it("other-chain names do not widen: no Solana match means empty", () => {
    const out = filterHomeSearchResults([tok({ symbol: "ETH", name: "Ether" })], [], "bnb");
    assert.deepEqual(out, []);
  });

  it("wired into Practice and Mainnet Home, separated from held assets", () => {
    const home = readFileSync(new URL("../../components/vela/home.tsx", import.meta.url), "utf8");
    const mainnet = readFileSync(new URL("../../components/vela/mainnet-home.tsx", import.meta.url), "utf8");
    assert.match(home, /HomeTokenSearchResults/);
    assert.match(home, /More on Solana · verified/);
    assert.match(mainnet, /HomeTokenSearchResults/);
    // Never fake 0: the section waits until mainnet holdings are known.
    assert.match(mainnet, /!loading && solLamports !== null && !error/);
  });
});
