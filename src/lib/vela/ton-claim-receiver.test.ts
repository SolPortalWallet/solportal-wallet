// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** GRAM claim receiver pure decisions: fragment, address, lifeboat, wording, OG. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EMPTY_SENTENCE,
  TON_CLAIM_OG_PATH,
  checkTonClaimReceiverAddress,
  classifyTonClaimFragment,
  classifyTonClaimReadError,
  formatAboutGram,
  looksSeedShaped,
  makeSingleFlight,
  parseLifeboatPaste,
  tonClaimAboutNano,
  tonClaimExplorerUrl,
  truncateTonAddress,
} from "./ton-claim-receiver.ts";
import { CLAIM_FRAGMENT_GUARD_JS, takeClaimFragment } from "./claim-scrub.ts";
import { encodeTonClaimFragment, tonClaimAddress } from "./ton-claim-link.ts";
import { tonFriendlyAddress } from "./ton-address-codec.ts";

const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const FRAG = encodeTonClaimFragment({ network: "testnet", seed: SEED });
const CLAIM_ADDR = tonClaimAddress(SEED, "testnet");
const RECIP_ID = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);
const RECIP_TESTNET = tonFriendlyAddress(RECIP_ID, { testOnly: true });
const RECIP_MAINNET = tonFriendlyAddress(RECIP_ID, { testOnly: false });
const SEED_PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";

describe("ton claim receiver fragment", () => {
  it("canonical t1t and t1m open their own gates, never converted", () => {
    const cls = classifyTonClaimFragment(FRAG);
    assert.equal(cls.kind, "testnet");
    if (cls.kind === "testnet") assert.deepEqual([...cls.seed], [...SEED]);
    const main = classifyTonClaimFragment(`t1m${FRAG.slice(3)}`);
    assert.equal(main.kind, "mainnet");
    if (main.kind === "mainnet") assert.deepEqual([...main.seed], [...SEED]);
    assert.equal(classifyTonClaimFragment("t1m").kind, "malformed");
  });

  it("malformed / non-canonical / bare are their own states", () => {
    assert.equal(classifyTonClaimFragment(null).kind, "none");
    assert.equal(classifyTonClaimFragment("").kind, "none");
    assert.equal(classifyTonClaimFragment("hello").kind, "malformed");
    assert.equal(classifyTonClaimFragment(FRAG.slice(0, -1)).kind, "malformed");
    assert.equal(classifyTonClaimFragment(`${FRAG}x`).kind, "malformed");
    // Non-canonical trailing bits: last char flipped to a value the seed cannot encode.
    const tail = FRAG.at(-1)!;
    const flipped = FRAG.slice(0, -1) + (tail === "B" ? "C" : "B");
    assert.equal(classifyTonClaimFragment(flipped).kind, "malformed");
    assert.equal(classifyTonClaimFragment(`c1m${"1".repeat(40)}`).kind, "malformed");
  });

  it("about amount is balance minus reserve, truncated, never above balance", () => {
    assert.equal(tonClaimAboutNano(150_000_000n), 100_000_000n); // 0.1 + 0.05 reserve
    assert.equal(formatAboutGram(150_000_000n), "0.1");
    assert.equal(formatAboutGram(1_050_000_000n), "1");
    assert.equal(tonClaimAboutNano(50_000_000n), 0n);
    assert.equal(tonClaimAboutNano(10_000_000n), 0n);
    const dusty = 50_000_000n + 123_456_789n;
    assert.ok(tonClaimAboutNano(dusty) <= dusty - 50_000_000n);
    assert.equal(formatAboutGram(dusty), "0.1234");
  });
});

