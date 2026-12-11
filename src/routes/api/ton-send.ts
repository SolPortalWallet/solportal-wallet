// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleTonSend } from "@/lib/vela/ton-send.server";

/** POST /api/ton-send: uncached Toncenter proxy for TON sending. See src/lib/vela/ton-send.server.ts. */
export const Route = createFileRoute("/api/ton-send")({
  server: {
    handlers: {
      POST: ({ request }) => handleTonSend(request),
    },
  },
});
