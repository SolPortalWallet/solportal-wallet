# TON Connect demo game — Portal Coins

A tiny test dApp at `/ton-connect-demo` (noindex, linked from nowhere) that talks to
SolPortal the way a real Telegram game would, through the **official `@tonconnect/sdk`
5.1.2** (pinned exact). It exists to prove the wallet side from #166 against the real SDK,
the real bridge and a real phone. It is not a product: no server, no accounts, no keys, no
prizes, and no tracking of its own. Open beta, not independently audited.

## How it is built, and why

- **Headless SDK, not the UI kit.** `connector.connect({ universalLink, bridgeUrl }, { request: { tonProof } })`
  is the simplest reliable official path; `@tonconnect/ui` would add a picker this demo does
  not need. The SDK is loaded with `import()` in an effect, so it is its own chunk on this
  route only — the wallet and the extension never load it. That is the whole dependency
  justification: one exact-pinned demo-only package, typechecked against its installed types.
- **Analytics off.** The SDK defaults to `telemetry` sent to `analytics.ton.org`.
  `tonDemoConnectorOptions()` sets `analytics: { mode: "off" }`; a test pins the option and
  watches `fetch` to prove the only request is the same-origin wallets list. (The app root
  still loads Vercel Insights on every route, as it did before this page; the demo adds no
  tracking of its own and sends the SDK nowhere.)
- **Same-origin wallets list.** `public/ton-connect-demo-wallets.json` (SolPortal only)
  instead of the SDK default `config.ton.org/wallets-v2.json`: no third-party fetch, the CSP
  needs **no change at all** (`connect.ton.org` was already allowed in #166, and everything
  else here is same-origin), and a restored session can find `solportal` in the list, which
  the SDK checks before restoring. A test pins the file to the code constants, including
  `app_name` = the wallet's `device.appName` (`solportal`).
- **Manifest.** `public/ton-connect-demo-manifest.json`: https, public, no auth, `url` on
  `app.solportalwallet.com` (so the ton_proof domain is exactly that host), icon the existing
  `apple-touch-icon.png` — verified 180×180 PNG, RGB, no alpha, no SVG.
- **One universal-link constant.** `TON_DEMO_UNIVERSAL_LINK = "https://t.me/SolPortalWalletbot"`
  in `src/lib/vela/ton-connect-demo.ts` (the wallets JSON copy is pinned to it by test). The
  SDK packs a t.me link into `?startapp=tonconnect-…` by itself — but see the BotFather
  check below: that only opens the Mini App if a **Main Mini App** is configured. A menu
  button is not the same thing. If the bot ever needs a direct-link path, that constant is
  the one correction.
- **Independent ton_proof verification.** `verifyTonDemoProof` trusts nothing the wallet
  claimed: address and public key are re-derived from the StateInit with `@ton/core`
  (standard v4R2 code hash, seqno/wallet_id/public_key/plugins data), the claimed address
  and key must match, the domain must be exactly `app.solportalwallet.com`, the timestamp
  must be within 5 minutes (number or string), the payload must be the single-use one this
  page issued (consumed on the attempt; a replay never verifies), and the Ed25519 signature
  is checked with tweetnacl over the protocol's exact bytes. The wallet's signing code is
  not imported, and neither is `@noble/*` (those live in the keystore chunk). A session
  restored from storage is labelled as such — never presented as a fresh proof.
- **It cannot drain anyone.** There is no editable destination or amount anywhere. The only
  transactions it can build come from the connected raw address, converted to the friendly
  non-bounceable form, at fixed amounts, network `"-239"`, nanotons as strings:
  0.01 GRAM plain to yourself, 0.01 GRAM with a comment to yourself, a hidden contract call
  dressed as 0.01 GRAM to yourself (must be refused), and 76 GRAM to yourself (over the 75 GRAM
  beta cap, must be refused before any sheet; a test pins it above the real cap constant).
  The money tests each need an explicit extra confirmation tap on the page, then approval in
  SolPortal. Nothing sends on its own.

## The one wallet change this needed

#166 refused plain/comment sends **to the wallet itself**, which is the only destination a
safe demo can use. This PR allows plain and comment self-sends in the TON Connect policy
(Telegram only; the in-app send, web wallet and extension are untouched): the money comes
back to the same wallet, the same signer caps and approval sheet apply, and the sheet now
says "your own wallet (the TON comes back here; you pay the network fee)". A USDT transfer
to self stays refused. Caps, payload policy and everything else in #166 are unchanged.

