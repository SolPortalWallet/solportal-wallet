// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/** Decorative video may fetch only when motion and data both allow it. */
export function dragonVideoAllowed(reducedMotion: boolean, saveData: boolean): boolean {
  return !reducedMotion && !saveData;
}
