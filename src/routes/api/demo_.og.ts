// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { renderDemoOg } from "@/lib/vela/demo-og.server";

/**
 * GET /api/demo/og → the generic 1200×630 Demo preview for ?demo=1 shares.
 * The request is never read, so nothing can personalise the card.
 */
export async function handleDemoOg(): Promise<Response> {
  return renderDemoOg();
}

export const Route = createFileRoute("/api/demo_/og")({
  server: {
    handlers: {
      GET: () => handleDemoOg(),
    },
  },
});
