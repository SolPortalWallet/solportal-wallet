// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleDropTestEntry } from "@/lib/vela/drop-test.server";

/** POST only: deliberate tap counts; page loads and previews never do. */
export const Route = createFileRoute("/api/drop-test/$id/entry")({
  server: {
    handlers: {
      POST: async ({ request, params }) => handleDropTestEntry(request, params.id),
    },
  },
});
