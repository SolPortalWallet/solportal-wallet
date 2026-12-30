// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { TELEGRAM_CONNECT_MAX_AGE_SEC, verifyTelegramLaunchData } from "@/lib/telegram/verify-init-data.server";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";

/**
 * POST { initData } -> { ok, user, startParam } when Telegram signed it within the
 * TON Connect replay window. startParam is read only from inside the signed
 * initData, so the client can bind a Connect request to this exact launch.
 * Needs TELEGRAM_BOT_TOKEN (server env only).
 * Same-origin only by nature (no CORS headers). 20/min per IP.
 */
export async function handleTelegramAuth(request: Request, now = Date.now()): Promise<Response> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return Response.json({ ok: false, error: "telegram not configured" }, { status: 503 });
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [{ key: `tgauth:${ip}`, limit: 20, windowMs: 60_000 }]);
  if (!rate.ok) return Response.json({ ok: false, error: "slow down" }, { status: 429 });
  const read = await readBoundedBody(request, 8_192);
  if (!read.ok) return Response.json({ ok: false, error: "too large" }, { status: 413 });
  const text = read.text;
  let initData = "";
  try {
    initData = String((JSON.parse(text) as { initData?: unknown }).initData ?? "");
  } catch {
    return Response.json({ ok: false, error: "bad json" }, { status: 400 });
  }
  const verified = verifyTelegramLaunchData(initData, token, Math.floor(now / 1000), TELEGRAM_CONNECT_MAX_AGE_SEC);
  if (!verified) return Response.json({ ok: false, error: "invalid" }, { status: 401 });
  const { user, startParam } = verified;
  return Response.json(
    { ok: true, user: { id: user.id, first_name: user.first_name ?? null, username: user.username ?? null }, startParam },
    { headers: { "cache-control": "no-store" } },
  );
}

export const Route = createFileRoute("/api/telegram-auth")({
  server: { handlers: { POST: async ({ request }) => handleTelegramAuth(request) } },
});
