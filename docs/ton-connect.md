# TON Connect (Telegram, beta)

SolPortal speaks TON Connect 2.0 as a wallet, inside the Telegram Mini App only. The web
app and the extension do not load any of it. Open beta, internal self-audit only, **not
independently audited** — the caps below are the safety story, and they are enforced in the
keystore signer on the exact values signed, not only in the sheet.

Protocol source: `ton-blockchain/ton-connect` `spec/` and docs.ton.org, checked 2026-12-11.

## How it works

- **Launch.** A Telegram `startapp=tonconnect-<PACKED>` link (the SDK packing: percent-encode,
  then `&`→`-`, `=`→`__`, `%`→`--`; not base64) or a direct universal-link query. An id-only
  link opens an existing session. `ret`, `trace_id` and `e` are ignored: v1 never opens an
  arbitrary return URL and does not advertise EmbeddedRequest.
- **Manifest.** Fetched through `POST /api/ton-connect-manifest`, never directly from the page
  (the CSP stays closed). Https only, port 443 or none, SSRF host checks on every redirect hop
  (max 3, by hand), 6-second timeout, 64 KB bounded read, validated JSON, first-party guard,
  per-IP and global rate limits, generic errors, URL never logged.
- **Connect.** The sheet shows the app name, icon, manifest host and app host (with a warning
  when they differ — the spec does not require them to match), what is shared (TON address and
  public key, never the phrase, password or keys) and the beta caps. `ton_addr` is the raw
  `0:<hex>` v4R2 account, network `"-239"`, public key and StateInit BoC. `ton_proof` is signed
  in the keystore over the protocol's own prefixed message, domain taken from `manifest.url`
  (plain https hostname only, ≤128 bytes; payload ≤128 bytes). Timestamp is a **number**: the
  spec text says string, the SDK and verifiers use a number
  (`TON_PROOF_TIMESTAMP_IS_NUMBER` in `src/lib/vela/ton-connect.ts`).
- **Bridge.** The official `https://connect.ton.org/bridge` — the one host added to CSP
  `connect-src`. One X25519 keypair per session (tweetnacl `nacl.box`, fresh nonce per message),
  SSE per session while unlocked, envelopes from anyone but the session's peer discarded.
- **Sessions.** Sealed under the master key (AES-256-GCM, purpose as associated data), so a
  locked wallet has no sessions and no bridge connections. Bound to the Solana + TON account
  that connected, at most 10, dropped after 90 days idle, erased on disconnect. RPC ids are
  persisted when accepted for processing, so a redelivered request is a replay, never a second
  approval. One approval sheet at a time. Connected apps are listed on TON Home with Disconnect.
- **Transactions.** Decoded by the one keystore payload policy before the sheet, and again by
  the signer. Fresh state through `/api/ton-send`, the shared one-send lock, a fee estimate
  refused if unusually high (>0.1 GRAM), **one broadcast, never a resend**. Accepted or unknown
  returns the signed BoC (unknown may have gone through, and the sheet says so); only a clear
  upstream refusal is an RPC error. Signed expiry is the app's `valid_until` capped at 120
  seconds; an expired request refuses before signing.

## Beta limits (all in the signer)

- Mainnet, workchain 0, friendly `EQ…`/`UQ…` addresses only (bounce is the address tag, exactly).
- At most **4 messages**, **75 GRAM in total** (fees on top), **50 USDT in total** — sums, so
  splitting a send across messages buys nothing.
- Plain and comment sends to this wallet itself are allowed (same caps, the sheet says
  "your own wallet"); a USDT transfer to self refuses. Found by the demo game, below.
- Payloads: none, a text comment (≤256 bytes, shown exactly as signed), or a TEP-74 USDT
  transfer **only** to this wallet's own verified USDT jetton wallet (derived through the pinned
  Tether master), leftover gas back to this wallet, no custom payload, forward amount within
  the attached TON, comment-or-empty forward payload. The decoder is exact and bounded: a BoC
  must be exactly the bytes its header declares (trailing bytes refuse), at most 16 cells /
  depth 8, no exotic cells, no anycast addresses (the sheet must never show a rewritten
  address), canonical coin amounts, and no trailing bits or refs.
- Everything else refuses with a plain error that says what it was: a TEP-62 NFT transfer is
  decoded exactly and refused as an NFT (decoding proves no collection, ownership or value),
  known DeDust/STON.fi swap opcodes refuse as DEX swaps at the top and inside a jetton forward
  payload, and contract calls, other jettons, unknown payloads, `extra_currency`, structured
  `items` and SignMessage stay refused.
- `stateInit` is accepted only on a native plain/comment message, never beside a contract
  call or USDT transfer. It must be one exact bounded BoC with code and data, no split depth,
  tick/tock or library dictionary, and its cell hash must be exactly the recipient shown.
  The sheet warns SolPortal cannot verify what the contract does; caps and fee refusal are
  unchanged. Amount 0 still refuses.
