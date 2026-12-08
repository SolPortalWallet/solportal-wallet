// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { chunkErrorText, importFresh } from "@/lib/vela/chunk-reload";

/** The mainnet module, loaded on demand behind the stale-deploy guard. */
export const loadMainnet = () => importFresh(() => import("@/lib/vela/mainnet"));

/** Readable error line for mainnet UI. Never throws, even when the mainnet chunk itself is gone. */
export async function mainnetErrText(error: unknown): Promise<string> {
  const friendly = chunkErrorText(error);
  if (friendly) return friendly;
  try {
    return (await loadMainnet()).errText(error);
  } catch (e) {
    return chunkErrorText(e) ?? (error instanceof Error ? error.message : String(error));
  }
}
