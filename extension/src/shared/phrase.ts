// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Recovery-phrase text normalisation (lowercase, single spaces). No key code: the backup quiz uses it too. */
export function normalizePhrase(phrase: string): string {
  return phrase.trim().toLowerCase().split(/\s+/).join(" ");
}
