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

- `MAINNET_BETA_CAP_SOL = 0.5`: at most 0.5 SOL of native SOL out per transaction. It applies to the popup Send and to dApp transactions whose simulated SOL change for the wallet is below −0.5 SOL (fee excluded). Decoded System transfers out of the wallet are checked too, so the cap still holds when simulation fails. Over the cap, the UI shows "Over the beta limit (0.5 SOL)" and Approve/Send is disabled; the service worker enforces the same check on approve.
- A mainnet dApp transaction whose simulation fails (or is unavailable) shows a strong warning and needs an extra confirm checkbox before Approve. If the transaction can't be previewed at all (for example its lookup tables can't be loaded), Approve stays disabled on Mainnet.
- SPL token changes are shown as before and are not capped.

## RPC

`src/shared/networks.ts` holds both RPC URLs (`MAINNET_RPC = https://api.mainnet-beta.solana.com`, `DEVNET_RPC = https://api.devnet.solana.com`). To use a dedicated RPC (Helius, Triton, QuickNode, or your own proxy), change the URL there **and** the matching `host_permissions` entry in `manifest.json` (and the host check in `scripts/package.mjs`). Never embed an API key in the extension: anyone can unzip it. Put the key behind a proxy you control.

**Before a public launch, a dedicated RPC or proxy is required.** The public mainnet RPC rate-limits heavily (HTTP 429), and in testing (Nov 2026) it answered **HTTP 403 "Access forbidden" to every request carrying a `chrome-extension://` Origin header**, which is what an extension's service worker sends. A plain request with no Origin got 200. So with the public endpoint, mainnet balance, simulation and sending fail inside the extension. The extension handles this gracefully: rate-limit retries are off, and 403/429/network errors become a readable message ("The public Solana Mainnet RPC refused the request (HTTP 403)…") with no crash.

## Layout

- `src/background`: service worker. All state is in `chrome.storage` (local: encrypted vault, address, connected sites, selected network, mainnet warning ack; session: decrypted key, last activity, pending approvals with the network they were made on). It auto-locks after 15 idle minutes (`alarms`), and a closed approval window counts as a rejection (4001).
- `src/content`: isolated-world relay. It forwards requests and results only, checking same-window and same-origin.
- `src/inpage`: MAIN-world Wallet Standard registration (`solana:mainnet`, `solana:devnet`). It does not touch `window.solana` or `window.phantom`.
- `src/ui`: the popup (create, import, unlock, network switch, balance, send, faucet link on Devnet) and the approval window (network banner, origin, simulation preview, beta-limit checks, Approve/Reject).
- `src/shared`: `networks.ts` (networks, RPC URLs, chain matching, beta cap, RPC error messages), vault (AES-GCM, PBKDF2-SHA256 600k), keys (`@scure/bip39` plus `micro-ed25519-hdkey`, m/44'/501'/0'/0'), tx summary (legacy and v0 with ALTs, simulation on the selected network) and the protocol.

The web app is unaffected: nothing under `extension/` is imported by `src/`, and the root `tsconfig` doesn't include it. See `STORE_SUBMISSION.md` for permission justifications, the privacy disclosure and the manual test checklist.
