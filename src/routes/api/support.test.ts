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

describe("/api/support secret filter (shared detector)", () => {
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

  const SECRET_SHAPES = [
    `my key is ${"ab".repeat(32)}`,
    `token 123456789:${"A".repeat(35)}`,
    `claim https://app.solportalwallet.com/claim#c1m${"B".repeat(44)}`,
    `api_key=${"z9".repeat(12)}`,
  ];

  it("attack: a secret shape in any typed field is refused whole, nothing forwarded or echoed", async () => {
    let n = 10;
    for (const shape of SECRET_SHAPES) {
      for (const field of ["question", "contact", "topic", "transcript"] as const) {
        const body: Record<string, unknown> = { question: "Help with my wallet please" };
        body[field] = field === "question" ? `Help please ${shape}` : shape;
        const res = await post(body, `203.0.113.${n++}`);
        assert.equal(res.status, 400, `${field}: ${shape.slice(0, 20)}`);
        const text = await res.text();
        assert.ok(!text.includes(shape.slice(-24)), "response must not echo the secret");
      }
    }
    assert.equal(sent.length, 0);
  });

  it("normal: ordinary question + email contact goes through", async () => {
    const res = await post({ question: "My swap is stuck, please help", contact: "me@example.test" }, "203.0.113.60");
    assert.equal(res.status, 200);
    assert.equal(sent.length, 1);
  });

  it("wallet: exact public address is kept; secret-shaped wallet is dropped to unknown, message still sends", async () => {
    const addr = "So11111111111111111111111111111111111111112";
    const ok = await post({ question: "Help with my wallet please", wallet: addr }, "203.0.113.61");
    assert.equal(ok.status, 200);
    assert.ok(sent[0]!.includes(addr));
    const shape = "ab".repeat(32);
    const dropped = await post({ question: "Help with my wallet please", wallet: shape }, "203.0.113.62");
    assert.equal(dropped.status, 200);
    assert.ok(!sent[1]!.includes(shape));
    assert.match(sent[1]!, /Active wallet: unknown/);
  });
});

describe("/api/support wallet carveout bounds", () => {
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

  it("attack: raw TON form 0:<64 hex> in wallet is dropped, never forwarded", async () => {
    const raw = `0:${"cd".repeat(32)}`;
    const res = await post({ question: "Help with my wallet please", wallet: raw }, "203.0.113.70");
    assert.equal(res.status, 200);
    assert.ok(!sent[0]!.includes(raw));
    assert.match(sent[0]!, /Active wallet: unknown/);
  });

  it("normal: friendly 48-char TON wallet address is kept", async () => {
    const ton = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
    const res = await post({ question: "Help with my wallet please", wallet: ton }, "203.0.113.71");
    assert.equal(res.status, 200);
    assert.ok(sent[0]!.includes(ton));
  });
});
