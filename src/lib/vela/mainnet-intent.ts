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
