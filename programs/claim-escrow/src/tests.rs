// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
//! Adversarial host tests for the planner and the transactional applier.
//! They do not execute CPIs. `execute` is covered only by `cargo check`.

use std::collections::BTreeMap;

use crate::apply::{apply, Account, Bank};
use crate::error::EscrowError;
use crate::ids::{self, DEVNET_USDC, MAINNET_USDC, TOKEN_2022_PROGRAM, TOKEN_PROGRAM};
use crate::layout::{
    self, derive_ata, derive_marker, derive_state, minimum_balance, pack_empty_token, pack_marker, secret_hash, unpack_state, MARKER_LEN, STATE_LEN, TOKEN_LEN,
};
use crate::plan::{ops, plan, AccountRead, Op, Planned};
use crate::ID;

const NOW: i64 = 1_700_000_000;
const AMOUNT: u64 = 250_000;
const PAYER_SOL: u64 = 50_000_000;
const SOURCE_TOKENS: u64 = 1_000_000;

fn rent_of(len: u64) -> u64 {
    minimum_balance(3_480, 2.0, len).unwrap()
}

struct View {
    key: [u8; 32],
    owner: [u8; 32],
    lamports: u64,
    data: Vec<u8>,
    signer: bool,
    writable: bool,
}

impl AccountRead for View {
    fn key(&self) -> &[u8; 32] { &self.key }
    fn owner(&self) -> &[u8; 32] { &self.owner }
    fn lamports(&self) -> u64 { self.lamports }
    fn data(&self) -> &[u8] { &self.data }
    fn is_signer(&self) -> bool { self.signer }
    fn is_writable(&self) -> bool { self.writable }
}

struct World {
    bank: Bank,
    dep: [u8; 32],
    payer: [u8; 32],
    claimant: [u8; 32],
    claim_id: [u8; 32],
    secret: [u8; 32],
    now: i64,
    expiry: i64,
    amount: u64,
}

fn key(byte: u8) -> [u8; 32] {
    [byte; 32]
}

fn clock_data(now: i64) -> Vec<u8> {
    let mut data = vec![0u8; 40];
    data[32..40].copy_from_slice(&now.to_le_bytes());
    data
}

fn rent_data() -> Vec<u8> {
    let mut data = vec![0u8; 17];
    data[0..8].copy_from_slice(&3_480u64.to_le_bytes());
    data[8..16].copy_from_slice(&2.0f64.to_le_bytes());
    data[16] = 50;
    data
}

fn mint_data(decimals: u8, initialized: bool, freeze: bool) -> Vec<u8> {
    let mut data = vec![0u8; layout::MINT_LEN];
    data[44] = decimals;
    data[45] = u8::from(initialized);
    if freeze {
        data[46..50].copy_from_slice(&1u32.to_le_bytes());
        data[50..82].copy_from_slice(&[9u8; 32]);
    }
    data
}

fn token_account(owner: &[u8; 32], amount: u64) -> Vec<u8> {
    let mut data = pack_empty_token(&DEVNET_USDC, owner).to_vec();
    data[64..72].copy_from_slice(&amount.to_le_bytes());
    data
}

impl World {
    fn new() -> Self {
        let dep = key(0x11);
        let payer = key(0x22);
        let claimant = key(0x33);
        let claim_id = key(0x44);
        let mut bank = Bank { accounts: BTreeMap::new() };
        bank.accounts.insert(payer, Account { owner: ids::SYSTEM_PROGRAM, lamports: PAYER_SOL, data: Vec::new() });
        bank.accounts.insert(claimant, Account { owner: ids::SYSTEM_PROGRAM, lamports: 5_000_000, data: Vec::new() });
        bank.accounts.insert(
            derive_ata(&dep, &DEVNET_USDC),
            Account { owner: TOKEN_PROGRAM, lamports: rent_of(TOKEN_LEN as u64), data: token_account(&dep, SOURCE_TOKENS) },
        );
        bank.accounts.insert(
            derive_ata(&claimant, &DEVNET_USDC),
            Account { owner: TOKEN_PROGRAM, lamports: rent_of(TOKEN_LEN as u64), data: token_account(&claimant, 0) },
        );
        bank.accounts.insert(DEVNET_USDC, Account { owner: TOKEN_PROGRAM, lamports: 1_000_000, data: mint_data(6, true, true) });
        bank.accounts.insert(ids::CLOCK_SYSVAR, Account { owner: ids::SYSVAR_OWNER, lamports: 1, data: clock_data(NOW) });
        bank.accounts.insert(ids::RENT_SYSVAR, Account { owner: ids::SYSVAR_OWNER, lamports: 1, data: rent_data() });
        let mut secret = [0u8; 32];
        for (i, byte) in secret.iter_mut().enumerate() {
            *byte = 0x80 + i as u8;
        }
        Self { bank, dep, payer, claimant, claim_id, secret, now: NOW, expiry: NOW + 3_600, amount: AMOUNT }
    }

