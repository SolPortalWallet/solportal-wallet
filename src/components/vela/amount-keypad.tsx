// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** SolPortal's custom amount keypad: dark, engraved-gold, big touch targets.
 * Original layout and styling. Rules live in lib/telegram/keypad.ts (exact
 * decimal string, no float); this only draws keys and reports presses, so
 * Send can reuse it later without a second amount implementation. */
import { Delete } from "lucide-react";
import { keypadKeyFor, keypadPress, type KeypadKey } from "@/lib/telegram/keypad";

const KEYS: KeypadKey[] = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "back"];

export function AmountKeypad({ value, onChange, decimals, maxWholeDigits = 12, label }: {
  value: string;
  onChange: (next: string) => void;
  decimals: number;
  maxWholeDigits?: number;
  label: string;
}) {
  const press = (key: KeypadKey) => onChange(keypadPress(value, key, decimals, maxWholeDigits));
  return (
    <div
      role="group"
      aria-label={label}
      tabIndex={0}
      data-testid="amount-keypad"
      onKeyDown={(e) => {
        const key = keypadKeyFor(e.key);
        if (key) { e.preventDefault(); press(key); }
      }}
      className="grid grid-cols-3 gap-1.5 rounded-card border border-[#e0b86a]/35 bg-[radial-gradient(120%_140%_at_50%_0%,rgba(224,184,106,0.14),transparent_55%),linear-gradient(180deg,#171208,#0a0805)] p-2 shadow-[inset_0_1px_0_rgba(240,205,132,0.25),inset_0_0_24px_rgba(0,0,0,0.55)] outline-none focus-visible:border-[#e0b86a]/70"
    >
      {KEYS.map((key) => (
        <button
          key={key}
          type="button"
          aria-label={key === "back" ? "Delete last digit" : key === "." ? "Decimal point" : key}
          data-testid={`keypad-${key === "." ? "dot" : key}`}
          onClick={() => press(key)}
          className="grid h-12 place-items-center rounded-control border border-[#e0b86a]/25 bg-[linear-gradient(180deg,rgba(240,205,132,0.13),rgba(224,184,106,0.04)_45%,rgba(0,0,0,0.35))] text-[26px] font-black tabular-nums shadow-[inset_0_1px_0_rgba(240,205,132,0.35),inset_0_-8px_14px_rgba(0,0,0,0.45),0_2px_6px_rgba(0,0,0,0.35)] active:border-[#e0b86a]/70 active:bg-[#e0b86a]/20"
        >
          {key === "back" ? <Delete className="size-6 text-[#e0b86a] drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]" aria-hidden /> : <span className="bg-[linear-gradient(180deg,#fff3cf_0%,#f0cd84_38%,#e0b86a_62%,#9a7434_100%)] bg-clip-text text-transparent drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)]">{key}</span>}
        </button>
      ))}
    </div>
  );
}
