// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isUrgent, looksLikePhrase, matchSupport } from "@/lib/vela/support-kb";

describe("support bot", () => {
  it("matches fee questions", () => {
    assert.equal(matchSupport("how much are the swap fees?")?.article.id, "fees");
  });
  it("matches staking", () => {
    assert.equal(matchSupport("how do I unstake my JitoSOL")?.article.id, "stake");
  });
  it("returns null for gibberish", () => {
    assert.equal(matchSupport("qwerty zxcv"), null);
  });
  it("flags urgent issues", () => {
    assert.ok(isUrgent("my wallet got hacked"));
    assert.ok(isUrgent("I lost all my SOL"));
    assert.ok(isUrgent("send button is broken"));
    assert.ok(!isUrgent("what are the fees"));
  });
  it("detects a pasted phrase", () => {
    assert.ok(looksLikePhrase("amber anchor apple arch armor atlas atom august basin beach birch blade"));
    assert.ok(!looksLikePhrase("how do I back up my recovery phrase safely please tell me the steps now ok"));
  });
});

describe("audit M8: recovery phrase detector", async () => {
  const { wordlist } = await import("@scure/bip39/wordlists/english.js");
  const { phraseRuns, redactPhrases } = await import("@/lib/vela/support-kb");
  const P = wordlist.slice(300, 324); // test words only
  it("finds a 12+ word run anywhere, any case or punctuation", () => {
    assert.ok(looksLikePhrase(`hi support, my words are ${P.slice(0, 12).join(" ")} is that bad?`));
    assert.ok(looksLikePhrase(P.slice(0, 12).map((w, i) => `${i + 1}) ${w.toUpperCase()};`).join("\n")));
    assert.ok(looksLikePhrase(P.join("-")));
    assert.equal(phraseRuns(`a ${P.slice(0, 12).join(" ")}`).length, 1);
  });
  it("11 words, or a run broken by a non-phrase word, is not a phrase", () => {
    assert.ok(!looksLikePhrase(P.slice(0, 11).join(" ")));
    assert.ok(!looksLikePhrase(`${P.slice(0, 6).join(" ")} solportal ${P.slice(6, 12).join(" ")}`));
  });
  it("redacts only the run", () => {
    const out = redactPhrases(`qqq: ${P.slice(0, 12).join(", ")} zzz`);
    assert.equal(out, "qqq: [recovery phrase removed] zzz");
    assert.equal(redactPhrases("nothing to see"), "nothing to see");
  });
});
