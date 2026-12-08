// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { passwordStrength } from "../../../extension/src/shared/password-strength.ts";

const TONES = ["bg-danger", "bg-danger", "bg-[#e0b86a]", "bg-[#7cc49a]", "bg-[#7cc49a]"];

/** Strength bar and one plain hint under a NEW password field (audit M4). Shows nothing until typing starts. */
export function PasswordMeter({ password }: { password: string }) {
  if (!password) return null;
  const { score, label, hint } = passwordStrength(password);
  return (
    <div className="mt-1.5" data-testid="password-meter" data-score={score} aria-live="polite">
      <div className="flex gap-1" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <span
            key={i}
            className={`h-1 flex-1 rounded-full ${i < Math.max(1, score) ? TONES[score] : "bg-line"}`}
          />
        ))}
      </div>
      <p className="mt-1 text-[11px] text-muted">
        <span className="font-medium text-fg">{label}</span>
        {hint ? ` · ${hint}` : null}
      </p>
    </div>
  );
}
