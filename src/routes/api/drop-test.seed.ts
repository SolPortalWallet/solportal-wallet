// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleDropTestSeed } from "@/lib/vela/drop-test.server";

/**
 * Operator-only seed for the closed fake-counter run. Flag-off and production
 * refuse in the handler; the seed token is a Preview env tap for Joe later.
 */
export const Route = createFileRoute("/api/drop-test/seed")({
  server: {
    handlers: {
      POST: async ({ request }) => handleDropTestSeed(request),
    },
  },
});
