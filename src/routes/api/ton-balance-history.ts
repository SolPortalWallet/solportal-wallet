// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleTonBalanceHistory } from "@/lib/telegram/ton-balance-history.server";

/** GET /api/ton-balance-history?address=…&range=1d|1w|1m|ytd: real TON+USDT wallet value. See ton-balance-history.server.ts. */
export const Route = createFileRoute("/api/ton-balance-history")({
  server: {
    handlers: {
      GET: ({ request }) => handleTonBalanceHistory(request),
    },
  },
});
