// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
//! Account layouts shared by the planner, the in-memory applier, and CPI execute.
//!
//! SPL Token (classic) sizes, not Token-2022:
//! - mint: 82 bytes
//! - token account: 165 bytes

use solana_program::pubkey::Pubkey;

use crate::error::EscrowError;
use crate::ids;

pub const STATE_LEN: usize = 228;
pub const MARKER_LEN: usize = 16;
pub const TOKEN_LEN: usize = 165;
pub const MINT_LEN: usize = 82;
pub const STATE_DISC: &[u8; 8] = b"SPCLM001";
pub const MARKER_DISC: &[u8; 8] = b"SPCMK001";
pub const VERSION: u8 = 1;
pub const STATUS_OPEN: u8 = 1;
pub const SECRET_DOMAIN: &[u8] = b"SOLPORTAL_CLAIM_ESCROW_V1";
pub const SEED_STATE: &[u8] = b"sp-claim";
pub const SEED_MARKER: &[u8] = b"sp-claim-gen";
pub const SEED_VERSION: &[u8] = b"v1";
/// Shortest claim window. Also the lower bound at the exact expiry timestamp (exclusive).
pub const MIN_EXPIRY_SECS: i64 = 60;
/// 30 days. Longer than this is rejected so a stuck link can't be hidden forever.
pub const MAX_EXPIRY_SECS: i64 = 30 * 24 * 60 * 60;
pub const USDC_DECIMALS: u8 = 6;
pub const ACCOUNT_STORAGE_OVERHEAD: u64 = 128;
pub const OPEN_IX_LEN: usize = 81;
pub const CLAIM_IX_LEN: usize = 33;
pub const RECLAIM_IX_LEN: usize = 1;
pub const TAG_OPEN: u8 = 0;
pub const TAG_CLAIM: u8 = 1;
pub const TAG_RECLAIM: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StateBody {
    pub state_bump: u8,
    pub marker_bump: u8,
    pub depositor: [u8; 32],
    pub rent_payer: [u8; 32],
    pub secret_hash: [u8; 32],
    pub amount: u64,
    pub expiry: i64,
    pub claim_id: [u8; 32],
    pub opened_at: i64,
}

pub fn secret_hash(secret: &[u8; 32]) -> [u8; 32] {
    solana_program::hash::hashv(&[SECRET_DOMAIN, secret]).to_bytes()
}

pub fn ct_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for i in 0..left.len() {
        diff |= left[i] ^ right[i];
    }
    diff == 0
}

pub fn minimum_balance(lamports_per_byte_year: u64, threshold: f64, data_len: u64) -> Result<u64, EscrowError> {
    if lamports_per_byte_year == 0 || !threshold.is_finite() || threshold <= 0.0 {
        return Err(EscrowError::BadRent);
    }
    let bytes = data_len.checked_add(ACCOUNT_STORAGE_OVERHEAD).ok_or(EscrowError::Overflow)?;
    let lamports = (bytes as f64) * (lamports_per_byte_year as f64) * threshold;
    if !lamports.is_finite() || lamports <= 0.0 || lamports > u64::MAX as f64 {
        return Err(EscrowError::BadRent);
    }
    // Matches `Rent::minimum_balance`: truncate toward zero, not round.
    Ok(lamports as u64)
}

#[derive(Clone, Copy, Debug)]
pub struct RentParams {
    pub lamports_per_byte_year: u64,
    pub threshold: f64,
}

pub fn parse_rent(data: &[u8]) -> Result<RentParams, EscrowError> {
    if data.len() < 17 {
        return Err(EscrowError::BadRent);
    }
    let lamports_per_byte_year = u64_at(data, 0);
    let mut bits = [0u8; 8];
    bits.copy_from_slice(&data[8..16]);
    let threshold = f64::from_le_bytes(bits);
    if lamports_per_byte_year == 0 || !threshold.is_finite() || threshold <= 0.0 {
        return Err(EscrowError::BadRent);
    }
    Ok(RentParams { lamports_per_byte_year, threshold })
}

