// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server entry: TanStack Start's default stream handler, plus the per-request Content-Security-Policy on
 * every server-rendered HTML document (any status, 404s and error pages included). The nonce is the one
 * getRouter() gave this request's router (src/lib/csp-nonce.ts), so the header and the nonce on the
 * page's scripts always match. API routes and server functions never reach this handler.
 * The private partner stats link (/partner/link) and the operator seed page
 * (/drop-test-seed) also get no-referrer and noindex headers.
 */
import {
  createStartHandler,
  defaultStreamHandler,
  defineHandlerCallback,
} from "@tanstack/react-start/server";
import { createServerEntry } from "@tanstack/react-start/server-entry";
import { documentContentSecurityPolicy, isValidCspNonce } from "../scripts/security-headers.mjs";
import { isPartnerLinkPath } from "@/lib/vela/partner-link";
import { dropTestMode, GIVEAWAY_HOST } from "@/lib/vela/drop-test-host";
import { giveawayMainnetEnabled } from "@/lib/vela/giveaway-mainnet";

const handler = defineHandlerCallback((ctx) => {
  const nonce = ctx.router.options.ssr?.nonce;
  // Documents name hashed chunks: a cached document after a deploy asks for
  // chunks that no longer exist (Telegram iOS, 2026-12-11). Never store HTML.
  // API routes never reach this handler, so their own caching is untouched.
  ctx.responseHeaders.set("Cache-Control", "no-store");
  if (isValidCspNonce(nonce)) {
    // Turnstile script allowance only when the full drop-test arming
    // predicate passes for this exact host (Preview, local, or production
    // on giveaway.solportalwallet.com only). Wallet/marketing origins and
    // every other route keep the strict self+nonce policy.
    const url = new URL(ctx.request.url);
    const turnstile =
      (/^\/drop-test\/[A-Za-z0-9_-]{22,64}$/.test(url.pathname) &&
        dropTestMode(process.env, url.hostname) !== null) ||
      (/^\/giveaway\/[A-Za-z0-9_-]{32}$/.test(url.pathname) &&
        // Security batch 1: Turnstile never loads on the wallet origin.
        // Production entry lives on the giveaway host; local dev only otherwise.
        (url.hostname === GIVEAWAY_HOST || url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
        giveawayMainnetEnabled(process.env as Record<string, string | undefined>) &&
        Boolean(process.env.DROP_TEST_TURNSTILE_SITE_KEY?.trim()) &&
        Boolean(process.env.DROP_TEST_TURNSTILE_SECRET_KEY?.trim()));
    ctx.responseHeaders.set("Content-Security-Policy", documentContentSecurityPolicy(nonce, { turnstile }));
  }
  if (isPartnerLinkPath(ctx.request.url) || /^\/drop-test-seed\/?$/.test(new URL(ctx.request.url).pathname)) {
    ctx.responseHeaders.set("Referrer-Policy", "no-referrer");
    ctx.responseHeaders.set("X-Robots-Tag", "noindex, nofollow");
  }
  return defaultStreamHandler(ctx);
});

export default createServerEntry({ fetch: createStartHandler(handler) });
