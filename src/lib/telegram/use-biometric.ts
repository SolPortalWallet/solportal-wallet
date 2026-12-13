// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useCallback, useEffect, useState } from "react";
import { telegramBiometricState, type TelegramBiometricState } from "@/lib/telegram/biometric";

/** This verified Telegram launch's biometric state, or null everywhere else. Never prompts. */
export function useTelegramBiometric(): { bio: TelegramBiometricState | null; refresh: () => void } {
  const [bio, setBio] = useState<TelegramBiometricState | null>(null);
  const refresh = useCallback(() => {
    void telegramBiometricState().then(setBio);
  }, []);
  useEffect(refresh, [refresh]);
  useEffect(() => {
    // Back from Telegram's biometric settings: the permission may have just changed.
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);
  return { bio, refresh };
}
