// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { renderBtcClaimOg } from "@/lib/vela/claim-og.server";

/**
 * GET /api/claim-btc/og → the one generic claim-link preview.
 * Request never read: query/headers/referrer cannot personalise
 * it, and the bearer secret stays in the fragment.
 */
export const Route = createFileRoute("/api/claim-btc_/og")({
  server: {
    handlers: {
      GET: () => renderBtcClaimOg(),
    },
  },
});
