// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore } from "@/lib/rate-store";
import { cannedAnswer, handleTelegramSupportWebhook, likelyScam, supportWebhookSecret, SUPPORT_WEBHOOK_URL } from "./telegram-support-webhook.ts";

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
    assert.match(cannedAnswer("what are caps?")!, /25 GRAM cap per Market trade/);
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
  it("rate limit stops a flood", async () => {
    const { calls, f } = recorder(); const d = deps(f);
    for (let i = 0; i < 15; i++) await handleTelegramSupportWebhook(req(upd("/help")), d);
    assert.equal(calls.length, 10);
  });
});