- **SignData, text only.** At most 1,024 UTF-8 bytes, never truncated, shown verbatim in
  monospace with the app, domain and wallet; controls, zero-width/bidi tricks and unpaired
  surrogates refuse. The domain is the session manifest's (never the request's), `from` must
  be the session wallet, mainnet only, timestamp at approval, and the keystore builds the
  official big-endian digest itself. Binary (opaque) and cell (a dApp-supplied TL-B schema can
  label fields misleadingly) have no code path. No funds move, but the sheet says plainly that
  a signature can prove off-chain agreement.
- Features advertised: `SendTransaction` (`maxMessages: 4`, `extraCurrencySupported: false`)
  and `SignData` with `types: ["text"]`. Nothing else.
- Advisory emulation (Toncenter `emulateTonConnect`) was deliberately **not** built in this
  batch: predicted actions are an indexer's interpretation, and a second opinion that can
  only ever display must not be rushed next to the signer. The local decoder remains the
  only authority; nothing refused locally can be allowed by a server.
- Error codes: malformed or mismatched is 1, well-formed-but-not-in-this-beta is 400, declined
  is 300, manifest 2/3.

Known residuals: the USDT jetton wallet address comes from SolPortal's own server (the same
trust as the in-app USDT send — amounts, recipient, response address and caps are still checked
in the signer); Telegram detection is spoofable, as everywhere in Telegram mode; the manifest
proxy checks DNS, then fetch resolves again (same residual as frame-check, bounded by https
certificates); device clock skew can refuse a valid request rather than sign a long-lived one.

## Listing draft — NOT submitted

Manual partner add / `ton-blockchain/wallets-list` entry, for the owner to send when the device
checks below pass. Nothing has been submitted anywhere.

```json
{
  "app_name": "solportal",
  "name": "SolPortal",
  "image": "https://solportalwallet.com/icons/icon-512.png",
  "about_url": "https://solportalwallet.com",
  "universal_url": "https://t.me/SolPortalWalletbot",
  "bridge": [{ "type": "sse", "url": "https://connect.ton.org/bridge" }],
  "platforms": ["ios", "android", "macos", "windows", "linux"],
  "features": [{ "name": "SendTransaction", "maxMessages": 4, "extraCurrencySupported": false }]
}
```

Flags before anyone submits this:

- **Image TODO:** the list wants a 288×288 non-transparent PNG. The repo has
  `public/icons/icon-512.png` (512), `icon-192.png` and a 180×180 `apple-touch-icon.png`
  (the demo manifest icon), no 288; make one and confirm which domain actually serves
  `public/` (app vs main site) before using the URL above.
- **Schema flags:** check the list's current `deepLink` and Telegram-eligibility fields and
  rules before submitting; a Telegram-only wallet may need them stated a particular way.
- **Universal URL:** verify in BotFather that the bot's main Mini App / direct link is set up so
  an SDK `startapp=tonconnect-…` link lands in the Mini App with `tgWebAppStartParam` intact,
  on a real device, iOS and Android. A bot link without a main Mini App may open the chat
  instead of the app.
- `app_name` must stay `solportal`; the wallet already sends it in every connect reply.

## Test plan

Unit (done, no network): startapp round trip, direct/open links, bad version/id/request,
manifest validation and the proxy's SSRF/redirect/size/https rules, ton_proof exact bytes +
signature verify + bounds, session crypto tamper/wrong-peer, connect reply shapes, RPC id
monotonicity, signer caps on sums, 5 messages, raw/testnet, opaque/NFT payloads, other jetton
wallet, USDT sum/response/custom/forward, comments, expired, wrong network/from,
items/stateInit/extra_currency, sealed session round trip, one-broadcast execution. Decoder/SignData: pinned comment/TEP-74/TEP-62 byte fixtures, DEX opcodes top and forward, trailing bits/refs/BoC bytes, anycast, non-canonical coins, depth bound, SignData digest against an independently computed vector, byte bounds, hidden characters, wallet/domain/time binding, binary/cell 400.

Demo / device (owed, owner): the demo game now exists — `/ton-connect-demo`, official SDK,
see `docs/ton-connect-demo.md` for the BotFather check and the phone checklist (decline,
connect + independently verified ton_proof, restore, opaque/over-cap refusals, tiny plain
and comment sends to yourself, disconnect both ways). Still owed beyond it: a partner's test
page and a third-party ton_proof verifier, a tiny USDT transfer, locked and private-key
wallets, iOS and Android. Tiny mainnet amounts only, and only with the owner's go.

## Not proven

- No real dApp, SDK or bridge round trip has run; the bridge shapes are from the spec and unit
  tests, not a live `connect.ton.org` session.
- No mainnet TON Connect transaction (plain, comment, USDT, multi-message or first deploy).
- No phone check: startapp delivery, sheets, SSE in the Telegram WebView, unlock-then-resume.
- ton_proof has not been accepted by any third-party verifier.
- No SignData request from a real dApp/SDK, and no third-party verifier has accepted a SolPortal text signature; the sheet has not been seen on a phone.
- The multi-message v4 body is pinned byte-for-byte to the plain-send signer for one message;
  several messages are the documented v4 layout, unproven on-chain.
- No wallets-list or partner submission, no BotFather direct-link verification.
