// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { PartnerView } from "@/components/vela/partner-view";

export const Route = createFileRoute("/partner")({
  head: () => ({
    meta: [
      { title: "Partner stats · SolPortal" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: PartnerView,
});
