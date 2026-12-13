// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { TonXrayView } from "@/components/vela/ton-xray-view";
export const Route = createFileRoute("/ton-xray")({
  head: () => ({ meta: [
    { title: "TON X-ray · SolPortal" },
    { name: "description", content: "Read-only TON address report: GRAM balance, pinned coins and unverified tokens from Toncenter. Nothing to connect." },
  ] }),
  component: TonXrayView,
});
