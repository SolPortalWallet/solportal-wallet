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
