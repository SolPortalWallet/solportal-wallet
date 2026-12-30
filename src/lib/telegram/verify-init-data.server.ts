// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verify a Telegram Mini App initData string (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app).
 * Returns the Telegram user when the HMAC matches and auth_date is fresh; null otherwise.
 * initDataUnsafe on the client is display-only; only this result is trusted.
 */
export type TelegramUser = { id: number; first_name?: string; last_name?: string; username?: string; language_code?: string };
export type VerifiedTelegramLaunch = {
  user: TelegramUser;
  /** start_param from inside the HMAC-signed initData, never the unsigned GET copy. */
  startParam: string | null;
  authDate: number;
};

export const TELEGRAM_MAX_AGE_SEC = 24 * 60 * 60;
/**
 * TON Connect is a signing surface, so its launch gets a much shorter replay
 * window than display/partner reads. Telegram mints initData when the Mini
 * App opens; an hour is generous for a slow load or clock skew, while a
 * captured launch stops working the same sitting instead of tomorrow.
 */
export const TELEGRAM_CONNECT_MAX_AGE_SEC = 60 * 60;

export function verifyTelegramLaunchData(
  initData: string,
  botToken: string,
  nowSec = Math.floor(Date.now() / 1000),
  maxAgeSec = TELEGRAM_MAX_AGE_SEC,
): VerifiedTelegramLaunch | null {
  if (!initData || !botToken || initData.length > 4096) return null;
  const params = new URLSearchParams(initData);
  // Telegram sends each field once. Refusing duplicates means the value read
  // below can never differ from another copy riding in the same string.
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length) return null;
  const hash = params.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
  params.delete("hash");
  const dataCheck = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const computed = createHmac("sha256", secret).update(dataCheck).digest();
  const given = Buffer.from(hash, "hex");
  if (given.length !== computed.length || !timingSafeEqual(given, computed)) return null;
  const authDate = Number(params.get("auth_date"));
  if (!Number.isSafeInteger(authDate) || nowSec - authDate > maxAgeSec || authDate - nowSec > 60) return null;
  try {
    const user = JSON.parse(params.get("user") ?? "null") as TelegramUser | null;
    // L31: ids must be positive safe integers; a float/unsafe id could
    // collide two Telegram accounts into one identity downstream.
    if (!user || typeof user.id !== "number" || !Number.isSafeInteger(user.id) || user.id <= 0) return null;
    return { user, startParam: params.get("start_param"), authDate };
  } catch {
    return null;
  }
}

export function verifyTelegramInitData(initData: string, botToken: string, nowSec = Math.floor(Date.now() / 1000)): TelegramUser | null {
  return verifyTelegramLaunchData(initData, botToken, nowSec)?.user ?? null;
}
