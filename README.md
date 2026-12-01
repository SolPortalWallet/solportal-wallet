# SolPortal

A Solana wallet with cleanup built in. The **Incinerator** finds dust, dead tokens and spam NFTs, burns them, closes the empty token accounts and hands the locked SOL rent back to you in one tap, with no third-party site to connect.

Live on Solana mainnet (beta): https://app.solportalwallet.com (installable PWA, add it to your home screen). The marketing site is https://solportalwallet.com. The Vercel alias https://solportal-wallet.vercel.app still works.

## What's live

**Mainnet (beta):** a self-custody Solana wallet. Keys are encrypted on the device and never leave it. Real Jupiter swaps (0.85% platform fee), sends (no SolPortal fee), staking, the Incinerator (5% of reclaimed rent), and Wallet X-ray. During the beta, each send or swap is capped at 0.5 SOL (`MAINNET_BETA_CAP_SOL` in `extension/src/shared/networks.ts`).

The web app is mainnet-only in the UI (`SANDBOX_UI_ENABLED` in `src/lib/vela/network.ts`). Playground and Devnet code stays in the repo and can be turned back on with that flag; it is hidden so users only see mainnet.

**Still in the codebase, hidden in the web UI:**

- The Playground (simulated balances and signatures; nothing broadcasts). Read-only pieces still use real data: Explore, live prices and quotes, and "Watch a wallet".
- A real devnet wallet (`src/lib/vela/devnet.ts`, `src/components/vela/devnet-page.tsx`, `src/routes/api/devnet.ts`) for play money only. Never send mainnet funds to a devnet address.

**Template leftovers:** the project started from an app-builder template. Database helpers and multiplayer/OG helpers are unused by the wallet. The Better Auth sign-in scaffold and its unused auth migration were removed (audit finding M7).

## Requirements

