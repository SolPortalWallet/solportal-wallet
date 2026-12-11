// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { isSolanaAddress } from "@/lib/vela/address";
import { SPARK_BATCH_SIZE, uniqueMints } from "@/lib/vela/sparklines";
import { loadSparklines } from "@/lib/vela/sparklines.server";
import { limitPerIp } from "@/lib/api-guard.server";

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
        const sparks = await loadSparklines(mints);
        return Response.json(
          { sparks },
          { headers: { "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=300" } },
        );
      },
    },
  },
});
