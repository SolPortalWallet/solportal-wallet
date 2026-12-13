// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleTonXray } from "@/lib/vela/ton-xray.server";
export const Route = createFileRoute("/api/ton-xray")({
  server: { handlers: { GET: ({ request }) => handleTonXray(request) } },
});
