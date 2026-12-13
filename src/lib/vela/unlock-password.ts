// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { WrongPasswordError } from "../../../extension/src/shared/vault-error.ts";
import type { TelegramBiometricState } from "@/lib/telegram/biometric";

/**
 * A rejected password is never left in an unlock field for one-character guessing.
 * The fifth wrong try (and any try during the existing 60-second pause) surfaces as
 * PasswordLockedError instead of WrongPasswordError, so both clear. Other failures
 * (for example a stale app chunk) are not a password verdict and keep the typed text.
 */
export function shouldClearUnlockPassword(err: unknown): boolean {
  return (
    err instanceof WrongPasswordError ||
    (err instanceof Error && err.name === "PasswordLockedError")
  );
}

/**
 * TON lock-screen setup offer. `bio` is non-null only for a server-verified Telegram
 * launch on a device with biometrics. An existing wrap (even if Telegram lost its
 * token or permission) stays with the Security card's off/on repair flow, and a
 * denied permission is not re-prompted from the lock screen.
 */
export function canOfferTelegramFaceIdSetup(input: {
  offered: boolean;
  stage: "set" | "old" | "unlock";
  keyring: boolean;
  tgFaceId: boolean;
  bio: TelegramBiometricState | null;
}): boolean {
  const { offered, stage, keyring, tgFaceId, bio } = input;
  return Boolean(
    offered &&
    stage === "unlock" &&
    keyring &&
    !tgFaceId &&
    bio &&
    !(bio.accessRequested && !bio.accessGranted),
  );
}
