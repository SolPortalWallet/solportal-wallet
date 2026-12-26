// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
//! CPI executor.
//!
//! UNPROVEN. Host tests run `apply` (the same `ops()` list) and never call this file.
//! A failed Solana instruction rolls back, so a CPI error cannot leave a partial claim,
//! but only if these instruction bytes match the token and ATA programs. They have not
//! been executed against those programs. Do not deploy this.

use solana_program::{
    account_info::AccountInfo,
    entrypoint::ProgramResult,
    instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed},
    program_error::ProgramError,
    pubkey::Pubkey,
    system_instruction,
};

use crate::error::EscrowError;
use crate::ids;
use crate::layout::{pack_marker, pack_state, SEED_MARKER, SEED_STATE, SEED_VERSION, MARKER_LEN, STATE_LEN, USDC_DECIMALS};
use crate::plan::{self, AccountRead, Op, Planned};

struct Owned {
    key: [u8; 32],
    owner: [u8; 32],
    lamports: u64,
    data: Vec<u8>,
    is_signer: bool,
    is_writable: bool,
}

impl AccountRead for Owned {
    fn key(&self) -> &[u8; 32] {
        &self.key
    }
    fn owner(&self) -> &[u8; 32] {
        &self.owner
    }
    fn lamports(&self) -> u64 {
        self.lamports
    }
    fn data(&self) -> &[u8] {
        &self.data
    }
    fn is_signer(&self) -> bool {
        self.is_signer
    }
    fn is_writable(&self) -> bool {
        self.is_writable
    }
}

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], ix: &[u8]) -> ProgramResult {
    let owned = snapshot(accounts)?;
    let refs: Vec<&dyn AccountRead> = owned.iter().map(|row| row as &dyn AccountRead).collect();
    let planned = plan::plan(&program_id.to_bytes(), ix, &refs)?;
    execute(accounts, &planned)
}

fn snapshot(accounts: &[AccountInfo]) -> Result<Vec<Owned>, ProgramError> {
    let mut out = Vec::with_capacity(accounts.len());
    for account in accounts {
        out.push(Owned {
            key: account.key.to_bytes(),
            owner: account.owner.to_bytes(),
            lamports: account.lamports(),
            data: account.try_borrow_data()?.to_vec(),
            is_signer: account.is_signer,
            is_writable: account.is_writable,
        });
    }
    Ok(out)
}

fn execute(accounts: &[AccountInfo], planned: &Planned) -> ProgramResult {
    for op in plan::ops(planned).into_iter().flatten() {
        match (planned, op) {
            (Planned::Open(_plan), Op::TopUp { from, to, min_lamports }) => {
                let dest = find(accounts, &to)?;
                let have = dest.lamports();
                if have < min_lamports {
                    let delta = min_lamports.checked_sub(have).ok_or(ProgramError::ArithmeticOverflow)?;
                    let source = find(accounts, &from)?;
                    invoke(&system_instruction::transfer(source.key, dest.key, delta), accounts)?;
                }
            }
            (Planned::Open(plan), Op::InitMarker) => {
                let bump = [plan.auth.marker_bump];
                let seeds: [&[u8]; 5] = [SEED_MARKER, SEED_VERSION, &plan.auth.depositor, &plan.auth.claim_id, &bump];
                init_owned(accounts, &plan.auth.marker, MARKER_LEN, &pack_marker(plan.auth.marker_bump), &seeds)?;
            }
            (Planned::Open(plan), Op::InitState) => {
                let bump = [plan.auth.state_bump];
                let seeds: [&[u8]; 5] = [SEED_STATE, SEED_VERSION, &plan.auth.depositor, &plan.auth.claim_id, &bump];
                init_owned(accounts, &plan.auth.state, STATE_LEN, &pack_state(&plan.state), &seeds)?;
            }
            (Planned::Open(plan), Op::InitAta) => create_vault_ata(accounts, &plan.payer, &plan.auth.vault, &plan.auth.state)?,
            (Planned::Open(plan), Op::Transfer { amount }) => {
                token_transfer(accounts, &plan.source, &plan.auth.vault, &plan.auth.depositor, amount, None)?;
            }
            (Planned::Settle(plan), Op::Transfer { amount }) => {
                let bump = [plan.auth.state_bump];
                let seeds: [&[u8]; 5] = [SEED_STATE, SEED_VERSION, &plan.auth.depositor, &plan.auth.claim_id, &bump];
                token_transfer(accounts, &plan.vault, &plan.dest, &plan.auth.state, amount, Some(&seeds))?;
            }
            (Planned::Settle(plan), Op::CloseVault) => {
                let bump = [plan.auth.state_bump];
                let seeds: [&[u8]; 5] = [SEED_STATE, SEED_VERSION, &plan.auth.depositor, &plan.auth.claim_id, &bump];
                close_token(accounts, &plan.vault, &plan.rent_payer, &plan.auth.state, &seeds)?;
            }
            (Planned::Settle(plan), Op::CloseState) => close_owned(accounts, &plan.auth.state, &plan.rent_payer)?,
            _ => return Err(EscrowError::BadInstruction.into()),
        }
    }
    Ok(())
}

