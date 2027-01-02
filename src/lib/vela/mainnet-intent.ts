// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Tiny hand-off with no crypto imports, so the sandbox sheet can link to the mainnet import without pulling web3.js into its bundle. */
import type { SwapPrefill } from "@/lib/vela/store";

/* ---------------- "open the mainnet import" hand-off (memory only) ---------------- */

let importRequested = false;
export const MAINNET_IMPORT_EVENT = "solportal:mainnet-import";

/** Asks the Mainnet Wallet page to open straight on Add → Import (e.g. from the sandbox Add wallet sheet). */
export function requestMainnetImport(): void {
  importRequested = true;
  // The Mainnet page may already be open under the sheet; it listens for this too.
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MAINNET_IMPORT_EVENT));
}

/** Read once by the Mainnet Wallet page on mount. */
export function takeMainnetImportRequest(): boolean {
  const r = importRequested;
  importRequested = false;
  return r;
}

/* ---------------- "turn on Face ID" hand-off (memory only) ---------------- */

let faceIdSetupRequested = false;
export const FACE_ID_SETUP_EVENT = "solportal:faceid-setup";

/**
 * The Security page's Face ID button, tapped while the wallet is locked (or unlocked): asks the
 * Mainnet Wallet page to show Face ID setup as soon as the session allows it. The setup prompt
 * itself still needs its own tap — WebKit only allows navigator.credentials inside the user
 * gesture — so this hands the request over instead of starting the prompt from here.
 */
export function requestFaceIdSetup(): void {
  faceIdSetupRequested = true;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(FACE_ID_SETUP_EVENT));
}

/** Read once by the Face ID offer, when it mounts on an unlocked session. */
export function takeFaceIdSetupRequest(): boolean {
  const r = faceIdSetupRequested;
  faceIdSetupRequested = false;
  return r;
}

/* ---------------- "open Swap after unlock" hand-off (memory only) ---------------- */


/** A Swap request older than this is dropped, so a forgotten tap never yanks someone to Swap later. */
export const SWAP_AFTER_UNLOCK_TTL_MS = 10 * 60 * 1000;

type SwapIntent = { prefill: SwapPrefill | null; at: number };
let swapIntent: SwapIntent | null = null;
let buyIntent: { at: number } | null = null;

/**
 * Remembers "take me to Swap" while the Mainnet Wallet is locked. The wallet page reads it once,
 * the moment it unlocks (Face ID or password alike), and opens Swap instead of the wallet screen.
 * Holds only the swap prefill (token symbols / mint), never keys, passwords or passkey data.
 */
export function requestSwapAfterUnlock(prefill: SwapPrefill | null = null, now: number = Date.now()): void {
  swapIntent = { prefill, at: now };
  buyIntent = null; // latest explicit destination wins
}

/** True while a fresh Swap request is waiting (does not consume it). */
export function hasSwapAfterUnlock(now: number = Date.now()): boolean {
  return swapIntent !== null && now - swapIntent.at <= SWAP_AFTER_UNLOCK_TTL_MS;
}

/** Read once on unlock: the request (prefill may be null) or null when none / expired. Always clears it. */
export function takeSwapAfterUnlock(now: number = Date.now()): { prefill: SwapPrefill | null } | null {
  const r = swapIntent;
  swapIntent = null;
  if (!r || now - r.at > SWAP_AFTER_UNLOCK_TTL_MS) return null;
  return { prefill: r.prefill };
}

/** Drops a waiting request (the person turned it off or left the lock screen). */
export function clearSwapAfterUnlock(): void {
  swapIntent = null;
}

/* ---------------- "return to Buy after unlock" hand-off (memory only) ---------------- */

/**
 * Remembers "take me back to Buy" while the Mainnet Wallet is locked (Joe 2026-12-30: tap
 * Buy, unlock, landed on the Mainnet Wallet instead of Buy). Same rules as Swap: memory
 * only, same TTL, read once on unlock, holds no keys/passwords/amounts. Requesting Buy
 * drops a waiting Swap request and vice versa — the latest explicit destination wins.
 * Unlike Swap (toggled on the lock screen itself), Buy is requested before the lock screen
 * mounts and that screen remounts while the wallet loads, so an unmount must NOT clear it
 * (proved in the 2026-12-30 fixture drive); the TTL bounds a forgotten request instead.
 */
export function requestBuyAfterUnlock(now: number = Date.now()): void {
  buyIntent = { at: now };
  swapIntent = null;
}

