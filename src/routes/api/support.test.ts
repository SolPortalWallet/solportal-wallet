// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Audit M8: no recovery phrase reaches the support inbox, from any field, in any formatting. */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { handleSupport } from "./support.ts";

// A made-up 12-word phrase from the public BIP39 list (test data, not a wallet).
const PHRASE = wordlist.slice(100, 112);
const sent: string[] = [];
const realFetch = globalThis.fetch;
const post = (body: Record<string, unknown>, ip = "203.0.113.9") =>
  handleSupport(new Request("https://app.solportalwallet.com/api/support", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) }));

describe("/api/support recovery-phrase filter (M8)", () => {
  beforeEach(() => {
    sent.length = 0;
    process.env.SUPPORT_EMAIL = "inbox@example.test";
    delete process.env.RESEND_API_KEY;
    globalThis.fetch = (async (_u: string, init: RequestInit) => {
      sent.push(String(init.body));
      return new Response('{"success":true}');
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("attack: a phrase in the transcript is redacted before forwarding", async () => {
    const res = await post({ question: "My swap is stuck, please help", transcript: `User: here you go ${PHRASE.join(" ")} thanks` }, "203.0.113.1");
    assert.equal(res.status, 200);
    assert.equal(sent.length, 1);
    assert.ok(!sent[0]!.includes(PHRASE.join(" ")));
    assert.match(sent[0]!, /recovery phrase removed/);
    assert.match(sent[0]!, /here you go/);
  });

  it("attack: mixed case, numbering and punctuation inside the question are refused", async () => {
    const mangled = PHRASE.map((w, i) => `${i + 1}. ${i % 2 ? w.toUpperCase() : w},`).join("\n");
    const res = await post({ question: `Is this ok? ${mangled}` }, "203.0.113.2");
    assert.equal(res.status, 400);
    assert.equal(sent.length, 0);
  });

  it("attack: a phrase in contact / topic is redacted; control characters can't split words to slip past", async () => {
    const split = PHRASE.map((w) => `${w.slice(0, 2)}\u0001${w.slice(2)}`).join(" ");
    const res = await post({ question: "Help with my wallet please", contact: PHRASE.join(","), topic: "x", transcript: split }, "203.0.113.3");
    assert.equal(res.status, 200);
    const out = sent[0]!;
    assert.ok(!out.includes(PHRASE.join(",")));
    assert.ok(!out.includes(PHRASE.join(" ")));
    assert.equal((out.match(/recovery phrase removed/g) ?? []).length, 2);
  });

  it("normal: an ordinary question and transcript go through untouched", async () => {
    const res = await post({ question: "How do I back up my recovery phrase safely?", transcript: "User: swap failed\nBot: Did that answer your question?", contact: "me@example.test" }, "203.0.113.4");
    assert.equal(res.status, 200);
    assert.match(sent[0]!, /swap failed/);
    assert.doesNotMatch(sent[0]!, /removed/);
  });
});
