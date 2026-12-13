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
      className="grid grid-cols-3 gap-1 rounded-card border border-[#e0b86a]/25 bg-[linear-gradient(180deg,rgba(224,184,106,0.07),transparent)] p-2 outline-none focus-visible:border-[#e0b86a]/70"
    >
      {KEYS.map((key) => (
        <button
          key={key}
          type="button"
          aria-label={key === "back" ? "Delete last digit" : key === "." ? "Decimal point" : key}
          data-testid={`keypad-${key === "." ? "dot" : key}`}
          onClick={() => press(key)}
          className="grid h-14 place-items-center rounded-control text-2xl font-semibold tabular-nums text-fg active:bg-[#e0b86a]/15 active:text-[#e0b86a]"
        >
          {key === "back" ? <Delete className="size-6" aria-hidden /> : key}
        </button>
      ))}
    </div>
  );
}
