// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// spw provenance note: saffron juniper juniper 79cb56bd
//! SolPortal post-quantum vault (devnet beta).
//!
//! EXPERIMENTAL, UNAUDITED, DEVNET ONLY. Do not deploy to mainnet.
//!
//! One vault per Falcon-512 public key: a program-owned PDA at
//! `["qvault", sha256(falcon_pubkey_wire)]`. Anyone can send SOL into it (a plain System transfer).
//! SOL only comes out when the instruction carries a Falcon-512 signature, made by the key whose
//! hash seeds the PDA, over a domain-separated message that binds the cluster, program, vault,
//! recipient, amount and a per-vault nonce (so a signature can't be replayed or redirected).
//!
//! Instructions (first byte is the tag):
//! - `0 Open`     data: 897-byte Falcon-512 wire pubkey.
//!                accounts: [payer (signer, writable), vault PDA (writable), system program]
//! - `1 Withdraw` data: lamports u64 LE, sig_len u16 LE, signature (<= 666 bytes, compressed 0x39).
//!                accounts: [vault PDA (writable), recipient (writable)]
//! - `2 Close`    data: sig_len u16 LE, signature. Sends every lamport to the recipient and wipes data.
//!                accounts: [vault PDA (writable), recipient (writable)]
//!
//! The fee payer of a Withdraw/Close transaction can be anyone: the Falcon signature fixes exactly
//! where the SOL goes and how much, so a relayer can't change it.

#![allow(deprecated, unexpected_cfgs)]

use solana_falcon512::{
    Falcon512PreparedPubkey, Falcon512Pubkey, Falcon512Signature, FALCON_512_PREPARED_PUBKEY_LEN,
    FALCON_512_PUBKEY_LEN, FALCON_512_SIGNATURE_LEN,
};
use solana_program::{
    account_info::{next_account_info, AccountInfo},
    entrypoint::ProgramResult,
    hash::hashv,
    msg,
    program::invoke_signed,
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    system_instruction, system_program,
    sysvar::Sysvar,
};

#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process_instruction);

/// PDA seed prefix.
pub const VAULT_SEED: &[u8] = b"qvault";
/// Account discriminator.
pub const DISCRIMINATOR: [u8; 8] = *b"QVAULTv1";
/// Signed-message domain tag (19 bytes). Must match src/lib/vela/quantum-vault.ts.
pub const DOMAIN: &[u8] = b"SOLPORTAL_QVAULT_V1";
/// Cluster byte baked into every signed message. 1 = devnet. This build is devnet only.
pub const CLUSTER_DEVNET: u8 = 1;

pub const ACTION_WITHDRAW: u8 = 1;
pub const ACTION_CLOSE: u8 = 2;

// Vault account layout (1080 bytes). The prepared pubkey sits at a 2-byte-aligned offset.
pub const OFF_DISC: usize = 0; // [u8; 8]
pub const OFF_VERSION: usize = 8; // u8
pub const OFF_BUMP: usize = 9; // u8
pub const OFF_NONCE: usize = 16; // u64 LE
pub const OFF_PK_HASH: usize = 24; // [u8; 32]
pub const OFF_PREPARED: usize = 56; // [u8; 1024]
pub const VAULT_LEN: usize = OFF_PREPARED + FALCON_512_PREPARED_PUBKEY_LEN; // 1080

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum VaultError {
    BadInstruction = 0x5100,
    BadPubkey,
    WrongVaultAddress,
    NotAVault,
    BadSignature,
    WouldBreakRentExemption,
    AlreadyOpen,
}

impl From<VaultError> for ProgramError {
    fn from(e: VaultError) -> Self {
        ProgramError::Custom(e as u32)
    }
}

/// sha256 of the 897-byte wire pubkey: the PDA seed.
pub fn pubkey_hash(pk_wire: &[u8]) -> [u8; 32] {
    hashv(&[pk_wire]).to_bytes()
}

