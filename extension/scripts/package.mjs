// Static Chrome Web Store checks (host permissions: the public devnet RPC + the SolPortal mainnet RPC proxy only) on extension/dist, then zips it with manifest.json at the root.
// Usage: node extension/scripts/package.mjs [out.zip]
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const out = resolve(process.argv[2] ?? join(root, "solportal-extension.zip"));
const fail = [];
const ok = (m) => console.log(`PASS ${m}`);
const bad = (m) => (fail.push(m), console.log(`FAIL ${m}`));
const expect = (cond, okMsg, badMsg) => (cond ? ok(okMsg) : bad(badMsg));

const files = [];
(function walk(d) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(p);
  }
})(dist);

const m = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8"));
expect(m.manifest_version === 3, "manifest_version 3", "manifest_version is not 3");
const perms = m.permissions ?? [];
const allowed = ["storage", "alarms"];
expect(perms.every((p) => allowed.includes(p)), `permissions = ${JSON.stringify(perms)}`, `unexpected permissions ${JSON.stringify(perms)}`);
expect(
  JSON.stringify([...(m.host_permissions ?? [])].sort()) ===
    JSON.stringify(["https://api.devnet.solana.com/*", "https://app.solportalwallet.com/*", "https://solportal-wallet.vercel.app/*", "https://solportalwallet.com/*"]),
  `host_permissions = ${JSON.stringify(m.host_permissions)}`,
  `host_permissions ${JSON.stringify(m.host_permissions)}`,
);
expect(!m.content_security_policy, "default MV3 CSP (no override)", "content_security_policy overridden");
expect(!m.optional_permissions && !m.optional_host_permissions, "no optional permissions", "optional permissions present");
expect(!m.externally_connectable, "no externally_connectable", "externally_connectable present");
for (const ref of [m.background.service_worker, m.action.default_popup, ...m.content_scripts.flatMap((c) => c.js), ...Object.values(m.icons)]) {
  if (!files.includes(join(dist, ref))) bad(`manifest references missing file ${ref}`);
}
ok("all manifest-referenced files exist");

const js = files.filter((f) => /\.(m?js|html)$/.test(f));
const patterns = [
  [/\beval\s*\(/, "eval("],
  [/new\s+Function\s*\(/, "new Function("],
  [/[^.\w]Function\s*\(\s*["'`]/, "Function('...')"],
  [/set(?:Timeout|Interval)\s*\(\s*["'`]/, "string setTimeout/setInterval"],
  [/importScripts\s*\(/, "importScripts("],
  [/<script[^>]+src\s*=\s*["']https?:/i, "remote <script src>"],
  [/import\s*\(\s*["'`]https?:/, "remote dynamic import"],
  [/\bimport\s+[^;]*from\s*["'`]https?:/, "remote static import"],
];
for (const f of js) {
  const src = readFileSync(f, "utf8");
  for (const [re, name] of patterns) if (re.test(src)) bad(`${relative(dist, f)} contains ${name}`);
}
if (!fail.some((x) => x.includes("contains"))) ok(`no eval / new Function / remote code in ${js.length} JS+HTML files`);
const sizeKb = files.reduce((n, f) => n + statSync(f).size, 0) / 1024;
ok(`dist size ${sizeKb.toFixed(0)} KB, ${files.length} files`);

if (fail.length) {
  console.error(`\n${fail.length} check(s) failed; not zipping.`);
  process.exit(1);
}
rmSync(out, { force: true });
execFileSync("zip", ["-q", "-r", "-X", out, "."], { cwd: dist });
const listing = execFileSync("unzip", ["-Z1", out], { encoding: "utf8" }).split("\n");
if (listing.includes("manifest.json")) ok(`manifest.json at zip root -> ${out}`);
else {
  bad("manifest.json not at zip root");
  process.exit(1);
}