    fn aliased_payer(mut self) -> Self {
        // Depositor pays the rent. One SOL balance, two account metas.
        let source = self.bank.accounts.remove(&derive_ata(&self.dep, &DEVNET_USDC)).unwrap();
        self.dep = self.payer;
        self.bank.accounts.insert(derive_ata(&self.dep, &DEVNET_USDC), Account { data: token_account(&self.dep, SOURCE_TOKENS), ..source });
        self
    }

    fn view(&self, key: [u8; 32], signer: bool, writable: bool) -> View {
        match self.bank.accounts.get(&key) {
            Some(account) => View { key, owner: account.owner, lamports: account.lamports, data: account.data.clone(), signer, writable },
            None => View { key, owner: ids::SYSTEM_PROGRAM, lamports: 0, data: Vec::new(), signer, writable },
        }
    }

    fn open_views(&self) -> Vec<View> {
        let (state, _) = derive_state(&ID.to_bytes(), &self.dep, &self.claim_id);
        let (marker, _) = derive_marker(&ID.to_bytes(), &self.dep, &self.claim_id);
        vec![
            self.view(self.dep, true, true),
            self.view(self.payer, true, true),
            self.view(derive_ata(&self.dep, &DEVNET_USDC), false, true),
            self.view(DEVNET_USDC, false, false),
            self.view(state, false, true),
            self.view(marker, false, true),
            self.view(derive_ata(&state, &DEVNET_USDC), false, true),
            self.view(TOKEN_PROGRAM, false, false),
            self.view(ids::ATA_PROGRAM, false, false),
            self.view(ids::SYSTEM_PROGRAM, false, false),
            self.view(ids::CLOCK_SYSVAR, false, false),
            self.view(ids::RENT_SYSVAR, false, false),
        ]
    }

    fn open_ix(&self) -> Vec<u8> {
        let mut data = vec![0u8; layout::OPEN_IX_LEN];
        data[1..33].copy_from_slice(&self.claim_id);
        data[33..65].copy_from_slice(&secret_hash(&self.secret));
        data[65..73].copy_from_slice(&self.amount.to_le_bytes());
        data[73..81].copy_from_slice(&self.expiry.to_le_bytes());
        data
    }

    fn settle_views(&self, actor: [u8; 32], dest_owner: [u8; 32]) -> Vec<View> {
        // Views come from the world keys, not from a successful unpack. A closed or
        // corrupt state must reach `plan()` so the error is StalePda / Status, not a panic.
        let state_key = derive_state(&ID.to_bytes(), &self.dep, &self.claim_id).0;
        let marker_key = derive_marker(&ID.to_bytes(), &self.dep, &self.claim_id).0;
        vec![
            self.view(actor, true, true),
            self.view(state_key, false, true),
            {
                let mut marker = self.view(marker_key, false, false);
                marker.writable = false;
                marker
            },
            self.view(derive_ata(&state_key, &DEVNET_USDC), false, true),
            self.view(derive_ata(&dest_owner, &DEVNET_USDC), false, true),
            self.view(DEVNET_USDC, false, false),
            self.view(self.payer, false, true),
            self.view(TOKEN_PROGRAM, false, false),
            self.view(ids::CLOCK_SYSVAR, false, false),
        ]
    }

    fn plan_open_views(&self, views: &[View]) -> Result<Planned, EscrowError> {
        let refs: Vec<&dyn AccountRead> = views.iter().map(|view| view as &dyn AccountRead).collect();
        plan(&ID.to_bytes(), &self.open_ix(), &refs)
    }

    fn plan_open(&self) -> Result<Planned, EscrowError> {
        self.plan_open_views(&self.open_views())
    }

    fn open(&mut self) -> Planned {
        let planned = self.plan_open().expect("open");
        apply(&mut self.bank, &planned).expect("apply open");
        planned
    }

    fn plan_claim(&self, actor: [u8; 32], secret: [u8; 32]) -> Result<Planned, EscrowError> {
        let views = self.settle_views(actor, actor);
        let refs: Vec<&dyn AccountRead> = views.iter().map(|view| view as &dyn AccountRead).collect();
        let mut ix = vec![1u8];
        ix.extend_from_slice(&secret);
        plan(&ID.to_bytes(), &ix, &refs)
    }

    fn plan_reclaim(&self) -> Result<Planned, EscrowError> {
        let views = self.settle_views(self.dep, self.dep);
        let refs: Vec<&dyn AccountRead> = views.iter().map(|view| view as &dyn AccountRead).collect();
        plan(&ID.to_bytes(), &[2], &refs)
    }

    fn claim(&mut self) -> Planned {
        let planned = self.plan_claim(self.claimant, self.secret).expect("claim");
        apply(&mut self.bank, &planned).expect("apply claim");
        planned
    }

