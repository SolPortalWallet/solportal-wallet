/* global chrome */
// Headless smoke test: loads extension/dist into Chromium and drives popup, approval
// window and a Wallet Standard test dApp (served at an https test origin, plus a localhost copy), on devnet and on mainnet. No transaction is
// ever broadcast and nothing signed is sent: every transaction preview is rejected. Run: node extension/test/e2e/smoke.mjs
import { chromium } from "playwright";
import { build } from "vite";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "../../dist");
const out = mkdtempSync(join(tmpdir(), "sp-dapp-"));
await build({
  configFile: false,
  logLevel: "warn",
  publicDir: false,
  define: { "process.env.NODE_ENV": '"production"' },
  build: { outDir: out, emptyOutDir: true, lib: { entry: join(here, "dapp.ts"), name: "dapp", formats: ["iife"], fileName: () => "dapp.js" } },
});
const dappJs = readFileSync(join(out, "dapp.js"), "utf8");
const server = http.createServer((req, res) => {
  if (req.url === "/dapp.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(dappJs);
  res.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><title>dapp</title><script src="/dapp.js"></script><body>test dapp</body>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
// Local sites only work on Devnet, so the main test dApp is served at an https origin through
// Playwright routing; the localhost copy checks that Mainnet refuses local sites.
const DAPP = "https://smoke-dapp.test/";
const LOCAL_DAPP = `http://localhost:${server.address().port}/`;
const DAPP_HTML = '<!doctype html><title>dapp</title><script src="/dapp.js"></script><body>test dapp</body>';

const results = [];
const check = (name, cond, detail = "") => {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` :: ${detail}` : ""}`);
};

const userDataDir = mkdtempSync(join(tmpdir(), "sp-profile-"));
// If the environment routes egress through an HTTP proxy, hand it to Chromium too (never printed).
const proxyEnv = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
let proxy;
if (proxyEnv) {
  const u = new URL(proxyEnv);
  proxy = { server: `${u.protocol}//${u.host}`, bypass: "localhost,127.0.0.1", ...(u.username ? { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) } : {}) };
}
const launch = async () => {
  const c = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: true,
    ...(proxy ? { proxy } : {}),
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, "--no-sandbox"],
  });
  await c.route(`${DAPP}**`, (route) =>
    new URL(route.request().url()).pathname === "/dapp.js"
      ? route.fulfill({ status: 200, contentType: "text/javascript", body: dappJs })
      : route.fulfill({ status: 200, contentType: "text/html", body: DAPP_HTML }),
  );
  return c;
};