- [Node.js](https://nodejs.org) 22 or newer
- npm (comes with Node)

## Run it

```bash
git clone https://github.com/SolPortalWallet/solportal-wallet.git
cd solportal-wallet
npm install
npm run dev
```

Open [http://localhost:8080](http://localhost:8080).

1. On the first screen, create a mainnet wallet or import a recovery phrase. This is real mainnet — treat the phrase like cash.
2. Home shows your mainnet balance. Swap, Explore, and Market are the other tabs. Explore → Trending lists real Solana dapps (ranked with DefiLlama TVL and volume), plus live DEX pairs and perp markets. Tapping a dapp opens the real site; tapping a pair prefills Swap.
3. Home has Send, Receive, Swap, and Stake. Tap an asset to open Swap with that token prefilled. The Incinerator finds dead/dust tokens and empty accounts and reclaims the rent on-chain (5% fee). Collectibles, Buy, Watch a wallet, and Wallet X-ray live under More.
4. Approving a swap or a send broadcasts a real mainnet transaction. Each one is capped at 0.5 SOL during the beta.

Stop the server with Ctrl+C.

## Other commands

| Command | What it does |
|---|---|
| `npm run dev` | Dev server on port 8080 |
| `npm run build` | Production build |
| `npm run preview` | Serve the production build |
| `npm test` | Unit tests |
| `npm run typecheck` | TypeScript check |

The app keeps wallet state in the browser (`localStorage`). Fixed demo prices are used if live market data cannot be fetched. See [`.env.example`](.env.example) for optional variables:

- `HELIUS_API_KEY` — server-only (never `VITE_`). Enables live USD prices, token logos, 24h change, live swap quotes, staking data (epoch, native stake accounts), and the read-only "Watch an address" view (paste any public Solana address; no keys, nothing is signed or broadcast). Leave unset to fall back to demo prices and fallback APYs. Also powers `/api/rpc`, the Solana mainnet JSON-RPC proxy the browser extension uses (allowlisted methods, batches up to 10, ~100 KB bodies, ~60 req/min per IP, CORS for extension origins and the app); without the key it answers HTTP 503 "RPC not configured".
- `VITE_FEE_WALLET_ADDRESS` / `FEE_WALLET_ADDRESS` — public fee-collection wallet (not a secret). Defaults to `GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c`. Swap quotes show this wallet and its associated token accounts as the Jupiter fee recipient. On mainnet, 0.85% of each swap is sent here.
- `VITE_INCINERATOR_FEE_BPS` / `INCINERATOR_FEE_BPS` — optional fee on incinerator reclaimed SOL, in basis points. Defaults to `500` (5%). Shown clearly on the review sheet. On mainnet, this fee is taken in the same transaction.
- `DATABASE_URL` — optional, only used by the template's unused database helper. Leave it unset locally.
- `KV_REST_API_URL` / `KV_REST_API_TOKEN` (primary), or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (fallback) — optional. When either write pair is set, rate limits on `/api/rpc`, `/api/xray`, `/api/frame-check`, `/api/swap-build`, `/api/support` and `/api/devnet-faucet` are stored in Upstash Redis and shared across Vercel instances (audit L1). The Vercel Marketplace integration injects the KV_ pair (plus `KV_REST_API_READ_ONLY_TOKEN`, `KV_URL`, and `REDIS_URL`, which this app does not use for rate limits). Leave both write pairs unset to keep the in-memory fallback (local dev and preview). If Redis is unreachable, errors, or takes longer than 300ms, each instance falls back to its own in-memory limits, so during an outage the limits fail open per instance rather than staying shared.
- `VITE_AUTH_ENABLED` — shipped as `"false"` in `.grok/app-env.json`. The wallet has no sign-in; the Better Auth scaffold was removed (M7).
- `GROK_PREVIEW_CLIENT_SECRET` / `GROK_PREVIEW_CLIENT_ID` — no longer used. A previous preview client secret was hardcoded in this repo and is still in git history; treat it as exposed and rotate it on the auth broker if it is still valid.

## Security controls

- **Message signing** refuses bytes that parse as a Solana transaction or message (a message signature is a valid transaction signature), shows text as text, and warns on non-UTF-8 bytes (`extension/src/shared/tx-risk.ts`, enforced in `sign.ts`).
- **Transaction preview** decodes SetAuthority, Approve/ApproveChecked, CloseAccount to someone else, durable-nonce transactions and wallet reassignment, plus owner/delegate/close-authority changes in the simulated state. On Mainnet these block approval. The beta cap counts the SOL value of tokens leaving the wallet, not only SOL.
- **Swaps** are decoded and allowlisted (compute budget, wrapping into your own wSOL account, your own / the pinned fee token account, Jupiter v6), the fee bps and fee account are pinned to the client build (`VITE_MAINNET_FEES_ENABLED`, `VITE_FEE_WALLET_ADDRESS`), and the exact bytes are re-simulated before signing (`src/lib/vela/swap-verify.ts`).
- **dApp domains** are checked on connect and on every signature request: official domains, a built-in list, Phantom's public blocklist (`/api/domain-risk`) and lookalike/homoglyph rules. Lookalikes and listed sites are blocked on Mainnet.
- **Security headers** (CSP, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, nosniff, Referrer-Policy, Permissions-Policy) are set at Vercel's edge from `scripts/security-headers.mjs`.

### RPC proxy limits (`/api/rpc`)

- Requests need an `Origin` header: the app's own origin, the request's own origin (previews, local dev), or one listed in `RPC_ALLOWED_ORIGINS` (comma-separated exact origins, e.g. the published extension's `chrome-extension://<id>`). Missing Origin and unlisted extensions get 403.
- Only the JSON-RPC methods the app and extension call (see `RPC_ALLOWED_METHODS`), max 5 per batch, 32 KB body.
- Parameter caps: `getSignaturesForAddress` needs a `limit` of 1-100; `getMultipleAccounts` up to 100 keys; `getSignatureStatuses` up to 256; `getRecentPrioritizationFees` up to 128 accounts; `sendTransaction` / `simulateTransaction` up to one max-size transaction (1,700 chars) and 64 returned accounts.
- Per IP, per minute, per serverless instance: 90 calls (each call in a batch counts), 30 calls to heavy reads (`getSignaturesForAddress`, `getTokenAccountsByOwner`, `getMultipleAccounts`, `simulateTransaction`) and 40 `sendTransaction` calls (landing rebroadcasts ~30 a minute); 1,500 calls per instance overall.
- These limits use the shared RateStore (`src/lib/rate-store.ts`). With the Marketplace write credentials set (`KV_REST_API_URL`/`KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL`/`TOKEN` if the KV pair is unset) they persist across instances and cold starts; otherwise they stay in memory on each instance. If Redis is unreachable, errors, or takes longer than 300ms, each instance falls back to its own in-memory limits, so during an outage the limits fail open per instance rather than staying shared. A script can still fake an `Origin` header. The Helius dashboard's usage alerts (free) remain a backstop. An optional Vercel WAF rate-limit rule (one per Hobby project) can be added in the dashboard as a coarse edge cap; it is not a substitute for these budgets.
- IPv6 client IPs are grouped by `/64` on every RateStore key so one allocated prefix cannot spread across 2^64 addresses. IPv4 and IPv4-mapped IPv6 (`::ffff:a.b.c.d`) stay a single address. `/api/client-error` is still in-memory and is not grouped this way (audit M2).
- `/api/xray` per IP, through the RateStore: 12 scans per minute and 60 scans per hour (all scans, including cache hits). Cold (uncached) scans: 6 per IP per minute, plus a shared public budget of 100 cold scans per minute and a reserved 20 per minute for first-party pages (`Origin` or `Referer` on `https://app.solportalwallet.com`, `https://solportalwallet.com`, `https://www.solportalwallet.com`, `https://solportal-wallet.vercel.app`, or the request's own origin). The first-party signal is spoofable, so the reserve is small and never raises the per-IP caps; third parties cannot use it. In-flight concurrency (6 per instance) stays local. The 120/min global cold cap is 100 + 20.


## What this is not

Not financial advice. The wallet is in public beta with a 0.5 SOL per-transaction cap and has not been audited. Your recovery phrase is the only backup; SolPortal never sees your keys.
