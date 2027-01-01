// Builds a Firefox (AMO) package from extension/dist: swaps the MV3 service worker for
// background.scripts (Firefox has no extension service workers), adds the gecko add-on ID,
// the minimum Firefox version (140, for built-in data consent and world: "MAIN"), and
// the required data_collection_permissions. Usage: node extension/scripts/firefox.mjs [out.zip]
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * The Chrome manifest, rewritten for Firefox. Pure so tests can pin it: the
 * service worker becomes background.scripts (same bundle), the Chrome-only
 * minimum version goes, and the gecko block carries the add-on ID, the
 * Firefox 140 floor (built-in data consent + world: "MAIN" content scripts)
 * and the data-collection declaration. Everything else — permissions, host
 * permissions, content scripts, version — is byte-identical to Chrome, so
 * the two stores ship the same wallet.
 * @param {Record<string, any>} chromeManifest
 * @returns {Record<string, any>}
 */
export function firefoxManifest(chromeManifest) {
  const m = JSON.parse(JSON.stringify(chromeManifest));
  const sw = m.background?.service_worker;
  if (!sw) throw new Error("manifest.json has no background.service_worker to convert for Firefox");
  m.background = { scripts: [sw] };
  delete m.minimum_chrome_version;
  m.browser_specific_settings = {
    gecko: {
      id: "wallet@solportal.app",
      strict_min_version: "140.0",
      // Signed transactions and public addresses go to the Solana RPC the user selected, and the token
      // mints of a Mainnet transaction go to SolPortal's price service. The phishing check runs on the
      // device against a downloaded list, so no browsing or website-activity data leaves the device.
      data_collection_permissions: { required: ["financialAndPaymentInfo"] },
    },
  };
  return m;
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const dist = join(root, "dist");
  const ff = join(root, "dist-firefox");
  const out = resolve(process.argv[2] ?? join(root, "solportal-firefox.zip"));
  rmSync(ff, { recursive: true, force: true });
  cpSync(dist, ff, { recursive: true });

  const m = firefoxManifest(JSON.parse(readFileSync(join(ff, "manifest.json"), "utf8")));
  writeFileSync(join(ff, "manifest.json"), JSON.stringify(m, null, 2) + "\n");
  rmSync(out, { force: true });
  execFileSync("zip", ["-q", "-r", "-X", out, "."], { cwd: ff });
  console.log(`Firefox package -> ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
