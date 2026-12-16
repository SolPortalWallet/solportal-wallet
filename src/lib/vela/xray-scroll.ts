// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/** Sticky 64px header plus breathing room; matches the anchor's scroll-mt-20. */
export const XRAY_SCROLL_OFFSET = 80;

export type XrayScrollState =
  | { kind: "idle" | "loading" | "done" }
  | { kind: "error"; address?: string };

/**
 * Where a scan transition should take the page. Loading and done go to the
 * scan below the hero; an error that came back from a request (it carries
 * the scanned address) returns to the form so the message and Retry are on
 * screen. A locally invalid address has no scanned address: no jump, the
 * user still has typing to do right where they are.
 */
export function xrayScrollTarget(state: XrayScrollState): "results" | "form" | null {
  if (state.kind === "loading" || state.kind === "done") return "results";
  if (state.kind === "error" && state.address) return "form";
  return null;
}

/** Measured window position for an anchor, never above the page top. */
export function xrayScrollTop(anchorViewportTop: number, scrollY: number, offset = XRAY_SCROLL_OFFSET): number {
  return Math.max(0, anchorViewportTop + scrollY - offset);
}

export function xrayScrollBehavior(reducedMotion: boolean): ScrollBehavior {
  return reducedMotion ? "auto" : "smooth";
}