/// The exact bytes the Falcon key signs. Mirrors `withdrawMessage` in the TS client.
pub fn withdraw_message(
    action: u8,
    program_id: &Pubkey,
    vault: &Pubkey,
    recipient: &Pubkey,
    lamports: u64,
    nonce: u64,
) -> [u8; 19 + 1 + 1 + 32 + 32 + 32 + 8 + 8] {
    let mut m = [0u8; 19 + 1 + 1 + 32 + 32 + 32 + 8 + 8];
    let mut o = 0;
    m[o..o + 19].copy_from_slice(DOMAIN);
    o += 19;
    m[o] = CLUSTER_DEVNET;
    o += 1;
    m[o] = action;
    o += 1;
    m[o..o + 32].copy_from_slice(program_id.as_ref());
    o += 32;
    m[o..o + 32].copy_from_slice(vault.as_ref());
    o += 32;
    m[o..o + 32].copy_from_slice(recipient.as_ref());
    o += 32;
    m[o..o + 8].copy_from_slice(&lamports.to_le_bytes());
    o += 8;
    m[o..o + 8].copy_from_slice(&nonce.to_le_bytes());
    m
}

/// Verifies a (possibly unpadded) compressed Falcon-512 signature against a prepared pubkey
/// stored in account data. Signatures shorter than 666 bytes are zero-padded, as the verifier expects.
#[inline(never)]
pub fn verify_signature(sig: &[u8], message: &[u8], prepared_bytes: &[u8]) -> bool {
    if sig.is_empty() || sig.len() > FALCON_512_SIGNATURE_LEN {
        return false;
    }
    let mut padded = [0u8; FALCON_512_SIGNATURE_LEN];
    padded[..sig.len()].copy_from_slice(sig);
    // Account data is 8-byte aligned and OFF_PREPARED is even, so the u16 view is aligned.
    let prepared = match Falcon512PreparedPubkey::<false>::try_from_slice(prepared_bytes) {
        Ok(p) => p,
        Err(_) => return false,
    };
    Falcon512Signature::from_ref(&padded).verify_with_prepared(message, prepared)
}

/// Wire pubkey -> 1024-byte prepared form, or None for a malformed key.
#[inline(never)]
pub fn prepare(pk_wire: &[u8]) -> Option<Box<[u8; FALCON_512_PREPARED_PUBKEY_LEN]>> {
    if pk_wire.len() != FALCON_512_PUBKEY_LEN {
        return None;
    }
    let pk = Falcon512Pubkey::<false>::try_from_slice(pk_wire).ok()?;
    let prepared = pk.try_prepare_pubkey().ok()?;
    Some(Box::new(*prepared.as_bytes()))
}

pub fn process_instruction(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (&tag, rest) = data.split_first().ok_or(VaultError::BadInstruction)?;
    match tag {
        0 => open(program_id, accounts, rest),
        1 => {
            if rest.len() < 10 {
                return Err(VaultError::BadInstruction.into());
            }
            let lamports = u64::from_le_bytes(rest[0..8].try_into().unwrap());
            let sig = read_sig(&rest[8..])?;
            withdraw(program_id, accounts, ACTION_WITHDRAW, lamports, sig)
        }
        2 => {
            let sig = read_sig(rest)?;
            withdraw(program_id, accounts, ACTION_CLOSE, 0, sig)
        }
        _ => Err(VaultError::BadInstruction.into()),
    }
}

fn read_sig(data: &[u8]) -> Result<&[u8], ProgramError> {
    if data.len() < 2 {
        return Err(VaultError::BadInstruction.into());
    }
    let len = u16::from_le_bytes([data[0], data[1]]) as usize;
    if len == 0 || len > FALCON_512_SIGNATURE_LEN || data.len() != 2 + len {
        return Err(VaultError::BadInstruction.into());
    }
    Ok(&data[2..])
}

