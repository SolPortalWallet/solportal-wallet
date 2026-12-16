import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BRANDS, assessDomain, blocklistDownloader, checkDomainRisk, localBlocklistRisk, domainBlockMessage, domainBlocksOnMainnet, editDistance, hostOf, isLocalDevHost, parseBlocklistYaml, pickBlocklist, registrableDomain } from "../src/shared/domain-risk.ts";
import { BLOCKLIST_SNAPSHOT } from "../src/shared/blocklist-snapshot.ts";

test("Security doors: trusted is an exact listed HTTPS origin, never a whole domain", () => {
  for (const o of ["https://jup.ag", "https://raydium.io", "https://magiceden.io", "https://solportalwallet.com", "https://app.solportalwallet.com", "https://app.drift.trade", "https://app.kamino.finance", "https://app.meteora.ag", "https://play.staratlas.com", "https://www.tensor.trade", "https://jup.ag:443/swap", "jup.ag"]) {
    assert.equal(assessDomain(o).level, "trusted", o);
  }
  // On the real domain but not listed: warning, never trusted and never phishing.
  for (const o of ["https://station.jup.ag", "https://www.solportalwallet.com", "https://claim.jup.ag", "https://xn--pp-2na.jup.ag", "https://jup.ag:8443", "jup.ag:8443", "https://jup.ag./", "https://app.solportalwallet.com:8443/", "https://solportalwallet.com./"]) {
    assert.equal(assessDomain(o).level, "warning", o);
  }
  // The shared-hosting alias is not home any more.
  assert.equal(assessDomain("https://solportal-wallet.vercel.app").level, "danger");
});

test("Security doors table: every brand, every domain, every state", () => {
  for (const b of BRANDS) {
    assert.ok(b.origins.length, b.name);
    for (const origin of b.origins) {
      const url = new URL(origin);
      assert.equal(url.protocol, "https:", origin);
      assert.equal(url.port, "", origin);
      assert.ok(b.domains.some((d) => url.hostname === d || url.hostname.endsWith(`.${d}`)), `${origin} is on a ${b.name} domain`);
      assert.equal(assessDomain(origin).level, "trusted", origin);
      assert.equal(assessDomain(`${origin}/some/path?x=1`).level, "trusted", `${origin} any path`);
      assert.equal(assessDomain(origin.replace("https:", "http:")).level, "warning", `${origin} over http`);
      assert.equal(assessDomain(origin.replace("https://", "https://user@")).level, "danger", `${origin} with credentials`);
    }
    for (const d of b.domains) {
      assert.equal(assessDomain(`https://elsewhere.${d}`).level, "warning", `unlisted subdomain of ${d}`);
      assert.equal(assessDomain(`https://${d}:8443`).level, "warning", `port on ${d}`);
      assert.equal(assessDomain(`https://${d}./`).level, "warning", `trailing dot on ${d}`);
      assert.equal(assessDomain(`https://xn--xample-9ta.${d}`).level, "warning", `punycode subdomain of ${d}`);
      // Blocklist wins over trusted and over an official-domain warning.
      assert.equal(assessDomain(`https://${d}`, [d]).level, "danger", `blocklisted ${d}`);
      assert.equal(assessDomain(`https://elsewhere.${d}`, [d]).level, "danger", `blocklisted subdomain of ${d}`);
      // The complete official domain as labels on somebody else's domain is danger,
      // on an ordinary registrable domain, a shared suffix and a two-part TLD.
      for (const host of [`${d}.evil.example`, `app.${d}.evil.example`, `${d}.vercel.app`, `${d}.netlify.app`, `${d}.co.uk`]) {
        const r = assessDomain(`https://${host}`);
        assert.equal(r.level, "danger", host);
        assert.equal(r.lookalikeOf, b.name, host);
      }
    }
  }
});

test("Security doors: generic words warn alone, specific domain labels and bait are danger", () => {
  for (const o of ["https://drift.example", "https://orca.example", "https://phoenix.gov", "https://driftwood.com", "https://tensorflow.org", "https://backpack.example"]) {
    assert.equal(assessDomain(o).level, "warning", o);
  }
  for (const o of ["https://example.com", "https://orcahealth.com", "https://flash.com", "https://mywallet.example"]) {
    assert.notEqual(assessDomain(o).level, "danger", o);
  }
  for (const o of ["https://drift-airdrop.com", "https://orca-claim.example", "https://solportalwallet.co", "https://solportalwallet.evil.example", "https://bonkcoin.evil.example", "https://solanabeach.evil.example", "https://raydium.vercel.app"]) {
    assert.equal(assessDomain(o).level, "danger", o);
  }
  // A path or query naming a brand claims nothing.
  assert.equal(assessDomain("https://example.com/jup.ag").level, "unknown");
  assert.equal(assessDomain("https://example.com/?next=https://jup.ag").level, "unknown");
});