    fn reclaim(&mut self) -> Planned {
        let planned = self.plan_reclaim().expect("reclaim");
        apply(&mut self.bank, &planned).expect("apply reclaim");
        planned
    }

    fn set_now(&mut self, now: i64) {
        self.now = now;
        self.bank.accounts.get_mut(&ids::CLOCK_SYSVAR).unwrap().data = clock_data(now);
    }
}

fn ops_of(planned: &Planned) -> Vec<Op> {
    ops(planned).into_iter().flatten().collect()
}

fn assert_same(before: &Bank, after: &Bank) {
    assert_eq!(before, after);
}

#[test]
fn rent_formula_matches_solana_truncation() {
    assert_eq!(rent_of(STATE_LEN as u64), 2_477_760);
    assert_eq!(rent_of(MARKER_LEN as u64), 1_002_240);
    assert_eq!(rent_of(TOKEN_LEN as u64), 2_039_280);
}

#[test]
fn secret_hash_domain_separated_vector() {
    let hash = secret_hash(&[0x11; 32]);
    assert_eq!(hex(&hash), "2174117ec1e98d8d0c3feb5248468e18de03016df47ba4af30838a99c193218d");
    assert_ne!(hash, solana_program::hash::hash(&[0x11; 32]).to_bytes());
}

#[test]
fn open_claim_is_atomic_and_returns_rent_to_payer_not_claimant() {
    let mut world = World::new();
    let claimant_sol = world.bank.lamports(&world.claimant);
    let source = derive_ata(&world.dep, &DEVNET_USDC);
    let planned = world.open();
    let Planned::Open(plan) = &planned else { panic!("open") };
    let ops = ops_of(&planned);
    assert_eq!(
        ops,
        vec![
            Op::TopUp { from: world.payer, to: plan.auth.marker, min_lamports: rent_of(MARKER_LEN as u64) },
            Op::TopUp { from: world.payer, to: plan.auth.state, min_lamports: rent_of(STATE_LEN as u64) },
            Op::TopUp { from: world.payer, to: plan.auth.vault, min_lamports: rent_of(TOKEN_LEN as u64) },
            Op::InitMarker,
            Op::InitState,
            Op::InitAta,
            Op::Transfer { amount: AMOUNT },
        ]
    );
    assert_eq!(world.bank.token_amount(&source), SOURCE_TOKENS - AMOUNT);
    assert_eq!(world.bank.token_amount(&plan.auth.vault), AMOUNT);
    let state = unpack_state(&world.bank.accounts.get(&plan.auth.state).unwrap().data).unwrap();
    assert_eq!(state.rent_payer, world.payer);
    assert_eq!(state.depositor, world.dep);
    assert_eq!(state.amount, AMOUNT);
    assert!(world.bank.accounts.get(&plan.auth.state).unwrap().data.windows(32).all(|window| window != world.secret));
    assert_eq!(world.bank.lamports(&world.payer), PAYER_SOL - rent_of(MARKER_LEN as u64) - rent_of(STATE_LEN as u64) - rent_of(TOKEN_LEN as u64));

    let settle = world.claim();
    assert_eq!(
        ops_of(&settle),
        vec![Op::Transfer { amount: AMOUNT }, Op::CloseVault, Op::CloseState]
    );
    let claimant_ata = derive_ata(&world.claimant, &DEVNET_USDC);
    assert_eq!(world.bank.token_amount(&claimant_ata), AMOUNT);
    assert_eq!(world.bank.token_amount(&source), SOURCE_TOKENS - AMOUNT);
    assert_eq!(world.bank.lamports(&world.claimant), claimant_sol);
    assert_eq!(world.bank.lamports(&world.payer), PAYER_SOL - rent_of(MARKER_LEN as u64));
    assert_eq!(world.bank.lamports(&plan.auth.state), 0);
    assert!(world.bank.accounts.get(&plan.auth.state).unwrap().data.is_empty());
    assert_eq!(world.bank.accounts.get(&plan.auth.marker).unwrap().owner, ID.to_bytes());
    assert_eq!(world.bank.lamports(&plan.auth.marker), rent_of(MARKER_LEN as u64));
}

#[test]
fn reclaim_before_and_after_expiry_returns_usdc_to_depositor() {
    for jump in [0, 3_600] {
        let mut world = World::new();
        world.open();
        world.set_now(NOW + jump);
        let source = derive_ata(&world.dep, &DEVNET_USDC);
        world.reclaim();
        assert_eq!(world.bank.token_amount(&source), SOURCE_TOKENS);
        assert_eq!(world.bank.lamports(&world.payer), PAYER_SOL - rent_of(MARKER_LEN as u64));
        assert_eq!(world.bank.lamports(&world.claimant), 5_000_000);
    }
}

