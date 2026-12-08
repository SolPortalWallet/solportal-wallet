// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verify a Telegram Mini App initData string (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app).
 * Returns the Telegram user when the HMAC matches and auth_date is fresh; null otherwise.
 * initDataUnsafe on the client is display-only; only this result is trusted.
 */
export type TelegramUser = { id: number; first_name?: string; last_name?: string; username?: string; language_code?: string };

export const TELEGRAM_MAX_AGE_SEC = 24 * 60 * 60;

export function verifyTelegramInitData(initData: string, botToken: string, nowSec = Math.floor(Date.now() / 1000)): TelegramUser | null {
  if (!initData || !botToken || initData.length > 4096) return null;
  const params = new URLSearchParams(initData);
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
  if (!Number.isFinite(authDate) || nowSec - authDate > TELEGRAM_MAX_AGE_SEC || authDate - nowSec > 60) return null;
  try {
    const user = JSON.parse(params.get("user") ?? "null") as TelegramUser | null;
    return user && typeof user.id === "number" ? user : null;
  } catch {
    return null;
  }
}
