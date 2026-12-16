// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore } from "@/lib/rate-store";
import { cannedAnswer, handleTelegramSupportWebhook, likelyScam, looksLikeSecret, supportWebhookSecret, SUPPORT_WEBHOOK_URL } from "./telegram-support-webhook.ts";

const TOKEN = "123456:TEST-support";
const ENV = { TELEGRAM_SUPPORT_BOT_TOKEN: TOKEN, TELEGRAM_SUPPORT_OWNER_ID: "99", TELEGRAM_SUPPORT_GROUP_ID: "-1001", TELEGRAM_SUPPORT_BOT_USERNAME: "SolPortalSupportBot", CRON_SECRET: "test-admin" };
let nextId = 1;
const upd = (text: string, type = "private", chat = 42, extra: any = {}) => ({ update_id: nextId++, message: { chat: { id: chat, type }, from: { id: 7, username: "asker" }, text, ...extra } });
const req = (body: unknown, secret = supportWebhookSecret(TOKEN), qs = "", admin?: string) => new Request(`${SUPPORT_WEBHOOK_URL}${qs}`, {
  method: "POST", headers: { "content-type": "application/json", ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}), ...(admin ? { authorization: `Bearer ${admin}` } : {}) },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const recorder = (ok = true) => {
  const calls: { url: string; body: any }[] = [];
  const f = (async (u: string, init: RequestInit) => { calls.push({ url: String(u), body: JSON.parse(String(init.body)) }); return new Response(JSON.stringify({ ok }), { status: ok ? 200 : 500 }); }) as unknown as typeof fetch;
  return { calls, f };
};
const deps = (f: typeof fetch, env: any = ENV) => ({ fetch: f, env, now: 1_000_000, rateStore: new MemoryRateStore() });