#[inline(never)]
fn open(program_id: &Pubkey, accounts: &[AccountInfo], pk_wire: &[u8]) -> ProgramResult {
    let it = &mut accounts.iter();
    let payer = next_account_info(it)?;
    let vault = next_account_info(it)?;
    let system = next_account_info(it)?;
    if !payer.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if *system.key != system_program::ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    let prepared = prepare(pk_wire).ok_or(VaultError::BadPubkey)?;
    let hash = pubkey_hash(pk_wire);
    let (expected, bump) = Pubkey::find_program_address(&[VAULT_SEED, &hash], program_id);
    if expected != *vault.key {
        return Err(VaultError::WrongVaultAddress.into());
    }
    if vault.owner == program_id {
        return Err(VaultError::AlreadyOpen.into());
    }
    let seeds: &[&[u8]] = &[VAULT_SEED, &hash, &[bump]];
    let rent = Rent::get()?.minimum_balance(VAULT_LEN);
    let have = vault.lamports();
    // create_account fails if someone pre-funded the PDA, so top up + allocate + assign instead.
    if have < rent {
        solana_program::program::invoke(
            &system_instruction::transfer(payer.key, vault.key, rent - have),
            &[payer.clone(), vault.clone(), system.clone()],
        )?;
    }
    invoke_signed(&system_instruction::allocate(vault.key, VAULT_LEN as u64), &[vault.clone(), system.clone()], &[seeds])?;
    invoke_signed(&system_instruction::assign(vault.key, program_id), &[vault.clone(), system.clone()], &[seeds])?;

    let mut d = vault.try_borrow_mut_data()?;
    d[OFF_DISC..OFF_DISC + 8].copy_from_slice(&DISCRIMINATOR);
    d[OFF_VERSION] = 1;
    d[OFF_BUMP] = bump;
    d[OFF_NONCE..OFF_NONCE + 8].copy_from_slice(&0u64.to_le_bytes());
    d[OFF_PK_HASH..OFF_PK_HASH + 32].copy_from_slice(&hash);
    d[OFF_PREPARED..VAULT_LEN].copy_from_slice(&prepared[..]);
    msg!("qvault: opened");
    Ok(())
}

