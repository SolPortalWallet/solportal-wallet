// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handlePartnerConfig } from "@/lib/vela/partner-stats.server";

/** GET /api/partner/config: public bot id for the Telegram login link on /partner. */
export const Route = createFileRoute("/api/partner/config")({
  server: { handlers: { GET: () => handlePartnerConfig() } },
});
