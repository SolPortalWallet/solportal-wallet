// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { isSolanaAddress } from "@/lib/vela/address";
import { SPARK_BATCH_SIZE, uniqueMints } from "@/lib/vela/sparklines";
import { loadSparklinesDetailed } from "@/lib/vela/sparklines.server";
import { limitPerIp } from "@/lib/api-guard.server";
import { clientIp } from "@/lib/rate-store";

/** Batched 24h sparklines: GET /api/sparklines?mints=a,b,c (up to SPARK_BATCH_SIZE). Mints without a series are left out. */
export const Route = createFileRoute("/api/sparklines")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const raw = new URL(request.url).searchParams.get("mints") ?? "";
        const mints = uniqueMints(raw.split(",")).filter(isSolanaAddress);
        if (!mints.length) return Response.json({ error: "no valid mints" }, { status: 400 });
        if (mints.length > SPARK_BATCH_SIZE) return Response.json({ error: `at most ${SPARK_BATCH_SIZE} mints` }, { status: 400 });
        const limited = await limitPerIp(request, "sparklines", 60, 900);
        if (limited) return limited;
        // Same normalized IP limitPerIp keys on: upstream misses spend TON's
        // exact per-IP chart allowance, cache hits stay free.
        const { sparks, retryMs } = await loadSparklinesDetailed(mints, undefined, clientIp(request));
        // A partial answer is never CDN-cached: that kept real graphs blank
        // for five minutes after one upstream 429 (phone, 2026-12-14).
        return Response.json(
          { sparks, retryMs },
          { headers: { "cache-control": retryMs > 0 ? "no-store" : "public, max-age=60, s-maxage=300, stale-while-revalidate=300" } },
        );
      },
    },
  },
});
