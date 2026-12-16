// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleCoinbase, handleCoinbaseStatus } from "@/lib/vela/coinbase.server";

/** Coinbase hosted Onramp, staging only, wallet-signature auth. See coinbase.server.ts. */
export const Route = createFileRoute("/api/coinbase-session")({
  server: {
    handlers: {
      GET: async () => handleCoinbaseStatus(),
      POST: async ({ request }) => handleCoinbase(request),
    },
  },
});
