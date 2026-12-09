// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { cronAuthorized } from "@/lib/vela/checkup.server";
import { readBotStats, STATS_DAYS, type BotStatsStore } from "@/lib/telegram/bot-stats.server";

/**
 * GET /api/telegram-stats   Admin only. Anonymous Telegram bot totals for the last 30 UTC days, newest first:
 *   { ok: true, days: [{ day: "YYYY-MM-DD", users, messages, starts }, ...] }
 * Requires Authorization: Bearer <CRON_SECRET>. Missing CRON_SECRET on the server -> 503; wrong/missing -> 401.
 * Only aggregate numbers are stored or returned; see src/lib/telegram/bot-stats.server.ts.
 */
const NO_STORE = { "cache-control": "no-store" } as const;

export async function handleTelegramStats(
  request: Request,
  deps: { env?: NodeJS.Dict<string>; now?: number; store?: BotStatsStore } = {},
): Promise<Response> {
  const auth = cronAuthorized(request, deps.env ?? process.env);
  if (auth === "unconfigured") return Response.json({ ok: false, error: "stats not configured" }, { status: 503, headers: NO_STORE });
  if (!auth) return Response.json({ ok: false }, { status: 401, headers: NO_STORE });
  try {
    const days = await readBotStats(deps.now ?? Date.now(), STATS_DAYS, deps.store);
    return Response.json({ ok: true, days }, { headers: NO_STORE });
  } catch {
    return Response.json({ ok: false, error: "stats unavailable" }, { status: 502, headers: NO_STORE });
  }
}

export const Route = createFileRoute("/api/telegram-stats")({
  server: { handlers: { GET: async ({ request }) => handleTelegramStats(request) } },
});
