// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleTonHistory } from "@/lib/vela/ton-history.server";

/** GET /api/ton-history?address=…: latest TON transactions of the wallet's own TON address (read-only). See src/lib/vela/ton-history.server.ts. */
export const Route = createFileRoute("/api/ton-history")({
  server: {
    handlers: {
      GET: ({ request }) => handleTonHistory(request),
    },
  },
});
