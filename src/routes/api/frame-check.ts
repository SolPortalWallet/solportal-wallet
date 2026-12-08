// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleFrameCheck } from "@/lib/vela/frame-check.server";

export const Route = createFileRoute("/api/frame-check")({
  server: {
    handlers: {
      GET: ({ request }) => handleFrameCheck(request),
    },
  },
});
