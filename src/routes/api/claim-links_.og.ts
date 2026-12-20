// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { renderClaimLinksOg } from "@/lib/vela/claim-og.server";

/**
 * GET /api/claim-links/og → the generic 1200×630 sender-page preview.
 * The request is never read, so nothing personal can personalise the card.
 */
export async function handleClaimLinksOg(): Promise<Response> {
  return renderClaimLinksOg();
}

export const Route = createFileRoute("/api/claim-links_/og")({
  server: {
    handlers: {
      GET: () => handleClaimLinksOg(),
    },
  },
});
