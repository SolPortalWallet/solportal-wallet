// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Copy text in a way that works on iOS Safari.
 *
 * iOS Safari only lets a page write to the clipboard (or open a window) while it is still handling
 * the user's tap. Any `await` before the write (loading a module, a fetch, unsealing a secret) ends
 * that window and the write fails silently. So:
 *
 * - copyTextNow(text) must be CALLED synchronously from the click handler, with the text in hand.
 *   It starts navigator.clipboard.writeText right away and falls back to a hidden <textarea> +
 *   document.execCommand("copy") (with the iOS selection-range trick).
 * - copyTextLater(get) is for text that needs async work first (a sealed saved link). It hands the
 *   clipboard a ClipboardItem holding a Promise, which Safari accepts inside the tap and resolves later.
 * - When both fail, the caller shows the text in a visible, selectable box with Copy and Share.
 *
 * Pure apart from browserCopyEnv(): tests pass a fake env.
 */

export type ClipboardLike = {
  writeText?: (text: string) => Promise<void>;
  write?: (items: unknown[]) => Promise<void>;
};

export type CopyEnv = {
  clipboard?: ClipboardLike | null;
  /** Synchronous textarea + execCommand("copy") fallback. Returns whether the browser said it copied. */
  execCopy?: ((text: string) => boolean) | null;
  /** Builds a ClipboardItem from a mime → Promise<Blob> map, when the browser has ClipboardItem. */
  makeItem?: ((data: Record<string, Promise<Blob>>) => unknown) | null;
  makeBlob?: (text: string) => Blob;
};

export type CopyLaterResult = { ok: true; text: string } | { ok: false; text: string | null; error?: unknown };

/** Hidden-textarea copy. Works in older Safari and when the async Clipboard API is refused. */
export function execCommandCopy(text: string, doc: Document = document): boolean {
  if (!doc?.body || typeof doc.execCommand !== "function") return false;
  const ta = doc.createElement("textarea");
  ta.value = text;
  // 16px stops iOS from zooming; readonly + contentEditable lets iOS select without the keyboard.
  ta.setAttribute("readonly", "");
  ta.contentEditable = "true";
  ta.style.position = "fixed";
  ta.style.top = "0";
  ta.style.left = "0";
  ta.style.opacity = "0";
  ta.style.fontSize = "16px";
  ta.style.pointerEvents = "none";
  doc.body.appendChild(ta);
  const sel = typeof doc.getSelection === "function" ? doc.getSelection() : null;
  const previous = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
  let ok = false;
  try {
    ta.focus({ preventScroll: true });
    // iOS ignores select(); it needs a real range on the node plus setSelectionRange.
    if (sel && typeof doc.createRange === "function") {
      const range = doc.createRange();
      range.selectNodeContents(ta);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = doc.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    ta.remove();
    if (sel) {
      sel.removeAllRanges();
      if (previous) sel.addRange(previous);
    }
  }
  return ok;
}

export function browserCopyEnv(): CopyEnv {
  const nav = typeof navigator !== "undefined" ? navigator : null;
  const clipboard = (nav?.clipboard ?? null) as ClipboardLike | null;
  const Item = typeof ClipboardItem !== "undefined" ? ClipboardItem : null;
  return {
    clipboard,
    execCopy: typeof document !== "undefined" ? (text) => execCommandCopy(text, document) : null,
    makeItem: Item ? (data) => new Item(data) : null,
    makeBlob: (text) => new Blob([text], { type: "text/plain" }),
  };
}

function fallback(text: string, env: CopyEnv): boolean {
  try {
    return Boolean(env.execCopy?.(text));
  } catch {
    return false;
  }
}

/**
 * Copies `text`. CALL IT SYNCHRONOUSLY inside the tap handler (no await before it): the clipboard
 * write starts before this returns. Resolves true when a method reports success.
 */
export function copyTextNow(text: string, env: CopyEnv = browserCopyEnv()): Promise<boolean> {
  const writeText = env.clipboard?.writeText;
  if (typeof writeText === "function") {
    let pending: Promise<void>;
    try {
      pending = writeText.call(env.clipboard, text);
    } catch {
      return Promise.resolve(fallback(text, env));
    }
    return Promise.resolve(pending).then(
      () => true,
      () => fallback(text, env),
    );
  }
  return Promise.resolve(fallback(text, env));
}

/**
 * Copies text that is still being worked out (e.g. unsealing a saved link). CALL IT SYNCHRONOUSLY
 * inside the tap: it calls get() and hands the clipboard a ClipboardItem with the pending text, which
 * Safari accepts inside the gesture. Without ClipboardItem it awaits the text and tries writeText
 * (fine on desktop browsers). Always resolves with the text when get() worked, so a failed copy can
 * still show it for a second tap.
 */
export function copyTextLater(get: () => Promise<string>, env: CopyEnv = browserCopyEnv()): Promise<CopyLaterResult> {
  let textPromise: Promise<string>;
  try {
    textPromise = Promise.resolve(get());
  } catch (error) {
    return Promise.resolve({ ok: false, text: null, error });
  }
  // Observe the text separately so a failed get() is reported as such, not as a clipboard failure.
  const settled = textPromise.then(
    (text) => ({ text, error: null as unknown }),
    (error: unknown) => ({ text: null as string | null, error }),
  );

  const write = env.clipboard?.write;
  if (typeof write === "function" && env.makeItem && env.makeBlob) {
    const makeBlob = env.makeBlob;
    let started: Promise<void>;
    try {
      const blob = textPromise.then((t) => makeBlob(t));
      blob.catch(() => undefined); // reported through `settled`; don't leave it unhandled
      const item = env.makeItem({ "text/plain": blob });
      started = Promise.resolve(write.call(env.clipboard, [item]));
    } catch {
      started = Promise.reject(new Error("ClipboardItem refused"));
    }
    return started.then(
      async () => {
        const s = await settled;
        return s.text !== null ? { ok: true as const, text: s.text } : { ok: false as const, text: null, error: s.error };
      },
      async () => {
        const s = await settled;
        if (s.text === null) return { ok: false as const, text: null, error: s.error };
        return (await copyTextNow(s.text, env)) ? { ok: true as const, text: s.text } : { ok: false as const, text: s.text };
      },
    );
  }

  return settled.then(async (s) => {
    if (s.text === null) return { ok: false as const, text: null, error: s.error };
    return (await copyTextNow(s.text, env)) ? { ok: true as const, text: s.text } : { ok: false as const, text: s.text };
  });
}

/** Native share sheet (iOS/Android). False when there is none or the user cancelled. */
export async function shareText(text: string, title?: string, nav: Pick<Navigator, "share"> | null = typeof navigator !== "undefined" ? navigator : null): Promise<boolean> {
  if (!nav || typeof nav.share !== "function") return false;
  try {
    await nav.share(title ? { title, text } : { text });
    return true;
  } catch {
    return false;
  }
}

export function canShare(nav: Pick<Navigator, "share"> | null = typeof navigator !== "undefined" ? navigator : null): boolean {
  return Boolean(nav && typeof nav.share === "function");
}