#[inline(never)]
fn withdraw(program_id: &Pubkey, accounts: &[AccountInfo], action: u8, lamports: u64, sig: &[u8]) -> ProgramResult {
    let it = &mut accounts.iter();
    let vault = next_account_info(it)?;
    let recipient = next_account_info(it)?;
    if vault.owner != program_id || !vault.is_writable || !recipient.is_writable {
        return Err(VaultError::NotAVault.into());
    }
    if vault.key == recipient.key {
        return Err(VaultError::BadInstruction.into());
    }
    let nonce;
    {
        let d = vault.try_borrow_data()?;
        if d.len() != VAULT_LEN || d[OFF_DISC..OFF_DISC + 8] != DISCRIMINATOR {
            return Err(VaultError::NotAVault.into());
        }
        // Re-derive the PDA from the stored hash + bump so a look-alike account can't pass.
        let hash: [u8; 32] = d[OFF_PK_HASH..OFF_PK_HASH + 32].try_into().unwrap();
        let expected = Pubkey::create_program_address(&[VAULT_SEED, &hash, &[d[OFF_BUMP]]], program_id)
            .map_err(|_| VaultError::WrongVaultAddress)?;
        if expected != *vault.key {
            return Err(VaultError::WrongVaultAddress.into());
        }
        nonce = u64::from_le_bytes(d[OFF_NONCE..OFF_NONCE + 8].try_into().unwrap());
        let message = withdraw_message(action, program_id, vault.key, recipient.key, lamports, nonce);
        if !verify_signature(sig, &message, &d[OFF_PREPARED..VAULT_LEN]) {
            return Err(VaultError::BadSignature.into());
        }
    }

    let amount = if action == ACTION_CLOSE {
        vault.lamports()
    } else {
        let rent = Rent::get()?.minimum_balance(VAULT_LEN);
        let free = vault.lamports().saturating_sub(rent);
        if lamports == 0 || lamports > free {
            return Err(VaultError::WouldBreakRentExemption.into());
        }
        lamports
    };

    // Program-owned account: move lamports directly.
    **vault.try_borrow_mut_lamports()? -= amount;
    **recipient.try_borrow_mut_lamports()? = recipient
        .lamports()
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;

    let mut d = vault.try_borrow_mut_data()?;
    if action == ACTION_CLOSE {
        d.fill(0);
        drop(d);
        vault.resize(0)?;
        vault.assign(&system_program::ID);
        msg!("qvault: closed");
    } else {
        let next = nonce.checked_add(1).ok_or(ProgramError::ArithmeticOverflow)?;
        d[OFF_NONCE..OFF_NONCE + 8].copy_from_slice(&next.to_le_bytes());
        msg!("qvault: withdrew {} lamports", amount);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fixture written by `npm run qvault:fixture` (noble Falcon-512, same derivation as the app).
    /// Proves the TS signer and the on-chain verifier agree on keys, message bytes and signature format.
    #[test]
    fn verifies_signature_from_ts_client() {
        let raw = include_str!("../tests/fixtures/ts-client.json");
        let v: serde_json::Value = serde_json::from_str(raw).unwrap();
        let hex = |k: &str| -> Vec<u8> {
            let s = v[k].as_str().unwrap();
            (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
        };
        let pk = hex("publicKey");
        let sig = hex("signature");
        let program_id = Pubkey::new_from_array(hex("programId").try_into().unwrap());
        let recipient = Pubkey::new_from_array(hex("recipient").try_into().unwrap());
        let lamports = v["lamports"].as_u64().unwrap();
        let nonce = v["nonce"].as_u64().unwrap();

        assert_eq!(pubkey_hash(&pk).to_vec(), hex("pubkeyHash"));
        let (vault, _) = Pubkey::find_program_address(&[VAULT_SEED, &pubkey_hash(&pk)], &program_id);
        assert_eq!(vault.to_bytes().to_vec(), hex("vault"));

        let message = withdraw_message(ACTION_WITHDRAW, &program_id, &vault, &recipient, lamports, nonce);
        assert_eq!(message.to_vec(), hex("message"), "TS and Rust must sign the same bytes");

        let prepared = prepare(&pk).expect("valid pubkey");
        assert!(verify_signature(&sig, &message, &prepared[..]));
        // Replay with the next nonce, another amount or another recipient must fail.
        let m2 = withdraw_message(ACTION_WITHDRAW, &program_id, &vault, &recipient, lamports, nonce + 1);
        assert!(!verify_signature(&sig, &m2, &prepared[..]));
        let m3 = withdraw_message(ACTION_WITHDRAW, &program_id, &vault, &recipient, lamports + 1, nonce);
        assert!(!verify_signature(&sig, &m3, &prepared[..]));
        let m4 = withdraw_message(ACTION_CLOSE, &program_id, &vault, &recipient, lamports, nonce);
        assert!(!verify_signature(&sig, &m4, &prepared[..]));
        // A flipped signature byte fails.
        let mut bad = sig.clone();
        let last = bad.len() - 1;
        bad[last] ^= 1;
        assert!(!verify_signature(&bad, &message, &prepared[..]));
    }

    #[test]
    fn rejects_malformed_inputs() {
        assert!(prepare(&[0u8; 10]).is_none());
        assert!(!verify_signature(&[], b"x", &[0u8; FALCON_512_PREPARED_PUBKEY_LEN]));
        assert!(!verify_signature(&[0u8; 667], b"x", &[0u8; FALCON_512_PREPARED_PUBKEY_LEN]));
        assert_eq!(VAULT_LEN, 1080);
        assert_eq!(OFF_PREPARED % 2, 0);
    }
}
