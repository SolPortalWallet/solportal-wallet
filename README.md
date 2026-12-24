# SolPortal

A Solana wallet with cleanup built in. The **Incinerator** finds dust, dead tokens and spam NFTs, burns them, closes the empty token accounts and hands the locked SOL rent back to you in one tap, with no third-party site to connect.

Live on Solana mainnet (beta): https://app.solportalwallet.com (installable PWA, add it to your home screen). The marketing site is https://solportalwallet.com. The Vercel alias https://solportal-wallet.vercel.app still works.

## Colosseum Eternal: try the demo wallet

For **Colosseum Eternal**, start with the demo wallet — no sign-up, no real money, and no recovery phrase:

- **Demo video:** https://youtu.be/dCghp3kOezs
- **Demo wallet:** https://app.solportalwallet.com/?demo=1&v=2
- **Wallet X-ray:** https://app.solportalwallet.com/xray — read-only look at any public Solana wallet. No connect, nothing to sign.
- **Mail links:** https://app.solportalwallet.com/claim-links?v=3 — seal SOL in a private link and DM it instead of posting your address. Recipient claims to their wallet; take it back if unclaimed. Mainnet beta: 0.5 SOL cap, 0.5% fee on top.

The demo and Wallet X-ray need no wallet, key, or funds. Mail links are live on mainnet, so sealing one needs a wallet and SOL. SolPortal is in open beta and is not independently audited, so mainnet beta caps stay in place.

## What's live

**Mainnet (beta):** a self-custody Solana wallet. Mainnet keys are encrypted on the device and are never sent to SolPortal. Real Jupiter swaps (typically 0.85% platform fee on regular SOL/USDC/USDT swaps), sends (no SolPortal fee), staking, the Incinerator (2% of reclaimed rent), Wallet X-ray. SOL to GRAM (TON) swaps via Instaswap are implemented, deployment-configured, unavailable until `INSTASWAP_AFFILIATE_ID` is set (see below); this repo does not state whether any given deployment has it set. During the beta, each send is capped at 1 SOL, each in-app swap at 2 SOL, and each site approval or stake at 0.5 SOL (`MAINNET_SEND_CAP_SOL` and `MAINNET_DAPP_CAP_SOL` in `extension/src/shared/networks.ts`, `MAINNET_SWAP_CAP_SOL` in `src/lib/vela/mainnet-core.ts`).

On a device with a Mainnet wallet, the Playground is tucked behind Practice mode (`src/lib/vela/network.ts`), so the everyday UI is Mainnet.

**Also in the codebase:**

- The Playground (simulated balances and signatures; nothing broadcasts). Read-only pieces still use real data: Explore, live prices and quotes, and "Watch a wallet".
- A real devnet wallet (`src/lib/vela/devnet.ts`, `src/components/vela/devnet-page.tsx`, `src/routes/api/devnet.ts`) for play money only. Its raw keypair is held in memory only for the page load, is never written to storage, and a reload starts a fresh devnet wallet. It is separate from the sandbox demo phrase (sealed with AES-GCM where the browser supports IndexedDB/WebCrypto; see SECURITY.md). Never send mainnet funds to a devnet address.

**Template leftovers:** the project started from an app-builder template. Database helpers and multiplayer/OG helpers are unused by the wallet. The Better Auth sign-in scaffold and its unused auth migration were removed (internal review finding M7; not an independent audit).

## Token Check

**"Check before you swap."** Token Check is SolPortal's plain-English token check, with the Trap Map update below.

**Live:** https://app.solportalwallet.com/token-check — the demo and live tools need no wallet, key, or funds.

Newcomers on Solana usually find out a token was a trap *after* they buy it. Token Check reads CoinGecko's on-chain data for the token you're about to receive and answers in plain English: **Looks OK**, **Be careful** or **High risk**, with 3–6 short reasons ("Only $2,368 of liquidity — a $500 buy could move the price about 102%", "Pool is 1 hour old", "Top 10 holders own 78%", "Mint authority still on", "More sells than buys in the last 24h"). Every term is explained in the same sentence.

### What was built