const consoleErrors = [];
const watchPage = (pg) => {
  pg.on("console", (m) => { if (m.type() === "error") consoleErrors.push(`${new URL(pg.url() || "about:blank").pathname}: ${m.text()}`); });
  pg.on("pageerror", (e) => consoleErrors.push(`${pg.url()}: pageerror ${e.message}`));
};
const watchCtx = (c) => {
  c.on("page", (pg) => { watchPage(pg); });
  for (const w of c.serviceWorkers()) w.on?.("console", (m) => { if (m.type() === "error") consoleErrors.push(`sw: ${m.text()}`); });
  c.on("serviceworker", (w) => w.on?.("console", (m) => { if (m.type() === "error") consoleErrors.push(`sw: ${m.text()}`); }));
};
let ctx = await launch();
watchCtx(ctx);
let phrase = "";
let address = "";
try {
  let [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  const extId = new URL(sw.url()).host;
  check("service worker registers", sw.url().endsWith("/background.js"), sw.url());

  // ---- popup: create wallet
  const popup = await ctx.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await popup.getByText("DEVNET", { exact: true }).waitFor();
  check("popup opens with DEVNET badge", true);
  const words = await popup.locator(".words span").count();
  check("create screen shows 12-word phrase", words === 12, `${words} words`);
  phrase = (await popup.locator(".words span").allTextContents()).map((w) => w.trim().replace(/^\d+[.)]?\s*/, "")).join(" ");
  await popup.getByLabel("I saved my recovery phrase").check();
  await popup.getByPlaceholder("At least 12 characters").fill("Smoke-Quartz-Lantern-91");
  await popup.getByPlaceholder("Confirm password").fill("Smoke-Quartz-Lantern-91");
  await popup.getByRole("button", { name: "Create wallet" }).click();
  await popup.getByText("Devnet balance").waitFor({ timeout: 20000 });
  address = (await popup.locator(".mono").first().textContent())?.trim();
  check("wallet created, address shown", address && address.length >= 32, address);
  await popup.waitForFunction(() => !document.querySelector(".balance")?.textContent?.includes("…"), null, { timeout: 15000 }).catch(() => {});
  check("devnet balance loads", (await popup.locator(".balance").textContent())?.includes("SOL"), await popup.locator(".balance").textContent());

  // storage contents: vault is ciphertext, no plaintext phrase/key in local storage
  const store = await sw.evaluate(async () => ({ local: await chrome.storage.local.get(null), session: Object.keys(await chrome.storage.session.get(null)) }));
  check("local storage holds only ciphertext vault + public data", store.local.vault?.ct && !JSON.stringify(store.local).match(/"phrase"|secretKey|mnemonic/), Object.keys(store.local).join(","));
  check("decrypted key lives in session storage", store.session.includes("sk"), store.session.join(","));

  // ---- dApp discovery
  const dapp = await ctx.newPage();
  await dapp.goto(DAPP);
  await dapp.waitForFunction(() => typeof window.__wallets === "function");
  const wallets = await dapp.evaluate(() => window.__wallets());
  const sp = wallets.find((w) => w.name.startsWith("SolPortal"));
  check("dApp sees wallet via getWallets()", !!sp, JSON.stringify(wallets));
  check("chains = solana:mainnet + solana:devnet", JSON.stringify(sp?.chains) === '["solana:mainnet","solana:devnet"]', JSON.stringify(sp?.chains));
  const need = ["standard:connect", "standard:disconnect", "standard:events", "solana:signMessage", "solana:signTransaction", "solana:signAndSendTransaction", "solana:signAllTransactions", "solana:signIn"];
  check("all required features present", need.every((f) => sp?.features.includes(f)), sp?.features.join(","));
  const globals = await dapp.evaluate(() => window.__hasWindowSolana());
  check("does not define window.solana / window.phantom", !globals.solana && !globals.phantom, JSON.stringify(globals));

  const nextApproval = () => ctx.waitForEvent("page", { predicate: (p) => p.url().includes("/approve.html"), timeout: 15000 });
  // Audit L1: a rejected origin waits out a cooldown before the next window.
  // The cooldown rules are unit-tested; here clearing the record simulates it expiring.
  const clearCooldown = () => sw.evaluate(async () => chrome.storage.session.remove("rejectionCooldowns"));

  // silent connect before approval -> no accounts, no popup
  const silent = await dapp.evaluate(() => window.__connect(true));
  check("silent connect before approval returns no accounts", silent.accounts?.length === 0, JSON.stringify(silent));

  // connect -> reject
  let ap = nextApproval();
  let call = dapp.evaluate(() => window.__connect());
  let win = await ap;
  await win.getByText("Connect to this site").waitFor();
  check("approval window shows site origin", (await win.locator(".origin").textContent()) === new URL(DAPP).origin);
  await win.getByRole("button", { name: "Reject" }).click();
  let r = await call;
  check("reject returns 4001 User rejected", r.error?.code === 4001, JSON.stringify(r));

  // connect -> close window
  await clearCooldown();
  ap = nextApproval();
  call = dapp.evaluate(() => window.__connect());
  win = await ap;
  await win.getByText("Connect to this site").waitFor();
  await win.close();
  r = await Promise.race([call, new Promise((res) => setTimeout(() => res({ timeout: true }), 10000))]);
  check("closing the approval window = 4001 rejection (no hang)", r.error?.code === 4001, JSON.stringify(r));

  // signMessage before connect -> unauthorized
  r = await dapp.evaluate(() => window.__signTx("AA==", "solana:devnet"));
  check("signing before connect is refused", !!r.error, JSON.stringify(r));

  // connect -> approve
  await clearCooldown();
  ap = nextApproval();
  call = dapp.evaluate(() => window.__connect());
  win = await ap;
  await win.getByRole("button", { name: "Approve" }).click();
  r = await call;
  check("connect approved returns the wallet address", r.accounts?.[0] === address, JSON.stringify(r));

  // signMessage -> approve
  ap = nextApproval();
  call = dapp.evaluate(() => window.__signMessage("Hello from the SolPortal smoke test (devnet)"));
  win = await ap;
  await win.getByText("Hello from the SolPortal smoke test").waitFor();
  await win.getByRole("button", { name: "Approve" }).click();
  r = await call;
  check("signMessage approved returns a 64-byte signature", r.sigLen === 64, JSON.stringify(r).slice(0, 80));

  // signIn (SIWS): a spoofed domain is refused before any window opens
  r = await dapp.evaluate(() => window.__signIn({ domain: "evil.example", nonce: "smoke-nonce-123" }));
  check("signIn for another domain is refused, nothing signed", !!r.error && /log in as you at evil\.example/.test(r.error.message), JSON.stringify(r));

  // signIn after disconnect: approval shows the exact text, approving signs and reconnects
  await dapp.evaluate(() => window.__disconnect());
  ap = nextApproval();
  call = dapp.evaluate(() =>
    window.__signIn({ statement: "Sign in to the smoke test.", nonce: "smoke-nonce-123", chainId: "solana:devnet" }),
  );
  win = await ap;
  await win.getByText("Sign in to this site").waitFor();
  const signInBody = await win.locator("body").innerText();
  check("sign-in approval shows exact SIWS text (domain, address, Chain ID, nonce)",
    signInBody.includes("smoke-dapp.test wants you to sign in with your Solana account:") &&
      signInBody.includes(address) && signInBody.includes("Chain ID: solana:devnet") && signInBody.includes("Nonce: smoke-nonce-123"),
    signInBody.replace(/\s+/g, " ").slice(0, 300));
  await win.getByRole("button", { name: "Approve" }).click();
  r = await call;
  check("signIn approved returns account, 64-byte signature and the signed text",
    r.account === address && r.sigLen === 64 && r.message?.includes("smoke-dapp.test wants you to sign in"), JSON.stringify(r).slice(0, 200));
  r = await dapp.evaluate(() => window.__connect(true));
  check("approving sign-in reconnected the site (silent connect returns the address)", r.accounts?.[0] === address, JSON.stringify(r));

  // mainnet request while the wallet is on devnet: refused without any popup
  r = await dapp.evaluate(() => window.__signAndSend("AA==", "solana:mainnet"));
  check("on Devnet, a solana:mainnet request is refused (4901, switch hint)", r.error?.code === 4901 && /SolPortal is on Devnet, switch to Mainnet/.test(r.error.message), JSON.stringify(r));
  r = await dapp.evaluate(() => window.__signTx("AA==", "solana:testnet"));
  check("unknown chain solana:testnet refused (4901)", r.error?.code === 4901, JSON.stringify(r));

  // Devnet sign-only is refused (security batch 1: the signature could be
  // replayed on Mainnet), without any window. Tx preview coverage is the
  // Mainnet section below, where sign-only keeps full cap enforcement.
  const me = new PublicKey(address);
  const dest = new PublicKey("11111111111111111111111111111112");
  const tx = new Transaction({ feePayer: me, recentBlockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k" }).add(SystemProgram.transfer({ fromPubkey: me, toPubkey: dest, lamports: 1000 }));
  const txB64 = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  r = await dapp.evaluate((t) => window.__signTx(t, "solana:devnet"), txB64);
  check("Devnet sign-only transaction is refused (replay guard), nothing signed",
    !!r.error && /will not sign-only on Devnet/.test(r.error.message), JSON.stringify(r));

  // ---- MAINNET: one-time warning, badge, balance, send cap
  const badge = () => popup.getByTestId("network-badge").textContent();
  await popup.getByRole("button", { name: "Mainnet", exact: true }).click();
  const warnDlg = popup.getByRole("dialog", { name: "Switch to Mainnet" });
  await warnDlg.waitFor({ timeout: 5000 });
  const warnText = await warnDlg.innerText();
  const confirmBtn = warnDlg.getByRole("button", { name: "Agree and switch" });
  check("first switch to Mainnet shows the warning (real SOL, beta, Terms agreement) with confirm disabled",
    /real SOL/i.test(warnText) && /beta/i.test(warnText) && /Terms of Service/i.test(warnText) && (await confirmBtn.isDisabled()), warnText.replace(/\s+/g, " ").slice(0, 160));
  await warnDlg.getByRole("checkbox").check();
  await confirmBtn.click();
  await popup.getByText("Mainnet balance").waitFor({ timeout: 10000 });
  const badgeInfo = await popup.getByTestId("network-badge").evaluate((el) => ({ text: el.textContent, bg: getComputedStyle(el).backgroundColor }));
  check("badge shows MAINNET in gold #e0b86a", badgeInfo.text === "MAINNET" && badgeInfo.bg === "rgb(224, 184, 106)", JSON.stringify(badgeInfo));
  const stored = await sw.evaluate(async () => chrome.storage.local.get(["network", "mainnetAck"]));
  check("selected network stored in chrome.storage.local", stored.network === "mainnet" && typeof stored.mainnetAck === "string", JSON.stringify(stored));
  check("faucet link hidden on Mainnet", (await popup.getByText("Open the Solana faucet").count()) === 0);
  await popup.waitForFunction(() => !document.querySelector(".balance")?.textContent?.includes("…") || document.querySelector(".err"), null, { timeout: 15000 }).catch(() => {});
  const balTxt = (await popup.locator(".balance").textContent()) ?? "";
  const balErr = (await popup.locator(".err").allTextContents()).join(" ");
  check("mainnet balance loads (or shows a readable RPC error, no crash)", balTxt.includes("SOL") || /RPC/.test(balErr), `${balTxt} ${balErr}`.trim());
  await popup.getByPlaceholder("Recipient address").fill("11111111111111111111111111111112");
  await popup.getByPlaceholder("Amount in SOL").fill("1.1");
  const sendBtn = popup.getByRole("button", { name: "Send", exact: true });
  check("popup Send of 1.1 SOL on Mainnet: 'Over the beta send limit (1 SOL)' and Send disabled",
    (await popup.getByText("Over the beta send limit (1 SOL)").count()) === 1 && (await sendBtn.isDisabled()));
  await popup.getByPlaceholder("Amount in SOL").fill("1");
  check("1 SOL is within the send cap (no limit message)", (await popup.getByText("Over the beta send limit (1 SOL)").count()) === 0);
  await popup.getByPlaceholder("Recipient address").fill("");
  await popup.getByPlaceholder("Amount in SOL").fill("");

  // ---- MAINNET: dApp requests
  r = await dapp.evaluate(() => window.__signTx("AA==", "solana:devnet"));
  check("on Mainnet, a solana:devnet request is refused (4901, switch hint)", r.error?.code === 4901 && /SolPortal is on Mainnet, switch to Devnet/.test(r.error.message), JSON.stringify(r));

  // Local sites: Mainnet connect is shown as blocked, Approve stays disabled.
  const local = await ctx.newPage();
  await local.goto(LOCAL_DAPP);
  await local.waitForFunction(() => typeof window.__connect === "function");
  ap = nextApproval();
  call = local.evaluate(() => window.__connect());
  win = await ap;
  await win.getByText("Connect to this site").waitFor();
  const localBody = (await win.locator("body").innerText()).replace(/\s+/g, " ");
  check("on Mainnet, a localhost site is blocked: 'only works with local sites on Devnet', Approve disabled",
    /local sites on Devnet/.test(localBody) && (await win.getByRole("button", { name: "Approve" }).isDisabled()), localBody.slice(0, 200));
  await win.getByRole("button", { name: "Reject" }).click();
  await call;
  await local.close();

  // Mainnet txs use a dummy blockhash: the preview simulates with replaceRecentBlockhash, and nothing is ever sent.
  const DUMMY_BH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
  const mkTx = (lamports) => new Transaction({ feePayer: me, recentBlockhash: DUMMY_BH })
    .add(SystemProgram.transfer({ fromPubkey: me, toPubkey: dest, lamports }))
    .serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  const settle = (w) => w.waitForFunction(() => !document.body.innerText.includes("Simulating on Mainnet"), null, { timeout: 25000 });

  await clearCooldown();
  ap = nextApproval();
  call = dapp.evaluate((t) => window.__signTx(t, "solana:mainnet"), mkTx(1_000_000));
  win = await ap;
  await win.getByText("Sign a transaction").waitFor();
  const banner = win.getByTestId("network-banner");
  check("mainnet dApp request opens the approval window with the MAINNET banner", /MAINNET/.test((await banner.textContent()) ?? ""), (await banner.textContent()) ?? "");
  await settle(win);
  let body = (await win.locator("body").innerText()).replace(/\s+/g, " ");
  const simState = /Simulation unavailable/.test(body) ? "unavailable" : /Simulation failed/.test(body) ? "failed" : "ok";
  const approveBtn = win.getByRole("button", { name: "Approve" });
  if (simState === "ok") {
    check("0.001 SOL mainnet tx (simulation ok): within cap, Approve enabled", !(await approveBtn.isDisabled()), body.slice(0, 200));
  } else {
    // The test wallet is unfunded, so mainnet simulation normally fails (AccountNotFound), or the public RPC may be unreachable.
    const disabledBefore = await approveBtn.isDisabled();
    await win.getByTestId("sim-warning").getByRole("checkbox").check();
    const enabledAfter = !(await approveBtn.isDisabled());
    check(`mainnet simulation ${simState}: strong warning, Approve needs the extra confirm checkbox`, /Simulation did not succeed on Mainnet/.test(body) && disabledBefore && enabledAfter, body.slice(0, 220));
  }
  console.log(`  (mainnet simulation state from the sandbox: ${simState})`);
  await win.getByRole("button", { name: "Reject" }).click();
  r = await call;
  check("mainnet tx reject returns 4001 (nothing signed)", r.error?.code === 4001 && !r.signed, JSON.stringify(r));

  await clearCooldown();
  ap = nextApproval();
  call = dapp.evaluate((t) => window.__signTx(t, "solana:mainnet"), mkTx(600_000_000));
  win = await ap;
  await win.getByText("Sign a transaction").waitFor();
  await settle(win);
  body = (await win.locator("body").innerText()).replace(/\s+/g, " ");
  const ack = win.getByTestId("sim-warning");
  if (await ack.count()) await ack.getByRole("checkbox").check();
  check("0.6 SOL mainnet tx: 'Over the beta limit (0.5 SOL)' and Approve disabled",
    /Over the beta limit \(0\.5 SOL\)/.test(body) && (await win.getByRole("button", { name: "Approve" }).isDisabled()), body.slice(0, 220));
  await win.screenshot({ path: join(here, "approve-mainnet-overcap.png") });
  await win.getByRole("button", { name: "Reject" }).click();
  r = await call;
  check("over-cap tx reject returns 4001", r.error?.code === 4001, JSON.stringify(r));

  // ---- back to devnet: no warning the second time either way
  await popup.getByRole("button", { name: "Devnet", exact: true }).click();
  await popup.getByText("Devnet balance").waitFor({ timeout: 10000 });
  await popup.getByRole("button", { name: "Mainnet", exact: true }).click();
  await popup.getByText("Mainnet balance").waitFor({ timeout: 10000 });
  const noWarn = (await popup.getByRole("dialog", { name: "Switch to Mainnet" }).count()) === 0;
  await popup.getByRole("button", { name: "Devnet", exact: true }).click();
  await popup.getByText("Devnet balance").waitFor({ timeout: 10000 });
  check("warning is one-time; switching back to Devnet restores the DEVNET badge", noWarn && (await badge()) === "DEVNET", `noWarn=${noWarn}`);

  // ---- service worker sleep / wake: stop the worker via CDP, then use the wallet again
  const browserCdp = await ctx.browser()?.newBrowserCDPSession?.().catch(() => null);
  let stopped = false;
  try {
    const cdp = browserCdp ?? (await ctx.newCDPSession(popup));
    const { targetInfos } = await cdp.send("Target.getTargets");
    const t = targetInfos.find((x) => x.type === "service_worker" && x.url.includes(extId));
    if (t) {
      await cdp.send("Target.closeTarget", { targetId: t.targetId });
      stopped = true;
    }
  } catch (e) {
    console.log("could not stop SW via CDP:", e.message);
  }
  await new Promise((res) => setTimeout(res, 1500));
  r = await dapp.evaluate(() => window.__connect(true));
  check(`after SW ${stopped ? "was stopped" : "(stop not possible)"}, request wakes it and state survives`, r.accounts?.[0] === address, JSON.stringify(r));
  await popup.reload();
  await popup.getByText("Devnet balance").waitFor({ timeout: 10000 }).then(() => check("still unlocked after SW restart (session storage)", true), () => check("still unlocked after SW restart (session storage)", false));

  // ---- manual lock wipes session
  await popup.getByRole("button", { name: "Lock" }).click();
  await popup.getByText("Locked").waitFor();
  [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent("serviceworker");
  const sess = await sw.evaluate(async () => Object.keys(await chrome.storage.session.get(null)));
  check("manual lock wipes session storage", sess.length === 0, JSON.stringify(sess));
  await popup.getByPlaceholder("Password").fill("wrong-password");
  await popup.getByRole("button", { name: "Unlock" }).click();
  await popup.getByText("Wrong password").waitFor({ timeout: 10000 }).then(() => check("wrong password rejected", true), () => check("wrong password rejected", false));

  // locked wallet: request opens approval with unlock form
  await clearCooldown();
  ap = nextApproval();
  call = dapp.evaluate(() => window.__signMessage("locked test"));
  win = await ap;
  await win.getByText("Unlock to continue").waitFor().then(() => check("approval while locked asks for the password", true), () => check("approval while locked asks for the password", false));
  await win.getByPlaceholder("Password").fill("Smoke-Quartz-Lantern-91");
  await win.getByRole("button", { name: "Unlock" }).click();
  await win.getByRole("button", { name: "Approve" }).click();
  r = await call;
  check("unlock in approval window then approve works", r.sigLen === 64, JSON.stringify(r).slice(0, 60));
  await win.waitForEvent("close", { timeout: 5000 }).catch(() => {});

  // ---- browser restart: session is gone, password needed again
  await ctx.close();
  ctx = await launch();
  watchCtx(ctx);
  [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  const p2 = await ctx.newPage();
  await p2.goto(`chrome-extension://${extId}/popup.html`);
  await p2.getByText("Locked").waitFor({ timeout: 10000 }).then(() => check("after browser restart the wallet is locked", true), () => check("after browser restart the wallet is locked", false));
  const after = await sw.evaluate(async () => ({ s: Object.keys(await chrome.storage.session.get(null)), l: Object.keys(await chrome.storage.local.get(null)) }));
  check("restart: session empty, vault persisted", after.s.length === 0 && after.l.includes("vault"), JSON.stringify(after));

  // ---- seed phrase round-trip: wipe extension storage, restore from the 12 words, same address
  await sw.evaluate(async () => { await chrome.storage.local.clear(); await chrome.storage.session.clear(); });
  await p2.reload();
  await p2.getByRole("button", { name: "Import phrase" }).click();
  await p2.getByPlaceholder("12 or 24 words separated by spaces").fill(phrase);
  await p2.getByPlaceholder("At least 12 characters").fill("restore-pass-456");
  await p2.getByPlaceholder("Confirm password").fill("restore-pass-456");
  await p2.getByRole("button", { name: "Import wallet" }).click();
  await p2.getByText("Devnet balance").waitFor({ timeout: 20000 });
  const restored = (await p2.locator(".mono").first().textContent())?.trim();
  check("wipe + restore from 12-word phrase gives the same address", restored === address && phrase.split(" ").length === 12, `${restored} vs ${address}`);
} catch (e) {
  check("smoke run completed without exception", false, e.stack?.split("\n").slice(0, 4).join(" | "));
} finally {
  await ctx.close().catch(() => {});
  server.close();
  rmSync(userDataDir, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
}
const realErrors = consoleErrors.filter((e) => !/net::ERR_|Failed to load resource|429/.test(e));
check("no console/CSP errors in popup, approval window or service worker", realErrors.length === 0, realErrors.slice(0, 5).join(" || "));
if (consoleErrors.length !== realErrors.length) console.log("network-only console messages ignored:", consoleErrors.length - realErrors.length);
const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
