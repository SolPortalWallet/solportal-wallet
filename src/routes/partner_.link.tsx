// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { PartnerLinkView } from "@/components/vela/partner-link-view";

/** /partner/link#k=<key>: private, read-only partner stats without Telegram. Not nested under /partner. */
export const Route = createFileRoute("/partner_/link")({
  head: () => ({
    meta: [
      { title: "Partner stats · SolPortal" },
      { name: "robots", content: "noindex,nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: PartnerLinkView,
});
