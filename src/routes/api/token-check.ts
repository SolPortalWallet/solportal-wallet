// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import {
  handleTokenCheckMethodNotAllowed,
  handleTokenCheckPreflight,
  handleTokenCheckRequest,
} from "@/lib/vela/token-check-api.server";

/** Token Check ("Check before you swap"): CoinGecko on-chain data + plain-English verdict. See token-check-api.server.ts. */
export const Route = createFileRoute("/api/token-check")({
  server: {
    handlers: {
      GET: ({ request }) => handleTokenCheckRequest(request),
      OPTIONS: ({ request }) => handleTokenCheckPreflight(request),
      POST: ({ request }) => handleTokenCheckMethodNotAllowed(request),
      PUT: ({ request }) => handleTokenCheckMethodNotAllowed(request),
      PATCH: ({ request }) => handleTokenCheckMethodNotAllowed(request),
      DELETE: ({ request }) => handleTokenCheckMethodNotAllowed(request),
    },
  },
});
