// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleCheckupToken } from "@/lib/vela/checkup.server";

/** POST /api/checkup/token: a 15-minute Weekly Checkup opt-in link for one public address. See checkup.server.ts. */
export const Route = createFileRoute("/api/checkup/token")({
  server: { handlers: { POST: ({ request }) => handleCheckupToken(request) } },
});
