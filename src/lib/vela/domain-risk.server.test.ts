// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { domainRiskFor, PHANTOM_BLOCKLIST_URL, remoteBlocklist, resetDomainRiskCache } from "@/lib/vela/domain-risk.server";

const yaml = "blocklist:\n" + Array.from({ length: 150 }, (_, i) => `  - url: scam${i}.example`).join("\n") + "\n  - url: fresh-drainer.xyz\nwhitelist:\n  - url: ok.example\n";

function mockFetch(reply: () => Response) {
  const urls: string[] = [];
  const fn = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return reply();
  }) as typeof fetch;
  return { fn, urls };
}

beforeEach(() => resetDomainRiskCache());

test("H5 server: Phantom's blocklist flags a site the local rules don't know", async () => {
  const m = mockFetch(() => new Response(yaml));
  const r = await domainRiskFor("https://app.fresh-drainer.xyz", m.fn);
  assert.equal(r.level, "danger");
  assert.equal(r.listed, true);
  assert.deepEqual(m.urls, [PHANTOM_BLOCKLIST_URL]);
  assert.equal((await domainRiskFor("https://ok.example", m.fn)).listed, false, "whitelist entries aren't blocked");
  const clean = await domainRiskFor("https://example.org", m.fn);
  assert.equal(clean.level, "unknown");
  assert.equal(m.urls.length, 1, "cached");
});

test("H5 server: a GitHub outage or a truncated list never errors and never clears the local rules", async () => {
  const down = mockFetch(() => new Response("nope", { status: 503 }));
  assert.equal((await remoteBlocklist(down.fn, 1_000)).size, 0);
  const r = await domainRiskFor("https://raydiurn.io", down.fn);
  assert.equal(r.level, "danger");
  resetDomainRiskCache();
  const tiny = mockFetch(() => new Response("blocklist:\n  - url: a.example\n"));
  assert.equal((await remoteBlocklist(tiny.fn, 1_000)).size, 0);
});
