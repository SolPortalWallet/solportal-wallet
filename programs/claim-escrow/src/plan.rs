// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
//! Pure planner. Either returns a complete plan or an error. It never mutates accounts.
//!
//! `ops()` is the single effect order. The in-memory applier and the CPI executor both
//! walk that list, so a claim cannot transfer without closing, or close without transferring,
//! unless the whole instruction fails.

use crate::error::EscrowError;
use crate::ids;
use crate::layout::{
    self, check_escrow_vault, check_usdc_mint, check_user_ata, derive_ata, derive_marker, derive_state, is_system_empty,
    marker_is_open, unpack_state, unpack_token, StateBody, CLAIM_IX_LEN, MARKER_LEN, MAX_EXPIRY_SECS,
    MIN_EXPIRY_SECS, OPEN_IX_LEN, RECLAIM_IX_LEN, STATE_LEN, TAG_CLAIM, TAG_OPEN, TAG_RECLAIM, TOKEN_LEN,
};

pub trait AccountRead {
    fn key(&self) -> &[u8; 32];
    fn owner(&self) -> &[u8; 32];
    fn lamports(&self) -> u64;
    fn data(&self) -> &[u8];
    fn is_signer(&self) -> bool;
    fn is_writable(&self) -> bool;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Authority {
    pub depositor: [u8; 32],
    pub claim_id: [u8; 32],
    pub state_bump: u8,
    pub marker_bump: u8,
    pub state: [u8; 32],
    pub marker: [u8; 32],
    pub vault: [u8; 32],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TopUp {
    pub from: [u8; 32],
    pub to: [u8; 32],
    pub min_lamports: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OpenPlan {
    pub auth: Authority,
    pub payer: [u8; 32],
    pub source: [u8; 32],
    pub topups: [TopUp; 3],
    pub topup_len: u8,
    pub init_marker: bool,
    pub init_state: bool,
    pub init_ata: bool,
    pub amount: u64,
    pub state: StateBody,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SettlePlan {
    pub auth: Authority,
    pub vault: [u8; 32],
    pub dest: [u8; 32],
    pub rent_payer: [u8; 32],
    pub amount: u64,
    /// True when the bearer secret was checked (claim). False for depositor reclaim.
    pub is_claim: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Planned {
    Open(OpenPlan),
    Settle(SettlePlan),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    TopUp { from: [u8; 32], to: [u8; 32], min_lamports: u64 },
    InitMarker,
    InitState,
    InitAta,
    Transfer { amount: u64 },
    CloseVault,
    CloseState,
}

pub fn ops(planned: &Planned) -> [Option<Op>; 8] {
    let mut out = [None; 8];
    let mut n = 0;
    let push = |out: &mut [Option<Op>; 8], n: &mut usize, op: Op| {
        out[*n] = Some(op);
        *n += 1;
    };
    match planned {
        Planned::Open(plan) => {
            for i in 0..plan.topup_len as usize {
                let top = plan.topups[i];
                push(&mut out, &mut n, Op::TopUp { from: top.from, to: top.to, min_lamports: top.min_lamports });
            }
            if plan.init_marker {
                push(&mut out, &mut n, Op::InitMarker);
            }
            if plan.init_state {
                push(&mut out, &mut n, Op::InitState);
            }
            if plan.init_ata {
                push(&mut out, &mut n, Op::InitAta);
            }
            push(&mut out, &mut n, Op::Transfer { amount: plan.amount });
        }
        Planned::Settle(plan) => {
            push(&mut out, &mut n, Op::Transfer { amount: plan.amount });
            push(&mut out, &mut n, Op::CloseVault);
            push(&mut out, &mut n, Op::CloseState);
        }
    }
    out
}

pub fn plan(program_id: &[u8; 32], ix: &[u8], accounts: &[&dyn AccountRead]) -> Result<Planned, EscrowError> {
    if program_id != &crate::ID.to_bytes() {
        return Err(EscrowError::NotPrototype);
    }
    let tag = *ix.first().ok_or(EscrowError::BadInstruction)?;
    match tag {
        TAG_OPEN => plan_open(program_id, ix, accounts).map(Planned::Open),
        TAG_CLAIM => plan_settle(program_id, ix, accounts, true).map(Planned::Settle),
        TAG_RECLAIM => plan_settle(program_id, ix, accounts, false).map(Planned::Settle),
        _ => Err(EscrowError::BadInstruction),
    }
}

fn plan_open(program_id: &[u8; 32], ix: &[u8], accounts: &[&dyn AccountRead]) -> Result<OpenPlan, EscrowError> {
    if ix.len() != OPEN_IX_LEN || accounts.len() != 12 {
        return Err(if ix.len() != OPEN_IX_LEN { EscrowError::BadInstruction } else { EscrowError::BadAccounts });
    }
    let depositor = accounts[0];
    let payer = accounts[1];
    let source = accounts[2];
    let mint = accounts[3];
    let state = accounts[4];
    let marker = accounts[5];
    let vault = accounts[6];
    let token_program = accounts[7];
    let ata_program = accounts[8];
    let system = accounts[9];
    let clock = accounts[10];
    let rent = accounts[11];

    require_signer(depositor)?;
    require_signer(payer)?;
    require_writable(depositor)?;
    require_writable(payer)?;
    require_writable(source)?;
    require_writable(state)?;
    require_writable(marker)?;
    require_writable(vault)?;
    if token_program.key() != &ids::TOKEN_PROGRAM {
        return Err(EscrowError::TokenProgram);
    }
    if ata_program.key() != &ids::ATA_PROGRAM || system.key() != &ids::SYSTEM_PROGRAM {
        return Err(EscrowError::BadAccounts);
    }
    let now = require_clock(clock)?;
    let rent_params = require_rent(rent)?;

    let claim_id = arr32(ix, 1);
    if claim_id == [0u8; 32] {
        return Err(EscrowError::ClaimId);
    }
    let secret_hash = arr32(ix, 33);
    if secret_hash == [0u8; 32] {
        return Err(EscrowError::BadSecret);
    }
    let amount = u64_at(ix, 65);
    if amount == 0 {
        return Err(EscrowError::ZeroAmount);
    }
    let expiry = i64_at(ix, 73);
    let min_expiry = now.checked_add(MIN_EXPIRY_SECS).ok_or(EscrowError::ExpiryWindow)?;
    let max_expiry = now.checked_add(MAX_EXPIRY_SECS).ok_or(EscrowError::ExpiryWindow)?;
    if expiry < min_expiry || expiry > max_expiry {
        return Err(EscrowError::ExpiryWindow);
    }

    check_usdc_mint(mint.key(), mint.owner(), mint.data())?;
    let (state_key, state_bump) = derive_state(program_id, depositor.key(), &claim_id);
    let (marker_key, marker_bump) = derive_marker(program_id, depositor.key(), &claim_id);
    let vault_key = derive_ata(&state_key, &ids::DEVNET_USDC);
    let source_key = derive_ata(depositor.key(), &ids::DEVNET_USDC);
    if state.key() != &state_key || marker.key() != &marker_key {
        return Err(EscrowError::BadSeeds);
    }
    if vault.key() != &vault_key || source.key() != &source_key {
        return Err(EscrowError::BadSeeds);
    }
    if depositor.key() == &state_key || payer.key() == &state_key || depositor.key() == &vault_key || payer.key() == &vault_key
        || source.key() == &vault_key || marker.key() == &state_key
    {
        return Err(EscrowError::BadAccounts);
    }

    // Single-use: a live marker means this claim id already opened, even if the state was closed.
    if marker.owner() == program_id && marker_is_open(marker.data()) {
        return Err(EscrowError::AlreadyUsed);
    }
    if !is_system_empty(marker.owner(), marker.data()) {
        return Err(EscrowError::StalePda);
    }
    if state.owner() == program_id || !is_system_empty(state.owner(), state.data()) {
        return Err(EscrowError::StalePda);
    }

    let init_ata = match classify_vault(vault, &state_key)? {
        VaultSlot::Absent => true,
        VaultSlot::EmptyReusable => false,
    };

    if source.owner() != &ids::TOKEN_PROGRAM {
        return Err(EscrowError::StaleAta);
    }
    let source_token = unpack_token(source.data())?;
    check_user_ata(&source_token, depositor.key())?;
    if source_token.amount < amount {
        return Err(EscrowError::InsufficientTokens);
    }

    let min_marker = layout::minimum_balance(rent_params.lamports_per_byte_year, rent_params.threshold, MARKER_LEN as u64)?;
    let min_state = layout::minimum_balance(rent_params.lamports_per_byte_year, rent_params.threshold, STATE_LEN as u64)?;
    let min_ata = layout::minimum_balance(rent_params.lamports_per_byte_year, rent_params.threshold, TOKEN_LEN as u64)?;

    let mut topups = [TopUp { from: *payer.key(), to: *payer.key(), min_lamports: 0 }; 3];
    let mut topup_len = 0u8;
    let mut needed = 0u64;
    let mut push_topup = |to: &[u8; 32], have: u64, min: u64| -> Result<(), EscrowError> {
        if have >= min {
            return Ok(());
        }
        let delta = min.checked_sub(have).ok_or(EscrowError::Overflow)?;
        needed = needed.checked_add(delta).ok_or(EscrowError::Overflow)?;
        topups[topup_len as usize] = TopUp { from: *payer.key(), to: *to, min_lamports: min };
        topup_len += 1;
        Ok(())
    };
    push_topup(marker.key(), marker.lamports(), min_marker)?;
    push_topup(state.key(), state.lamports(), min_state)?;
    if init_ata {
        push_topup(vault.key(), vault.lamports(), min_ata)?;
    }
    if payer.lamports() < needed {
        return Err(EscrowError::InsufficientLamports);
    }

    Ok(OpenPlan {
        auth: Authority {
            depositor: *depositor.key(),
            claim_id,
            state_bump,
            marker_bump,
            state: state_key,
            marker: marker_key,
            vault: vault_key,
        },
        payer: *payer.key(),
        source: source_key,
        topups,
        topup_len,
        init_marker: true,
        init_state: true,
        init_ata,
        amount,
        state: StateBody {
            state_bump,
            marker_bump,
            depositor: *depositor.key(),
            rent_payer: *payer.key(),
            secret_hash,
            amount,
            expiry,
            claim_id,
            opened_at: now,
        },
    })
}

enum VaultSlot {
    Absent,
    EmptyReusable,
}

fn classify_vault(vault: &dyn AccountRead, escrow: &[u8; 32]) -> Result<VaultSlot, EscrowError> {
    if vault.owner() == &ids::SYSTEM_PROGRAM && vault.data().is_empty() && vault.lamports() == 0 {
        return Ok(VaultSlot::Absent);
    }
    // Prefunded empty system account: do not guess how the ATA program would treat it.
    if is_system_empty(vault.owner(), vault.data()) {
        return Err(EscrowError::StaleAta);
    }
    if vault.owner() != &ids::TOKEN_PROGRAM {
        return Err(EscrowError::StaleAta);
    }
    let token = unpack_token(vault.data())?;
    check_escrow_vault(&token, escrow)?;
    if token.amount != 0 {
        return Err(EscrowError::StaleAta);
    }
    Ok(VaultSlot::EmptyReusable)
}

fn plan_settle(program_id: &[u8; 32], ix: &[u8], accounts: &[&dyn AccountRead], is_claim: bool) -> Result<SettlePlan, EscrowError> {
    let expect_len = if is_claim { CLAIM_IX_LEN } else { RECLAIM_IX_LEN };
    if ix.len() != expect_len {
        return Err(EscrowError::BadInstruction);
    }
    if accounts.len() != 9 {
        return Err(EscrowError::BadAccounts);
    }
    let actor = accounts[0];
    let state_acc = accounts[1];
    let marker = accounts[2];
    let vault = accounts[3];
    let dest = accounts[4];
    let mint = accounts[5];
    let payer = accounts[6];
    let token_program = accounts[7];
    let clock = accounts[8];

    require_signer(actor)?;
    require_writable(actor)?;
    require_writable(state_acc)?;
    require_writable(vault)?;
    require_writable(dest)?;
    require_writable(payer)?;
    if marker.is_writable() {
        return Err(EscrowError::BadAccounts);
    }
    if token_program.key() != &ids::TOKEN_PROGRAM {
        return Err(EscrowError::TokenProgram);
    }
    let now = require_clock(clock)?;
    check_usdc_mint(mint.key(), mint.owner(), mint.data())?;

    if state_acc.owner() != program_id {
        return Err(EscrowError::StalePda);
    }
    let state = unpack_state(state_acc.data())?;
    let (state_key, state_bump) = derive_state(program_id, &state.depositor, &state.claim_id);
    let (marker_key, marker_bump) = derive_marker(program_id, &state.depositor, &state.claim_id);
    if state_acc.key() != &state_key || state.state_bump != state_bump || state.marker_bump != marker_bump {
        return Err(EscrowError::BadSeeds);
    }
    if marker.key() != &marker_key || marker.owner() != program_id || !marker_is_open(marker.data()) || marker.data()[9] != marker_bump {
        return Err(EscrowError::StalePda);
    }
    let vault_key = derive_ata(&state_key, &ids::DEVNET_USDC);
    if vault.key() != &vault_key {
        return Err(EscrowError::BadSeeds);
    }
    if payer.key() != &state.rent_payer {
        return Err(EscrowError::OwnerMismatch);
    }
    let dest_owner: [u8; 32] = if is_claim {
        let dest_key = derive_ata(actor.key(), &ids::DEVNET_USDC);
        if dest.key() != &dest_key {
            return Err(EscrowError::BadSeeds);
        }
        *actor.key()
    } else {
        if actor.key() != &state.depositor {
            return Err(EscrowError::OwnerMismatch);
        }
        let dest_key = derive_ata(&state.depositor, &ids::DEVNET_USDC);
        if dest.key() != &dest_key {
            return Err(EscrowError::BadSeeds);
        }
        state.depositor
    };

    if vault.owner() != &ids::TOKEN_PROGRAM || dest.owner() != &ids::TOKEN_PROGRAM {
        return Err(EscrowError::StaleAta);
    }
    let vault_token = unpack_token(vault.data())?;
    check_escrow_vault(&vault_token, &state_key)?;
    if vault_token.amount == 0 || vault_token.amount < state.amount {
        return Err(EscrowError::Amount);
    }
    let dest_token = unpack_token(dest.data())?;
    check_user_ata(&dest_token, &dest_owner)?;
    if dest_token.amount.checked_add(vault_token.amount).is_none() {
        return Err(EscrowError::Overflow);
    }
    if dest.key() == vault.key() || payer.key() == vault.key() || payer.key() == state_acc.key() {
        return Err(EscrowError::BadAccounts);
    }
    // Expiry is public. Check it before the secret so a wrong guess on an expired link
    // does not get a distinct "secret was right" error.
    if is_claim && now >= state.expiry {
        return Err(EscrowError::Expired);
    }
    if is_claim {
        let mut secret = [0u8; 32];
        secret.copy_from_slice(&ix[1..33]);
        if !layout::ct_eq(&layout::secret_hash(&secret), &state.secret_hash) {
            return Err(EscrowError::BadSecret);
        }
    }

    Ok(SettlePlan {
        auth: Authority {
            depositor: state.depositor,
            claim_id: state.claim_id,
            state_bump,
            marker_bump,
            state: state_key,
            marker: marker_key,
            vault: vault_key,
        },
        vault: vault_key,
        dest: *dest.key(),
        rent_payer: state.rent_payer,
        amount: vault_token.amount,
        is_claim,
    })
}

fn require_signer(account: &dyn AccountRead) -> Result<(), EscrowError> {
    if account.is_signer() { Ok(()) } else { Err(EscrowError::NotSigner) }
}

fn require_writable(account: &dyn AccountRead) -> Result<(), EscrowError> {
    if account.is_writable() { Ok(()) } else { Err(EscrowError::NotWritable) }
}

fn require_clock(account: &dyn AccountRead) -> Result<i64, EscrowError> {
    if account.key() != &ids::CLOCK_SYSVAR || account.owner() != &ids::SYSVAR_OWNER {
        return Err(EscrowError::BadClock);
    }
    layout::parse_clock(account.data())
}

fn require_rent(account: &dyn AccountRead) -> Result<layout::RentParams, EscrowError> {
    if account.key() != &ids::RENT_SYSVAR || account.owner() != &ids::SYSVAR_OWNER {
        return Err(EscrowError::BadRent);
    }
    layout::parse_rent(account.data())
}

fn arr32(data: &[u8], at: usize) -> [u8; 32] {
    let mut out = [0u8; 32];
    out.copy_from_slice(&data[at..at + 32]);
    out
}

fn u64_at(data: &[u8], at: usize) -> u64 {
    let mut out = [0u8; 8];
    out.copy_from_slice(&data[at..at + 8]);
    u64::from_le_bytes(out)
}

fn i64_at(data: &[u8], at: usize) -> i64 {
    let mut out = [0u8; 8];
    out.copy_from_slice(&data[at..at + 8]);
    i64::from_le_bytes(out)
}