pub fn parse_clock(data: &[u8]) -> Result<i64, EscrowError> {
    if data.len() < 40 {
        return Err(EscrowError::BadClock);
    }
    let mut bits = [0u8; 8];
    bits.copy_from_slice(&data[32..40]);
    let unix = i64::from_le_bytes(bits);
    if unix < 0 {
        return Err(EscrowError::BadClock);
    }
    Ok(unix)
}

pub fn pack_state(body: &StateBody) -> [u8; STATE_LEN] {
    let mut data = [0u8; STATE_LEN];
    data[0..8].copy_from_slice(STATE_DISC);
    data[8] = VERSION;
    data[9] = STATUS_OPEN;
    data[10] = body.state_bump;
    data[11] = body.marker_bump;
    data[12..44].copy_from_slice(&body.depositor);
    data[44..76].copy_from_slice(&body.rent_payer);
    data[76..108].copy_from_slice(&ids::DEVNET_USDC);
    data[108..140].copy_from_slice(&body.secret_hash);
    data[140..148].copy_from_slice(&body.amount.to_le_bytes());
    data[148..156].copy_from_slice(&body.expiry.to_le_bytes());
    data[156..188].copy_from_slice(&body.claim_id);
    data[188..196].copy_from_slice(&body.opened_at.to_le_bytes());
    data
}

pub fn unpack_state(data: &[u8]) -> Result<StateBody, EscrowError> {
    if data.len() != STATE_LEN {
        return Err(EscrowError::StalePda);
    }
    if data[0..8] != *STATE_DISC || data[8] != VERSION || data[9] != STATUS_OPEN {
        return Err(EscrowError::Status);
    }
    if data[76..108] != ids::DEVNET_USDC {
        return Err(EscrowError::MintMismatch);
    }
    if data[196..228].iter().any(|b| *b != 0) {
        return Err(EscrowError::Status);
    }
    Ok(StateBody {
        state_bump: data[10],
        marker_bump: data[11],
        depositor: arr32(data, 12),
        rent_payer: arr32(data, 44),
        secret_hash: arr32(data, 108),
        amount: u64_at(data, 140),
        expiry: i64_at(data, 148),
        claim_id: arr32(data, 156),
        opened_at: i64_at(data, 188),
    })
}

pub fn pack_marker(bump: u8) -> [u8; MARKER_LEN] {
    let mut data = [0u8; MARKER_LEN];
    data[0..8].copy_from_slice(MARKER_DISC);
    data[8] = VERSION;
    data[9] = bump;
    data[10] = 1;
    data
}

