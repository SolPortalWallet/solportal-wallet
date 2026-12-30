// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Design 5 Premium Cards (Joe pick 2026-12-30, final-design-5):
 * sealed-envelope Solomon hero, prize card with amount chips, four rule
 * rows. Presentation only — prize state, totals, odds, rules and the
 * two-step seal stay with the sender components.
 */
import { useState, type ReactNode } from "react";
import { GIVEAWAY_FG as FG, GIVEAWAY_GOLD as GOLD, GIVEAWAY_MUTED as MUTED, GIVEAWAY_SERIF } from "@/components/vela/giveaway-emblem-style";

const CHIPS = ["0.001", "0.01", "0.05", "0.1"];
const RULES: Array<{ badge: string; title: string; sub: string; detail: string }> = [
  { badge: "0", title: "Fee 0", sub: "Winner gets the full prize — pays $0", detail: "SolPortal charges no fee on Giveaway Links. The winner receives the full prize amount." },
  { badge: "$0", title: "Free entry", sub: "Entry pays $0 · entry 1 can win", detail: "Anyone with the link can enter free. One secret spot out of 50 opens the prize, locked before entry 1." },
  { badge: "🔒", title: "No take-back after entry 1", sub: "Once entry 1 is in, it stays sealed", detail: "After the first entry the prize cannot be cancelled or taken back. Check the prize before you seal." },
  { badge: "◷", title: "48h claim", sub: "Winner has 48 hours to claim", detail: "The winner has 48 hours to claim the full prize to their own Solana address." },
];

export function GiveawayDesign5Hero() {
  return (
    <div aria-hidden="true" style={{ position: "relative", margin: "4px 6px 18px" }}>
      <div style={{ position: "absolute", inset: "10px -6px -6px", borderRadius: 18, border: "1px solid rgba(224,184,106,0.35)", transform: "rotate(-2deg)", background: "rgba(0,0,0,0.35)" }} />
      <div style={{ position: "absolute", inset: "6px 10px auto", height: 26, borderRadius: 14, border: "1px solid rgba(224,184,106,0.35)", transform: "rotate(1.5deg)", background: "rgba(0,0,0,0.35)" }} />
      <div style={{ position: "relative", borderRadius: 18, border: `1px solid ${GOLD}`, background: "linear-gradient(180deg,#2a1e0d,#120d06)", padding: "14px 16px 12px", textAlign: "center", overflow: "hidden" }}>
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(155deg,transparent 49.6%,rgba(224,184,106,0.55) 50%,transparent 50.4%),linear-gradient(-155deg,transparent 49.6%,rgba(224,184,106,0.55) 50%,transparent 50.4%)", backgroundSize: "100% 46%", backgroundRepeat: "no-repeat", pointerEvents: "none" }} />
        <p style={{ color: FG, letterSpacing: 4, fontWeight: 800, fontSize: 12, margin: "0 0 10px", position: "relative" }}>SEALED GIVEAWAY</p>
        <img src="/ecosystem-solomon.svg" alt="" draggable={false} style={{ width: 104, height: 104, objectFit: "cover", objectPosition: "50% 22%", borderRadius: "50%", border: `3px solid ${GOLD}`, boxShadow: "0 0 0 5px rgba(224,184,106,0.25),0 0 32px rgba(224,184,106,0.35)", position: "relative", display: "block", margin: "0 auto" }} />
        <p style={{ color: GOLD, letterSpacing: 3, fontWeight: 700, fontSize: 11, margin: "10px 0 0", position: "relative" }}>ONE LINK · ONE WINNER</p>
        {["8px auto auto 10px", "8px 10px auto auto", "auto auto 8px 10px", "auto 10px 8px auto"].map((inset) => (
          <span key={inset} style={{ position: "absolute", inset, width: 14, height: 14, borderRadius: "50%", background: "radial-gradient(circle at 35% 35%,#ffe9b8,#b98a3e)", border: "1px solid rgba(0,0,0,0.5)" }} />
        ))}
      </div>
    </div>
  );
}

export function GiveawayDesign5Title({ sub }: { sub: string }) {
  return (
    <>
      <h2 style={{ ...GIVEAWAY_SERIF, fontSize: 38, lineHeight: 1.05, margin: "0 0 6px", textAlign: "center", fontWeight: 600, color: FG }}>
        Seal a <span style={{ color: GOLD }}>giveaway</span>
      </h2>
      <p style={{ color: MUTED, lineHeight: 1.5, margin: "0 0 18px", textAlign: "center" }}>{sub}</p>
    </>
  );
}

