// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Claim design guards: presets only fill the field, the preview is generic, age is never expiry. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CLAIM_LINKS_OG_PATH, CLAIM_OG_PATH, claimCopyMessage, claimPresets, claimRowAge, claimTakeBackReminder } from "./claim-design.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const page = read("../../components/vela/claim-links-page.tsx");
const view = read("../../components/vela/claim-view.tsx");
const route = read("../../routes/claim.tsx");
const ogRoute = read("../../routes/api/claim_.og.ts");
const senderRoute = read("../../routes/claim-links.tsx");
const senderOgRoute = read("../../routes/api/claim-links_.og.ts");
const og = read("./claim-og.server.ts");

test("presets are plain field values inside the existing checks", () => {
  assert.deepEqual(claimPresets("USDC").map((p) => p.value), ["1", "5", "10", "25"]);
  assert.deepEqual(claimPresets("SOL").map((p) => p.value), ["0.01", "0.05", "0.1", "0.25"]);
  assert.match(page, /onClick=\{\(\) => \{ setAmount\(preset\.value\); setCustom\(false\); \}\}/);
  assert.equal(page.match(/preset\.value/g)?.length, 4, "send + request presets: selected state and the field fill only, each (Design 5 tickets)");
  assert.match(page, /validateClaimRequest\(\{ token: reqToken/);
  assert.match(page, /checkClaimAmount\(\{ network, token, amountRaw, solPriceUsd: solPrice, mainnetEnabled: mainnetOn, coinQuotes: coinQuotesFor\(token\) \}\)/);
});

test("first screen is The Sealed Dispatch, mainnet beta only, no dragon", () => {
  assert.match(page, /data-testid="claim-hero"/);
  assert.match(page, /SolPortal Dispatch/);
  assert.match(page, /Seal <em className="text-\[#e0b86a\]">\{token\}<\/em> in a link\./);
  assert.match(page, /DM it to one person\. Anyone with the link can claim it\./);
  assert.match(page, /0\.5 SOL beta cap/);
  assert.match(page, /0\.5% fee on top/);
  assert.match(page, /CLAIM_ENVELOPE_DATA_URL/);
  assert.match(page, /Before you sew \{formatRaw\(review\.plan\.amountRaw/);
  assert.match(page, /SolPortal fee 0\.5%/);
  assert.match(page, /Fee kept if you take it back\./);
  assert.match(page, /Share the picture/);
  assert.match(page, /Sealed\. This link is the money\./);
  assert.match(page, /RECALLED/);
  assert.ok(!/Alex K|Choose who can open/.test(page), "no fake recipient picker");
  assert.match(view, /data-testid="claim-pull-thread"/);
  assert.match(view, /Pull the thread/);
  assert.match(view, /Someone sealed this for you/);
  assert.match(page, /No dispatches yet/);
  for (const src of [page, view, og]) assert.ok(!/portal-dragon|dragon/i.test(src), "no dragon on claim links");
  assert.ok(!/Devnet \(test SOL\)|Make a test wallet|Get test SOL|setNetwork/.test(page), "no testnet sender or toggle");
  assert.match(page, /const network: ClaimNetwork = "mainnet";/);
  assert.match(page, /search sends what you type to X; recents stay on your phone/);
  assert.ok(!/Who's it for|Who&apos;s it for/.test(page), "Search X name is a visible feature, not hidden");
  assert.equal(page.match(/Search X name/g)?.length, 3, "Search X name on Send + Request (+ component doc); plaque heading derives from the label");
  assert.ok(!/<details/.test(page), "handle field never collapsed");
});

test("legacy devnet rows and receiver links keep working", () => {
  // Saved rows read/take back on their own network; nothing stored is deleted.
  assert.match(page, /readClaimHoldings\(await connFor\(r\.network\), r\.network/);
  assert.match(page, /prepareSweep\(conn, r\.network, secret\.seed, to\)/);
  assert.match(page, /confirmDevnet\(sig\)/);
  assert.match(page, /devnetKp\?\.publicKey\.toBase58\(\) \?\? vault\?\.address/);
  assert.ok(!/removeClaimLink|deleteClaimLink/.test(page));
  // The only removal on this page is the device-only recent-handles list, never a saved link.
  assert.deepEqual(page.match(/localStorage\.removeItem\(([^)]+)\)/g), ["localStorage.removeItem(CLAIM_RECENT_HANDLES_KEY)"]);
  // Already-shared devnet receiver links still claim on devnet.
  assert.match(view, /Solana devnet · test SOL with no value\./);
  // Receiver never defaults to a devnet label before the link is parsed (Joe screenshot 2026-12-18).
  assert.match(view, /useState<ClaimNetwork \| null>\(null\)/);
  assert.match(view, /Solana mainnet · real \$\{summary\?\.token \?\? "SOL"\} · beta\./);
  assert.match(view, /stamp="EMPTY"/);
  assert.match(view, /Seal your own/);
  assert.match(view, /devnetWalletHint/);
});

test("Copy DM message is clipboard-only, never rendered or shared", () => {
  assert.equal(
    claimCopyMessage("0.001", "SOL", "https://example.invalid/claim#x"),
    "I sent you 0.001 SOL on SolPortal 🧧 Claim it here — anyone with this link can claim it, so don't forward it: https://example.invalid/claim#x",
  );
  assert.match(page, /Copy DM message/);
  assert.match(page, /copy\(claimCopyMessage\(made\.amount, made\.token, made\.url\), "Your claim message", "Message copied", \{ sensitive: true \}\)/);
  assert.match(page, /Anyone with the link can claim it\. Private DM only/);
  assert.match(page, /group DMs count as public\./);
  assert.match(page, /Paste in a private DM/);
  assert.ok(!/twitter\.com\/intent|x\.com\/intent/.test(page), "no share intent");
  assert.match(page, /navigator\.share\(\{ files: \[file\] \}\)/, "share picture shares a file only");
  assert.ok(!/navigator\.share\(\{[^}]*url/.test(page), "share never carries a raw url field");
  assert.match(page, /navigator\.share\(\{ title: "SolPortal claim link", text: madeClaimText \}\)/, "Share another way is the one deliberate claim-text share, user-tapped");
  assert.ok(!/navigator\.share\(\{ title: "SolPortal claim link", text: madeClaimText \}\)\.catch\(\(\) => undefined\)/.test(page), "Share another way never fails silently (Joe iPhone 2027-01-02)");
  assert.match(page, /title: "SolPortal claim link"[\s\S]*?AbortError[\s\S]*?copy\(madeClaimText, "Your claim message", "Message copied — paste it in a private DM", \{ sensitive: true \}\)/, "share refusal falls back to sensitive copy with feedback; user cancel stays quiet");
  assert.match(page, /claimSmsHref\(madeClaimText\)/, "Text it opens the sender's own Messages app");
  assert.ok(!/I sent you/.test(page), "template text is never rendered on the ready card");
});

test("row age is a local reminder; expiry is take-back-now, never auto-return", () => {
  const now = Date.UTC(2026, 11, 16, 12);
  assert.equal(claimRowAge(now, now), "made just now");
  assert.equal(claimRowAge(now - 2 * 3_600_000, now), "made 2h ago");
  assert.equal(claimRowAge(now - 86_400_000, now), "made yesterday");
  assert.equal(claimRowAge(now - 3 * 86_400_000, now), "made 3 days ago");
  assert.equal(claimRowAge(now + 86_400_000, now), "made just now", "a future clock never makes negative age");
  assert.equal(claimTakeBackReminder(now - 3 * 86_400_000, now, true), "Still waiting — take it back?");
  assert.equal(claimTakeBackReminder(now - 3 * 86_400_000, now, false), null);
  assert.equal(claimTakeBackReminder(now - 86_400_000, now, true), null);
  // Honest expiry v1: a sender-side deadline may surface "Take back now", but no
  // surface may claim the money returns by itself.
  for (const src of [page, view]) assert.ok(!/auto-return|automatically returned|returns by itself/i.test(src.replace(/does not return by itself/gi, "")));
  assert.match(page, /Expired — take back now\. It does not return by itself\./);
});

test("generic sealed-envelope preview takes no input and carries nothing personal", () => {
  assert.equal(CLAIM_OG_PATH, "/api/claim/og?v=5");
  assert.equal(CLAIM_LINKS_OG_PATH, "/api/claim-links/og?v=3");
  assert.match(senderRoute, /claimLinksHead/);
  assert.match(read("./claim-design.ts"), /imagePath: CLAIM_LINKS_OG_PATH/);
  assert.ok(!/\bCLAIM_OG_PATH\b/.test(senderRoute), "sender preview is separate from receiver");
  assert.match(route, /\bCLAIM_OG_PATH\b/);
  assert.ok(!/searchParams|request\.url|headers/.test(senderOgRoute.replace(/\/\*[\s\S]*?\*\//g, "")), "sender preview request is never read");
  assert.match(og, /export function claimLinksCardElement\(\): OgElement/);
  assert.equal(og.match(/(?<!ETH_CLAIM_)(?<!BNB_CLAIM_)(?<!BTC_CLAIM_)OG_ENVELOPE_DATA_URL/g)?.length, 3, "import plus both previews use the premium Solomon card");
  assert.match(og, /export function claimRequestCardElement\(card: ClaimRequestCard\)/, "only public request preview is personalised");
  assert.match(route, /og:image/);
  assert.match(route, /"1200"/);
  assert.match(route, /noindex/);
  assert.match(route, /no-referrer/);
  assert.match(route, /"share-card", content: "route"/);
  assert.ok(!/searchParams|request\.url|headers/.test(ogRoute.replace(/\/\*[\s\S]*?\*\//g, "")), "the request is never read");
  assert.match(og, /export function claimCardElement\(\): OgElement/);
  assert.match(og, /OG_W/);
  assert.match(og, /OG_ENVELOPE_DATA_URL/);
  assert.match(route, /Anyone with the link can claim it, so private DM only\. Beta cap 0\.5 SOL\./); assert.match(route, /Send SOL by DM/);
  const bearerOg = og.slice(0, og.indexOf("const CREAM"));
  assert.ok(!/amount|handle|sender|secret|fragment|address/i.test(bearerOg.replace(/\/\*\*[\s\S]*?\*\//g, "")), "no personal field in bearer code");
});

test("claim wallet rows keep a real gap and 48px targets", () => {
  assert.match(view, /min-h-12 w-full items-center justify-between gap-3/);
  assert.match(view, /shrink-0 text-right text-xs/);
  assert.ok(!/animate-|confetti/.test(view));
});

test("no client code ships a Helius key URL; dead customRpc is gone", () => {
  const roots = ["../../", "../../../extension/src/"];
  const offenders: string[] = [];
  for (const root of roots) {
    const base = fileURLToPath(new URL(root, import.meta.url));
    for (const entry of readdirSync(base, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(ts|tsx)$/.test(entry.name)) continue;
      const path = `${entry.parentPath}/${entry.name}`;
      if (/\.server\.|\.test\.|routes\/api\//.test(path)) continue;
      if (/helius-rpc\.com\/\?api-key=/.test(readFileSync(path, "utf8"))) offenders.push(path);
    }
  }
  assert.deepEqual(offenders, []);
  assert.ok(!/customRpc/.test(read("./store.ts")));
});

import { claimSimError, claimSimUnavailable } from "./claim-link.ts";

test("simulation errors are plain, exact, and never raw JSON", () => {
  const total = 10_015_050;
  const cases: Array<[unknown, string[] | null, RegExp, boolean]> = [
    [{ InstructionError: [2, { Custom: 1 }] }, null, /Not enough SOL in this wallet\. This link needs 0\.01001505 SOL in total\./, true],
    [{ InstructionError: [2, { Custom: 1 }] }, ["Transfer: insufficient lamports 5, need 10010000"], /Add SOL, or go back/, true],
    ["InsufficientFundsForRent", null, /rent minimum/, true],
    [{ InsufficientFundsForRent: { account_index: 0 } }, null, /rent minimum/, true],
    ["InsufficientFundsForFee", null, /network fee/, true],
    ["AccountNotFound", null, /couldn't find an account/, false],
    ["BlockhashNotFound", null, /review expired/, false],
    [{ InstructionError: [0, { Custom: 6001 }] }, ["Program log: secret-looking noise"], /would fail on Solana/, false],
    [null, null, /would fail on Solana/, false],
  ];
  for (const [err, logs, want, funds] of cases) {
    const got = claimSimError(err, logs, { totalLamports: total, action: "create" });
    assert.match(got.message, want);
    assert.equal(got.funds, funds);
    assert.match(got.message, /Nothing was sent/);
    assert.ok(!/[{}[\]]|Custom|InstructionError|Simulation failed/.test(got.message), got.message);
  }
  const sweep = claimSimError({ InstructionError: [1, { Custom: 1 }] }, null, { action: "sweep" });
  assert.match(sweep.message, /doesn't hold enough SOL to pay its network fee/);
  assert.match(claimSimUnavailable().message, /Couldn't check this link on Solana/);
});

test("no raw simulation JSON in create or sweep; disabled Create looks disabled", () => {
  const client = read("./claim-client.ts");
  for (const src of [page, client]) {
    assert.ok(!/JSON\.stringify\(res\.value\.err/.test(src));
    assert.match(src, /claimSimError\(res\.value\.err, res\.value\.logs/);
    assert.match(src, /claimSimUnavailable\(\)/);
  }
  assert.match(page, /totalLamports: fundingReview\(plan, feeLamports\)\.totalSenderSolLamports/);
  assert.match(page, /grayscale opacity-40 saturate-0/);
  assert.match(page, /"Add SOL to continue"/);
  assert.match(page, /disabled=\{!review\.sim\.ok \|\| busy !== null\}/);
});

test("recipient no-wallet order: connect, create, then paste collapsed", () => {
  const paste = view.indexOf("Paste your Solana address");
  const create = view.indexOf("Create a SolPortal wallet");
  const connect = view.indexOf('(["SolPortal", "Phantom", "Solflare"] as const)]');
  assert.ok(connect > 0 && create > connect && paste > create, "connect first, create second, paste below");
  assert.match(view, /Wallet app not opening\? Copy your address and paste it here — no need to leave X\./);
});

test("top upgrades: no dead ends, payer headline, request never sealed, lifeboat", () => {
  const envelope = read("../../components/vela/claim-envelope.tsx");
  const linksRoute = read("../../routes/claim-links.tsx");
  // Plate family: empty + request-open exist; request has no wax, open seat un-pressed.
  assert.match(envelope, /"empty" \| "request-open"/);
  assert.match(envelope, /"EMPTY" : "UNDELIVERABLE"/);
  assert.match(envelope, />REQUEST</);
  assert.match(envelope, /"request-open"/);
  assert.match(page, /<EnvelopePhoto request/, "request uses the photo envelope with a REQUEST stamp, never plain sealed");
  assert.match(page, />REQUEST<\/span>/, "REQUEST stamp renders on the photo itself");
  assert.match(page, /Post on X/);
  assert.match(page, /Send privately/);
  assert.match(page, /navigator\.share/);
  assert.ok(page.indexOf("Let them pay me directly") < page.indexOf("request-handle"), "direct toggle above optional fields");
  assert.ok(!/Copy request link|Copy request message/.test(page), "copy buttons replaced by send actions");
  // Payer headline = ask, no tabs/card on payer view.
  assert.match(page, /claimAskHeadline\(requestFrom\.handle, requestFrom\.amount, requestFrom\.token\)/);
  assert.match(page, /!\(requestFrom && tab === "send"\)/);
  // Request buttons never grey out; a tap nudges instead.
  assert.ok(!/[^a-]disabled=\{!reqUrl\}/.test(page));
  assert.match(page, /Pick an amount first\./);
  // Dead ends get doors; claimed sends one back; scary footer only while claimable.
  assert.match(view, /data-testid="claim-ask-another"/);
  assert.match(view, /Seal one back/);
  assert.match(view, /phase\.kind === "ready" \|\| phase\.kind === "loading"/);
  // Lifeboat inline first paint on both routes; browser room named; copy preflight.
  assert.match(view, /data-testid="claim-lifeboat"/);
  assert.match(linksRoute, /data-testid="claim-links-lifeboat"/);
  assert.match(page, /claimBrowserRoom\(navigator\.userAgent/);
  // SSR guard: Node defines navigator but not window, so a navigator-only
  // check still throws `window is not defined` during server render and
  // burns Vercel CPU on every failed /claim-links render.
  assert.match(page, /typeof window !== "undefined" && typeof navigator !== "undefined"/);
  assert.match(page, /data-testid="claim-copy-check"/);
  assert.match(page, /SolPortal copy check/);
});

test("direct-pay request: opt-in default off, payer exact review, no fee", () => {
  const page = readFileSync(new URL("../../components/vela/claim-links-page.tsx", import.meta.url), "utf8");
  assert.match(page, /useState\(false\)/);
  assert.match(page, /Let them pay me directly/);
  assert.match(page, /your address is public forever/);
  assert.match(page, /No SolPortal fee on direct pay/);
  assert.match(page, /directReview\.to/);
  assert.match(page, /prepareTransfer\(sender, requestFrom\.address/);
});

test("Designer 4 X/text plaque: note field gone, send area unnumbered, handlers identical", () => {
  // Joe 2027-01-02: remove Note to yourself from the Solana seal form.
  assert.ok(!/Note to yourself/.test(page), "note-to-self field removed");
  assert.ok(!/claim-note/.test(page), "note input gone");
  assert.match(page, /note: null,/, "new records carry no note; old records still display theirs");
  // Plaque + medallion + silver X row (visual only, wording kept).
  assert.match(page, /data-testid="claim-x-text-plaque"/);
  assert.match(page, /data-testid="claim-contact-medallion"/);
  assert.match(page, /Who&apos;s this for\?/);
  assert.match(page, /Nothing saves silently\./);
  assert.match(page, /plaque/, "X field plaque variant");
  // Ready card: no numbered 1-4 clutter, Copy link only is a real button row,
  // paste warning is its own card, every handler call unchanged.
  const ready = page.slice(page.indexOf('data-testid="claim-sealed-ready"'), page.indexOf('data-testid="claim-wallet-save"'));
  assert.ok(!/>[1-5]<\/span>/.test(ready), "numbered steps removed");
  assert.match(ready, /data-testid="claim-send-area"/);
  assert.match(ready, /Copy link only/);
  assert.match(ready, /Paste in a private DM/);
  assert.match(ready, /claimSmsHref\(madeClaimText\)/);
  assert.match(ready, /copy\(claimCopyMessage\(made\.amount, made\.token, made\.url\)/);
  assert.match(ready, /navigator\.share\(\{ title: "SolPortal claim link", text: madeClaimText \}\)/);
  assert.match(ready, /copy\(made\.url, "Your claim link", "Claim link copied", \{ sensitive: true \}\)/);
  assert.equal(ready.match(/sensitive: true/g)?.length, 4, "Copy DM, share refusal + no-share fallbacks, Copy link stay sensitive copies");
  assert.match(ready, /rel="noreferrer"/, "X profile link keeps noreferrer");
});
