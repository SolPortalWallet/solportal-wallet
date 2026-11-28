# SolPortal browser extension (Manifest V3, devnet only)

A non-custodial Solana **devnet** wallet as a Chrome extension, with Wallet Standard support for dApps. Mainnet is refused.

```bash
npm run build:ext        # -> extension/dist (load unpacked in chrome://extensions)
npm run package:ext      # static store checks + extension/solportal-extension-devnet.zip
npm test                 # includes extension/test/*.test.ts (vault, BIP39/SLIP-0010, protocol)
npm run test:ext:e2e     # headless Chromium smoke test (needs `npx playwright install chromium`)
npm run typecheck:ext
```

Layout:

- `src/background`: service worker. All state is in `chrome.storage` (local: encrypted vault, address, connected sites; session: decrypted key, last activity, pending approvals). It auto-locks after 15 idle minutes (`alarms`), and a closed approval window counts as a rejection.
- `src/content`: isolated-world relay. It forwards requests and results only, checking same-window and same-origin.
- `src/inpage`: MAIN-world Wallet Standard registration, `solana:devnet` only. It does not touch `window.solana` or `window.phantom`.
- `src/ui`: the popup (create, import, unlock, balance, send, faucet link) and the approval window (origin, simulation preview, Approve/Reject).
- `src/shared`: vault (AES-GCM, PBKDF2-SHA256 600k), keys (`@scure/bip39` plus `micro-ed25519-hdkey`, m/44'/501'/0'/0'), tx summary (legacy and v0 with ALTs, devnet simulation) and the protocol.

The web app is unaffected: nothing under `extension/` is imported by `src/`, and the root `tsconfig` doesn't include it. See `STORE_SUBMISSION.md` for permission justifications, the privacy disclosure and the manual test checklist.
