// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handlePartnerStats } from "@/lib/vela/partner-stats.server";

/** POST /api/partner/stats: the signed-in Telegram partner's own referral stats. See src/lib/vela/partner-stats.server.ts. */
export const Route = createFileRoute("/api/partner/stats")({
  server: { handlers: { POST: ({ request }) => handlePartnerStats(request) } },
});
