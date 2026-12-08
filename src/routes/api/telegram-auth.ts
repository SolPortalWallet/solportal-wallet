// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { getRateStore, rateLimitIp } from "@/lib/rate-store";
import { verifyTelegramInitData } from "@/lib/telegram/verify-init-data.server";

/**
 * POST { initData } -> { ok, user } when Telegram signed it. Needs TELEGRAM_BOT_TOKEN (server env only).
 * Same-origin only by nature (no CORS headers). 20/min per IP.
 */
export async function handleTelegramAuth(request: Request, now = Date.now()): Promise<Response> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return Response.json({ ok: false, error: "telegram not configured" }, { status: 503 });
  const ip = rateLimitIp(request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown");
  const rate = await getRateStore().consume(now, [{ key: `tgauth:${ip}`, limit: 20, windowMs: 60_000 }]);
  if (!rate.ok) return Response.json({ ok: false, error: "slow down" }, { status: 429 });
  const text = await request.text();
  if (text.length > 8_192) return Response.json({ ok: false, error: "too large" }, { status: 413 });
  let initData = "";
  try {
    initData = String((JSON.parse(text) as { initData?: unknown }).initData ?? "");
  } catch {
    return Response.json({ ok: false, error: "bad json" }, { status: 400 });
  }
  const user = verifyTelegramInitData(initData, token, Math.floor(now / 1000));
  if (!user) return Response.json({ ok: false, error: "invalid" }, { status: 401 });
  return Response.json(
    { ok: true, user: { id: user.id, first_name: user.first_name ?? null, username: user.username ?? null } },
    { headers: { "cache-control": "no-store" } },
  );
}

export const Route = createFileRoute("/api/telegram-auth")({
  server: { handlers: { POST: async ({ request }) => handleTelegramAuth(request) } },
});
