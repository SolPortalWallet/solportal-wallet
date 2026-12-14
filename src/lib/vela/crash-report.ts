// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { scrubSecrets } from "@/lib/vela/claim-scrub";
import { recordSafeError } from "@/lib/vela/report-problem";

/** Sends uncaught browser errors to /api/client-error (shows in Vercel logs). */
export function installCrashReporter(): void {
  if (typeof window === "undefined" || (window as { __spCrash?: boolean }).__spCrash) return;
  (window as { __spCrash?: boolean }).__spCrash = true;
  let sent = 0;
  const send = (message: string, stack?: string) => {
    if (sent++ > 10) return;
    // Never report a URL fragment or anything shaped like a claim secret.
    const payload = JSON.stringify({ message: scrubSecrets(message), stack: stack ? scrubSecrets(stack) : stack, url: location.pathname });
    try {
      if (!navigator.sendBeacon?.("/api/client-error", payload)) {
        void fetch("/api/client-error", { method: "POST", body: payload, keepalive: true });
      }
    } catch {
      /* ignore */
    }
  };
  window.addEventListener("error", (event) => { recordSafeError("uncaught-error", location.pathname); send(String(event.message), event.error instanceof Error ? event.error.stack : undefined); });
  window.addEventListener("unhandledrejection", (event) => {
    recordSafeError("unhandled-rejection", location.pathname);
    const reason = event.reason as unknown;
    send(reason instanceof Error ? reason.message : String(reason), reason instanceof Error ? reason.stack : undefined);
  });
}
