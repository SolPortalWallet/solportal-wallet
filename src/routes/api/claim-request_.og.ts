// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { renderClaimLinksOg, renderClaimRequestOg } from "@/lib/vela/claim-og.server";
import { parseClaimRequestCard } from "@/lib/vela/claim-request-og";

/** GET /api/claim-request/og?v=1&card=sol.0_25.name.direct */
export async function handleClaimRequestOg(request: Request): Promise<Response> {
  const card = parseClaimRequestCard(new URL(request.url).searchParams);
  if (card) return renderClaimRequestOg(card);
  const fallback = await renderClaimLinksOg();
  const headers = new Headers(fallback.headers);
  headers.set("cache-control", "public, max-age=3600, s-maxage=86400");
  return new Response(fallback.body, { status: fallback.status, headers });
}

export const Route = createFileRoute("/api/claim-request_/og")({
  server: {
    handlers: {
      GET: ({ request }) => handleClaimRequestOg(request),
    },
  },
});
