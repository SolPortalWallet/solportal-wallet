// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { TonConnectDemoView } from "@/components/vela/ton-connect-demo-view";
import { TON_DEMO_WATCHDOG_JS } from "@/lib/vela/ton-demo-loading";

/**
 * /ton-connect-demo: the tiny TON Connect test game (docs/ton-connect-demo.md). Noindex on
 * purpose — it is a test surface for the wallet, not a product page, and it is linked from
 * nowhere in the app.
 */
export const Route = createFileRoute("/ton-connect-demo")({
  head: () => ({
    meta: [
      { title: "Portal Coins — SolPortal TON Connect demo" },
      { name: "description", content: "A tiny test game that connects to SolPortal through the official TON Connect SDK. Test only, no prizes." },
      { name: "robots", content: "noindex, nofollow" },
    ],
    // Plain inline script, not React: if hydration never runs, the page says so (ton-demo-loading.ts).
    scripts: [{ children: TON_DEMO_WATCHDOG_JS }],
  }),
  component: TonConnectDemoView,
});
