// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleXUserSearch } from "@/lib/vela/x-user-search.server";

/** POST /api/x/user-search: live X people suggestions (house account). See x-user-search.server.ts. */
export const Route = createFileRoute("/api/x/user-search")({
  server: {
    handlers: {
      POST: ({ request }) => handleXUserSearch(request),
    },
  },
});
