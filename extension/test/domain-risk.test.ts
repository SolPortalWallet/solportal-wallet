import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assessDomain, blocklistDownloader, checkDomainRisk, localBlocklistRisk, domainBlocksOnMainnet, editDistance, hostOf, isLocalDevHost, parseBlocklistYaml, pickBlocklist, registrableDomain } from "../src/shared/domain-risk.ts";
import { BLOCKLIST_SNAPSHOT } from "../src/shared/blocklist-snapshot.ts";

test("H5: official dApp domains are trusted, subdomains included", () => {
  for (const o of ["https://jup.ag", "https://station.jup.ag", "https://raydium.io", "https://magiceden.io", "https://solportalwallet.com", "https://www.solportalwallet.com", "https://app.solportalwallet.com", "https://solportal-wallet.vercel.app", "https://app.drift.trade"]) {
    assert.equal(assessDomain(o).level, "trusted", o);
  }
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

test("H5: the remote blocklist answer escalates an unknown site; a remote outage keeps the local verdict", async () => {
  const r = await checkDomainRisk("https://fresh-scam.example", async () => ({ level: "danger", reasons: ["On Phantom's phishing blocklist."] }));
  assert.equal(r.level, "danger");
  assert.ok(r.reasons.includes("On Phantom's phishing blocklist."));
  const down = await checkDomainRisk("https://jup-ag.claims", async () => null);
  assert.equal(down.level, "danger");
  const ok = await checkDomainRisk("https://example.com", async () => null);
  assert.equal(ok.level, "unknown");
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

test("Privacy: a failed or oversized blocklist download falls back to local rules", async () => {
  const down = blocklistDownloader("", (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch);
  assert.equal(await down(), null);
  const huge = blocklistDownloader("", (async () => new Response(JSON.stringify({ hosts: new Array(50_001).fill("x.example") }))) as unknown as typeof fetch);
  assert.equal(await huge(), null);
  assert.equal((await checkDomainRisk("https://jup-ag.claims", localBlocklistRisk(down))).level, "danger");
  assert.equal((await checkDomainRisk("https://example.com", localBlocklistRisk(down))).level, "unknown");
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
