// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links Practice sender preview, shared by the operator seed
 * page and the Practice More page. Preview only: nothing is sealed,
 * signed, sent, or broadcast here, and there is no fee. Real prizes
 * stay flag-off. Redesign per
 * Joe-approved stills 2026-12-22, header per Joe 2026-12-22 ("Get
 * rid of the gold envelope"): centered flame medallion only, serif
 * title, prize plaque ledger, entry track 1-50, engraved gold
 * #e0b86a. The envelope stays on the More card, entry surface and
 * OG banner.
 */
import { useState } from "react";
import { formatGiveawaySol, giveawaySenderSummary, parseGiveawayPrizeSol } from "@/lib/vela/giveaway-practice";
import { GiveawayEntryTrack, GiveawayOddsTable } from "@/components/vela/giveaway-emblem";
import { GiveawayDesign5Hero, GiveawayDesign5PrizeCard, GiveawayDesign5Rules, GiveawayDesign5SealButton, GiveawayDesign5Title } from "@/components/vela/giveaway-design5";
import {
  GIVEAWAY_FG as FG,
  GIVEAWAY_GOLD as GOLD,
  GIVEAWAY_MUTED as MUTED,
  giveawayPlaqueStyle,
} from "@/components/vela/giveaway-emblem-style";

export function GiveawayPracticeSender() {
  const [prizeText, setPrizeText] = useState("0.010");
  const [reviewed, setReviewed] = useState(false);
  const prizeLamports = parseGiveawayPrizeSol(prizeText);
  return (
    <section style={{ ...giveawayPlaqueStyle, color: FG }} aria-label="Practice sender">
      <GiveawayDesign5Hero />
      <GiveawayDesign5Title sub="Practice only — no real money, no real prize. Nothing here is signed or sent." />

      <GiveawayDesign5PrizeCard id="giveaway-practice-prize" value={prizeText} onChange={(v) => { setPrizeText(v); setReviewed(false); }} />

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

      <GiveawayDesign5Rules />
      <div style={{ marginBottom: 18 }}>
        <GiveawayEntryTrack />
        <div style={{ marginTop: 16 }}>
          <GiveawayOddsTable />
        </div>
        <p style={{ color: MUTED, lineHeight: 1.5, margin: "12px 0 0", fontSize: 14 }}>
          50 entries · one secret spot, locked before entry 1 · entry is free.
          48-hour claim window · after entry 1, no cancel, no take-back.
        </p>
      </div>

      <GiveawayDesign5SealButton disabled={prizeLamports === null} onClick={() => setReviewed(true)} label={reviewed ? "Practice review only — nothing sealed" : "Seal giveaway link"} />
      {reviewed ? (
        <p role="status" aria-live="polite" style={{ color: GOLD, fontWeight: 800, lineHeight: 1.45, textAlign: "center" }}>
          Practice only. No prize was sealed, signed, or sent.
        </p>
      ) : null}
    </section>
  );
}
