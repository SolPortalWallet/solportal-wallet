// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links Practice sender preview, shared by the operator seed
 * page and the Practice More page. Preview only: nothing is sealed,
 * signed, sent, or broadcast here, and there is no fee. Real prizes
 * stay flag-off until written NJ counsel clearance.
 */
import { useState } from "react";
import { giveawaySenderSummary, parseGiveawayPrizeSol } from "@/lib/vela/giveaway-practice";

const GOLD = "#e0b86a";
const FG = "#f5ead2";
const MUTED = "#cbb98f";

export function GiveawayPracticeSender() {
  const [prizeText, setPrizeText] = useState("0.010");
  const [reviewed, setReviewed] = useState(false);
  const prizeLamports = parseGiveawayPrizeSol(prizeText);
  return (
    <section
      style={{
        border: "1px solid rgba(224,184,106,0.55)",
        borderRadius: 20,
        padding: 20,
        background: "linear-gradient(180deg, rgba(224,184,106,0.10), rgba(0,0,0,0.42))",
        boxShadow: "0 18px 50px rgba(0,0,0,0.45)",
        color: FG,
        boxSizing: "border-box",
      }}
      aria-label="Practice sender"
    >
      <p style={{ color: GOLD, letterSpacing: 2, fontWeight: 800, margin: "0 0 6px", fontSize: 12 }}>
        SENDER · CREATE
      </p>
      <h2 style={{ fontSize: 32, lineHeight: 1.05, margin: "0 0 8px" }}>Seal a giveaway</h2>
      <p style={{ color: MUTED, lineHeight: 1.5, marginTop: 0 }}>
        Practice sender preview. You fund the prize in the real design. Entry is free. Nothing is signed or sent here.
      </p>
      <label htmlFor="giveaway-practice-prize" style={{ display: "block", fontWeight: 800, marginBottom: 10 }}>
        Prize amount (SOL)
      </label>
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
          minHeight: 56,
          borderRadius: 14,
          border: "1px solid rgba(224,184,106,0.65)",
          background: "rgba(0,0,0,0.45)",
          color: FG,
          padding: "0 14px",
          fontSize: 17,
          boxSizing: "border-box",
          marginBottom: 14,
        }}
      />
      {prizeLamports === null ? (
        <p role="alert" style={{ color: "#ff9d8a", lineHeight: 1.45, margin: "0 0 14px" }}>
          Enter 0.001 to 0.1 SOL.
        </p>
      ) : (
        <ul style={{ margin: "0 0 14px", paddingLeft: 20, lineHeight: 1.6, color: MUTED }}>
          {giveawaySenderSummary(prizeLamports).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <p style={{ color: MUTED, lineHeight: 1.45 }}>Check every line before you review. Practice only — no sign, no send, no broadcast.</p>
      <button
        type="button"
        disabled={prizeLamports === null}
        onClick={() => setReviewed(true)}
        style={{
          width: "100%",
          minHeight: 56,
          borderRadius: 16,
          border: `1px solid ${GOLD}`,
          background: prizeLamports === null ? "rgba(224,184,106,0.25)" : GOLD,
          color: prizeLamports === null ? FG : "#171006",
          fontSize: 18,
          fontWeight: 900,
          cursor: prizeLamports === null ? "not-allowed" : "pointer",
          opacity: prizeLamports === null ? 0.72 : 1,
        }}
      >
        {reviewed ? "Practice review only — nothing sealed" : "Review seal"}
      </button>
      {reviewed ? (
        <p role="status" aria-live="polite" style={{ color: GOLD, fontWeight: 800, lineHeight: 1.45 }}>
          Practice only. No prize was sealed, signed, or sent. Real prizes need written NJ counsel clearance first.
        </p>
      ) : null}
    </section>
  );
}
