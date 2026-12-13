> **Superseded.** #215 shipped Telegram-only TON/USDT trading and liquid-jettons work added NOT/DOGS and then FISH/UTYA/DUREV/Mittens/Yoda (id-keyed table in `mainnet-core.ts`, evidence in `docs/ton-jetton-registry.md`). This file is the historical quotes-only record; its caps and status below are stale.

# DeDust GRAM ↔ USDT — quotes only

Status: **quotes only — swapping not enabled.** No signer change, no swap
message built, no broadcast, no wallet address accepted, no UI entry yet
(deliberately unrouted in the Telegram screens to avoid colliding with the
parallel jetton/TON Connect work; the API response itself carries
`quotesOnly: true`, `swappingEnabled: false`, and the exact display message).

## What exists

`POST /api/dedust-quote` with `{ direction: "TON_TO_USDT" | "USDT_TO_TON",
amountUnits: "<integer elementary units>", slippageBps?: 0..100 }`
(default 50 = 0.5%, max 100 = 1%). Single-hop, given-in only. Display caps
reuse the beta caps: ≤75 GRAM in, ≤50 USDT in.

Identity is pinned and derived, never API- or symbol-chosen:

- Factory `EQBfBWT7X2BHg9tXAxzhz2aKiNTU1tpt5NsiK0uSDW_YAJ67` (DeDust official
  docs, re-verified 2026-12-11), USDT = the existing pinned Tether master.
- `get_pool_address(0 /* volatile */, native, usdt)` and `get_vault_address`
  derive pool and vaults on-chain; `get_assets` must be exactly native +
  pinned USDT, `is_stable` must be 0, pool and input vault must be active.
- Fresh `get_reserves` + `estimate_swap_out` per quote; output asset must be
  the expected one, reserves positive, input ≤1% of the input reserve,
  fee < input, output < output reserve, integer slippage limit
  `floor(out × (10000−bps)/10000)` > 0, quote expires after 30 s.
- Sequential Toncenter calls, no retries, 429 stops the quote. Derived
  identity is memory-cached 5 minutes (deterministic; anonymous Toncenter is
  ~1 rps). No new env, no tracking, no logging of requests.

Stacks were verified against the official DeDust hub reference and a bounded
live read-only capture on 2026-12-11 (fixtures in the test file), not guessed.

## Not proven / blockers before any signing PR

1. `get_start_at` is documented but the deployed pool exits 11 for it, so
   readiness/start-time semantics are unresolved for signing.
2. Gas constants for native/jetton vault swaps are not verified; whether
   attached gas counts inside the 75 GRAM cap is undecided (recommendation in
   research: trade + attached gas ≤75).
3. No swap payload byte fixtures, no emulation parser/checks, no refund /
   delayed / unknown-outcome confirmation model, no testnet or tiny mainnet
   proof. A signing PR needs all of those plus Joe's separate go and funds.
4. Toncenter is trusted transport for get-methods (same residual as the USDT
   balance read). Quotes are display data, not a guarantee of execution price.
5. Instaswap USDT → SOL stays blocked: no confirmed TON jetton deposit spec
   (master, destination semantics, memo/forward amount, refund, expiry).
   Nothing here quotes or executes it.
6. STON.fi comparison not included; its dynamic-router guidance needs a
   reviewed router allowlist first.

## Phone checklist (when a UI entry lands)

- [ ] Quote 1 GRAM and 10 USDT in Telegram; amounts, fee, minimum, caps and
      "Quotes only — swapping not enabled" all visible, no Swap button.
- [ ] Over-cap (76 GRAM / 51 USDT) and >1% slippage refused in plain words.
- [ ] Airplane-mode / slow network: unavailable message, never a stale quote
      presented as fresh; quote visibly expires after 30 s.
- [ ] No wallet prompt, password, or confirmation sheet appears for a quote.
