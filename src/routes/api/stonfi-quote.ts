// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleStonfiQuote } from "@/lib/vela/stonfi-quote.server";

/** POST /api/stonfi-quote: pinned STON.fi GRAM quotes. See src/lib/vela/stonfi-quote.server.ts. */
export const Route = createFileRoute("/api/stonfi-quote")({
  server: { handlers: { POST: ({ request }) => handleStonfiQuote(request) } },
});
