// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { dropTestConfig } from "@/lib/vela/drop-test.server";
import { renderDropTestOg } from "@/lib/vela/drop-test-og.server";

/**
 * GET /api/drop-test/og → one generic test-only preview.
 * The request is never read for personalisation; flag-off/production 404.
 */
export async function handleDropTestOg(): Promise<Response> {
  if (!dropTestConfig()) {
    return Response.json(
      { error: "not-found" },
      { status: 404, headers: { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } },
    );
  }
  return renderDropTestOg();
}

export const Route = createFileRoute("/api/drop-test_/og")({
  server: {
    handlers: {
      GET: () => handleDropTestOg(),
    },
  },
});
