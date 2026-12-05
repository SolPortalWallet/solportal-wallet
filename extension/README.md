# SolPortal browser extension (Manifest V3, Mainnet beta + Devnet)

A non-custodial Solana wallet as a Chrome extension, with Wallet Standard support for dApps. It works on **Devnet** (the default for new installs) and on **Mainnet** (beta, with safety limits). The same keypair (m/44'/501'/0'/0') is used on both networks.

```bash
npm run build:ext        # -> extension/dist (load unpacked in chrome://extensions)
npm run package:ext      # static store checks + extension/solportal-extension.zip
npm test                 # includes extension/test/*.test.ts (vault, BIP39/SLIP-0010, protocol, networks + beta cap)
npm run test:ext:e2e     # headless Chromium smoke test (needs `npx playwright install chromium`)
npm run typecheck:ext
```

## Networks

- The network switch (Devnet / Mainnet) is in the popup. The choice is stored in `chrome.storage.local` (`network`); the header badge reads **DEVNET** or **MAINNET** (gold).
- The first switch to Mainnet shows a one-time warning (real money, beta software, not yet audited) that needs a ticked checkbox (`mainnetAck`).
- Balance, Send, explorer links and the faucet link (Devnet only) follow the selected network.
- dApps see the chains `["solana:mainnet", "solana:devnet"]`. A request's chain must match the selected network, otherwise it fails with code **4901** and "SolPortal is on Devnet, switch to Mainnet in the extension" (or the reverse). A request that names no chain runs on the selected network, which the approval window shows in a banner. If the network changes while an approval is open, Approve is refused.

## Mainnet beta limits

All in `src/shared/networks.ts`:

- `MAINNET_SEND_CAP_SOL = 1`: the popup Send is limited to 1 SOL; over it the UI shows "Over the beta send limit (1 SOL)".
- `MAINNET_DAPP_CAP_SOL = 0.5` (alias `MAINNET_BETA_CAP_SOL`): at most 0.5 SOL of value out per site approval. A multi-transaction request (signAllTransactions) is capped on its summed outflow, not per transaction. It applies to dApp transactions whose simulated SOL change for the wallet is below −0.5 SOL (fee excluded). Decoded System transfers out of the wallet are checked too, so the cap still holds when simulation fails. Over the cap, the UI shows "Over the beta limit (0.5 SOL)" and Approve is disabled; the service worker enforces the same check on approve.
- A mainnet dApp transaction whose simulation fails (or is unavailable) is blocked unless it contains only System transfers, Compute Budget and Memo instructions, which the wallet decodes and counts against the cap offline. Those plain transfers show a strong warning and need an extra confirm checkbox before Approve. Anything that calls another program is refused, because its outflow can't be checked without a simulation. If the transaction can't be previewed at all (for example its lookup tables can't be loaded), Approve stays disabled on Mainnet.
- SPL token changes are shown as before and are not capped.

## RPC

`src/shared/networks.ts` holds both RPC URLs:

- `MAINNET_RPC = https://app.solportalwallet.com/api/rpc`: SolPortal's own JSON-RPC proxy on the web app (`src/routes/api/rpc.ts` + `src/lib/rpc-proxy.server.ts`). It forwards to Helius mainnet with `HELIUS_API_KEY`, which stays server-side and never ships in the extension. It allows only the methods the wallet needs (balance, blockhash, fee, account / multiple-accounts / lookup-table reads, signature statuses, block height, simulate, send and a few other reads), batches of up to 10, bodies up to ~100 KB, about 60 requests a minute per IP (JSON-RPC `-32005`, HTTP 429), and CORS for `chrome-extension://` / `moz-extension://` origins and the app itself. If `HELIUS_API_KEY` is not set on the deployment it answers HTTP 503 "RPC not configured", which the extension shows as an unavailable RPC.
- `DEVNET_RPC = https://api.devnet.solana.com`: the public devnet RPC.

The proxy is HTTP POST only; websocket subscriptions are not proxied. The extension never subscribes: it polls `getSignatureStatuses` and does not call `confirmTransaction`, so `@solana/web3.js` never opens a websocket.

To change an RPC, edit the URL there **and** the matching `host_permissions` entries in `manifest.json` (and the host check in `scripts/package.mjs`). The only Mainnet host permission is `https://app.solportalwallet.com/*`, which serves the RPC proxy, the phishing blocklist and prices. Never embed an API key in the extension: anyone can unzip it.

Why a proxy: the public mainnet RPC rate-limits heavily (HTTP 429), and in testing (Nov 2026) it answered **HTTP 403 "Access forbidden" to every request carrying a `chrome-extension://` Origin header**, which is what an extension's service worker sends. Errors from any RPC are still handled gracefully: rate-limit retries are off, and 403/429/5xx/network errors become a readable message with no crash.

## Layout

- `src/background`: service worker. All state is in `chrome.storage` (local: encrypted vault, address, connected sites, selected network, mainnet warning ack; session: decrypted key, last activity, pending approvals with the network they were made on). It auto-locks after 15 idle minutes (`alarms`), and a closed approval window counts as a rejection (4001).
- `src/content`: isolated-world relay. It forwards requests and results only, checking same-window and same-origin.
- `src/inpage`: MAIN-world Wallet Standard registration (`solana:mainnet`, `solana:devnet`). It does not touch `window.solana` or `window.phantom`.
- `src/ui`: the popup (create, import, unlock, network switch, balance, send, faucet link on Devnet) and the approval window (network banner, origin, simulation preview, beta-limit checks, Approve/Reject).
- `src/shared`: `networks.ts` (networks, RPC URLs, chain matching, beta cap, RPC error messages), vault (AES-GCM, PBKDF2-SHA256 600k), keys (`@scure/bip39` plus `micro-ed25519-hdkey`, m/44'/501'/0'/0'), tx summary (legacy and v0 with ALTs, simulation on the selected network) and the protocol.

The web app is unaffected: nothing under `extension/` is imported by `src/`, and the root `tsconfig` doesn't include it. See `STORE_SUBMISSION.md` for permission justifications, the privacy disclosure and the manual test checklist.