#[test]
fn claim_expiry_is_exclusive_and_reclaim_still_works() {
    let mut world = World::new();
    world.expiry = NOW + 60;
    world.open();
    world.set_now(NOW + 59);
    assert!(world.plan_claim(world.claimant, world.secret).is_ok());
    world.set_now(NOW + 60);
    let before = world.bank.clone();
    assert_eq!(world.plan_claim(world.claimant, world.secret).unwrap_err(), EscrowError::Expired);
    assert_same(&before, &world.bank);
    world.reclaim();
    assert_eq!(world.bank.token_amount(&derive_ata(&world.dep, &DEVNET_USDC)), SOURCE_TOKENS);
}

#[test]
fn failed_claim_and_failed_open_move_nothing() {
    let mut world = World::new();
    let before = world.bank.clone();
    assert_eq!(world.plan_open().and_then(|_planned| {
        world.amount = 0;
        let err = world.plan_open().unwrap_err();
        world.amount = AMOUNT;
        Err::<(), _>(err)
    }).unwrap_err(), EscrowError::ZeroAmount);
    // The zero-amount attempt above rebuilt the ix; bank must still be the original.
    assert_same(&before, &world.bank);

    world.open();
    let opened = world.bank.clone();
    assert_eq!(world.plan_claim(world.claimant, [0x22; 32]).unwrap_err(), EscrowError::BadSecret);
    assert!(world.plan_claim(world.dep, world.secret).is_ok(), "the depositor can claim with the bearer secret; it is not a signature");
    assert_same(&opened, &world.bank);
}

#[test]
fn bearer_secret_front_run_pays_exactly_once() {
    // Intended and unmitigated: whoever lands the secret first takes the USDC.
    let mut world = World::new();
    world.open();
    let attacker = key(0x55);
    world.bank.accounts.insert(
        derive_ata(&attacker, &DEVNET_USDC),
        Account { owner: TOKEN_PROGRAM, lamports: rent_of(TOKEN_LEN as u64), data: token_account(&attacker, 0) },
    );
    let planned = world.plan_claim(attacker, world.secret).expect("front-run plans");
    apply(&mut world.bank, &planned).unwrap();
    assert_eq!(world.bank.token_amount(&derive_ata(&attacker, &DEVNET_USDC)), AMOUNT);
    let before = world.bank.clone();
    assert_eq!(world.plan_claim(world.claimant, world.secret).unwrap_err(), EscrowError::StalePda);
    assert_same(&before, &world.bank);
    assert_eq!(world.bank.token_amount(&derive_ata(&world.claimant, &DEVNET_USDC)), 0);
}

#[test]
fn stale_claim_id_cannot_be_reopened_or_double_settled() {
    let mut world = World::new();
    world.open();
    let before = world.bank.clone();
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::AlreadyUsed);
    assert_same(&before, &world.bank);
    world.claim();
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::AlreadyUsed);
    assert_eq!(world.plan_claim(world.claimant, world.secret).unwrap_err(), EscrowError::StalePda);
    assert_eq!(world.plan_reclaim().unwrap_err(), EscrowError::StalePda);

    // A second id for the same depositor is a different PDA and still works.
    world.claim_id = key(0x66);
    world.open();
    assert_eq!(world.bank.token_amount(&derive_ata(&derive_state(&ID.to_bytes(), &world.dep, &world.claim_id).0, &DEVNET_USDC)), AMOUNT);
}

#[test]
fn prefunded_state_returns_donation_to_rent_payer_and_dirty_pdas_are_rejected() {
    let mut world = World::new();
    let (state, _) = derive_state(&ID.to_bytes(), &world.dep, &world.claim_id);
    world.bank.accounts.insert(state, Account { owner: ids::SYSTEM_PROGRAM, lamports: rent_of(STATE_LEN as u64) + 12_345, data: Vec::new() });
    world.open();
    assert_eq!(world.bank.lamports(&state), rent_of(STATE_LEN as u64) + 12_345);
    let claimant_sol = world.bank.lamports(&world.claimant);
    world.claim();
    assert_eq!(world.bank.lamports(&world.payer), PAYER_SOL - rent_of(MARKER_LEN as u64) + rent_of(STATE_LEN as u64) + 12_345);
    assert_eq!(world.bank.lamports(&world.claimant), claimant_sol);
    assert_eq!(world.bank.lamports(&state), 0);

    let mut dirty = World::new();
    let (state, _) = derive_state(&ID.to_bytes(), &dirty.dep, &dirty.claim_id);
    dirty.bank.accounts.insert(state, Account { owner: ids::SYSTEM_PROGRAM, lamports: 10, data: vec![1, 2, 3] });
    let before = dirty.bank.clone();
    assert_eq!(dirty.plan_open().unwrap_err(), EscrowError::StalePda);
    assert_same(&before, &dirty.bank);

    dirty.bank.accounts.insert(state, Account { owner: TOKEN_PROGRAM, lamports: 10, data: Vec::new() });
    assert_eq!(dirty.plan_open().unwrap_err(), EscrowError::StalePda);

    let (marker, bump) = derive_marker(&ID.to_bytes(), &dirty.dep, &dirty.claim_id);
    dirty.bank.accounts.remove(&state);
    dirty.bank.accounts.insert(marker, Account { owner: ID.to_bytes(), lamports: rent_of(MARKER_LEN as u64), data: pack_marker(bump).to_vec() });
    assert_eq!(dirty.plan_open().unwrap_err(), EscrowError::AlreadyUsed);
}

