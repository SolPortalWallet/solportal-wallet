// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server entry: TanStack Start's default stream handler, plus the per-request Content-Security-Policy on
 * every server-rendered HTML document (any status, 404s and error pages included). The nonce is the one
 * getRouter() gave this request's router (src/lib/csp-nonce.ts), so the header and the nonce on the
 * page's scripts always match. API routes and server functions never reach this handler.
 */
import {
  createStartHandler,
  defaultStreamHandler,
  defineHandlerCallback,
} from "@tanstack/react-start/server";
import { createServerEntry } from "@tanstack/react-start/server-entry";
import { documentContentSecurityPolicy, isValidCspNonce } from "../scripts/security-headers.mjs";

const handler = defineHandlerCallback((ctx) => {
  const nonce = ctx.router.options.ssr?.nonce;
  if (isValidCspNonce(nonce)) {
    ctx.responseHeaders.set("Content-Security-Policy", documentContentSecurityPolicy(nonce));
  }
  return defaultStreamHandler(ctx);
});

export default createServerEntry({ fetch: createStartHandler(handler) });
