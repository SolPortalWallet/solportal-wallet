# TON jetton registry — review checklist

The registry is `src/lib/vela/ton-jetton-registry.ts`. Identity is the pinned
master contract, never a symbol. It is vendored in code and never fetched at
runtime; an indexer, market feed or token list can suggest a candidate but can
never add one. Currently: **USDT only** (pinned before this checklist existed,
with Tether/TON-docs provenance in `ton-jetton.ts`; its ton-assets commit and
on-chain check date are recorded as unknown rather than backfilled).

Everything not in the registry is "Other tokens — unverified": view-only, raw
units, full master address, no price, no USD total, no Send/Swap. There is no
generic or arbitrary jetton sending, and adding a registry entry does not by
itself enable sending.

## Pin gate — all required before an entry lands

- [ ] Project-official site/docs page naming the master address (record the source).
- [ ] Same address in `tonkeeper/ton-assets` at a named commit (record the commit).
      That list is maintainer-reviewed identity evidence, not a safety audit.
- [ ] Toncenter: master is active; `get_jetton_data` and metadata decimals match
      the entry; `get_wallet_address(owner)` works; a sample wallet's
      `get_wallet_data` names that owner and this master (record the date).
- [ ] Ordinary TEP-74 transfer needs no `custom_payload` or stateInit.
- [ ] Human review: admin/mintable, code hash if available, copycat symbols,
      liquidity, transfer tax / vesting / custom wallet logic.
- [ ] Exclude bridged/wrapped stables, LP tokens, points, mintless and
      custom-payload jettons. TEP-74 interface compliance does not prove
      standard wallet behaviour.

## Before an entry becomes sendable (separate PR)

- [ ] Hardcoded elementary-unit cap per transaction (and per TON Connect request
      sum), chosen conservatively (roughly ≤ US$50 at review date), dated, and
      never auto-raised by a price. No price oracle in the signer.
- [ ] Signer enforces its own cap and reconstructs the TEP-74 cell itself;
      one jetton asset per TON Connect request initially, native 75 TON cap and
      bounded gas unchanged, response destination = self, custom payload none.
- [ ] Confirmation needs outer landing plus balance drop; unknown is never resent.
- [ ] Periodic re-review: if price rises the unit cap can exceed its review-date
      value, and admin/mint changes can change the asset under the same address.

Beta caps stay 75 TON / 50 USDT until Joe changes them. Toncenter is trusted
transport for get-methods and the indexer; do not claim a second-RPC cross-check
until one is built and tested.