pub fn marker_is_open(data: &[u8]) -> bool {
    data.len() == MARKER_LEN && data[0..8] == *MARKER_DISC && data[8] == VERSION && data[10] == 1
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TokenAccount {
    pub mint: [u8; 32],
    pub owner: [u8; 32],
    pub amount: u64,
    pub delegate: bool,
    pub state: u8,
    pub native: bool,
    pub close_authority: bool,
}

pub fn unpack_token(data: &[u8]) -> Result<TokenAccount, EscrowError> {
    if data.len() != TOKEN_LEN {
        return Err(EscrowError::StaleAta);
    }
    let delegate_tag = u32_at(data, 72);
    let native_tag = u32_at(data, 109);
    let close_tag = u32_at(data, 129);
    Ok(TokenAccount {
        mint: arr32(data, 0),
        owner: arr32(data, 32),
        amount: u64_at(data, 64),
        delegate: delegate_tag != 0,
        state: data[108],
        native: native_tag != 0,
        close_authority: close_tag != 0,
    })
}

pub fn pack_empty_token(mint: &[u8; 32], owner: &[u8; 32]) -> [u8; TOKEN_LEN] {
    let mut data = [0u8; TOKEN_LEN];
    data[0..32].copy_from_slice(mint);
    data[32..64].copy_from_slice(owner);
    data[108] = 1;
    data
}

pub fn set_token_amount(data: &mut [u8], amount: u64) -> Result<(), EscrowError> {
    if data.len() != TOKEN_LEN {
        return Err(EscrowError::StaleAta);
    }
    data[64..72].copy_from_slice(&amount.to_le_bytes());
    Ok(())
}

pub fn check_usdc_mint(key: &[u8; 32], owner: &[u8; 32], data: &[u8]) -> Result<(), EscrowError> {
    if key != &ids::DEVNET_USDC {
        return Err(EscrowError::MintMismatch);
    }
    if owner != &ids::TOKEN_PROGRAM {
        return Err(EscrowError::TokenProgram);
    }
    if data.len() < MINT_LEN {
        return Err(EscrowError::MintMismatch);
    }
    if data[45] != 1 {
        return Err(EscrowError::MintMismatch);
    }
    if data[44] != USDC_DECIMALS {
        return Err(EscrowError::Decimals);
    }
    Ok(())
}

pub fn check_escrow_vault(token: &TokenAccount, escrow: &[u8; 32]) -> Result<(), EscrowError> {
    if token.mint != ids::DEVNET_USDC {
        return Err(EscrowError::MintMismatch);
    }
    if token.owner != *escrow {
        return Err(EscrowError::OwnerMismatch);
    }
    if token.delegate {
        return Err(EscrowError::Delegate);
    }
    if token.close_authority {
        return Err(EscrowError::CloseAuthority);
    }
    if token.native {
        return Err(EscrowError::Native);
    }
    if token.state == 2 {
        return Err(EscrowError::Frozen);
    }
    if token.state != 1 {
        return Err(EscrowError::StaleAta);
    }
    Ok(())
}

/// User ATA: mint, owner, not frozen, not native. Delegate and close authority are the user's problem.
pub fn check_user_ata(token: &TokenAccount, user: &[u8; 32]) -> Result<(), EscrowError> {
    if token.mint != ids::DEVNET_USDC {
        return Err(EscrowError::MintMismatch);
    }
    if token.owner != *user {
        return Err(EscrowError::OwnerMismatch);
    }
    if token.native {
        return Err(EscrowError::Native);
    }
    if token.state == 2 {
        return Err(EscrowError::Frozen);
    }
    if token.state != 1 {
        return Err(EscrowError::StaleAta);
    }
    Ok(())
}

pub fn is_system_empty(owner: &[u8; 32], data: &[u8]) -> bool {
    owner == &ids::SYSTEM_PROGRAM && data.is_empty()
}

pub fn derive_state(program: &[u8; 32], depositor: &[u8; 32], claim_id: &[u8; 32]) -> ([u8; 32], u8) {
    let (key, bump) = Pubkey::find_program_address(
        &[SEED_STATE, SEED_VERSION, depositor, claim_id],
        &Pubkey::new_from_array(*program),
    );
    (key.to_bytes(), bump)
}

pub fn derive_marker(program: &[u8; 32], depositor: &[u8; 32], claim_id: &[u8; 32]) -> ([u8; 32], u8) {
    let (key, bump) = Pubkey::find_program_address(
        &[SEED_MARKER, SEED_VERSION, depositor, claim_id],
        &Pubkey::new_from_array(*program),
    );
    (key.to_bytes(), bump)
}

pub fn derive_ata(owner: &[u8; 32], mint: &[u8; 32]) -> [u8; 32] {
    let (key, _) = Pubkey::find_program_address(&[owner, &ids::TOKEN_PROGRAM, mint], &Pubkey::new_from_array(ids::ATA_PROGRAM));
    key.to_bytes()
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

fn u32_at(data: &[u8], at: usize) -> u32 {
    let mut out = [0u8; 4];
    out.copy_from_slice(&data[at..at + 4]);
    u32::from_le_bytes(out)
}
