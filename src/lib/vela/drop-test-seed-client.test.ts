// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createDropTestSeeder, DROP_TEST_ALIAS_ORIGIN } from "./drop-test-seed-client.ts";

const TOKEN = "fake-seed-token-for-tests-only-123456";
const ID = "AbCdEfGhIjKlMnOpQrStUv";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("seed token travels only in the header of one same-origin POST", async () => {
  const calls: Array<{ input: string; init: RequestInit }> = [];
  const seed = createDropTestSeeder(async (input, init) => {
    calls.push({ input, init });
    return jsonResponse(201, {
      ok: true,
      id: ID,
      path: `/drop-test/${ID}`,
      snapshot: { expiresAt: 1_800_000_000_000 },
    });
  });
  const result = await seed(`  ${TOKEN}  `);
  assert.deepEqual(result, {
    ok: true,
    id: ID,
    path: `/drop-test/${ID}`,
    url: `https://solportal-wallet-git-test-public-f607b3-joes-projects-ed2853fe.vercel.app/drop-test/${ID}`,
    expiresAt: 1_800_000_000_000,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, "/api/drop-test/seed");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.referrerPolicy, "no-referrer");
  assert.equal(calls[0].init.body, "{}");
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers["x-drop-test-seed-token"], TOKEN);
  const withoutHeader = JSON.stringify({ input: calls[0].input, init: { ...calls[0].init, headers: {} } });
  assert.equal(withoutHeader.includes(TOKEN), false);
});

test("empty token sends nothing", async () => {
  let calls = 0;
  const seed = createDropTestSeeder(async () => {
    calls += 1;
    return jsonResponse(201, {});
  });
  const result = await seed("   ");
  assert.equal(result.ok, false);
  assert.equal(calls, 0);
});

test("concurrent tap is one fetch and the guard releases after settle", async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seed = createDropTestSeeder(async () => {
    calls += 1;
    await gate;
    return jsonResponse(404, { error: "not-found" });
  });
  const first = seed(TOKEN);
  const second = await seed(TOKEN);
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal(second.kind, "busy");
  assert.equal(calls, 1);
  release();
  await first;
  const third = await seed(TOKEN);
  assert.equal(third.ok, false);
  assert.equal(calls, 2);
});

test("evil or mismatched 201 bodies are refused as ambiguous", async () => {
  const bodies: unknown[] = [
    { ok: true, id: ID, path: "https://evil.example/drop-test/x" },
    { ok: true, id: ID, path: `/drop-test/${ID}?next=evil` },
    { ok: true, id: ID, path: `//evil.example/drop-test/${ID}` },
    { ok: true, id: ID, path: `/drop-test/${ID}#frag` },
    { ok: true, id: ID, path: `\\drop-test\\${ID}` },
    { ok: true, id: ID, path: `/drop-test%2F${ID}` },
    { ok: true, id: ID, path: `/drop-test/${ID}/` },
    { ok: true, id: ID, path: `/DROP-TEST/${ID}` },
    { ok: true, id: "short", path: "/drop-test/short" },
    { ok: true, id: ID, path: "/drop-test/OtherIdOtherIdOtherId1" },
    { ok: false, id: ID, path: `/drop-test/${ID}` },
    null,
  ];
  for (const body of bodies) {
    const seed = createDropTestSeeder(async () => jsonResponse(201, body));
    const result = await seed(TOKEN);
    assert.equal(result.ok, false, JSON.stringify(body));
    if (!result.ok) {
      assert.equal(result.kind, "ambiguous");
      assert.equal(result.message.includes(TOKEN), false);
    }
  }
  const malformed = createDropTestSeeder(
    async () => new Response("not json", { status: 201 }),
  );
  const result = await malformed(TOKEN);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.kind, "ambiguous");
});

test("status mapping is exact and never echoes the token", async () => {
  const cases: Array<[number, string]> = [
    [404, "refused"],
    [429, "rate-limited"],
    [503, "unavailable"],
    [400, "refused"],
    [409, "refused"],
    [500, "ambiguous"],
  ];
  for (const [status, kind] of cases) {
    const seed = createDropTestSeeder(async () => jsonResponse(status, { error: TOKEN }));
    const result = await seed(TOKEN);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.kind, kind, `status ${status}`);
      assert.equal(result.message.includes(TOKEN), false);
    }
  }
  const offline = createDropTestSeeder(async () => {
    throw new Error(TOKEN);
  });
  const result = await offline(TOKEN);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.kind, "ambiguous");
    assert.match(result.message, /may or may not have seeded/);
    assert.equal(result.message.includes(TOKEN), false);
  }
});

