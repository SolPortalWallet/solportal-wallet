// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleClaimRecall } from "@/lib/vela/claim-recall-index.server";

/** POST: save/list ciphertext-only claim take-back recall entries, wallet-signature authed. */
export const Route = createFileRoute("/api/claim-recall")({
  server: {
    handlers: {
      POST: async ({ request }) => handleClaimRecall(request),
    },
  },
});
