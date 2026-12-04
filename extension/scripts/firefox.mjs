// Builds a Firefox (AMO) package from extension/dist: swaps the MV3 service worker for
// background.scripts (Firefox has no extension service workers), adds the gecko add-on ID,
// the minimum Firefox version (140, for built-in data consent and world: "MAIN"), and
// the required data_collection_permissions. Usage: node extension/scripts/firefox.mjs [out.zip]
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const ff = join(root, "dist-firefox");
const out = resolve(process.argv[2] ?? join(root, "solportal-firefox.zip"));
rmSync(ff, { recursive: true, force: true });
cpSync(dist, ff, { recursive: true });

const m = JSON.parse(readFileSync(join(ff, "manifest.json"), "utf8"));
const sw = m.background.service_worker;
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
writeFileSync(join(ff, "manifest.json"), JSON.stringify(m, null, 2) + "\n");
rmSync(out, { force: true });
execFileSync("zip", ["-q", "-r", "-X", out, "."], { cwd: ff });
console.log(`Firefox package -> ${out}`);
