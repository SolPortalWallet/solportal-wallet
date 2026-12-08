// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { domainRiskFor } from "@/lib/vela/domain-risk.server";

/**
 * GET /api/domain-risk?host=<origin or host> -> { host, level, reasons, lookalikeOf?, listed }.
 * Deprecated: kept only for extension 0.2.2 and older. Current builds download the whole list from
 * /api/domain-blocklist and check sites on the device, so they never send the site to the server.
 */
export const Route = createFileRoute("/api/domain-risk")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const raw = new URL(request.url).searchParams.get("host")?.trim() ?? "";
        if (!raw || raw.length > 253) return Response.json({ error: "host is required" }, { status: 400 });
        const risk = await domainRiskFor(raw);
        return Response.json(risk, { headers: { "cache-control": "public, max-age=300, s-maxage=3600" } });
      },
    },
  },
});