describe("ton claim receiver address", () => {
  it("testnet friendly form accepted and normalized", () => {
    const ok = checkTonClaimReceiverAddress(RECIP_TESTNET, CLAIM_ADDR);
    assert.deepEqual(ok, { ok: true, address: RECIP_TESTNET });
    const bounceable = tonFriendlyAddress(RECIP_ID, { testOnly: true, bounceable: true });
    assert.deepEqual(checkTonClaimReceiverAddress(bounceable, CLAIM_ADDR), { ok: true, address: RECIP_TESTNET });
  });

  it("mainnet-form, raw, self and seed-shaped refused, never auto-converted", () => {
    const main = checkTonClaimReceiverAddress(RECIP_MAINNET, CLAIM_ADDR);
    assert.equal(main.ok, false);
    if (!main.ok) assert.match(main.error, /mainnet TON address.*won't be converted/);
    const raw = checkTonClaimReceiverAddress(`0:${"ab".repeat(32)}`, CLAIM_ADDR);
    assert.equal(raw.ok, false);
    if (!raw.ok) assert.match(raw.error, /raw form/);
    const self = checkTonClaimReceiverAddress(CLAIM_ADDR, CLAIM_ADDR);
    assert.equal(self.ok, false);
    if (!self.ok) assert.match(self.error, /own address/);
    const seed = checkTonClaimReceiverAddress(SEED_PHRASE, CLAIM_ADDR);
    assert.equal(seed.ok, false);
    if (!seed.ok) assert.match(seed.error, /seed phrase/);
    assert.equal(checkTonClaimReceiverAddress("", CLAIM_ADDR).ok, false);
    assert.equal(checkTonClaimReceiverAddress("0Qshort", CLAIM_ADDR).ok, false);
  });

  it("truncation never renders the full address", () => {
    const t = truncateTonAddress(RECIP_TESTNET);
    assert.ok(t.length < RECIP_TESTNET.length);
    assert.ok(!t.includes(RECIP_TESTNET.slice(6, -4)));
  });
});

describe("ton claim receiver lifeboat", () => {
  it("whole DM link and bare fragment open; seed-shaped refused", () => {
    const url = parseLifeboatPaste(`https://app.solportalwallet.com/claim-ton#${FRAG}`);
    assert.equal(url.ok, true);
    assert.equal(parseLifeboatPaste(FRAG).ok, true);
    const seed = parseLifeboatPaste(SEED_PHRASE);
    assert.equal(seed.ok, false);
    if (!seed.ok) assert.match(seed.error, /seed phrase.*cleared/);
    assert.equal(looksSeedShaped(SEED_PHRASE), true);
    assert.equal(looksSeedShaped("ab".repeat(32)), true);
    assert.equal(looksSeedShaped(FRAG), false);
    assert.equal(looksSeedShaped(RECIP_TESTNET), false);
  });

  it("foreign hosts and junk refused plainly; mainnet lifeboat opens as mainnet", () => {
    assert.equal(parseLifeboatPaste(`https://evil.example/claim-ton#${FRAG}`).ok, false);
    assert.equal(parseLifeboatPaste(`http://app.solportalwallet.com/claim-ton#${FRAG}`).ok, false);
    const main = parseLifeboatPaste(`https://app.solportalwallet.com/claim-ton#t1m${FRAG.slice(3)}`);
    assert.equal(main.ok, true);
    if (main.ok) assert.equal(main.network, "mainnet");
    assert.equal(parseLifeboatPaste("not a link").ok, false);
    assert.equal(parseLifeboatPaste("https://app.solportalwallet.com/claim-ton").ok, false);
  });
});

describe("ton claim receiver wording + explorer + double-tap", () => {
  it("429 / failed read is NOT CHECKED, never empty or invalid", () => {
    const limited = classifyTonClaimReadError(new Error("Too many TON requests. Wait a minute."));
    assert.equal(limited.stamp, "NOT CHECKED");
    assert.match(limited.sentence, /not checked.*doesn't mean it's empty or invalid/);
    const failed = classifyTonClaimReadError(new Error("Couldn't read the testnet claim account. Try again."));
    assert.equal(failed.stamp, "NOT CHECKED");
    assert.match(failed.sentence, /not checked/);
    assert.match(EMPTY_SENTENCE, /already been claimed, or the sender took it back — can't tell/);
    assert.ok(!/not checked/i.test(EMPTY_SENTENCE));
  });

  it("explorer link only for a proved 64-hex hash on the testnet host", () => {
    assert.equal(tonClaimExplorerUrl("ab".repeat(32)), `https://testnet.tonviewer.com/transaction/${"ab".repeat(32)}`);
    assert.equal(tonClaimExplorerUrl("AB".repeat(32)), null);
    assert.equal(tonClaimExplorerUrl("../../etc"), null);
    assert.equal(tonClaimExplorerUrl(null), null);
    assert.equal(tonClaimExplorerUrl("ab".repeat(31)), null);
  });

  it("double-tap joins one sweep", async () => {
    let calls = 0;
    const once = makeSingleFlight(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return calls;
    });
    const [a, b] = await Promise.all([once(), once()]);
    assert.equal(calls, 1);
    assert.equal(a, b);
    await once();
    assert.equal(calls, 2);
  });
});

describe("claim fragment guard", () => {
  function runGuard(pathname: string, hash: string) {
    const w: Record<string, unknown> = {};
    const replaced: string[] = [];
    const windowStub = {
      location: { pathname, search: "", hash },
      va: undefined as unknown,
    };
    const historyStub = { state: null, replaceState: (_s: unknown, _t: string, u: string) => replaced.push(u) };
    const fn = new Function("window", "history", CLAIM_FRAGMENT_GUARD_JS);
    fn(windowStub, historyStub);
    Object.assign(w, windowStub);
    return { w: windowStub as Record<string, unknown>, replaced };
  }

  it("scrubs /claim and /claim-ton before anything else, leaves lookalikes alone", () => {
    for (const path of ["/claim", "/claim/", "/claim-ton", "/claim-ton/"]) {
      const { w, replaced } = runGuard(path, `#${FRAG}`);
      assert.equal(w.__spClaim, FRAG, path);
      assert.deepEqual(replaced, [path], path);
    }
    for (const path of ["/claim-tonx", "/claimx", "/x/claim-ton", "/claim-links", "/"]) {
      const { w, replaced } = runGuard(path, `#${FRAG}`);
      assert.equal(w.__spClaim, undefined, path);
      assert.deepEqual(replaced, [], path);
    }
    // Telegram launch params are not a claim secret.
    const tg = runGuard("/claim-ton", "#tgWebAppData=abc");
    assert.equal(tg.w.__spClaim, undefined);
    assert.deepEqual(tg.replaced, []);
  });

  it("takeClaimFragment reads once and scrubs the address bar", () => {
    const replaced: string[] = [];
    const w = {
      __spClaim: FRAG,
      location: { pathname: "/claim-ton", search: "", hash: `#${FRAG}` },
      history: { state: null, replaceState: (_s: unknown, _t: string, u: string) => replaced.push(u) },
    };
    assert.equal(takeClaimFragment(w as never), FRAG);
    assert.equal((w as Record<string, unknown>).__spClaim, undefined);
    assert.deepEqual(replaced, ["/claim-ton"]);
  });
});

describe("ton claim OG banner", () => {
  const route = readFileSync(new URL("../../routes/claim-ton.tsx", import.meta.url), "utf8");
  const ogRoute = readFileSync(new URL("../../routes/api/claim-ton_.og.ts", import.meta.url), "utf8");
  const og = readFileSync(new URL("./ton-claim-og.server.ts", import.meta.url), "utf8");

  it("route head carries the generic GRAM card, noindex, no-referrer, share-card marker", () => {
    assert.equal(TON_CLAIM_OG_PATH, "/api/claim-ton/og?v=2");
    assert.match(route, /og:image/);
    assert.match(route, /TON_CLAIM_OG_PATH/);
    assert.match(route, /noindex/);
    assert.match(route, /no-referrer/);
    assert.match(route, /"share-card", content: "route"/);
    assert.match(route, /Anyone with the link can claim it, so private DM only/);
    assert.match(route, /Real GRAM, beta cap 10 GRAM per link/);
    assert.ok(!/Seal SOL|0\.5 SOL/.test(route), "GRAM link never wears SOL wording");
  });

  it("og handler takes no input and the card stamps beta truth", () => {
    assert.ok(!/searchParams|request\.url|headers/.test(ogRoute.replace(/\/\*[\s\S]*?\*\//g, "")), "the request is never read");
    assert.match(og, /export function tonClaimCardElement\(\): OgElement/);
    assert.match(og, /Seal GRAM/);
    assert.match(og, /REAL GRAM · BETA · 10 MAX/);
    assert.ok(!/TESTNET/.test(og));
    assert.ok(!/Seal SOL/.test(og));
  });
});
