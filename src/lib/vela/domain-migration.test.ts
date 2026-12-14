// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  assertCreationAllowed,
  canonicalRedirectUrl,
  classifyHost,
  inspectOriginStorage,
  migrationDecision,
  type EnumerableStore,
} from "@/lib/vela/domain-migration";

function store(entries: Record<string, string> = {}): EnumerableStore {
  const mem = new Map(Object.entries(entries));
  return {
    getItem: (k) => (mem.has(k) ? mem.get(k)! : null),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
}

const ALIAS = "solportal-wallet.vercel.app";
const at = (hostname: string, pathname = "/", search = "") => ({ hostname, pathname, search });

test("hosts: canonical, known old production, local, and everything else untouched", () => {
  assert.equal(classifyHost("app.solportalwallet.com"), "canonical");
  assert.equal(classifyHost("APP.SolPortalWallet.com."), "canonical");
  for (const h of [ALIAS, "solportalwallet.com", "www.solportalwallet.com"]) assert.equal(classifyHost(h), "old-production", h);
  for (const h of ["localhost", "wallet.localhost", "127.0.0.1", "::1", "[::1]"]) assert.equal(classifyHost(h), "local", h);
  // Previews stay testable; lookalikes and subdomains of known hosts are never production.
  for (const h of [
    "solportal-wallet-git-fix-joes-projects.vercel.app",
    "solportal-wallet-abc123.vercel.app",
    "preview.grokgsac.com",
    "evil-solportal-wallet.vercel.app",
    "solportal-wallet.vercel.app.evil.com",
    "app.solportalwallet.com.evil.com",
    "x.app.solportalwallet.com",
    "",
  ])
    assert.equal(classifyHost(h), "other", h);
});

test("storage: truly empty, preferences and proven-empty lists are empty", () => {
  assert.equal(inspectOriginStorage(store()).state, "empty");
  assert.equal(
    inspectOriginStorage(
      store({
        "solportal.network.pref.reset.v2": "1",
        "solportal.mainnet.terms.v1": "{}",
        "solportal:sparks:v2": "{}",
        "solportal.partner-ref.v1": "{}",
        "solportal.mainnet.vaults.v1": "[]",
        "solportal.claim-links.v1": "[]",
        "vela-sandbox-v1": JSON.stringify({ state: { wallet: null, accounts: [] }, version: 0 }),
        "someone-elses-key": "x",
      }),
    ).state,
    "empty",
  );
});

test("storage: every wallet and claim record counts, corrupt entries included", () => {
  const walletKeys: Record<string, string> = {
    "solportal.mainnet.vault.v1": "{}",
    "solportal.mainnet.vaults.v1": "[{}]",
    "solportal.mainnet.keyring.v1": "{}",
    "solportal.mainnet.wallets.v2": "[{}]",
    "solportal.mainnet.recovery-archive.v1": "[{}]",
    "solportal.mainnet.faceid-pending.v1": "{}",
    "solportal.claim-links.v1": "[{}]",
    "solportal-devnet-key-v1": "legacy",
    "vela-sandbox-v1": JSON.stringify({ state: { wallet: { address: "x" }, accounts: [] } }),
  };
  for (const [key, value] of Object.entries(walletKeys))
    assert.equal(inspectOriginStorage(store({ [key]: value })).state, "wallet", key);
  assert.equal(
    inspectOriginStorage(store({ "vela-sandbox-v1": JSON.stringify({ state: { wallet: null, accounts: [{}] } }) })).state,
    "wallet",
  );
});

test("storage: wallet-adjacent records and per-wallet prefixes are never left behind", () => {
  for (const key of [
    "solportal.mainnet.active.v1",
    "solportal.mainnet.backup-pending.v1",
    "solportal.ton-connect.sessions.v1",
    "solportal.xchain.swaps.v1",
    "solportal.ton.send-unknown.v1:EQabc",
    "solportal.ton.unstake-pending.v1:EQabc",
  ]) {
    const value = key.includes("backup") || key.includes("xchain") ? "[{}]" : "{}";
    assert.equal(inspectOriginStorage(store({ [key]: value })).state, "records", key);
  }
});

test("storage: corrupt, unknown and unreadable never read as empty", () => {
  assert.equal(inspectOriginStorage(store({ "solportal.mainnet.vaults.v1": "{broken" })).state, "unknown");
  assert.equal(inspectOriginStorage(store({ "solportal.mainnet.wallets.v2": "{}" })).state, "unknown");
  assert.equal(inspectOriginStorage(store({ "vela-sandbox-v1": "nope" })).state, "unknown");
  assert.equal(inspectOriginStorage(store({ "solportal.mainnet.future-wallet.v9": "{}" })).state, "unknown");
  assert.equal(inspectOriginStorage(null).state, "unknown");
  const throws: EnumerableStore = {
    getItem: () => {
      throw new Error("blocked");
    },
    key: () => "solportal.mainnet.vault.v1",
    length: 1,
  };
  assert.equal(inspectOriginStorage(throws).state, "unknown");
  const noEnumerate: EnumerableStore = {
    getItem: () => null,
    key: () => {
      throw new Error("blocked");
    },
    length: 1,
  };
  assert.equal(inspectOriginStorage(noEnumerate).state, "unknown");
});

test("redirect: allowlisted path and public query only, constant host, no fragment", () => {
  assert.equal(canonicalRedirectUrl("/", ""), "https://app.solportalwallet.com/");
  assert.equal(canonicalRedirectUrl("/", "?ref=abc&source=pwa&seed=nope&next=https://evil.com"), "https://app.solportalwallet.com/?ref=abc&source=pwa");
  assert.equal(
    canonicalRedirectUrl("/xray", "?address=Abc123&g=A%2B&sc=97&sig=deadbeef&v=2&password=nope"),
    "https://app.solportalwallet.com/xray?address=Abc123&g=A%2B&sc=97&sig=deadbeef&v=2",
  );
  assert.equal(canonicalRedirectUrl("/token-check/", "?address=Mint111"), "https://app.solportalwallet.com/token-check?address=Mint111");
  assert.equal(canonicalRedirectUrl("/ton-nfts", "?address=EQabc&own=1"), "https://app.solportalwallet.com/ton-nfts?address=EQabc&own=1");
  // Duplicated, oversized and whitespace/control values are dropped, not carried.
  assert.equal(canonicalRedirectUrl("/xray", "?address=a&address=b"), "https://app.solportalwallet.com/xray");
  assert.equal(canonicalRedirectUrl("/xray", `?address=${"a".repeat(300)}`), "https://app.solportalwallet.com/xray");
  assert.equal(canonicalRedirectUrl("/xray", "?address=a%20b"), "https://app.solportalwallet.com/xray");
  assert.equal(canonicalRedirectUrl("/xray", "?address=a%0Ab"), "https://app.solportalwallet.com/xray");
});

test("redirect: secret-bearing and unknown paths stay where they are", () => {
  for (const p of ["/claim", "/claim/", "/partner", "/partner/link", "/api/rpc", "/admin", "//evil.com", "/xray/extra", ""])
    assert.equal(canonicalRedirectUrl(p, "?address=x"), null, p);
});

test("decision: only a proven-empty old production host redirects", () => {
  assert.deepEqual(migrationDecision(at(ALIAS), store()), { action: "redirect", url: "https://app.solportalwallet.com/" });
  assert.deepEqual(migrationDecision(at(ALIAS), store({ "solportal.mainnet.keyring.v1": "{}" })), { action: "banner", storage: "wallet" });
  assert.deepEqual(migrationDecision(at(ALIAS), store({ "solportal.mainnet.vaults.v1": "{broken" })), { action: "banner", storage: "unknown" });
  assert.deepEqual(migrationDecision(at(ALIAS), null), { action: "banner", storage: "unknown" });
  // A claim link on an empty old host is never rebuilt without its fragment secret.
  assert.deepEqual(migrationDecision(at(ALIAS, "/claim"), store()), { action: "none" });
  // Any fragment (Telegram launch data included) stays put: never carried, never dropped.
  assert.deepEqual(migrationDecision({ ...at(ALIAS), hash: "#tgWebAppData=abc" }, store()), { action: "none" });
  assert.deepEqual(migrationDecision({ ...at(ALIAS), hash: "#" }, store()), { action: "redirect", url: "https://app.solportalwallet.com/" });
  for (const h of ["app.solportalwallet.com", "localhost", "solportal-wallet-git-x.vercel.app", "preview.grok.mil"]) {
    assert.deepEqual(migrationDecision(at(h), store()), { action: "none" }, h);
    assert.deepEqual(migrationDecision(at(h), store({ "solportal.mainnet.keyring.v1": "{}" })), { action: "none" }, h);
  }
});

test("creation: refused on old production, allowed canonical, local, preview and with no window", () => {
  for (const h of [ALIAS, "solportalwallet.com", "www.solportalwallet.com"])
    assert.throws(() => assertCreationAllowed(h), /old address/, h);
  for (const h of ["app.solportalwallet.com", "localhost", "solportal-wallet-git-x.vercel.app", ""]) assertCreationAllowed(h);
  assertCreationAllowed(); // node test: no window, no origin to trap a wallet on
});

test("wiring: creation is guarded, unlock and recovery are not", () => {
  const mainnet = readFileSync(new URL("./mainnet.ts", import.meta.url), "utf8");
  const body = (name: string) => {
    const start = mainnet.indexOf(`export async function ${name}`) >= 0 ? mainnet.indexOf(`export async function ${name}`) : mainnet.indexOf(`export function ${name}`);
    assert.ok(start >= 0, name);
    return mainnet.slice(start, mainnet.indexOf("\nexport ", start + 1));
  };
  for (const name of ["createFirstWallet", "addMainnetWallet", "turnOnFaceId"]) assert.match(body(name), /assertCreationAllowed\(\)/, name);
  for (const name of ["unlockWithPassword", "unlockWithFaceIdNow", "recoverWithSecret", "recoverWithFaceIdNow", "migrateActiveWallet", "changeAppPassword"])
    assert.doesNotMatch(body(name), /assertCreationAllowed/, name);
  // Finishing a passkey that already exists on the old address stays allowed.
  assert.match(body("turnOnFaceId"), /faceIdPending\(localStorage\)/);
  const root = readFileSync(new URL("../../routes/__root.tsx", import.meta.url), "utf8");
  assert.match(root, /<DomainMigrationBanner \/>/);
});

test("banner copy: no secret transfer, no dismiss, canonical link only", () => {
  const banner = readFileSync(new URL("../../components/vela/domain-migration-banner.tsx", import.meta.url), "utf8");
  assert.match(banner, /Don't clear this browser's data/);
  assert.match(banner, /public address matches/);
  assert.match(banner, /new Face ID/);
  assert.match(banner, /href=\{CANONICAL_ORIGIN\}/);
  assert.doesNotMatch(banner, /clipboard|localStorage\.setItem|fetch\(|location\.hash|setStorage\(null\)/i);
});
