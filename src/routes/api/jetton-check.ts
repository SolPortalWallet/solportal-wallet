// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleJettonCheck } from "@/lib/vela/jetton-check.server";
export const Route = createFileRoute("/api/jetton-check")({
  server: { handlers: { GET: ({ request }) => handleJettonCheck(request) } },
});
