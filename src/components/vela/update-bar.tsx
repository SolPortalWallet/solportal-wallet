// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useSyncExternalStore } from "react";
import { RefreshCw } from "lucide-react";
import { getUpdateSnapshot, reloadNow, subscribeUpdate } from "@/lib/vela/chunk-reload";

const SERVER_SNAPSHOT = { state: "none" as const, busy: false };

/**
 * Thin bar at the top of the app when a newer deploy is live.
 * "available": the version check saw a new build. "required": a chunk failed to load and an
 * automatic reload wasn't safe (a send/swap/incinerate was in flight, or one already ran just now).
 * Reload stays disabled while a transaction is signing or sending.
 */
export function UpdateBar() {
  const { state, busy } = useSyncExternalStore(subscribeUpdate, getUpdateSnapshot, () => SERVER_SNAPSHOT);
  if (state === "none") return null;
  const required = state === "required";
  return (
    <div className="absolute inset-x-0 top-0 z-[60] px-3 pt-[max(env(safe-area-inset-top),0.5rem)]" role="status">
      <button
        type="button"
        onClick={reloadNow}
        disabled={busy}
        className={`flex w-full items-center justify-between gap-3 rounded-control border px-3 py-2 text-left text-sm shadow-lg backdrop-blur disabled:opacity-70 ${
          required ? "border-[#e0b86a]/60 bg-[#1a160f]/95 text-[#f1d9a6]" : "border-line bg-surface/95 text-fg"
        }`}
      >
        <span className="min-w-0">{required ? "SolPortal updated. Reload to continue" : "Update available. Tap to reload"}</span>
        <span className="flex shrink-0 items-center gap-1.5 font-semibold text-[#e0b86a]">
          <RefreshCw className={`size-4 ${busy ? "animate-spin" : ""}`} aria-hidden />
          {busy ? "Finishing…" : "Reload"}
        </span>
      </button>
    </div>
  );
}
