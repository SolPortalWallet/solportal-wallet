// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleCheckupCron } from "@/lib/vela/checkup.server";

/**
 * GET /api/cron/checkup: the weekly Weekly Checkup run (vercel.json cron, Mondays 14:00 UTC).
 * Only Vercel Cron may call it: requires `Authorization: Bearer <CRON_SECRET>` (set in Vercel env, never in code).
 */
export const Route = createFileRoute("/api/cron/checkup")({
  server: { handlers: { GET: ({ request }) => handleCheckupCron(request) } },
});
