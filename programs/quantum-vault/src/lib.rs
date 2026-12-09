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
//! recipient, amount, a per-vault nonce, the vault's generation and an expiry slot.
//!
//! Replay protection (audit H5):
//! - **Generation.** A second, never-closed PDA `["qvault-gen", sha256(falcon_pubkey_wire)]` keeps a
//!   counter that goes up by one every time the vault is opened. The vault stores the generation it
//!   was opened with and every signed message includes it, so after Close + reopen (nonce back to 0)
//!   no signature from an earlier life of the vault verifies.
//! - **Expiry.** Every signed message carries `expiry_slot`. The program refuses it once the current
//!   slot is past it, and refuses an expiry more than `MAX_EXPIRY_SLOTS` ahead, so no signature stays
//!   usable for long.
//! - **Close amount.** Close signs the exact lamports it moves. The program refuses if the vault
//!   holds a different amount, unless the signer explicitly signed `CLOSE_ALL` (u64::MAX), which
//!   means "sweep everything to this recipient".
//!
//! Instructions (first byte is the tag):
//! - `0 Open`     data: 897-byte Falcon-512 wire pubkey.
//!                accounts: [payer (signer, writable), vault PDA (writable), generation PDA (writable), system program]
//! - `1 Withdraw` data: lamports u64 LE, expiry_slot u64 LE, sig_len u16 LE, signature (<= 666 bytes, compressed 0x39).
//!                accounts: [vault PDA (writable), recipient (writable)]
//! - `2 Close`    data: lamports u64 LE (exact balance, or CLOSE_ALL), expiry_slot u64 LE, sig_len u16 LE, signature.
//!                Sends every lamport to the recipient and wipes the vault. The generation PDA stays.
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
    clock::Clock,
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

/// PDA seed prefix of the vault.
pub const VAULT_SEED: &[u8] = b"qvault";
/// PDA seed prefix of the generation marker. This account is never closed.
pub const GEN_SEED: &[u8] = b"qvault-gen";
/// Vault account discriminator (v2: adds the generation field).
pub const DISCRIMINATOR: [u8; 8] = *b"QVAULTv2";
/// Generation marker discriminator.
pub const GEN_DISCRIMINATOR: [u8; 8] = *b"QVGENv01";
/// Signed-message domain tag (19 bytes). Must match src/lib/vela/quantum-vault-core.ts.
/// V2: message adds generation + expiry_slot, and Close binds an amount.
pub const DOMAIN: &[u8] = b"SOLPORTAL_QVAULT_V2";
/// Cluster byte baked into every signed message. 1 = devnet. This build is devnet only.
pub const CLUSTER_DEVNET: u8 = 1;

pub const ACTION_WITHDRAW: u8 = 1;
pub const ACTION_CLOSE: u8 = 2;

/// Close amount meaning "sweep every lamport to the signed recipient". Must be signed explicitly.
pub const CLOSE_ALL: u64 = u64::MAX;
/// Longest a signature may stay valid: about 10 minutes of slots. The client asks for ~1 minute.
pub const MAX_EXPIRY_SLOTS: u64 = 1_500;

// Vault account layout (1088 bytes). The prepared pubkey sits at a 2-byte-aligned offset.
pub const OFF_DISC: usize = 0; // [u8; 8]
pub const OFF_VERSION: usize = 8; // u8
pub const OFF_BUMP: usize = 9; // u8
pub const OFF_NONCE: usize = 16; // u64 LE
pub const OFF_GENERATION: usize = 24; // u64 LE
pub const OFF_PK_HASH: usize = 32; // [u8; 32]
pub const OFF_PREPARED: usize = 64; // [u8; 1024]
pub const VAULT_LEN: usize = OFF_PREPARED + FALCON_512_PREPARED_PUBKEY_LEN; // 1088
pub const VAULT_VERSION: u8 = 2;

// Generation marker layout (24 bytes).
pub const GEN_OFF_DISC: usize = 0; // [u8; 8]
pub const GEN_OFF_BUMP: usize = 8; // u8
pub const GEN_OFF_VALUE: usize = 16; // u64 LE: generation of the latest Open
pub const GEN_LEN: usize = 24;

