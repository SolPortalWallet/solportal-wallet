// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleTonJettons } from "@/lib/vela/ton-jettons.server";

/** GET /api/ton-jettons?address=…: unverified jetton balances + pinned jetton history (read-only). See src/lib/vela/ton-jettons.server.ts. */
export const Route = createFileRoute("/api/ton-jettons")({
  server: {
    handlers: {
      GET: ({ request }) => handleTonJettons(request),
    },
  },
});
