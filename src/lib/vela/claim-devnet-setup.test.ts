// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEVNET_SETUP_COPY,
  PUBLIC_FAUCET,
  balanceRefreshNote,
  devnetSetupStep,
  faucetErrorText,
  formatSol,
  readBalance,
  startBalancePoll,
  type BalanceRead,
} from "./claim-devnet-setup.ts";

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

/* ---------------- Balance refresh ---------------- */

test("readBalance returns the balance, or a readable error instead of throwing", async () => {
  assert.deepEqual(await readBalance(async () => 1.5), { ok: true, sol: 1.5 });
  assert.deepEqual(await readBalance(async () => 0), { ok: true, sol: 0 });
  const busy = await readBalance(async () => {
    throw new Error("429 Too Many Requests");
  });
  assert.equal(busy.ok, false);
  assert.match((busy as { error: string }).error, /busy/);
  const dropped = await readBalance(async () => {
    throw new TypeError("Load failed");
  });
  assert.match((dropped as { error: string }).error, /Connection dropped/);
  assert.equal((await readBalance(async () => Number.NaN)).ok, false);
});

test("refresh note: arrived, still zero, or the error", () => {
  assert.equal(balanceRefreshNote({ ok: true, sol: 2 }), "Test SOL arrived: 2 SOL.");
  assert.match(balanceRefreshNote({ ok: true, sol: 0 }), /Still 0 SOL/);
  assert.match(balanceRefreshNote({ ok: false, error: "boom" }), /Couldn't check the balance: boom/);
  assert.equal(formatSol(0), "0");
  assert.equal(formatSol(1.25), "1.25");
  assert.equal(formatSol(10), "10");
});

function manualScheduler() {
  const queue: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  const schedule = (fn: () => void, ms: number) => {
    const job = { fn, ms, cancelled: false };
    queue.push(job);
    return () => {
      job.cancelled = true;
    };
  };
  const runNext = async () => {
    const job = queue.shift();
    if (!job) return false;
    if (!job.cancelled) job.fn();
    await new Promise((r) => setImmediate(r));
    return true;
  };
  return { queue, schedule, runNext };
}

test("faucet poll: every 5 s, stops when SOL arrives", async () => {
  const s = manualScheduler();
  const reads: BalanceRead[] = [{ ok: true, sol: 0 }, { ok: false, error: "x" }, { ok: true, sol: 1 }, { ok: true, sol: 5 }];
  const seen: BalanceRead[] = [];
  startBalancePoll({ read: async () => reads.shift()!, onResult: (r) => seen.push(r), schedule: s.schedule });
  assert.equal(s.queue[0].ms, 5_000);
  while (await s.runNext());
  assert.deepEqual(seen, [{ ok: true, sol: 0 }, { ok: false, error: "x" }, { ok: true, sol: 1 }]);
  assert.equal(reads.length, 1, "no read after SOL arrived");
});

test("faucet poll: gives up after 60 s (12 reads at 5 s) and stop() cancels", async () => {
  const s = manualScheduler();
  let n = 0;
  startBalancePoll({ read: async () => (n++, { ok: true, sol: 0 }), onResult: () => undefined, schedule: s.schedule });
  while (await s.runNext());
  assert.equal(n, 12);

  const s2 = manualScheduler();
  let m = 0;
  const stop = startBalancePoll({ read: async () => (m++, { ok: true, sol: 0 }), onResult: () => undefined, schedule: s2.schedule });
  await s2.runNext();
  stop();
  while (await s2.runNext());
  assert.equal(m, 1);
});

test("Claim links page: refresh shows a spinner and the result, polls after the faucet opens", () => {
  assert.equal(PUBLIC_FAUCET, "https://faucet.solana.com");
  assert.match(claimPage, /animate-spin/);
  assert.match(claimPage, /balanceRefreshNote\(r\)/);
  assert.match(claimPage, /startBalancePoll\(/);
  assert.match(claimPage, /visibilitychange/);
  assert.match(claimPage, /setFaucetHint\(false\)/, "faucet steps hide once SOL arrives");
  assert.ok(!/Your address is copied/.test(DEVNET_SETUP_COPY.faucetHint), "hint doesn't claim a copy that may have failed");
});
