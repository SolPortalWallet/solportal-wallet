# TON jetton registry — review checklist

The registry is `src/lib/vela/ton-jetton-registry.ts`. Identity is the pinned
master contract, never a symbol. It is vendored in code and never fetched at
runtime; an indexer, market feed or token list can suggest a candidate but can
never add one. Currently: **USDT** (pinned before this checklist existed,
with Tether/TON-docs provenance in `ton-jetton.ts`), plus **NOT, DOGS,
FISH, UTYA, DUREV, Mittens and Yoda** (2026-12-13, below) as read-only
registry entries that are tradable only through the id-keyed table in
`mainnet-core.ts`. The last five name their ton-assets commit; USDT/NOT/DOGS
do not, and that is not backfilled.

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
      one jetton asset per TON Connect request initially, native 75 GRAM cap and
      bounded gas unchanged, response destination = self, custom payload none.
- [ ] Confirmation needs outer landing plus balance drop; unknown is never resent.
- [ ] Periodic re-review: if price rises the unit cap can exceed its review-date
      value, and admin/mint changes can change the asset under the same address.

Beta caps stay 75 GRAM / 50 USDT until Joe changes them. Toncenter is trusted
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

## NOT and DOGS — tradable, not sendable (2026-12-13)

Evidence, all read-only and paced, no funds (research 2026-12-13 04:34–04:38
UTC, independently re-verified 04:40 UTC before building):

- Masters `EQAvlWFDxGF2lXm67y4yzC17wYKD9A0guwPkMs1gOsM__NOT` and
  `EQCvxJy4eG8hyHBFsZ7eePxrRsUQSFE_jpptRAYBmcG_DOGS`: TonAPI whitelist,
  on-chain content on the projects' own domains, 9 decimals. **Gap:** no
  project page naming the contract and no ton-assets commit were found, so
  the pin gate above is NOT fully met — identity is triangulated. Joe
  approved building with that stated; caps must not rise on this evidence.
- Pool and jetton vault factory-derived on-chain twice through the pinned
  DeDust factory (volatile, assets exactly native + master, vault
  `is_ready`, 0.25% fee). Reserves at review: NOT 8,802.2757 GRAM /
  28,971,861.0545 NOT; DOGS 10,228.2487 GRAM / 383,818,861.4273 DOGS. Thin
  pools (roughly $14k/$16k TVL then); the UI says thin/volatile, never safe.
  DeDust's REST API reserves were materially stale and are never used.
