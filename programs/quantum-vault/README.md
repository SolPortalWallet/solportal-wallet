# SolPortal post-quantum vault (devnet beta)

> **Experimental, unaudited, devnet only.** Do not deploy to mainnet. Do not put real SOL in it.

A small Solana program that holds SOL in a vault account which only a **Falcon-512** signature can
open. The app's Devnet wallet derives the Falcon key from its own seed, so there is nothing new to back up.

## How it works

| Piece | Where |
| --- | --- |
| Falcon-512 verification on-chain | [`solana-falcon512`](https://github.com/blueshift-gg/solana-falcon512) 0.2.1 by Blueshift (MIT, unaudited, ~175k CU) |
| Program (this folder) | `src/lib.rs`, plain `solana-program` 2.x, no Anchor |
| Client: key derivation, signing, instructions | `src/lib/vela/quantum-vault-core.ts` (uses `@noble/post-quantum` 0.7.1, pinned) |
| Client: devnet calls + devnet gate | `src/lib/vela/quantum-vault.ts` |
| UI | `src/components/vela/quantum-vault-card.tsx` on More > Security, behind `VITE_QUANTUM_VAULT_DEVNET=true` |

- **Vault address:** PDA `["qvault", sha256(falcon_pubkey_897_bytes)]`. One vault per Falcon key.
- **Account (1080 bytes):** `QVAULTv1` discriminator, version, bump, withdraw nonce (u64), pubkey hash,
  and the 1024-byte *prepared* Falcon pubkey (so withdrawals only carry the signature).
- **Instructions**
  - `0 Open` + 897-byte Falcon pubkey. Creates the vault (works even if someone pre-funded the PDA).
  - Deposit is a plain System transfer to the vault address. The app sends Open + deposit in one transaction (fits 1232 bytes; a test checks it).
  - `1 Withdraw` + lamports + Falcon signature (≤ 666 bytes). Keeps the vault rent-exempt.
  - `2 Close` + Falcon signature. Sends everything out and wipes the account.
- **Signed message:** `"SOLPORTAL_QVAULT_V1" ‖ cluster(1 = devnet) ‖ action ‖ program id ‖ vault ‖ recipient ‖ lamports ‖ nonce`.
  The nonce goes up by one on every withdrawal, so a signature can't be replayed, redirected or resized.
  Whoever pays the fee can't change where the SOL goes.
- **Key derivation:** `HKDF-SHA256(ikm = 32-byte ed25519 seed, salt = "SolPortal/quantum-vault/v1", info = "falcon-512 keygen seed | devnet", 48 bytes)` → `falcon512.keygen(seed)`.
  It uses the wallet *seed*, not the ed25519 scalar. A quantum attack on ed25519 recovers the scalar, but the seed sits behind SHA-512.

## Tested here

- `cargo test --release` (host): the program's verifier accepts a signature made by the TypeScript client
  (`tests/fixtures/ts-client.json`, from `npm run qvault:fixture`) and rejects it for a changed nonce,
  amount, recipient, action or a flipped byte. So the client and the program agree on keys, PDA, message bytes and signature format.
- `npm test` (TS): derivation is deterministic, a golden vector pins it, devnet gate, tx sizes, flag, wording.

## Not done yet (TODO)

- [ ] **SBF build** (`cargo build-sbf`) was not run: the build sandbox had no Solana platform tools. Host tests only.
- [ ] **On-chain integration test** (Mollusk / LiteSVM) of Open → deposit → Withdraw → Close, including CU usage.
- [ ] **Devnet deploy** (`scripts/deploy-devnet.sh`): prepared, **not run**. Needs the owner's yes.
- [ ] Close button in the UI (the instruction exists; the card has Move and Withdraw only).
- [ ] Independent security audit before any mainnet discussion.

## Upgrade authority (renounceable)

The program is deployed as a normal upgradeable program so devnet bugs can be fixed. The deploy
script prints the exact command to make it immutable for good:

```
solana program set-upgrade-authority <PROGRAM_ID> --final --url https://api.devnet.solana.com
```

This is irreversible. After it, nobody (including SolPortal) can patch the program, so only do it
after an audit, and only once the code is final.

## Known risks

- **Unaudited stack:** this program, `solana-falcon512` and `@noble/post-quantum` Falcon are all unaudited.
- **Falcon key generation is implementation-specific.** The same seed can produce a different key in another
  library or version. `@noble/post-quantum` is pinned to an exact version and a golden-vector test fails CI
  if derivation changes. The client also refuses to sign if the derived key doesn't match the vault.
  A future library change needs a migration (withdraw with the old key, reopen with the new one).
- **Falcon here is Round 3 Falcon**, not final FN-DSA (FIPS 206), which may be incompatible.
- **Fees are still paid with an ed25519 key.** The SOL in the vault needs the Falcon signature, but the
  transaction fee payer is a normal key.
- **Shared seed.** Anyone who has the Devnet wallet's key also has the vault key. That is the point (no new backup), and also a limit.
