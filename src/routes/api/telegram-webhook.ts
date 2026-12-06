import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { getRateStore, rateLimitIp } from "@/lib/rate-store";

/**
 * Telegram bot webhook for @SolPortalWalletbot.
 *
 *  POST /api/telegram-webhook          Telegram update. Must carry X-Telegram-Bot-Api-Secret-Token.
 *                                      /start, /open, /help reply with an "Open SolPortal" Mini App button.
 *  POST /api/telegram-webhook?setup=1  Registers this URL with Telegram (setWebhook + setMyCommands).
 *                                      Idempotent: it can only ever point the bot at this same URL. 3 per 10 min.
 *
 * The webhook secret is derived from TELEGRAM_BOT_TOKEN, so no extra env var is needed and rotating the
 * token rotates the secret (re-run setup after a rotation). The token is never logged or returned.
 */

export const MINI_APP_URL = "https://app.solportalwallet.com";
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

type Deps = { fetch?: typeof fetch; now?: number };

const START_TEXT =
  "Welcome to SolPortal.\n\nYour Solana wallet, right inside Telegram. Check balances, swap, and reclaim rent without leaving the chat.\n\nTap below to open it.";

export function replyFor(text: string): { text: string; button: boolean } | null {
  const cmd = text.trim().split(/\s+/)[0]?.split("@")[0]?.toLowerCase();
  if (cmd === "/start" || cmd === "/open") return { text: START_TEXT, button: true };
  if (cmd === "/help") return { text: "Tap Open SolPortal to launch the wallet. SolPortal will never DM you first or ask for your recovery phrase.", button: true };
  return null;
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
    const rate = await getRateStore().consume(now, [{ key: "tgwebhook:setup", limit: 3, windowMs: 600_000 }]);
    if (!rate.ok) return Response.json({ ok: false, error: "slow down" }, { status: 429 });
    const hook = await tg(token, "setWebhook", {
      url: WEBHOOK_URL,
      secret_token: webhookSecret(token),
      allowed_updates: ["message"],
      drop_pending_updates: true,
    }, f);
    const hookJson = (await hook.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    await tg(token, "setMyCommands", {
      commands: [
        { command: "start", description: "Open SolPortal" },
        { command: "help", description: "How to use SolPortal" },
      ],
    }, f).catch(() => null);
    return Response.json({ ok: Boolean(hookJson.ok), description: hookJson.description ?? null }, { status: hookJson.ok ? 200 : 502 });
  }

  if (!sameSecret(request.headers.get("x-telegram-bot-api-secret-token"), webhookSecret(token))) {
    return Response.json({ ok: false }, { status: 401 });
  }
  const ip = rateLimitIp(request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown");
  const rate = await getRateStore().consume(now, [{ key: `tgwebhook:${ip}`, limit: 300, windowMs: 60_000 }]);
  if (!rate.ok) return Response.json({ ok: false }, { status: 429 });

  const raw = await request.text();
  if (raw.length > 65_536) return Response.json({ ok: true });
  let update: { message?: { chat?: { id?: number; type?: string }; text?: string } } = {};
  try {
    update = JSON.parse(raw);
  } catch {
    return Response.json({ ok: true });
  }
  const chatId = update.message?.chat?.id;
  const text = update.message?.text;
  // Only answer in private chats so the bot never spams groups it is added to.
  if (typeof chatId !== "number" || typeof text !== "string" || update.message?.chat?.type !== "private") {
    return Response.json({ ok: true });
  }
  const reply = replyFor(text);
  if (reply) {
    await tg(token, "sendMessage", {
      chat_id: chatId,
      text: reply.text,
      ...(reply.button
        ? { reply_markup: { inline_keyboard: [[{ text: "Open SolPortal", web_app: { url: MINI_APP_URL } }]] } }
        : {}),
    }, f).catch(() => null);
  }
  // Always 200 so Telegram does not retry.
  return Response.json({ ok: true });
}

export const Route = createFileRoute("/api/telegram-webhook")({
  server: { handlers: { POST: async ({ request }) => handleTelegramWebhook(request) } },
});
