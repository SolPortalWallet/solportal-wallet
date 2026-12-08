// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { remoteBlocklist } from "@/lib/vela/domain-risk.server";

/**
 * GET /api/domain-blocklist -> { hosts: string[], count }.
 * The whole public phishing blocklist (Phantom's), served so the wallet and extension can check
 * sites on the device. Takes no parameters: every caller gets the same list, so nothing about
 * the sites a user visits reaches the server.
 */
export const Route = createFileRoute("/api/domain-blocklist")({
  server: {
    handlers: {
      GET: async () => {
        const hosts = [...(await remoteBlocklist())].sort();
        return Response.json(
          { hosts, count: hosts.length },
          { headers: { "cache-control": "public, max-age=3600, s-maxage=21600, stale-while-revalidate=86400" } },
        );
      },
    },
  },
});