fn init_owned(accounts: &[AccountInfo], address: &[u8; 32], space: usize, bytes: &[u8], seeds: &[&[u8]; 5]) -> ProgramResult {
    if bytes.len() != space {
        return Err(ProgramError::InvalidAccountData);
    }
    let account = find(accounts, address)?;
    let key = Pubkey::new_from_array(*address);
    invoke_signed(&system_instruction::allocate(&key, space as u64), accounts, &[seeds])?;
    invoke_signed(&system_instruction::assign(&key, &crate::ID), accounts, &[seeds])?;
    let mut data = account.try_borrow_mut_data()?;
    if data.len() != space {
        return Err(ProgramError::InvalidAccountData);
    }
    data.copy_from_slice(bytes);
    Ok(())
}

fn create_vault_ata(accounts: &[AccountInfo], payer: &[u8; 32], ata: &[u8; 32], owner: &[u8; 32]) -> ProgramResult {
    let ix = Instruction {
        program_id: Pubkey::new_from_array(ids::ATA_PROGRAM),
        accounts: vec![
            AccountMeta::new(Pubkey::new_from_array(*payer), true),
            AccountMeta::new(Pubkey::new_from_array(*ata), false),
            AccountMeta::new_readonly(Pubkey::new_from_array(*owner), false),
            AccountMeta::new_readonly(Pubkey::new_from_array(ids::DEVNET_USDC), false),
            AccountMeta::new_readonly(Pubkey::new_from_array(ids::SYSTEM_PROGRAM), false),
            AccountMeta::new_readonly(Pubkey::new_from_array(ids::TOKEN_PROGRAM), false),
        ],
        data: vec![0],
    };
    invoke(&ix, accounts)
}

fn token_transfer(
    accounts: &[AccountInfo],
    source: &[u8; 32],
    dest: &[u8; 32],
    authority: &[u8; 32],
    amount: u64,
    seeds: Option<&[&[u8]; 5]>,
) -> ProgramResult {
    let mut data = vec![0u8; 10];
    data[0] = 12;
    data[1..9].copy_from_slice(&amount.to_le_bytes());
    data[9] = USDC_DECIMALS;
    let ix = Instruction {
        program_id: Pubkey::new_from_array(ids::TOKEN_PROGRAM),
        accounts: vec![
            AccountMeta::new(Pubkey::new_from_array(*source), false),
            AccountMeta::new_readonly(Pubkey::new_from_array(ids::DEVNET_USDC), false),
            AccountMeta::new(Pubkey::new_from_array(*dest), false),
            AccountMeta::new_readonly(Pubkey::new_from_array(*authority), true),
        ],
        data,
    };
    match seeds {
        Some(seeds) => invoke_signed(&ix, accounts, &[seeds]),
        None => invoke(&ix, accounts),
    }
}

fn close_token(accounts: &[AccountInfo], account: &[u8; 32], dest: &[u8; 32], owner: &[u8; 32], seeds: &[&[u8]; 5]) -> ProgramResult {
    let ix = Instruction {
        program_id: Pubkey::new_from_array(ids::TOKEN_PROGRAM),
        accounts: vec![
            AccountMeta::new(Pubkey::new_from_array(*account), false),
            AccountMeta::new(Pubkey::new_from_array(*dest), false),
            AccountMeta::new_readonly(Pubkey::new_from_array(*owner), true),
        ],
        data: vec![9],
    };
    invoke_signed(&ix, accounts, &[seeds])
}

fn close_owned(accounts: &[AccountInfo], address: &[u8; 32], dest_key: &[u8; 32]) -> ProgramResult {
    if address == dest_key {
        return Err(ProgramError::InvalidAccountData);
    }
    let account = find(accounts, address)?;
    let dest = find(accounts, dest_key)?;
    let from_lamports = account.lamports();
    let to_lamports = dest.lamports();
    {
        let mut dest_lamports = dest.try_borrow_mut_lamports()?;
        **dest_lamports = to_lamports.checked_add(from_lamports).ok_or(ProgramError::ArithmeticOverflow)?;
    }
    {
        let mut source_lamports = account.try_borrow_mut_lamports()?;
        **source_lamports = 0;
    }
    account.assign(&Pubkey::new_from_array(ids::SYSTEM_PROGRAM));
    account.realloc(0, true)?;
    Ok(())
}

fn find<'a, 'info>(accounts: &'a [AccountInfo<'info>], key: &[u8; 32]) -> Result<&'a AccountInfo<'info>, ProgramError> {
    accounts.iter().find(|account| account.key.to_bytes() == *key).ok_or(ProgramError::NotEnoughAccountKeys)
}
