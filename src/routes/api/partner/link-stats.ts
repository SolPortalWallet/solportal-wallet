// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handlePartnerLinkStats } from "@/lib/vela/partner-link.server";

/** POST /api/partner/link-stats: one partner's own stats for a private link key. See src/lib/vela/partner-link.server.ts. */
export const Route = createFileRoute("/api/partner/link-stats")({
  server: { handlers: { POST: ({ request }) => handlePartnerLinkStats(request) } },
});
