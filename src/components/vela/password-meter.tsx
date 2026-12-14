// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { passwordStrength } from "../../../extension/src/shared/password-strength.ts";

const TONES = ["bg-danger", "bg-danger", "bg-[#e0b86a]", "bg-[#7cc49a]", "bg-[#7cc49a]"];
// Import-confirm only: danger stays danger, then the metal brightens. The
// filled count and visible label carry the meaning, never colour alone.
const ENGRAVED_TONES = [
  "bg-danger",
  "bg-danger",
  "bg-[linear-gradient(180deg,#d9ae5c,#9a6d27)]",
  "bg-[linear-gradient(180deg,#f0d18f,#c99a45)]",
  "bg-[linear-gradient(180deg,#ffe4a8,#e0b86a)]",
];

/** Strength bar and one plain hint under a NEW password field (audit M4). Shows nothing until typing starts. */
export function PasswordMeter({ password, variant = "default" }: { password: string; variant?: "default" | "engraved" }) {
  if (!password) return null;
  const { score, label, hint } = passwordStrength(password);
  const engraved = variant === "engraved";
  return (
    <div className={engraved ? "mt-2.5" : "mt-1.5"} data-testid="password-meter" data-score={score} aria-live="polite">
      <div className={`flex ${engraved ? "gap-1.5" : "gap-1"}`} aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <span
            key={i}
            className={`${engraved ? "h-1.5 shadow-[inset_0_1px_0_rgba(255,240,200,.22),inset_0_-1px_0_rgba(0,0,0,.35)]" : "h-1"} flex-1 rounded-full ${
              i < Math.max(1, score) ? (engraved ? ENGRAVED_TONES[score] : TONES[score]) : engraved ? "bg-white/10" : "bg-line"
            }`}
          />
        ))}
      </div>
      <p className={engraved ? "mt-1.5 text-xs leading-5 text-muted" : "mt-1 text-[11px] text-muted"}>
        <span className={engraved ? "font-semibold text-fg" : "font-medium text-fg"}>{label}</span>
        {hint ? ` · ${hint}` : null}
      </p>
    </div>
  );
}
