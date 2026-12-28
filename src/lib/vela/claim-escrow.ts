// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Devnet gate and instruction builders for the claim-escrow prototype.
 *
 * UNAUDITED. NOT DEPLOYABLE. Nothing in the app imports this yet.
 * `submitClaimEscrow` always throws. There is no RPC send path.
 *
 * Genesis hashes match `quantum-vault-core.ts`. They are duplicated here so this
 * module does not pull the Falcon client or web3.js into the node test run.
 */
import {
  buildClaimInstruction,
  buildOpenInstruction,
  buildReclaimInstruction,
  type ClaimInstruction,
} from "./claim-escrow-spec.ts";

export {
  ATA_RENT_LAMPORTS,
  CLAIM_IX_LEN,
  DEVNET_USDC_MINT,
  EscrowErrorCode,
  MAINNET_USDC_MINT,
  MARKER_RENT_LAMPORTS,
  OPEN_IX_LEN,
  PROGRAM_ID_B58,
  RECLAIM_IX_LEN,
  STATE_RENT_LAMPORTS,
  assertDevnetUsdcMint,
  buildClaimData,
  buildClaimInstruction,
  buildOpenData,
  buildOpenInstruction,
  buildReclaimData,
  buildReclaimInstruction,
  claimExpired,
  claimSecretHash,
  deriveClaimEscrow,
  minimumBalance,
  openExpiryAllowed,
} from "./claim-escrow-spec.ts";

/** Devnet genesis. Same string as quantum-vault-core.ts. */
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
/** Mainnet-beta genesis. Refused. */
export const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dzF2bD";

export class ClaimEscrowNetworkError extends Error {
  constructor(what: string) {
    super(`Claim escrow is devnet only. Refused: ${what}`);
    this.name = "ClaimEscrowNetworkError";
  }
}

/** Cluster name and RPC genesis must both be devnet. Mainnet, testnet, and typos refuse. */
export function assertClaimEscrowDevnet(cluster: string, genesisHash: string): void {
  if (cluster !== "devnet") throw new ClaimEscrowNetworkError(`cluster "${cluster}"`);
  if (genesisHash !== DEVNET_GENESIS_HASH) {
    throw new ClaimEscrowNetworkError(genesisHash === MAINNET_GENESIS_HASH ? "mainnet-beta RPC" : `unknown RPC genesis ${genesisHash}`);
  }
}

export function openClaimEscrowIx(input: Parameters<typeof buildOpenInstruction>[0]): ClaimInstruction {
  return buildOpenInstruction(input);
}

export function claimEscrowIx(input: Parameters<typeof buildClaimInstruction>[0]): ClaimInstruction {
  return buildClaimInstruction(input);
}

export function reclaimEscrowIx(input: Parameters<typeof buildReclaimInstruction>[0]): ClaimInstruction {
  return buildReclaimInstruction(input);
}

/**
 * Always throws. The program id is an off-curve placeholder with no keypair, and
 * `execute` has not been run against the SPL token or ATA programs.
 * The devnet gate still runs first, so a mainnet caller fails closed before this message.
 */
export function submitClaimEscrow(cluster: string, genesisHash: string): never {
  assertClaimEscrowDevnet(cluster, genesisHash);
  throw new Error(
    "Claim escrow prototype is not deployable. Nothing was submitted. The program id has no keypair and the CPI executor is unproven.",
  );
}
