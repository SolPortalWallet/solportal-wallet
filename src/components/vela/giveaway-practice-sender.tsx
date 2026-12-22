// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links Practice sender preview, shared by the operator seed
 * page and the Practice More page. Preview only: nothing is sealed,
 * signed, sent, or broadcast here, and there is no fee. Real prizes
 * stay flag-off until written NJ counsel clearance. Redesign per
 * Joe-approved stills 2026-12-22: gold envelope emblem + flame
 * medallion, serif title, prize plaque ledger, entry track 1-50,
 * engraved gold #e0b86a.
 */
import { useState } from "react";
import { formatGiveawaySol, giveawaySenderSummary, parseGiveawayPrizeSol } from "@/lib/vela/giveaway-practice";
import {
  GiveawayEntryTrack,
  GiveawayEnvelopeEmblem,
  GiveawayFlameMedallion,
} from "@/components/vela/giveaway-emblem";
import {
  GIVEAWAY_FG as FG,
  GIVEAWAY_GOLD as GOLD,
  GIVEAWAY_MUTED as MUTED,
  GIVEAWAY_SERIF,
  giveawayPlaqueStyle,
  giveawayStampedButtonStyle,
} from "@/components/vela/giveaway-emblem-style";

export function GiveawayPracticeSender() {
  const [prizeText, setPrizeText] = useState("0.010");
  const [reviewed, setReviewed] = useState(false);
  const prizeLamports = parseGiveawayPrizeSol(prizeText);
  return (
    <section style={{ ...giveawayPlaqueStyle, color: FG }} aria-label="Practice sender">
      <div style={{ display: "flex", justifyContent: "center", gap: 14, alignItems: "center", marginBottom: 14 }}>
        <GiveawayFlameMedallion size={104} />
        <GiveawayEnvelopeEmblem size={104} />
      </div>
      <p style={{ color: GOLD, letterSpacing: 3, fontWeight: 800, margin: "0 0 6px", fontSize: 12, textAlign: "center" }}>
        SENDER · CREATE
      </p>
      <h2 style={{ ...GIVEAWAY_SERIF, fontSize: 34, lineHeight: 1.05, margin: "0 0 8px", textAlign: "center", fontWeight: 600 }}>
        Seal a giveaway
      </h2>
      <p style={{ color: FG, lineHeight: 1.5, margin: "0 0 2px", textAlign: "center", fontWeight: 700 }}>
        Practice only — no real money, no real prize.
      </p>
      <p style={{ color: MUTED, lineHeight: 1.5, margin: "0 0 18px", textAlign: "center" }}>
        Nothing here is signed or sent. Entry is free and the SolPortal fee is 0.
      </p>

      <label
        htmlFor="giveaway-practice-prize"
        style={{ display: "block", fontWeight: 800, marginBottom: 8, color: GOLD, letterSpacing: 2, fontSize: 12 }}
      >
        PRIZE AMOUNT (SOL)
      </label>
      <div style={{ position: "relative", marginBottom: 8 }}>
        <input
          id="giveaway-practice-prize"
          value={prizeText}
          onChange={(event) => {
            setPrizeText(event.target.value);
            setReviewed(false);
          }}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.010"
          style={{
            width: "100%",
            minHeight: 60,
            borderRadius: 14,
            border: "1px solid rgba(224,184,106,0.65)",
            background: "rgba(0,0,0,0.55)",
            color: FG,
            padding: "0 64px 0 16px",
            fontSize: 26,
            fontWeight: 800,
            boxSizing: "border-box",
          }}
        />
        <span
          aria-hidden="true"
          style={{ position: "absolute", right: 16, top: "50%", transform: "translateY(-50%)", color: GOLD, fontWeight: 800 }}
        >
          SOL
        </span>
      </div>
      <p style={{ color: MUTED, textAlign: "center", margin: "0 0 16px", fontSize: 14 }}>0.001 – 0.1 SOL · max $25</p>

      {prizeLamports === null ? (
        <p role="alert" style={{ color: "#ff9d8a", lineHeight: 1.45, margin: "0 0 14px", textAlign: "center" }}>
          Enter 0.001 to 0.1 SOL.
        </p>
      ) : (
        <div
          aria-label={`Prize ${formatGiveawaySol(prizeLamports)} SOL, SolPortal fee 0`}
          style={{
            border: "1px solid rgba(224,184,106,0.4)",
            borderRadius: 14,
            background: "rgba(0,0,0,0.35)",
            padding: "6px 14px",
            marginBottom: 16,
          }}
        >
          {giveawaySenderSummary(prizeLamports).map((line, i, all) => {
            const split = line.indexOf(": ");
            const label = split > 0 ? line.slice(0, split) : line;
            const value = split > 0 ? line.slice(split + 2) : "";
            return (
              <div
                key={line}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 16,
                  padding: "8px 0",
                  borderBottom: i < all.length - 1 ? "1px solid rgba(224,184,106,0.16)" : "none",
                  lineHeight: 1.4,
                }}
              >
                <span style={{ color: MUTED }}>{label}</span>
                <span style={{ color: FG, fontWeight: 700, textAlign: "right" }}>{value}</span>
              </div>
            );
          })}
        </div>
      )}

      <div style={{ marginBottom: 18 }}>
        <GiveawayEntryTrack />
        <p style={{ color: MUTED, lineHeight: 1.5, margin: "12px 0 0", fontSize: 14 }}>
          50 entries · secret spot 30–50, locked before entry 1. Entries 1–29 cannot win · entry is free.
          48-hour claim window · after entry 1, no cancel, no take-back.
        </p>
      </div>

      <button
        type="button"
        disabled={prizeLamports === null}
        onClick={() => setReviewed(true)}
        style={giveawayStampedButtonStyle(prizeLamports === null)}
      >
        {reviewed ? "Practice review only — nothing sealed" : "Review practice seal"}
      </button>
      {reviewed ? (
        <p role="status" aria-live="polite" style={{ color: GOLD, fontWeight: 800, lineHeight: 1.45, textAlign: "center" }}>
          Practice only. No prize was sealed, signed, or sent. Real prizes need written NJ counsel clearance first.
        </p>
      ) : (
        <p style={{ color: MUTED, lineHeight: 1.45, textAlign: "center", fontSize: 13, margin: "12px 0 0" }}>
          Real prizes need written NJ counsel clearance first.
        </p>
      )}
    </section>
  );
}
