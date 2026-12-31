// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleBtcSend } from "@/lib/vela/btc-send.server";

/** POST /api/btc-send — narrow Bitcoin esplora proxy for native BTC sending. See btc-send.server.ts. */
export const Route = createFileRoute("/api/btc-send")({
  server: {
    handlers: {
      POST: ({ request }) => handleBtcSend(request),
    },
  },
});
