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

test("Claim links sender is mainnet-only; devnet setup copy is legacy-only", () => {
  assert.equal(DEVNET_SETUP_COPY.makeWalletButton, "Make a test wallet");
  assert.ok(!/Make a test wallet|Get test SOL|DEVNET_SETUP_COPY|PUBLIC_FAUCET/.test(claimPage), "no testnet sender UI");
  assert.match(claimPage, /const network: ClaimNetwork = "mainnet";/);
  // Saved devnet rows still take back through the devnet connection.
  assert.match(claimPage, /confirmDevnet\(sig\)/);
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

test("Claim Links card in More uses the sealed envelope art", () => {
  // Joe 2026-12-18: the card replaced Wallet Wrapped in Solana Tools and the
  // duplicate row below it is gone, so exactly one door, with envelope art.
  // Mainnet subtitle unchanged; Practice names the simulated demo instead.
  assert.match(moreView, /<SolanaToolCard art="claim-links-emblem\.svg"[^>]*title="Claim Links"[^>]*Send SOL by DM — no address needed[^>]*Practice: seal practice SOL in a link/);
  const root = moreView.slice(moreView.indexOf("function MoreRoot()"), moreView.indexOf("function SolanaToolCard"));
  assert.equal(root.split('setMore("claim-links")').length - 1, 1, "one Claim Links door in More root");
  assert.ok(!moreView.includes("Wallet Wrapped"), "Wrapped card replaced");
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

test("Claim links sender has no faucet refresh/poll UI", () => {
  assert.equal(PUBLIC_FAUCET, "https://faucet.solana.com");
  assert.ok(!/animate-spin|balanceRefreshNote|startBalancePoll/.test(claimPage));
  // visibilitychange exists only to refresh device request records across
  // tabs (PR #595 double-pay guard), never to poll a faucet/balance.
  assert.match(claimPage, /onVisible = \(\) => \{ if \(document\.visibilityState === "visible"\) refresh\(\); \}/);
});
