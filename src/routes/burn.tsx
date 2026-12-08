// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { ExternalIncineratorView } from "@/components/vela/external-incinerator-view";

const SITE = "https://app.solportalwallet.com";
const TITLE = "Reclaim Solana Rent · Close Empty Token Accounts · SolPortal";
const DESCRIPTION =
  "Connect Phantom, Solflare or Backpack and close empty Solana token accounts to get your rent SOL back. One-time, no SolPortal wallet needed. Currently in beta.";

export const Route = createFileRoute("/burn")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:url", content: `${SITE}/burn` },
    ],
    links: [{ rel: "canonical", href: `${SITE}/burn` }],
  }),
  component: ExternalIncineratorView,
});
