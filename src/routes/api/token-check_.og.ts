// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { renderTokenCheckOg } from "@/lib/vela/token-check-og.server";

/**
 * GET /api/token-check/og → the generic 1200×630 Token Check preview.
 * The request is never read, so no token can personalise the card.
 */
export async function handleTokenCheckOg(): Promise<Response> {
  return renderTokenCheckOg();
}

export const Route = createFileRoute("/api/token-check_/og")({
  server: {
    handlers: {
      GET: () => handleTokenCheckOg(),
    },
  },
});
