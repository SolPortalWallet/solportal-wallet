// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleDedustQuote } from "@/lib/vela/dedust-quote.server";

/** POST /api/dedust-quote: DeDust TON <-> USDT quotes only, swapping not enabled. See src/lib/vela/dedust-quote.server.ts. */
export const Route = createFileRoute("/api/dedust-quote")({
  server: {
    handlers: {
      POST: ({ request }) => handleDedustQuote(request),
    },
  },
});
