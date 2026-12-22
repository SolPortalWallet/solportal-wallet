// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { renderSurvivalRadarOg } from "@/lib/vela/survival-radar-og.server";

/**
 * GET /api/survival-radar/og → the generic 1200×630 Survival Radar preview.
 * The request is never read, so nothing can personalise the card.
 */
export async function handleSurvivalRadarOg(): Promise<Response> {
  return renderSurvivalRadarOg();
}

export const Route = createFileRoute("/api/survival-radar_/og")({
  server: {
    handlers: {
      GET: () => handleSurvivalRadarOg(),
    },
  },
});
