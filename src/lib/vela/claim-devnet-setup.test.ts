// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEVNET_SETUP_COPY, devnetSetupStep, faucetErrorText } from "./claim-devnet-setup.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const claimPage = read("../../components/vela/claim-links-page.tsx");
const moreView = read("../../components/vela/more-view.tsx");

test("no devnet wallet → the make-wallet step, whatever the balance says", () => {
  assert.equal(devnetSetupStep({ hasWallet: false, balanceSol: null }), "make-wallet");
  assert.equal(devnetSetupStep({ hasWallet: false, balanceSol: 5 }), "make-wallet");
  assert.equal(devnetSetupStep({ hasWallet: false, balanceSol: null, balanceError: true }), "make-wallet");
});

test("wallet with no SOL → get test SOL; with SOL → the create form", () => {
  assert.equal(devnetSetupStep({ hasWallet: true, balanceSol: null }), "checking");
  assert.equal(devnetSetupStep({ hasWallet: true, balanceSol: 0 }), "get-sol");
  assert.equal(devnetSetupStep({ hasWallet: true, balanceSol: 0.5 }), "ready");
  // An unreadable balance doesn't trap the user; the form's simulation still guards the send.
  assert.equal(devnetSetupStep({ hasWallet: true, balanceSol: null, balanceError: true }), "ready");
});

test("faucet errors keep the Devnet page's cooldown / fallback wording", () => {
  assert.match(faucetErrorText(new Error("faucet cooldown: one drip per hour")), /already got free SOL this hour/);
  assert.match(faucetErrorText(new Error("faucet unavailable")), /faucet\.solana\.com/);
});

test("Claim links page shows a 'Make a test wallet' button when there is no devnet wallet", () => {
  assert.equal(DEVNET_SETUP_COPY.makeWalletButton, "Make a test wallet");
  assert.equal(DEVNET_SETUP_COPY.getSolButton, "Get test SOL");
  assert.match(claimPage, /setupStep === "make-wallet"/);
  assert.match(claimPage, /DEVNET_SETUP_COPY\.makeWalletButton/);
  assert.match(claimPage, /createKeypair\(\)/, "make-wallet reuses the devnet key creation");
  assert.match(claimPage, /\.airdrop\(/, "get test SOL reuses the devnet airdrop");
  assert.match(claimPage, /PUBLIC_FAUCET/, "falls back to the public faucet");
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|mjs|html)$/.test(name) && !name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

test("no text points users to a 'More > Devnet' menu (it doesn't exist)", () => {
  const src = fileURLToPath(new URL("../..", import.meta.url));
  const bad = /More\s*(&gt;|>|→|›|\/)\s*Devnet/i;
  const hits = walk(src).filter((f) => bad.test(readFileSync(f, "utf8")));
  assert.deepEqual(hits, []);
  for (const text of Object.values(DEVNET_SETUP_COPY)) assert.ok(!bad.test(text));
});

test("About SolPortal sheet links Terms of Service and Privacy policy; no plain FileText rows in More", () => {
  const about = moreView.slice(moreView.indexOf('<Overlay label="About SolPortal"'));
  const sheet = about.slice(0, about.indexOf("</Overlay>"));
  assert.match(sheet, /href="\/terms\.html"[^>]*>Terms of Service</);
  assert.match(sheet, /href="\/privacy\.html"[^>]*>Privacy policy</);
  assert.ok(!/title="Terms of Service"|title="Privacy policy"/.test(moreView), "Terms/Privacy rows removed from the More list");
  assert.ok(!/\bFileText\b/.test(moreView));
  // Footer links stay.
  assert.match(moreView, /href="\/terms\.html"[^>]*>Terms</);
  assert.match(moreView, /href="\/privacy\.html"[^>]*>Privacy</);
});

test("Claim links row in More uses existing gold emblem art", () => {
  const at = moreView.indexOf('<SettingsRow', moreView.indexOf("<SettingsGroup"));
  const title = moreView.indexOf('title="Claim links"', at);
  const row = moreView.slice(moreView.lastIndexOf("<SettingsRow", title), title);
  const art = row.match(/art="([a-z]+)"/)?.[1];
  assert.ok(art, "Claim links row has art");
  assert.ok(statSync(fileURLToPath(new URL(`../../../public/more-art/${art}.webp`, import.meta.url))).isFile());
});
