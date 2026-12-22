import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAINNET_TERMS_REFUSAL, TERMS_VERSION, mainnetTermsPrompt, mainnetTermsRefusal } from "../src/shared/networks.ts";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("Terms bump: existing mainnet and new users prompt, accepted current does not loop, devnet decline is free", () => {
  assert.equal(TERMS_VERSION, "2026-12-18.3");
  // Background/web collapse old, missing, corrupt and wrong-type acks to false before this rule.
  assert.equal(mainnetTermsPrompt("mainnet", false), true);
  assert.equal(mainnetTermsPrompt("mainnet", true), false);
  assert.equal(mainnetTermsPrompt("devnet", false), false);
  assert.equal(mainnetTermsPrompt("devnet", true), false);
});

test("Terms gates compare exact version and 18+ copy is in both checkboxes", () => {
  const web = read("src/lib/vela/terms-ack.ts");
  const bg = read("extension/src/background/index.ts");
  const page = read("src/components/vela/mainnet-page.tsx");
  const popup = read("extension/src/ui/popup.tsx");
  assert.match(web, /\.terms === TERMS_VERSION/);
  assert.match(web, /catch \{\s*return false;/);
  assert.match(bg, /s\.mainnetAck === TERMS_VERSION/);
  assert.match(bg, /mainnetAck: TERMS_VERSION/);
  for (const s of [page, popup]) assert.match(s, /18 or older \(SolPortal is 18\+ only, with no parent-or-guardian exception\)/);
  // Web gates before active wallet; extension gates a wallet already left on mainnet, decline = devnet.
  assert.ok(page.indexOf("if (!acked)") < page.indexOf("if (!active)"));
  assert.match(popup, /mainnetTermsPrompt\(network, state\.mainnetAck\)/);
  assert.match(popup, /onCancel=\{\(\) => void switchTo\("devnet"\)\}/);
  assert.match(popup, /next === network && !acceptMainnetRisk/);
});

test("Terms disclose cross-chain affiliate/partner fees and devnet bearer claim links, no private split", () => {
  const t = read("public/terms.html");
  assert.match(t, /Instaswap's fee, network fees, a SolPortal affiliate fee, and a partner fee/);
  assert.match(t, /SolPortal may earn the affiliate fee/);
  assert.doesNotMatch(t, /50\/50|2\.25%|75% of/);
  assert.match(t, /Claim links are devnet practice unless the app expressly offers mainnet claim links; availability is shown in the app and may be unavailable/);
  assert.doesNotMatch(t, /mainnet claim links are (live|available)/);
  assert.match(t, /bearer link: its URL fragment carries the one-time key, so whoever holds the full link can claim/);
  assert.match(t, /75 GRAM and 50 USDT in total per TON Connect/);
  assert.match(t, /approval cap, which counts the network and priority fee/);
});

test("README Eternal demo door is at top and local key limits are honest", () => {
  const r = read("README.md");
  assert.ok(r.indexOf("Colosseum Eternal: try the demo wallet") < r.indexOf("## What's live"));
  assert.match(r, /https:\/\/app\.solportalwallet\.com\/\?demo=1&v=2/);
  assert.doesNotMatch(r, /Judge quick start|Long Tail|Superteam|Consumer Apps track|Analytics, Data & Media/);
  assert.match(r, /open beta and is not independently audited, so mainnet beta caps stay/);
  assert.match(r, /https:\/\/app\.solportalwallet\.com\/token-check/);
  assert.match(r, /https:\/\/app\.solportalwallet\.com\/survival-radar/);
  assert.match(r, /demo and live tools need no wallet, key, or funds/);
  assert.match(r, /Analyst-or-above CoinGecko key or shows a clean unavailable/);
  assert.doesNotMatch(r, /\(0\.85% platform fee\)|mainnet, 0\.85% of each swap/);
});

test("revealed password text is not capitalized, corrected or spellchecked", () => {
  for (const p of ["src/components/vela/password-field.tsx", "extension/src/ui/password-field.tsx"])
    assert.match(read(p), /autoCapitalize="none" autoCorrect="off" spellCheck=\{false\}/);
});

test("background Terms refusal: exact current only on mainnet, devnet always free", () => {
  for (const ack of [undefined, null, true, "2026-12-01", 20261216, { terms: TERMS_VERSION }, `${TERMS_VERSION} `]) {
    assert.equal(mainnetTermsRefusal("mainnet", ack), MAINNET_TERMS_REFUSAL, JSON.stringify(ack));
    assert.equal(mainnetTermsRefusal("devnet", ack), null, "devnet still works");
  }
  assert.equal(mainnetTermsRefusal("mainnet", TERMS_VERSION), null);
  assert.match(MAINNET_TERMS_REFUSAL, /Open SolPortal and accept the current Terms/);
});

test("background refuses every approve method and ui:send before domain, limits or signing", () => {
  const bg = read("extension/src/background/index.ts");
  const approve = bg.slice(bg.indexOf("async function approve"), bg.indexOf("// ---------- popup"));
  const gate = approve.indexOf("mainnetTermsRefusal(p.network");
  assert.ok(gate > approve.indexOf("sessionKeypair()"), "already-unlocked wallet is still checked");
  for (const later of ["domainRiskOf(p)", "enforceMainnetLimits(p", "switch (params.method)", "signMessage(message", "signTx(fromB64"])
    assert.ok(gate < approve.indexOf(later), later);
  for (const method of ["standard:connect", "solana:signMessage", "solana:signTransaction", "solana:signAllTransactions", "solana:signAndSendTransaction"])
    assert.ok(approve.indexOf(`case "${method}"`) > gate, method);
  const send = bg.slice(bg.indexOf('case "ui:send"'), bg.indexOf('case "ui:revoke"'));
  assert.ok(send.indexOf("mainnetTermsRefusal(network") < send.indexOf("connectionFor(network)"));
  assert.ok(send.indexOf("mainnetTermsRefusal(network") < send.indexOf("tx.sign(kp)"));
  assert.match(bg, /connected\.includes\(origin\)\) \{\s*const refusal = mainnetTermsRefusal/, "silent existing connect cannot bypass");
  assert.match(bg, /params\.method === "standard:disconnect"/, "disconnect stays free");
  const ui = read("extension/src/ui/approve.tsx");
  assert.match(ui, /data-testid="terms-blocked"/);
  assert.match(ui, /busy \|\| termsBlocked \|\| !data\.unlocked/);
  assert.match(ui, /!data\.unlocked && !termsBlocked/, "approval window does not offer unlock before Terms");
});
