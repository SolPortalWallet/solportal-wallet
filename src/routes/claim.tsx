// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { ClaimView } from "@/components/vela/claim-view";

const TITLE = "Claim · SolPortal";
const DESCRIPTION = "Someone sent you crypto with a SolPortal claim link. Open it to claim.";

export const Route = createFileRoute("/claim")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "robots", content: "noindex" },
      // No Referer from this page, ever (the secret is in the fragment, which browsers never send, but belt and braces).
      { name: "referrer", content: "no-referrer" },
      { property: "og:title", content: "You've got a SolPortal claim link" },
      { property: "og:description", content: DESCRIPTION },
    ],
  }),
  component: ClaimView,
});