| Piece | Where |
| --- | --- |
| Server route `GET /api/token-check?address=<mint>` (Vercel serverless, same TanStack Start file-route style as `/api/rpc`) | `src/routes/api/token-check.ts`, `src/lib/vela/token-check-api.server.ts` |
| CoinGecko on-chain client: info, pools, top holders, trades; per-endpoint graceful degradation; 2-minute cache with in-flight de-duplication | `src/lib/vela/token-check.server.ts` |
| Plain-English verdict engine (pure, unit-tested) | `src/lib/vela/token-check.ts`, `src/lib/vela/token-check.test.ts` |
| Swap integration: compact Token Check card under "You receive", a "See details" sheet, and an extra "I understand" confirm before any **High risk** swap | `src/components/vela/token-check-ui.tsx`, `src/components/vela/swap-view.tsx` |
| Standalone page **/token-check**: paste any mint, no wallet needed (also linked from More → Wallet → Token Check) | `src/routes/token-check.tsx`, `src/components/vela/token-check-view.tsx` |

Every screen that shows the data carries the **Data by CoinGecko API** attribution linking to https://www.coingecko.com/en/api.

### Trap Map and Exit Check update

The standalone result now opens as a visual X-ray rather than a form and a list:

- **Trap Map:** five transparent dimensions — Liquidity, Holders, Controls, Age and Trading — in an original dark/gold SVG radar. Caution, danger and unknown stay visibly different. There is deliberately **no overall numeric safety score**, and missing core evidence prevents an unqualified "Looks OK."
- **Can I get out? / Exit Check:** a $50–$5,000 slider estimates proceeds and price drop for a holding sold into the **biggest returned pool**, not every pool added together. It is simple 50/50 constant-product math before fees; real routing, concentrated liquidity, other traders and changing depth can make the result better or worse.
- **Buyers vs Sellers:** a tug-of-war from the named recent-trade sample when CoinGecko returns one, otherwise clearly labelled 24h pool counts.
- **Whale Dump:** largest-holder and top-10 concentration, with a dollar/impact estimate only when an unlisted, unlabelled holder, usable FDV and pool depth support it. Pool/exchange/treasury-like holders, listed cross-venue tokens and positions larger than the biggest pool do not get a theatrical crash percentage.
- **Pool Map:** top returned pools sized by real liquidity, with DEX, dollars and share, so one-pool concentration is visible without relying on colour alone.
- **Share the Verdict:** native share, copyable report text/link and a client-generated 1200×630 PNG report card. No new dependency, tracking, wallet data or API request.

Honesty guards also flag an unlisted token's huge FDV on tiny returned liquidity and almost all depth in one smaller pool. Listed/deep tokens are handled separately because FDV and holders can span chains or venues; USDC/JUP/BONK-shaped fixtures pin that regression. CoinGecko on-chain data remains core to every check. **Looks OK / Be careful / High risk, the Trap Map states and all estimates are SolPortal's own labels and calculations, not CoinGecko fields.** Token Check never calls a token safe and is not financial advice.

Code: `src/lib/vela/token-check-insights.ts` (pure visual model), `src/lib/vela/token-check-insights.test.ts`, `src/components/vela/token-check-visuals.tsx`. The swap card stays compact; its details sheet uses Trap Map + Exit Check, while `/token-check` gets the full report.

### Setup

1. Get a CoinGecko API key at https://www.coingecko.com/en/api/pricing (a free Demo key works; an Analyst/Pro key also unlocks top holders and cross-pool trades).
2. Copy `.env.example` to `.env` and fill in:
   ```bash
   COINGECKO_API_PLAN=pro    # "pro" for paid plans (pro-api.coingecko.com); leave empty for a Demo key
   # your key goes here (server-only, never prefix with VITE_):
   COINGECKO_API_KEY=
   ```
3. `npm install && npm run dev`, then open http://localhost:8080/token-check and tap **BONK**, **USDC** or **JUP**, or paste any Solana mint. In the wallet, open **Swap** and pick any token on the receive side.
4. API only: `curl "http://localhost:8080/api/token-check?address=DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"`

On Vercel, set the same two variables (`COINGECKO_API_KEY`, `COINGECKO_API_PLAN`) in Project → Settings → Environment Variables.

### How CoinGecko API is used

All calls are server-side to CoinGecko's **Onchain API** for network `solana` (key sent as `x-cg-pro-api-key` on `pro-api.coingecko.com` when `COINGECKO_API_PLAN=pro`, otherwise `x-cg-demo-api-key` on `api.coingecko.com`):

