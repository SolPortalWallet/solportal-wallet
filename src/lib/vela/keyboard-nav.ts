// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * Bottom-nav keyboard guard for the wallet shell.
 *
 * The shell hides the bottom nav while the iOS keyboard is open, otherwise it
 * ghosts above the keys. The old check trusted `visualViewport.height` alone:
 * iOS (Safari and Home Screen apps) sometimes never restores that height — or
 * never fires the resize — after the keyboard closes, so the nav stayed hidden
 * for the rest of the session and the user was stranded on one page (Joe,
 * 2026-12-20: More page with no bottom nav after unlocking).
 *
 * Rule: the keyboard only counts as open while an editable field is actually
 * focused and the visual viewport is shrunk. No editable focus means the nav
 * always comes back, whatever the viewport numbers say. Pinch zoom also
 * shrinks the visual viewport; that is not a keyboard and must not hide it.
 */
export interface KeyboardViewport {
  visualHeight: number | null | undefined;
  innerHeight: number | null | undefined;
  scale?: number | null | undefined;
  editableFocused: boolean;
}

export function isKeyboardOpen({ visualHeight, innerHeight, scale, editableFocused }: KeyboardViewport): boolean {
  if (!editableFocused) return false;
  if (typeof scale === "number" && scale > 1.01) return false;
  if (!visualHeight || !innerHeight || innerHeight <= 0) return false;
  return visualHeight < innerHeight * 0.75;
}

function editableFocused(doc: Document): boolean {
  const active = doc.activeElement as HTMLElement | null;
  if (!active) return false;
  const tag = active.tagName.toUpperCase();
  return Boolean(active.isContentEditable) || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Report keyboard open/closed to the shell. Rechecks on visual-viewport
 * resize/scroll and on focus moving in or out of a field, so a viewport that
 * never restores after the keyboard closes cannot strand the nav: losing
 * editable focus is enough to bring it back. Returns a cleanup function.
 */
export function installKeyboardNav(onChange: (open: boolean) => void, win: Window = window): () => void {
  let timer: number | undefined;
  const check = () => {
    const vv = win.visualViewport;
    onChange(
      isKeyboardOpen({
        visualHeight: vv?.height,
        innerHeight: win.innerHeight,
        scale: vv?.scale,
        editableFocused: editableFocused(win.document),
      }),
    );
  };
  // Focus moves between fields (and iOS keyboard animations) settle first,
  // so the nav does not flicker while the user is still typing.
  const checkSoon = () => {
    win.clearTimeout(timer);
    timer = win.setTimeout(check, 120);
  };
  check();
  const vv = win.visualViewport;
  vv?.addEventListener("resize", check);
  vv?.addEventListener("scroll", checkSoon);
  win.document.addEventListener("focusin", checkSoon);
  win.document.addEventListener("focusout", checkSoon);
  win.addEventListener("orientationchange", checkSoon);
  return () => {
    win.clearTimeout(timer);
    vv?.removeEventListener("resize", check);
    vv?.removeEventListener("scroll", checkSoon);
    win.document.removeEventListener("focusin", checkSoon);
    win.document.removeEventListener("focusout", checkSoon);
    win.removeEventListener("orientationchange", checkSoon);
  };
}
