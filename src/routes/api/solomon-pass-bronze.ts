// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleBronzePost } from "@/lib/vela/solomon-pass-bronze-wiring.server";

/**
 * Solomon Pass Bronze wiring endpoint (gated off by default).
 * POST actions: status / claim / reserve / commit / release.
 * See solomon-pass-bronze-wiring.server.ts for the trust rules.
 */
export const Route = createFileRoute("/api/solomon-pass-bronze")({
  server: {
    handlers: {
      POST: async ({ request }) => handleBronzePost(request),
    },
  },
});
