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

**Jetton-wallet identity — closed for USDT (2026-12-12, audit B-M2).**
The USDT wallet is derived locally from pinned constants in
`src/lib/vela/ton-usdt-wallet.ts`: Tether's library-reference wallet code cell
(hash `89468f02c78e570802e39979c8516fc38df07ea76a48357e0536f2ba7b3ee37b`) and
initial data `status:uint4=0, balance:Coins=0, owner, master`. Proven
2026-12-12, not copied on faith: TON docs publish that code cell but a different
data layout that matches no live wallet; the layout above matched the pinned
master's own `get_wallet_address` for six public owners (four deployed, two
undeployed — vectors pinned in `ton-jetton.test.ts`), a deployed wallet's
on-chain code cell (same hash) and data cell (exactly this layout), and an
independent indexer naming the same wallet. Enforcement is in three places: the
server read derives locally and fails closed unless Toncenter's
`get_wallet_address` names that exact address (so a Tether code change stops
reads instead of using a stale derivation); the in-app signer re-derives on the
device and refuses any other contract; TON Connect policy does the same and
refuses a supplied wallet that disagrees. A registry entry without a pinned
local derivation is refused by the reader — adding an asset means proving its
code/layout this way first. Remaining trust: Toncenter still supplies the
balance, account state and confirmation reads (no proof-bearing RPC), so a lying
RPC can misstate a balance or withhold service, but it can no longer substitute
another jetton contract for signing. Caps and recipient checks are unchanged.