test("seed page source keeps the token out of storage, logs, and toggles", () => {
  const files = [
    "./drop-test-seed-client.ts",
    "../../components/vela/drop-test-seed-page.tsx",
    "../../routes/drop-test-seed.tsx",
  ];
  for (const file of files) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /localStorage|sessionStorage/, file);
    assert.doesNotMatch(source, /console\.(log|info|warn|error|debug)/, file);
    assert.doesNotMatch(source, /from\s+["'][^"']*analytics|track\(|capture\(/, file);
  }
  const route = readFileSync(new URL("../../routes/drop-test-seed.tsx", import.meta.url), "utf8");
  assert.match(route, /dropTestConfig/);
  assert.match(route, /throw notFound\(\)/);
  const component = readFileSync(
    new URL("../../components/vela/drop-test-seed-page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(component, /type="password"/);
  assert.match(component, /autoComplete="off"/);
  assert.doesNotMatch(component, /show.*token|type=\{[^}]*\? "text"/i);
  const server = readFileSync(new URL("../../server.ts", import.meta.url), "utf8");
  assert.match(server, /drop-test-seed/);
  assert.match(server, /Referrer-Policy", "no-referrer"/);
  assert.match(server, /X-Robots-Tag", "noindex, nofollow"/);
});

test("alias origin is the exact Turnstile branch host, no temp-host input", () => {
  assert.equal(
    DROP_TEST_ALIAS_ORIGIN,
    "https://solportal-wallet-git-test-public-f607b3-joes-projects-ed2853fe.vercel.app",
  );
  const route = readFileSync(new URL("../../routes/drop-test-seed.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(route, /window\.location\.origin|location\.host|location\.href/);
  assert.match(route, /setTestUrl\(result\.url\)/);
});

test("giveaway pinned origin accepted, arbitrary success URL refused", async () => {
  const good = createDropTestSeeder(async () =>
    jsonResponse(201, { ok: true, id: ID, path: `/drop-test/${ID}`, url: `https://giveaway.solportalwallet.com/drop-test/${ID}`, snapshot: { expiresAt: 1 } }),
  );
  const ok = await good(TOKEN);
  assert.equal(ok.ok && ok.url, `https://giveaway.solportalwallet.com/drop-test/${ID}`);
  const evil = createDropTestSeeder(async () =>
    jsonResponse(201, { ok: true, id: ID, path: `/drop-test/${ID}`, url: `https://evil.example/drop-test/${ID}`, snapshot: { expiresAt: 1 } }),
  );
  assert.equal((await evil(TOKEN)).ok, false);
});

test("harness fields ride in body only, token stays header-only", async () => {
  const calls: Array<{ input: string; init: RequestInit }> = [];
  const seed = createDropTestSeeder(async (input, init) => {
    calls.push({ input, init });
    return jsonResponse(201, { ok: true, id: ID, path: `/drop-test/${ID}`, snapshot: { expiresAt: 1 } });
  });
  const result = await seed(TOKEN, { winningEntry: 3, claimWindowMs: 900000 });
  assert.equal(result.ok, true);
  assert.equal(calls[0].init.body, '{"winningEntry":3,"claimWindowMs":900000}');
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers["x-drop-test-seed-token"], TOKEN);
  assert.equal(String(calls[0].init.body).includes(TOKEN), false);
  // One field only, and empty harness keeps the exact default body.
  await seed(TOKEN, { winningEntry: 1 });
  assert.equal(calls[1].init.body, '{"winningEntry":1}');
  await seed(TOKEN, {});
  assert.equal(calls[2].init.body, "{}");
  await seed(TOKEN, { claimWindowMs: 1800000 });
  assert.equal(calls[3].init.body, '{"claimWindowMs":1800000}');
});

test("out-of-bound or unknown harness fields seed nothing and never fetch", async () => {
  let calls = 0;
  const seed = createDropTestSeeder(async () => {
    calls += 1;
    return jsonResponse(201, {});
  });
  const bad: unknown[] = [
    { winningEntry: 0 },
    { winningEntry: 51 },
    { winningEntry: 1.5 },
    { winningEntry: Number.NaN },
    { winningEntry: "3" },
    { winningEntry: null },
    { claimWindowMs: 59999 },
    { claimWindowMs: 1800001 },
    { claimWindowMs: 900000.5 },
    { claimWindowMs: "900000" },
    { claimWindowMs: null },
    { winningEntry: 3, evil: 1 },
    { preset: 100 },
    null,
    [],
    "winningEntry=3",
  ];
  for (const harness of bad) {
    const result = await seed(TOKEN, harness as never);
    assert.equal(result.ok, false, JSON.stringify(harness));
    if (!result.ok) {
      assert.equal(result.kind, "invalid");
      assert.equal(result.message.includes(TOKEN), false);
    }
  }
  assert.equal(calls, 0);
});

test("seed page harness inputs are optional bounded number fields", () => {
  const component = readFileSync(
    new URL("../../components/vela/drop-test-seed-page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(component, /id="drop-test-winning-entry"/);
  assert.match(component, /id="drop-test-claim-window"/);
  assert.match(component, /min=\{1\}/);
  assert.match(component, /max=\{50\}/);
  assert.match(component, /min=\{60000\}/);
  assert.match(component, /max=\{1800000\}/);
  assert.match(component, /Blank = weighted draw 1-50/);
  const route = readFileSync(new URL("../../routes/drop-test-seed.tsx", import.meta.url), "utf8");
  assert.match(route, /winningEntryRef/);
  assert.match(route, /claimWindowRef/);
  assert.doesNotMatch(route, /localStorage|sessionStorage/);
});
