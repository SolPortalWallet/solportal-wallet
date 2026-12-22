// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Giveaway Links redesign tokens/styles (engraved gold #e0b86a). */
import type { CSSProperties } from "react";

export const GIVEAWAY_GOLD = "#e0b86a";
export const GIVEAWAY_FG = "#f5ead2";
export const GIVEAWAY_MUTED = "#cbb98f";
export const GIVEAWAY_SERIF: CSSProperties = { fontFamily: "Georgia, 'Times New Roman', serif" };

export const giveawayPlaqueStyle: CSSProperties = {
  border: "1px solid rgba(224,184,106,0.55)",
  borderRadius: 20,
  padding: 20,
  background: "linear-gradient(180deg, rgba(224,184,106,0.10), rgba(0,0,0,0.42))",
  boxShadow: "inset 0 1px 0 rgba(245,234,210,0.18), inset 0 0 0 1px rgba(0,0,0,0.55), 0 18px 50px rgba(0,0,0,0.45)",
  boxSizing: "border-box",
};

/** Stamped-metal gold button (dark bronze edge, inner line, top highlight). */
export function giveawayStampedButtonStyle(disabled: boolean): CSSProperties {
  return {
    width: "100%",
    minHeight: 56,
    borderRadius: 16,
    border: "1px solid #6b4d16",
    background: disabled
      ? "linear-gradient(180deg, rgba(224,184,106,0.35), rgba(224,184,106,0.18))"
      : "linear-gradient(180deg, #f3d894 0%, #e0b86a 52%, #b98a3e 100%)",
    boxShadow: disabled
      ? "none"
      : "inset 0 1px 0 rgba(255,248,225,0.9), inset 0 -2px 0 rgba(107,77,22,0.65), 0 10px 26px rgba(0,0,0,0.5)",
    color: disabled ? GIVEAWAY_FG : "#171006",
    fontSize: 18,
    fontWeight: 900,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.72 : 1,
    boxSizing: "border-box",
  };
}

