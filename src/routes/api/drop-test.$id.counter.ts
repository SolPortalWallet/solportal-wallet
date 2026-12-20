// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleDropTestCounter } from "@/lib/vela/drop-test.server";

/** Cached generic counter read. GET never counts an entry. */
export const Route = createFileRoute("/api/drop-test/$id/counter")({
  server: {
    handlers: {
      GET: async ({ request, params }) => handleDropTestCounter(request, params.id),
    },
  },
});
