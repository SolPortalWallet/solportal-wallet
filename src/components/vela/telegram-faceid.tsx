// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useState } from "react";
import { Fingerprint, ScanFace } from "lucide-react";
import { biometricLabel, resolveTelegramBiometric, type TelegramBiometricState } from "@/lib/telegram/biometric";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import type { SecurityState } from "@/lib/vela/mainnet";
import { useVela } from "@/lib/vela/store";

/**
 * Telegram Face ID / fingerprint, Security side. Shown only when this is a server-verified
 * Telegram launch and the device really has biometrics — everywhere else the Safari passkey row
 * (or its plain unavailable note) stays exactly as it was. Setup is an explicit tap, only from a
 * session the password unlocked; nothing here prompts on load.
 */
export function TelegramFaceIdCard({ sec, bio, refresh }: { sec: SecurityState; bio: TelegramBiometricState; refresh: () => void }) {
  const setToast = useVela((state) => state.setToast);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = biometricLabel(bio.type);
  const Icon = bio.type === "finger" ? Fingerprint : ScanFace;
  const denied = bio.accessRequested && !bio.accessGranted;
  const on = sec.tgFaceId;

  async function turnOn() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await (await loadMainnet()).turnOnTelegramFaceId();
      setToast(`${label} unlock is on`);
    } catch (e) {
      setError(e instanceof Error ? e.message : `Couldn't turn on ${label}. Your password still works.`);
    } finally {
      setBusy(false);
      refresh();
    }
  }

  async function turnOff() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const removed = await (await loadMainnet()).turnOffTelegramFaceId();
      setToast(removed ? `${label} unlock is off` : `${label} unlock is off here. Telegram didn't confirm removing its copy.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : `Couldn't turn off ${label}.`);
    } finally {
      setBusy(false);
      refresh();
    }
  }

  return (
    <div data-testid="telegram-faceid" className="rounded-card border border-[#e0b86a]/60 bg-[#15130f] p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="flex items-center gap-2 text-base font-bold tracking-wide text-[#e0b86a]">
            <Icon className="size-5 shrink-0" aria-hidden /> {label} unlock
          </span>
          <span className="mt-0.5 block text-sm font-semibold text-fg">
            {on && denied
              ? "On here, but permission is off in Telegram."
              : on && !bio.tokenSaved
                ? "On here, but Telegram has no saved copy. Turn it off and on again."
                : on
                  ? "On. Your password always works too."
                  : denied
                    ? "Permission is off in Telegram."
                    : "Off"}
          </span>
          <span className="mt-0.5 block text-xs text-pretty text-muted">
            {on
              ? `Open SolPortal with ${label}. Changing your password turns this off.`
              : sec.unlockedByPassword
                ? `Open SolPortal with ${label} instead of typing your password. Your password and phrase are never stored for this.`
                : `Unlock with your SolPortal password first, then turn on ${label}.`}
          </span>
        </span>
        {on ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void turnOff()}
            className="h-11 shrink-0 rounded-full border border-[#e0b86a]/60 px-4 text-sm font-bold text-[#e0b86a] disabled:opacity-40"
          >
            {busy ? "Waiting…" : "Turn off"}
          </button>
        ) : denied ? (
          <button
            type="button"
            onClick={() => void resolveTelegramBiometric().then((auth) => auth?.openSettings())}
            className="h-11 shrink-0 rounded-full bg-[#e0b86a] px-4 text-sm font-bold text-[#15130f]"
          >
            Telegram settings
          </button>
        ) : (
          <button
            type="button"
            disabled={busy || !sec.unlockedByPassword || !sec.keyring}
            onClick={() => void turnOn()}
            className="h-11 shrink-0 rounded-full bg-[#e0b86a] px-4 text-sm font-bold text-[#15130f] disabled:opacity-40"
          >
            {busy ? "Waiting…" : "Turn on"}
          </button>
        )}
      </div>
      {denied && !on ? (
        <p className="mt-2 text-xs text-pretty text-muted">Allow biometrics for SolPortal in Telegram settings, then come back. Your password still works.</p>
      ) : null}
      {error ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
