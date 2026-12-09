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
- **Generation marker:** PDA `["qvault-gen", sha256(falcon_pubkey_897_bytes)]` (24 bytes, never closed). Counts how many
  times the vault has been opened. Created (rent paid by the opener) on the first Open.
- **Account (1088 bytes):** `QVAULTv2` discriminator, version, bump, withdraw nonce (u64), generation (u64), pubkey hash,
  and the 1024-byte *prepared* Falcon pubkey (so withdrawals only carry the signature).
- **Instructions**
  - `0 Open` + 897-byte Falcon pubkey. Accounts: payer, vault, generation marker, system program. Bumps the
    generation (creating the marker the first time) and creates the vault at nonce 0 (works even if someone pre-funded either PDA).
  - Deposit is a plain System transfer to the vault address. The app sends Open + deposit in one transaction (fits 1232 bytes; a test checks it).
  - `1 Withdraw` + lamports + expiry slot + Falcon signature (≤ 666 bytes). Keeps the vault rent-exempt.
  - `2 Close` + lamports + expiry slot + Falcon signature. `lamports` must equal the vault's whole balance, or be
    `u64::MAX` (`CLOSE_ALL`, an explicit signed "sweep everything"). Sends everything out and wipes the vault; the generation marker stays.
- **Signed message (149 bytes):** `"SOLPORTAL_QVAULT_V2" ‖ cluster(1 = devnet) ‖ action ‖ program id ‖ vault ‖ recipient ‖ lamports ‖ nonce ‖ generation ‖ expiry_slot`.
  The nonce goes up by one on every withdrawal, so a signature can't be replayed, redirected or resized.
  The generation changes on every Open, so after Close + reopen (nonce back to 0) no earlier signature verifies (audit H5).
  The program refuses a message once the slot is past `expiry_slot`, or when `expiry_slot` is more than 1,500 slots
  (~10 min) ahead; the app signs for ~150 slots (~1 min).
  Whoever pays the fee can't change where the SOL goes.
- **Key derivation:** `HKDF-SHA256(ikm = 32-byte ed25519 seed, salt = "SolPortal/quantum-vault/v1", info = "falcon-512 keygen seed | devnet", 48 bytes)` → `falcon512.keygen(seed)`.
  It uses the wallet *seed*, not the ed25519 scalar. A quantum attack on ed25519 recovers the scalar, but the seed sits behind SHA-512.

## Tested here

- `cargo test --release` (host): the program's verifier accepts a signature made by the TypeScript client
  (`tests/fixtures/ts-client.json`, from `npm run qvault:fixture`) and rejects it for a changed nonce,
  amount, recipient, action, generation, expiry or a flipped byte. So the client and the program agree on keys, PDA, message bytes and signature format.
  It also drives the program's own checks (`authorize`, `next_generation`, `close_amount`) through Open → Withdraw → Close → reopen
  with TS-signed fixtures: old-generation withdraw/close rejected after reopen, expired and too-far expiries rejected,
  close amount mismatch rejected, normal withdraw/close and explicit `CLOSE_ALL` pass.
- `tests/svm-sim.test.ts` (LiteSVM, needs the SBF build): the same H5 scenarios end to end on the real program.
- `npm test` (TS): derivation is deterministic, a golden vector pins it, devnet gate, tx sizes, flag, wording.

## Not done yet (TODO)

- [ ] **SBF build** (`cargo build-sbf`) was not run: the build sandbox had no Solana platform tools. Host tests only.
- [ ] **On-chain integration test** (`tests/svm-sim.test.ts`, LiteSVM) of Open → deposit → Withdraw → Close → reopen, including CU usage: written, needs the SBF build to run.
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
