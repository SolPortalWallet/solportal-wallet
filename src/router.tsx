// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createRouter } from "@tanstack/react-router";
import { AppErrorComponent } from "@/lib/error-component";
import { createRequestCspNonce } from "@/lib/csp-nonce";
import { previewPathRewrite } from "@/lib/preview-path-prefix";
import { installChunkReloadGuard } from "@/lib/vela/chunk-reload";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  // Client: stale-deploy guard before the router loads any route chunk. The
  // root route's effect installs it too (idempotent), but that is too late
  // for a chunk that fails on first navigation.
  installChunkReloadGuard();
  // Server: a fresh per-request CSP nonce, sent in this response's CSP header (src/lib/csp-nonce.ts).
  const nonce = createRequestCspNonce();
  return createRouter({
    routeTree,
    rewrite: previewPathRewrite(),
    defaultErrorComponent: AppErrorComponent,
    ...(nonce ? { ssr: { nonce } } : {}),
  });
}
