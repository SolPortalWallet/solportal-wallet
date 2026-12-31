// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { renderEthClaimOg } from "@/lib/vela/claim-og.server";

/**
 * GET /api/claim-eth/og → the one generic claim-link preview.
 * Request never read: query/headers/referrer cannot personalise
 * it, and the bearer secret stays in the fragment.
 */
export const Route = createFileRoute("/api/claim-eth_/og")({
  server: {
    handlers: {
      GET: () => renderEthClaimOg(),
    },
  },
});
