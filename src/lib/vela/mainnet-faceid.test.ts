// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  FACE_ID_IOS_MESSAGE,
  FACE_ID_NO_PRF_MESSAGE,
  FACE_ID_TELEGRAM_MESSAGE,
  FACE_ID_UNSUPPORTED_KEY,
  FaceIdUnsupportedError,
  faceIdButtonAction,
  faceIdErrText,
  faceIdSupport,
  isTelegramWebView,
} from "./mainnet-faceid.ts";
import { requestFaceIdSetup, takeFaceIdSetupRequest } from "./mainnet-intent.ts";
import { turnOnFaceId } from "./mainnet.ts";

const IOS_18_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const IOS_17_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1";
const TELEGRAM_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Telegram/11.5";

type BrowserStub = {
  ua: string;
  secureContext?: boolean;
  credentials?: boolean;
  pkc?: boolean;
  /** getClientCapabilities result; undefined = the function does not exist. */
  caps?: Record<string, boolean>;
  uvpa?: boolean;
  unsupportedFlag?: boolean;
};

const savedWindow = (globalThis as { window?: unknown }).window;
const savedNavigator = (globalThis as { navigator?: unknown }).navigator;

function stubBrowser(input: BrowserStub): void {
  const pkc: Record<string, unknown> = {};
  if (input.caps !== undefined) pkc.getClientCapabilities = async () => input.caps;
  pkc.isUserVerifyingPlatformAuthenticatorAvailable = async () => input.uvpa ?? true;
  (globalThis as { window: unknown }).window = {
    isSecureContext: input.secureContext ?? true,
    localStorage: {
      getItem: (key: string) => (key === FACE_ID_UNSUPPORTED_KEY && input.unsupportedFlag ? "1" : null),
    },
    ...(input.pkc === false ? {} : { PublicKeyCredential: pkc }),
  };
  setNavigator({
    userAgent: input.ua,
    ...(input.credentials === false ? {} : { credentials: {} }),
  });
}

/** Node's global navigator is getter-only: stub it with defineProperty, not assignment. */
function setNavigator(value: unknown): void {
  Object.defineProperty(globalThis, "navigator", { value, configurable: true, writable: true });
}

describe("faceIdSupport", () => {
  beforeEach(() => stubBrowser({ ua: IOS_18_UA }));
  afterEach(() => {
    if (savedWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window: unknown }).window = savedWindow;
    if (savedNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
    else setNavigator(savedNavigator);
  });

  it("says ok on iOS 18 Safari with a platform authenticator", async () => {
    assert.deepEqual(await faceIdSupport(), { ok: true });
  });

  it("Telegram's in-app browser gets the Safari/Home Screen message", async () => {
    stubBrowser({ ua: TELEGRAM_UA });
    assert.deepEqual(await faceIdSupport(), { ok: false, reason: FACE_ID_TELEGRAM_MESSAGE });
    assert.equal(isTelegramWebView(TELEGRAM_UA), true);
    assert.equal(isTelegramWebView(IOS_18_UA), false);
  });

  it("no WebAuthn at all is unsupported", async () => {
    stubBrowser({ ua: IOS_18_UA, pkc: false, credentials: false });
    const support = await faceIdSupport();
    assert.equal(support.ok, false);
    assert.match(support.ok === false ? support.reason : "", /isn't available in this browser/);
  });

  it("a passkey without PRF is the no-PRF message, not the iOS message", async () => {
    stubBrowser({ ua: IOS_18_UA, caps: { "extension:prf": false } });
    assert.deepEqual(await faceIdSupport(), { ok: false, reason: FACE_ID_NO_PRF_MESSAGE });
  });

  it("iOS 17 is the iOS 18 message", async () => {
    stubBrowser({ ua: IOS_17_UA });
    assert.deepEqual(await faceIdSupport(), { ok: false, reason: FACE_ID_IOS_MESSAGE });
  });

  it("no platform authenticator asks the user to set up Face ID first", async () => {
    stubBrowser({ ua: IOS_18_UA, uvpa: false });
    const support = await faceIdSupport();
    assert.equal(support.ok, false);
    assert.match(support.ok === false ? support.reason : "", /Set up Face ID/);
  });

  it("a device that already reported no PRF stays hidden", async () => {
    stubBrowser({ ua: IOS_18_UA, unsupportedFlag: true });
    assert.deepEqual(await faceIdSupport(), { ok: false, reason: FACE_ID_NO_PRF_MESSAGE });
  });
});

describe("faceIdErrText", () => {
  it("a cancelled or timed-out prompt says so plainly", () => {
    const cancelled = Object.assign(new Error("The operation either timed out or was not allowed."), { name: "NotAllowedError" });
    assert.match(faceIdErrText(cancelled), /cancelled or timed out/);
    const aborted = Object.assign(new Error("Aborted"), { name: "AbortError" });
    assert.match(faceIdErrText(aborted), /cancelled or timed out/);
  });

  it("a passkey without PRF is the no-PRF message", () => {
    const err = Object.assign(new Error("Not supported"), { name: "NotSupportedError" });
    assert.equal(faceIdErrText(err), FACE_ID_NO_PRF_MESSAGE);
  });

  it("an existing passkey tells the user to tap again", () => {
    const err = Object.assign(new Error("Already exists"), { name: "InvalidStateError" });
    assert.match(faceIdErrText(err), /already on this iPhone/);
  });

  it("a FaceIdUnsupportedError keeps its own message", () => {
    assert.equal(faceIdErrText(new FaceIdUnsupportedError("Custom reason.")), "Custom reason.");
  });
});

describe("locked tap leads to password, then setup", () => {
  it("the button decision is unlock-first while locked, start once unlocked", () => {
    assert.deepEqual(faceIdButtonAction({ unlocked: false, support: null }), { action: "unlock-first" });
    assert.deepEqual(faceIdButtonAction({ unlocked: false, support: { ok: true } }), { action: "unlock-first" });
    assert.deepEqual(faceIdButtonAction({ unlocked: true, support: { ok: true } }), { action: "start" });
    assert.deepEqual(faceIdButtonAction({ unlocked: true, support: null }), { action: "start" });
  });

  it("an unsupported browser wins over the lock state, with its reason", () => {
    assert.deepEqual(faceIdButtonAction({ unlocked: false, support: { ok: false, reason: FACE_ID_TELEGRAM_MESSAGE } }), {
      action: "unsupported",
      reason: FACE_ID_TELEGRAM_MESSAGE,
    });
  });

  it("the setup request is one-shot: the offer takes it once", () => {
    assert.equal(takeFaceIdSetupRequest(), false);
    requestFaceIdSetup();
    assert.equal(takeFaceIdSetupRequest(), true);
    assert.equal(takeFaceIdSetupRequest(), false);
  });

  it("turnOnFaceId refuses while the wallet is locked, before any prompt", async () => {
    await assert.rejects(() => turnOnFaceId(), /Unlock SolPortal first/);
  });
});
