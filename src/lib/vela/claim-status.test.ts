// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FUNDING_GRACE_MS, checkClaimLinkStatus, claimRowActions, claimRowLabel, statusErrorText } from "./claim-status.ts";
import type { ClaimHoldings } from "./claim-link.ts";

const FUNDED: ClaimHoldings = { lamports: 1_000_010_000, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" }, bonkRaw: 0n, bonkAccount: false, bonkAta: { kind: "absent" }, pumpRaw: 0n, pumpAccount: false, pumpAta: { kind: "absent" } };
const EMPTY: ClaimHoldings = { lamports: 0, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" }, bonkRaw: 0n, bonkAccount: false, bonkAta: { kind: "absent" }, pumpRaw: 0n, pumpAccount: false, pumpAta: { kind: "absent" } };
const T0 = 1_000_000_000_000;
const noSleep = async () => {};

/** A read that plays back a script: holdings, or an Error to throw. */
function scripted(steps: Array<ClaimHoldings | Error>) {
  let i = 0;
  const read = async () => {
    const step = steps[Math.min(i++, steps.length - 1)]!;
    if (step instanceof Error) throw step;
    return step;
  };
  return { read, calls: () => i };
}

test("funded link → Waiting to be claimed, with Copy and Take back", async () => {
  const s = await checkClaimLinkStatus({ read: scripted([FUNDED]).read, createdAt: T0 - 600_000, takenBack: false, now: () => T0, sleep: noSleep });
  assert.deepEqual(s, { kind: "unclaimed" });
  assert.equal(claimRowLabel(s, false), "Waiting to be claimed");
  assert.deepEqual(claimRowActions(s), { copy: true, takeBack: true, retry: false });
});

test("old empty link → Claimed; taken back → Taken back; no take-back button", async () => {
  const s = await checkClaimLinkStatus({ read: scripted([EMPTY]).read, createdAt: T0 - FUNDING_GRACE_MS - 1, takenBack: false, now: () => T0, sleep: noSleep });
  assert.deepEqual(s, { kind: "empty" });
  assert.equal(claimRowLabel(s, false), "Claimed");
  assert.equal(claimRowLabel(s, true), "Taken back");
  assert.equal(claimRowActions(s).takeBack, false);
});

test("fresh link reads empty before funding confirms, then funded → retried, never shown as Claimed", async () => {
  const r = scripted([EMPTY, EMPTY, FUNDED]);
  const s = await checkClaimLinkStatus({ read: r.read, createdAt: T0 - 2_000, takenBack: false, now: () => T0, sleep: noSleep });
  assert.deepEqual(s, { kind: "unclaimed" });
  assert.equal(r.calls(), 3);
});

test("fresh link still empty after every retry → Confirming funding (page re-checks), not Claimed", async () => {
  const s = await checkClaimLinkStatus({ read: scripted([EMPTY]).read, createdAt: T0 - 2_000, takenBack: false, now: () => T0, sleep: noSleep });
  assert.deepEqual(s, { kind: "funding" });
  assert.equal(claimRowLabel(s, false), "Confirming funding…");
  assert.equal(claimRowActions(s).copy, true);
});

test("a dropped request is retried and the row still gets its real status", async () => {
  const r = scripted([new TypeError("Load failed"), FUNDED]);
  const s = await checkClaimLinkStatus({ read: r.read, createdAt: T0 - 600_000, takenBack: false, now: () => T0, sleep: noSleep });
  assert.deepEqual(s, { kind: "unclaimed" });
  assert.equal(r.calls(), 2);
});

test("true failure → the real reason and a Retry tap, with Copy and Take back still shown", async () => {
  const r = scripted([new TypeError("Failed to fetch")]);
  const s = await checkClaimLinkStatus({ read: r.read, createdAt: T0 - 600_000, takenBack: false, now: () => T0, sleep: noSleep });
  assert.deepEqual(s, { kind: "error", message: "network error" });
  assert.equal(r.calls(), 4);
  assert.equal(claimRowLabel(s, false), "Can't check: network error");
  assert.deepEqual(claimRowActions(s), { copy: true, takeBack: true, retry: true });
});

test("a refused RPC method (the old devnet-proxy bug) fails fast with a plain reason", async () => {
  const err = new Error('failed to get info about accounts: 403 Forbidden: {"error":"method not allowed"}');
  const r = scripted([err]);
  const s = await checkClaimLinkStatus({ read: r.read, createdAt: T0 - 600_000, takenBack: false, now: () => T0, sleep: noSleep });
  assert.deepEqual(s, { kind: "error", message: "the network refused the request" });
  assert.equal(r.calls(), 1);
});

test("statusErrorText keeps it short and plain", () => {
  assert.equal(statusErrorText(new Error("429 Too Many Requests")), "network busy");
  assert.equal(statusErrorText(new Error("Claim links are devnet-only for now.")), "devnet-only for now");
  assert.equal(statusErrorText(new Error("x".repeat(200))).length, 80);
  assert.equal(statusErrorText(undefined), "unknown error");
});

test("no status yet → Checking…; blocked mainnet → Devnet-only, no actions", () => {
  assert.equal(claimRowLabel(undefined, false), "Checking…");
  assert.equal(claimRowLabel({ kind: "checking" }, false), "Checking…");
  assert.equal(claimRowLabel({ kind: "blocked" }, false), "Devnet-only for now");
  assert.deepEqual(claimRowActions({ kind: "blocked" }), { copy: false, takeBack: false, retry: false });
});

test("every RPC method claim links use on devnet is allowed by the /api/devnet proxy", () => {
  const proxy = readFileSync(fileURLToPath(new URL("../../routes/api/devnet.ts", import.meta.url)), "utf8");
  const client = readFileSync(fileURLToPath(new URL("./claim-client.ts", import.meta.url)), "utf8");
  // Connection method → JSON-RPC method it sends.
  const wire: Record<string, string> = {
    getMultipleAccountsInfo: "getMultipleAccounts",
    getLatestBlockhash: "getLatestBlockhash",
    simulateTransaction: "simulateTransaction",
    getMinimumBalanceForRentExemption: "getMinimumBalanceForRentExemption",
  };
  for (const [conn, rpc] of Object.entries(wire)) {
    if (client.includes(`.${conn}(`)) assert.ok(proxy.includes(`"${rpc}"`), `/api/devnet must allow ${rpc} (used via ${conn})`);
  }
});

test("the claim links page reads each link on its own network and shows Retry on failure", () => {
  const page = readFileSync(fileURLToPath(new URL("../../components/vela/claim-links-page.tsx", import.meta.url)), "utf8");
  assert.match(page, /readClaimHoldings\(await connFor\(r\.network\), r\.network/);
  assert.match(page, /checkClaimLinkStatus\(/);
  assert.match(page, /aria-label="Retry status check"/);
  assert.doesNotMatch(page, /"Can't check"/);
});

test("pending record still empty after grace → Funding not found, never Claimed; confirmed and legacy stay Claimed", async () => {
  const old = T0 - FUNDING_GRACE_MS - 1;
  const pending = await checkClaimLinkStatus({ read: scripted([EMPTY]).read, createdAt: old, takenBack: false, funding: "pending", now: () => T0, sleep: noSleep });
  assert.deepEqual(pending, { kind: "funding-not-found" });
  assert.equal(claimRowLabel(pending, false), "Funding not found");
  assert.equal(claimRowActions(pending).takeBack, false);
  assert.equal(claimRowActions(pending).retry, true);
  const confirmed = await checkClaimLinkStatus({ read: scripted([EMPTY]).read, createdAt: old, takenBack: false, funding: "confirmed", now: () => T0, sleep: noSleep });
  assert.deepEqual(confirmed, { kind: "empty" });
  const legacy = await checkClaimLinkStatus({ read: scripted([EMPTY]).read, createdAt: old, takenBack: false, now: () => T0, sleep: noSleep });
  assert.deepEqual(legacy, { kind: "empty" });
  // Inside the grace a pending link is still just confirming, and a taken-back one is never "not found".
  const fresh = await checkClaimLinkStatus({ read: scripted([EMPTY]).read, createdAt: T0 - 2_000, takenBack: false, funding: "pending", now: () => T0, sleep: noSleep });
  assert.deepEqual(fresh, { kind: "funding" });
  const back = await checkClaimLinkStatus({ read: scripted([EMPTY]).read, createdAt: old, takenBack: true, funding: "pending", now: () => T0, sleep: noSleep });
  assert.deepEqual(back, { kind: "empty" });
});

test("dust at or below the sweep fee → Too little to pay its network fee, no take-back", async () => {
  const dust: ClaimHoldings = { lamports: 8_000, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" }, bonkRaw: 0n, bonkAccount: false, bonkAta: { kind: "absent" }, pumpRaw: 0n, pumpAccount: false, pumpAta: { kind: "absent" } };
  const s = await checkClaimLinkStatus({ read: scripted([dust]).read, createdAt: T0 - 600_000, takenBack: false, funding: "confirmed", now: () => T0, sleep: noSleep });
  assert.deepEqual(s, { kind: "dust" });
  assert.equal(claimRowLabel(s, false), "Too little to pay its network fee");
  assert.deepEqual(claimRowActions(s), { copy: false, takeBack: false, retry: true });
});