#[test]
fn stale_vault_ata_is_not_swept_or_reset() {
    let mut world = World::new();
    let (state, _) = derive_state(&ID.to_bytes(), &world.dep, &world.claim_id);
    let vault = derive_ata(&state, &DEVNET_USDC);
    world.bank.accounts.insert(vault, Account { owner: TOKEN_PROGRAM, lamports: rent_of(TOKEN_LEN as u64), data: token_account(&state, 1) });
    let before = world.bank.clone();
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::StaleAta);
    assert_eq!(world.bank.token_amount(&vault), 1);
    assert_same(&before, &world.bank);

    // Prefunded empty system account is also refused (ATA-program behavior is unproven).
    world.bank.accounts.insert(vault, Account { owner: ids::SYSTEM_PROGRAM, lamports: 99, data: Vec::new() });
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::StaleAta);
    assert_eq!(world.bank.lamports(&vault), 99);

    // A canonical empty ATA is reused and the payer is not charged for it again.
    world.bank.accounts.insert(vault, Account { owner: TOKEN_PROGRAM, lamports: rent_of(TOKEN_LEN as u64), data: token_account(&state, 0) });
    world.open();
    assert_eq!(world.bank.lamports(&world.payer), PAYER_SOL - rent_of(MARKER_LEN as u64) - rent_of(STATE_LEN as u64));
    assert_eq!(world.bank.token_amount(&vault), AMOUNT);
}

#[test]
fn strict_usdc_mint_and_ata_checks() {
    let world = World::new();
    let mut views = world.open_views();
    views[3].key = MAINNET_USDC;
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::MintMismatch);

    let mut views = world.open_views();
    views[3].owner = TOKEN_2022_PROGRAM;
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::TokenProgram);

    let mut views = world.open_views();
    views[3].data = mint_data(9, true, false);
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::Decimals);

    let mut views = world.open_views();
    views[3].data = mint_data(6, false, false);
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::MintMismatch);

    let mut views = world.open_views();
    views[7].key = TOKEN_2022_PROGRAM;
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::TokenProgram);

    // Freeze authority is allowed: devnet USDC has one. A mint with it still opens.
    let mut views = world.open_views();
    views[3].data = mint_data(6, true, true);
    assert!(world.plan_open_views(&views).is_ok());

    let mut views = world.open_views();
    views[2].key = key(0x99);
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::BadSeeds);

    let mut world = World::new();
    let source = derive_ata(&world.dep, &DEVNET_USDC);
    world.bank.accounts.get_mut(&source).unwrap().data[108] = 2;
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::Frozen);

    world.bank.accounts.get_mut(&source).unwrap().data = token_account(&world.claimant, SOURCE_TOKENS);
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::OwnerMismatch);

    world.bank.accounts.get_mut(&source).unwrap().data = token_account(&world.dep, AMOUNT - 1);
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::InsufficientTokens);
}