/** Drops a waiting Buy request (the person left the lock screen without unlocking). */
export function clearBuyAfterUnlock(): void {
  buyIntent = null;
}

function takeBuyAfterUnlock(now: number): boolean {
  const r = buyIntent;
  buyIntent = null;
  return r !== null && now - r.at <= SWAP_AFTER_UNLOCK_TTL_MS;
}

/* ---------------- "add a recovery-phrase wallet" hand-off (memory only) ---------------- */

let phraseWalletRequested = false;
export const PHRASE_WALLET_EVENT = "solportal:phrase-wallet";

/** Asks the Mainnet Wallet page to open Add, recovery phrase only (TON Home's private-key state: TON is derived from the phrase). */
export function requestPhraseWallet(): void {
  phraseWalletRequested = true;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PHRASE_WALLET_EVENT));
}

/** Read once by the Mainnet Wallet page. */
export function takePhraseWalletRequest(): boolean {
  const r = phraseWalletRequested;
  phraseWalletRequested = false;
  return r;
}

/* ---------------- "add a wallet, from TON Home" hand-off (memory only) ---------------- */

let tonHomeAddRequested = false;
export const TON_HOME_ADD_EVENT = "solportal:ton-home-add-wallet";

/**
 * Asks the Mainnet Wallet page to open straight on Add (every option, as its own switcher
 * offers), asked for from TON Home's switcher sheet: saving or cancelling returns to TON
 * Home instead of stranding the user on the Solana screen.
 */
export function requestTonHomeAddWallet(): void {
  tonHomeAddRequested = true;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(TON_HOME_ADD_EVENT));
}

/** Read once by the Mainnet Wallet page. */
export function takeTonHomeAddWalletRequest(): boolean {
  const r = tonHomeAddRequested;
  tonHomeAddRequested = false;
  return r;
}

/* ---------------- "add a wallet, from web Home" hand-off (memory only) ---------------- */

let homeAddRequested = false;
export const HOME_ADD_EVENT = "solportal:home-add-wallet";

/**
 * Asks the Mainnet Wallet page to open straight on Add (every option, as its own switcher
 * offers), asked for from web Home's switcher sheet (Joe 2027-01-02): saving or cancelling
 * returns to Home instead of stranding the user on the wallet detail screen.
 */
export function requestHomeAddWallet(): void {
  homeAddRequested = true;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(HOME_ADD_EVENT));
}

/** Read once by the Mainnet Wallet page. */
export function takeHomeAddWalletRequest(): boolean {
  const r = homeAddRequested;
  homeAddRequested = false;
  return r;
}

/* ---------------- "land on Home after switching wallets" hand-off (memory only) ---------------- */

let homeIntent: { walletId: string; at: number } | null = null;

/**
 * Remembers "this switch ends on Home" for the web Solana app. The switcher only lives on
 * the Mainnet Wallet details / lock screen, so without this a switch that needs the password
 * (or opens straight away) strands the person on that subpage instead of the normal Home card.
 * Holds only the target wallet's local id, never keys or passwords. Telegram never sets it:
 * TON Home's switcher rules (mode.ts) stay exact.
 */
export function requestHomeAfterSwitch(walletId: string, now: number = Date.now()): void {
  homeIntent = { walletId, at: now };
}

/** Drops a waiting request, but only the one for `walletId` (the lock screen remounts on a switch, and the old wallet's screen must not clear the new wallet's request). */
export function clearHomeAfterSwitch(walletId?: string): void {
  if (!walletId || homeIntent?.walletId === walletId) homeIntent = null;
}

/**
 * Read once the moment the active wallet is unlocked: where unlock lands.
 * An explicit "go to Swap" or "back to Buy" wins; a deliberate destination already waiting on this page
 * (Send/Receive sheet, cross-chain target) stays put and drops the Home request; otherwise
 * a fresh switch request for exactly this wallet lands on Home. Expired requests are dropped.
 */
export function takeUnlockLanding(
  walletId: string,
  deliberate: boolean,
  now: number = Date.now(),
): { kind: "swap"; prefill: SwapPrefill | null } | { kind: "buy" } | { kind: "home" } | null {
  const swap = takeSwapAfterUnlock(now);
  const buy = takeBuyAfterUnlock(now);
  const home = homeIntent;
  homeIntent = null;
  if (swap) return { kind: "swap", prefill: swap.prefill };
  if (buy) return { kind: "buy" };
  if (deliberate || !home || home.walletId !== walletId || now - home.at > SWAP_AFTER_UNLOCK_TTL_MS) return null;
  return { kind: "home" };
}