| Endpoint | Used for |
| --- | --- |
| `/onchain/networks/solana/tokens/{mint}/info` | name, logo, mint authority, freeze authority, honeypot flag, GeckoTerminal trust score, holder count, top-10 share |
| `/onchain/networks/solana/tokens/{mint}/pools` | liquidity (`reserve_in_usd`), pool age (`pool_created_at`), 24h volume, 24h buys vs sells, price, 24h change |
| `/onchain/networks/solana/tokens/{mint}/top_holders` | largest holders and exact top-10 share (paid plans) |
| `/onchain/networks/solana/tokens/{mint}/trades` | latest trades across all pools, for sell pressure (paid plans) |
| `/onchain/networks/solana/pools/{pool}/trades` | latest trades in the top pool (Demo fallback) |

Each endpoint degrades on its own: if one is plan-gated or fails, the verdict uses what came back and the details sheet says what was missing. If CoinGecko can't be reached at all, the route answers `503` and the UI says "Token Check unavailable" (it never invents data). Limits protect the quota: 20 checks/min and 200/hour per IP, plus a shared budget of uncached checks per minute (8 on Demo, 100 on Pro), shared across instances when Upstash is configured. Responses are cached for 2 minutes (and at the CDN).

### How Solana is used

- Every check is for a Solana SPL / Token-2022 **mint address** (validated as a 32-byte base58 public key) on Solana mainnet, using CoinGecko's `solana` network.
- The verdict reads Solana-specific risks: the SPL **mint authority** (can more tokens be created?) and **freeze authority** (can your balance be frozen?), and the age, depth and flow of the token's Solana DEX pools (Raydium, Orca, Meteora, Pump.fun and others).
- It sits inside SolPortal's real mainnet swap flow (Jupiter routes, signed on-device), so the warning lands at the exact moment a newcomer is about to buy.

### Screenshots

Captured on a local dev build against live CoinGecko data (Analyst key) on Dec 3 2026. Nothing is mocked. The swap screens use a Playground (simulated) wallet, so no real funds were involved.

| | |
| --- | --- |
| ![Token Check page](docs/longtail/01-token-check-page.png) | ![High risk result for a 1-hour-old memecoin](docs/longtail/02-token-check-high-risk.png) |
| ![BONK looks OK](docs/longtail/03-token-check-bonk-looks-ok.png) | ![Token Check card in Swap](docs/longtail/04-swap-token-check-card.png) |
| ![Extra confirm before a High risk swap](docs/longtail/05-swap-high-risk-confirm.png) | |

## Solana Survival Radar

**"How many new pools are still active?"** A labeled sample of different launch days, not the same pools followed over time and never a census. Token Check above answers "is this one token a trap?" Survival Radar never grades one token and has no buy or swap action: it is a sampled data story about launch survival. It is also not the older GeckoTerminal Market/memecoin feed renamed — no GeckoTerminal data feeds it, as core or fallback.

**Live:** https://app.solportalwallet.com/survival-radar (`/survival-radar`), backed by `GET /api/survival-radar`. Code: `src/lib/vela/survival-radar.ts` (pure cohort maths), `src/lib/vela/survival-radar.server.ts` (CoinGecko client), `src/lib/vela/survival-radar-api.server.ts`, `src/components/vela/survival-radar-view.tsx`, `src/routes/survival-radar.tsx`, `src/routes/api/survival-radar.ts`, tests in `src/lib/vela/survival-radar.test.ts`.

### How CoinGecko API is used

CoinGecko on-chain data is the whole product. All calls are server-side to **Megafilter** (`GET /onchain/pools/megafilter`, `networks=solana`, `sort=pool_created_at_desc`, `include=base_token,quote_token,dex,network`), the only documented endpoint with retrospective pool-age filters (`pool_created_hour_min/max`): `new_pools` covers 48 hours with no age filters, and trending/search have no creation-age filter. Local Survival Radar needs an Analyst-or-above CoinGecko key or shows a clean unavailable state and fakes nothing. Setup is the same two server-only variables as Token Check — `COINGECKO_API_KEY` and `COINGECKO_API_PLAN=pro` for paid plans; no real keys in this repo, and the key only ever goes to `api.coingecko.com` / `pro-api.coingecko.com` over https. Every data surface carries CoinGecko attribution. One cold report costs at most 36 calls, cached 30 minutes in memory and at the CDN, with per-IP and cold-build budgets. No wallet data, tracking, or database.

