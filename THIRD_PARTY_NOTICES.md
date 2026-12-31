# Third-party notices

SolPortal itself is proprietary and source-visible only; see [LICENSE](LICENSE).
The material below is not SolPortal's and remains under its own license or
terms. This file records what was verified on 2026-12-11 and does not guess a
license where none was found.

## Vendored in this repository

### JitoSOL token emblem

- `public/tokens/jitosol-v1.svg` — same-origin SVG wrapper embedding the
  exact 256×256 PNG bytes (base64 data URI, unmodified), PNG SHA-256
  `e20ee15a9582c62d2257b5fe306e3619ba2d14d745341dbc6498f14429bd9730`.
- Retrieved 2026-12-30 from
  <https://storage.googleapis.com/token-metadata/JitoSOL-256.png>, the
  `icon`/`logoURI` tied in Birdeye documentation to JitoSOL mint
  `J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn`.
- The emblem is Jito Foundation material and remains subject to Jito's
  terms. SolPortal uses it only for nominative identification of the
  JitoSOL asset beside its name. No partnership, sponsorship, approval,
  endorsement, or license beyond Jito's terms is claimed.

### Telegram Mini App script

- `public/telegram-web-app.js` — Telegram's Mini App script, served from our
  own origin. Telegram's documentation
  (<https://core.telegram.org/bots/webapps>) describes loading
  `telegram-web-app.js` to connect a Mini App to the Telegram client.
- The copy in this repository carries no license or copyright header, and no
  open-source license for it was verified. It is **not** claimed as SolPortal
  material and no license is asserted for it here; its use is subject to
  Telegram's own terms. Open item: confirm Telegram's redistribution terms
  for self-hosting this script.

### Fonts

Both families are under the SIL Open Font License, Version 1.1
(<https://scripts.sil.org/OFL>).

- **IBM Plex Mono** — Copyright © 2017 IBM Corp. with Reserved Font Name
  "Plex". Files: `public/fonts/ibm-plex-mono-latin-400.woff2`,
  `public/fonts/ibm-plex-mono-latin-500.woff2`,
  `assets/xray-og/ibm-plex-mono-latin-500-normal.woff`.
- **Outfit** — Copyright 2021 The Outfit Project Authors
  (<https://github.com/Outfitio/Outfit-Fonts>). Files:
  `public/fonts/outfit-latin-var.woff2`,
  `assets/xray-og/outfit-latin-400-normal.woff`,
  `assets/xray-og/outfit-latin-500-normal.woff`,
  `assets/xray-og/outfit-latin-600-normal.woff`,
  `assets/xray-og/outfit-latin-700-normal.woff`.

## Dependencies (not vendored)

- JavaScript dependencies are installed from npm, not copied into this
  repository. `package.json` lists the direct dependencies and
  `package-lock.json` records each installed package, including a `license`
  field for all but one entry (`text-encoding-utf-8`, which has no license
  field in the lockfile; no license is asserted for it here). Each package
  remains under the license recorded there and in the package itself —
  mostly MIT, with Apache-2.0, ISC, MPL-2.0, BSD, and a few others. The
  lockfile, not this summary, is the record to check, since it changes with
  updates.
- Rust dependencies of `programs/quantum-vault/` are likewise fetched, not
  vendored (`Cargo.toml` / `Cargo.lock`), and remain under their own
  licenses. They are not enumerated here.

## Data fetched at runtime

Lists and data fetched at runtime (for example the scam-site blocklist
described in the privacy policy) are not repository contents and remain their
providers' material under their own terms.
