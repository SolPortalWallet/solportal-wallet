# Telegram language inventory

Checked against `main` at `8eb8da1` (2026-12-14). Russian is cataloged but
disabled (`TELEGRAM_RUSSIAN_ENABLED = false`) and no screen consumes the
catalog yet, so production still renders English everywhere.

## Method and boundary

The catalog in `src/lib/telegram/language-catalog.ts` was extracted string by
string from the Telegram roots below: visible copy, aria labels, placeholders,
toasts, empty/loading/error states and dynamic templates. Dynamic values
(names, addresses, hosts, tickers, amounts, prices, percentages, counts and
version) are placeholders and must pass through unchanged. Dates currently use
the device locale; wiring must pass the chosen language explicitly.

Cataloged roots:

- Navigation: Telegram Home/Market/More tabs, Solana swap title and Back
  (`app.tsx`, `more-ui.tsx`). Web-only Swap/Explore tabs are not Telegram copy.
- Home: `ton-home.tsx`, reachable `balance-card.tsx` labels,
  `ton-jettons-section.tsx`, TON banners (`lib/telegram/banners.ts`,
  `explore-banners.tsx`), `ton-connect-apps.tsx`, and root Copy actions from
  `address-actions.tsx`.
- Market: TON tab, Home Market section, secondary Solana Market list and the
  coin/GRAM sheets in `telegram-market.tsx`, status copy in
  `lib/telegram/market.ts`, Paste/clipboard errors (`address-actions.tsx`,
  `lib/vela/clipboard-address.ts`) and sparkline aria labels. The chart and
  protected trade panel inside a sheet remain untranslated, so Market must not
  be described as fully Russian until those are done.
- More root: Telegram branch of `MoreRoot` in `more-view.tsx`, its profile
  card, TON tools, Solana entry, Help including the Report a problem row,
  Settings & security rows, card-skin names and footer. The opened About and
  Report overlays are subpages, below.

This is a complete root catalog under that boundary, not a claim that every
reachable Telegram string is translated. Everything below still needs its own
screen pass before Russian can be enabled.

## Still untranslated: shell and setup

- Telegram onboarding/setup and first-run copy: `onboarding.tsx`.
- Inline unlock, password, Face ID/passkey and forgot-password copy:
  `mainnet-ui.tsx`, `mainnet-recover.tsx`, `mainnet-recover-text.ts`,
  `telegram-faceid.tsx`, `lib/telegram/use-biometric.ts`, `password-meter.tsx`.
- Shared overlay chrome, update bar and generic sheets: `ui.tsx`,
  `update-bar.tsx`, `sheets.tsx` (Telegram allows only Card style from the
  shared sheets, plus overlays mounted by their own screens).
- Wallet switcher/add/create/import flows: `mainnet-wallet-switcher.tsx`,
  `mainnet-page.tsx`, `phrase-quiz.tsx`, `backup.tsx`, `backup-reminder.tsx`.
- Card style sheet: `sheets.tsx`; root skin names are cataloged as proper names.

## Still untranslated: TON opened surfaces

- Send (protected): `ton-send-screen.tsx`, including recipient Paste/Copy from
  `address-actions.tsx`, contacts, amount, fee, 75 GRAM / 50 USDT caps,
  review, refusals and success.
- Receive: `mainnet-receive.tsx`, including v4R2 note/details and Copy.
- Trade (protected): `ton-trade-panel.tsx`, `ton-coin-trade.tsx`,
  `ton-gram-actions.tsx`, `amount-keypad.tsx`; quick amounts, quote, fees,
  25 GRAM cap per trade and per-coin sell caps, minimum received, slippage,
  confirmations and errors in `lib/telegram/market.ts` helpers.
- GRAM staking: `ton-gram-staking.tsx`.
- Coin chart: `ton-coin-chart.tsx`, `ton-sparkline.tsx` beyond root sparkline
  aria labels; ranges, candle/line, axis and errors.
- Cross-chain: `xchain-panel-ui.tsx`, `xchain-panel-format.ts`,
  `mainnet-sol-to-gram.tsx`, `mainnet-sol-to-gram-text.ts`,
  `mainnet-ton-to-sol.tsx`, including recipient/sender Paste and Copy.