### Methodology and limits

- Predeclared cohorts: pools created about **0–24 hours**, **168–192 hours (7–8 days)** and **720–744 hours (30–31 days)** ago. CoinGecko does not document whether the hour bounds are inclusive.
- **No liquidity or volume floor** is sent in the denominator queries, so dead pools are not filtered out before counting.
- Each 24-hour window is split into **six 4-hour slices**; each slice reads at most **2 pages of up to 20 pools**, newest first. A slice ending on a full page is marked truncated. The result is a systematic age-sliced sample — never random, never complete — with sample size, slices, pages and truncation shown per cohort.
- The denominator is **pools CoinGecko Megafilter still returns** for the stated window, deduped by exact pool address. It is not every Solana launch: CoinGecko guarantees no total count, archive completeness, or retention of inactive pools, and one token can have several pools.
- States use current data only, and are SolPortal's own labels, not CoinGecko fields. **Alive:** at least $10,000 liquidity and at least $1,000 of 24h volume. **Dead or dormant:** under $1,000 liquidity or under $10 of 24h volume. **Thin:** in between. **Unknown:** liquidity or volume missing. CoinGecko documents no initial liquidity, so no decline-from-launch is calculated.
- Cohorts are different launch days compared side by side, not the same pools followed over time. Older cohorts can look healthier than reality if dead pools stop being returned; the deterministic insight text says so when the numbers point that way, and never hardcodes "most launches die".
- Insight over numbers: an alive-share heartline, state shares including unknowns, median liquidity/volume, top-10 liquidity concentration, DEX breakdowns from documented DEX identifiers only (launchpads are never guessed from names or suffixes), a shareable "Today's Survival Radar" daily report with copy/share/PNG card, and an explorable sample. Analytics, not financial advice. A single-pool liquidity above $1B is treated as unknown, because CoinGecko CLMM reserves can be implausibly inflated.

## SOL to GRAM (TON) with partner ref links

Status: **implemented, deployment-configured, unavailable until `INSTASWAP_AFFILIATE_ID` is set**. This repo does not state whether any given deployment has it set.

**Mainnet wallet → SOL to GRAM** swaps SOL for native GRAM delivered to the user's own TON wallet (Telegram Wallet, Tonkeeper, the wallet linked to a TON game). It runs on the Instaswap walletless API (v1.15; overview at https://instaswap.com/docs#api-integration, full reference in the Partners Dashboard). SolPortal never holds the user's keys and only signs a plain SOL Send, but the swap itself is not custody-free end to end: Instaswap receives and holds the deposit until it delivers or refunds it.

How it works:

1. The user enters an amount (between the route minimum and the 1 SOL per-send beta cap) and their TON address. The address is format-checked (48-char `UQ…`/`EQ…` with CRC16, or raw `0:<hex>`; testnet and masterchain refused), and the user must tick that it is their own self-custody wallet. Instaswap doesn't deliver TON memos, so exchange and game deposit addresses that need one would lose funds.
2. `POST /api/xchain/quote` → Instaswap `POST /quote-lite` (`sol.sol` → `ton.gram`, `minMaxInfo: true`) gives the estimated GRAM, fee breakdown, ETA and the route minimum (`minMaxInfo.minimum`, shown on screen; Review is disabled below it). The quote refreshes every 30 s.
3. On Review, `POST /api/xchain/swap` → `POST /swap-lite` creates the order with `recipientAddress` = the TON address, `refundAddress` = the user's own SOL address, and `endUserIp` = the caller's IP. The reply's `ownerToken` is stored server-side with the swap log and never sent to the browser. The client gets `txid`, `depositAddress`, `depositAmountExact`, `depositMemo` and `expiresAt`.
4. The deposit is exactly `depositAmountExact` (refused if it drifts more than 1% from the ask or exceeds the cap), sent through the normal Send path (`prepareTransfer` / `signAndSend`): Send checks, simulation, real fee, swipe to confirm, and the per-send cap re-checked on the exact bytes signed. The confirm screen shows a live countdown to `expiresAt` (60 min) and blocks the swipe once it passes. If `depositMemo` is non-null it is shown and sending is blocked, because the beta send path only signs a plain transfer (no memo instruction).
5. Status: `GET /api/xchain/status?id=` → `GET /swap/{txid}/status-lite` with `X-Swap-Token: <ownerToken>`. States `awaiting_deposit → swapping → complete|completed`, or `failed` (expired unfunded, or failed after `depositSeen` → refund) / `refund`; the screen explains each. The screen polls every 30 s (backing off to 2 min) as the fallback for the webhook. Recent swaps are kept on the device (`solportal.xchain.swaps.v1`).
6. Webhook: `POST /api/xchain/webhook` receives Instaswap's state changes (set the URL `https://app.solportalwallet.com/api/xchain/webhook` in Partner CMS → Whitelisting → Webhooks). It verifies `X-Instaswap-Signature: sha256=<hex HMAC-SHA256(INSTASWAP_WEBHOOK_SECRET, raw body)>` in constant time, then updates the swap log. When the shared Instaswap budget is used up, the status route answers from the log instead of calling out.

