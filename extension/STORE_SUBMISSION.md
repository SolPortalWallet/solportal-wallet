# SolPortal browser extension: Chrome Web Store submission notes (devnet build)

Package: `solportal-extension-devnet.zip` (Manifest V3, `manifest.json` at the zip root), version 0.1.0.
Source: `extension/` in the solportal-wallet repo. Build with `npm run build:ext`, check and zip with `npm run package:ext`.

> This build is **Solana devnet only**. It refuses any other chain, mainnet included. Nothing here has been submitted or paid for. A Chrome Web Store developer account costs a one-time US$5 fee, and the submission itself is yours to do.

---

## 1. Single purpose (paste into "Single purpose description")

SolPortal is a non-custodial Solana wallet for the Solana **devnet** test network. It lets the user create or import a wallet, see the devnet SOL balance, send devnet SOL, and connect the wallet to Solana web apps through the Wallet Standard. Every connection, message signature and transaction needs the user's explicit approval in a SolPortal window.

## 2. Short description (132 chars max)

Non-custodial Solana devnet wallet: create or import, send devnet SOL, and connect to dApps via Wallet Standard with clear approvals.

## 3. Permission justifications

| Permission | Why it is needed |
|---|---|
| `storage` | Saves the **encrypted** wallet vault (AES-GCM ciphertext; key derived from the user's password with PBKDF2-SHA256 at 600,000 iterations), the public address and the list of sites the user connected, all in `chrome.storage.local`. While the wallet is unlocked, the decrypted key is held only in `chrome.storage.session`, which lives in memory, is restricted to trusted extension contexts, and is wiped when the browser closes or the wallet locks. |
| `alarms` | Runs the auto-lock: a one-minute alarm checks idle time and wipes the session key after 15 minutes without wallet activity. An alarm is used because MV3 service workers can be suspended at any time, so timers in memory are not reliable. |
| Host permission `https://api.devnet.solana.com/*` | The only server the extension talks to: the public Solana devnet RPC, used to read the balance, simulate transactions for the approval preview, look up address lookup tables, and broadcast transactions the user approved. |
| Content scripts on `https://*/*` (plus `http://localhost/*`, `http://127.0.0.1/*`) | A wallet has to be discoverable by any Solana web app the user visits. The scripts only register the wallet through the Wallet Standard event (`wallet-standard:register-wallet`) and relay requests the page makes to the extension. They don't read page content, collect browsing data, change the page or inject UI. The localhost entries let developers test their own dApps locally. |

Not requested: `tabs`, `scripting`, `activeTab`, `webRequest`, `cookies`, `history`, `identity`, `unlimitedStorage`, `externally_connectable`, optional permissions or a custom CSP.

**Remote code:** none. All JavaScript is bundled in the package, and the default MV3 CSP applies. The packaging script checks the bundle for `eval(`, `new Function(`, string timers, `importScripts`, remote `<script src>` and remote imports, and all of these checks pass.

## 4. Privacy practices disclosure

Use these answers on the "Privacy practices" tab:

- **Data collected:** none. Under the Web Store categories, SolPortal collects no personally identifiable information, health, financial or payment information, authentication information, personal communications, location, web history, user activity or website content.
  - Note for the reviewer: wallet keys and the password are handled only on the device and are never sent to the developer or anyone else (see below), so they don't count as "collected".
- **Non-custodial:** the recovery phrase and private key are created on the device (BIP39 with the `@scure/bip39` library; SLIP-0010 ed25519 on the Solana path m/44'/501'/0'/0'). They are stored only as password-encrypted ciphertext in the browser's extension storage and never leave the device. The developer has no server, account system, analytics, telemetry, crash reporting or ads in the extension.
- **Network traffic:** only JSON-RPC calls to `https://api.devnet.solana.com` (balance, simulation, lookup tables, latest blockhash, broadcasting transactions the user approved). These calls contain public blockchain data only: public addresses and signed transactions. Solana Foundation's public RPC may log IP addresses under its own policy.
- **What websites see:** after the user approves a connection, a site gets the wallet's public address, plus the signatures and signed transactions for requests the user approves. Nothing else.
- **Certifications to tick:** data is not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used or transferred to determine creditworthiness or for lending.
- **Privacy policy URL:** the Web Store requires one for wallets. Host a page that states the points above (for example at https://solportal-wallet.vercel.app/privacy). No such page exists in the repo yet.

## 5. Store listing assets you still need

- At least one 1280×800 (or 640×400) screenshot. Popup and approval-window screenshots can be taken from a test profile.
- A 440×280 small promo tile.
- A 128×128 icon. It is already in the package (`icons/icon-128.png`).
- Category: Developer Tools (or Productivity). Language: English.
- Put "Devnet only. Test network, no real funds" at the start of the description, so reviewers and users can't mistake it for a mainnet wallet.

---

## 6. What was tested automatically

- **Unit tests** (`extension/test/*.test.ts`, part of `npm test`), 18 of 18 passing:
  - Vault: encrypt/decrypt round trip at 600k PBKDF2; wrong password throws; a tampered ciphertext fails the GCM tag check; fresh salt and IV each time; an empty password is refused.
  - Keys: the SLIP-0010 spec vector 1; the BIP39 vector "abandon ×11 about" on m/44'/501'/0'/0' gives `HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk`; the phrase and the exported base58 key restore the same address; 32-byte seeds import; garbage keys, phrases from the web app's demo wordlist and bad checksums are rejected; new phrases are 12 valid BIP39 words; signMessage produces a verifiable ed25519 signature.
  - Protocol: mainnet and testnet are refused while devnet is allowed; request validation works; legacy and v0 (with an address lookup table) transactions decode and sign; signing is refused when the wallet is not a required signer; the SPL token account parser works.
- **Headless Chromium smoke test** (`npm run test:ext:e2e`, Chromium 156 with `--load-extension`), 29 of 29 passing:
  - The service worker registers, and the popup shows the DEVNET badge and a 12-word phrase.
  - A wallet is created and its devnet balance loads.
  - `storage.local` holds only the ciphertext vault and public data, and the key is in `storage.session`.
  - The test dApp finds the wallet with `getWallets()`. The chain is `solana:devnet` only, all 7 features are present, and `window.solana` and `window.phantom` are left untouched.
  - A silent connect returns no accounts before approval.
  - The approval window shows the right origin.
  - Reject returns 4001, closing the window returns 4001 with no hang, and signing before connect returns 4100.
  - An approved connect returns the address, and an approved signMessage returns a 64-byte signature.
  - `solana:mainnet` returns 4901 "devnet-only" without opening a window.
  - The transaction preview shows the destination and the simulation result, and rejecting it returns 4001.
  - Service worker sleep/wake: the worker was **stopped via CDP**, and the next dApp request woke it with state intact. The popup was still unlocked afterwards.
  - Manual lock wipes session storage, a wrong password is rejected, and an approval while locked asks for the password and then works.
  - After a browser restart the wallet is locked, session storage is empty and the vault is kept.
- **Read-only devnet preview check** (`extension/test/e2e/summary-devnet.ts`): simulating a legacy and a v0 transfer from a funded devnet account shows the correct SOL change (transfer plus 0.000005 fee) and the destination.
- **Static/package checks** (`extension/scripts/package.mjs`): MV3, permissions `storage` and `alarms` only, a single devnet host permission, default CSP, no remote code, and `manifest.json` at the zip root.

**Not exercised on purpose:** nothing was broadcast to devnet. That means no airdrop, no "Send SOL" from the popup and no approved `signAndSendTransaction`. A preview with token balance changes and a v0 transaction resolving an **on-chain** lookup table also need a funded wallet or an on-chain setup, so they are in the manual list below.

---

## 7. Manual test checklist for Joe

Load it: open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and pick `extension/dist`, or unzip `solportal-extension-devnet.zip` and load that folder. Use a **throwaway** devnet wallet and never a real seed phrase.

### A. MV3 compliance
- [ ] `chrome://extensions` shows no errors or warnings for SolPortal after loading.
- [ ] Details → Permissions lists only "Read and change your data on all https sites" (needed for the content script) plus storage. No unexpected permissions.
- [ ] Open the service worker's DevTools from "Inspect views: service worker" and confirm there are no CSP violations in the console while you use the popup and approve requests.
- [ ] Upload the zip to the Web Store dashboard as a **draft** (don't submit) and confirm it accepts the package with no manifest errors. Creating the developer account costs US$5, so only do this when you decide to.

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
- [ ] Open a devnet-capable dApp that uses the Solana wallet adapter (for example a Solana dApp scaffold running on localhost, or https://explorer.solana.com/?cluster=devnet tools). Confirm **"SolPortal (Devnet)"** appears in the wallet list and that Connect opens the approval window with the right site.
- [ ] Ask the dApp to sign a message and a transaction. The approval window should show the SOL change, the fee, where SOL is going and the programs. Try one transaction that moves an SPL token and check the token line.
- [ ] Do a v0 transaction that uses an address lookup table (many devnet dApps do). The preview should load rather than fail with "lookup table not found".
- [ ] **Jupiter (jup.ag)** and **Raydium (raydium.io)** run on mainnet. Expected result: SolPortal either doesn't appear in their wallet list (it only advertises `solana:devnet`), or, if you connect, any sign or send request fails with "SolPortal extension is devnet-only…" (code 4901). It must **never** sign a mainnet transaction. Confirm one of these two outcomes and that nothing hangs.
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
