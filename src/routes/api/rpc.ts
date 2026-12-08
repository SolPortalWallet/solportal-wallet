// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleRpcProxy, rpcPreflight } from "@/lib/rpc-proxy.server";

/**
 * Solana mainnet JSON-RPC proxy for the SolPortal extension and the web app.
 * The Helius key stays server-side (see rpc-proxy.server.ts). HTTP POST only; websocket
 * subscriptions are not proxied (the extension polls).
 */
export const Route = createFileRoute("/api/rpc")({
  server: {
    handlers: {
      POST: async ({ request }) => handleRpcProxy(request),
      OPTIONS: async ({ request }) => rpcPreflight(request),
    },
  },
});
