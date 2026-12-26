# Solomon Pass Bronze — soulbound standard decision + devnet proof

Status: DEVNET PROVED 2026-12-25. No mainnet mint, no sale, no deploy, no
env change. Bronze only; Gold/Diamond are coming soon. Draft PR #483 is
FAIL / do not merge (kept as evidence); this lane replaces it.

## Decision: Token-2022 NonTransferable

One standard for Bronze: a Token-2022 mint with the NonTransferable
extension (extension type 9), 0 decimals, freeze authority null, no
permanent delegate, mint authority revoked after the single mint
(per-badge mint topology as proved; see topology note below).

### Conflict resolution (builder vs security)

- Security preferred Token-2022: soulbound is enforced by the token
  program itself. There is no authority, delegate, or plugin state that
  any key can flip to make the badge transferable.
- Builder preferred Metaplex Core PermanentFreezeDelegate (authority
  None): real collectible display, verified-collection badge read, and a
  frozen asset cannot be burned for rent cash-out.
- Resolution: protocol strength wins for a free earned badge whose whole
  value is "cannot move/sell". Core's freeze is plugin state inside one
  program's account model — authority None makes it permanent in
  practice, but the guarantee rests on that program's plugin logic.
  Token-2022's guarantee is the token program rejecting the transfer
  instruction itself, proved on devnet below. Core's display advantage
  is real but addressable later with Token-2022 MetadataPointer +
  TokenMetadata (extra rent, unmeasured — next spike, not assumed).
  Core's no-burn advantage is handled by excluding the badge mint from
  Incinerator burn/close lists and by the allowance design (below).

## Devnet proof (2026-12-25, real devnet accounts, fake SOL only)

Funding: public devnet RPC faucet is closed (`requestAirdrop` = 410 Gone
at 1 / 0.5 / 0.1 / 0.05 SOL, measured). Payer funded 0.1 devnet SOL via
the agent faucet listed in Solana's official cookbook (0tx.io/drip).
Ephemeral keys in memory only; no mainnet keys or funds touched.

- Payer `3bUSCUUMZF5K28CiX5K4DnZNWNeYh6wNeqA41eQNeAyQ`
- Holder `GANNFNF59QczSMRi3mMBDvBm38A6ee3QRYHBXZmLHguS`, funded with
  10,000,000 lamports first (tx
  `3T1YM3v4LsFRpHTNQh8ghyG8HEEL4Q9YawR3svvDJQFeef52pBTszH3PVgmu36ECsW5eC1s48zXEzKvwzMokrXYm`)
  so the holder is a genuine funded fee payer + signer for the transfer
  proof. This is the fix for PR #483, whose simulation used an unfunded
  holder and could have "failed" for lack of fee money.
- Mint `5vd3nQLrDRk1GbLhtDvopQchoucv4HC5fn46bBEMr878`, mint tx
  `3A6VpRT3Vxd4NCZuRrsYSJ7vjpXkg7rcZVqW7hPp9ELAzKMn8WzGiMwW7rJsDaK7YWtxBCHnkPxcKbt7dcB9d47R`
  slot 537125981, fee 10,000 lamports, err null.
- Badge read: mint account owner Token-2022 program, 170 bytes,
  767,350 lamports; parsed supply 1, decimals 0, mintAuthority null,
  freezeAuthority null, extensions [nonTransferable] (independent
  jsonParsed re-read agrees). Holder ATA
  `BTN4oF5rqrT4DnJBFcakN8Bp74AYq3fwMySahBrqgdmY` balance 1, extensions
  immutableOwner + nonTransferableAccount; recipient ATA balance 0.
- Transfer must fail: simulation (sigVerify, funded holder fee payer)
  err `InstructionError [0, Custom 37]`, log "Transfer is disabled for
  this mint". Then actually sent: tx
  `2hKSxM3MXja26cPNsYJo7ShGt8hisS2bRqVkS7bYQQx5ffjTyqdZy9fK9HmhMDxijoBtKsmpjfFs6SewLt3nj7dp`
  landed FAILED on devnet, slot 537125994, fee 5,000, same Custom 37 and
  log. Holder still 1, recipient still 0 after the attempt.

## Measured cost

Payer delta for the proof mint tx: 2,332,650 lamports =
mint rent 767,350 + holder ATA 777,650 + recipient ATA 777,650
(proof only) + fee 10,000.

Production shape (no recipient ATA): **1,555,000 lamports ≈ 0.00155 SOL
per Bronze badge**, Joe-paid. 1,000 earners ≈ 1.55 SOL. Earn fees do not
cover mint cost; this is acquisition spend under a daily cap + lamport
breaker + kill switch (`MINT_BUDGET_DEFAULTS`: 50/day, 0.25 SOL/day,
planning estimate 0.0035 SOL/badge until mainnet receipts exist).

## Topology note (Joe decision before mainnet)

Proved shape is one mint per badge: supply 1, authority revoked, no hot
mint key survives the mint, allowance can key by mint address as locked.
Downside: badge read needs the registry of badge mints, and per-mint
metadata (name/image) would cost extra rent per badge.

Alternative: one shared Bronze mint for everyone (supply grows, mint
authority = server key, metadata once, per-badge cost drops to ATA +
fee ≈ 0.00079 SOL, badge read = ATA balance). Downside: a hot mint key
that can print badges if compromised, and allowance keying changes from
mint address to wallet+season. Not proved in this spike; do not assume.

## Authorities / runbook (design, not live)

- Payer/minting key is a money key: separate from every other SolPortal
  key, never in repo/chat, funded only to the daily breaker amount.
  Compromise = attacker can spend the float and mint badges to wallets
  they control; they cannot move existing badges (NonTransferable) or
  mint on a revoked per-badge mint. Response: kill switch, drain float,
  rotate key, re-issue policy is Joe's call.
- Holder can burn/close their own token account and reclaim ATA rent
  (~0.00078 SOL) — badge gone, allowance must not double-pay. Exclude
  badge mints from Incinerator lists; allowance ledger stays keyed and
  fail-closed (normal fee if unsure, never block reclaim).
- Lost wallet = badge lost (soulbound). Copy must say so before mainnet
  unless Joe picks a reissue policy.

## Unproven

Mainnet anything; metadata/display in wallets; shared-mint topology;
earn→mint queue end to end; badge read wired into Home; allowance
reserve/commit/release against a real badge; independent security
review. Devnet ≠ mainnet ≠ live ≠ phone-proved.

Reproduce with `scripts/solomon-pass-bronze-devnet.ts` (devnet opt-in required).
