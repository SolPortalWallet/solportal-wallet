// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import type { ErrorComponentProps } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useEffect } from "react";
import { handleChunkError, isChunkLoadError, reloadNow } from "@/lib/vela/chunk-reload";

const FALLBACK_MESSAGE = "An unexpected error occurred. Try reloading the page.";

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return FALLBACK_MESSAGE;
}

export function AppErrorComponent({ error }: ErrorComponentProps) {
  // A route chunk that vanished in a deploy lands here, outside lazyWithReload:
  // the router's own code splitting is not wrapped by importFresh, and on
  // Telegram iOS this showed the raw "Importing a module script failed." with
  // no way out. Recover instead: one loop-guarded automatic reload, and a
  // Reload button when that guard (or a mid-send action) holds it back.
  // Wallet storage is never touched.
  const stale = isChunkLoadError(error);
  useEffect(() => {
    if (stale) handleChunkError(error);
  }, [stale, error]);

  if (stale) {
    return (
      <main
        className={
          "flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center " +
          "bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-50"
        }
      >
        <h1 className="text-lg font-semibold">SolPortal just updated</h1>
        <p className="max-w-md text-sm text-zinc-500 dark:text-zinc-400">
          This copy was from before the update. Reload to get the new one. Your wallet stays on this device.
        </p>
        <button
          type="button"
          onClick={reloadNow}
          className="mt-2 rounded-full bg-zinc-900 px-5 py-2.5 text-sm font-semibold text-zinc-50 dark:bg-zinc-50 dark:text-zinc-900"
        >
          Reload
        </button>
      </main>
    );
  }

  return (
    <main
      className={
        "flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center " +
        "bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-50"
      }
    >
      <span className="text-red-500" aria-hidden="true">
        <TriangleAlert className="size-10" strokeWidth={2} />
      </span>
      <h1 className="text-lg font-semibold">Something went wrong</h1>
      <p className="max-w-md text-sm break-words text-zinc-500 dark:text-zinc-400">
        {errorMessage(error)}
      </p>
    </main>
  );
}