Code: `src/lib/vela/xchain.ts` (pure helpers), `src/lib/vela/xchain.server.ts` + `xchain-handlers.server.ts` (routes, limits, log, webhook), `src/routes/api/xchain/*`, `src/components/vela/mainnet-sol-to-gram.tsx`, `src/lib/vela/partner-ref.ts`.

### Environment (server only; never prefix with `VITE_`)

- `INSTASWAP_AFFILIATE_ID` (**required**): SolPortal's Instaswap affiliate id is `F0S34SJY` (a quote with it returns affiliate name "SolPortalWallet"). Not a secret, but kept server-side. It is sent on every Instaswap call and is how Instaswap credits SolPortal. While unset, every `/api/xchain/*` route except the webhook answers `503 {"reason":"not_configured"}` and the screen says the swap isn't available yet. Set it in the deployment's server env to enable the feature there.
- `INSTASWAP_WEBHOOK_SECRET` (optional): the webhook secret from Partner CMS. Unset = `/api/xchain/webhook` answers 404 and status relies on polling.
- `INSTASWAP_SUB_AFFILIATES` (optional): maps our partner ref codes to Instaswap sub-affiliate tokens (Partner CMS → Management → Sub-Partner Fees), as JSON `{"gamea":"<token>"}` or `gamea=<token>,gameb=<token>`. A mapped ref sends `X-Sub-Affiliate-Id` on quote, swap and status (status reads for sub-affiliate swaps 403 without it, so the token used is stored with the swap). Instaswap then books and pays per sub-affiliate and adds the sub fee on top; we keep our own log as well.
- `INSTASWAP_UPSTREAM_PER_MIN` (optional, default 18): one shared per-minute budget for all Instaswap calls. New partner accounts are on probation at 20 requests/min and 3 open (unfunded) swaps; raise this once Instaswap lifts it.
- `XCHAIN_ADMIN_TOKEN` (optional, 24+ characters): enables the partner report below. Unset = the report answers 404.
- The swap log uses the same Upstash pair as the rate limits (`KV_REST_API_URL`/`KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_*`). Without it, records live in one instance's memory only (local dev / preview), and status reads for swaps created on another instance go out without the owner token.

Limits: per IP, quote 12/min, swap 3/min and 10/hour, status 10/min; plus the shared Instaswap budget above. Quote, swap and status require the app's own same-origin fetch (same check as the paid routes). Instaswap errors pass through with their `reason` (`minimum`, `amount_exceeds_liquidity`, `route_busy_upstream`, `invalid_address`, `address_risky`, `too_many_open_swaps`, …) and `Retry-After` on 429/503. Instaswap also refuses a repeat order to the same recipient/refund address within 10 minutes.

### Partner ref links

Partners (KOLs, communities, games, Telegram channels) get a code of 2-32 letters, digits, `_` or `-`, and share either link:

- `https://t.me/SolPortalWalletbot?start=<code>`: the bot's Open SolPortal button opens the Mini App at `https://app.solportalwallet.com/?ref=<code>`. A `ref_` prefix is accepted and stripped (`?start=ref_<code>`).
- `https://app.solportalwallet.com/?ref=<code>`: for the web app / PWA.
- A Mini App direct link with `startapp=<code>` is also read (Telegram passes it as `tgWebAppStartParam`).