- TON X-ray: `routes/ton-xray.tsx`, `ton-xray-view.tsx`.
- Jetton Check: `routes/jetton-check.tsx`, `jetton-check-view.tsx`.
- TON Collectibles/Gifts: `routes/ton-nfts.tsx`, `ton-nfts-view.tsx`. This is
  a read-only wallet gift inventory and one-gift check; it has no buy, bid,
  sell, transfer, send or receive action.
- TON contacts: `ton-contacts.tsx`.
- TON Connect host, approval/refusal prompts and demo: `ton-connect-host.tsx`,
  `routes/ton-connect-demo.tsx`, `ton-connect-demo-view.tsx`. Connected-apps
  root rows are cataloged; signing copy is protected and is not.
- Partner coin-link gate states: `ton-coin-link-gate.tsx`.
- Balance graph code, if ever remounted: `ton-balance-graph.tsx` (dormant on
  current Home).

## Still untranslated: More and Solana subpages

Telegram More routes are only root, assets, solana-market, mainnet,
incinerator, stake, security, support and ton-contacts
(`lib/telegram/mode.ts`). Web-only More pages are out of scope.

- About overlay inside `more-view.tsx`; Report a problem overlay in
  `report-problem.tsx`; Support page and `support-chat.tsx`.
- Tools for Solana: `telegram-assets.tsx`.
- Solana wallet/mainnet pages: `mainnet-page.tsx`, `mainnet-home.tsx`,
  `mainnet-more.tsx`, `mainnet-wallet-text.ts`, `mainnet-receive.tsx`,
  `mainnet-success.tsx`, `mainnet-reveal.tsx`, `quantum-vault-card.tsx`.
- Solana swap and confirmation (protected): `swap-view.tsx`,
  `mainnet-swap-confirm.tsx`, `token-picker.tsx`, `asset-sheet.tsx`.
- Incinerator: `mainnet-incinerator.tsx`, `incinerator-card.tsx`,
  `burn-page.tsx`, `external-incinerator-view.tsx` where reachable.
- Stake: `stake-view.tsx`.
- Activity and collectibles reached from the Solana wallet: `activity-view.tsx`,
  `home.tsx`.
- Watch address form: `watch-address.tsx`, `watch-star.tsx`.
- Public tools opened from Telegram: Wallet X-ray (`routes/xray.tsx`,
  `xray-view.tsx`, `xray-shared.ts`, `xray-stat-sheet.tsx`,
  `xray-owner-actions.tsx`, share-card copy), Token Check
  (`routes/token-check.tsx`, `token-check-view.tsx`, `token-check-ui.tsx`,
  `token-check-visuals.tsx`, `token-check-link.tsx`), Survival Radar
  (`routes/survival-radar.tsx`, `survival-radar-view.tsx`), Wrapped
  (`routes/wrapped.tsx`, `wrapped-view.tsx`, `wrapped-card.ts`) and Burn
  (`routes/burn.tsx`).
- Claim/partner routes if opened in Telegram: `routes/claim.tsx`,
  `claim-view.tsx`, `claim-links-page.tsx`, `routes/partner.tsx`,
  `routes/partner_.link.tsx`, `partner-view.tsx`, `partner-link-view.tsx`.
- Recovery & security detail, drainer protection, reveal/export and erase
  copy: `mainnet-more.tsx`, `mainnet-recover.tsx`, `mainnet-reveal.tsx`,
  `backup.tsx`. Protected; separate review required.
- Terms and Privacy are external English pages.

## Wiring rules

1. Wire one complete screen at a time; no mixed-language screen.
2. Keep English default and Russian disabled until every reachable surface,
   including protected copy, is complete and screen-tested.
3. Treat addresses, tickers, fees, caps, prices, percentages, amounts and
   version as opaque values. Never reformat money through translation.
4. Shared components (`BalanceCard`, `PageBar`, banner carousel,
   `address-actions.tsx`, sparklines) also serve the web; language must be
   Telegram-gated unless web localization is separately approved.
5. Pass the chosen language to date formatting.
6. Detection is Telegram `language_code` only: no IP, location, network
   lookup, analytics or tracking. Manual choice is local-only.

## Unproven

- No screen consumes the catalog; no iPhone/Android Telegram render, clipping
  or language behavior has been tested.
- Russian has not had a second native-editor pass.
- Signer, caps, fees, recovery, approvals, TON Connect and trading behavior
  were not changed.
