# Solomon Pass Tier 1 — devnet soulbound mint spike

Status: **spike, devnet only, gated off production.** Nothing in the app imports
`src/lib/vela/solomon-pass-devnet-spike.ts`. No mainnet mint, no sale, no UI,
no fee wiring, no env change. This answers the Phase 2 PR3 question: which
standard carries the Tier 1 earned badge, what does one badge cost, and what
must be true before mainnet is even discussed.

## What was built

- `src/lib/vela/solomon-pass-devnet-spike.ts` — hand-encoded instructions (the
  `spl-lite.ts` pattern, no new dependency), account parsers, fail-closed
  badge-read verdict, daily cap/budget breaker, devnet-only gate.
- `src/lib/vela/solomon-pass-devnet-spike.test.ts` — 7 tests: gate refusals,
  exact instruction bytes/order, mint + asset parsers, badge verdict, breaker.
- `scripts/solomon-pass-devnet-spike.ts` — manual devnet run. Ephemeral
  keypairs in process memory only; secrets are never printed, written, or
  committed. Prints one JSON report (public keys, signatures, lamport costs).

Run it (needs a funded devnet payer — see Unproven):

```
SOLOMON_PASS_DEVNET_SPIKE=1 node --experimental-strip-types \
  --import ./scripts/ts-alias.mjs scripts/solomon-pass-devnet-spike.ts
```

The gate pins the exact public devnet RPC (`https://api.devnet.solana.com`),
requires `SOLOMON_PASS_DEVNET_SPIKE=1`, and refuses `NODE_ENV=production`.
Any other RPC URL — mainnet included — throws before a key is generated.

## The two standards

### A. Token-2022 NonTransferable

One transaction: create mint account (170 bytes), `InitializeNonTransferableMint`
(discriminator 32) **before** `InitializeMint2` (0 decimals, freeze authority
null), holder + recipient ATAs, mint exactly 1, revoke mint authority last.
Supply is permanently 1 and the transfer instruction always fails at the
protocol level — no authority exists that could undo it. Strongest soulbound.

Weaknesses: it renders as a token account, not a collectible. Name/image need
the MetadataPointer + TokenMetadata extensions (extra rent, **not** in this
spike, unmeasured). The holder can burn/close their own token account and
reclaim the ATA rent, so the badge mint must be excluded from Incinerator
burn/close lists and "badge gone if you burn it" copy is required. A shared
single mint for all holders would halve cost but keeps a hot mint authority
alive forever — rejected for Tier 1; per-badge mint with revoked authority is
the safe shape.

### B. Metaplex Core PermanentFreezeDelegate, authority None

Create a collection once (the badge-read anchor), then per badge:
`CreateV1` with plugin `PermanentFreezeDelegate { frozen: true }` and
authority `Some(None)`. No key can ever thaw it, so it can never transfer or
burn — soulbound by plugin, and the rent cannot be cashed out by the holder.
It renders as a real collectible with name/uri in a verified collection, and
badge read is "asset owner == wallet AND update authority == Solomon Pass
collection". Same path serves Tier 2/3 later.

Weaknesses: soulbound rests on the Core program's plugin enforcement, not the
token protocol; permanent plugins can only be added at creation, so a mistake
is permanent; metadata JSON hosting (name/image/attributes) is still owed.

### Recommendation

**Metaplex Core, conditional on the funded devnet proof below.** Display,
collection badge-read, no burn cash-out, and one path for all tiers outweigh
Token-2022's protocol purity for a badge product — provided transfer-fail and
badge-read pass on devnet exactly as scripted. Token-2022 stays the fallback
if Core proof fails. Joe picks; this spike does not decide.

## Cost (measured quotes, not receipts)

Live devnet rent quotes measured 2026-12-25 via
`getMinimumBalanceForRentExemption`: 170-byte account = **767,350 lamports**
(0.000767 SOL). Devnet RPC health was `ok`.

| Per badge                      | Rent                                                            | Notes                                                                         |
| ------------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Token-2022 (per-badge mint)    | mint 767,350 + holder ATA ~767,350 ≈ **0.00155 SOL** + tx fee   | recipient ATA in the spike is test-only; metadata extension extra, unmeasured |
| Metaplex Core asset            | one asset account (~200–400 bytes ≈ 0.0009–0.0014 SOL) + tx fee | collection creation is one-time, amortized                                    |
| Planning number until receipts | **0.0035 SOL/badge** (`MINT_BUDGET_DEFAULTS`)                   | deliberately above quotes; replace with measured payer delta                  |

1,000 earners ≈ 1.6–3.5 SOL of Joe-paid acquisition spend. Earn fees do not
cover mint cost. Season budget + breaker below are mandatory, not optional.

## Authorities, runbook, kill switch

- **Minting key** (Core collection update authority / Token-2022 payer) is a
  money key: it can print badges. Devnet key is ephemeral and separate.
  Mainnet discussion requires: dedicated key never in repo/chat/env files
  shared with other secrets, named owner, rotation procedure (new collection
  or new mint authority + badge-read accepts both during migration), and a
  compromise procedure (kill switch first, then rotate; already-minted
  soulbound badges cannot be recalled — say so in copy).
- **Revoke**: Token-2022 mint authority is revoked inside the mint tx itself.
  Core plugin authority is `None` from birth. No permanent transfer/burn
  delegate is ever added. Freeze authority (Token-2022) is null from birth.
- **Kill switch**: `evaluateMintBudget({ killSwitch: true, ... })` refuses
  every mint. Production wiring must read it before any mint attempt and
  fail closed if the flag store is unreadable.
- **Daily cap + breaker** (design defaults, Joe sets final numbers):
  50 mints/day hard cap, 0.25 SOL/day lamport breaker, checked before minting
  with the planning estimate; bad/missing numbers refuse. Reset 00:00 UTC.
  Tripping the breaker pauses minting, never blocks reclaim/swap.
- **Lost wallet = badge lost** (soulbound) unless Joe picks a reissue policy;
  copy must say so before mainnet. Reissue, if ever, needs earn-proof replay
  protection so one earn cannot mint twice.

## Badge read

Fail-closed verdict (`badgeState`): holder only when owner match, anchor
match (collection for Core, mint+supply+revoked authority for Token-2022),
and soulbound evidence are all proved. Any missing fact (RPC failure,
unparsed account) is `unknown` — never a fake badge, never a fake "none".
Production read needs cached RPC with a cost ceiling (Phase 2 PR4).

## Unproven — read this before quoting the spike

- **No devnet mint has happened yet.** The public devnet RPC faucet is closed
  (`410 Gone: The RPC faucet is closed on this cluster`, measured 2026-12-25),
  so the script stops at `stage:"faucet"` after printing live rent quotes and
  exits 2. It does not fabricate a transaction. Next step: fund an ephemeral
  devnet payer via https://faucet.solana.com (Joe tap) or an approved devnet
  faucet wallet, then rerun — the script then mints both badges, measures
  payer-delta cost, reads both back, and simulates both transfers (must fail).
- Transfer-fail, badge read on real accounts, Core plugin byte layout against
  the live program, and per-mint receipt cost are therefore **unproven**;
  instruction encodings are unit-tested against documented discriminators
  (Token-2022 32; Core CreateV1 0, CreateCollectionV1 1, TransferV1 14,
  plugin type 5, authority None 0) but not yet chain-proved.
- Metadata JSON hosting, wallet rendering of either badge, Incinerator
  exclusion, earn-proof wiring, allowance ledger, and any mainnet step are
  separate lanes. Devnet ≠ mainnet ≠ live ≠ phone-proved.