#[test]
fn vault_delegate_close_authority_native_and_dest_substitution_fail_closed() {
    let mut world = World::new();
    world.open();
    let state = derive_state(&ID.to_bytes(), &world.dep, &world.claim_id).0;
    let vault = derive_ata(&state, &DEVNET_USDC);

    let mut delegated = world.bank.clone();
    delegated.accounts.get_mut(&vault).unwrap().data[72..76].copy_from_slice(&1u32.to_le_bytes());
    world.bank = delegated.clone();
    assert_eq!(world.plan_claim(world.claimant, world.secret).unwrap_err(), EscrowError::Delegate);
    assert_eq!(world.plan_reclaim().unwrap_err(), EscrowError::Delegate);
    assert_same(&delegated, &world.bank);

    world.bank.accounts.get_mut(&vault).unwrap().data = token_account(&state, AMOUNT);
    world.bank.accounts.get_mut(&vault).unwrap().data[129..133].copy_from_slice(&1u32.to_le_bytes());
    assert_eq!(world.plan_claim(world.claimant, world.secret).unwrap_err(), EscrowError::CloseAuthority);

    world.bank.accounts.get_mut(&vault).unwrap().data = token_account(&state, AMOUNT);
    world.bank.accounts.get_mut(&vault).unwrap().data[109..113].copy_from_slice(&1u32.to_le_bytes());
    assert_eq!(world.plan_claim(world.claimant, world.secret).unwrap_err(), EscrowError::Native);

    world.bank.accounts.get_mut(&vault).unwrap().data = token_account(&world.dep, AMOUNT);
    assert_eq!(world.plan_claim(world.claimant, world.secret).unwrap_err(), EscrowError::OwnerMismatch);

    world.bank.accounts.get_mut(&vault).unwrap().data = token_account(&state, AMOUNT);
    let mut views = world.settle_views(world.claimant, world.claimant);
    views[4].key = derive_ata(&world.dep, &DEVNET_USDC);
    let refs: Vec<&dyn AccountRead> = views.iter().map(|view| view as &dyn AccountRead).collect();
    let mut ix = vec![1u8];
    ix.extend_from_slice(&world.secret);
    assert_eq!(plan(&ID.to_bytes(), &ix, &refs).unwrap_err(), EscrowError::BadSeeds);

    views[4].key = derive_ata(&world.claimant, &DEVNET_USDC);
    views[6].key = world.claimant;
    let refs: Vec<&dyn AccountRead> = views.iter().map(|view| view as &dyn AccountRead).collect();
    assert_eq!(plan(&ID.to_bytes(), &ix, &refs).unwrap_err(), EscrowError::OwnerMismatch);

    // Token-2022 derivation of the destination is not the canonical ATA.
    let (wrong, _) = solana_program::pubkey::Pubkey::find_program_address(
        &[&world.claimant, &TOKEN_2022_PROGRAM, &DEVNET_USDC],
        &solana_program::pubkey::Pubkey::new_from_array(ids::ATA_PROGRAM),
    );
    views[6].key = world.payer;
    views[4].key = wrong.to_bytes();
    let refs: Vec<&dyn AccountRead> = views.iter().map(|view| view as &dyn AccountRead).collect();
    assert_eq!(plan(&ID.to_bytes(), &ix, &refs).unwrap_err(), EscrowError::BadSeeds);
}

#[test]
fn rent_payer_rules_and_alias() {
    let mut world = World::new();
    let mut views = world.open_views();
    views[1].signer = false;
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::NotSigner);
    views[1].signer = true;
    views[0].signer = false;
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::NotSigner);
    views[0].signer = true;
    views[4].writable = false;
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::NotWritable);

    world.bank.accounts.get_mut(&world.payer).unwrap().lamports = 10;
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::InsufficientLamports);
    world.bank.accounts.get_mut(&world.payer).unwrap().lamports = PAYER_SOL;

    world.open();
    let mut views = world.settle_views(world.claimant, world.claimant);
    assert!(!views[6].signer, "rent payer must not be required to sign the claim");
    views[0].signer = false;
    let refs: Vec<&dyn AccountRead> = views.iter().map(|view| view as &dyn AccountRead).collect();
    let mut ix = vec![1u8];
    ix.extend_from_slice(&world.secret);
    assert_eq!(plan(&ID.to_bytes(), &ix, &refs).unwrap_err(), EscrowError::NotSigner);

    views[0].signer = true;
    views[2].writable = true;
    let refs: Vec<&dyn AccountRead> = views.iter().map(|view| view as &dyn AccountRead).collect();
    assert_eq!(plan(&ID.to_bytes(), &ix, &refs).unwrap_err(), EscrowError::BadAccounts);

    let mut reclaim = world.settle_views(world.payer, world.dep);
    // Payer is not the depositor, so they cannot reclaim even though they funded rent.
    let refs: Vec<&dyn AccountRead> = reclaim.iter().map(|view| view as &dyn AccountRead).collect();
    assert_eq!(plan(&ID.to_bytes(), &[2], &refs).unwrap_err(), EscrowError::OwnerMismatch);
    reclaim[0] = world.view(world.dep, true, true);
    let before = world.bank.clone();
    world.reclaim();
    assert_ne!(before, world.bank);

    let mut aliased = World::new().aliased_payer();
    let payer_before = aliased.bank.lamports(&aliased.payer);
    aliased.open();
    assert_eq!(aliased.bank.lamports(&aliased.payer), payer_before - rent_of(MARKER_LEN as u64) - rent_of(STATE_LEN as u64) - rent_of(TOKEN_LEN as u64));
    aliased.reclaim();
    assert_eq!(aliased.bank.lamports(&aliased.payer), payer_before - rent_of(MARKER_LEN as u64));
    assert_eq!(aliased.bank.token_amount(&derive_ata(&aliased.dep, &DEVNET_USDC)), SOURCE_TOKENS);
}

