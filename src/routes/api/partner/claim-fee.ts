// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleClaimFeePost } from "@/lib/vela/claim-fee-stats.server";

/** POST /api/partner/claim-fee: record a verified claim-fee split. See src/lib/vela/claim-fee-stats.server.ts. */
export const Route = createFileRoute("/api/partner/claim-fee")({
  server: { handlers: { POST: ({ request }) => handleClaimFeePost(request) } },
});
