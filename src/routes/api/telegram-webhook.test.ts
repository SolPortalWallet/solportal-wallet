// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleTelegramWebhook, webhookSecret, replyFor, miniAppUrlFor, parseTip, tipPayload, WEBHOOK_URL, MINI_APP_URL, CHANNEL_URL } from "./telegram-webhook.ts";

const TOKEN = "123456:TEST-token";
let nextUpdateId = 1;
const update = (text: string, type = "private") => ({ update_id: nextUpdateId++, message: { message_id: 1, chat: { id: 42, type }, text } });
const req = (body: unknown, secret?: string, qs = "", admin?: string) =>
  new Request(`${WEBHOOK_URL}${qs}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}), ...(admin ? { authorization: `Bearer ${admin}` } : {}) },
    body: JSON.stringify(body),
  });
// Test-only admin secret for ?setup=1 (audit M7); passed via deps.env, never the real one.
const ADMIN = "test-cron-secret";
const ADMIN_ENV = { CRON_SECRET: ADMIN };
const recorder = () => {
  const calls: { url: string; body: any }[] = [];
  const f = (async (u: string, init: RequestInit) => {
    calls.push({ url: String(u), body: JSON.parse(String(init.body)) });
    return new Response('{"ok":true}');
  }) as unknown as typeof fetch;
  return { calls, f };
};

describe("/api/telegram-webhook", () => {
  it("503 when no token is configured", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    assert.equal((await handleTelegramWebhook(req(update("/start")))).status, 503);
  });

  it("rejects updates without the right secret header", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    assert.equal((await handleTelegramWebhook(req(update("/start")), { fetch: f })).status, 401);
    assert.equal((await handleTelegramWebhook(req(update("/start"), "wrong"), { fetch: f })).status, 401);
    assert.equal(calls.length, 0);
  });

  it("/start replies with an Open SolPortal web_app button", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    const res = await handleTelegramWebhook(req(update("/start"), webhookSecret(TOKEN)), { fetch: f });
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/sendMessage"));
    assert.equal(calls[0].body.chat_id, 42);
    assert.equal(calls[0].body.reply_markup.inline_keyboard[0][0].web_app.url, MINI_APP_URL);
    assert.equal(calls[0].body.reply_markup.inline_keyboard[1][0].url, CHANNEL_URL);
  });

  it("ignores groups and unknown text", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    await handleTelegramWebhook(req(update("/start", "group"), webhookSecret(TOKEN)), { fetch: f });
    await handleTelegramWebhook(req(update("hello"), webhookSecret(TOKEN)), { fetch: f });
    assert.equal(calls.length, 0);
  });

  it("M7 attack: ?setup=1 without the admin secret does nothing (no Telegram call, no rate-limit use)", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    assert.equal((await handleTelegramWebhook(req({}, undefined, "?setup=1"), { fetch: f, now: 5, env: ADMIN_ENV })).status, 401);
    assert.equal((await handleTelegramWebhook(req({}, undefined, "?setup=1", "wrong"), { fetch: f, now: 5, env: ADMIN_ENV })).status, 401);
    // The Telegram webhook secret is not the admin secret.
    assert.equal((await handleTelegramWebhook(req({}, webhookSecret(TOKEN), "?setup=1"), { fetch: f, now: 5, env: ADMIN_ENV })).status, 401);
    // No CRON_SECRET configured on the server: setup is off.
    assert.equal((await handleTelegramWebhook(req({}, undefined, "?setup=1", ADMIN), { fetch: f, now: 5, env: {} })).status, 503);
    assert.equal(calls.length, 0);
  });

  it("setup registers only this URL with the derived secret", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    const res = await handleTelegramWebhook(req({}, undefined, "?setup=1", ADMIN), { fetch: f, now: 1, env: ADMIN_ENV });
    assert.equal(res.status, 200);
    const hook = calls.find((c) => c.url.endsWith("/setWebhook"))!;
    assert.equal(hook.body.url, WEBHOOK_URL);
    assert.equal(hook.body.secret_token, webhookSecret(TOKEN));
    assert.match(hook.body.secret_token, /^[A-Za-z0-9_-]{1,256}$/);
    assert.ok(!JSON.stringify(await res.json()).includes(TOKEN));
  });

  it("/start <code> opens the Mini App with ?ref=<code>; bad codes are dropped", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    await handleTelegramWebhook(req(update("/start Partner_01"), webhookSecret(TOKEN)), { fetch: f });
    assert.equal(calls[0].body.reply_markup.inline_keyboard[0][0].web_app.url, `${MINI_APP_URL}/?ref=partner_01`);
    assert.equal(miniAppUrlFor("/start ref_abc"), `${MINI_APP_URL}/?ref=abc`);
    assert.equal(miniAppUrlFor("/start@SolPortalWalletbot xyz"), `${MINI_APP_URL}/?ref=xyz`);
    assert.equal(miniAppUrlFor("/start <script>"), MINI_APP_URL);
    assert.equal(miniAppUrlFor("/start"), MINI_APP_URL);
    assert.equal(miniAppUrlFor("/help abc"), MINI_APP_URL);
  });

  it("parses commands with bot suffix and args", () => {
    assert.ok(replyFor("/start@SolPortalWalletbot ref123")?.button);
    assert.equal(replyFor("gm"), null);
  });

  it("/support offers Stars tip buttons; /terms and /paysupport answer", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    await handleTelegramWebhook(req(update("/support"), webhookSecret(TOKEN)), { fetch: f });
    const row = calls[0].body.reply_markup.inline_keyboard[0];
    assert.deepEqual(row.map((b: any) => b.callback_data), ["tip:50", "tip:100", "tip:250"]);
    assert.match(replyFor("/terms")!.text, /terms\.html/);
    assert.match(replyFor("/paysupport")!.text, /solportalwallet/);
  });

  it("tip button sends an XTR invoice with empty provider token", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    const body = { update_id: nextUpdateId++, callback_query: { id: "cb1", data: "tip:100", message: { chat: { id: 42, type: "private" } } } };
    await handleTelegramWebhook(req(body, webhookSecret(TOKEN)), { fetch: f });
    const inv = calls.find((c) => c.url.endsWith("/sendInvoice"))!;
    assert.equal(inv.body.currency, "XTR");
    assert.equal(inv.body.provider_token, "");
    assert.deepEqual(inv.body.prices, [{ label: "Tip", amount: 100 }]);
    assert.ok(calls.some((c) => c.url.endsWith("/answerCallbackQuery")));
  });

  it("ignores forged tip amounts", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    const body = { update_id: nextUpdateId++, callback_query: { id: "cb2", data: "tip:1", message: { chat: { id: 42, type: "private" } } } };
    await handleTelegramWebhook(req(body, webhookSecret(TOKEN)), { fetch: f });
    assert.ok(!calls.some((c) => c.url.endsWith("/sendInvoice")));
  });

  it("pre-checkout approves only matching XTR tips", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    const pcq = (amount: number, payload: string, currency = "XTR") => ({ update_id: nextUpdateId++, pre_checkout_query: { id: "q", currency, total_amount: amount, invoice_payload: payload } });
    await handleTelegramWebhook(req(pcq(50, "tip:50"), webhookSecret(TOKEN)), { fetch: f });
    await handleTelegramWebhook(req(pcq(1, "tip:50"), webhookSecret(TOKEN)), { fetch: f });
    await handleTelegramWebhook(req(pcq(50, "tip:50", "USD"), webhookSecret(TOKEN)), { fetch: f });
    assert.deepEqual(calls.map((c) => c.body.ok), [true, false, false]);
  });

  it("thanks the user after a successful payment", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    const body = { update_id: nextUpdateId++, message: { message_id: 2, chat: { id: 42, type: "private" }, successful_payment: { currency: "XTR", total_amount: 50, invoice_payload: "tip:50" } } };
    await handleTelegramWebhook(req(body, webhookSecret(TOKEN)), { fetch: f });
    assert.match(calls[0].body.text, /Thank you/);
  });

  it("setup subscribes to payment updates", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    await handleTelegramWebhook(req({}, undefined, "?setup=1", ADMIN), { fetch: f, now: 999_999_999, env: ADMIN_ENV });
    const hook = calls.find((c) => c.url.endsWith("/setWebhook"))!;
    assert.deepEqual(hook.body.allowed_updates, ["message", "callback_query", "pre_checkout_query"]);
    assert.equal(parseTip(tipPayload(250)), 250);
    assert.equal(parseTip("tip:abc"), null);
  });
});

describe("/api/telegram-webhook anonymous daily count", () => {
  it("counts private messages without storing ids, and replies still go out", async () => {
    const { setBotStatsStore, MemoryBotStatsStore, utcDay } = await import("@/lib/telegram/bot-stats.server");
    const { setRateStore, MemoryRateStore } = await import("@/lib/rate-store");
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const store = new MemoryBotStatsStore();
    setBotStatsStore(store);
    setRateStore(new MemoryRateStore());
    try {
      const now = Date.UTC(2026, 11, 9, 9);
      const u = (text: string, from: number) => ({ update_id: nextUpdateId++, message: { message_id: 1, chat: { id: from, type: "private" }, from: { id: from }, text } });
      const { calls, f } = recorder();
      await handleTelegramWebhook(req(u("/start", 5550001), webhookSecret(TOKEN)), { fetch: f, now });
      await handleTelegramWebhook(req(u("/help", 5550001), webhookSecret(TOKEN)), { fetch: f, now });
      await handleTelegramWebhook(req(u("hi", 5550002), webhookSecret(TOKEN)), { fetch: f, now });
      await handleTelegramWebhook(req(update("/start", "group"), webhookSecret(TOKEN)), { fetch: f, now });
      assert.equal(calls.length, 2);
      assert.deepEqual(await store.get(utcDay(now)), { users: 2, messages: 3, starts: 1 });
      assert.ok(!JSON.stringify([...store.days.entries()]).includes("555000"));
    } finally {
      setBotStatsStore(null);
      setRateStore(null);
    }
  });

  it("a broken stats store never breaks the reply", async () => {
    const { setBotStatsStore } = await import("@/lib/telegram/bot-stats.server");
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    setBotStatsStore({ incr: async () => { throw new Error("down"); }, get: async () => { throw new Error("down"); } });
    try {
      const { calls, f } = recorder();
      const res = await handleTelegramWebhook(req(update("/start"), webhookSecret(TOKEN)), { fetch: f });
      assert.equal(res.status, 200);
      assert.equal(calls.length, 1);
    } finally {
      setBotStatsStore(null);
    }
  });
});
