# Security overview

This is SolPortal's own security overview: a self-review written by the people who build the wallet, checked against the code in this repository. **It is not an audit.** No independent firm has reviewed SolPortal. Treat everything below as our description of how the code works, which you can check yourself, not as a guarantee.

Last reviewed: 2026-12-07 (against `main` at commit `39c51f6`).

- [Report a vulnerability](#report-a-vulnerability)
- [Architecture in one paragraph](#architecture-in-one-paragraph)
- [How keys are created and stored](#how-keys-are-created-and-stored)
- [Signing and Mainnet limits](#signing-and-mainnet-limits)
- [What we collect and what we don't](#what-we-collect-and-what-we-dont)
- [Third parties](#third-parties)
- [Incinerator](#incinerator)
- [Web security headers](#web-security-headers)
- [Dependency audit results](#dependency-audit-results)
- [Known limitations](#known-limitations)
- [Self-review checklist](#self-review-checklist)
- [Known historical exposure](#known-historical-exposure)

## Report a vulnerability

Email **hello@solportalwallet.com** with "Security" in the subject. Please include steps to reproduce and what you think the impact is. Do not open a public GitHub issue for security reports, and never send a recovery phrase or private key, ours or yours.

We will reply as soon as we can. There is no paid bug bounty at this time.

## Architecture in one paragraph

SolPortal is a non-custodial Solana wallet. It ships as a web app / PWA at `app.solportalwallet.com` (also opened inside Telegram as a Mini App, which is the same web app) and as a Manifest V3 browser extension (`extension/`). Mainnet keys are created and encrypted on your device, and transactions are signed on your device. Practice modes differ: the devnet keypair is in memory only and never stored, and the sandbox demo phrase is sealed as described below. In every mode, keys and phrases are never sent to SolPortal. The web app's server routes (`src/routes/api/`, hosted on Vercel) only ever see public data: wallet addresses, token mints, unsigned transactions they build for you, and signed transactions on their way to the network. They hold API keys for data providers (for example the Helius RPC key) so those keys never ship to the browser.

## How keys are created and stored

| What | How | Evidence |
| --- | --- | --- |
| New wallets | 12-word BIP39 phrase from `@scure/bip39` (128 bits of entropy from the browser's CSPRNG), derived on the standard Solana path `m/44'/501'/0'/0'` | `extension/src/shared/keys.ts:13`, `:20` |
| Encryption (extension) | Secret encrypted with AES-256-GCM; key derived from your password with PBKDF2-SHA256, 600,000 iterations, random 16-byte salt, random 12-byte IV. Only ciphertext, salt and IV are stored | `extension/src/shared/vault.ts:9`, `:35-61` |
| Encryption (web app / PWA / Telegram) | A random 256-bit master key seals each wallet secret with AES-256-GCM (wallet address bound as associated data). The master key is stored only wrapped: by your password (the same PBKDF2 600k + AES-GCM format) and, if you turn it on, by a Face ID / passkey WebAuthn PRF output (HKDF-SHA256 + AES-GCM) | `src/lib/vela/mainnet-keyring.ts:5-10`, `:84`, `:231`, `:760-776` |
| Where it is stored | Extension: `chrome.storage.local`. Web app: the browser's `localStorage` for that site (inside Telegram, the Telegram in-app browser's storage on your device) | `extension/src/background/index.ts:148`, `src/lib/vela/mainnet.ts:211` |
| While unlocked | Web app: the decrypted key and master key are held in memory only and wiped on lock. Extension: the decrypted key is kept in `chrome.storage.session` (held in memory by the browser, not written to disk, restricted to the extension's own trusted pages) | `src/lib/vela/mainnet.ts:599-606`, `extension/src/background/index.ts:137`, `:168` |
| Auto-lock | 30 minutes of inactivity in the web app / Telegram; 15 minutes in the extension | `src/lib/vela/mainnet-core.ts:47`, `extension/src/shared/protocol.ts:8` |
| Revealing a secret | Needs your password, with a lockout after repeated wrong tries | `src/lib/vela/mainnet-keyring.ts:438-485` |
| Devnet wallet | Devnet only, test SOL with no value. A raw keypair (no phrase), held in memory only for the page load and never written to storage; a reload starts a fresh wallet, and any pre-#191 plaintext record is deleted unread. Not a Mainnet key | `src/lib/vela/devnet.ts` |
| Sandbox (Playground) demo phrase | Separate from devnet. A demo phrase, not a Mainnet key, sealed with AES-GCM-256 under a non-extractable per-browser key in IndexedDB where IndexedDB/WebCrypto are available; if they are unavailable the old plain-text local storage is kept so the sandbox still works | `src/lib/vela/sandbox-phrase-seal.ts` |

**Do keys ever leave the device?** We checked every client-side network call in `src/` and `extension/src/` and every server route in `src/routes/api/`. None of them sends a recovery phrase, private key, password or master key. No server route accepts one. The Telegram flows (`/api/telegram-auth`, `/api/telegram-webhook`) only verify Telegram's signed launch data and answer bot commands; they never touch wallet keys. The support chat refuses messages that look like a recovery phrase, in the app and again on the server (`src/components/vela/support-chat.tsx:52`, `src/routes/api/support.ts:40`).

The only private key on SolPortal's server is an optional **devnet** faucet key that drips worthless test SOL (`src/routes/api/devnet-faucet.ts:7`). It cannot touch Mainnet funds or user wallets.

## Signing and Mainnet limits

Every transaction is signed on your device with your key (`src/lib/vela/mainnet.ts:889`, `:917`, `:929`; extension: `extension/src/background/index.ts`). When the server builds a swap for you, it receives only your public address. The app then checks the transaction it gets back before signing: your wallet must be the fee payer and the only signer, the pair and amount must match what you asked for, the priority fee must be under a cap, and every instruction must be on an allowlist (`src/lib/vela/mainnet-swap-client.ts:66-93`).

SolPortal on Mainnet is a beta with per-transaction limits, enforced in code:

| Action | Limit per transaction | Evidence |
| --- | --- | --- |
| Send SOL | 1 SOL | `extension/src/shared/networks.ts:40`, `src/lib/vela/mainnet.ts:780`, `extension/src/background/index.ts:496` |
| In-app swap | 2 SOL of value | `src/lib/vela/mainnet-core.ts:51`, `src/lib/vela/mainnet-swap.ts:92` |
| Staking | 0.5 SOL | `src/lib/vela/mainnet-stake.ts:99` |
| dApp / extension approvals | 0.5 SOL of outflow | `extension/src/shared/networks.ts:38`, `extension/src/background/index.ts:344` |
| Cross-chain (implemented, deployment-configured, unavailable until `INSTASWAP_AFFILIATE_ID` is set) | 1 SOL | `src/lib/vela/xchain.ts:52` |

If a transaction's value can't be priced in SOL, the swap or approval is refused rather than let through (`src/lib/vela/mainnet-swap.ts:87`, `extension/src/shared/networks.ts:210`). Any SolPortal fee is an instruction inside the transaction you sign; nothing is taken outside it.

## What we collect and what we don't

**We never receive:** your recovery phrase, private keys, wallet password, or master key.

**SolPortal has no accounts or sign-in.** There is no user database of wallets.

**What our servers do see, because the feature needs it:**

- Your public wallet address and token mints, when the app loads balances, history, prices, staking or X-ray data through our API.
- Unsigned transactions we build for you (swaps), and signed transactions we forward to the Solana network through our RPC proxy. The proxy only allows a fixed list of RPC methods (`src/lib/rpc-proxy.server.ts:18`).
- Your IP address, for rate limiting. IPv6 addresses are cut to their /64 network first (`src/lib/rate-store.ts:420-430`). Our host (Vercel) also keeps standard request logs.
- Crash reports: an error message, stack trace and page path, written to our server logs and not stored anywhere else (`src/routes/api/client-error.ts`).
- If you escalate a support chat: your question, the contact you give, your active public address and the chat so far are emailed to our support inbox (`src/routes/api/support.ts:50-90`).
- Cross-chain swaps (implemented, deployment-configured, unavailable until `INSTASWAP_AFFILIATE_ID` is set; this repo does not state whether any given deployment has it set): a swap id, amounts, swap state and any partner referral code you arrived with are logged so partner payouts can be reconciled; your addresses are not part of that log (`src/lib/vela/xchain-handlers.server.ts:192-210`).

The web app loads Vercel Web Analytics (`/_vercel/insights/script.js`, same-origin) to count page views without cookies; the browser extension has no analytics, and there is no ad-tracking SDK. Claim-link fragments are scrubbed before analytics runs, but public addresses or mints placed in page query strings may be present in URLs seen by the host or analytics.

## Third parties

| Service | Used for | What it receives |
| --- | --- | --- |
| Helius (RPC and data APIs) | Balances, history, token metadata, sending transactions | Public addresses, mints, signed transactions, via our server (your IP is not forwarded by the RPC proxy) |
| Jupiter | Swap quotes and swap transactions | Token pair, amount, slippage and your public address, via our server |
| Instaswap (cross-chain, implemented, deployment-configured, unavailable until `INSTASWAP_AFFILIATE_ID` is set) | SOL to other chains | Amount, the destination address you enter, your Solana address as the refund address, and your IP address (`src/lib/vela/xchain-handlers.server.ts:184`) |
| CoinGecko, DexScreener, GeckoTerminal, Sanctum and similar data APIs | Prices, markets, staking yields | Token mints, from our server |
| Telegram | Mini App launch and bot | Telegram's signed launch data, checked on our server (`src/routes/api/telegram-auth.ts:23`) |
| Resend or FormSubmit | Delivering escalated support messages to our inbox | The support message described above |
| Vercel | Hosting the web app and its API | Standard request data (IP, user agent, path) |
| dApps you open | Whatever you approve | Your public address once you connect, and any transaction you choose to sign |

## Incinerator

The Incinerator closes token accounts you no longer need and returns each account's actual rent to your wallet. A new standard token account holds about 0.00075 SOL since Solana's December 9, 2026 rent cut; older or larger accounts can hold more.

- **What it closes:** empty token accounts are preselected. Tokens with a balance (dust under $1, unpriced tokens, NFTs) are only burned if you tick each one; their value is shown, because burning destroys them. Tokens worth $1 or more, frozen accounts, and wrapped SOL with a balance are never listed (`src/lib/vela/mainnet-incinerator.ts:1-23`).
- **You sign every transaction.** Batches are at most 10 items per transaction, and each transaction carries its own burns, closes and fee (`src/lib/vela/mainnet-incinerator.ts:23`).
- **No seed phrase needed** to use it with another wallet (Phantom, Solflare, Backpack or any Wallet Standard wallet). SolPortal builds the transaction unsigned, your wallet signs it, and SolPortal checks that nothing was swapped in before sending: your account is the only signer, and every burn, close and fee transfer is unchanged (`src/lib/vela/external-incinerator.ts:1-13`).

## Web security headers

Checked 2026-12-07 with `curl -sI` and Mozilla Observatory.

| Header | app.solportalwallet.com (wallet) | solportalwallet.com (info site, GitHub Pages) |
| --- | --- | --- |
| Content-Security-Policy | Yes: `default-src 'self'`, nonce-based `script-src`, `object-src 'none'`, `frame-ancestors 'none'`, limited `connect-src` | Not set |
| Strict-Transport-Security | Yes (`max-age=63072000`) | Not set (HTTP does redirect to HTTPS) |
| X-Frame-Options | `DENY` | Not set |
| X-Content-Type-Options | `nosniff` | Not set |
| Referrer-Policy | `strict-origin-when-cross-origin` | Not set |
| Permissions-Policy | Set (camera, mic, location, payment and more off) | Not set |
| Mozilla Observatory | A+ (110), 12/12 tests passed | D (30), 4 of 12 tests failed |

The wallet's headers are defined in `scripts/security-headers.mjs:81-106`. The info site is static HTML with no wallet, keys or forms that hold funds; GitHub Pages doesn't let us set these headers there.

**Browser extension (Manifest V3):** permissions are only `storage` and `alarms`; host permissions are only `https://app.solportalwallet.com/*` (our RPC proxy and data API) and `https://api.devnet.solana.com/*` (`extension/manifest.json:26-27`). The extension does not set a custom `content_security_policy`, so Chrome's Manifest V3 default applies (`script-src 'self'`, no remote code). It injects a content script on `https` pages so dApps can find the wallet through Wallet Standard; that script doesn't read page content, it passes requests to the extension, which asks you to approve.

## Dependency audit results

Run on 2026-12-07 against `package-lock.json` (one lockfile covers the web app and the extension):

| Command | Critical | High | Moderate | Low |
| --- | --- | --- | --- | --- |
| `npm audit --omit=dev` | 0 | 0 | 0 | 0 |
| `npm audit` (including dev) | 0 | 0 | 0 | 0 |

That covers 544 packages (361 production). `npm audit` only finds *known, published* advisories, so 0 means no known issues on that date, not that the code is free of bugs. CI runs `npm audit --audit-level=high` and a gitleaks secret scan on every push and pull request (`.github/workflows/ci.yml:51`, `:77`). The Rust program in `programs/quantum-vault/` is not covered by `npm audit` and has not had a `cargo audit` run. GitHub Dependabot shows one open **low** severity alert there on 2026-12-07: `rand` in `programs/quantum-vault/Cargo.lock` (GHSA-cq8v-f236-94qc, fixed in 0.8.6). That program is not deployed.

## Known limitations

- **No independent review.** SolPortal has not been reviewed by an outside security firm. This page is a self-review.
- **Mainnet beta with caps.** The per-transaction limits above are there to cap what a bug could cost. Only use amounts you can afford to lose.
- **Post-quantum vault is experimental.** It is built and passed its own tests, but it is **not deployed**. The code in `programs/quantum-vault/` targets devnet only and is off unless a build flag turns it on. Its Falcon-512 verifier library is also unreviewed.
- **Browser storage.** Your encrypted Mainnet wallet is only as safe as your device and browser. Malware, a malicious extension with access to the page, or a weak password can put it at risk. Use a strong, unique password.
- **Info site headers.** `solportalwallet.com` (GitHub Pages) doesn't send security headers, as shown above.
- **Cross-chain is implemented, deployment-configured, unavailable until `INSTASWAP_AFFILIATE_ID` is set.** When enabled in a deployment it relies on Instaswap, a third party, to deliver funds on the other chain.

## Self-review checklist

| Item | Status |
| --- | --- |
| Keys generated on device with a CSPRNG | Done (`extension/src/shared/keys.ts:20`) |
| Mainnet secrets encrypted at rest (AES-256-GCM, PBKDF2 600k); devnet key in memory only, never stored; sandbox demo phrase sealed where supported (see above) | Done |
| No key, phrase or password sent to any server | Checked in code, 2026-12-07 |
| Transactions signed only on device | Done |
| Server-built transactions checked before signing | Done for swaps and the external-wallet Incinerator |
| Per-transaction Mainnet limits | Done (1 / 2 / 0.5 / 0.5 SOL) |
| Auto-lock after inactivity | Done (30 minutes web app/Telegram, 15 minutes extension) |
| Server API keys kept server-side only | Done (`src/lib/rpc-proxy.server.ts:1-8`) |
| RPC proxy method allowlist and rate limits | Done |
| Wallet CSP, HSTS, frame blocking | Done (Observatory A+) |
| Info site security headers | Not done (GitHub Pages limit) |
| Dependency audit, no known high or critical | Done 2026-12-07; enforced in CI |
| Secret scanning in CI | Done (gitleaks) |
| `cargo audit` on the Rust program | Not done; 1 low Dependabot alert (`rand`) open |
| Independent security review | Not done |
| Post-quantum vault | Experimental, not deployed |

## Known historical exposure

**What:** a preview-only OAuth client secret (`GROK_PREVIEW_CLIENT_SECRET`) appears in the earliest commits of this repository (first added in `b40af7c`, 2026-11-24 UTC).

**What it was:** a low-privilege credential from the Grok app-builder template the project started from. It only authorized sign-in on temporary `*.grok-sandbox.com` preview builds. It was never a wallet key, seed phrase, signing key, RPC key, or payment credential.

**What it could reach:** nothing in SolPortal. It cannot move funds, sign transactions, read user data, or access the production app, its API routes, Vercel, Helius, or any fee wallet. SolPortal has no sign-in or user accounts; the auth scaffold that used this credential was removed (M7, `588a1f9`).

**Status:** removed from the code shortly after it was added and no longer read anywhere in the app. Treat the value in history as public. It is not used by any SolPortal deployment.

**Why history was not rewritten:** rewriting would force-push every branch and break existing clones and pull request links, without removing copies already cloned or cached. Because the credential grants no access to SolPortal, we documented it here instead.

## Secret handling

- Server secrets (for example `HELIUS_API_KEY`) are read only from server-side environment variables and are never prefixed `VITE_` or shipped to the browser.
- Every push and pull request is scanned with gitleaks in CI.
- `.env` files are git-ignored; `.env.example` lists variable names only.
