#!/usr/bin/env bash
# Deploys the post-quantum vault program to DEVNET ONLY. Not run by CI or by any app script.
# Needs Joe's explicit go-ahead before it is ever run (see programs/quantum-vault/README.md).
#
#   CONFIRM_DEVNET_DEPLOY=yes ./programs/quantum-vault/scripts/deploy-devnet.sh [path/to/program-keypair.json]
#
# Requirements: Solana CLI (Agave) with cargo-build-sbf, a funded devnet deployer keypair
# (solana config get -> Keypair Path). The program keypair is created if missing and must NEVER be committed.
set -euo pipefail

DEVNET_URL="https://api.devnet.solana.com"
DEVNET_GENESIS="EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
PROGRAM_KEYPAIR="${1:-$HERE/target/deploy/solportal_quantum_vault-keypair.json}"

if [[ "${CONFIRM_DEVNET_DEPLOY:-}" != "yes" ]]; then
  echo "Refusing: set CONFIRM_DEVNET_DEPLOY=yes (devnet deploys need the owner's approval)." >&2
  exit 1
fi

# Hard devnet gate: ask the RPC for its genesis hash instead of trusting a URL or config.
GENESIS="$(solana genesis-hash --url "$DEVNET_URL")"
if [[ "$GENESIS" != "$DEVNET_GENESIS" ]]; then
  echo "Refusing: $DEVNET_URL reports genesis $GENESIS, not devnet." >&2
  exit 1
fi

cd "$HERE"
cargo build-sbf
solana program deploy --url "$DEVNET_URL" --program-id "$PROGRAM_KEYPAIR" target/deploy/solportal_quantum_vault.so

PROGRAM_ID="$(solana address -k "$PROGRAM_KEYPAIR")"
echo
echo "Deployed to devnet: $PROGRAM_ID"
echo "Set VITE_QUANTUM_VAULT_PROGRAM_ID=$PROGRAM_ID (Preview env only) and VITE_QUANTUM_VAULT_DEVNET=true to show the card."
echo
echo "Upgrade authority is still the deployer. To renounce it for good (irreversible: no fixes after this):"
echo "  solana program set-upgrade-authority $PROGRAM_ID --final --url $DEVNET_URL"