test("H5: known phishing domains on the blocklist are danger", () => {
  assert.equal(assessDomain("https://sol-rewards.gift").level, "danger");
  assert.equal(assessDomain("https://claim.sol-rewards.gift/x").level, "danger");
  const r = assessDomain("https://brand-new-drainer.xyz", ["brand-new-drainer.xyz"]);
  assert.equal(r.level, "danger");
  assert.ok(domainBlocksOnMainnet(r));
});

test("H5: lookalikes of wallet and dApp brands are danger", () => {
  for (const o of ["https://jup-ag.vip", "https://jupiter-airdrop.com", "https://raydiurn.io", "https://phantom-wallet.app", "https://magiceden-mint.io", "https://solflare.co"]) {
    const r = assessDomain(o);
    assert.equal(r.level, "danger", `${o}: ${JSON.stringify(r)}`);
    assert.ok(r.lookalikeOf, o);
    assert.match(r.reasons.join(" "), /real site is/);
  }
});

test("H5: homoglyph and punycode domains are flagged", () => {
  assert.equal(assessDomain("https://xn--jupter-6va.ag").level !== "trusted", true);
  assert.equal(assessDomain("https://rayd1um.io").level, "danger");
});

test("H5: everyday words that are also brand names don't block ordinary sites", () => {
  for (const o of ["https://driftwood.com", "https://orcahealth.com", "https://phoenix.gov", "https://solanabeach.io", "https://example.com"]) {
    assert.notEqual(assessDomain(o).level, "danger", o);
  }
  assert.equal(assessDomain("https://example.com").level, "unknown");
  // but a generic brand name plus an airdrop bait word is danger
  assert.equal(assessDomain("https://drift-airdrop.com").level, "danger");
});

test("H5: helpers", () => {
  assert.equal(hostOf("https://Sub.Example.co.uk:8443/path"), "sub.example.co.uk");
  assert.equal(registrableDomain("a.b.example.co.uk"), "example.co.uk");
  assert.equal(editDistance("raydium", "raydiurn"), 2);
  const list = parseBlocklistYaml("blocklist:\n  - url: evil.example\n  - url: 'other.example'\n# comment\nwhitelist:\n");
  assert.ok(list.has("evil.example") && list.has("other.example"));
});

test("H5: the remote blocklist answer escalates an unknown site; no list at all fails closed", async () => {
  const r = await checkDomainRisk("https://fresh-scam.example", async () => ({ level: "danger", reasons: ["On Phantom's phishing blocklist."] }));
  assert.equal(r.level, "danger");
  assert.ok(r.reasons.includes("On Phantom's phishing blocklist."));
  const down = await checkDomainRisk("https://jup-ag.claims", async () => null);
  assert.equal(down.level, "danger");
  // Asked for a blocklist and none answered: never silently local-rules-only on mainnet.
  const unavailable = await checkDomainRisk("https://example.com", async () => null);
  assert.deepEqual([unavailable.level, unavailable.blocklistUnavailable], ["warning", true]);
  assert.ok(domainBlocksOnMainnet(unavailable));
  const trustedDown = await checkDomainRisk("https://jup.ag", async () => null);
  assert.ok(domainBlocksOnMainnet(trustedDown), "even an official site waits for a usable list");
  const malformed = await checkDomainRisk("https://example.com", async () => ({ reasons: [] }));
  assert.ok(domainBlocksOnMainnet(malformed), "a verdict with no level is unavailable, not all clear");
  // No blocklist asked for at all stays the plain local check (display-only callers).
  assert.equal((await checkDomainRisk("https://example.com")).level, "unknown");
  // a remote "trusted" can't downgrade a local lookalike verdict
  const noDowngrade = await checkDomainRisk("https://raydiurn.io", async () => ({ level: "trusted", reasons: [] }));
  assert.equal(noDowngrade.level, "danger");
});

