// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram BiometricManager (Bot API 7.2+, core.telegram.org/bots/webapps), behind promises.
 * The self-hosted /telegram-web-app.js already exposes it, so no remote script and no CSP change.
 * No key material here: this only talks to the Telegram client. What the secure token means, and
 * the wrap it opens, live in mainnet-keyring.ts.
 *
 * Verified launches only. openedInTelegram() is a spoofable UI hint, so a manager is handed out
 * only when the server verified this load's signed initData (mini-app.ts) — the same gate TON
 * Connect signing uses. Unverified, absent, old client, or no biometrics: null, password only.
 *
 * SDK quirks this adapter absorbs (read in public/telegram-web-app.js): init()'s callback never
 * fires when already inited or below 7.2, the other calls throw synchronously when unavailable /
 * not granted / already in flight, and any callback can simply never come back. Every call is
 * therefore bounded by a timeout and turns throws into plain results.
 *
 * deviceId is never read: nothing here needs it, and storing it would be tracking.
 */
import { telegramLaunch } from "@/lib/telegram/mini-app";

export type BiometricType = "face" | "finger" | "unknown";

/** The raw SDK object, exactly as telegram-web-app.js shapes it. */
export type RawBiometricManager = {
  isInited: boolean;
  isBiometricAvailable: boolean;
  biometricType: string;
  isAccessRequested: boolean;
  isAccessGranted: boolean;
  isBiometricTokenSaved: boolean;
  init(callback?: () => void): unknown;
  requestAccess(params: { reason?: string }, callback?: (granted: boolean) => void): unknown;
  authenticate(params: { reason?: string }, callback?: (ok: boolean, token?: string | null) => void): unknown;
  updateBiometricToken(token: string, callback?: (updated: boolean) => void): unknown;
  openSettings(): unknown;
};

/**
 * What the keyring needs from the client. Structurally the same shape mainnet-keyring.ts declares
 * for itself (the keystore chunk must not import this module); mainnet.ts joins the two.
 */
export type TelegramBiometricAuth = {
  type: BiometricType;
  accessRequested(): boolean;
  accessGranted(): boolean;
  tokenSaved(): boolean;
  /** Native permission popup. False = denied, unavailable, or no answer. */
  requestAccess(reason: string): Promise<boolean>;
  /** Face ID / fingerprint prompt. The saved token, or null on cancel, failure, or no answer. */
  authenticate(reason: string): Promise<string | null>;
  /** Save the token in device secure storage ("" removes it). False = the client refused. */
  updateToken(token: string): Promise<boolean>;
  openSettings(): void;
};

export type TelegramBiometricState = {
  type: BiometricType;
  accessRequested: boolean;
  accessGranted: boolean;
  tokenSaved: boolean;
};

const INIT_TIMEOUT_MS = 5_000;
/** A person may take a while at the native prompt; still bounded so a silent client can't hang the UI. */
const PROMPT_TIMEOUT_MS = 120_000;

function bounded<T>(ms: number, fallback: T, start: (done: (value: T) => void) => void): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const done = (value: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => done(fallback), ms);
    try {
      start(done);
    } catch {
      done(fallback); // SDK throws for unavailable / not granted / already in flight
    }
  });
}

function biometricType(raw: string): BiometricType {
  return raw === "face" || raw === "finger" ? raw : "unknown";
}

/** Promise adapter over one raw manager. Pure given the manager, so tests drive it with a fake. */
export function adaptBiometricManager(m: RawBiometricManager): TelegramBiometricAuth {
  return {
    type: biometricType(m.biometricType),
    accessRequested: () => m.isAccessRequested,
    accessGranted: () => m.isAccessGranted,
    tokenSaved: () => m.isBiometricTokenSaved,
    requestAccess: (reason) =>
      bounded(PROMPT_TIMEOUT_MS, false, (done) => m.requestAccess({ reason }, (granted) => done(granted === true))),
    authenticate: (reason) =>
      bounded<string | null>(PROMPT_TIMEOUT_MS, null, (done) =>
        m.authenticate({ reason }, (ok, token) => done(ok === true && typeof token === "string" && token ? token : null)),
      ),
    updateToken: (token) =>
      bounded(PROMPT_TIMEOUT_MS, false, (done) => m.updateBiometricToken(token, (updated) => done(updated === true))),
    openSettings: () => {
      try {
        m.openSettings();
      } catch {
        /* unavailable or never requested: nothing to open */
      }
    },
  };
}

/** init() once, bounded. True only when the client answered and biometrics exist on this device. */
export async function initBiometricManager(m: RawBiometricManager): Promise<boolean> {
  if (!m.isInited) {
    await bounded(INIT_TIMEOUT_MS, false, (done) => m.init(() => done(true)));
  }
  return m.isInited && m.isBiometricAvailable;
}

function rawManager(): RawBiometricManager | null {
  if (typeof window === "undefined") return null;
  const tg = (window as unknown as { Telegram?: { WebApp?: { BiometricManager?: RawBiometricManager } } }).Telegram;
  return tg?.WebApp?.BiometricManager ?? null;
}

/** The SDK script loads async at bootstrap; give it a short, bounded moment to arrive. */
async function waitForManager(): Promise<RawBiometricManager | null> {
  for (let i = 0; i < 30; i++) {
    const m = rawManager();
    if (m) return m;
    await new Promise((r) => setTimeout(r, 100));
  }
  return rawManager();
}

let resolved: Promise<TelegramBiometricAuth | null> | null = null;

/**
 * This load's biometric client, or null. Null covers every refusal the same way — not Telegram,
 * unverified launch, old client, no Face ID / fingerprint — so callers fail closed to the password
 * without learning (or leaking) which one it was. Asked once per load; init never prompts.
 */
export function resolveTelegramBiometric(): Promise<TelegramBiometricAuth | null> {
  resolved ??= (async () => {
    try {
      const launch = await telegramLaunch();
      if (launch.state !== "verified") return null;
      const m = await waitForManager();
      if (!m || !(await initBiometricManager(m))) return null;
      return adaptBiometricManager(m);
    } catch {
      return null;
    }
  })();
  return resolved;
}

/** Current client state for the Security card, or null when biometrics can't be offered here. */
export async function telegramBiometricState(): Promise<TelegramBiometricState | null> {
  const auth = await resolveTelegramBiometric();
  if (!auth) return null;
  return {
    type: auth.type,
    accessRequested: auth.accessRequested(),
    accessGranted: auth.accessGranted(),
    tokenSaved: auth.tokenSaved(),
  };
}

/** Plain name for the prompt on this device. */
export function biometricLabel(type: BiometricType): string {
  return type === "finger" ? "Fingerprint" : type === "face" ? "Face ID" : "Biometrics";
}