- One shared library-reference wallet code cell (hash
  `8d28ea421b77e805fea52acf335296499f03aec8e9fd21ddb5f2564aa65c48de`, from
  each master's `get_jetton_data`), layout `status:uint4=0, balance:Coins=0,
  owner, master`, four `get_wallet_address` vectors each in
  `ton-liquid-jettons.test.ts`. The library code's behaviour (transfer tax,
  blacklist, upgrade) was **not audited**; `get_jetton_data` reads
  mintable=true with no admin address — do not call either unmintable.
- Caps: buy 25 GRAM; sell 80,000 NOT / 900,000 DOGS fixed units (about
  24.3 / 24.0 GRAM at 2026-12-13 spot), signer-enforced, plus the quote's
  1%-of-reserve, 1% fee and 200 bps impact guards. Per-trade only; no oracle.
- Payloads byte-identical to `@dedust/sdk` 0.8.7 (harness first reproduced
  the #215 USDT fixture). **No mainnet-fork sandbox exists in this repo and
  none was run**; gas sufficiency, first-buy wallet deployment and the full
  jetton-wallet-to-payout trace per asset remain unproven until a fork or a
  tiny mainnet test Joe separately approves. Sampled instead: both pools
  send `0xad4eb6f5` to the same pinned native vault, and NOT's query id
  traced unchanged into it; confirmation keeps unknown, never settled, on
  anything less than the payout-plus-drop proof.
- Trading is not sending: no plain send, no TON Connect path, Jetton Check
  exemptions stay USDT-only, the balance graph stays TON+USDT. PX was dormant on DeDust then (see STON.fi update below), DUST (second layout, admin present, venue's own token) and LABR
  stay view-only.

## FISH, UTYA, DUREV, Mittens, Yoda — tradable, not sendable (2026-12-13)

Research 2026-12-13 UTC, read-only, paced Toncenter, no funds and no
project contacted. Strict current-code answer was **zero** drop-in coins:
every serious candidate failed the NOT/DOGS status4 layout on all four
wallet vectors. These five landed only with the explicit fail-closed
`standard-code-ref` variant (`balance:Coins=0, owner, master,
^wallet_code`), layout chosen by the pinned table alone, unknown layouts
throwing. Nothing here is safe or audited; a pin is an identity.

Method per coin: `master.get_jetton_data`, pinned-factory
`get_pool_address(0,native,jetton)` and both `get_vault_address` calls,
`pool.get_assets` (exactly native + master), `is_stable=0`, jetton vault
`is_ready`, exact `get_reserves`, `estimate_swap_out(native, 1 GRAM)`
(0.25% fee every time), active master/pool/vaults, and
`master.get_wallet_address` for pool, jetton vault and two synthetic
owners — all 20 vectors plus their differing status4 addresses are pinned
in `ton-liquid-jettons.test.ts`. Identity checked against
tonkeeper/ton-assets commit `d630895c30a2d2adcfcc389bc6945b72ccac9c15`.
DeDust REST was discovery only (materially stale). TonAPI and
GeckoTerminal 429s were hard stops, not retried.

| coin | master | pool | jetton vault | exact review reserves | 24h pool vol. (DexScreener) | sell cap |
|---|---|---|---|---|---:|---|
| FISH | `EQATcUc69sGSCCMSadsVUKdGwM1BMKS-HKCWGPk60xZGgwsK` | `EQBhi3261F0w9I3wqLv3AMuGGB6U-G7666rPMnDALHfUb767` | `EQA7_udkPzrx4FwrrEwlZ9jk5OrQBMJZO1MOGxHJxJGsIaLZ` | 62667.018505924 GRAM / 22066621434142.282553306 (2026-12-13T06:59:54.196Z) | $3664.46 | 8,000,000,000 = `8000000000000000000` units |
| UTYA | `EQBaCgUwOoc6gHCNln_oJzb0mVs79YG7wYoavh-o1ItaneLA` | `EQAfBh_H7aVslVbzQNrx6js37dQZz10uAp8uikQwFbd3aUvM` | `EQCnCOnsb2G_I_2Wsmsi1XnGDVH7Y12XjpIdCnT7WSlqNj3u` | 25415.755419572 GRAM / 1114606.099068575 (2026-12-13T07:00:21.405Z) | $6420.14 | 1,000 = `1000000000000` units |
| DUREV | `EQB02DJ0cdUD4iQDRbBv4aYG3htePHBRK1tGeRtCnatescK0` | `EQCCsJOGdUdSGq0ambJFgSptdHfDPkaQlKlLIKTqtazhhcps` | `EQB_0ZmfV8bFhm_J_2tcNvdTuOCGT2i_t4FrTArZhXyxizoW` | 39250.755716281 GRAM / 11312956.611401419 (2026-12-13T07:00:48.613Z) | $947.2 | 7,000 = `7000000000000` units |
| Mittens | `EQBwy-wJ-wCqh0mfJHoWjmulJ0oIRKEJJt75ULyrJNPcnn5z` | `EQACB70wbAjxLIersc1YwNMsoB4Conx2Yb50bC4LXuWqrHt3` | `EQBUeOcBJgpm4sbtvaVt6-030UlgloHRuM27Qnbrn6dVpzgg` | 8037.186763876 GRAM / 70179419.095680239 (2026-12-13T07:02:37.435Z) | $599.5 | 200,000 = `200000000000000` units |
| Yoda | `EQC7vuKEYLdC72YhUWt3AUVA-Oi66Q1DxTHXH7r6pXaV50j7` | `EQBjBklMBO8hh8cFSeyVNB0GEimYOO9IZ6WDLXjuL45Dsbxu` | `EQCTRA6xPsdt447xfLgJEs12SQ7KOlb9oZ4R1pH0R-4qx6SN` | 16818.250462313 GRAM / 31824760.130747078 (2026-12-13T07:03:04.914Z) | $239.76 | 45,000 = `45000000000000` units |

- Caps: buy 25 GRAM; sell caps above are fixed units, each at most the
  buy cap at review spot (FISH about 22.72 GRAM, UTYA 22.80, DUREV
  24.29, Mittens 22.90, Yoda 23.78), signer-enforced, plus the quote's
  1%-of-reserve, 1% fee and 200 bps impact guards. All five are
  `thin: true` and the panel warns. **Mittens' 8,037 GRAM reserve is
  slightly below NOT's 8,802 GRAM review reserve**, said plainly; its
  24h pool volume was above DOGS' in the same snapshot. FISH's cap is
  8e18 units (below 2^64, inside the 20-digit quote bound) while its
  pool jetton reserve exceeds 2^64 — BigInt everywhere, boundary tests
  included, estimates at or over 2^64 refused as before.
- Wallet code: FISH/UTYA/Mittens share the beb068 cell (hash
  `beb0683ebeb8927fe9fc8ec0a18bc7dd17899689825a121eab46c5a3a860d0ce`,
  819-byte BoC); DUREV/Yoda share the different a760 cell
  (`a760d629d5343e76d045017d9dc216fc8a307a8377815feb2b0a5c490e733486`,
  836 bytes). One shared constant each in code. Identical initial data
  does not prove identical transfer behaviour; neither cell was audited
  for transfer tax, blacklist, pause or upgrade.
- **All five read `mintable=true` with the zero address as admin**
  (`EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c`, not `addr_none`).
  Never describe that as "no admin", unmintable or safe; Jetton Check
  words it exactly that way and still scores it.
- Identity, with gaps: UTYA's official site prints the exact master;
  FISH/UTYA/DUREV/Yoda are TonAPI-whitelisted; FISH's project Telegram
  feed names the exact master (site text did not); DUREV's site warns
  against an old DUREV token but extracted text did not expose the full
  master, and it is a parody brand; **Mittens has no TonAPI whitelist
  proof** (429 hard stop) and no strong official contract page;
  **Yoda has no independently verified official contract page and the
  Baby Yoda name/art is a trademark/IP and store-review caution** — a
  product risk recorded here, never marketing copy. Duck/cat branding
  is not Telegram endorsement. The pin gate above is therefore NOT
  fully met for every coin; Joe approved building with that stated, and
  caps must not rise on this evidence.
- Payloads byte-identical to `@dedust/sdk` 0.8.7 per coin (harness first
  reproduced the #215 USDT fixture). Trading is not sending: no plain
  send, no TON Connect path, Jetton Check exemptions stay USDT-only,
  balance graph stays TON+USDT. Holdings ride the same jetton-wallets
  read and automatic transfer history stays USDT/NOT/DOGS only, so eight
  pins add no automatic Toncenter read.

### Rejected / held in the same pass (not tradable, do not force)

- **DYOR** — best product identity (own page names the master) but
  6,717 GRAM, below the NOT/DOGS bar, and 15 decimals need their own
  parser/UI tests. Borderline, not accepted.
- **SQD** — 13,508 GRAM but no DexScreener pair returned and sparse
  activity. Held.
- **MEM / ANON / OPEN** — deep but dormant (70,803 / 60,056 / 70,875
  GRAM on $4.67 / $8.32 / $0.40 of 24h volume). Stale-price risk.
- **MTONGA** — active/deep, but none of five tested layouts matched and
  a 3,523-byte nonstandard wallet code. Do not guess a layout.
- **VIRUS / GOMINING** — live-looking admins (GOMINING also 18 decimals,
  no pair). **CATI / HMSTR / MAJOR / REDO / tsTON / stTON / STON / EVAA /
  BLUM / STORM** (DeDust assessment; MAJOR/STORM/PX later added on STON.fi, below) — pinned DeDust native pools from dust to about 1,898
  GRAM (BLUM 0/0), several with live-looking admins or liquid-staking
  assets; activity elsewhere is a different route.
- **PAWS** — discovered TON pool is dust (9,995,017 nanoGRAM / 1 unit),
  many copycats. **SCALE/DUST** — same master/rebrand, live-looking
  admin, venue token, prior view-only decision. **LABR** is Labrador
  (dust pool, live-looking admin); **LAB is separate and has no verified
  TON master or pinned pool** — never equate them, never code LAB from
  current evidence.

### Residuals

Wallet-code behaviour unaudited; mintable=true with zero-address admin
needs contract-semantics review; no fork or mainnet swap test, so
first-buy wallet deployment, gas sufficiency and refund net per asset
are unproven; holder concentration and LP ownership/locks not fully
proven; reserves/prices/volume are dated snapshots and caps drift in
value; Toncenter is trusted transport (a consistently lying reserves +
estimate pair still passes the quote sanity bounds, as before); the
market feed may miss a pinned coin, which shows blank price/graph,
never an invented one. A tiny mainnet test needs Joe's separate go and
funds.

## MAJOR, STORM, PX — STON.fi venue change (2026-12-13)

Deliberate venue change, not a DeDust reversal: pinned STON.fi v2.2 plain
constant-product GRAM pools verified on-chain 2026-12-13 (constant_product,
unlocked, exact router/router wallets, MAJOR/PX lp70+protocol30 bps, STORM
20+10), 9 decimals, mintable=true, admin addr_none. Wallet code is the
NOT/DOGS library cell byte-for-byte; status4 matched router + two undeployed
get_wallet_address vectors. Sell caps 1,100 MAJOR / 9,700 STORM / 3,300 PX
(dated 2026-12-13) plus 25 GRAM buy cap and live reserve/impact guards.
SolPortal 0.5% output referral accrues in STON.fi Vaults. A pin is identity,
not safe or audited; bytecode tax/freeze/upgrade/alternate mint unknown.
No mainnet fill yet.

## VOLYA — STON.fi v2.1 noprovision (2026-12-15)

Official volya.world master, exact CP pool/router/wallets, lp20+protocol10,
mintable=false, admin addr_none, custom coins-owner-master-bit0 wallet.
Live buy/sell/referral vectors and SDK inheritance proved cells, but router
is unpublished 2.1 noprovision, LP/pool creation disabled, SDK recommends
v2.1 only for withdrawals. Fresh code hashes/version/LP per quote, 25 GRAM
buy and estimated-sell caps, 1,200,000 VOLYA sell cap, thin warnings, no
Top-gainer headline. Custom wallet unaudited; no SolPortal fill yet.