test("Privacy: the blocklist download carries no site data, and the check runs on the device", async () => {
  const urls: string[] = [];
  const fakeFetch = (async (url: string) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ hosts: ["Fresh-Drainer.example", 42, ""] }), { status: 200 });
  }) as unknown as typeof fetch;
  const download = blocklistDownloader("https://app.solportalwallet.com", fakeFetch);
  const r = await checkDomainRisk("https://claim.fresh-drainer.example/mint", localBlocklistRisk(download));
  assert.equal(r.level, "danger");
  assert.deepEqual(urls, ["https://app.solportalwallet.com/api/domain-blocklist"]);
  assert.ok(!urls[0]!.includes("fresh-drainer"), "the visited site must never be in the request");
});

test("Privacy: a failed, empty or oversized blocklist download is unavailable, not all clear", async () => {
  const down = blocklistDownloader("", (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch);
  assert.equal(await down(), null);
  const huge = blocklistDownloader("", (async () => new Response(JSON.stringify({ hosts: new Array(50_001).fill("x.example") }))) as unknown as typeof fetch);
  assert.equal(await huge(), null);
  // The server answers an empty list when its upstream is down on a cold cache.
  const empty = blocklistDownloader("", (async () => new Response(JSON.stringify({ hosts: [], count: 0 }))) as unknown as typeof fetch);
  assert.equal(await empty(), null);
  assert.equal((await checkDomainRisk("https://jup-ag.claims", localBlocklistRisk(down))).level, "danger");
  const unchecked = await checkDomainRisk("https://example.com", localBlocklistRisk(down));
  assert.equal(unchecked.blocklistUnavailable, true);
  assert.ok(domainBlocksOnMainnet(unchecked));
  assert.ok(domainBlocksOnMainnet(await checkDomainRisk("https://example.com", localBlocklistRisk(async () => []))), "an empty list counts as none");
});

test("Local sites never connect or sign on Mainnet", () => {
  for (const o of ["http://localhost:3000", "http://127.0.0.1:8080/app", "http://localhost"]) {
    const r = assessDomain(o);
    assert.equal(r.level, "warning", o);
    assert.ok(isLocalDevHost(r.host), o);
    assert.ok(domainBlocksOnMainnet(r), o);
  }
  assert.ok(!domainBlocksOnMainnet(assessDomain("https://localhost.example.com")));
  assert.ok(!domainBlocksOnMainnet(assessDomain("https://example.com")));
});

test("Mainnet is HTTPS-only, official domains included; Devnet's local warning is unchanged", async () => {
  for (const o of ["http://jup.ag", "http://raydium.io", "http://example.com", "HTTP://EXAMPLE.COM", "http://8.8.8.8"]) {
    const r = assessDomain(o);
    assert.equal(r.insecure, true, o);
    assert.ok(domainBlocksOnMainnet(r), o);
    assert.match(r.reasons.join(" "), /not HTTPS/, o);
  }
  // The blocklist check works on the bare host; merging it must not lose the http block.
  const merged = await checkDomainRisk("http://example.com", localBlocklistRisk(async () => ["some-scam.example"]));
  assert.deepEqual([merged.insecure, domainBlocksOnMainnet(merged)], [true, true]);
  // Local development stays a warning (the extension only applies the block on mainnet).
  const local = assessDomain("http://localhost:3000");
  assert.deepEqual([local.level, local.insecure], ["warning", true]);
  assert.equal(assessDomain("https://jup.ag").insecure, false);
  assert.ok(!domainBlocksOnMainnet(assessDomain("https://jup.ag")));
});

test("A username or password in the address is danger, however trusted the rest looks", () => {
  for (const o of ["https://jup.ag@evil.example", "https://user@jup.ag", "https://user:pass@example.com"]) {
    const r = assessDomain(o);
    assert.equal(r.level, "danger", o);
    assert.ok(domainBlocksOnMainnet(r), o);
  }
  assert.equal(assessDomain("https://jup.ag@evil.example").host, "evil.example", "the real host is named");
});

test("Fail closed: the shipped snapshot stays in force when the blocklist server is down", async () => {
  assert.ok(BLOCKLIST_SNAPSHOT.length >= 1000, "snapshot is populated");
  const listed = BLOCKLIST_SNAPSHOT.find((h) => !assessDomain(`https://${h}`).reasons.some((x) => x.includes("reported phishing"))) ?? BLOCKLIST_SNAPSHOT[0]!;
  // server down, nothing cached (fresh install): snapshot alone
  const offline = pickBlocklist(null, null, BLOCKLIST_SNAPSHOT);
  assert.equal(offline.length, new Set(BLOCKLIST_SNAPSHOT).size);
  assert.equal((await checkDomainRisk(`https://${listed}`, localBlocklistRisk(async () => offline))).level, "danger");
  // a short or empty download can't shrink the list below the snapshot
  const shrunk = pickBlocklist([], null, BLOCKLIST_SNAPSHOT);
  assert.ok(shrunk.includes(listed));
  // fresh and stale copies are added on top
  assert.ok(pickBlocklist(["new-drainer.example"], null, BLOCKLIST_SNAPSHOT).includes("new-drainer.example"));
  assert.ok(pickBlocklist(null, ["stale-drainer.example"], BLOCKLIST_SNAPSHOT).includes("stale-drainer.example"));
  assert.ok(pickBlocklist(null, ["stale-drainer.example"], BLOCKLIST_SNAPSHOT).includes(listed));
});

test("Manifest asks only for the hosts the extension calls", () => {
  const m = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  assert.deepEqual([...m.host_permissions].sort(), ["https://api.devnet.solana.com/*", "https://app.solportalwallet.com/*"]);
});

test("Item 14: block wording says what really happened, per action; decision unchanged", async () => {
  const danger = assessDomain("https://sol-rewards.gift");
  assert.match(domainBlockMessage(danger, "sign"), /looks like a phishing site\. Nothing was signed\./);
  assert.match(domainBlockMessage(danger, "connect"), /looks like a phishing site\. Nothing was connected\./);

  const unavailable = await checkDomainRisk("https://example.com", async () => null);
  assert.equal(unavailable.blocklistUnavailable, true);
  for (const a of ["connect", "sign"] as const) {
    assert.match(domainBlockMessage(unavailable, a), /couldn't check/);
    assert.doesNotMatch(domainBlockMessage(unavailable, a), /phishing site\. Nothing/, "unchecked is not phishing");
  }

  const http = assessDomain("http://jup.ag");
  assert.match(domainBlockMessage(http, "connect"), /is not HTTPS.*Nothing was connected\./);
  assert.doesNotMatch(domainBlockMessage(http, "sign"), /phishing/);

  const local = assessDomain("http://localhost:3000");
  assert.match(domainBlockMessage(local, "sign"), /only works with local sites on Devnet.*Nothing was signed\./);

  // Precedence pinned, exactly as recheckDomainBeforeSigning always had it.
  const dangerHttp = assessDomain("http://sol-rewards.gift");
  assert.deepEqual([dangerHttp.level, dangerHttp.insecure], ["danger", true]);
  assert.match(domainBlockMessage(dangerHttp, "sign"), /phishing/, "danger beats http");
  assert.doesNotMatch(domainBlockMessage(local, "sign"), /is not HTTPS/, "local beats http");

  // Trusted/unknown with a usable list still pass; the block itself did not move.
  for (const o of ["https://jup.ag", "https://example.com"]) {
    assert.equal(domainBlocksOnMainnet(await checkDomainRisk(o, localBlocklistRisk(async () => ["some-scam.example"]))), false, o);
  }
});

test("Item 14 wiring (source guard): background blocks mainnet only, before limits and signing", () => {
  const bg = readFileSync(new URL("../src/background/index.ts", import.meta.url), "utf8");
  const approve = bg.slice(bg.indexOf("async function approve("));
  assert.match(approve, /if \(p\.network === "mainnet"\) \{/, "Devnet keeps its old behavior");
  assert.match(approve, /domainBlockMessage\(risk, p\.params\.method === "standard:connect" \? "connect" : "sign"\)/);
  assert.ok(approve.indexOf("domainBlocksOnMainnet(risk)") < approve.indexOf("enforceMainnetLimits"), "blocked connect/sign refuse before limits");
  assert.ok(approve.indexOf("domainBlocksOnMainnet(risk)") < approve.indexOf("signTx("), "and before signing");
  assert.doesNotMatch(bg, /looks like a phishing site\. Nothing was signed/, "no second wording copy");
});

test("Security doors: the bare-host blocklist check can neither downgrade nor upgrade the origin verdict", async () => {
  const list = localBlocklistRisk(async () => ["some-scam.example"]);
  assert.equal((await checkDomainRisk("https://jup.ag", list)).level, "trusted");
  assert.equal((await checkDomainRisk("https://jup.ag:8443", list)).level, "warning", "bare host looks trusted; the port warning must win");
  assert.equal((await checkDomainRisk("https://station.jup.ag", list)).level, "warning");
  assert.equal((await checkDomainRisk("https://jup.ag.evil.example", list)).level, "danger");
});
