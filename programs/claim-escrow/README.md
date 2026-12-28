# SolPortal claim-link PDA escrow (devnet prototype)

> **Draft only. Do not merge. Do not deploy. No keypair exists for this program id.**
> Unaudited. Devnet USDC only. The claim UI is not wired to this crate.

A native `solana-program` 2.3 escrow for one claim link: the depositor locks Circle **devnet USDC** in a PDA vault, a bearer of a 32-byte secret can take it before expiry, and the depositor can take it back before or after expiry. There is no crank and no auto-return.

The program id is the off-curve hash of `solportal-claim-escrow-devnet-prototype-v1:0`:

`ENTzscxdLvB7wTbvA6euDYgN7iqhvRKyxebY9dzuQCuX`

No keypair was generated. `plan()` returns `NotPrototype` (custom 28) unless the runtime program id is that address, so a copied `.so` loaded somewhere else cannot move tokens. Rent on a real deploy would still be real SOL, which is why this id cannot be deployed from this repo.

## What was proven

Host tests only (`cargo test --manifest-path programs/claim-escrow/Cargo.toml`):

- The planner returns one complete op list or an error. It never mutates accounts.
- `apply` walks that same list and restores the whole bank if any step fails.
- Open, claim, and reclaim are all-or-nothing. A failed plan moves nothing.
- The TypeScript spec matches the Rust secret hash, rent numbers, and PDA bytes (`src/lib/vela/claim-escrow-spec.test.ts`).

`execute` (the CPI walker in `src/execute.rs`) type-checks and is **not** run. Solana instruction rollback is assumed only if those CPI bytes are correct. They have not been executed against the token or ATA programs.

## Design

| Piece | Where |
| --- | --- |
| Program | `programs/claim-escrow` (plain solana-program, no Anchor) |
| Pure client (PDAs, hash, ix bytes, rent) | `src/lib/vela/claim-escrow-spec.ts` |
| Devnet cluster + genesis gate, builders | `src/lib/vela/claim-escrow.ts` |
| Submit | `submitClaimEscrow` always throws |

Seeds (program id above):

- State: `["sp-claim", "v1", depositor, claim_id]` — 228 bytes, closed on settle.
- Marker: `["sp-claim-gen", "v1", depositor, claim_id]` — 16 bytes, **never closed**.
- Vault: canonical ATA of the state PDA for devnet USDC and the classic token program.

`claim_id` is single-use because the marker stays. A second open of the same id returns `AlreadyUsed` even after the state account has been closed. A different claim id is a different pair of PDAs.

Secret: 32 bytes. On-chain stores `sha256("SOLPORTAL_CLAIM_ESCROW_V1" || secret)`. The open instruction carries the hash, not the secret. Claim carries the secret. Any signer who presents it and their own devnet-USDC ATA can take the vault. That includes a mempool front-run. **Unmitigated, on purpose.** The first bearer wins; the second sees a closed state.

### Instructions

Open (tag 0, 81 bytes): `claim_id[32] || secret_hash[32] || amount u64 || expiry i64`.

Accounts, in order: depositor (signer), rent payer (signer), depositor ATA, mint, state, marker, vault, token program, ATA program, system program, clock, rent.

Claim (tag 1, 33 bytes): `secret[32]`. Reclaim (tag 2, 1 byte).

Settle accounts: actor (signer), state, marker (**readonly**), vault, destination ATA, mint, rent payer (**writable, not a required signer**), token program, clock.

Ops, in order:

- Open: top up marker, state, and ATA (only the ones short of rent) → init marker → init state → init ATA if it does not already exist → transfer `amount`.
- Settle: transfer the **full vault balance** → close vault → close state. Marker lamports stay locked.

No partial transfer. The destination ATA is not created. The claimant (or the depositor, on reclaim) must already have a classic devnet-USDC ATA.

### Expiry

Clock sysvar, unix seconds. Open accepts `now + 60s` through `now + 30 days`, inclusive. Claim fails when `now >= expiry` (`Expired`) and does not reveal whether the secret was right. Reclaim is depositor-signed and works on both sides of expiry. Nobody else can reclaim. There is no keeper.

### Rent payer

The stored `rent_payer` funds the marker, the state, and a new vault ATA. On settle, state and ATA lamports (including any extra lamports that were already on a prefunded system account) return **only** to that pubkey. They never go to the claimant. The rent payer does not sign claim or reclaim; the account must still be writable so the close can pay it. If the depositor is also the rent payer, one balance is debited twice in the metas and the net loss after reclaim is the marker rent only.

Host-test figures for the default rent sysvar (`lamports_per_byte_year = 3480`, threshold `2.0`), truncated like `Rent::minimum_balance` — `(128 + len) * rate * threshold` as `u64`, not rounded:

