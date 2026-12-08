// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";

/** Which build is live. The client polls this to offer "Update available. Tap to reload". */
export const Route = createFileRoute("/api/version")({
  server: {
    handlers: {
      GET: () => Response.json({ build: typeof __SP_BUILD_ID__ === "string" ? __SP_BUILD_ID__ : "dev" }, { headers: { "cache-control": "no-store, max-age=0" } }),
    },
  },
});
