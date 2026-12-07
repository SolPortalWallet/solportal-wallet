/** Tiny hand-off with no crypto imports, so the sandbox sheet can link to the mainnet import without pulling web3.js into its bundle. */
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
