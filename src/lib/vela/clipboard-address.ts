// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Tap-only clipboard read for PUBLIC address/contract fields.
 * Callers must invoke this directly from an explicit Paste tap. It never
 * logs, stores, tracks or sends clipboard text; success only returns one
 * bounded token for the caller to put in its field. Existing field
 * validation still decides whether it is a real address.
 */
export const CLIPBOARD_ADDRESS_MAX = 128;
export const CLIPBOARD_PASTE_FALLBACK = "Couldn't read the clipboard. Long-press the box and tap Paste.";

export type ClipboardAddressResult =
  | { ok: true; value: string }
  | { ok: false; message: string };

export function checkedClipboardAddress(raw: unknown): ClipboardAddressResult {
  if (typeof raw !== "string") return { ok: false, message: CLIPBOARD_PASTE_FALLBACK };
  // Bound before trimming/regex work: a copied page is not an address.
  if (raw.length > 512) return { ok: false, message: "That clipboard text is too long for an address." };
  const value = raw.trim();
  if (!value) return { ok: false, message: "Clipboard is empty. Copy an address first." };
  if (value.length > CLIPBOARD_ADDRESS_MAX) return { ok: false, message: "That clipboard text is too long for an address." };
  // One public address only: internal whitespace/newlines/control bytes
  // can be a phrase, a memo, or several addresses. Never guess which part.
  if (/[\s\p{Cc}]/u.test(value)) {
    return { ok: false, message: "Copy one public address only, then tap Paste." };
  }
  return { ok: true, value };
}

export async function readClipboardAddress(
  readText: (() => Promise<string>) | null | undefined,
): Promise<ClipboardAddressResult> {
  if (typeof readText !== "function") return { ok: false, message: CLIPBOARD_PASTE_FALLBACK };
  try {
    return checkedClipboardAddress(await readText());
  } catch {
    return { ok: false, message: CLIPBOARD_PASTE_FALLBACK };
  }
}
