// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleQuote } from "@/lib/vela/xchain-handlers.server";

/** POST /api/xchain/quote: Live SOL -> GRAM quote (Instaswap quote-lite). Quotes only. See src/lib/vela/xchain-handlers.server.ts. */
export const Route = createFileRoute("/api/xchain/quote")({
  server: {
    handlers: {
      POST: ({ request }) => handleQuote(request),
    },
  },
});
