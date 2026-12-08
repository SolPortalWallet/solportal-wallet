// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { isNewerBuild, markUpdateAvailable } from "@/lib/vela/chunk-reload";

const POLL_MS = 5 * 60_000;
const MIN_GAP_MS = 60_000;

/**
 * Light new-deploy check: asks /api/version every 5 minutes while the app is visible and when it
 * comes back to the foreground (at most once a minute). A different build shows the update bar.
 */
export function installUpdateCheck(): () => void {
  if (typeof window === "undefined") return () => {};
  const mine = typeof __SP_BUILD_ID__ === "string" ? __SP_BUILD_ID__ : "dev";
  if (mine === "dev") return () => {};
  let last = 0;
  let stopped = false;
  const check = async () => {
    if (stopped || document.visibilityState !== "visible" || Date.now() - last < MIN_GAP_MS) return;
    last = Date.now();
    try {
      const res = await fetch("/api/version", { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as { build?: unknown };
      if (isNewerBuild(mine, body.build)) {
        markUpdateAvailable();
        stopped = true;
      }
    } catch {
      /* offline or blocked: try again later */
    }
  };
  const onVisible = () => void check();
  const timer = window.setInterval(onVisible, POLL_MS);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  // First look shortly after start, off the critical path.
  const first = window.setTimeout(onVisible, 20_000);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    window.clearTimeout(first);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
  };
}
