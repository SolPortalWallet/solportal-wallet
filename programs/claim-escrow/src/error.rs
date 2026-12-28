// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
//! Stable custom error codes. Do not renumber; clients match on these.

use solana_program::program_error::ProgramError;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum EscrowError {
    BadInstruction = 0,
    BadAccounts = 1,
    NotSigner = 2,
    NotWritable = 3,
    StalePda = 4,
    StaleAta = 5,
    MintMismatch = 6,
    Decimals = 7,
    TokenProgram = 8,
    Expired = 9,
    BadSecret = 10,
    Amount = 11,
    ExpiryWindow = 12,
    BadClock = 13,
    BadRent = 14,
    Delegate = 15,
    CloseAuthority = 16,
    OwnerMismatch = 17,
    AlreadyUsed = 18,
    ZeroAmount = 19,
    Frozen = 20,
    Native = 21,
    Overflow = 22,
    InsufficientLamports = 23,
    InsufficientTokens = 24,
    BadSeeds = 25,
    Status = 26,
    ClaimId = 27,
    /// Runtime program id is not the off-curve prototype id baked into this binary.
    NotPrototype = 28,
}

impl From<EscrowError> for ProgramError {
    fn from(value: EscrowError) -> Self {
        ProgramError::Custom(value as u32)
    }
}