The first valid code a device sees is kept in `localStorage` (`solportal.partner-ref.v1`, first touch; a later link doesn't overwrite it) and sent with quotes and swaps from that device. For per-game tracking, give each game its own code and map it in `INSTASWAP_SUB_AFFILIATES`. The server logs each created swap (Instaswap txid, ref code, exact SOL deposit, the fee and affiliate lines from its own quote, created time, latest state and whether a poll or the webhook set it, plus the ownerToken and sub-affiliate token needed for status reads; no wallet addresses) under `xchain:swap:<txid>`, indexed by month in `xchain:month:YYYY-MM`, kept about 13 months.

Monthly report:

```bash
curl -s -H "Authorization: Bearer $XCHAIN_ADMIN_TOKEN" "https://app.solportalwallet.com/api/xchain/admin?month=2026-12"
```

It returns, per ref, created swaps and SOL volume, completed swaps, completed volume in SOL and USD, `subFeeUsd` (the ref's own Sub-Partner Fee on completed swaps, which is what a game/channel partner earns), SolPortal's affiliate fee in USD on completed swaps, and `partnerShareUsd` = 50% of SolPortal's fee (only relevant if SolPortal also shares its own fee; the default model is that each partner's cut is their Sub-Partner Fee, so SolPortal's own fee can stay low). Swaps without a ref show as `(none)` with no partner share. Tokens are never included. The USD figures come from the quote at swap creation and count swaps whose state reached `complete` (by webhook or poll). Instaswap's affiliate fee is currently 0 until a fee is set in Partner CMS, so shares read 0 until then. Reconcile with the Instaswap Partners Dashboard (which books sub-affiliate swaps separately) before paying partners. Five wrong tokens per IP in 10 minutes get a 429.

### Partner stats (bot `/partner` and `/partner` page)

Each game or channel partner can check their own results. Both views use the same per-ref monthly totals as the admin report, cut to the caller's own ref: swaps started, swaps completed, completed volume (USD), and estimated earnings for this month and last month (UTC months). Earnings = the partner's Sub-Partner Fee lines on completed swaps, taken from the quote at creation (so set the fee in Partner CMS → Sub-Partner Fees and map the ref in `INSTASWAP_SUB_AFFILIATES`). Other partners' data, wallet addresses, txids and owner tokens are never shown.

- `XCHAIN_PARTNERS` (server env): Telegram user id → partner ref code, as JSON `{"123456789":"gamea"}` or `123456789=gamea,987654321=channelb`. Several ids may share a ref. Unlisted users are not partners.
- **Bot:** sending `/partner` to @SolPortalWalletbot in a private chat replies with the partner's links (`t.me/SolPortalWalletbot?start=<code>`, `app.solportalwallet.com/?ref=<code>`) and stats; anyone not in `XCHAIN_PARTNERS` gets a one-line "not a partner" reply. 10 requests per user per minute. It is not added to the public command menu.
- **Web:** `https://app.solportalwallet.com/partner` (noindex). Inside the Telegram Mini App it signs in with `Telegram.WebApp.initData`; on the web it links to Telegram's login (`oauth.telegram.org/auth?bot_id=…&return_to=…/partner`) and reads the signed result from `#tgAuthResult=` or the Login Widget query fields. `POST /api/partner/stats` verifies the hash server-side with `TELEGRAM_BOT_TOKEN` (Login Widget: HMAC-SHA256 with key SHA256(token), 1 h max age; Mini App: the existing initData check) and returns only that user's ref. `GET /api/partner/config` returns the bot's public numeric id. The signed login is kept in sessionStorage only. For the web login to work, the bot's domain must be set to `app.solportalwallet.com` in @BotFather (`/setdomain`).
- **Private link (no Telegram):** `https://app.solportalwallet.com/partner/link#k=<key>` shows one partner's same stats in large, high-contrast text. The key stays in the URL fragment (never sent to the server or in a Referer); the page sends it in the `x-partner-key` header to `POST /api/partner/link-stats`, which hashes it, compares it timing-safe against `XCHAIN_PARTNER_KEYS` (JSON `{"<sha256 hex>":"<ref>"}`, hashes only), and returns that ref's stats with `no-store`. Any failure (unset env, missing or wrong key) is the same 404 "Link not found"; 20 requests per IP per minute. The page is noindex,nofollow with `Referrer-Policy: no-referrer`. Make a key with `node scripts/partner-link-key.mjs <key-file> <ref>`: it writes the raw key to the file and prints only the hash and the JSON entry. Revoke a link by removing its hash.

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
3. Home has Send, Receive, Swap, and Stake. Tap an asset to open Swap with that token prefilled. The Incinerator finds dead/dust tokens and empty accounts and reclaims the rent on-chain (2% fee). Collectibles, Buy, Watch a wallet, and Wallet X-ray live under More.
4. Approving a swap or a send broadcasts a real mainnet transaction. During the beta each send is capped at 1 SOL and each swap at 2 SOL (transactions a site asks you to sign: 0.5 SOL).

Stop the server with Ctrl+C.

## Other commands

| Command | What it does |
|---|---|
| `npm run dev` | Dev server on port 8080 |
| `npm run build` | Production build |
| `npm run preview` | Serve the production build |
| `npm test` | Unit tests |
| `npm run typecheck` | TypeScript check |

The app keeps mainnet and sandbox wallet state in the browser (`localStorage`; mainnet secrets encrypted, see SECURITY.md). The devnet keypair is in memory only and is never stored. Fixed demo prices are used if live market data cannot be fetched. See [`.env.example`](.env.example) for optional variables:

- `HELIUS_API_KEY` — server-only (never `VITE_`). Enables live USD prices, token logos, 24h change, live swap quotes, staking data (epoch, native stake accounts), and the read-only "Watch an address" view (paste any public Solana address; no keys, nothing is signed or broadcast). Leave unset to fall back to demo prices and fallback APYs. Also powers `/api/rpc`, the Solana mainnet JSON-RPC proxy the browser extension uses (allowlisted methods, batches up to 10, ~100 KB bodies, ~60 req/min per IP, CORS for extension origins and the app); without the key it answers HTTP 503 "RPC not configured".
- `VITE_FEE_WALLET_ADDRESS` / `FEE_WALLET_ADDRESS` — public fee-collection wallet (not a secret). Defaults to `GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c`. Swap quotes show this wallet and its associated token accounts as the Jupiter fee recipient. On mainnet, the platform fee (typically 0.85% on regular SOL/USDC/USDT swaps) is sent here.
- `VITE_INCINERATOR_FEE_BPS` / `INCINERATOR_FEE_BPS` — optional fee on incinerator reclaimed SOL, in basis points. Defaults to `200` (2%). Shown clearly on the review sheet. On mainnet, this fee is taken in the same transaction.
- `DATABASE_URL` — optional, only used by the template's unused database helper. Leave it unset locally.
- `KV_REST_API_URL` / `KV_REST_API_TOKEN` (primary), or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (fallback) — optional. When either write pair is set, rate limits on `/api/rpc`, `/api/xray`, `/api/frame-check`, `/api/swap-build`, `/api/support` and `/api/devnet-faucet` are stored in Upstash Redis and shared across Vercel instances (internal review L1). The Vercel Marketplace integration injects the KV_ pair (plus `KV_REST_API_READ_ONLY_TOKEN`, `KV_URL`, and `REDIS_URL`, which this app does not use for rate limits). Leave both write pairs unset and limits are per-instance memory only (local dev and preview; production logs a warning). When Redis is configured but unreachable, errors, or takes longer than 300ms, requests are denied by default (fail closed, `redis-unavailable`, answered as 429 by callers) rather than falling back to per-instance limits. `RATE_STORE_FAIL_OPEN=1` opts into the memory fallback only outside production; production ignores it and always stays fail-closed (`src/lib/rate-store.ts`).
- `VITE_AUTH_ENABLED` — shipped as `"false"` in `.grok/app-env.json`. The wallet has no sign-in; the Better Auth scaffold was removed (M7).
- `GROK_PREVIEW_CLIENT_SECRET` / `GROK_PREVIEW_CLIENT_ID` — no longer used. See [Known historical exposure](SECURITY.md#known-historical-exposure) for the old preview credential that remains in early git history.

## Security controls

- **Message signing** refuses bytes that parse as a Solana transaction or message (a message signature is a valid transaction signature), shows text as text, and warns on non-UTF-8 bytes (`extension/src/shared/tx-risk.ts`, enforced in `sign.ts`).
- **Transaction preview** decodes SetAuthority, Approve/ApproveChecked, CloseAccount to someone else, durable-nonce transactions and wallet reassignment, plus owner/delegate/close-authority changes in the simulated state. On Mainnet these block approval. The beta cap counts the SOL value of tokens leaving the wallet, not only SOL.
- **Swaps** are decoded and allowlisted (compute budget, wrapping into your own wSOL account, your own / the pinned fee token account, Jupiter v6), the fee bps and fee account are pinned to the client build (`VITE_MAINNET_FEES_ENABLED`, `VITE_FEE_WALLET_ADDRESS`), and the exact bytes are re-simulated before signing (`src/lib/vela/swap-verify.ts`).
- **dApp domains** are checked on connect and on every signature request: official domains, a built-in list, Phantom's public blocklist (`/api/domain-risk`) and lookalike/homoglyph rules. Lookalikes and listed sites are blocked on Mainnet.
- **Security headers** (CSP, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, nosniff, Referrer-Policy, Permissions-Policy) are set at Vercel's edge from `scripts/security-headers.mjs`. Server-rendered pages also get a per-request nonce CSP from the server function (`src/server.ts`): `script-src 'self' 'nonce-…'`, no `'unsafe-inline'`, and no third-party script hosts.

### RPC proxy limits (`/api/rpc`)

- Requests need an `Origin` header: the app's own origin, the request's own origin (previews, local dev), or one listed in `RPC_ALLOWED_ORIGINS` (comma-separated exact origins, e.g. the published extension's `chrome-extension://<id>`). Missing Origin and unlisted extensions get 403.
- Only the JSON-RPC methods the app and extension call (see `RPC_ALLOWED_METHODS`), max 5 per batch, 32 KB body.
- Parameter caps: `getSignaturesForAddress` needs a `limit` of 1-100; `getMultipleAccounts` up to 100 keys; `getSignatureStatuses` up to 256; `getRecentPrioritizationFees` up to 128 accounts; `sendTransaction` / `simulateTransaction` up to one max-size transaction (1,700 chars) and 64 returned accounts.
- Per IP, per minute, per serverless instance: 90 calls (each call in a batch counts), 30 calls to heavy reads (`getSignaturesForAddress`, `getTokenAccountsByOwner`, `getMultipleAccounts`, `simulateTransaction`) and 40 `sendTransaction` calls (landing rebroadcasts ~30 a minute); 1,500 calls per instance overall.
- These limits use the shared RateStore (`src/lib/rate-store.ts`). With the Marketplace write credentials set (`KV_REST_API_URL`/`KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL`/`TOKEN` if the KV pair is unset) they persist across instances and cold starts; otherwise they stay in memory on each instance. If configured Redis is unreachable, errors, or takes longer than 300ms, requests are denied by default (fail closed, `redis-unavailable`, 429). `RATE_STORE_FAIL_OPEN=1` allows a per-instance memory fallback only outside production; production ignores it. A script can still fake an `Origin` header. The Helius dashboard's usage alerts (free) remain a backstop. An optional Vercel WAF rate-limit rule (one per Hobby project) can be added in the dashboard as a coarse edge cap; it is not a substitute for these budgets.
- IPv6 client IPs are grouped by `/64` on every RateStore key so one allocated prefix cannot spread across 2^64 addresses. IPv4 and IPv4-mapped IPv6 (`::ffff:a.b.c.d`) stay a single address. `/api/client-error` is still in-memory and is not grouped this way (internal review M2).
- `/api/xray` per IP, through the RateStore: 12 scans per minute and 60 scans per hour (all scans, including cache hits). Cold (uncached) scans: 6 per IP per minute, plus a shared public budget of 100 cold scans per minute and a reserved 20 per minute for first-party pages (`Origin` or `Referer` on `https://app.solportalwallet.com`, `https://solportalwallet.com`, `https://www.solportalwallet.com`, `https://solportal-wallet.vercel.app`, or the request's own origin). The first-party signal is spoofable, so the reserve is small and never raises the per-IP caps; third parties cannot use it. In-flight concurrency (6 per instance) stays local. The 120/min global cold cap is 100 + 20.


## What this is not

Not financial advice. The wallet is in public beta with a 1 SOL per-send cap (2 SOL per swap, 0.5 SOL per site approval) and has not been audited. Your recovery phrase is the only backup; SolPortal never sees your keys.
