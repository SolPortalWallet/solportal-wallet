// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createRouter } from "@tanstack/react-router";
import { AppErrorComponent } from "@/lib/error-component";
import { createRequestCspNonce } from "@/lib/csp-nonce";
import { previewPathRewrite } from "@/lib/preview-path-prefix";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  // Server: a fresh per-request CSP nonce, sent in this response's CSP header (src/lib/csp-nonce.ts).
  const nonce = createRequestCspNonce();
  return createRouter({
    routeTree,
    rewrite: previewPathRewrite(),
    defaultErrorComponent: AppErrorComponent,
    ...(nonce ? { ssr: { nonce } } : {}),
  });
}
