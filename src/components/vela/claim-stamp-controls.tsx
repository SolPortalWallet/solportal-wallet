// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Design 5 (Joe-picked 2026-12-31): postmark stamp rail + engraved tickets.
 * Presentation only — every tap still runs the existing claim handlers.
 * BTC stamp is gated SOON with a tap-why note; it never implies a live
 * claim path (BTC claim is not built yet). BNB went live with claim PR2.
 */
import { useState } from "react";

export type ClaimStampChain = "solana" | "ethereum" | "bnb";

const STAMPS = [
  { id: "solana", ticker: "SOL", name: "Solana", soon: false },
  { id: "ethereum", ticker: "ETH", name: "Ethereum", soon: false },
  { id: "bnb", ticker: "BNB", name: "BNB Chain", soon: false },
  { id: "btc", ticker: "BTC", name: "Bitcoin", soon: true },
  { id: "gram", ticker: "GRAM", name: "Telegram", soon: false },
] as const;

export function ClaimStampRail({ selected, onSelect, onGram }: {
  selected: ClaimStampChain;
  onSelect: (chain: ClaimStampChain) => void;
  onGram: () => void;
}) {
  const [soon, setSoon] = useState<string | null>(null);
  return (
    <div className="mt-2">
      <div
        className="grid grid-cols-5 overflow-hidden rounded-[4px] border border-[#e0b86a]/55 bg-[#120d08] shadow-[inset_0_0_0_1px_rgba(224,184,106,0.18),inset_0_1px_0_rgba(243,227,189,0.12)]"
        role="tablist"
        aria-label="Claim link network"
        data-testid="claim-stamp-rail"
      >
        {STAMPS.map((s, i) => {
          const active = s.id === selected;
          return (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={s.soon ? `${s.name} claim links coming soon` : s.id === "gram" ? "GRAM claim links in Telegram" : `${s.name} claim links`}
              onClick={() => {
                if (s.soon) { setSoon(s.name); return; }
                setSoon(null);
                if (s.id === "gram") onGram();
                else onSelect(s.id);
              }}
              className={`relative flex min-h-[58px] flex-col items-center justify-center gap-0.5 px-0.5 py-1.5 ${i > 0 ? "border-l border-dashed border-[#e0b86a]/35" : ""} ${
                active
                  ? "bg-[linear-gradient(180deg,#f0d79a_0%,#e0b86a_55%,#b98c46_100%)] text-[#1a1206] shadow-[inset_0_0_0_1px_rgba(26,18,6,0.35),inset_0_1px_0_rgba(255,246,220,0.8)]"
                  : s.soon
                    ? "text-[#8a7a5c]"
                    : "text-[#f3e3bd]"
              }`}
            >
              {s.soon ? (
                <span className="rounded-full border border-[#e0b86a]/40 px-1 font-mono text-[7px] tracking-[0.14em] uppercase">Soon</span>
              ) : (
                <span aria-hidden className={`text-[7px] leading-none ${active ? "text-[#1a1206]/70" : "text-[#e0b86a]"}`}>{"◆"}</span>
              )}
              <span className="text-[15px] leading-none font-extrabold tracking-wide">{s.ticker}</span>
              <span className={`font-mono text-[7.5px] leading-none tracking-[0.12em] uppercase ${active ? "text-[#1a1206]/75" : "text-muted"}`}>{s.name}</span>
              {active ? (
                <span aria-hidden className="pointer-events-none absolute top-1 right-1 size-3.5 rounded-full border border-[#1a1206]/45" />
              ) : null}
            </button>
          );
        })}
      </div>
      {soon ? (
        <p className="mt-2 text-center text-xs text-pretty text-muted" role="status">
          {soon} claim links are coming soon — not live yet. SOL, ETH, BNB and GRAM work today.
        </p>
      ) : null}
    </div>
  );
}

/** Engraved ticket: big value over a small unit line, gold foil when picked. */
export function ClaimTicketButton({ primary, secondary, selected, onClick, radio = false, label }: {
  primary: string;
  secondary: string;
  selected: boolean;
  onClick: () => void;
  radio?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      {...(radio ? { role: "radio", "aria-checked": selected } : { "aria-pressed": selected })}
      aria-label={label}
      onClick={onClick}
      className={`relative flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-[4px] px-1 py-1.5 tabular-nums ${
        selected
          ? "bg-[linear-gradient(180deg,#f0d79a_0%,#e0b86a_55%,#b98c46_100%)] text-[#1a1206] shadow-[inset_0_0_0_1px_rgba(26,18,6,0.35),inset_0_1px_0_rgba(255,246,220,0.8)]"
          : "border border-[#e0b86a]/45 bg-[#171008] text-[#f3e3bd] shadow-[inset_0_0_0_1px_rgba(224,184,106,0.14),inset_0_1px_0_rgba(243,227,189,0.08)]"
      }`}
    >
      <span className="text-[17px] leading-none font-extrabold">{primary}</span>
      <span className={`font-mono text-[8px] leading-none tracking-[0.16em] uppercase ${selected ? "text-[#1a1206]/75" : "text-muted"}`}>{secondary}</span>
    </button>
  );
}
