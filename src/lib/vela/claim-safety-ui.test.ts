// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim-link safety, UI and legal half (source guards): the bearer URL is never rendered,
 * sensitive copy has no reveal or Share, the mainnet receiver is Terms/18+ gated in the
 * screen and in code, creation refuses a corrupt store before funding, and the Terms stay
 * conditional while the flag is off. Core money-path behaviour is tested with the core.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TERMS_VERSION } from "../../../extension/src/shared/networks.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const page = read("../../components/vela/claim-links-page.tsx");
const view = read("../../components/vela/claim-view.tsx");
const copy = read("../../components/vela/copy-fallback.tsx");
const gate = read("../../components/vela/external-terms-gate.tsx");
const more = read("../../components/vela/mainnet-more.tsx");
const terms = read("../../../public/terms.html");
const privacy = read("../../../public/privacy.html");

function slice(src: string, from: string, to: string): string {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `slice ${from} .. ${to}`);
  return src.slice(a, b);
}

test("M1: the ready card is sealed — the bearer URL is never rendered, titled or attributed", () => {
  assert.ok(!page.includes("{made.url}"), "made.url is not rendered as text");
  assert.equal(page.match(/made\.url/g)?.length, 3, "made.url appears only in Text it/Share text, Copy DM message, and Copy link only — never rendered");
  assert.match(page, /copy\(made\.url, "Your claim link", "Claim link copied", \{ sensitive: true \}\)/);
  assert.ok(!/(title|aria-label|data-[\w-]+)=\{[^}]*made\.url/.test(page));
  const card = slice(page, 'data-testid="claim-sealed-ready"', "Make another");
  assert.match(card, /Sealed claim link/);
  assert.match(card, /\{made\.amount\} \{made\.token\}/);
  assert.match(card, /Anyone with the link can claim it\. Private DM only/);
  assert.match(card, /View the funding transaction/);
  assert.ok(!/Reveal|Show link|shareText/.test(card), "no link reveal, no share text");
  // The one deliberate exception: the take-back backup code, rendered only with its
  // warning and a sensitive copy tap — the bearer URL above stays unrendered.
  assert.match(card, /Save your take-back code/);
  assert.match(card, /Anyone with it can take back or claim this link/);
  assert.match(card, /copy\(made\.backupCode, "Your take-back code", "Take-back code copied", \{ sensitive: true \}\)/);
  assert.match(card, /Share the picture/, "public zone shares a picture only");
});

