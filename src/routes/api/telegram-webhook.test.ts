import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleTelegramWebhook, webhookSecret, replyFor, WEBHOOK_URL, MINI_APP_URL } from "./telegram-webhook.ts";

const TOKEN = "123456:TEST-token";
const update = (text: string, type = "private") => ({ update_id: 1, message: { message_id: 1, chat: { id: 42, type }, text } });
const req = (body: unknown, secret?: string, qs = "") =>
  new Request(`${WEBHOOK_URL}${qs}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}) },
    body: JSON.stringify(body),
  });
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
  });

  it("ignores groups and unknown text", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    await handleTelegramWebhook(req(update("/start", "group"), webhookSecret(TOKEN)), { fetch: f });
    await handleTelegramWebhook(req(update("hello"), webhookSecret(TOKEN)), { fetch: f });
    assert.equal(calls.length, 0);
  });

  it("setup registers only this URL with the derived secret", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const { calls, f } = recorder();
    const res = await handleTelegramWebhook(req({}, undefined, "?setup=1"), { fetch: f, now: 1 });
    assert.equal(res.status, 200);
    const hook = calls.find((c) => c.url.endsWith("/setWebhook"))!;
    assert.equal(hook.body.url, WEBHOOK_URL);
    assert.equal(hook.body.secret_token, webhookSecret(TOKEN));
    assert.match(hook.body.secret_token, /^[A-Za-z0-9_-]{1,256}$/);
    assert.ok(!JSON.stringify(await res.json()).includes(TOKEN));
  });

  it("parses commands with bot suffix and args", () => {
    assert.ok(replyFor("/start@SolPortalWalletbot ref123")?.button);
    assert.equal(replyFor("gm"), null);
  });
});
