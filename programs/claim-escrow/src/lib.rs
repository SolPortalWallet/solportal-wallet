// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
//! Devnet-only claim-link escrow prototype.
//!
//! The program id is off-curve. No keypair exists, so this binary cannot be deployed.
//! If the loader ever invokes it under a different address, every instruction returns
//! `NotPrototype`. The only mint that plans is Circle devnet USDC.

solana_program::declare_id!("ENTzscxdLvB7wTbvA6euDYgN7iqhvRKyxebY9dzuQCuX");

pub mod apply;
pub mod error;
pub mod execute;
pub mod ids;
pub mod layout;
pub mod plan;

use solana_program::account_info::AccountInfo;
use solana_program::entrypoint;
use solana_program::entrypoint::ProgramResult;
use solana_program::pubkey::Pubkey;

entrypoint!(process_instruction);

pub fn process_instruction(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    execute::process(program_id, accounts, data)
}

#[cfg(test)]
mod tests;
