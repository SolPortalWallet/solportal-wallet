// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links redesign primitives (Joe-approved stills 2026-12-22).
 * The gold envelope emblem Joe pointed at ("This") stays on the entry
 * surface and OG banner, preserved, never redrawn; the More card moved
 * to Joe's ticket-and-chest emblem (public/more-art/giveaway.svg) the
 * same evening. The flame medallion is the real SolPortal mark.
 * Engraved gold #e0b86a only; Practice/flag-off surfaces.
 */
import { GIVEAWAY_FG, GIVEAWAY_GOLD, GIVEAWAY_MUTED } from "@/components/vela/giveaway-emblem-style";

/** Existing gold envelope emblem (entry surface; More card has its own). */
export function GiveawayEnvelopeEmblem({ size = 132 }: { size?: number }) {
  return (
    <img
      src="/more-art/claimlinks.webp"
      alt=""
      aria-hidden
      draggable={false}
      width={size}
      height={size}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.22),
        border: `2px solid ${GIVEAWAY_GOLD}`,
        boxShadow: "0 0 0 5px rgba(0,0,0,0.55), 0 0 0 6px rgba(224,184,106,0.45), 0 18px 44px rgba(0,0,0,0.6)",
        objectFit: "cover",
        display: "block",
      }}
    />
  );
}

/** Real SolPortal flame medallion, circular crop as in the stills. */
export function GiveawayFlameMedallion({ size = 132 }: { size?: number }) {
  return (
    <img
      src="/solportal-mark.jpg"
      alt=""
      aria-hidden
      draggable={false}
      width={size}
      height={size}
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        border: `2px solid ${GIVEAWAY_GOLD}`,
        boxShadow: "0 0 0 5px rgba(0,0,0,0.55), 0 0 0 6px rgba(224,184,106,0.45), 0 18px 44px rgba(0,0,0,0.6)",
        objectFit: "cover",
        display: "block",
      }}
    />
  );
}

/**
 * Entry track 1-50: entries 1-29 dim (cannot win), 30-50 gold (one
 * sealed spot). `entered` is data-driven; omit it on the sender, where
 * no entries exist yet.
 */
export function GiveawayEntryTrack({ entered }: { entered?: number }) {
  return (
    <div aria-hidden="true">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 5, justifyContent: "center" }}>
        {Array.from({ length: 50 }, (_, i) => {
          const spot = i + 1;
          const canWin = spot >= 30;
          const isEntered = entered !== undefined && spot <= entered;
          return (
            <span
              key={spot}
              style={{
                width: 9,
                height: 9,
                borderRadius: "50%",
                border: `1px solid ${canWin ? GIVEAWAY_GOLD : "rgba(224,184,106,0.4)"}`,
                background: isEntered
                  ? GIVEAWAY_FG
                  : canWin
                    ? "rgba(224,184,106,0.85)"
                    : "transparent",
                boxSizing: "border-box",
              }}
            />
          );
        })}
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          marginTop: 8,
          fontSize: 12,
          color: GIVEAWAY_MUTED,
        }}
      >
        <span>1–29 cannot win</span>
        <span style={{ color: GIVEAWAY_GOLD, fontWeight: 700 }}>30–50 · one sealed spot</span>
      </div>
    </div>
  );
}

export function GiveawayPracticePill() {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        border: `1px solid ${GIVEAWAY_GOLD}`,
        borderRadius: 999,
        padding: "5px 12px",
        fontSize: 11,
        fontWeight: 800,
        letterSpacing: 2,
        color: GIVEAWAY_GOLD,
        background: "rgba(0,0,0,0.45)",
        whiteSpace: "nowrap",
      }}
    >
      <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: "50%", background: GIVEAWAY_GOLD }} />
      PRACTICE
    </span>
  );
}
