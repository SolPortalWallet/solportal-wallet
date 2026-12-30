// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { refFromStartParam } from "@/lib/vela/xchain";
import { partnerRefFor, statsForRef } from "@/lib/vela/partner-stats.server";
import { NOT_A_PARTNER_TEXT, partnerMessage } from "@/lib/vela/partner-stats";
import { checkupTokenFromStart } from "@/lib/vela/checkup";
import { checkupNow, cronAuthorized, startCheckup, stopCheckup } from "@/lib/vela/checkup.server";
import { recordBotActivity } from "@/lib/telegram/bot-stats.server";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";

/**
 * Telegram bot webhook for @SolPortalWalletbot.
 *
 *  POST /api/telegram-webhook          Telegram update. Must carry X-Telegram-Bot-Api-Secret-Token.
 *                                      /start, /open, /help reply with an "Open SolPortal" Mini App button.
 *                                      "/start <code>" (t.me/SolPortalWalletbot?start=<code>) opens it with ?ref=<code>
 *                                      so a partner's SOL -> GRAM referrals are attributed.
 *                                      /partner shows the caller's own ref links and stats, only for Telegram user ids
 *                                      mapped in XCHAIN_PARTNERS; everyone else gets a short "not a partner" reply.
 *                                      "/start chk_<token>" (from the Wallet X-ray "Weekly Checkup" box) turns on a
 *                                      weekly read-only rescan of that public address; /checkup shows the latest
 *                                      report, /stop deletes the subscription and its data. See checkup.server.ts.
 *                                      /support offers an optional tip in Telegram Stars (XTR); /terms and
 *                                      /paysupport answer as Telegram's Stars checklist requires.
 *  POST /api/telegram-webhook?setup=1  Registers this URL with Telegram (setWebhook + setMyCommands).
 *                                      Admin only (audit M7): requires the header
 *                                        Authorization: Bearer <CRON_SECRET>
 *                                      (the same CRON_SECRET env var /api/cron/checkup uses; value lives in Vercel
 *                                      env only). Missing CRON_SECRET on the server -> 503; wrong/missing header -> 401,
 *                                      checked before anything else, so no one else can drop queued updates or use
 *                                      up the setup rate limit. Idempotent: only ever this same URL. 3 per 10 min.
 *
 * Usage stats: each private-chat message adds to an anonymous per-UTC-day count (unique users, messages,
 * /start). No ids, names, text or IPs are stored; see src/lib/telegram/bot-stats.server.ts. Admin read-out:
 * GET /api/telegram-stats with Authorization: Bearer <CRON_SECRET>. Counting is fail-open.
 *
 * The webhook secret is derived from TELEGRAM_BOT_TOKEN, so no extra env var is needed and rotating the
 * token rotates the secret (re-run setup after a rotation). The token is never logged or returned.
 */

export const MINI_APP_URL = "https://app.solportalwallet.com";
export const CHANNEL_URL = "https://t.me/SolPortalChannel";
export const WEBHOOK_URL = "https://app.solportalwallet.com/api/telegram-webhook";

export function webhookSecret(token: string): string {
  return createHmac("sha256", token).update("solportal-telegram-webhook-v1").digest("hex");
}

function sameSecret(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export const TERMS_URL = "https://app.solportalwallet.com/terms.html";
export const SUPPORT_CONTACT = "@solportalwallet or solportalwallet@gmail.com";
/** Optional tip sizes in Telegram Stars. A tip unlocks nothing: the wallet stays free. */
export const TIP_AMOUNTS = [50, 100, 250] as const;
const TIP_PREFIX = "tip:";

export function tipPayload(amount: number): string {
  return `${TIP_PREFIX}${amount}`;
}

/** Returns the Stars amount for a valid tip payload, else null. */
export function parseTip(payload: unknown): number | null {
  if (typeof payload !== "string" || !payload.startsWith(TIP_PREFIX)) return null;
  const n = Number(payload.slice(TIP_PREFIX.length));
  return (TIP_AMOUNTS as readonly number[]).includes(n) ? n : null;
}

type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string> };