test("M1: every claim copy path is sensitive; invite and address copy are untouched", () => {
  const claimLines = page.split("\n").filter((l) => l.includes('"Your claim link"'));
  assert.ok(claimLines.length >= 3, "ready, plain row and sealed row copies");
  for (const line of claimLines) assert.match(line, /\{ sensitive: true \}/, line.trim());
  for (const line of page.split("\n").filter((l) => /Your invite link|Your test wallet address/.test(l) && /copy\(/.test(l)))
    assert.ok(!line.includes("sensitive"), `non-sensitive copy stays plain: ${line.trim()}`);
});

test("M1: the sensitive fallback cannot render or share the text — it is never handed it", () => {
  const sealed = slice(copy, "function SensitiveCopyFallback", "export function useCopy");
  assert.ok(!/manual\.text|shareText|canShare|Share2|\{text\}|select-all/.test(sealed));
  assert.match(sealed, /Copy again/);
  assert.match(sealed, /anyone who can see it can claim it/);
  assert.match(sealed, /My claim links, where Take back is too/);
  assert.match(copy, /manual\.sensitive \? \(/);
  assert.match(copy, /options\?\.sensitive === true/);
  // Non-sensitive fallback keeps the selectable box and Share sheet.
  assert.match(copy, /data-testid="copy-fallback-text"/);
  assert.match(copy, /shareText\(manual\.text, manual\.label\)/);
});

test("M2: mainnet receiver Terms/18+ gate in the screen and asserted in connect, paste and claim", () => {
  assert.match(view, /net === "mainnet" && terms\.acked !== true/);
  const ready = slice(view, "Sealed claim link", "Where should it go?");
  assert.ok(ready.indexOf("<ExternalTermsGate") < ready.indexOf("dest ?"), "gate before any destination or create door");
  assert.match(view, /function assertClaimTerms\(network: ClaimNetwork\): void \{\n\s+if \(network === "mainnet"\) assertExternalTerms\(\);/);
  assert.match(slice(view, "async function connectTo", "function changeDest"), /assertClaimTerms\(secretRef\.current\?\.network \?\? "mainnet"\)/);
  assert.match(slice(view, "async function acceptPastedAddress", "async function claimTo"), /assertClaimTerms\(secret\.network\)/);
  const claim = slice(view, "async function claimTo", "const summary =");
  assert.ok(claim.indexOf("assertClaimTerms(secret.network)") < claim.indexOf("prepareSweep("), "assert before preparation");
  // One ack record, reused; no second storage write on this page.
  assert.match(view, /useExternalTerms\(\)/);
  assert.ok(!/localStorage/.test(view));
  // Gate defaults are the outside-wallet wording, unchanged; claim copy is props.
  assert.match(gate, /title = "Before you connect a wallet"/);
  assert.match(gate, /Read-only scans still work\. Review the current Terms whenever you are ready\./);
  assert.match(gate, /18 or older \(SolPortal is 18\+ only, with no parent-or-guardian exception\)/);
  assert.match(more, /claimLinksMainnetEnabled\(\) \? "claim links are in beta" : "claim links are devnet only for now"/);
});

test("M2: Terms are conditional, Privacy names the records, and the version moved", () => {
  assert.equal(TERMS_VERSION, "2026-12-18.3");
  assert.match(terms, /Version 2026-12-18\.3/);
  assert.match(terms, /GRAM claim-link cap is 10 GRAM placed per link including the 0\.05 GRAM claim reserve/);
  assert.match(terms, /Claim links:<\/strong> <strong>0\.5%<\/strong> fee on top, same token\. The receiver gets the full amount\. The fee is kept if you take the link back\./);
  assert.match(terms, /0\.5 SOL of value SolPortal will place in a mainnet claim link, where mainnet claim links are offered/);
  assert.match(terms, /recoverable token-account rent placed in the link count toward the link cap, and the sender's network and priority fees are separate/);
  assert.match(terms, /Claim links are devnet practice unless the app expressly offers mainnet claim links; availability is shown in the app and may be unavailable/);
  assert.ok(!/mainnet claim links are (live|available)/i.test(terms), "static Terms never claim mainnet is on");
  assert.match(terms, /bearer instrument with no expiry and no recipient lock: anyone with the full link can claim/);
  assert.match(terms, /that topup can be swept with the link, because the cap is a creation limit and not a lock on recovery/);
  assert.match(terms, /cannot be undone/);
  assert.match(privacy, /Version 2026-12-27 · Last updated December 27, 2026/);
  assert.match(privacy, /X coin hover card \(browser extension, x\.com \/ twitter\.com only\)/);
  assert.match(privacy, /Only when you hover or focus one highlighted ticker or mint is that single ticker or mint sent/);
  assert.match(privacy, /the public claim address, the amount, an optional handle or note, and the link's status/);
  assert.match(privacy, /mainnet claim secret is sealed with the SolPortal password; a devnet claim secret may be in plain local storage/);
  assert.match(privacy, /not every claim secret is sealed/);
  assert.match(privacy, /URL fragment, which browsers do not send to SolPortal/);
  assert.match(privacy, /only its public claim address to a Solana RPC service/);
});

test("sender: corrupt store refuses before funding, pending then confirmed, fresh price, exact totals", () => {
  const review = slice(page, "async function startReview", "async function confirm");
  assert.ok(review.indexOf("assertClaimStoreWritable(localStorage)") < review.indexOf("newClaimSeed()"), "writable before a seed exists");
  assert.match(review, /const priceUpdatedAt = market\.updatedAt;/);
  const confirm = slice(page, "async function confirm", "function claimNetworkAllowedHere");
  assert.ok(confirm.indexOf("assertClaimStoreWritable(localStorage)") < confirm.indexOf("addClaimLink("));
  assert.ok(confirm.indexOf("capPriceFresh(review.priceUpdatedAt)") < confirm.indexOf("addClaimLink("), "stale review never funds");
  assert.match(confirm, /plan\.token === "USDC" && !capPriceFresh/);
  assert.match(confirm, /funding: "pending",/);
  assert.ok(confirm.indexOf("addClaimLink(") < confirm.indexOf("markFundingConfirmed(localStorage, rec.id, signature)"));
  assert.ok(confirm.indexOf("signAndSendVersioned") < confirm.indexOf("markFundingConfirmed"), "confirmed only after mainnet send confirms");
  assert.match(page, /data-testid="claim-store-corrupt"/);
  assert.match(page, /Nothing was deleted or overwritten/);
  assert.match(page, /funding: r\.funding,/);
  assert.match(page, /fundingReview\(review\.plan, review\.feeLamports\)/);
  for (const row of ["linkSolLamports", "claimTokenRentLamports", "networkFeeLamports", "totalSenderSolLamports", "Total SOL from your wallet"])
    assert.ok(page.includes(row), row);
});

test("receiver: dust, exact detail, changed holdings refresh, pasted-address check, still art", () => {
  assert.match(view, /claimDust\(h\) \? \{ kind: "dust", holdings: h \}/);
  assert.match(view, /too little to pay its own network fee/);
  assert.match(view, /\{summary\.detail\}/);
  assert.match(view, /prepareSweep\(conn, secret\.network, secret\.seed, to\.trim\(\), undefined, expected\)/);
  const claim = slice(view, "async function claimTo", "const summary =");
  assert.match(claim, /This link changed/);
  assert.ok(claim.indexOf("await load(secret)") > claim.indexOf("This link changed"), "fresh holdings after a change");
  assert.match(view, /checkPastedDestination\(await connFor\(secret\.network\), address, claimAddress\)/);
  assert.match(view, /data-testid="claim-off-curve"/);
  assert.match(view, /Use it anyway/);
  assert.match(view, /h-11 shrink-0 rounded-control border border-line px-4/, "44px Change target");
  for (const src of [view, page]) assert.match(src, /ClaimEnvelope/, "stitched envelope art, no image to fail");
  assert.ok(!/animate-|confetti/.test(view), "motion lives in CSS, reduced-motion off");
});

test("dispatch proof: a failed lookup never hides a stored signature (partial, honest gap)", () => {
  const detail = slice(page, "async function openDetail", "async function connectExternal");
  assert.match(detail, /if \(stored\.funding \|\| stored\.sweep\) setProof\(\{ kind: "partial", \.\.\.stored \}\)/);
  assert.match(detail, /else setProof\(\{ kind: "error" \}\)/);
  assert.match(page, /proof\.kind === "ready" \|\| proof\.kind === "partial"/);
  assert.match(page, /Couldn&apos;t load every transaction/);
  assert.match(page, /transaction couldn't load — tap the row again/);
});

test("no cash-out promise anywhere on the claim surfaces", () => {
  assert.ok(!/cash out/i.test(page));
  assert.ok(!/cash out/i.test(view));
});

test("funnel 1-4: done doors, needs-wallet line, create return, destination order", () => {
  const done = slice(view, 'phase.kind === "done"', "SolPortal never sees the link");
  assert.match(done, /Check this wallet free — Wallet X-ray/);
  assert.match(done, /phase\.own \? `\/xray\?address=\$\{phase\.to\}` : "\/xray"/, "prefill only own destination, on tap");
  assert.match(done, /href="\/burn"[^>]*>Clean dead tokens — Incinerator/);
  assert.match(done, /CHROME_STORE_URL/);
  assert.match(done, /TELEGRAM_BOT_URL/);
  assert.ok(!/utm_|[?&]ref=/.test(done), "no tracking params on done doors");
  // Joe 2027-01-02: this claimed screen only, all six buttons stamped gold.
  assert.match(done, /stampedPrimary[^>]*>Check this wallet free/);
  assert.match(done, /engravedGoldButton[^>]*>Clean dead tokens/);
  assert.match(done, /engravedGoldButton[^>]*>Get SolPortal in Chrome/);
  assert.match(done, /engravedGoldButton[^>]*>Open in Telegram/);
  assert.match(done, /stampedPrimary[^>]*>Seal one back/);
  assert.match(done, /engravedGoldButton[\s\S]*?>\s*Open SolPortal/);
  assert.ok(!/border border-line/.test(done), "no dark ghost button left on the claimed screen");
  assert.match(view, /You need a Solana wallet to claim into — make one free here, connect one, or paste an address\./);
  assert.match(view, /Keep this tab open — this link is the key\./);
  assert.match(view, /addEventListener\("focus", onStorage\)/);
  assert.match(view, /addEventListener\("visibilitychange", onStorage\)/);
  const dest = slice(view, "Where should it go?", "Wallet app not opening?");
  assert.ok(dest.indexOf("Connect ${name}") < dest.indexOf("Create a SolPortal wallet"), "connect before create");
  assert.ok(dest.indexOf("Create a SolPortal wallet") < dest.indexOf("Paste your Solana address"), "create before paste");
  assert.match(dest, /<details className="mt-4">/, "paste collapsed");
  assert.ok(!/<details className="mt-4" open>/.test(dest));
  assert.match(view, /own: dest !== null && dest\.source !== "paste"/, "xray prefill own-only derivation pinned");
  assert.match(view, /removeEventListener\("focus", onStorage\)/);
  assert.match(view, /removeEventListener\("visibilitychange", onStorage\)/);
  assert.match(view, /if \(mine\) setShowCreate\(false\)/, "stale create door clears on return");
});
