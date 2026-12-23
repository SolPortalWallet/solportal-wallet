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
import {
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  GIVEAWAY_WEIGHTED_BUCKETS,
  giveawayEntryWeight,
  type GiveawayRulesVersion,
} from "@/lib/vela/giveaway-odds";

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
 * Entry track 1-50. Weighted v2 (default, new seals): every dot can win,
 * shaded by its entry weight so late odds visibly jump. Legacy v1
 * envelopes keep the sealed truth: entries 1-29 dim (cannot win),
 * 30-50 gold (one sealed spot). `entered` is data-driven; omit it on
 * the sender, where no entries exist yet.
 */
export function GiveawayEntryTrack({
  entered,
  rulesVersion = GIVEAWAY_RULES_VERSION_WEIGHTED,
}: {
  entered?: number;
  rulesVersion?: GiveawayRulesVersion;
}) {
  const weighted = rulesVersion === GIVEAWAY_RULES_VERSION_WEIGHTED;
  return (
    <div aria-hidden="true">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 5, justifyContent: "center" }}>
        {Array.from({ length: 50 }, (_, i) => {
          const spot = i + 1;
          const canWin = weighted || spot >= 30;
          const isEntered = entered !== undefined && spot <= entered;
          const alpha = weighted
            ? 0.16 + 0.72 * (giveawayEntryWeight(spot) / 35)
            : canWin
              ? 0.85
              : 0;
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
                  : alpha > 0
                    ? `rgba(224,184,106,${alpha.toFixed(2)})`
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
          gap: 12,
          marginTop: 8,
          fontSize: 12,
          color: GIVEAWAY_MUTED,
        }}
      >
        {weighted ? (
          <>
            <span>Entry 1 can win</span>
            <span style={{ color: GIVEAWAY_GOLD, fontWeight: 700, textAlign: "right" }}>
              Odds rise as it fills · opens by 50
            </span>
          </>
        ) : (
          <>
            <span>1–29 cannot win</span>
            <span style={{ color: GIVEAWAY_GOLD, fontWeight: 700 }}>30–50 · one sealed spot</span>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Weighted sealed-spot odds table (Option 2): each % is the chance the
 * one sealed spot falls in that entry range. Bars scale to the 35% row.
 */
export function GiveawayOddsTable() {
  return (
    <div aria-label="Sealed spot odds">
      <p style={{ color: GIVEAWAY_GOLD, fontWeight: 800, margin: "0 0 10px", fontSize: 15 }}>
        Sealed spot odds
      </p>
      {GIVEAWAY_WEIGHTED_BUCKETS.map((bucket) => (
        <div
          key={bucket.min}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            marginBottom: 7,
            fontSize: 14,
            color: GIVEAWAY_MUTED,
          }}
        >
          <span style={{ width: 52, flexShrink: 0 }}>
            {bucket.min}–{bucket.max}
          </span>
          <span
            aria-hidden="true"
            style={{
              height: 12,
              borderRadius: 999,
              background: GIVEAWAY_GOLD,
              width: `${Math.max(3, (bucket.percent / 35) * 100)}%`,
              maxWidth: 190,
              minWidth: 10,
            }}
          />
          <span style={{ color: GIVEAWAY_FG, fontWeight: 800 }}>{bucket.percent}%</span>
        </div>
      ))}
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
