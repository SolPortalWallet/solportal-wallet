# Security

SolPortal is currently in beta. To report a vulnerability, send a direct message to @SolPortalWallet on X. Please do not open a public issue for security reports.

## Known historical exposure

**What:** a preview-only OAuth client secret (`GROK_PREVIEW_CLIENT_SECRET`) appears in the earliest commits of this repository (first added in `b40af7c`, 2026-11-24 UTC).

**What it was:** a low-privilege credential from the Grok app-builder template the project started from. It only authorized sign-in on temporary `*.grok-sandbox.com` preview builds. It was never a wallet key, seed phrase, signing key, RPC key, or payment credential.

**What it could reach:** nothing in SolPortal. It cannot move funds, sign transactions, read user data, or access the production app, its API routes, Vercel, Helius, or any fee wallet. SolPortal has no sign-in or user accounts; the auth scaffold that used this credential was removed (M7, `588a1f9`).

**Status:** removed from the code shortly after it was added and no longer read anywhere in the app. Treat the value in history as public. It is not used by any SolPortal deployment.

**Why history was not rewritten:** rewriting would force-push every branch and break existing clones and pull request links, without removing copies already cloned or cached. Because the credential grants no access to SolPortal, we documented it here instead.

## How keys are stored

- **Web app / PWA:** Mainnet wallets are kept in browser `localStorage` only in encrypted form. Each wallet secret is sealed with AES-256-GCM under a random 256-bit master key. The master key is stored only wrapped: by your SolPortal password (PBKDF2-SHA256, 600,000 iterations, random salt, then AES-256-GCM) and, if you turn it on, by a Face ID passkey (WebAuthn PRF, HKDF-SHA256, then AES-256-GCM). See `src/lib/vela/mainnet-keyring.ts` and `extension/src/shared/vault.ts`.
- **Browser extension:** the same vault format, stored in `chrome.storage.local` (`extension/src/shared/vault.ts`).
- **Unlocked state:** the decrypted key lives in memory only, for the session. It is never written to `localStorage`, `sessionStorage`, cookies or the server, and your password is never stored.
- **Devnet practice wallet:** the devnet-only practice keypair is stored unencrypted in `localStorage`. It holds test SOL only and is never used on Mainnet.

## Secret handling today

- Server secrets (for example `HELIUS_API_KEY`) are read only from server-side environment variables and are never prefixed `VITE_` or shipped to the browser.
- Every push and pull request is scanned with gitleaks in CI.
- `.env` files are git-ignored; `.env.example` lists variable names only.