## Automated tests (no network, no bridge)

`src/lib/vela/ton-connect-demo.test.ts`: manifest valid and domain-bound; icon really
180×180 non-transparent PNG; wallets list pinned; analytics off; the **real SDK** (fetch
mocked to the same-origin file, connect aborted before any gateway opens) accepts the config
and packs a Telegram link that the wallet's own launch parser reads back — manifest URL,
proof payload and client id intact — while fetching nothing else; a real SolPortal v4R2
ton_proof for a throwaway key passes the independent verifier, and tampered domain, payload,
time, address, key, StateInit, signature and replay all fail; every fixed transaction is
self-only at its fixed amount, and the wallet's own policy accepts tiny/comment and refuses
opaque/over-cap. No live bridge check was run: the phone checklist is that proof, and a test
suite should not spam `connect.ton.org`.

## Phone checklist (owner; iOS first)

Nothing below has been done yet. The tiny-money steps are a separate decision, only with
the owner's go, 0.01 GRAM at a time.

1. **BotFather first.** Telegram → @BotFather → `/mybots` → SolPortalWalletbot → Bot
   Settings → Configure Mini App. Screenshot it. Check a Main Mini App is enabled (not only
   a menu button) and note whether there is a "Launch app" button / direct link. Do not
   change anything without deciding to.
2. **Startapp smoke test.** On the phone open `https://t.me/SolPortalWalletbot?startapp=test123`.
   Expected if the Main Mini App is right: the SolPortal Mini App opens. If it only opens the
   bot chat, stop — the Main Mini App (or a direct link) needs setting up before any connect
   link can work, and `TON_DEMO_UNIVERSAL_LINK` may need the direct-link path.
3. **Decline.** In the phone browser open `https://app.solportalwallet.com/ton-connect-demo`,
   tap **Connect SolPortal**. Expected: Telegram opens SolPortal (unlock if asked), then a
   connect sheet: "SolPortal Demo Game", `app.solportalwallet.com`, what is shared, beta
   caps. Tap **Decline**, go back to the browser. Expected: the page logs the decline and
   stays disconnected.
4. **Connect + proof.** Tap **Connect SolPortal** again, approve in SolPortal, go back.
   Expected: connected raw address, and "ton_proof: Verified here, not trusted: …".
5. **Restore.** Tap **Test restore — reload this page**. Expected: still connected, labelled
   "Session restored — no fresh proof."
6. **Refusals (no money).** Run **Hidden contract call**, then tap **Open SolPortal** and
   unlock it. Expected: no approval sheet, a plain refusal toast in SolPortal; back in the
   browser, "Refused, as expected". Repeat with **Over the beta cap — 76 GRAM**. If an
   approval sheet ever appears for either, tap Decline and report it.
7. **Tiny money — separate go only.** Only if the owner decides: **Tiny send** → confirm on
   the page → **Open SolPortal** → the sheet should show 0.01 GRAM, "your own wallet", the
   full address. Approve, check Recent activity, then back in the browser the signed
   transaction should be logged. Same for **Comment** (the sheet must show "SolPortal demo
   test" exactly). Also try declining one tiny request in SolPortal: the page should log no
   transaction.
8. **Disconnect both ways.** Disconnect on the demo page (SolPortal's connected-apps list
   should drop it), reconnect, then disconnect from SolPortal's TON Home list and check the
   page. Requests wait about 5 minutes; if one seems lost, note the time and what each side
   showed instead of tapping repeatedly.
9. Repeat on Android when iOS passes. Locked-wallet and private-key-wallet checks are worth
   one pass each.

## Not proven

- No live SDK ↔ bridge ↔ wallet round trip, no Telegram startapp delivery, no phone check
  (iOS or Android), no mainnet demo transaction. The automated tests prove shapes, packing,
  proof maths and policy — not Telegram, not the bridge, not a WebView.
- Whether the bot's Main Mini App is configured (step 1–2 above). A menu button alone will
  not make `?startapp=` links open the app.
- ton_proof has still not been accepted by a third-party verifier; this demo's verifier is
  independent code, but it is still SolPortal's.
- Wallets-list later, still not submitted: it wants a **288×288 non-transparent PNG** (the
  repo has 180/192/512, no 288 — make one from the gold logo and confirm the serving
  domain), `app_name` must stay `solportal`, and the `deepLink` / Telegram-eligibility
  fields and rules need checking against the list's current schema before anyone submits.
  See `docs/ton-connect.md`.
