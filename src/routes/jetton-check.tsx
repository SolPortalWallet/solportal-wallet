// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { JettonCheckView } from "@/components/vela/jetton-check-view";
export const Route = createFileRoute("/jetton-check")({
  head: () => ({ meta: [
    { title: "TON Jetton Check · SolPortal" },
    { name: "description", content: "Free read-only TON jetton check: controls, holders, pools, liquidity and honest unknowns. Not financial advice." },
  ] }),
  component: JettonCheckView,
});
