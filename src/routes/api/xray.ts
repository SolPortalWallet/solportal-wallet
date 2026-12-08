// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleXrayMethodNotAllowed, handleXrayPreflight, handleXrayRequest } from "@/lib/vela/xray-api.server";

export { XRAY_RATE_LIMIT, XRAY_RATE_WINDOW_MS } from "@/lib/vela/xray-api.server";

/** Public, read-only Wallet X-ray API. Response shape, caching, CORS and limits: see xray-api.server.ts. */
export const Route = createFileRoute("/api/xray")({
  server: {
    handlers: {
      GET: ({ request }) => handleXrayRequest(request),
      OPTIONS: ({ request }) => handleXrayPreflight(request),
      POST: () => handleXrayMethodNotAllowed(),
      PUT: () => handleXrayMethodNotAllowed(),
      PATCH: () => handleXrayMethodNotAllowed(),
      DELETE: () => handleXrayMethodNotAllowed(),
    },
  },
});
