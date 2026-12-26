// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
//! In-memory interpreter for `ops()`. This is what the host tests execute.
//! A failing step restores the bank. It is not the BPF executor (see execute.rs).

use std::collections::BTreeMap;

use crate::error::EscrowError;
use crate::ids;
use crate::layout::{pack_empty_token, pack_marker, pack_state, set_token_amount, unpack_token};
use crate::plan::{ops, Op, OpenPlan, Planned, SettlePlan};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Account {
    pub owner: [u8; 32],
    pub lamports: u64,
    pub data: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Bank {
    pub accounts: BTreeMap<[u8; 32], Account>,
}

impl Bank {
    pub fn get(&self, key: &[u8; 32]) -> Option<&Account> {
        self.accounts.get(key)
    }

    pub fn lamports(&self, key: &[u8; 32]) -> u64 {
        self.accounts.get(key).map(|a| a.lamports).unwrap_or(0)
    }

    pub fn token_amount(&self, key: &[u8; 32]) -> u64 {
        self.accounts.get(key).and_then(|a| unpack_token(&a.data).ok()).map(|t| t.amount).unwrap_or(0)
    }
}

pub fn apply(bank: &mut Bank, planned: &Planned) -> Result<(), EscrowError> {
    let saved = bank.clone();
    if let Err(err) = apply_inner(bank, planned) {
        *bank = saved;
        return Err(err);
    }
    Ok(())
}

fn apply_inner(bank: &mut Bank, planned: &Planned) -> Result<(), EscrowError> {
    for op in ops(planned).into_iter().flatten() {
        match (planned, op) {
            (Planned::Open(plan), op) => apply_open_op(bank, plan, op)?,
            (Planned::Settle(plan), op) => apply_settle_op(bank, plan, op)?,
        }
    }
    Ok(())
}

fn apply_open_op(bank: &mut Bank, plan: &OpenPlan, op: Op) -> Result<(), EscrowError> {
    match op {
        Op::TopUp { from, to, min_lamports } => top_up(bank, &from, &to, min_lamports),
        Op::InitMarker => init_account(bank, &plan.auth.marker, &crate::ID.to_bytes(), &pack_marker(plan.auth.marker_bump)),
        Op::InitState => init_account(bank, &plan.auth.state, &crate::ID.to_bytes(), &pack_state(&plan.state)),
        Op::InitAta => init_account(
            bank,
            &plan.auth.vault,
            &ids::TOKEN_PROGRAM,
            &pack_empty_token(&ids::DEVNET_USDC, &plan.auth.state),
        ),
        Op::Transfer { amount } => transfer_tokens(bank, &plan.source, &plan.auth.vault, amount),
        Op::CloseVault | Op::CloseState => Err(EscrowError::BadInstruction),
    }
}

fn apply_settle_op(bank: &mut Bank, plan: &SettlePlan, op: Op) -> Result<(), EscrowError> {
    match op {
        Op::Transfer { amount } => transfer_tokens(bank, &plan.vault, &plan.dest, amount),
        Op::CloseVault => close_account(bank, &plan.vault, &plan.rent_payer, true),
        Op::CloseState => close_account(bank, &plan.auth.state, &plan.rent_payer, false),
        Op::TopUp { .. } | Op::InitMarker | Op::InitState | Op::InitAta => Err(EscrowError::BadInstruction),
    }
}

fn top_up(bank: &mut Bank, from: &[u8; 32], to: &[u8; 32], min_lamports: u64) -> Result<(), EscrowError> {
    let have = bank.lamports(to);
    if have >= min_lamports {
        return Ok(());
    }
    let delta = min_lamports.checked_sub(have).ok_or(EscrowError::Overflow)?;
    if from == to {
        return Err(EscrowError::InsufficientLamports);
    }
    {
        let source = bank.accounts.get_mut(from).ok_or(EscrowError::InsufficientLamports)?;
        if source.lamports < delta {
            return Err(EscrowError::InsufficientLamports);
        }
        source.lamports -= delta;
    }
    let dest = bank.accounts.entry(*to).or_insert(Account { owner: ids::SYSTEM_PROGRAM, lamports: 0, data: Vec::new() });
    dest.lamports = dest.lamports.checked_add(delta).ok_or(EscrowError::Overflow)?;
    Ok(())
}

fn init_account(bank: &mut Bank, key: &[u8; 32], owner: &[u8; 32], data: &[u8]) -> Result<(), EscrowError> {
    let account = bank.accounts.entry(*key).or_insert(Account { owner: ids::SYSTEM_PROGRAM, lamports: 0, data: Vec::new() });
    if account.owner != ids::SYSTEM_PROGRAM || !account.data.is_empty() {
        return Err(EscrowError::StalePda);
    }
    account.owner = *owner;
    account.data = data.to_vec();
    Ok(())
}

fn transfer_tokens(bank: &mut Bank, source: &[u8; 32], dest: &[u8; 32], amount: u64) -> Result<(), EscrowError> {
    if amount == 0 || source == dest {
        return Err(EscrowError::ZeroAmount);
    }
    {
        let src = bank.accounts.get_mut(source).ok_or(EscrowError::InsufficientTokens)?;
        let src_token = unpack_token(&src.data)?;
        if src_token.amount < amount {
            return Err(EscrowError::InsufficientTokens);
        }
        set_token_amount(&mut src.data, src_token.amount - amount)?;
    }
    let dst = bank.accounts.get_mut(dest).ok_or(EscrowError::StaleAta)?;
    let dst_token = unpack_token(&dst.data)?;
    let next = dst_token.amount.checked_add(amount).ok_or(EscrowError::Overflow)?;
    set_token_amount(&mut dst.data, next)?;
    Ok(())
}

fn close_account(bank: &mut Bank, key: &[u8; 32], dest: &[u8; 32], token: bool) -> Result<(), EscrowError> {
    if key == dest {
        return Err(EscrowError::BadAccounts);
    }
    let lamports = {
        let account = bank.accounts.get(key).ok_or(EscrowError::StalePda)?;
        if token {
            let parsed = unpack_token(&account.data)?;
            if parsed.amount != 0 {
                return Err(EscrowError::Amount);
            }
        }
        account.lamports
    };
    {
        let dest_acc = bank.accounts.entry(*dest).or_insert(Account { owner: ids::SYSTEM_PROGRAM, lamports: 0, data: Vec::new() });
        dest_acc.lamports = dest_acc.lamports.checked_add(lamports).ok_or(EscrowError::Overflow)?;
    }
    let account = bank.accounts.get_mut(key).ok_or(EscrowError::StalePda)?;
    account.lamports = 0;
    account.data.clear();
    account.owner = ids::SYSTEM_PROGRAM;
    Ok(())
}
