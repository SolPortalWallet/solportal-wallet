# SolPortal browser extension: Chrome Web Store submission notes (Mainnet beta + Devnet build)

Version 0.3.3 adds Sign-In With Solana (`solana:signIn`, Wallet Standard): the background builds the SIWS text with the domain forced to the requesting origin, the address bound to the wallet and the Chain ID forced to the selected network; spoofed/expired/injection-shaped fields are refused before any window, and the approval window shows the exact text. Approving a sign-in also connects the site. The Firefox/AMO pack for the same version is `extension/FIREFOX_AMO.md` (not submitted; Joe taps AMO, real-Firefox proof owed).

Package: no zip is committed to the repo (a committed build goes stale against source, and CI refuses one). Build it fresh from current source with `npm run package:ext`, which writes a local, gitignored `extension/solportal-extension.zip` (Manifest V3, `manifest.json` at the zip root). `extension/manifest.json` is the version of record. A locally built zip is not claimed to be identical to any build already in the store.
Source: `extension/` in the solportal-wallet repo. Build with `npm run build:ext`, check and zip with `npm run package:ext`.

> This build supports **Solana Mainnet (beta) and Devnet**. Devnet is the default for new installs; Mainnet needs a one-time warning to be accepted and has beta limits (at most 1 SOL per popup Send and 0.5 SOL out per site approval; transactions that can't be simulated are refused unless they are plain SOL transfers). It has **not been independently audited**. Version 0.3.1 adds the X coin hover card: a content script (`xcoin.js`) that runs only on `https://x.com/*` and `https://twitter.com/*`, highlights $TICKER / Solana mint text in posts, and on hover/focus shows a read-only card. Identity is the exact mint: a ticker gets a Buy door only when exactly one verified token carries that symbol, copycats/unverified stay check-only, and Buy opens that exact mint's Token Check page on the app host. No trading, signing, keys or tracking inside X. Chrome 0.3.0 is live Public (Dec 27, 2026, item `ecolbgkaipjfnpoecelagapcodnmkcmi`); Edge 0.3.0 status is unshown, never claim Edge live, Partner Center readback is still owed before submitting there. Joe taps sign-ins/submits; do not blind-resubmit.
>
> **Before release:** re-read live privacy/terms URLs, take fresh 1280x800 popup/approval/Tools screenshots plus 440x280 tile from a throwaway profile (the 0.3.1 pack reuses the 0.3.0 shots and adds a labeled sample-screen X coin card shot; swap in a real hover capture if taken), deploy the updated `public/privacy.html` so the live privacy URL matches the xcoin disclosure below before submitting, and use one zip/hash for Chrome first then Edge. Mainnet now uses SolPortal's own RPC proxy (`https://app.solportalwallet.com/api/rpc`), because the public mainnet RPC answers HTTP 403 to requests from a `chrome-extension://` origin (seen in testing, Nov 2026). The proxy must be deployed with `HELIUS_API_KEY` set on Vercel before release; until then it answers 503 "RPC not configured" and Mainnet shows the readable "RPC unavailable" state. See the README "RPC" section.

---

## 1. Single purpose (paste into "Single purpose description")

SolPortal is a non-custodial Solana wallet for Solana **Mainnet** (beta) and the **Devnet** test network. It lets the user create or import a wallet, switch between Mainnet and Devnet, see the SOL balance, send SOL, and connect the wallet to Solana web apps through the Wallet Standard. Every connection, message signature and transaction needs the user's explicit approval in a SolPortal window, which shows the network and a simulated preview.

## 2. Short description (132 chars max)

Non-custodial Solana wallet, 18+, beta, not independently audited. Mainnet limits 1 SOL send / 0.5 SOL per site approval; Devnet default.

## 3. Permission justifications

| Permission | Why it is needed |
|---|---|
| `storage` | Saves the **encrypted** wallet vault (AES-GCM ciphertext; key derived from the user's password with PBKDF2-SHA256 at 600,000 iterations), the public address and the list of sites the user connected, all in `chrome.storage.local`. While the wallet is unlocked, the decrypted key is held only in `chrome.storage.session`, which lives in memory, is restricted to trusted extension contexts, and is wiped when the browser closes or the wallet locks. |
| `alarms` | Runs the auto-lock: a one-minute alarm checks idle time and wipes the session key after 15 minutes without wallet activity. An alarm is used because MV3 service workers can be suspended at any time, so timers in memory are not reliable. |
| Host permission `https://app.solportalwallet.com/*` | SolPortal's own Solana **Mainnet** JSON-RPC endpoint (`/api/rpc`), used only while the user has Mainnet selected: read the balance, simulate transactions for the approval preview and the beta limit check, look up address lookup tables, get the latest blockhash and fee, check signature status, and broadcast transactions the user approved. It is a thin proxy to a Solana RPC provider so that no API key ships inside the extension; it accepts only these read/simulate/send RPC methods. The same origin also serves `/api/domain-blocklist` (the public phishing list, downloaded whole so sites are checked on the device) and `/api/prices` (token mint prices used to value Mainnet transactions against the beta limit). The same origin also serves `/api/token-search` and `/api/prices` for the X coin hover card lookup described below. |
| Host permission `https://api.devnet.solana.com/*` | The public Solana **Devnet** RPC, used for the same calls while Devnet is selected. These hosts are the only servers the extension talks to. |
| Content scripts on `https://*/*` (plus `http://localhost/*`, `http://127.0.0.1/*`) — wallet scripts (`inpage.js`, `content.js`) | A wallet has to be discoverable by any Solana web app the user visits. These two scripts only register the wallet through the Wallet Standard event (`wallet-standard:register-wallet`) and relay requests the page makes to the extension. They don't read page content, collect browsing data, change the page or inject UI. The localhost entries let developers test their own dApps locally, on Devnet only: SolPortal refuses to connect or sign for local sites on Mainnet. |
| Content script on `https://x.com/*` and `https://twitter.com/*` only (`xcoin.js`, new in 0.3.1) | Powers the X coin hover card. On those two hosts only, the script scans post text on the device to spot and highlight $TICKER and Solana mint patterns. Nothing is sent while scanning. Only when the user hovers or focuses a highlighted ticker/mint does the extension send that one ticker or mint to `https://app.solportalwallet.com/api/token-search` (and the resolved mint to `/api/prices`) to show the coin's name, price and verification state on the card. It does not send the post text around the ticker/mint, the author's handle, the page URL, browsing history, keys or any wallet data, and it does no tracking. The card is read-only: no trading or signing inside X, and its Buy button only opens that exact mint's Token Check page on the SolPortal app host. A ticker resolves to a Buy door only when exactly one verified token carries that symbol; copycat/unverified tickers get a check-only card with no buy door, so users are not routed to an impersonator coin. |

Not requested: `tabs`, `scripting`, `activeTab`, `webRequest`, `cookies`, `history`, `identity`, `unlimitedStorage`, `externally_connectable`, optional permissions or a custom CSP.

**Remote code:** none. All JavaScript is bundled in the package, and the default MV3 CSP applies. The packaging script checks the bundle for `eval(`, `new Function(`, string timers, `importScripts`, remote `<script src>` and remote imports, and all of these checks pass.

## 4. Privacy practices disclosure

Use these answers on the "Privacy practices" tab:

- **Data collected:** Financial and payment information, as defined by the Web Store: public wallet addresses and signed transactions sent to the Solana RPC, and the token mint addresses of a Mainnet transaction sent to SolPortal's price service. Website content, narrowly: on x.com / twitter.com only, the single $TICKER or Solana mint text the user hovers or focuses for the X coin hover card is sent to SolPortal's token-search/prices APIs to look that coin up (see the X coin bullet below) — tick that category for this item and no broader website content. SolPortal collects no personally identifiable information, health information, authentication information, personal communications, location or web history. The sites a user visits are never sent anywhere: the phishing check runs on the device against a downloaded list, and the X card sends no page URL, post text beyond the hovered ticker/mint, or author handle.
  - Note for the reviewer: wallet keys and the password are handled only on the device and are never sent to the developer or anyone else (see below), so they don't count as "collected".
- **Non-custodial:** the recovery phrase and private key are created on the device (BIP39 with the `@scure/bip39` library; SLIP-0010 ed25519 on the Solana path m/44'/501'/0'/0'). They are stored only as password-encrypted ciphertext in the browser's extension storage and never leave the device. The developer has no server, account system, analytics, telemetry, crash reporting or ads in the extension.
- **Phishing blocklist:** at most every 6 hours the extension downloads `https://app.solportalwallet.com/api/domain-blocklist`, a copy of Phantom's public phishing blocklist. The request has no parameters and is identical for every user; the requesting site is checked against the list on the device and is never sent to the developer. A snapshot of the same list ships inside the extension, so the check keeps working if the download fails.
- **Token prices (Mainnet only):** when a site asks to approve a Mainnet transaction that sends SPL tokens, the extension calls `https://app.solportalwallet.com/api/prices` with those token mint addresses (public token IDs read from the transaction) to value it against the 0.5 SOL beta limit. No site, wallet address or key is sent. The service forwards the mints to Jupiter's price API and stores nothing.
- **RPC traffic:** JSON-RPC calls to `https://app.solportalwallet.com/api/rpc` (Mainnet, SolPortal's RPC proxy) or `https://api.devnet.solana.com` (Devnet), whichever network the user selected (balance, simulation, lookup tables, latest blockhash, signature status, broadcasting transactions the user approved). These calls contain public blockchain data only: public addresses and signed transactions. The SolPortal proxy stores nothing and does not log request contents; it keeps an in-memory per-IP request counter for about a minute for rate limiting and forwards calls to the RPC provider Helius, which may log IP addresses under its own policy. Solana Foundation's public devnet RPC may do the same.
- **X coin hover card (0.3.1, x.com / twitter.com only):** the `xcoin.js` content script scans post text on the device to highlight $TICKER / mint patterns; scanning sends nothing. On hover/focus of one highlighted ticker/mint, only that ticker or mint is sent to `https://app.solportalwallet.com/api/token-search`, and the resolved exact mint to `/api/prices`, to render the read-only card. No keys, wallet address, browsing history, page URL, author handle or surrounding post content is sent, and there is no tracking, trading or signing inside X. Copycat/unverified tickers get a check-only card with no buy door.
- **What websites see:** after the user approves a connection, a site gets the wallet's public address, plus the signatures and signed transactions for requests the user approves. Nothing else.
- **Certifications to tick:** data is not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used or transferred to determine creditworthiness or for lending.
- **Privacy policy URL:** the Web Store requires one for wallets. Use https://app.solportalwallet.com/privacy.html, which is served from `public/privacy.html`.

## 5. Store listing assets you still need

- At least one 1280×800 (or 640×400) screenshot. Popup and approval-window screenshots can be taken from a test profile.
- A 440×280 small promo tile.
- A 128×128 icon. It is already in the package (`icons/icon-128.png`).
- Category: Developer Tools (or Productivity). Language: English.
- Start the description with: "Beta, 18+ only. Supports Solana Mainnet and Devnet (default). Not independently audited. Mainnet is limited to 1 SOL per Send and 0.5 SOL out per site approval." so reviewers and users know the limits.
- Suggested description body: create or import a wallet (12-word recovery phrase, encrypted on the device); switch between Devnet and Mainnet; see your balance and send SOL; connect to Solana dApps through the Wallet Standard; every request opens an approval window that shows the network, the site, and a simulated preview of SOL and token changes. Beta safety limits on Mainnet: at most 1 SOL per Send and 0.5 SOL out per site approval, and transactions that can't be simulated are refused unless they are plain SOL transfers.

---

## 6. What was tested automatically

- **Unit tests** (`extension/test/*.test.ts`, part of `npm test`), 25 of 25 passing:
  - Vault: encrypt/decrypt round trip at 600k PBKDF2; wrong password throws; a tampered ciphertext fails the GCM tag check; fresh salt and IV each time; an empty password is refused.
  - Keys: the SLIP-0010 spec vector 1; the BIP39 vector "abandon ×11 about" on m/44'/501'/0'/0' gives `HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk`; the phrase and the exported base58 key restore the same address; 32-byte seeds import; garbage keys, phrases from the web app's demo wordlist and bad checksums are rejected; new phrases are 12 valid BIP39 words; signMessage produces a verifiable ed25519 signature.
  - Protocol: mainnet and devnet are known chains, testnet and others are not; request validation works; legacy and v0 (with an address lookup table) transactions decode and sign; signing is refused when the wallet is not a required signer; the SPL token account parser works.
  - Networks and beta limits: Devnet is the default; RPC constants; chain/network matching (match passes, mismatch gives 4901 with the "switch to …" message both ways, unknown chains give 4901); popup Send cap (1 SOL allowed, above refused, Devnet uncapped); dApp cap from the simulated SOL change with the fee added back (and not when someone else pays the fee), incoming SOL never capped; a failed simulation needs the extra confirm on Mainnet only; decoded transfers enforce the cap when simulation fails; 429/403/network errors become readable messages; a summary built against a rate-limited RPC marks simulation "unavailable" and still catches a 0.6 SOL transfer.
- **Headless Chromium smoke test** (`npm run test:ext:e2e`, Chromium with `--load-extension`), 46 of 46 passing. Nothing is broadcast and nothing signed is sent; every transaction preview is rejected.
  - Devnet (default): service worker registers; the popup shows the DEVNET badge and a 12-word phrase; wallet created and devnet balance loads; `storage.local` holds only the ciphertext vault and public data, the key is in `storage.session`.
  - The test dApp finds the wallet with `getWallets()`, chains `["solana:mainnet","solana:devnet"]`, all 7 features, `window.solana` and `window.phantom` untouched.
  - Silent connect, origin shown, Reject = 4001, closing the window = 4001 with no hang, signing before connect = 4100, approved connect and signMessage work.
  - On Devnet, a `solana:mainnet` request gets 4901 "SolPortal is on Devnet, switch to Mainnet in the extension" without a window; `solana:testnet` gets 4901.
  - Devnet transaction preview shows the destination and simulation result; reject = 4001.
  - Mainnet: the first switch shows the warning (real money, beta, not audited) with the confirm button disabled until the box is ticked; the badge reads MAINNET in gold `#e0b86a`; the choice is stored in `storage.local`; the faucet link is hidden; the mainnet balance loads or shows a readable RPC error; popup Send of 1.1 SOL shows "Over the beta send limit (1 SOL)" with Send disabled, 1 SOL is allowed.
  - On Mainnet, a `solana:devnet` request gets 4901 "SolPortal is on Mainnet, switch to Devnet in the extension".
  - A 0.001 SOL `solana:mainnet` dApp transaction opens the approval window with the MAINNET banner. In v0.2.0 the public mainnet RPC answered 403 from the test sandbox; in v0.2.1 the SolPortal proxy was not yet deployed. Either way the preview was in the "simulation unavailable" state: the strong warning showed and Approve stayed disabled until the extra checkbox was ticked. Rejected = 4001. (The test accepts either a successful simulation or this state.)
  - A 0.6 SOL `solana:mainnet` dApp transaction shows "Over the beta limit (0.5 SOL)" and Approve stays disabled even with the extra checkbox ticked. Rejected = 4001.
  - Switching back to Devnet restores the DEVNET badge, and the Mainnet warning does not show a second time.
  - Service worker sleep/wake (worker **stopped via CDP**, state intact), manual lock wipes session storage, wrong password rejected, approval while locked asks for the password, browser restart locks the wallet, wipe + restore from the 12 words gives the same address, and no console/CSP errors.
- **Read-only devnet preview check** (`extension/test/e2e/summary-devnet.ts`): simulating a legacy and a v0 transfer from a funded devnet account shows the correct SOL change (transfer plus 0.000005 fee) and the destination.
- **Static/package checks** (`extension/scripts/package.mjs`): MV3, permissions `storage` and `alarms` only, host permissions exactly the public devnet RPC and the SolPortal mainnet RPC proxy host, default CSP, no remote code, and `manifest.json` at the zip root.

**Not exercised on purpose:** nothing was broadcast on either network: no airdrop, no "Send SOL" from the popup and no approved `signAndSendTransaction`. A successful **mainnet** simulation could not be tested from the sandbox (the public RPC returned 403 to the extension), and a preview with token balance changes or an on-chain lookup table needs a funded wallet, so these are in the manual list below.

---

## 7. Manual test checklist for Joe

Load it: run `npm run build:ext` first, open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and pick `extension/dist`. Do not load an old zip you find lying around; build from current source. Use a **throwaway** wallet and never a real seed phrase. For the Mainnet checks, fund it with only a few dollars of SOL.

### A. MV3 compliance
- [ ] `chrome://extensions` shows no errors or warnings for SolPortal after loading.
- [ ] Details → Permissions lists only "Read and change your data on all https sites" (needed for the content scripts, including x.com/twitter.com) plus storage. No unexpected permissions.
- [ ] X coin card (real Chrome, throwaway profile): on x.com, hover a $TICKER and a bare mint; the card shows, copycat/unverified tickers have no Buy door, Buy opens the exact mint's Token Check page, and no card appears on any other site. Not yet proven in real Chrome at 0.3.1 pack time.
- [ ] Open the service worker's DevTools from "Inspect views: service worker" and confirm there are no CSP violations in the console while you use the popup and approve requests.
- [ ] Upload a freshly built zip (`npm run package:ext`) to the Web Store dashboard as a **draft** (don't submit) and confirm it accepts the package with no manifest errors. Creating the developer account costs US$5, so only do this when you decide to.

### B. Service worker lifecycle
- [ ] Unlock the wallet. In `chrome://serviceworker-internals` (or the Inspect view), click **Stop** on the SolPortal worker, then open the popup. It should still be unlocked and show your address and balance.
- [ ] Stop the worker again, then start a connect or signMessage from a dApp. The approval window should still open.
- [ ] Start a signMessage, stop the worker while the approval window is open, then click Approve. The dApp should get the signature. Repeat and click Reject; the dApp should get "User rejected" (4001).
- [ ] Unlock, leave the browser idle for over 15 minutes, then open the popup. It should show **Locked**.
- [ ] Unlock, quit Chrome completely and reopen it. It should show **Locked** and accept your password again.
- [ ] Put the laptop to sleep for a few minutes, wake it, and confirm the popup and a dApp request still work (and it locks if more than 15 minutes passed).

### C. Wallet Standard and dApps (devnet)
- [ ] Fund the wallet from https://faucet.solana.com (devnet) and confirm the balance updates after Refresh.
- [ ] Send 0.01 devnet SOL to a second throwaway address. Confirm the explorer link opens with `?cluster=devnet`.
- [ ] Open a devnet-capable dApp that uses the Solana wallet adapter (for example a Solana dApp scaffold running on localhost, or https://explorer.solana.com/?cluster=devnet tools). Confirm **"SolPortal"** appears in the wallet list and that Connect opens the approval window with the right site.
- [ ] Ask the dApp to sign a message and a transaction. The approval window should show the SOL change, the fee, where SOL is going and the programs. Try one transaction that moves an SPL token and check the token line.
- [ ] Do a v0 transaction that uses an address lookup table (many devnet dApps do). The preview should load rather than fail with "lookup table not found".
- [ ] With the extension on **Devnet**, open **Jupiter (jup.ag)** and try a swap. Any sign or send request must fail with "SolPortal is on Devnet, switch to Mainnet in the extension" (code 4901) and nothing hangs. It must never sign a mainnet transaction while on Devnet.

### C2. Mainnet (beta). Only after the /api/rpc proxy is deployed with HELIUS_API_KEY, with a few dollars of SOL
- [ ] Popup → Mainnet: the warning appears once and needs the checkbox; the badge reads MAINNET in gold; the faucet link is gone; the balance loads (if the proxy is not configured you will see a readable RPC error instead).
- [ ] Send 1.1 SOL: "Over the beta send limit (1 SOL)" and Send disabled. Send 0.001 SOL to a second throwaway address and check the explorer link has no `?cluster=` suffix.
- [ ] On jup.ag, swap about $1 of SOL for USDC. The approval window shows the red/gold MAINNET banner, the SOL change and the USDC token line. Approve only if the numbers match what Jupiter shows.
- [ ] Try a site (dApp) swap of more than 0.5 SOL: "Over the beta limit (0.5 SOL)" and Approve disabled.
- [ ] On a devnet-only dApp while on Mainnet: requests fail with "SolPortal is on Mainnet, switch to Devnet in the extension".
- [ ] Open an approval on Mainnet, switch the popup to Devnet, then click Approve: it must be refused.
- [ ] Close the approval window with the X instead of clicking Reject. The dApp should show a rejection right away.
- [ ] In the popup, remove a site under Connected sites (Revoke). The site's next signing request should fail with "not authorized" (4100) until you connect again.

### D. Security isolation
- [ ] **Coexistence with Phantom:** with Phantom installed too, `window.phantom` and `window.solana` still belong to Phantom (check in the page console), and both wallets show in a dApp's wallet list.
- [ ] In a page's DevTools console, run `chrome.storage` (it should be undefined in the page) and check that nothing on the page exposes keys. The content script never receives the password or key.
- [ ] Popup → Lock, then confirm in the service worker console that `await chrome.storage.session.get(null)` returns `{}`.
- [ ] In the service worker console, `(await chrome.storage.local.get('vault')).vault` should show only `salt`, `iv`, `ct` and `iterations: 600000`, with no plaintext.
- [ ] A page iframe (for example an embedded third-party widget) must not be able to trigger approvals. Requests are accepted only from the top frame, from the same window and the same origin.
- [ ] Type a wrong password in the popup and in the approval window. You should see "Wrong password" both times and stay locked.
- [ ] Import the same wallet twice, once by its 12 words and once by its exported base58 private key (from another devnet wallet), and confirm the address matches.
