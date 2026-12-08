// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Face ID (WebAuthn PRF) feature checks and messages for the Mainnet Wallet. No key material and no
 * key-handling imports, so the UI can load this up front while the keyring (mainnet-keyring.ts)
 * stays in the separately loaded keystore chunk.
 */
export const FACE_ID_IOS_MESSAGE =
  "Face ID unlock needs iOS 18 or later. Your password still works.";
export const FACE_ID_NO_PRF_MESSAGE =
  "This iPhone's passkeys don't support Face ID unlock for web apps. Your password still works.";
/** In-app browsers (Telegram) can't do passkeys: the user has to open SolPortal in Safari or from the Home Screen. */
export const FACE_ID_TELEGRAM_MESSAGE =
  "Face ID isn't available here. Open SolPortal in Safari or from your Home Screen to turn it on.";
/** Set when this device's passkeys reported no PRF support: the Face ID option stays hidden. */
export const FACE_ID_UNSUPPORTED_KEY = "solportal.mainnet.faceid-unsupported.v1";

export class FaceIdUnsupportedError extends Error {
  constructor(message = FACE_ID_IOS_MESSAGE) {
    super(message);
    this.name = "FaceIdUnsupportedError";
  }
}

export function errName(error: unknown): string {
  return error && typeof error === "object" && "name" in error
    ? String((error as { name: unknown }).name)
    : "";
}

export type FaceIdSupport = { ok: true } | { ok: false; reason: string };

/** iOS major version from the user agent, or null off iOS. */
export function iosMajor(ua: string): number | null {
  if (!/iPhone|iPad|iPod/.test(ua)) return null;
  const m = /OS (\d+)[_.]\d/.exec(ua);
  return m ? Number(m[1]) : null;
}

/** Telegram's in-app browser (WKWebView): its user agent carries "Telegram". Passkeys don't work there. */
export function isTelegramWebView(ua: string): boolean {
  return /\bTelegram\b/i.test(ua);
}

type ClientCaps = Record<string, boolean>;
type PKC = typeof PublicKeyCredential & {
  getClientCapabilities?: () => Promise<ClientCaps>;
};

/**
 * What the Security page's Face ID button does. Pure, so the locked-tap path is unit-testable:
 * unsupported browsers never start setup, a locked session unlocks first, an unlocked session starts setup.
 */
export type FaceIdButtonAction =
  | { action: "start" }
  | { action: "unlock-first" }
  | { action: "unsupported"; reason: string };

export function faceIdButtonAction(input: { unlocked: boolean; support: FaceIdSupport | null }): FaceIdButtonAction {
  if (input.support && !input.support.ok) return { action: "unsupported", reason: input.support.reason };
  if (!input.unlocked) return { action: "unlock-first" };
  return { action: "start" };
}

/** Feature check before showing "Turn on Face ID". Never throws. */
export async function faceIdSupport(): Promise<FaceIdSupport> {
  try {
    if (typeof window === "undefined" || !window.isSecureContext) {
      return {
        ok: false,
        reason: "Face ID unlock isn't available in this browser. Your password still works.",
      };
    }
    // Telegram's in-app browser can't do passkeys at all: say so plainly, before any capability
    // check that might pass in its WKWebView and lead the user into a dead tap.
    if (isTelegramWebView(navigator.userAgent)) {
      return { ok: false, reason: FACE_ID_TELEGRAM_MESSAGE };
    }
    if (!("PublicKeyCredential" in window) || !navigator.credentials) {
      return {
        ok: false,
        reason: "Face ID unlock isn't available in this browser. Your password still works.",
      };
    }
    try {
      if (window.localStorage?.getItem(FACE_ID_UNSUPPORTED_KEY) === "1")
        return { ok: false, reason: FACE_ID_NO_PRF_MESSAGE };
    } catch {
      /* storage blocked: keep checking */
    }
    const ios = iosMajor(navigator.userAgent);
    if (ios !== null && ios < 18) return { ok: false, reason: FACE_ID_IOS_MESSAGE };
    const pkc = window.PublicKeyCredential as PKC;
    if (typeof pkc.getClientCapabilities === "function") {
      const caps = await pkc.getClientCapabilities().catch(() => ({}) as ClientCaps);
      if (caps["extension:prf"] === false) return { ok: false, reason: FACE_ID_NO_PRF_MESSAGE };
    }
    const uv = await pkc.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
    if (!uv)
      return {
        ok: false,
        reason: "Set up Face ID and a passcode on this iPhone first. Your password still works.",
      };
    return { ok: true };
  } catch {
    return { ok: false, reason: "Face ID unlock isn't available here. Your password still works." };
  }
}

/** Readable line for a Face ID failure (cancel, timeout, unsupported). */
export function faceIdErrText(error: unknown): string {
  const name = errName(error);
  const env = (import.meta as { env?: { DEV?: boolean } }).env;
  if (env?.DEV) console.warn("[faceid]", name || "error"); // dev only: the error name, never key material
  if (error instanceof FaceIdUnsupportedError) return error.message;
  if (name === "NotAllowedError" || name === "AbortError")
    return "Face ID was cancelled or timed out. Use your password, or try again.";
  if (name === "InvalidStateError")
    return "A SolPortal passkey is already on this iPhone. Tap again to use it.";
  if (name === "SecurityError")
    return "Face ID can't be used on this web address (passkey domain mismatch). Use your password.";
  if (name === "NotSupportedError") return FACE_ID_NO_PRF_MESSAGE;
  const msg = error instanceof Error ? error.message : String(error);
  return msg.length > 160 ? `${msg.slice(0, 160)}…` : msg;
}
