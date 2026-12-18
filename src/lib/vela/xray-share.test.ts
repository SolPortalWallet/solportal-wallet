// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { gradeWallet } from "./xray.ts";
import {
  canonicalShareString,
  parseShareParams,
  pickShareParams,
  shareOgDescription,
  shareOgTitle,
  shareQuery,
  SHARE_CARD_VERSION,
  shareUrl,
  summaryFromReport,
  summaryToParams,
  xrayCanonicalLinks,
  XRAY_PAGE_OG_PATH,
  type XrayShareSummary,
} from "./xray-share.ts";
import { signShareSummary, signedShareParams, verifyShareParams } from "./xray-share.server.ts";
import { fallbackCardElement, OG_CACHE_FALLBACK, OG_CACHE_SIGNED, renderCardPng, renderXrayOg } from "./xray-og.server.ts";
import { handleXrayOg } from "../../routes/api/xray_.og.ts";
import { readFileSync } from "node:fs";

const ADDR = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const TS = Date.UTC(2026, 11, 16, 12);
const MESSY: XrayShareSummary = { address: ADDR, grade: "F", score: 47, delegates: 2, spam: 7, empty: 9, rentLamports: 18_316_080, permanentDelegates: 0, partial: false, generatedAt: TS };

const saved = { secret: process.env.XRAY_SHARE_SECRET, helius: process.env.HELIUS_API_KEY };
function restore(key: "XRAY_SHARE_SECRET" | "HELIUS_API_KEY", value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeEach(() => {
  process.env.XRAY_SHARE_SECRET = "test-secret-one";
  delete process.env.HELIUS_API_KEY;
});
afterEach(() => {
  restore("XRAY_SHARE_SECRET", saved.secret);
  restore("HELIUS_API_KEY", saved.helius);
});

function pngSize(bytes: Uint8Array): { width: number; height: number } {
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "PNG signature");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

describe("share params", () => {
  it("round-trips a real summary", () => {
    assert.equal(gradeWallet({ delegates: 2, spam: 7, empty: 9 }).score, 47);
    assert.deepEqual(parseShareParams(summaryToParams(MESSY)), MESSY);
  });

  it("rejects grades or scores that don't follow from the counts", () => {
    assert.equal(parseShareParams({ ...summaryToParams(MESSY), g: "A+" }), null);
    assert.equal(parseShareParams({ ...summaryToParams(MESSY), sc: "99" }), null);
  });

  it("carries permanent delegates, partial and the scan date, and refuses a clean grade over them", () => {
    const issuer: XrayShareSummary = { address: ADDR, grade: "A", score: 100, delegates: 0, spam: 0, empty: 0, rentLamports: 0, permanentDelegates: 1, partial: false, generatedAt: TS };
    const partial: XrayShareSummary = { ...issuer, permanentDelegates: 0, partial: true };
    for (const summary of [issuer, partial, { ...issuer, partial: true }]) {
      assert.deepEqual(parseShareParams(summaryToParams(summary)), summary);
      assert.deepEqual(verifyShareParams(signedShareParams(summary)!), summary);
    }
    // Even correctly signed, A+ over an issuer control or an unfinished check is an impossible card.
    assert.equal(parseShareParams({ ...summaryToParams(issuer), g: "A+" }), null);
    assert.equal(parseShareParams({ ...summaryToParams(partial), g: "A+" }), null);
    // Dropping or rewriting any carried fact breaks the parse or the signature.
    const signed = signedShareParams({ ...issuer, partial: true })!;
    assert.equal(verifyShareParams({ ...signed, pd: "0", pt: "0", g: "A+" }), null);
    assert.equal(verifyShareParams({ ...signed, ts: String(TS + 86_400_000) }), null);
    assert.equal(parseShareParams({ ...signed, ts: undefined }), null, "mixed old/new params");
    assert.equal(parseShareParams({ ...signed, pt: "2" }), null);
    assert.equal(parseShareParams({ ...signed, ts: "0" }), null);
    assert.match(shareOgDescription(issuer), /issuer control on 1 token.*Scanned 2026-12-16/);
    assert.match(shareOgDescription(partial), /Partly checked — some token details could not be read, so this is not an all-clear\. Scanned 2026-12-16/);
    assert.match(shareOgTitle(partial), /A \(partly checked\)/);
    assert.match(shareOgTitle(issuer), /A \(issuer control found\)/);
  });

  it("old-format links verify but are never laundered clean", () => {
    const legacy = (grade: "A+" | "F", score: number, spam: number): XrayShareSummary => ({
      address: ADDR, grade, score, delegates: grade === "F" ? 2 : 0, spam, empty: grade === "F" ? 9 : 0,
      rentLamports: 0, permanentDelegates: 0, partial: true, generatedAt: 0, legacy: true,
    });
    // A once-clean A+ carried no permanent-delegate, completeness or date fact: unknown, capped, dated honestly.
    const clean = verifyShareParams(signedShareParams(legacy("A+", 100, 0))!)!;
    assert.equal(clean.grade, "A");
    assert.equal(clean.partial, true);
    assert.equal(clean.generatedAt, 0);
    assert.match(shareOgDescription(clean), /not an all-clear\. Older scan · date not recorded/);
    // Pre-Spotless-cap links (A+ with spam) and messy links still verify, under today's grade.
    assert.equal(verifyShareParams(signedShareParams(legacy("A+", 98, 1))!)?.grade, "A");
    assert.equal(verifyShareParams(signedShareParams(legacy("F", 47, 7))!)?.grade, "F");
    // Adding new facts to an old signature does not upgrade it.
    const old = signedShareParams(legacy("A+", 100, 0))!;
    assert.equal(verifyShareParams({ ...old, pd: "0", pt: "0", ts: String(TS) }), null);
    // A+ that no rules ever produced is still rejected.
    assert.equal(parseShareParams({ ...summaryToParams(legacy("A+", 98, 1)), sc: "90", s: "5" }), null);
  });

  it("pre-fix and malformed reports or summaries are partly checked in share copy", () => {
    const report = {
      address: ADDR, generatedAt: TS, kind: "wallet", score: { score: 100, grade: "A+", title: "Spotless", deductions: { delegates: 0, spam: 0, empty: 0 } },
      partial: false, notes: [], tokenAccounts: 0, delegates: [], spam: [], empty: [], emptyRentSol: 0,
      stats: {}, disclaimer: "",
    };
    const current = { ...report, safetyUnchecked: { spam: false, issuerControl: false }, permanentDelegates: [] };
    assert.equal(summaryFromReport(current as never)?.grade, "A+", "valid current clean stays clean");
    for (const bad of [
      report,
      { ...current, safetyUnchecked: { spam: 0, issuerControl: false } },
      { ...current, permanentDelegates: [null] },
      { ...current, partial: "false" },
    ]) {
      const summary = summaryFromReport(bad as never)!;
      assert.equal(summary.partial, true);
      assert.equal(summary.grade, "A");
      assert.doesNotMatch(shareOgDescription(summary), /Spotless/);
    }
    assert.match(shareOgTitle({ grade: "A+", score: 100 }), /A \(partly checked\)/);
    assert.match(shareOgTitle({ grade: "A+", score: 100, partial: 0, permanentDelegates: 0 } as never), /partly checked/);
    const clean = { ...MESSY, grade: "A+" as const, score: 100, delegates: 0, spam: 0, empty: 0, rentLamports: 0 };
    assert.doesNotMatch(shareOgDescription({ ...clean, spam: "0" } as never), /Spotless|no spam/);
  });

  it("rejects malformed values", () => {
    for (const bad of [{ address: "nope" }, { d: "-1" }, { s: "1.5" }, { e: "1e3" }, { r: "" }, { sc: "101" }, { g: "Z" }]) {
      assert.equal(parseShareParams({ ...summaryToParams(MESSY), ...bad }), null, JSON.stringify(bad));
    }
  });

  it("picks share keys from router search, stringifying parsed numbers", () => {
    const picked = pickShareParams({ address: ADDR, g: "F", sc: 47, d: 2, s: 7, e: 9, r: 18316080, pd: 0, pt: 0, ts: TS, sig: "x", other: "y" });
    assert.deepEqual(picked, { ...summaryToParams(MESSY), sig: "x" });
  });

  it("builds a stable query and OG copy", () => {
    assert.equal(shareQuery(summaryToParams(MESSY)), `address=${ADDR}&g=F&sc=47&d=2&s=7&e=9&r=18316080&pd=0&pt=0&ts=${TS}`);
    assert.equal(shareOgTitle(MESSY), "This wallet scored F (47/100) on SolPortal X-ray. Would yours pass?");
    assert.equal(shareOgTitle({ grade: "A+", score: 100, partial: false, permanentDelegates: 0 }), "This wallet scored A+ on SolPortal X-ray. What's yours?");
    assert.equal(shareOgTitle({ grade: "B", score: 84, partial: false, permanentDelegates: 0 }), "This wallet scored B (84/100) on SolPortal X-ray. What's yours?");
    assert.match(shareOgDescription(MESSY), /^Haunted Wallet: 2 risky delegates, 7 spam tokens, 9 empty accounts\./);
    assert.equal(canonicalShareString(MESSY), `xray2|${ADDR}|F|47|2|7|9|18316080|0|0|${TS}`);
  });

  it("share links point at app.solportalwallet.com/xray with the same query, sig included", () => {
    const params = { ...summaryToParams(MESSY), sig: "abcdefghijklmnopqrstuv" };
    assert.equal(shareUrl(params), `https://app.solportalwallet.com/xray?${shareQuery(params)}&v=${SHARE_CARD_VERSION}`);
    assert.equal(shareUrl({ address: ADDR }), `https://app.solportalwallet.com/xray?address=${ADDR}&v=${SHARE_CARD_VERSION}`);
    assert.ok(!shareUrl(params).includes("vercel.app"));
  });
});

describe("signing", () => {
  it("signs and verifies", () => {
    const params = signedShareParams(MESSY);
    assert.ok(params?.sig);
    assert.equal(params.sig.length, 22);
    assert.deepEqual(verifyShareParams(params), MESSY);
  });

  it("rejects tampered, forged, missing and foreign-key signatures", () => {
    const params = signedShareParams(MESSY)!;
    // A consistent but different summary under the original signature.
    const clean = { ...summaryToParams({ ...MESSY, grade: "A+", score: 100, delegates: 0, spam: 0, empty: 0, rentLamports: 0 }), sig: params.sig };
    assert.equal(verifyShareParams(clean), null);
    assert.equal(verifyShareParams({ ...params, r: "1" }), null);
    assert.equal(verifyShareParams({ ...params, sig: "A".repeat(22) }), null);
    assert.equal(verifyShareParams({ ...params, sig: undefined }), null);
    assert.equal(verifyShareParams({ ...params, sig: `${params.sig}x` }), null);
    process.env.XRAY_SHARE_SECRET = "test-secret-two";
    assert.equal(verifyShareParams(params), null);
  });

  it("falls back to a key derived from HELIUS_API_KEY, and signs nothing with no key", () => {
    delete process.env.XRAY_SHARE_SECRET;
    process.env.HELIUS_API_KEY = "helius-test-key";
    const sig = signShareSummary(MESSY);
    assert.ok(sig);
    assert.ok(!sig.includes("helius"));
    assert.deepEqual(verifyShareParams({ ...summaryToParams(MESSY), sig }), MESSY);
    delete process.env.HELIUS_API_KEY;
    assert.equal(signShareSummary(MESSY), null);
    assert.equal(verifyShareParams({ ...summaryToParams(MESSY), sig }), null);
  });

  it("L2: setting XRAY_SHARE_SECRET keeps older Helius-signed links valid, and signs new ones with the secret", () => {
    delete process.env.XRAY_SHARE_SECRET;
    process.env.HELIUS_API_KEY = "helius-test-key";
    const old = signedShareParams(MESSY)!;
    process.env.XRAY_SHARE_SECRET = "fresh-secret";
    assert.deepEqual(verifyShareParams(old), MESSY, "links made before the secret still verify");
    const fresh = signedShareParams(MESSY)!;
    assert.notEqual(fresh.sig, old.sig, "new links use the secret");
    assert.deepEqual(verifyShareParams(fresh), MESSY);
    delete process.env.HELIUS_API_KEY;
    assert.equal(verifyShareParams(old), null, "rotating the Helius key retires the old fallback links");
    assert.deepEqual(verifyShareParams(fresh), MESSY);
  });

  it("uses a different key for the secret than for the Helius fallback", () => {
    process.env.XRAY_SHARE_SECRET = "same";
    const a = signShareSummary(MESSY);
    delete process.env.XRAY_SHARE_SECRET;
    process.env.HELIUS_API_KEY = "same";
    assert.notEqual(a, signShareSummary(MESSY));
  });
});

describe("og image", () => {
  it("renders a signed card as a 1200×630 PNG with an immutable cache", async () => {
    const res = await renderXrayOg(MESSY);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.equal(res.headers.get("cache-control"), OG_CACHE_SIGNED);
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual(pngSize(bytes), { width: 1200, height: 630 });
    assert.ok(bytes.length > 20_000);
  });

  it("route: verified params → grade card; forged → branded fallback with a short cache", async () => {
    const q = shareQuery(signedShareParams(MESSY)!);
    const good = await handleXrayOg(new Request(`https://example.test/api/xray/og?${q}`));
    assert.equal(good.status, 200);
    assert.equal(good.headers.get("content-type"), "image/png");
    assert.equal(good.headers.get("cache-control"), OG_CACHE_SIGNED);
    const goodBytes = new Uint8Array(await good.arrayBuffer());
    assert.deepEqual(pngSize(goodBytes), { width: 1200, height: 630 });

    const forged = await handleXrayOg(new Request(`https://example.test/api/xray/og?${q.replace("sc=47", "sc=48")}`));
    assert.equal(forged.status, 200);
    assert.equal(forged.headers.get("content-type"), "image/png");
    assert.equal(forged.headers.get("cache-control"), OG_CACHE_FALLBACK);
    const forgedBytes = new Uint8Array(await forged.arrayBuffer());
    assert.deepEqual(pngSize(forgedBytes), { width: 1200, height: 630 });
    assert.notDeepEqual(forgedBytes, goodBytes);

    const bare = await handleXrayOg(new Request("https://example.test/api/xray/og"));
    assert.equal(bare.headers.get("cache-control"), OG_CACHE_FALLBACK);
  });
});

describe("crawler head", () => {
  it("verified signed links carry no canonical; bare page keeps its own", () => {
    assert.deepEqual(xrayCanonicalLinks(true), []);
    assert.deepEqual(xrayCanonicalLinks(false), [{ rel: "canonical", href: "https://app.solportalwallet.com/xray" }]);
    const route = readFileSync(new URL("../../routes/xray.tsx", import.meta.url), "utf8");
    assert.match(route, /links: xrayCanonicalLinks\(Boolean\(loaderData\)\)/);
    assert.match(route, /property: "og:url", content: url/);
    assert.ok(!/noindex/.test(route), "no blind noindex before unfurler behaviour is proved");
    assert.equal(SHARE_CARD_VERSION, "4");
  });
  it("bare page points at the static dragon card, byte-identical to the og fallback", async () => {
    assert.equal(XRAY_PAGE_OG_PATH, "/og/xray.png?v=4");
    const route = readFileSync(new URL("../../routes/xray.tsx", import.meta.url), "utf8");
    assert.match(route, /const OG_IMAGE = `\$\{SITE\}\$\{XRAY_PAGE_OG_PATH\}`/);
    // The bare link has no wallet: the static image must be the "?" dragon, never a stale grade medal.
    // Byte equality also fails CI if the PNG is missing, stale or regenerated from different art.
    const onDisk = readFileSync(new URL("../../../public/og/xray.png", import.meta.url));
    assert.deepEqual(pngSize(new Uint8Array(onDisk)), { width: 1200, height: 630 });
    assert.equal(Buffer.compare(onDisk, Buffer.from(await renderCardPng(fallbackCardElement()))), 0);
  });
});
