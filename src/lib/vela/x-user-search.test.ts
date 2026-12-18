// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import test from "node:test";
import { formatFollowers, normalizeXSearchQuery, rankXSuggestions, stripXUser } from "./x-user-search.ts";
import { handleXUserSearch, resetXSearchStateForTests } from "./x-user-search.server.ts";

test("query rule: min 3, charset pinned, injection refused", () => {
  assert.equal(normalizeXSearchQuery("ab"), null);
  assert.equal(normalizeXSearchQuery("@aski"), "aski");
  assert.equal(normalizeXSearchQuery("  john   doe "), "john doe");
  assert.equal(normalizeXSearchQuery("a&max_results=1000"), null);
  assert.equal(normalizeXSearchQuery("x".repeat(51)), null);
  assert.equal(normalizeXSearchQuery("'; DROP"), null);
  assert.equal(normalizeXSearchQuery(42), null);
});

test("strip drops invalid handles, foreign avatars, junk metrics", () => {
  assert.equal(stripXUser({ username: "home" }), null);
  assert.equal(stripXUser({ username: "bad handle!" }), null);
  const u = stripXUser({
    username: "friend", name: "Fr\u0007iend", verified: true,
    profile_image_url: "https://evil.example/x.png",
    public_metrics: { followers_count: 1234.9 }, created_at: "2020-01-01T00:00:00Z",
  });
  assert.deepEqual(u, { handle: "@friend", name: "Friend", avatar: null, verified: true, followers: 1234, createdAt: "2020-01-01T00:00:00Z" });
  assert.equal(formatFollowers(1234), "1.2K followers");
});

test("exact pinned, verified next, followers, dedupe, cap 5", () => {
  const mk = (h: string, verified = false, followers = 0) =>
    stripXUser({ username: h, verified, public_metrics: { followers_count: followers } })!;
  const out = rankXSuggestions(
    [mk("aski", false, 999_999), mk("askia", true, 5), mk("ASKI", true), mk("a1x", true, 50), mk("a2x"), mk("a3x"), mk("a4x")],
    "aski",
  );
  assert.deepEqual(out.map((u) => u.handle), ["@ASKI", "@a1x", "@askia", "@a2x", "@a3x"]);
  // Exact unverified is never buried/dropped by verified lookalikes.
  const buried = rankXSuggestions([mk("v1x", true, 9), mk("v2x", true, 8), mk("v3x", true, 7), mk("v4x", true, 6), mk("v5x", true, 5), mk("aski")], "aski");
  assert.equal(buried[0].handle, "@aski");
  assert.equal(out.length, 5);
});

const ENV = { X_CLIENT_ID: "id", X_CLIENT_SECRET: "secret", X_ACCESS_TOKEN: "acc", X_REFRESH_TOKEN: "ref" };
function req(body: unknown, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }): Request {
  return new Request("https://app.solportalwallet.com/api/x/user-search", {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
}

test("fail-closed: no env, kill switch, cross-site, bad query all return empty, no upstream call", async () => {
  resetXSearchStateForTests();
  let calls = 0;
  const fetchFn = (async () => { calls++; return Response.json({}); }) as typeof fetch;
  for (const [r, env] of [
    [req({ query: "aski" }), {}],
    [req({ query: "aski" }), { ...ENV, X_SEARCH_DISABLED: "1" }],
    [req({ query: "aski" }, { "sec-fetch-site": "cross-site" }), ENV],
    [req({ query: "a&max_results=100" }), ENV],
  ] as const) {
    const res = await handleXUserSearch(r, { env, fetchFn });
    assert.deepEqual(await res.json(), { users: [] });
  }
  assert.equal(calls, 0);
});

test("search pins max_results=5, caches, refreshes once on 401", async () => {
  resetXSearchStateForTests();
  const urls: string[] = [];
  let searchCalls = 0;
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("/oauth2/token")) return Response.json({ access_token: "acc2", refresh_token: "ref2" });
    searchCalls++;
    if (searchCalls === 1) return new Response("no", { status: 401 });
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer acc2");
    return Response.json({ data: [{ username: "aski", name: "Aski", verified: false, public_metrics: { followers_count: 9 } }] });
  }) as typeof fetch;
  const res = await handleXUserSearch(req({ query: "aski", max_results: 1000 }), { env: ENV, fetchFn, now: 1_000_000 });
  const body = await res.json();
  assert.equal(body.users[0].handle, "@aski");
  assert.ok(urls[0].includes("max_results=5"), "client cannot raise max_results");
  const again = await handleXUserSearch(req({ query: "ASKI" }), { env: ENV, fetchFn, now: 1_060_000 });
  assert.equal((await again.json()).users[0].handle, "@aski");
  assert.equal(searchCalls, 2, "second identical query served from cache, no new spend");
});

test("upstream error is silent empty", async () => {
  resetXSearchStateForTests();
  const fetchFn = (async () => new Response("busy", { status: 429 })) as typeof fetch;
  const res = await handleXUserSearch(req({ query: "zzzz" }), { env: ENV, fetchFn, now: 2_000_000 });
  assert.deepEqual(await res.json(), { users: [] });
});
