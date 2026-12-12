// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleImageProxy } from "@/lib/vela/image-proxy.server";
export const Route = createFileRoute("/api/image")({
  server: { handlers: { GET: ({ request }) => handleImageProxy(request) } },
});
