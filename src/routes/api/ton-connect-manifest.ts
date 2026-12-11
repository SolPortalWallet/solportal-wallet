// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleTonConnectManifest } from "@/lib/vela/ton-connect-manifest.server";

/** POST /api/ton-connect-manifest: guarded dApp manifest fetch. See src/lib/vela/ton-connect-manifest.server.ts. */
export const Route = createFileRoute("/api/ton-connect-manifest")({
  server: {
    handlers: {
      POST: ({ request }) => handleTonConnectManifest(request),
    },
  },
});