export function GiveawayDesign5PrizeCard({
  id, value, onChange, children,
}: { id: string; value: string; onChange: (v: string) => void; children?: ReactNode }) {
  return (
    <div style={{ border: `1px solid ${GOLD}`, borderRadius: 20, background: "linear-gradient(180deg,#1d1509,#0d0a05)", padding: "16px 16px 14px", marginBottom: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
        <label htmlFor={id} style={{ color: GOLD, letterSpacing: 2, fontWeight: 800, fontSize: 12 }}>PRIZE AMOUNT</label>
        <span style={{ background: GOLD, color: "#1a1206", borderRadius: 999, padding: "5px 12px", fontWeight: 900, fontSize: 12 }}>MAX $25 / DROP</span>
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginTop: 8 }}>
        <input
          id={id} value={value} onChange={(e) => onChange(e.target.value)} inputMode="decimal" autoComplete="off" placeholder="0.001"
          aria-label="Prize amount in SOL, 0.001 to 0.1"
          style={{ width: "100%", minWidth: 0, background: "transparent", border: "none", outline: "none", color: FG, fontSize: 44, fontWeight: 800, padding: 0, ...GIVEAWAY_SERIF }}
        />
        <span aria-hidden="true" style={{ color: GOLD, fontWeight: 800, fontSize: 20, ...GIVEAWAY_SERIF }}>SOL</span>
      </div>
      <p style={{ color: MUTED, margin: "2px 0 12px", fontSize: 14 }}>Choose 0.001–0.1 SOL · max $25</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 8 }}>
        {CHIPS.map((chip) => {
          const active = value === chip;
          return (
            <button key={chip} type="button" aria-pressed={active} onClick={() => onChange(chip)}
              style={{ minHeight: 44, borderRadius: 999, cursor: "pointer", fontWeight: 800, fontSize: 15, border: `1px solid ${GOLD}`, background: active ? GOLD : "rgba(0,0,0,0.4)", color: active ? "#1a1206" : FG }}>
              {chip}{active ? " ✓" : ""}
            </button>
          );
        })}
      </div>
      {children}
    </div>
  );
}

export function GiveawayDesign5Rules() {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div style={{ display: "grid", gap: 10, marginBottom: 16 }}>
      {RULES.map((rule) => (
        <div key={rule.title} style={{ border: "1px solid rgba(224,184,106,0.55)", borderRadius: 16, background: "rgba(0,0,0,0.4)" }}>
          <button type="button" aria-expanded={open === rule.title} onClick={() => setOpen(open === rule.title ? null : rule.title)}
            style={{ width: "100%", display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", background: "transparent", border: "none", cursor: "pointer", textAlign: "left", boxSizing: "border-box" }}>
            <span aria-hidden="true" style={{ width: 40, height: 40, flexShrink: 0, borderRadius: "50%", border: `1px solid ${GOLD}`, color: GOLD, display: "grid", placeItems: "center", fontWeight: 900, fontSize: 14 }}>{rule.badge}</span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", color: FG, fontWeight: 800, fontSize: 16 }}>{rule.title}</span>
              <span style={{ display: "block", color: MUTED, fontSize: 13, lineHeight: 1.4 }}>{rule.sub}</span>
            </span>
            <span aria-hidden="true" style={{ width: 30, height: 30, flexShrink: 0, borderRadius: "50%", border: `1px solid ${GOLD}`, color: GOLD, display: "grid", placeItems: "center", fontWeight: 900 }}>{open === rule.title ? "⌄" : "›"}</span>
          </button>
          {open === rule.title ? <p style={{ color: MUTED, fontSize: 13, lineHeight: 1.55, margin: 0, padding: "0 14px 12px 66px" }}>{rule.detail}</p> : null}
        </div>
      ))}
    </div>
  );
}

export function GiveawayDesign5SealButton({ disabled, busy, onClick, label = "Seal giveaway link" }: { disabled?: boolean; busy?: boolean; onClick: () => void; label?: string }) {
  return (
    <>
      <button type="button" disabled={disabled} onClick={onClick}
        style={{ width: "100%", minHeight: 62, borderRadius: 999, border: "none", cursor: disabled ? "default" : "pointer", background: disabled ? "rgba(224,184,106,0.35)" : "linear-gradient(180deg,#f3d894,#d9ae5f)", color: "#1a1206", fontSize: 19, fontWeight: 900, display: "flex", alignItems: "center", justifyContent: "center", gap: 14, boxSizing: "border-box" }}>
        {busy ? "Sealing…" : label}
        <span aria-hidden="true" style={{ width: 36, height: 36, borderRadius: "50%", background: "#1a1206", color: GOLD, display: "grid", placeItems: "center", fontSize: 18 }}>→</span>
      </button>
      <p style={{ color: MUTED, fontSize: 13, lineHeight: 1.5, textAlign: "center", margin: "10px 0 0" }}>Check the prize and terms before you seal. Terms apply.</p>
    </>
  );
}
