// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

import type { TelegramLanguage } from "./language-catalog";

export type TelegramLanguageSource = "manual" | "telegram" | "fallback";
export type TelegramLanguageResolution = {
  language: TelegramLanguage;
  source: TelegramLanguageSource;
};

export const TELEGRAM_LANGUAGE_STORAGE_KEY = "solportal:telegram-language";

// Russian copy is cataloged but deliberately not enabled in the user-facing app yet.
export const TELEGRAM_RUSSIAN_ENABLED = false;

type TelegramUser = { language_code?: unknown };
type TelegramWebAppLike = { initDataUnsafe?: { user?: TelegramUser | null } };
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * A supported Telegram language, or null. Missing, malformed and unsupported
 * values stay null so the resolver can tell a real Telegram answer from the
 * English fallback instead of labelling every failure as Telegram English.
 */
export function normalizeTelegramLanguage(value: unknown): TelegramLanguage | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toLowerCase();
  if (!/^[a-z]{2,3}([_-][a-z0-9]{2,8})*$/.test(code)) return null;
  const primary = code.split(/[-_]/)[0];
  return primary === "en" || primary === "ru" ? primary : null;
}

/** Reads Telegram's client-provided language_code only; no IP, analytics, or network lookup. */
export function detectTelegramLanguage(
  webApp: TelegramWebAppLike | null | undefined,
): TelegramLanguage | null {
  return normalizeTelegramLanguage(webApp?.initDataUnsafe?.user?.language_code);
}

export function isTelegramLanguage(value: unknown): value is TelegramLanguage {
  return value === "en" || value === "ru";
}

export function readTelegramLanguageOverride(
  storage: StorageLike | null | undefined,
): TelegramLanguage | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(TELEGRAM_LANGUAGE_STORAGE_KEY);
    return isTelegramLanguage(value) ? value : null;
  } catch {
    return null;
  }
}

export function saveTelegramLanguageOverride(
  storage: StorageLike | null | undefined,
  language: TelegramLanguage,
): boolean {
  if (!storage || !isTelegramLanguage(language)) return false;
  try {
    storage.setItem(TELEGRAM_LANGUAGE_STORAGE_KEY, language);
    return true;
  } catch {
    return false;
  }
}

export function clearTelegramLanguageOverride(storage: StorageLike | null | undefined): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(TELEGRAM_LANGUAGE_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function resolveTelegramLanguage({
  override,
  detected,
  russianEnabled = TELEGRAM_RUSSIAN_ENABLED,
}: {
  override?: unknown;
  detected?: unknown;
  russianEnabled?: boolean;
} = {}): TelegramLanguageResolution {
  const fallback: TelegramLanguageResolution = { language: "en", source: "fallback" };
  if (isTelegramLanguage(override)) {
    // A saved Russian choice is kept for a future rollout, but while Russian
    // is disabled it resolves to the English fallback, not to a language
    // Telegram never reported.
    return override === "en" || russianEnabled
      ? { language: override, source: "manual" }
      : fallback;
  }
  const telegram = normalizeTelegramLanguage(detected);
  if (!telegram || (telegram === "ru" && !russianEnabled)) return fallback;
  return { language: telegram, source: "telegram" };
}

export function currentTelegramLanguage(
  webApp: TelegramWebAppLike | null | undefined,
  storage: StorageLike | null | undefined,
  russianEnabled = TELEGRAM_RUSSIAN_ENABLED,
): TelegramLanguageResolution {
  return resolveTelegramLanguage({
    override: readTelegramLanguageOverride(storage),
    detected: detectTelegramLanguage(webApp),
    russianEnabled,
  });
}