| Account | Data | Rent |
| --- | ---: | ---: |
| State | 228 | 2,477,760 |
| Marker | 16 | 1,002,240 (locked forever) |
| Token ATA | 165 | 2,039,280 |

Live code reads the rent sysvar. These numbers are the cross-lock with the TypeScript client, not a promise about a future rent change.

### USDC checks

The only mint is Circle devnet USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`, 6 decimals, owned by the classic token program `Tokenkeg…`. Mainnet USDC `EPjFWdd5…` is rejected (`MintMismatch`). Token-2022 is rejected (`TokenProgram`). A freeze authority is allowed, because Circle's devnet mint has one. A frozen token account is rejected (`Frozen`).

Vault checks: mint, owner is the state PDA, no delegate, no close authority, not native, initialized. User ATAs (source and destination) must be the canonical classic ATA of that user. Delegate and close authority on a user ATA are the user's problem. A destination whose balance would overflow `u64` is rejected and nothing moves.

Donations that land in the vault are swept: the transfer amount is the vault's balance, and it must be at least `state.amount` and above zero. A short vault returns `Amount` and is not closed.

### Stale PDAs

On open:

- Marker owned by the program and intact → `AlreadyUsed`.
- Marker not empty-and-system-owned otherwise → `StalePda`.
- State owned by the program, or not an empty system account → `StalePda`.
- Vault with leftover tokens, the wrong owner, a delegate, a close authority, native SOL, or a prefunded empty system account → `StaleAta`. The prefunded ATA is refused because ATA-program behavior on a prefunded account is unproven.
- An existing canonical empty ATA is reused and the payer is not charged for it again.
- A system account at the state or marker address with **empty data** may be prefunded. Extra lamports are not treated as USDC. They return to the rent payer on close.

On settle, a closed or non-program state is `StalePda`. Corrupt discriminator, version, status, or reserved bytes are `Status`.

## Fixture (Rust and TypeScript)

Depositor `0x11`×32, claim id `0x44`×32, secret `0x11`×32 hashes to `2174117ec1e98d8d0c3feb5248468e18de03016df47ba4af30838a99c193218d`.

| Account | Bump | Address |
| --- | ---: | --- |
| State | 255 | `6cUXm1UwJngwK9hgBuHKqCxaMsHkHPWGCqFjmTeVn4NN` |
| Marker | 255 | `4EyDusnvjTj2CTW7bWaQAAApH6zXPfdx6L6Ridx9sCJp` |
| Vault | 254 | `24L7mn4kx9Fs7npHdZLB56ZXue8ng5XFXeHHedngWStk` |
| Depositor ATA |  | `2DtzhzMgtEa8wjJuBSVLrHt51y4yFQ91Ke1deN7wvLdo` |
| Claimant `0x33`×32 ATA |  | `44rJbWJAR64UBMCxq84dJgjRrwrGRUUkL2G5zjiNmZkv` |

## Security notes

- Bearer secret. Possession is authorization. A searcher who sees the claim transaction can take the USDC. There is no commit-reveal and no claimant binding.
- The marker's rent is burned for the life of the program id. Closing it would let the claim id be reused.
- Rent cannot be redirected to the claimant. The destination of the close is the payer stored at open.
- The program will not create the recipient ATA, so a claim cannot be aimed at a fresh address inside this instruction.
- Alias of depositor and rent payer is supported and tested. The claimant's SOL balance does not change.
- `NotPrototype` refuses any other program id. Devnet USDC refuses the mainnet mint. Neither check makes a mistaken deploy safe for SOL rent, which is why there is no deploy script and no keypair.
- Clock and rent are read from the sysvar accounts the instruction passes in, checked by address and owner.
- Expiry is checked before the secret compare on claim.
- This does not custody mainnet funds, does not replace the existing off-chain claim links, and is not an audit.

## Unproven

- [ ] BPF / SBF build (`cargo build-sbf` was not run).
- [ ] `execute` against the real SPL Token and ATA programs (LiteSVM or a local validator).
- [ ] Devnet deploy. Do not add one. The id is not deployable.
- [ ] Live clock and rent sysvar bytes versus an RPC (the parser is tested on the documented layout only).
- [ ] Link transport, referral, and any fee.
- [ ] UI. Do not import this from `claim-links-page`.
- [ ] Independent audit.
- [ ] Token-2022.
- [ ] A keeper / auto-return. There isn't one.
- [ ] Concurrent scheduler races.
- [ ] Circle freezing the mint or the vault between `plan` and the token CPI.
- [ ] `execute`'s alias borrows on a real Solana runtime (two metas, one account).
- [ ] ATA-program behavior when the vault address is a prefunded system account (refused instead of guessed).

## Run

```
npm run claim-escrow:test
```

That is `cargo test` for this crate, then the two TypeScript files. `npm test` also picks up the TypeScript files. Neither command deploys.
