# SolPortal Firefox add-on: AMO submission pack (0.3.3)

Status: pack ready, **not submitted**. Joe signs in to AMO (addons.mozilla.org)
and taps submit; nobody else submits, and no AMO account action is automated.
The same source and version as the Chrome build ship to Firefox — only the
manifest wrapper differs (`extension/scripts/firefox.mjs`, pinned by
`extension/test/firefox-manifest.test.ts`). Real-Firefox load/connect/sign
proof is still owed before submitting (checklist at the bottom); the package
build and manifest transform are test-proved, a live Firefox run is not.

## Build the upload zip (fresh, from current source)

```
npm ci
npm run build:ext
node extension/scripts/firefox.mjs solportal-firefox.zip
```

`BUILD-FIREFOX.md` at the repo root is the reviewer-facing version of these
steps. No zip is committed to the repo; build it at submit time so it matches
the submitted source. Upload `solportal-firefox.zip` on AMO as a **listed**
add-on. Source code submission: AMO asks for source when the package is
bundled/minified — submit the repo source for this version (the
`extension/` tree plus the shared `src/` code it bundles) with
`BUILD-FIREFOX.md` as the build instructions.

## Listing fields (paste-ready)

- **Name:** SolPortal — Solana Wallet, Cleanup & X-ray
- **Summary (250 chars max):** Non-custodial Solana wallet, 18+, beta, not
  independently audited. Mainnet limits 1 SOL send / 0.5 SOL per site
  approval; Devnet default. Keys stay on your device.
- **Description:** use `extension/store/description.txt` unchanged (it is the
  Chrome listing text and already carries the beta/unaudited/caps wording).
- **Categories:** Privacy & Security; Other (wallet). AMO has no wallet
  category; do not pick a shopping/coupons category.
- **Homepage:** https://solportalwallet.com
- **Support site / support email:** Joe fills these in at submit time from
  the address he actually monitors — none is recorded in the repo, so none is
  invented here.
- **Privacy policy:** https://app.solportalwallet.com/privacy.html
- **License:** proprietary / all rights reserved (see repo `LICENSE`); pick
  the matching AMO license option, not an open-source one.
- **Version notes (0.3.3):** Adds Sign-In With Solana (`solana:signIn`) for
  Wallet Standard sites: the approval window shows the exact sign-in text,
  the domain is forced to the requesting site, and the Chain ID is forced to
  the selected network. First Firefox release; same wallet as Chrome 0.3.3.

## Permissions and data (what AMO review will ask)

| Item | Justification |
|---|---|
| `storage` | Encrypted wallet vault (AES-GCM, PBKDF2-SHA256 600k), public address, connected sites in `storage.local`; decrypted key only in `storage.session` while unlocked, wiped on lock/browser close. |
| `alarms` | Auto-lock check every minute; wipes the session key after 15 idle minutes. Background scripts can be suspended, so in-memory timers are not reliable. |
| Host `https://app.solportalwallet.com/*` | SolPortal's Mainnet RPC proxy (`/api/rpc`, no API key ships in the add-on), phishing blocklist download (checked on-device; the visited site is never sent), token prices for the Mainnet beta-limit check, X coin hover lookup. |
| Host `https://api.devnet.solana.com/*` | Public Solana Devnet RPC while Devnet is selected. These two hosts are the only servers the add-on talks to. |
| Content scripts `https://*/*` (+ localhost) | Wallet Standard registration (`inpage.js`, MAIN world — the reason for the Firefox 140 minimum) and the request relay (`content.js`). They do not read page content, collect browsing data, or inject UI. Localhost works on Devnet only; Mainnet refuses local sites. |
| Content script `x.com` / `twitter.com` | X coin hover card: scans post text on-device for $TICKER/mint patterns; only the hovered ticker/mint is sent to SolPortal's lookup. No post text, handle, page URL or browsing history is sent. |
| Data collection declaration | `financialAndPaymentInfo` required: public addresses and signed transactions go to the selected Solana RPC; token mints of a Mainnet transaction go to the price service. No browsing/website-activity data leaves the device. Keys/password never leave the device. |

No remote code: all JavaScript is bundled; the packaging checks refuse
`eval(`, `new Function(`, string timers, `importScripts` and remote imports.

## Reviewer notes (paste into "Notes for reviewers")

SolPortal is a non-custodial Solana wallet (Mainnet beta + Devnet default,
18+, not independently audited, Mainnet caps 1 SOL per Send and 0.5 SOL per
site approval). No account or test credentials exist: install, create a
throwaway wallet from the popup (12-word phrase, password), and it starts on
Devnet with free test SOL from the faucet link. To test site connection, open
any Wallet Standard Solana dApp: SolPortal appears in the wallet picker,
Connect and every signature open an approval window showing the site,
network and exact request; Reject returns error 4001. Sign-In With Solana
(`solana:signIn`) shows the exact sign-in text with the domain forced to the
requesting site. Build from source: see `BUILD-FIREFOX.md` (Node 22+, `npm
ci`, `npm run build:ext`, `node extension/scripts/firefox.mjs`).

## Assets still needed from Joe before submit

- Screenshots from real Firefox (popup Devnet + Mainnet banner, approval
  window, sign-in approval) — do not reuse Chrome screenshots as Firefox proof.
- Support email/site (above).
- The real-Firefox proof run below, screenshotted.

## Real-Firefox proof checklist (Joe, throwaway wallet only)

- [ ] Firefox 140+: `about:debugging` → This Firefox → Load Temporary Add-on
      → pick `solportal-firefox.zip` (built fresh above). No manifest errors.
- [ ] Popup opens on Devnet; create a throwaway wallet; balance loads.
- [ ] Open a Wallet Standard dApp (e.g. the Anza wallet-adapter example):
      SolPortal appears in the picker with its icon; Connect opens the
      approval window with the right site; Reject returns an error to the site.
- [ ] Sign a message and a sign-in (SIWS) request; the approval window shows
      the exact text, domain and Chain ID. Screenshot both.
- [ ] Switch to Mainnet (Terms checkbox), confirm the gold MAINNET banner and
      that a Devnet-chain request is refused with the switch hint.
- [ ] Lock, quit Firefox, reopen: wallet is locked and unlocks with the password.
