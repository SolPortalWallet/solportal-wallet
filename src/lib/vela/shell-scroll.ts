// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * iOS "header stuck under the status bar" guard for the wallet shell.
 *
 * The shell (`VelaApp`) is exactly one dynamic viewport tall and scrolls inside its own container,
 * so the document itself should never be scrolled. iOS Safari / Home Screen apps still scroll the
 * window when the keyboard opens (to keep the focused field visible) and sometimes leave it scrolled
 * after the keyboard closes. The whole shell is then shifted up and the sticky back bar sits under
 * the clock/battery, where it can't be tapped.
 *
 * This puts the window back at the top whenever the keyboard has closed (nothing editable focused)
 * and the window was left scrolled. Returns a cleanup function.
 */
export function shouldResetShellScroll(scrollY: number, activeTag: string | null | undefined, editable: boolean): boolean {
  if (scrollY <= 0) return false;
  const tag = (activeTag ?? "").toUpperCase();
  if (editable || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return false;
  return true;
}

export function installShellScrollReset(win: Window = window): () => void {
  let timer: number | undefined;
  const check = () => {
    win.clearTimeout(timer);
    // Let iOS finish its keyboard animation before deciding.
    timer = win.setTimeout(() => {
      const active = win.document.activeElement as HTMLElement | null;
      if (shouldResetShellScroll(win.scrollY, active?.tagName, Boolean(active?.isContentEditable))) {
        win.scrollTo(0, 0);
      }
    }, 120);
  };
  const vv = win.visualViewport;
  win.document.addEventListener("focusout", check);
  win.addEventListener("orientationchange", check);
  vv?.addEventListener("resize", check);
  return () => {
    win.clearTimeout(timer);
    win.document.removeEventListener("focusout", check);
    win.removeEventListener("orientationchange", check);
    vv?.removeEventListener("resize", check);
  };
}