#[test]
fn expiry_window_instruction_shape_clock_and_amount_edges() {
    let mut world = World::new();
    world.expiry = NOW + 59;
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::ExpiryWindow);
    world.expiry = NOW + layout::MAX_EXPIRY_SECS;
    assert!(world.plan_open().is_ok());
    world.expiry = NOW + layout::MAX_EXPIRY_SECS + 1;
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::ExpiryWindow);
    world.expiry = NOW + 3_600;

    world.claim_id = [0u8; 32];
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::ClaimId);
    world.claim_id = key(0x44);
    let mut ix = world.open_ix();
    ix[33..65].fill(0);
    let views = world.open_views();
    let refs: Vec<&dyn AccountRead> = views.iter().map(|view| view as &dyn AccountRead).collect();
    assert_eq!(plan(&ID.to_bytes(), &ix, &refs).unwrap_err(), EscrowError::BadSecret);

    let mut ix = world.open_ix();
    ix.push(0);
    let views = world.open_views();
    let refs: Vec<&dyn AccountRead> = views.iter().map(|view| view as &dyn AccountRead).collect();
    assert_eq!(plan(&ID.to_bytes(), &ix, &refs).unwrap_err(), EscrowError::BadInstruction);
    assert_eq!(plan(&ID.to_bytes(), &[9], &refs).unwrap_err(), EscrowError::BadInstruction);
    let wrong_program = key(0xab);
    assert_eq!(plan(&wrong_program, &world.open_ix(), &refs).unwrap_err(), EscrowError::NotPrototype);

    let mut views = world.open_views();
    views[10].key = key(0x01);
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::BadClock);
    views[10].key = ids::CLOCK_SYSVAR;
    views[10].data = vec![0u8; 8];
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::BadClock);
    views[10].data = clock_data(-1i64);
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::BadClock);
    views[10].data = clock_data(NOW);
    views[11].data.truncate(4);
    assert_eq!(world.plan_open_views(&views).unwrap_err(), EscrowError::BadRent);

    world.amount = u64::MAX;
    assert_eq!(world.plan_open().unwrap_err(), EscrowError::InsufficientTokens);
    world.amount = AMOUNT;

    // Donated vault tokens are swept to the claimant. A short vault is refused and not closed.
    world.open();
    let vault = derive_ata(&derive_state(&ID.to_bytes(), &world.dep, &world.claim_id).0, &DEVNET_USDC);
    world.bank.accounts.get_mut(&vault).unwrap().data[64..72].copy_from_slice(&(AMOUNT + 7).to_le_bytes());
    let planned = world.plan_claim(world.claimant, world.secret).unwrap();
    let Planned::Settle(settle) = &planned else { panic!("settle") };
    assert_eq!(settle.amount, AMOUNT + 7);
    apply(&mut world.bank, &planned).unwrap();
    assert_eq!(world.bank.token_amount(&derive_ata(&world.claimant, &DEVNET_USDC)), AMOUNT + 7);

    let mut short = World::new();
    short.open();
    let vault = derive_ata(&derive_state(&ID.to_bytes(), &short.dep, &short.claim_id).0, &DEVNET_USDC);
    short.bank.accounts.get_mut(&vault).unwrap().data[64..72].copy_from_slice(&(AMOUNT - 1).to_le_bytes());
    let before = short.bank.clone();
    assert_eq!(short.plan_claim(short.claimant, short.secret).unwrap_err(), EscrowError::Amount);
    assert_eq!(short.plan_reclaim().unwrap_err(), EscrowError::Amount);
    assert_same(&before, &short.bank);
}

#[test]
fn destination_overflow_missing_ata_and_corrupt_state_do_not_settle() {
    let mut world = World::new();
    world.open();
    let dest = derive_ata(&world.claimant, &DEVNET_USDC);
    world.bank.accounts.get_mut(&dest).unwrap().data[64..72].copy_from_slice(&u64::MAX.to_le_bytes());
    let before = world.bank.clone();
    assert_eq!(world.plan_claim(world.claimant, world.secret).unwrap_err(), EscrowError::Overflow);
    assert_same(&before, &world.bank);

    world.bank.accounts.get_mut(&dest).unwrap().data = token_account(&world.claimant, 0);
    world.bank.accounts.remove(&dest);
    assert_eq!(world.plan_claim(world.claimant, world.secret).unwrap_err(), EscrowError::StaleAta);

    world.bank.accounts.insert(dest, Account { owner: TOKEN_PROGRAM, lamports: rent_of(TOKEN_LEN as u64), data: token_account(&world.claimant, 0) });
    let state = derive_state(&ID.to_bytes(), &world.dep, &world.claim_id).0;
    world.bank.accounts.get_mut(&state).unwrap().data[196] = 1;
    assert_eq!(world.plan_claim(world.claimant, world.secret).unwrap_err(), EscrowError::Status);
    world.bank.accounts.get_mut(&state).unwrap().data[196] = 0;
    world.bank.accounts.get_mut(&state).unwrap().data[9] = 0;
    assert_eq!(world.plan_claim(world.claimant, world.secret).unwrap_err(), EscrowError::Status);
}

