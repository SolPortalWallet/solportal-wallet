// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Per-request CSP nonce for server-rendered HTML (scripts/security-headers.mjs).
 *
 * On the server every router is created for one request, so getRouter() takes a fresh nonce from here
 * and hands it to the router (ssr.nonce). TanStack then puts it on every inline and bootstrap script it
 * renders, plus a <meta property="csp-nonce"> the client router reads back. src/server.ts sends the
 * matching Content-Security-Policy header with the HTML that router renders. On the client this is a
 * no-op: the router reads the nonce from that meta tag itself.
 */
import { createIsomorphicFn } from "@tanstack/react-start";
import { generateCspNonce } from "../../scripts/security-headers.mjs";

export const createRequestCspNonce = createIsomorphicFn()
  .server((): string | undefined => generateCspNonce())
  .client((): string | undefined => undefined);