describe("support bot", () => {
  it("disabled without token and owner", async () => {
    const { calls, f } = recorder();
    assert.equal((await handleTelegramSupportWebhook(req(upd("/help")), deps(f, {}))).status, 503);
    assert.equal((await handleTelegramSupportWebhook(req(upd("/help")), deps(f, { TELEGRAM_SUPPORT_BOT_TOKEN: TOKEN }))).status, 503);
    assert.equal(calls.length, 0);
  });
  it("secret, other group, bots, malformed and unaddressed group stay silent", async () => {
    const { calls, f } = recorder(); const d = deps(f);
    assert.equal((await handleTelegramSupportWebhook(req(upd("/help"), "wrong"), d)).status, 401);
    await handleTelegramSupportWebhook(req(upd("/help", "supergroup", -2)), d);
    await handleTelegramSupportWebhook(req({ update_id: 900, message: { chat: { id: 42, type: "private" }, from: { id: 8, is_bot: true }, text: "/help" } }), d);
    await handleTelegramSupportWebhook(req("{"), d);
    await handleTelegramSupportWebhook(req(upd("is it audited?", "supergroup", -1001)), d);
    assert.equal(calls.length, 0);
  });
  it("canned claims are exact and advice is refused", () => {
    assert.match(cannedAnswer("is SolPortal audited?")!, /not independently audited/);
    assert.match(cannedAnswer("what are caps?")!, /sells up to 25 GRAM estimated receive/);
    assert.doesNotMatch(cannedAnswer("caps")!, /25 GRAM Market cap/);
    assert.match(cannedAnswer("should I buy?")!, /can't give financial advice/);
    assert.match(cannedAnswer("fees")!, /typically 0\.85%/);
  });
  it("mentioned group question answers; unknown alerts owner once via dedupe", async () => {
    const { calls, f } = recorder(); const d = deps(f);
    await handleTelegramSupportWebhook(req(upd("@SolPortalSupportBot is it audited?", "supergroup", -1001)), d);
    assert.equal(calls.length, 1); assert.equal(calls[0].body.chat_id, -1001);
    const u = upd("can it do a thing nobody listed?");
    await handleTelegramSupportWebhook(req(u), d);
    await handleTelegramSupportWebhook(req(u), d);
    assert.equal(calls.filter(c => c.body.chat_id === 99).length, 1);
    assert.match(calls.at(-1)!.body.text, /flagged it for Joe/);
  });
  it("phrase is warned, never forwarded; scam flagged not banned", async () => {
    const { calls, f } = recorder(); const d = deps(f);
    const phrase = "abandon ability able about above absent absorb abstract absurd abuse access accident";
    await handleTelegramSupportWebhook(req(upd(phrase)), d);
    assert.equal(calls.length, 1); assert.doesNotMatch(calls[0].body.text, /abandon/);
    assert.equal(likelyScam("connect your wallet https://evil.example"), true);
    await handleTelegramSupportWebhook(req(upd("connect your wallet https://evil.example", "supergroup", -1001)), d);
    assert.ok(calls.some(c => c.body.chat_id === 99 && /not banned/.test(c.body.text)));
    assert.ok(!calls.some(c => /banChatMember|deleteMessage/.test(c.url)));
  });
  it("listing alerts Joe, alert failure is honest, setup is admin-only", async () => {
    const a = recorder(); await handleTelegramSupportWebhook(req(upd("list my coin")), deps(a.f));
    assert.equal(a.calls[0].body.chat_id, 99); assert.match(a.calls[1].body.text, /No buyers, volume or price/);
    const b = recorder(false); await handleTelegramSupportWebhook(req(upd("unknown thing?")), deps(b.f));
    assert.match(b.calls.at(-1)!.body.text, /couldn't flag/);
    const c = recorder();
    assert.equal((await handleTelegramSupportWebhook(req({}, "", "?setup=1"), deps(c.f))).status, 401);
    assert.equal((await handleTelegramSupportWebhook(req({}, "", "?setup=1", "test-admin"), deps(c.f))).status, 200);
    assert.deepEqual(c.calls[0].body.allowed_updates, ["message"]);
    assert.ok(!JSON.stringify(c.calls[0].body).includes(TOKEN));
  });
  it("key-shaped secrets are refused before any alert, labelled or not", async () => {
    const hex = "a1".repeat(32), b58 = "z".repeat(88), b64 = "Ab3+".repeat(10) + "Ab3=";
    const shapes = [hex, `0x${hex}`, b58, b64, "A".repeat(43),
      hex.match(/.{8}/g)!.join(" "), `[${Array.from({ length: 64 }, (_, i) => i).join(",")}]`,
      `private key: ${"x9".repeat(8)}`, `https://evil.example/${hex}`,
      `${"1".repeat(8)}:${"A".repeat(35)}`, "5" + "z".repeat(50)];
    for (const s of shapes) assert.equal(looksLikeSecret(s), true, s.slice(0, 24));
    // A CRC-valid TON contract and ordinary questions still pass; an
    // arbitrary EQ-shaped string does not get the exception.
    const ton = "EQATcUc69sGSCCMSadsVUKdGwM1BMKS-HKCWGPk60xZGgwsK";
    assert.equal(looksLikeSecret(`list ${ton}`), false);
    assert.equal(looksLikeSecret(`{"contract":"${ton}"}`), false);
    assert.equal(looksLikeSecret(`https://tonscan.org/jetton/${ton}`), false);
    assert.equal(looksLikeSecret(`list EQ${"A".repeat(46)}`), true);
    assert.equal(looksLikeSecret(`list ${ton.slice(0, 20)}A${ton.slice(21)}`), true); // CRC broken
    assert.equal(looksLikeSecret("is my private key safe here?"), false);
    assert.equal(looksLikeSecret("see https://app.solportalwallet.com/token-check"), false);
    assert.equal(looksLikeSecret("see https://github.com/SolPortalWallet/solportal-wallet/pull/294"), false);
    assert.equal(looksLikeSecret("I sent 25 GRAM on 2026-12-14, where is it?"), false);
    for (const s of [hex, b58, `list my coin ${b64}`, `connect your wallet ${hex}`]) {
      const { calls, f } = recorder();
      await handleTelegramSupportWebhook(req(upd(s)), deps(f));
      assert.equal(calls.filter(c => c.body.chat_id === 99).length, 0);
      assert.ok(!JSON.stringify(calls).includes(hex.slice(0, 32)));
      assert.match(calls[0].body.text, /not stored or forwarded/);
    }
  });
  it("punctuation cannot hide a secret: every bypass sends zero owner alerts", async () => {
    const hex = "a1".repeat(32), b58 = "z".repeat(88), b64 = "Ab3+".repeat(10) + "Ab3=";
    const groups = hex.match(/.{8}/g)!;
    const bypasses = [
      `key:${hex}`, `privatekey=${hex}`, `{"privateKey":"${hex}"}`, `{"k":"0x${hex}"}`,
      ...[".", ",", "_", "|", "/", ";", "+", ":", "-", " "].map((s) => groups.join(s)),
      `https://${hex}.example.com`, `https://evil.example/x/${hex}`, `https://evil.example/?k=${hex}`,
      `https://${b58}.example.com`, `(${b58})`, `{"v":"${b64}"}`, `key=${b64}`,
      `["5${"z".repeat(50)}"]`, `https://evil.example/${"1".repeat(8)}:${"A".repeat(35)}`,
      `{"k":[${Array.from({ length: 64 }, (_, i) => i).join(",")}]}`,
      `x=-----BEGIN PRIVATE KEY-----`, "password=abcdefgh", `{"password":"abcdefgh"}`,
      `list EQ${"A".repeat(46)}`, `list my coin, also key:${hex}`,
    ];
    for (const s of bypasses) {
      assert.equal(looksLikeSecret(s), true, s.slice(0, 32));
      const { calls, f } = recorder();
      await handleTelegramSupportWebhook(req(upd(s)), deps(f));
      assert.equal(calls.filter(c => c.body.chat_id === 99).length, 0, s.slice(0, 32));
      assert.ok(!JSON.stringify(calls).includes(hex.slice(0, 32)));
      assert.match(calls[0].body.text, /not stored or forwarded/);
    }
    // A valid listing contract still reaches Joe.
    const { calls, f } = recorder();
    await handleTelegramSupportWebhook(req(upd("list my coin EQATcUc69sGSCCMSadsVUKdGwM1BMKS-HKCWGPk60xZGgwsK")), deps(f));
    assert.equal(calls.filter(c => c.body.chat_id === 99).length, 1);
  });
  it("global alert cap stops many-account floods", async () => {
    const { calls, f } = recorder(); const d = deps(f);
    for (let i = 0; i < 35; i++)
      await handleTelegramSupportWebhook(req({ update_id: 5000 + i, message: { chat: { id: 1000 + i, type: "private" }, from: { id: 1000 + i }, text: "unknown thing?" } }), d);
    assert.equal(calls.filter(c => c.body.chat_id === 99).length, 30);
  });
  it("rate limit stops a flood", async () => {
    const { calls, f } = recorder(); const d = deps(f);
    for (let i = 0; i < 15; i++) await handleTelegramSupportWebhook(req(upd("/help")), d);
    assert.equal(calls.length, 10);
  });
});