const START_TEXT =
  "Welcome to SolPortal.\n\nYour Solana wallet, right inside Telegram. Check balances, swap, and reclaim rent without leaving the chat.\n\nTap below to open it.";

type Reply = { text: string; button: boolean; tips?: boolean };

const SUPPORT_TEXT =
  "SolPortal is free to use. If you'd like to support development, you can leave an optional tip in Telegram Stars. A tip unlocks nothing extra and is not an investment.\n\n" +
  `By tipping you agree to our terms: ${TERMS_URL}`;
const TERMS_TEXT = `SolPortal terms of service: ${TERMS_URL}\n\nTips are optional, voluntary and unlock no features.`;
const PAYSUPPORT_TEXT =
  `For help with a Stars tip, message ${SUPPORT_CONTACT} with the date and amount. We reply as soon as we can and refund tips sent by mistake. ` +
  "Telegram support and @BotSupport can't help with payments made to this bot.";

/** Mini App URL for the Open button: carries a partner ref from "/start <code>" when the code is valid. */
export function miniAppUrlFor(text: string): string {
  const [cmd, payload] = text.trim().split(/\s+/);
  if (cmd?.split("@")[0]?.toLowerCase() !== "/start") return MINI_APP_URL;
  const ref = refFromStartParam(payload);
  return ref ? `${MINI_APP_URL}/?ref=${encodeURIComponent(ref)}` : MINI_APP_URL;
}

export function replyFor(text: string): Reply | null {
  const cmd = text.trim().split(/\s+/)[0]?.split("@")[0]?.toLowerCase();
  if (cmd === "/start" || cmd === "/open") return { text: START_TEXT, button: true };
  if (cmd === "/support" || cmd === "/tip") return { text: SUPPORT_TEXT, button: false, tips: true };
  if (cmd === "/terms") return { text: TERMS_TEXT, button: false };
  if (cmd === "/paysupport") return { text: PAYSUPPORT_TEXT, button: false };
  if (cmd === "/help") return { text: "Tap Open SolPortal to launch the wallet. SolPortal will never DM you first or ask for your recovery phrase.", button: true };
  return null;
}

/** /partner reply: the caller's own stats when their Telegram id is a mapped partner, else a short refusal. */
export async function partnerReply(fromId: number | undefined, now = Date.now()): Promise<string> {
  if (typeof fromId !== "number") return NOT_A_PARTNER_TEXT;
  const ref = partnerRefFor(fromId);
  if (!ref) return NOT_A_PARTNER_TEXT;
  const rate = await getRateStore().consume(now, [{ key: `tgpartner:${fromId}`, limit: 10, windowMs: 60_000 }]);
  if (!rate.ok) return "Too many requests. Try again in a minute.";
  try {
    return partnerMessage(await statsForRef(ref, now));
  } catch {
    return "Partner stats are unavailable right now. Try again shortly.";
  }
}

async function tg(token: string, method: string, body: unknown, f: typeof fetch): Promise<Response> {
  return f(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });
}