/// Signed message length: domain + cluster + action + program + vault + recipient + lamports + nonce + generation + expiry.
pub const MESSAGE_LEN: usize = 19 + 1 + 1 + 32 + 32 + 32 + 8 + 8 + 8 + 8;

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
    SignatureExpired,
    ExpiryTooFar,
    CloseAmountMismatch,
    BadGenerationMarker,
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
#[allow(clippy::too_many_arguments)]
pub fn withdraw_message(
    action: u8,
    program_id: &Pubkey,
    vault: &Pubkey,
    recipient: &Pubkey,
    lamports: u64,
    nonce: u64,
    generation: u64,
    expiry_slot: u64,
) -> [u8; MESSAGE_LEN] {
    let mut m = [0u8; MESSAGE_LEN];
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
    o += 8;
    m[o..o + 8].copy_from_slice(&generation.to_le_bytes());
    o += 8;
    m[o..o + 8].copy_from_slice(&expiry_slot.to_le_bytes());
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

/// A parsed instruction.
#[derive(Debug, PartialEq, Eq)]
pub enum Ix<'a> {
    Open { pk_wire: &'a [u8] },
    Withdraw { lamports: u64, expiry_slot: u64, sig: &'a [u8] },
    Close { lamports: u64, expiry_slot: u64, sig: &'a [u8] },
}

pub fn parse_instruction(data: &[u8]) -> Result<Ix<'_>, ProgramError> {
    let (&tag, rest) = data.split_first().ok_or(VaultError::BadInstruction)?;
    match tag {
        0 => Ok(Ix::Open { pk_wire: rest }),
        1 | 2 => {
            if rest.len() < 18 {
                return Err(VaultError::BadInstruction.into());
            }
            let lamports = u64::from_le_bytes(rest[0..8].try_into().unwrap());
            let expiry_slot = u64::from_le_bytes(rest[8..16].try_into().unwrap());
            let sig = read_sig(&rest[16..])?;
            Ok(if tag == 1 { Ix::Withdraw { lamports, expiry_slot, sig } } else { Ix::Close { lamports, expiry_slot, sig } })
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

pub fn process_instruction(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    match parse_instruction(data)? {
        Ix::Open { pk_wire } => open(program_id, accounts, pk_wire),
        Ix::Withdraw { lamports, expiry_slot, sig } => withdraw(program_id, accounts, ACTION_WITHDRAW, lamports, expiry_slot, sig),
        Ix::Close { lamports, expiry_slot, sig } => withdraw(program_id, accounts, ACTION_CLOSE, lamports, expiry_slot, sig),
    }
}

/// The generation the next Open gets: 1 for a fresh marker, otherwise the stored value + 1.
/// `marker` is None when the generation PDA doesn't exist yet (not owned by this program).
pub fn next_generation(marker: Option<&[u8]>) -> Result<u64, ProgramError> {
    match marker {
        None => Ok(1),
        Some(d) => {
            if d.len() != GEN_LEN || d[GEN_OFF_DISC..GEN_OFF_DISC + 8] != GEN_DISCRIMINATOR {
                return Err(VaultError::BadGenerationMarker.into());
            }
            let cur = u64::from_le_bytes(d[GEN_OFF_VALUE..GEN_OFF_VALUE + 8].try_into().unwrap());
            Ok(cur.checked_add(1).ok_or(ProgramError::ArithmeticOverflow)?)
        }
    }
}

pub fn write_marker(d: &mut [u8], bump: u8, generation: u64) {
    d[GEN_OFF_DISC..GEN_OFF_DISC + 8].copy_from_slice(&GEN_DISCRIMINATOR);
    d[GEN_OFF_BUMP] = bump;
    d[GEN_OFF_VALUE..GEN_OFF_VALUE + 8].copy_from_slice(&generation.to_le_bytes());
}

pub fn write_vault(d: &mut [u8], bump: u8, hash: &[u8; 32], prepared: &[u8], generation: u64) {
    d[OFF_DISC..OFF_DISC + 8].copy_from_slice(&DISCRIMINATOR);
    d[OFF_VERSION] = VAULT_VERSION;
    d[OFF_BUMP] = bump;
    d[OFF_NONCE..OFF_NONCE + 8].copy_from_slice(&0u64.to_le_bytes());
    d[OFF_GENERATION..OFF_GENERATION + 8].copy_from_slice(&generation.to_le_bytes());
    d[OFF_PK_HASH..OFF_PK_HASH + 32].copy_from_slice(hash);
    d[OFF_PREPARED..VAULT_LEN].copy_from_slice(prepared);
}

/// Allocates + assigns a PDA to this program, topping up rent first. Works even if someone pre-funded it
/// (create_account would fail in that case).
fn create_pda<'a>(
    program_id: &Pubkey,
    payer: &AccountInfo<'a>,
    target: &AccountInfo<'a>,
    system: &AccountInfo<'a>,
    len: usize,
    seeds: &[&[u8]],
) -> ProgramResult {
    let rent = Rent::get()?.minimum_balance(len);
    let have = target.lamports();
    if have < rent {
        solana_program::program::invoke(
            &system_instruction::transfer(payer.key, target.key, rent - have),
            &[payer.clone(), target.clone(), system.clone()],
        )?;
    }
    invoke_signed(&system_instruction::allocate(target.key, len as u64), &[target.clone(), system.clone()], &[seeds])?;
    invoke_signed(&system_instruction::assign(target.key, program_id), &[target.clone(), system.clone()], &[seeds])?;
    Ok(())
}

#[inline(never)]
fn open(program_id: &Pubkey, accounts: &[AccountInfo], pk_wire: &[u8]) -> ProgramResult {
    let it = &mut accounts.iter();
    let payer = next_account_info(it)?;
    let vault = next_account_info(it)?;
    let marker = next_account_info(it)?;
    let system = next_account_info(it)?;
    if !payer.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if *system.key != system_program::ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    if !vault.is_writable || !marker.is_writable {
        return Err(VaultError::BadInstruction.into());
    }
    let prepared = prepare(pk_wire).ok_or(VaultError::BadPubkey)?;
    let hash = pubkey_hash(pk_wire);
    let (expected, bump) = Pubkey::find_program_address(&[VAULT_SEED, &hash], program_id);
    if expected != *vault.key {
        return Err(VaultError::WrongVaultAddress.into());
    }
    let (expected_marker, gen_bump) = Pubkey::find_program_address(&[GEN_SEED, &hash], program_id);
    if expected_marker != *marker.key {
        return Err(VaultError::WrongVaultAddress.into());
    }
    if vault.owner == program_id {
        return Err(VaultError::AlreadyOpen.into());
    }

    // Generation: create the marker on the first Open, otherwise bump it. It is never closed, so a
    // reopened vault always gets a generation no earlier signature was made for.
    let generation = if marker.owner == program_id {
        next_generation(Some(&marker.try_borrow_data()?[..]))?
    } else {
        let gen_seeds: &[&[u8]] = &[GEN_SEED, &hash, &[gen_bump]];
        create_pda(program_id, payer, marker, system, GEN_LEN, gen_seeds)?;
        next_generation(None)?
    };
    write_marker(&mut marker.try_borrow_mut_data()?[..], gen_bump, generation);

    let seeds: &[&[u8]] = &[VAULT_SEED, &hash, &[bump]];
    create_pda(program_id, payer, vault, system, VAULT_LEN, seeds)?;
    write_vault(&mut vault.try_borrow_mut_data()?[..], bump, &hash, &prepared[..], generation);
    msg!("qvault: opened, generation {}", generation);
    Ok(())
}

/// Every check a Withdraw/Close must pass before any lamport moves: vault layout, PDA re-derivation,
/// expiry window, and the Falcon signature over (action, recipient, amount, nonce, generation, expiry).
/// Returns the vault's current nonce. Pure over account bytes so host tests can drive it.
#[allow(clippy::too_many_arguments)]
#[inline(never)]
pub fn authorize(
    program_id: &Pubkey,
    vault_key: &Pubkey,
    recipient_key: &Pubkey,
    vault_data: &[u8],
    action: u8,
    lamports: u64,
    expiry_slot: u64,
    now_slot: u64,
    sig: &[u8],
) -> Result<u64, ProgramError> {
    if vault_data.len() != VAULT_LEN || vault_data[OFF_DISC..OFF_DISC + 8] != DISCRIMINATOR {
        return Err(VaultError::NotAVault.into());
    }
    if vault_key == recipient_key {
        return Err(VaultError::BadInstruction.into());
    }
    // Re-derive the PDA from the stored hash + bump so a look-alike account can't pass.
    let hash: [u8; 32] = vault_data[OFF_PK_HASH..OFF_PK_HASH + 32].try_into().unwrap();
    let expected = Pubkey::create_program_address(&[VAULT_SEED, &hash, &[vault_data[OFF_BUMP]]], program_id)
        .map_err(|_| VaultError::WrongVaultAddress)?;
    if expected != *vault_key {
        return Err(VaultError::WrongVaultAddress.into());
    }
    if now_slot > expiry_slot {
        return Err(VaultError::SignatureExpired.into());
    }
    if expiry_slot - now_slot > MAX_EXPIRY_SLOTS {
        return Err(VaultError::ExpiryTooFar.into());
    }
    let nonce = u64::from_le_bytes(vault_data[OFF_NONCE..OFF_NONCE + 8].try_into().unwrap());
    let generation = u64::from_le_bytes(vault_data[OFF_GENERATION..OFF_GENERATION + 8].try_into().unwrap());
    let message = withdraw_message(action, program_id, vault_key, recipient_key, lamports, nonce, generation, expiry_slot);
    if !verify_signature(sig, &message, &vault_data[OFF_PREPARED..VAULT_LEN]) {
        return Err(VaultError::BadSignature.into());
    }
    Ok(nonce)
}

/// What a signed Close may move: the exact balance it signed, or everything if it signed CLOSE_ALL.
pub fn close_amount(signed: u64, balance: u64) -> Result<u64, ProgramError> {
    if signed == CLOSE_ALL || signed == balance {
        Ok(balance)
    } else {
        Err(VaultError::CloseAmountMismatch.into())
    }
}

#[inline(never)]
fn withdraw(program_id: &Pubkey, accounts: &[AccountInfo], action: u8, lamports: u64, expiry_slot: u64, sig: &[u8]) -> ProgramResult {
    let it = &mut accounts.iter();
    let vault = next_account_info(it)?;
    let recipient = next_account_info(it)?;
    if vault.owner != program_id || !vault.is_writable || !recipient.is_writable {
        return Err(VaultError::NotAVault.into());
    }
    let now = Clock::get()?.slot;
    let nonce = authorize(program_id, vault.key, recipient.key, &vault.try_borrow_data()?[..], action, lamports, expiry_slot, now, sig)?;

    let amount = if action == ACTION_CLOSE {
        close_amount(lamports, vault.lamports())?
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
        // The generation PDA is left alone: the next Open gets generation + 1, so nothing signed for
        // this life of the vault (any nonce) verifies against the next one.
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

    fn fixture() -> serde_json::Value {
        serde_json::from_str(include_str!("../tests/fixtures/ts-client.json")).unwrap()
    }

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }

    fn hexf(v: &serde_json::Value, k: &str) -> Vec<u8> {
        unhex(v[k].as_str().unwrap())
    }

    fn err(e: VaultError) -> ProgramError {
        e.into()
    }

    /// A signed case from the fixture: (action, lamports, signature).
    fn case(v: &serde_json::Value, name: &str) -> (u8, u64, u64, Vec<u8>) {
        let c = v["cases"].as_array().unwrap().iter().find(|c| c["name"] == name).expect(name);
        (
            c["action"].as_u64().unwrap() as u8,
            c["lamports"].as_str().unwrap().parse().unwrap(),
            c["expirySlot"].as_u64().unwrap(),
            hexf(c, "signature"),
        )
    }

    /// In-memory stand-in for the two accounts, driven through the same helpers the program uses.
    struct Sim {
        program_id: Pubkey,
        vault: Pubkey,
        recipient: Pubkey,
        pk: Vec<u8>,
        marker: Option<Vec<u8>>,
        vault_data: Option<Vec<u8>>,
    }

    impl Sim {
        fn new(v: &serde_json::Value) -> Self {
            Sim {
                program_id: Pubkey::new_from_array(hexf(v, "programId").try_into().unwrap()),
                vault: Pubkey::new_from_array(hexf(v, "vault").try_into().unwrap()),
                recipient: Pubkey::new_from_array(hexf(v, "recipient").try_into().unwrap()),
                pk: hexf(v, "publicKey"),
                marker: None,
                vault_data: None,
            }
        }
        /// Mirrors `open`: bump (or create) the generation marker, write a fresh vault with nonce 0.
        fn open(&mut self) -> u64 {
            assert!(self.vault_data.is_none(), "already open");
            let gen = next_generation(self.marker.as_deref()).unwrap();
            let mut m = self.marker.take().unwrap_or_else(|| vec![0u8; GEN_LEN]);
            write_marker(&mut m, 255, gen);
            self.marker = Some(m);
            let hash = pubkey_hash(&self.pk);
            let (_, bump) = Pubkey::find_program_address(&[VAULT_SEED, &hash], &self.program_id);
            let mut d = vec![0u8; VAULT_LEN];
            write_vault(&mut d, bump, &hash, &prepare(&self.pk).unwrap()[..], gen);
            self.vault_data = Some(d);
            gen
        }
        fn auth(&self, action: u8, lamports: u64, expiry: u64, now: u64, sig: &[u8]) -> Result<u64, ProgramError> {
            authorize(&self.program_id, &self.vault, &self.recipient, self.vault_data.as_ref().unwrap(), action, lamports, expiry, now, sig)
        }
        /// Mirrors a successful withdraw: nonce + 1.
        fn withdraw(&mut self, lamports: u64, expiry: u64, now: u64, sig: &[u8]) -> Result<(), ProgramError> {
            let nonce = self.auth(ACTION_WITHDRAW, lamports, expiry, now, sig)?;
            let d = self.vault_data.as_mut().unwrap();
            d[OFF_NONCE..OFF_NONCE + 8].copy_from_slice(&(nonce + 1).to_le_bytes());
            Ok(())
        }
        /// Mirrors a successful close: amount check, then the vault is wiped (marker stays).
        fn close(&mut self, lamports: u64, balance: u64, expiry: u64, now: u64, sig: &[u8]) -> Result<u64, ProgramError> {
            self.auth(ACTION_CLOSE, lamports, expiry, now, sig)?;
            let moved = close_amount(lamports, balance)?;
            self.vault_data = None;
            Ok(moved)
        }
    }

    /// A fixture written by `npm run qvault:fixture` (noble Falcon-512, same derivation as the app).
    /// Proves the TS signer and the on-chain verifier agree on keys, message bytes and signature format.
    #[test]
    fn verifies_signature_from_ts_client() {
        let v = fixture();
        let pk = hexf(&v, "publicKey");
        let sig = hexf(&v, "signature");
        let program_id = Pubkey::new_from_array(hexf(&v, "programId").try_into().unwrap());
        let recipient = Pubkey::new_from_array(hexf(&v, "recipient").try_into().unwrap());
        let lamports = v["lamports"].as_u64().unwrap();
        let nonce = v["nonce"].as_u64().unwrap();
        let generation = v["generation"].as_u64().unwrap();
        let expiry = v["expirySlot"].as_u64().unwrap();

        assert_eq!(pubkey_hash(&pk).to_vec(), hexf(&v, "pubkeyHash"));
        let (vault, _) = Pubkey::find_program_address(&[VAULT_SEED, &pubkey_hash(&pk)], &program_id);
        assert_eq!(vault.to_bytes().to_vec(), hexf(&v, "vault"));

        let message = withdraw_message(ACTION_WITHDRAW, &program_id, &vault, &recipient, lamports, nonce, generation, expiry);
        assert_eq!(message.to_vec(), hexf(&v, "message"), "TS and Rust must sign the same bytes");

        let prepared = prepare(&pk).expect("valid pubkey");
        assert!(verify_signature(&sig, &message, &prepared[..]));
        // Any changed field must fail: nonce, amount, action, generation, expiry.
        for m in [
            withdraw_message(ACTION_WITHDRAW, &program_id, &vault, &recipient, lamports, nonce + 1, generation, expiry),
            withdraw_message(ACTION_WITHDRAW, &program_id, &vault, &recipient, lamports + 1, nonce, generation, expiry),
            withdraw_message(ACTION_CLOSE, &program_id, &vault, &recipient, lamports, nonce, generation, expiry),
            withdraw_message(ACTION_WITHDRAW, &program_id, &vault, &recipient, lamports, nonce, generation + 1, expiry),
            withdraw_message(ACTION_WITHDRAW, &program_id, &vault, &recipient, lamports, nonce, generation, expiry + 1),
        ] {
            assert!(!verify_signature(&sig, &m, &prepared[..]));
        }
        // A flipped signature byte fails.
        let mut bad = sig.clone();
        let last = bad.len() - 1;
        bad[last] ^= 1;
        assert!(!verify_signature(&bad, &message, &prepared[..]));
    }

    #[test]
    fn normal_withdraw_and_close_pass() {
        let v = fixture();
        let mut sim = Sim::new(&v);
        assert_eq!(sim.open(), 1);
        let (_, w_amt, w_exp, w_sig) = case(&v, "g1_withdraw_n0");
        sim.withdraw(w_amt, w_exp, 500, &w_sig).expect("withdraw at nonce 0");
        // Same signature again (nonce now 1) is refused.
        assert_eq!(sim.withdraw(w_amt, w_exp, 500, &w_sig), Err(err(VaultError::BadSignature)));
        let (_, c_amt, c_exp, c_sig) = case(&v, "g1_close_exact_n1");
        // The close signed the exact balance: a different balance refuses (nothing moves).
        assert_eq!(sim.clone_close_check(c_amt, c_amt + 1, c_exp, 500, &c_sig), Err(err(VaultError::CloseAmountMismatch)));
        assert_eq!(sim.close(c_amt, c_amt, c_exp, 500, &c_sig), Ok(c_amt));
        assert!(sim.vault_data.is_none());
        // The generation marker survives the close.
        assert_eq!(next_generation(sim.marker.as_deref()), Ok(2));
    }

    impl Sim {
        fn clone_close_check(&self, lamports: u64, balance: u64, expiry: u64, now: u64, sig: &[u8]) -> Result<u64, ProgramError> {
            self.auth(ACTION_CLOSE, lamports, expiry, now, sig)?;
            close_amount(lamports, balance)
        }
    }

    /// Audit H5: after Close + reopen the nonce is 0 again, but no signature from the old life verifies.
    #[test]
    fn replay_after_reopen_is_rejected() {
        let v = fixture();
        let mut sim = Sim::new(&v);
        sim.open();
        let (_, w_amt, w_exp, w_sig) = case(&v, "g1_withdraw_n0");
        let (_, c_amt, c_exp, c_sig) = case(&v, "g1_close_exact_n1");
        sim.withdraw(w_amt, w_exp, 500, &w_sig).unwrap();
        sim.close(c_amt, c_amt, c_exp, 500, &c_sig).unwrap();

        assert_eq!(sim.open(), 2, "reopen gets a new generation");
        let d = sim.vault_data.as_ref().unwrap();
        assert_eq!(u64::from_le_bytes(d[OFF_NONCE..OFF_NONCE + 8].try_into().unwrap()), 0, "nonce restarts at 0");

        // Old withdraw (nonce 0, generation 1) at the reset nonce 0, still inside its expiry: refused.
        assert_eq!(sim.withdraw(w_amt, w_exp, 500, &w_sig), Err(err(VaultError::BadSignature)));
        // Get to nonce 1 legitimately, then the old close (nonce 1, generation 1): refused.
        let (_, w2_amt, w2_exp, w2_sig) = case(&v, "g2_withdraw_n0");
        sim.withdraw(w2_amt, w2_exp, 1_500, &w2_sig).expect("fresh generation-2 withdraw passes");
        assert_eq!(sim.close(c_amt, c_amt, c_exp, 900, &c_sig), Err(err(VaultError::BadSignature)));
        assert!(sim.vault_data.is_some(), "vault untouched");

        // An explicit, freshly signed CLOSE_ALL for generation 2 sweeps whatever is there.
        let (_, ca_amt, ca_exp, ca_sig) = case(&v, "g2_close_all_n1");
        assert_eq!(ca_amt, CLOSE_ALL);
        assert_eq!(sim.close(ca_amt, 777, ca_exp, 1_500, &ca_sig), Ok(777));
        assert_eq!(next_generation(sim.marker.as_deref()), Ok(3));
    }

    #[test]
    fn expired_or_far_future_expiry_is_rejected() {
        let v = fixture();
        let mut sim = Sim::new(&v);
        sim.open();
        let (_, amt, exp, sig) = case(&v, "g1_withdraw_n0");
        assert_eq!(exp, 1_000);
        // One slot past expiry: refused, nonce unchanged.
        assert_eq!(sim.auth(ACTION_WITHDRAW, amt, exp, exp + 1, &sig), Err(err(VaultError::SignatureExpired)));
        // Lying about the expiry in the instruction doesn't help: it is signed.
        assert_eq!(sim.auth(ACTION_WITHDRAW, amt, exp + 100, exp + 1, &sig), Err(err(VaultError::BadSignature)));
        // Exactly at the expiry slot it still passes.
        assert_eq!(sim.auth(ACTION_WITHDRAW, amt, exp, exp, &sig), Ok(0));
        // Expired close is refused too.
        let (_, c_amt, c_exp, c_sig) = case(&v, "g1_close_exact_n1");
        sim.withdraw(amt, exp, 500, &sig).unwrap();
        assert_eq!(sim.close(c_amt, c_amt, c_exp, c_exp + 1, &c_sig), Err(err(VaultError::SignatureExpired)));
        assert!(sim.vault_data.is_some());

        // Expiry further ahead than MAX_EXPIRY_SLOTS: refused; at the edge of the window: passes.
        sim.close(c_amt, c_amt, c_exp, 500, &c_sig).unwrap();
        sim.open();
        let (_, amt2, exp2, sig2) = case(&v, "g2_withdraw_n0");
        assert_eq!(sim.auth(ACTION_WITHDRAW, amt2, exp2, exp2 - MAX_EXPIRY_SLOTS - 1, &sig2), Err(err(VaultError::ExpiryTooFar)));
        assert_eq!(sim.auth(ACTION_WITHDRAW, amt2, exp2, exp2 - MAX_EXPIRY_SLOTS, &sig2), Ok(0));
    }

    #[test]
    fn close_binds_amount() {
        assert_eq!(close_amount(5, 5), Ok(5));
        assert_eq!(close_amount(5, 6), Err(err(VaultError::CloseAmountMismatch)));
        assert_eq!(close_amount(6, 5), Err(err(VaultError::CloseAmountMismatch)));
        assert_eq!(close_amount(0, 5), Err(err(VaultError::CloseAmountMismatch)), "old amount-0 close no longer sweeps");
        assert_eq!(close_amount(CLOSE_ALL, 9), Ok(9));
        // A withdraw signature can't be used as a close for the same amount, and vice versa.
        let v = fixture();
        let mut sim = Sim::new(&v);
        sim.open();
        let (_, amt, exp, sig) = case(&v, "g1_withdraw_n0");
        assert_eq!(sim.auth(ACTION_CLOSE, amt, exp, 500, &sig), Err(err(VaultError::BadSignature)));
    }

    #[test]
    fn generation_marker_rules() {
        assert_eq!(next_generation(None), Ok(1));
        let mut m = vec![0u8; GEN_LEN];
        write_marker(&mut m, 1, 41);
        assert_eq!(next_generation(Some(&m)), Ok(42));
        assert_eq!(next_generation(Some(&m[..GEN_LEN - 1])), Err(err(VaultError::BadGenerationMarker)));
        let mut bad = m.clone();
        bad[0] ^= 1;
        assert_eq!(next_generation(Some(&bad)), Err(err(VaultError::BadGenerationMarker)));
        write_marker(&mut m, 1, u64::MAX);
        assert_eq!(next_generation(Some(&m)), Err(ProgramError::ArithmeticOverflow));
    }

    #[test]
    fn parses_instructions() {
        let sig = [0x39u8; 10];
        let mut w = vec![1u8];
        w.extend_from_slice(&7u64.to_le_bytes());
        w.extend_from_slice(&99u64.to_le_bytes());
        w.extend_from_slice(&(sig.len() as u16).to_le_bytes());
        w.extend_from_slice(&sig);
        assert_eq!(parse_instruction(&w), Ok(Ix::Withdraw { lamports: 7, expiry_slot: 99, sig: &sig }));
        let mut c = w.clone();
        c[0] = 2;
        assert_eq!(parse_instruction(&c), Ok(Ix::Close { lamports: 7, expiry_slot: 99, sig: &sig }));
        // Old v1 close layout (no amount/expiry) is refused.
        let mut old = vec![2u8];
        old.extend_from_slice(&(sig.len() as u16).to_le_bytes());
        old.extend_from_slice(&sig);
        assert_eq!(parse_instruction(&old), Err(err(VaultError::BadInstruction)));
        w.push(0);
        assert_eq!(parse_instruction(&w), Err(err(VaultError::BadInstruction)));
        assert_eq!(parse_instruction(&[9]), Err(err(VaultError::BadInstruction)));
    }

    #[test]
    fn rejects_malformed_inputs() {
        assert!(prepare(&[0u8; 10]).is_none());
        assert!(!verify_signature(&[], b"x", &[0u8; FALCON_512_PREPARED_PUBKEY_LEN]));
        assert!(!verify_signature(&[0u8; 667], b"x", &[0u8; FALCON_512_PREPARED_PUBKEY_LEN]));
        assert_eq!(VAULT_LEN, 1088);
        assert_eq!(OFF_PREPARED % 2, 0);
        assert_eq!(DOMAIN.len(), 19);
        assert_eq!(MESSAGE_LEN, 149);
    }
}
