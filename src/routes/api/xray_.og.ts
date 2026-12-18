// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { XRAY_PAGE_OG_PATH, pickShareParams } from "@/lib/vela/xray-share";
import { verifyShareParams } from "@/lib/vela/xray-share.server";
import { renderXrayOg } from "@/lib/vela/xray-og.server";

/**
 * GET /api/xray/og?address=…&g=…&sc=…&d=…&s=…&e=…&r=…&pd=…&pt=…&ts=…&sig=…  → 1200×630 PNG link-preview card.
 * Renders only from a verified, signed summary (no scan, so crawlers never wait on RPC). Unsigned, malformed or
 * forged params get the branded fallback card instead of an error, so a preview always shows something.
 */
export async function handleXrayOg(request: Request): Promise<Response> {
  const params = pickShareParams(Object.fromEntries(new URL(request.url).searchParams));
  try {
    // Awaited inside the try so a render failure also falls back to the static card.
    return await renderXrayOg(verifyShareParams(params));
  } catch {
    return Response.redirect(new URL(XRAY_PAGE_OG_PATH, request.url).toString(), 302);
  }
}

export const Route = createFileRoute("/api/xray_/og")({
  server: {
    handlers: {
      GET: ({ request }) => handleXrayOg(request),
    },
  },
});