export async function handleTelegramWebhook(request: Request, deps: Deps = {}): Promise<Response> {
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now();
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return Response.json({ ok: false, error: "telegram not configured" }, { status: 503 });

  const url = new URL(request.url);
  if (url.searchParams.get("setup") === "1") {
    // Audit M7: admin secret first, before the rate limit or any Telegram call.
    const auth = cronAuthorized(request, deps.env ?? process.env);
    if (auth === "unconfigured") return Response.json({ ok: false, error: "setup not configured" }, { status: 503 });
    if (!auth) return Response.json({ ok: false }, { status: 401 });
    const rate = await getRateStore().consume(now, [{ key: "tgwebhook:setup", limit: 3, windowMs: 600_000 }]);
    if (!rate.ok) return Response.json({ ok: false, error: "slow down" }, { status: 429 });
    const hook = await tg(token, "setWebhook", {
      url: WEBHOOK_URL,
      secret_token: webhookSecret(token),
      allowed_updates: ["message", "callback_query", "pre_checkout_query"],
      drop_pending_updates: true,
    }, f);
    const hookJson = (await hook.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    await tg(token, "setMyCommands", {
      commands: [
        { command: "start", description: "Open SolPortal" },
        { command: "help", description: "How to use SolPortal" },
        { command: "checkup", description: "Latest Weekly Checkup report" },
        { command: "stop", description: "Turn off Weekly Checkup and delete its data" },
        { command: "support", description: "Leave an optional tip in Stars" },
        { command: "terms", description: "Terms of service" },
        { command: "paysupport", description: "Help with a Stars payment" },
      ],
    }, f).catch(() => null);
    return Response.json({ ok: Boolean(hookJson.ok), description: hookJson.description ?? null }, { status: hookJson.ok ? 200 : 502 });
  }

  if (!sameSecret(request.headers.get("x-telegram-bot-api-secret-token"), webhookSecret(token))) {
    return Response.json({ ok: false }, { status: 401 });
  }
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [{ key: `tgwebhook:${ip}`, limit: 300, windowMs: 60_000 }]);
  if (!rate.ok) {
    // L24: store down = 5xx so Telegram retries instead of dropping.
    return Response.json({ ok: false }, { status: rate.failedKey === "redis-unavailable" ? 503 : 429 });
  }

  const read = await readBoundedBody(request, 65_536);
  if (!read.ok) return Response.json({ ok: true });
  const raw = read.text;
  type Update = {
    update_id?: unknown;
    message?: {
      chat?: { id?: number; type?: string };
      from?: { id?: number; is_bot?: boolean };
      text?: string;
      successful_payment?: { currency?: string; total_amount?: number; invoice_payload?: string };
    };
    callback_query?: { id?: string; data?: string; message?: { chat?: { id?: number; type?: string } } };
    pre_checkout_query?: { id?: string; currency?: string; total_amount?: number; invoice_payload?: string };
  };
  let update: Update = {};
  try {
    update = JSON.parse(raw);
  } catch {
    return Response.json({ ok: true });
  }

  // L24 update_id dedupe: a Telegram retry of the same update must not
  // re-run commands/invoices/counts. Redis down = 503 (Telegram retries);
  // a duplicate answers 200 with no processing.
  const updateId = update.update_id;
  if (typeof updateId !== "number" || !Number.isSafeInteger(updateId) || updateId <= 0) {
    return Response.json({ ok: true });
  }
  const dedupe = await getRateStore().consume(now, [
    { key: `tgwebhook:update:${updateId}`, limit: 1, windowMs: 7 * 24 * 60 * 60_000 },
  ]);
  if (!dedupe.ok) {
    return dedupe.failedKey === "redis-unavailable"
      ? Response.json({ ok: false }, { status: 503 })
      : Response.json({ ok: true, duplicate: true });
  }

  // Stars checkout: approve only a well-formed tip whose amount matches its payload. Must answer within 10 s.
  const pcq = update.pre_checkout_query;
  if (pcq && typeof pcq.id === "string") {
    const amount = parseTip(pcq.invoice_payload);
    const ok = amount !== null && pcq.currency === "XTR" && pcq.total_amount === amount;
    await tg(token, "answerPreCheckoutQuery", {
      pre_checkout_query_id: pcq.id,
      ok,
      ...(ok ? {} : { error_message: "Sorry, this tip link is no longer valid. Send /support for a fresh one." }),
    }, f).catch(() => null);
    return Response.json({ ok: true });
  }

  // Tip button tapped: send the matching Stars invoice to that private chat.
  const cbq = update.callback_query;
  if (cbq && typeof cbq.id === "string") {
    const amount = parseTip(cbq.data);
    const cbChat = cbq.message?.chat;
    await tg(token, "answerCallbackQuery", { callback_query_id: cbq.id }, f).catch(() => null);
    if (amount !== null && typeof cbChat?.id === "number" && cbChat.type === "private") {
      await tg(token, "sendInvoice", {
        chat_id: cbChat.id,
        title: "Support SolPortal",
        description: `An optional ${amount}-Star tip to support SolPortal. It unlocks nothing extra; the wallet stays free.`,
        payload: tipPayload(amount),
        provider_token: "",
        currency: "XTR",
        prices: [{ label: "Tip", amount }],
      }, f).catch(() => null);
    }
    return Response.json({ ok: true });
  }

  const msg = update.message;
  const chatId = msg?.chat?.id;
  // Only answer in private chats so the bot never spams groups it is added to.
  if (typeof chatId !== "number" || msg?.chat?.type !== "private") return Response.json({ ok: true });

  // Anonymous daily count (never throws, bounded by a short timeout).
  const firstWord = typeof msg.text === "string" ? msg.text.trim().split(/\s+/)[0]?.split("@")[0]?.toLowerCase() : undefined;
  await recordBotActivity(webhookSecret(token), msg.from?.id, firstWord === "/start", now);

  if (msg.successful_payment) {
    // Telegram keeps the charge id for refunds (refundStarPayment); nothing is delivered beyond a thank-you.
    await tg(token, "sendMessage", {
      chat_id: chatId,
      text: "Thank you for supporting SolPortal! Send /paysupport if anything looks wrong.",
    }, f).catch(() => null);
    return Response.json({ ok: true });
  }

  const text = msg.text;
  if (typeof text !== "string") return Response.json({ ok: true });
  const command = text.trim().split(/\s+/)[0]?.split("@")[0]?.toLowerCase();
  // Weekly Checkup: "/start chk_<token>" must be checked before the generic /start (partner code) reply.
  const checkupToken = checkupTokenFromStart(text);
  if (checkupToken !== null || (command === "/start" && /^\/start(@\S+)?\s+chk_/i.test(text.trim()))) {
    await tg(token, "sendMessage", { chat_id: chatId, text: await startCheckup(chatId, checkupToken ?? "", now) }, f).catch(() => null);
    return Response.json({ ok: true });
  }
  if (command === "/stop") {
    await tg(token, "sendMessage", { chat_id: chatId, text: await stopCheckup(chatId) }, f).catch(() => null);
    return Response.json({ ok: true });
  }
  if (command === "/checkup") {
    for (const out of await checkupNow(chatId)) {
      await tg(token, "sendMessage", {
        chat_id: chatId,
        text: out.text,
        disable_web_page_preview: true,
        ...(out.button ? { reply_markup: { inline_keyboard: [[out.button]] } } : {}),
      }, f).catch(() => null);
    }
    return Response.json({ ok: true });
  }
  if (command === "/partner") {
    await tg(token, "sendMessage", { chat_id: chatId, text: await partnerReply(msg.from?.id, now), disable_web_page_preview: true }, f).catch(() => null);
    return Response.json({ ok: true });
  }
  const reply = replyFor(text);
  if (reply) {
    const keyboard = reply.button
      ? [
          [{ text: "Open SolPortal", web_app: { url: miniAppUrlFor(text) } }],
          [{ text: "📣 Join our channel", url: CHANNEL_URL }],
        ]
      : reply.tips
        ? [TIP_AMOUNTS.map((a) => ({ text: `⭐ ${a}`, callback_data: tipPayload(a) }))]
        : null;
    await tg(token, "sendMessage", {
      chat_id: chatId,
      text: reply.text,
      ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
    }, f).catch(() => null);
  }
  // Always 200 so Telegram does not retry.
  return Response.json({ ok: true });
}

export const Route = createFileRoute("/api/telegram-webhook")({
  server: { handlers: { POST: async ({ request }) => handleTelegramWebhook(request) } },
});