#[test]
fn parallel_escrows_do_not_share_a_vault() {
    let mut world = World::new();
    world.open();
    let first = derive_state(&ID.to_bytes(), &world.dep, &world.claim_id).0;
    let first_vault = derive_ata(&first, &DEVNET_USDC);
    world.claim_id = key(0x77);
    world.open();
    let second = derive_state(&ID.to_bytes(), &world.dep, &world.claim_id).0;
    assert_ne!(first, second);
    assert_ne!(first_vault, derive_ata(&second, &DEVNET_USDC));
    assert_eq!(world.bank.token_amount(&first_vault), AMOUNT);
    assert_eq!(world.bank.token_amount(&derive_ata(&second, &DEVNET_USDC)), AMOUNT);
    world.claim();
    assert_eq!(world.bank.token_amount(&first_vault), AMOUNT, "settling the second escrow must leave the first locked");
}

#[test]
fn applier_rolls_back_a_plan_that_cannot_be_paid() {
    let mut world = World::new();
    let Planned::Open(mut plan) = world.plan_open().unwrap() else { panic!("open") };
    plan.amount = SOURCE_TOKENS + 1;
    let before = world.bank.clone();
    assert_eq!(apply(&mut world.bank, &Planned::Open(plan)).unwrap_err(), EscrowError::InsufficientTokens);
    assert_same(&before, &world.bank);
}

#[test]
fn program_id_is_an_off_curve_placeholder_with_no_keypair() {
    use solana_program::pubkey::Pubkey;
    let hash = solana_program::hash::hash(b"solportal-claim-escrow-devnet-prototype-v1:0");
    assert_eq!(hash.to_bytes(), ID.to_bytes());
    assert!(!Pubkey::new_from_array(ID.to_bytes()).is_on_curve());
}

#[test]
fn pda_vectors_for_the_typescript_client() {
    use solana_program::pubkey::Pubkey;
    let dep = key(0x11);
    let claim_id = key(0x44);
    let program = ID.to_bytes();
    let (state, state_bump) = derive_state(&program, &dep, &claim_id);
    let (marker, marker_bump) = derive_marker(&program, &dep, &claim_id);
    let vault = derive_ata(&state, &DEVNET_USDC);
    let source = derive_ata(&dep, &DEVNET_USDC);
    let claimant = derive_ata(&key(0x33), &DEVNET_USDC);
    let (vault_key, vault_bump) = Pubkey::find_program_address(
        &[&state, &ids::TOKEN_PROGRAM, &DEVNET_USDC],
        &Pubkey::new_from_array(ids::ATA_PROGRAM),
    );
    assert_eq!(vault_key.to_bytes(), vault);
    assert_eq!(state_bump, 255);
    assert_eq!(marker_bump, 255);
    assert_eq!(vault_bump, 254);
    assert_eq!(hex(&state), "5360e43ef14833291a1d687456cc7e2b8e2cb37130158a9aec94e99062b521ab");
    assert_eq!(hex(&marker), "30272eb26d9f4788fccc3dee8035cf0f0b3ca0df5dc1728ccaebd6a7c001ebc5");
    assert_eq!(hex(&vault), "0fb60b7432accf21450f07a277d4da869de669639d1cbfb8769e299a19e0aed5");
    assert_eq!(hex(&source), "1229728faf3d5a8cde6e5f2683289b7290037d60f03dc2070732a88b2f7c3f2a");
    assert_eq!(hex(&claimant), "2d8f8cfa45b95d9ff87fc56f7fc86844d5ed7fb339dae6c8722ddce5154d4943");
    let b58 = format!(
        "{}\n{}\n{}\n{}\n{}",
        Pubkey::new_from_array(state),
        Pubkey::new_from_array(marker),
        Pubkey::new_from_array(vault),
        Pubkey::new_from_array(source),
        Pubkey::new_from_array(claimant),
    );
    assert_eq!(
        b58,
        "6cUXm1UwJngwK9hgBuHKqCxaMsHkHPWGCqFjmTeVn4NN\n4EyDusnvjTj2CTW7bWaQAAApH6zXPfdx6L6Ridx9sCJp\n24L7mn4kx9Fs7npHdZLB56ZXue8ng5XFXeHHedngWStk\n2DtzhzMgtEa8wjJuBSVLrHt51y4yFQ91Ke1deN7wvLdo\n44rJbWJAR64UBMCxq84dJgjRrwrGRUUkL2G5zjiNmZkv",
    );
}

fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(DIGITS[(byte >> 4) as usize] as char);
        out.push(DIGITS[(byte & 0x0f) as usize] as char);
    }
    out
}
