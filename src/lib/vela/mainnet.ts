// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet wallet (beta): storage, the in-memory session and RPC calls through SolPortal's own
 * /api/rpc proxy (Helius key stays server-side). HTTP only, so confirmation is polled.
 * The decrypted key and the master key (one SolPortal password, see mainnet-keyring.ts) live only
 * in this module's memory: never in storage, never logged.
 */
import { Buffer } from "buffer";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  VersionedTransaction,
  type Keypair,
} from "@solana/web3.js";
import { friendlyRpcError } from "../../../extension/src/shared/networks.ts";
import { hasCurrentTermsAck, saveCurrentTermsAck } from "@/lib/vela/terms-ack";
import {
  DEFAULT_FEE_LAMPORTS,
  IDLE_LOCK_MS,
  RENT_EXEMPT_MIN_LAMPORTS,
  overCap,
  OVER_SEND_CAP_MESSAGE,
  WrongPasswordError,
  type StoredSecret,
} from "@/lib/vela/mainnet-core";
import { newMnemonic, unlockVaultRecord, verifyRecoverySecret, type ImportMode } from "@/lib/vela/mainnet-vault";
import { attachCompanion, companionAddresses, hasCompanion, openCompanionPhrase, removeCompanion } from "@/lib/vela/companion-keys";
import {
  FACE_ID_OFFER_KEY,
  MAINNET_WALLETS_V2_KEY,
  cancelFaceIdSetup,
  changeKeyringPassword,
  createKeyring,
  deleteKeyring,
  disableFaceId,
  enableFaceId,
  faceIdPending,
  hasKeyring,
  migrateWallet,
  newMasterKey,
  openSealed,
  passwordLockRemaining,
  planRecovery,
  readKeyring,
  recoverKeyringWithSecret,
  resetPasswordWithMasterKey,
  revealWalletSecret,
  removeSealed,
  sealSecret,
  sealedFor,
  openBlob,
  sealBlob,
  sealedMultichainAddresses,
  sealedSignDedustTrade, sealedSignGramStaking, sealedSignStonfiTrade,
  sealedSignTonConnect,
  sealedSignTonConnectText,
  sealedSignTonJetton,
  sealedSignBep20Transfer,
  sealedSignBnbSwap,
  sealedSignBnbTransfer,
  sealedSignBtcTransfer,
  sealedSignErc20Transfer,
  sealedSignEthSwap,
  sealedSignBnbClaimFunding,
  sealedSignBtcClaimFunding,
  sealedSignEthClaimFunding,
  sealedSignEthTransfer,
  sealedSignTonProof,
  sealedTonConnectAccount,
  sealedSignTonClaimFunding,
  sealedTonClaimSenderAddress,
  sealedSignTonTransfer,
  disableTelegramFaceId,
  enableTelegramFaceId,
  startKeyring,
  unlockWithFaceId,
  unlockWithTelegramFaceId,
  unwrapWithPassword,
  walletStatus,
  webAuthnPrf,
  wipe,
  withPasswordGuard,
  writeSealed,
  type FaceIdSetupResult,
  type PrfAuthenticator,
  type RecoveryOther,
  type RevealedSecret,
} from "@/lib/vela/mainnet-keyring";
import { decodeTonConnectMessages, signDedustTradeFromPhrase, signGramStakingFromPhrase, signStonfiTradeFromPhrase, signTonClaimFundingFromPhrase, signTonConnectFromPhrase, signTonConnectTextFromPhrase, signTonJettonFromPhrase, signBep20TransferFromPhrase, signBnbTransferFromPhrase, signBtcTransferFromPhrase, signErc20TransferFromPhrase, signEthSwapFromPhrase, signBnbClaimFundingFromPhrase, signBtcClaimFundingFromPhrase, signEthClaimFundingFromPhrase, signEthTransferFromPhrase, signTonProofFromPhrase, signTonTransferFromPhrase, tonClaimSenderAddressFromPhrase, tonConnectAccountFromPhrase, type DecodedTonConnectMessage, type DedustTradeArgs, type GramStakingArgs, type SignedGramStaking, type MultichainAddresses, type SignedDedustTrade, type SignedTonTransfer, type TonConnectAccountInfo, type TonClaimFundingArgs, type TonConnectSignArgs, type TonConnectSignerMessage, type TonJettonArgs, type Bep20SendArgs, type BnbSendArgs, type BtcSendArgs, type Erc20SendArgs, type EthSwapArgs, type SignedEthSwap, type BnbClaimFundingArgs, type BtcClaimFundingArgs, type EthClaimFundingArgs, type EthSendArgs, type SignedBnbClaimFunding, type SignedBtcClaimFunding, type SignedEthClaimFunding, type SignedBep20Transfer, type SignedBnbTransfer, type SignedBtcTransfer, type SignedErc20Transfer, type SignedEthTransfer, type TonProofReply, type TonSignDataTextReply, type TonTransferArgs, signBnbSwapFromPhrase, type BnbSwapArgs, type SignedBnbSwap } from "@/lib/vela/mainnet-multichain";
import { telegramLaunch, telegramSigningAllowed } from "@/lib/telegram/mini-app";
import { closeBlockedFor, type CloseBlocked } from "@/lib/vela/token-close";
import { resolveTelegramBiometric } from "@/lib/telegram/biometric";
export { TelegramFaceIdError } from "@/lib/vela/mainnet-keyring";
export type { DecodedTonConnectMessage, TonConnectAccountInfo, TonConnectSignArgs, TonConnectSignerMessage, TonProofReply, TonSignDataTextReply };
export { PasswordLockedError, WrongPasswordTriesError, EXPORT_LOCKOUT_MS, EXPORT_MAX_TRIES, type RevealedSecret } from "@/lib/vela/mainnet-keyring";
export { RECOVERY_CONFIRM_WORD, RecoveryConfirmRequiredError, type RecoveryOther } from "@/lib/vela/mainnet-keyring";
export { RecoveryMismatchError, type ImportMode } from "@/lib/vela/mainnet-vault";
import {
  assertPriorityWithinCap,
  pickPriorityMicroLamports,
  readComputeBudget,
  SEND_PRIORITY_MAX_LAMPORTS,
  sizeComputeUnits,
} from "@/lib/vela/priority-fee";
import { landTransaction, type LandingRpc } from "@/lib/vela/tx-landing";
import {
  DEFAULT_PRIMARY_NAME,
  MAX_MAINNET_WALLETS,
  activeWallet,
  addWallet,
  canAddWallet,
  legacyVaultOps,
  listWallets,
  recoveryWalletOps,
  removeWallet,
  renameWallet,
  setActiveWallet,
  type MainnetWallet,
} from "@/lib/vela/mainnet-wallets";
import { chunkErrorText } from "@/lib/vela/chunk-reload";
import {
  buildSplSendTx, checkSplSendCap, checkSplSendTx, formatUnits, parseSplMint, parseSplTokenAccount,
  splSendAsset, splSourceAta, splTransferFee, validateSplDestination,
  SPL_SEND_FEE_CEILING_LAMPORTS, type SplSendAsset, type SplSendIntent, type SplSendPlan,
} from "@/lib/vela/spl-send";
import {
  BEP20_GAS_LIMIT, BNB_GAS_LIMIT, BNB_PRIORITY_FEE_FLOOR, ERC20_DECIMALS_SELECTOR,
  BNB_CLAIM_FEE_WALLET, ERC20_GAS_LIMIT, ETH_CLAIM_FEE_WALLET, ETH_GAS_LIMIT, bep20BalanceOfCalldata, bep20SendAsset, bep20TransferCalldata,
  bytesHex, checkBep20SendCap, checkBnbClaimFund, checkBnbSendCap, checkErc20SendCap, checkEthClaimFund, checkEthSendCap,
  erc20BalanceOfCalldata, erc20SendAsset, erc20TransferCalldata, ethNotLandedProof,
  checkEthSwapPlan, ethSwapAsset,
  formatBnb, formatEth, validateBnbDestination, validateEthDestination,
  type Bep20SendAsset, type Bep20SendAssetId, type Bep20SendIntent, type BnbClaimFundIntent, type BnbClaimFundPlan, type BnbSendIntent,
  type Erc20SendAsset, type Erc20SendIntent, type EthClaimFundIntent, type EthClaimFundPlan, type EthSendIntent,
  type EthSwapAsset, type EthSwapAssetId, type EthSwapDirection, type EthSwapIntent, type EthSwapPlan,
} from "@/lib/vela/eth-send";
import {
  BNB_SWAP_APPROVE_DEADLINE_BUFFER_MS, BNB_SWAP_DEADLINE_MIN_BUFFER_MS, BNB_SWAP_FEE_WALLET,
  BNB_SWAP_SELECTORS, BNB_SWAP_SLIPPAGE_BPS,
  PANCAKE_QUOTER_V2, PANCAKE_SMART_ROUTER, PANCAKE_V3_FACTORY, WBNB_CONTRACT,
  bnbSwapAllowanceCalldata, bnbSwapCalldata, bnbSwapGetPoolCalldata,
  bnbSwapMinOut, bnbSwapPool, bnbSwapQuoteCalldata, checkBnbSwap, parseBnbSwapLockRecord,
  parseBnbSwapQuote, type BnbSwapDirection, type BnbSwapIntent, type BnbSwapLockRecord,
  type BnbSwapPlan,
} from "@/lib/vela/bnb-swap";
import {
  driveBnbSwapRecordFlow, readBnbLatestNonceBoth,
  type BnbSwapFlowDeps, type BnbSwapReceiptState,
} from "@/lib/vela/bnb-swap-flow";
import { buildSendReviewLedger, sendLockBlocks, sendLockReduce, type PriceQuote, type SendLockState, type SendReviewLedger } from "@/lib/vela/send-contract";
import {
  ETH_SWAP_APPROVE_DEADLINE_BUFFER_MS, ETH_SWAP_DEADLINE_BUFFER_MS,
  ethSwapDeadlineOk, parseEthSwapFeeResume, readEthSwapState,
  resumeEthSwapFeeFlow, runEthSwapFlow, simulateEthSwap,
  type EthSwapFeeResume, type EthSwapFlowDeps, type EthSwapReceiptState,
} from "@/lib/vela/eth-swap-flow";
import {
  BTC_MIN_INPUT_SATS, checkBtcSendCap, formatBtc, parseBtc, planBtcClaimFunding,
  selectBtcUtxos, validateBtcDestination,
  type BtcClaimFundIntent, type BtcClaimFundingPlan, type BtcSendIntent, type BtcUtxo,
} from "@/lib/vela/btc-send";
export { formatBtc, parseBtc };
import { isBlockhashExpired } from "@/lib/vela/tx-landing";
import { clearPasswordUpgrade, notePasswordUnlock } from "@/lib/vela/password-upgrade";
import { assertCreationAllowed } from "@/lib/vela/domain-migration";

if (typeof globalThis !== "undefined" && !(globalThis as { Buffer?: unknown }).Buffer) {
  (globalThis as { Buffer?: unknown }).Buffer = Buffer;
}

/** Re-exported for existing callers/tests; defined in mainnet-core.ts with the copy-facing minutes. */
export { IDLE_LOCK_MS };

/* ---------------- storage (ciphertext only) ---------------- */

/** What a feature needs to know about the active wallet without unlocking it. */
export type MainnetWalletRef = { address: string; kind: StoredSecret["kind"] };

/** The ACTIVE Mainnet Wallet (address + kind). Everything signs with this one. */
export function readVault(): MainnetWalletRef | null {
  try {
    const w = activeWallet(localStorage);
    return w ? { address: w.address, kind: w.kind } : null;
  } catch {
    return null;
  }
}

/** Every Mainnet Wallet on this device, the original (v1) first. Addresses only; keys stay encrypted. */
export function readWallets(): MainnetWallet[] {
  try {
    return listWallets(localStorage);
  } catch {
    return [];
  }
}

export function readActiveWallet(): MainnetWallet | null {
  try {
    return activeWallet(localStorage);
  } catch {
    return null;
  }
}

function notify(): void {
  listeners.forEach((l) => l());
}

function persist(): void {
  void navigator.storage?.persist?.().catch(() => false);
}

/* ---------------- one SolPortal password ---------------- */

export type SecurityState = {
  /** The one SolPortal password is set (keyring exists). False = first unlock after the update, or no wallet yet. */
  keyring: boolean;
  faceId: boolean;
  /** Telegram Face ID / fingerprint copy exists on this device (separate from the Safari passkey). */
  tgFaceId: boolean;
  /** This session was unlocked by the password itself: the only session that may turn biometrics on. */
  unlockedByPassword: boolean;
  /** A Face ID passkey was made; one more tap finishes setup (iOS 18 gives the PRF output on get only). */
  faceIdPending?: boolean;
  /** The master key is in memory: every wallet sealed under it opens without a password. */
  appUnlocked: boolean;
  /** Wallets that still need their old password once (only meaningful once the keyring exists). */
  waiting: string[];
};

function sessionStore(): Storage | null {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

export function securityState(): SecurityState {
  try {
    const ring = readKeyring(localStorage);
    const wallets = listWallets(localStorage);
    return {
      keyring: ring !== null,
      faceId: Boolean(ring?.faceId),
      tgFaceId: Boolean(ring?.tgFaceId),
      unlockedByPassword: getMasterKey() !== null && mkFromPassword,
      faceIdPending: !ring?.faceId && faceIdPending(localStorage),
      appUnlocked: getMasterKey() !== null,
      waiting: ring ? wallets.filter((w) => walletStatus(localStorage, w) === "needs-old-password").map((w) => w.address) : [],
    };
  } catch {
    return { keyring: false, faceId: false, tgFaceId: false, unlockedByPassword: false, appUnlocked: false, waiting: [] };
  }
}

export function walletNeedsOldPassword(address: string): boolean {
  return securityState().waiting.includes(address);
}

export type UnlockOutcome =
  /** Active wallet unlocked (and, with the keyring, every wallet sealed under it). */
  | { kind: "unlocked"; started?: { migrated: string[]; waiting: string[] } }
  /** SolPortal unlocked, but the active wallet still needs its old password once. */
  | { kind: "needs-old-password"; address: string }
  /** The password was this wallet's OLD password, not the SolPortal one: only this wallet is unlocked. */
  | { kind: "legacy-only" };

/** Opens the active wallet with the master key in memory, if it is sealed under it. */
async function openActiveWithMk(): Promise<UnlockOutcome> {
  const mk = getMasterKey();
  const active = activeWallet(localStorage);
  if (!mk || !active) throw new Error("Wallet locked.");
  const sealed = sealedFor(localStorage, active.address);
  if (!sealed) {
    setSessionKey(null);
    return { kind: "needs-old-password", address: active.address };
  }
  setSessionKey(await openSealed(mk, sealed));
  return { kind: "unlocked" };
}

/**
 * The unlock button, under the wrong-password guard (audit M21: 5 wrong in a row pauses password
 * tries for a minute; Face ID still works, nobody is locked out for good). Before the one-password
 * update has run on this device (no keyring), the password that opens the active wallet becomes
 * the SolPortal password and every wallet with the same password moves under it. After that, it
 * unwraps the master key. Audit M12: a wallet sealed under the keyring has NO legacy fallback, so
 * an old per-wallet password no longer unlocks it live; only a wallet still waiting to move (its
 * legacy vault is its only copy) can still open with its old password alone.
 * Throws WrongPasswordError when nothing opens, PasswordLockedError while paused.
 */
export async function unlockWithPassword(password: string): Promise<UnlockOutcome> {
  assertCurrentTerms();
  return withPasswordGuard(localStorage, () => unlockWithPasswordInner(password));
}

async function unlockWithPasswordInner(password: string): Promise<UnlockOutcome> {
  const store = localStorage;
  const active = activeWallet(store);
  if (!active) throw new Error("No mainnet wallet on this device.");
  if (!hasKeyring(store)) {
    if (!active.vault) throw new Error("This wallet needs the SolPortal password, which isn't set on this device.");
    try {
      const started = await startKeyring(store, listWallets(store), active, password);
      setMasterKey(started.mk, true);
      notePasswordUnlock(store, password);
      setSessionKey(started.keypair);
      persist();
      return { kind: "unlocked", started: { migrated: started.migrated, waiting: started.waiting } };
    } catch (error) {
      if (error instanceof WrongPasswordError) throw error;
      // Never block access: if the new password record can't be saved, unlock the old way.
      const kp = await unlockVaultRecord(active.vault, password);
      setSessionKey(kp);
      return { kind: "legacy-only" };
    }
  }
  let mk: Uint8Array;
  try {
    mk = await unwrapWithPassword(store, password);
  } catch (error) {
    // Sealed under the keyring: no legacy fallback (audit M12). Waiting wallet only.
    if (!(error instanceof WrongPasswordError) || !active.vault || sealedFor(store, active.address)) throw error;
    const kp = await unlockVaultRecord(active.vault, password); // throws WrongPasswordError
    setSessionKey(kp);
    return { kind: "legacy-only" };
  }
  setMasterKey(mk, true);
  // The SolPortal password itself opened the keyring: remember (flag only) whether to suggest an upgrade.
  notePasswordUnlock(store, password);
  return openActiveWithMk();
}

/** Face ID: unwraps the master key with the passkey's PRF output, then opens the active wallet. */
export async function unlockWithFaceIdNow(auth: PrfAuthenticator = webAuthnPrf()): Promise<UnlockOutcome> {
  assertCurrentTerms(); // synchronous, before WebAuthn: an unaccepted update never prompts Face ID
  const mk = await unlockWithFaceId(localStorage, auth);
  setMasterKey(mk);
  return openActiveWithMk();
}

/** "Needs its old password once": moves the active wallet under the SolPortal password and unlocks it. */
export async function migrateActiveWallet(oldPassword: string): Promise<void> {
  assertCurrentTerms();
  const mk = getMasterKey();
  if (!mk) throw new Error("Unlock SolPortal to continue.");
  const active = activeWallet(localStorage);
  if (!active) throw new Error("No mainnet wallet on this device.");
  const kp = await withPasswordGuard(localStorage, () => migrateWallet(localStorage, mk, active, oldPassword));
  setSessionKey(kp);
}

/** New device / first wallet: sets the SolPortal password and seals the wallet under it. */
export async function createFirstWallet(secret: StoredSecret, password: string): Promise<MainnetWallet> {
  assertCreationAllowed(); // never trap a new wallet on the old address (domain-migration.ts)
  assertCurrentTerms();
  const store = localStorage;
  if (listWallets(store).length > 0) throw new Error("A mainnet wallet already exists on this device.");
  let mk = getMasterKey();
  const fresh = !hasKeyring(store);
  let proved = fresh; // a fresh keyring means the password was just set here
  if (fresh) mk = newMasterKey();
  // A keyring with no wallets left should not exist (removing the last wallet deletes it); if it does, use it.
  else if (!mk) {
    mk = await withPasswordGuard(store, () => unwrapWithPassword(store, password));
    proved = true;
  }
  if (!mk) throw new Error("Unlock SolPortal to continue.");
  const sealed = await sealSecret(mk, secret);
  writeSealed(store, sealed);
  if (fresh) {
    await createKeyring(store, mk, password);
    clearPasswordUpgrade(store, sessionStore());
  }
  const w = addWallet(store, { name: DEFAULT_PRIMARY_NAME, address: sealed.address, kind: sealed.kind });
  setMasterKey(mk, proved || mkFromPassword);
  setSessionKey(await openSealed(mk, sealed));
  persist();
  return w;
}

/**
 * Adds another wallet under the SolPortal password (no new password) and makes it active.
 * Needs SolPortal unlocked, or its password in `password`.
 */
export async function addMainnetWallet(name: string, secret: StoredSecret, password?: string): Promise<MainnetWallet> {
  assertCreationAllowed(); // existing wallets keep working here; new ones go to the canonical host
  assertCurrentTerms();
  const store = localStorage;
  if (!hasKeyring(store)) throw new Error("Unlock your wallet first to set your SolPortal password.");
  let mk = getMasterKey();
  if (!mk) {
    if (!password) throw new Error("Enter your SolPortal password.");
    mk = await withPasswordGuard(store, () => unwrapWithPassword(store, password));
    setMasterKey(mk, true);
  }
  const sealed = await sealSecret(mk, secret);
  const address = sealed.address;
  const dup = listWallets(store).find((w) => w.address === address);
  if (dup) throw new Error(`This wallet is already on this device as "${dup.name}".`);
  if (!canAddWallet(store)) throw new Error(`You can keep up to ${MAX_MAINNET_WALLETS} mainnet wallets on this device. Remove one first.`);
  writeSealed(store, sealed);
  setSessionKey(null);
  const w = addWallet(store, { name, address, kind: sealed.kind });
  setSessionKey(await openSealed(mk, sealed));
  persist();
  return w;
}

/**
 * Makes another wallet active. The previous wallet's key leaves memory; with SolPortal unlocked the
 * target opens straight away (no password), otherwise it shows the unlock screen.
 */
export async function switchWallet(id: string): Promise<void> {
  setSessionKey(null);
  setActiveWallet(localStorage, id);
  notify();
  if (getMasterKey()) {
    try {
      await openActiveWithMk();
    } catch {
      /* stays locked; the unlock screen explains */
    }
  }
}

/** Changes the password and revokes the old one's legacy backups (audit M12), under the guard. */
export async function changeAppPassword(current: string, next: string): Promise<void> {
  assertCurrentTerms();
  const tgWasOn = Boolean(readKeyring(localStorage)?.tgFaceId);
  await withPasswordGuard(localStorage, () =>
    changeKeyringPassword(localStorage, current, next, undefined, { wallets: listWallets(localStorage), ops: legacyVaultOps(localStorage) }),
  );
  clearPasswordUpgrade(localStorage, sessionStore());
  if (masterKey) mkFromPassword = true; // the current password was just proved
  await dropTelegramToken(tgWasOn);
  notify();
}

/* ---------------- forgot password ---------------- */

export type RecoveryInfo = {
  name: string;
  address: string;
  /** Every other wallet on the device, and whether it keeps a copy under its own old password. */
  others: RecoveryOther[];
  /** Face ID unlock is on now (a reset without it turns it off). */
  faceIdOn: boolean;
  /** Face ID is on and the active wallet is sealed under the master key: a reset can keep everything. */
  faceIdCanKeepAll: boolean;
};

/** What a forgot-password reset would do on this device, for the active wallet. Reads only. */
export function recoveryInfo(): RecoveryInfo | null {
  const store = localStorage;
  const active = activeWallet(store);
  if (!active) return null;
  const ring = readKeyring(store);
  return {
    name: active.name,
    address: active.address,
    others: planRecovery(listWallets(store), active.address).others,
    faceIdOn: Boolean(ring?.faceId || ring?.tgFaceId),
    faceIdCanKeepAll: Boolean(ring?.faceId) && sealedFor(store, active.address) !== null,
  };
}

/**
 * Forgot password, step 1: the phrase or key, parsed and derived exactly like Import, must give the
 * ACTIVE wallet's address. Returns the secret to the caller only (never stored, logged or sent);
 * throws RecoveryMismatchError ("That phrase doesn't match this wallet") or the parser's error.
 */
export function verifyRecoveryForActive(input: string, mode: ImportMode): StoredSecret {
  const active = activeWallet(localStorage);
  if (!active) throw new Error("No mainnet wallet on this device.");
  return verifyRecoverySecret(input, mode, active.address);
}

export type RecoveryDone = { kept: number; removed: number; faceIdOff: boolean };

/**
 * Forgot password without Face ID: new password, new master key, the active wallet re-sealed from
 * its phrase/key. Other wallets won't open with the new password, so `confirm` must be REMOVE when
 * there are any (see recoverKeyringWithSecret). Unlocks the active wallet on success.
 */
export async function recoverWithSecret(secret: StoredSecret, mode: ImportMode, newPassword: string, confirm: string): Promise<RecoveryDone> {
  assertCurrentTerms();
  const store = localStorage;
  const active = activeWallet(store);
  if (!active) throw new Error("No mainnet wallet on this device.");
  lock();
  const out = await recoverKeyringWithSecret(store, {
    wallets: listWallets(store),
    active,
    secret,
    mode,
    newPassword,
    confirm,
    ops: recoveryWalletOps(store),
  });
  clearPasswordUpgrade(store, sessionStore());
  await dropTelegramToken(out.faceIdWasOn);
  setMasterKey(out.mk, true); // phrase/key proved, new password just set
  setSessionKey(out.keypair);
  persist();
  return { kept: out.kept.length, removed: out.removed.length, faceIdOff: out.faceIdWasOn };
}

/**
 * Forgot password WITH Face ID: called straight from the tap with nothing awaited first (the
 * WebAuthn call must stay inside the user gesture). The master key comes from Face ID and is
 * re-wrapped under the new password, so every wallet and Face ID itself stay as they are.
 */
export function recoverWithFaceIdNow(secret: StoredSecret, mode: ImportMode, newPassword: string, auth: PrfAuthenticator = webAuthnPrf()): Promise<RecoveryDone> {
  if (!hasAcked()) return Promise.reject(new Error("Open your mainnet wallet and accept the current Terms of Service first. Mainnet stays locked."));
  const store = localStorage;
  const active = activeWallet(store);
  if (!active) return Promise.reject(new Error("No mainnet wallet on this device."));
  // unlockWithFaceId's first await is the WebAuthn get() itself.
  const tgWasOn = Boolean(readKeyring(store)?.tgFaceId);
  return unlockWithFaceId(store, auth).then(async (mk) => {
    try {
      await resetPasswordWithMasterKey(store, mk, { active, secret, mode, newPassword, legacy: { wallets: listWallets(store), ops: legacyVaultOps(store) } });
    } catch (error) {
      wipe(mk);
      throw error;
    }
    clearPasswordUpgrade(store, sessionStore());
    await dropTelegramToken(tgWasOn);
    setMasterKey(mk);
    await openActiveWithMk();
    persist();
    return { kept: listWallets(store).length - 1, removed: 0, faceIdOff: false };
  });
}

/**
 * Show private key / recovery phrase for the ACTIVE wallet. Always decrypts again with the password
 * typed now (even while unlocked; Face ID doesn't count), under the wrong-password guard. The result
 * is returned to the caller only: never kept here, stored, logged or sent anywhere.
 */
export async function revealActiveSecret(password: string): Promise<RevealedSecret> {
  assertCurrentTerms();
  const active = activeWallet(localStorage);
  if (!active) throw new Error("No mainnet wallet on this device.");
  const revealed = await withPasswordGuard(localStorage, () => revealWalletSecret(localStorage, active, password));
  touch();
  return revealed;
}

/** Milliseconds left before the password can be tried again (0 when it can). */
export function passwordLockRemainingMs(): number {
  try {
    return passwordLockRemaining(localStorage);
  } catch {
    return 0;
  }
}

/**
 * Face ID setup, called straight from the tap with nothing awaited first (WebKit needs the
 * WebAuthn call inside the user gesture). "needs-finish": the passkey exists, one more tap reads
 * its PRF output (iOS 18).
 */
export function turnOnFaceId(auth: PrfAuthenticator = webAuthnPrf()): Promise<FaceIdSetupResult> {
  const mk = getMasterKey();
  if (!mk) return Promise.reject(new Error("Unlock SolPortal first."));
  // No NEW passkey on the old address; finishing one that already exists there stays allowed,
  // and this synchronous check keeps the WebAuthn call inside the tap.
  if (!faceIdPending(localStorage)) {
    try {
      assertCreationAllowed();
    } catch (error) {
      return Promise.reject(error);
    }
  }
  return enableFaceId(localStorage, mk, auth).then((result) => {
    touch();
    notify();
    return result;
  });
}

/** A passkey was made; one more tap finishes Face ID setup. */
export function faceIdSetupPending(): boolean {
  return faceIdPending(localStorage);
}

export function turnOffFaceId(): void {
  disableFaceId(localStorage);
  cancelFaceIdSetup(localStorage);
  notify();
}

/* ---------------- Telegram Face ID ---------------- */

/**
 * Turns Telegram Face ID / fingerprint on, from an explicit tap. The biometric client exists only
 * for a server-verified Telegram launch, and the master key is handed over only when this session
 * was unlocked by the password itself — a locked or biometric-only session is refused in the
 * keyring, before any prompt. Never called on load.
 */
/** Best-effort: after a wrap is revoked (change/reset/wipe), take the secret out of Telegram too. */
async function dropTelegramToken(wasOn: boolean): Promise<void> {
  if (!wasOn) return;
  const auth = await resolveTelegramBiometric().catch(() => null);
  await auth?.updateToken("").catch(() => false);
}

export async function turnOnTelegramFaceId(): Promise<void> {
  touch(); // the tap counts: the idle lock must not fire under the native prompt
  const auth = await resolveTelegramBiometric();
  await enableTelegramFaceId(localStorage, mkFromPassword ? getMasterKey() : null, auth);
  touch();
  notify();
}

/** Telegram Face ID: the native prompt releases the device secret, the wrap gives back the master key. */
export async function unlockWithTelegramFaceIdNow(): Promise<UnlockOutcome> {
  assertCurrentTerms(); // before the native biometric prompt
  const auth = await resolveTelegramBiometric();
  const mk = await unlockWithTelegramFaceId(localStorage, auth);
  setMasterKey(mk);
  try {
    return await openActiveWithMk();
  } catch (error) {
    lock(); // a master key that opens nothing here is never kept in memory
    throw error;
  }
}

/** Off: local wrap deleted first (that revokes it), Telegram token removed best-effort. */
export async function turnOffTelegramFaceId(): Promise<boolean> {
  const auth = await resolveTelegramBiometric().catch(() => null);
  const removed = await disableTelegramFaceId(localStorage, auth);
  notify();
  return removed;
}


export function renameMainnetWallet(id: string, name: string): void {
  renameWallet(localStorage, id, name);
  notify();
}

/**
 * The ONLY place a wallet's keys are deleted. Called from the typed-confirmation Remove flow, for
 * one wallet: its legacy vault and its sealed copy. Removing the last wallet also clears the
 * SolPortal password record (nothing is left under it).
 */
export function removeWalletFromDevice(id: string): void {
  const store = localStorage;
  const target = listWallets(store).find((w) => w.id === id);
  lock();
  removeWallet(store, id);
  if (target) { removeSealed(store, target.address); removeCompanion(store, target.address); }
  if (listWallets(store).length === 0) {
    const tgWasOn = Boolean(readKeyring(store)?.tgFaceId);
    deleteKeyring(store);
    void dropTelegramToken(tgWasOn);
    clearPasswordUpgrade(store, sessionStore());
    try {
      store.removeItem(MAINNET_WALLETS_V2_KEY);
    } catch {
      /* nothing left */
    }
  }
  notify();
}

/** True once the user agreed to the current Terms version on the Mainnet warning. */
export function hasAcked(): boolean {
  return hasCurrentTermsAck();
}
/** Material Terms/18+ clickwrap: every internal mainnet key door fails closed on an old, missing or corrupt ack. */
function assertCurrentTerms(): void {
  if (!hasAcked()) throw new Error("Open your mainnet wallet and accept the current Terms of Service first. Mainnet stays locked.");
}
export function setAcked(): void {
  // A refused save just means the warning shows again; gates verify with hasAcked().
  saveCurrentTermsAck();
}

export function faceIdOfferDismissed(): boolean {
  try {
    return localStorage.getItem(FACE_ID_OFFER_KEY) === "1";
  } catch {
    return false;
  }
}
export function dismissFaceIdOffer(): void {
  try {
    localStorage.setItem(FACE_ID_OFFER_KEY, "1");
  } catch {
    /* shows again */
  }
  notify();
}

/* ---------------- session (memory only) ---------------- */

let session: Keypair | null = null;
/** Public receive addresses on other chains for the unlocked wallet. Memory only; cleared on lock and switch. */
let multichain: { sol: string; addresses: MultichainAddresses } | null = null;
let masterKey: Uint8Array | null = null;
/** The master key in memory came from the password (or a just-set one), not from biometrics. */
let mkFromPassword = false;
let lastActive = Date.now();
const listeners = new Set<() => void>();

function wipeKeypair(kp: Keypair | null): void {
  if (!kp) return;
  // Best effort wipe of the bytes web3.js keeps internally.
  const inner = (kp as unknown as { _keypair?: { secretKey?: Uint8Array } })._keypair;
  inner?.secretKey?.fill(0);
}

function setSessionKey(kp: Keypair | null): void {
  if (session && session !== kp) wipeKeypair(session);
  if (!kp || (multichain && multichain.sol !== kp.publicKey.toBase58())) multichain = null;
  session = kp;
  if (kp) {
    lastActive = Date.now();
    watchIdle();
  }
  notify();
}

function setMasterKey(mk: Uint8Array, fromPassword = false): void {
  if (masterKey && masterKey !== mk) wipe(masterKey);
  masterKey = mk;
  mkFromPassword = fromPassword;
  lastActive = Date.now();
  watchIdle();
}

function getMasterKey(): Uint8Array | null {
  // A Terms bump (or corrupt ack) locks an already-unlocked session too: no signer can reach keys.
  if ((session || masterKey) && (!hasAcked() || Date.now() - lastActive > IDLE_LOCK_MS)) lock();
  return masterKey;
}

export function getSession(): Keypair | null {
  if ((session || masterKey) && (!hasAcked() || Date.now() - lastActive > IDLE_LOCK_MS)) lock();
  return session;
}
let watching = false;
/** Activity touches are throttled to at most one accepted reset per second (see watchIdle). */
const ACTIVITY_THROTTLE_MS = 1_000;
let lastActivityTouch = 0;
function watchIdle(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  // Timers pause while iOS has the app hidden, so also check the clock whenever it comes back.
  window.setInterval(lockIfIdle, 30_000);
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") lockIfIdle();
    });
  }
  // Any real use anywhere in the app counts as activity — every tab and sheet, web Solana
  // (Home/Swap/Assets/Explore/Market/More) and Telegram (Home/Market/Assets/Swap) alike.
  // This used to live in MainnetPage, which unmounts on those tabs, so taps there never
  // reset the timer and the wallet locked mid-use. Capture phase on window sees the tap
  // before any component can stopPropagation it; passive so scrolling/taps never wait on it.
  // touch() itself no-ops while locked, so locked-screen taps can never extend a session.
  // Throttled: continuous tapping updates lastActive at most once a second, which can make
  // the lock fire at most that second early relative to the very last tap. Only trusted
  // (real user) events count: a script dispatching synthetic pointerdown/keydown events
  // must not be able to keep an unlocked session alive.
  if (typeof window.addEventListener === "function") {
    const markActivity = (event: Event) => {
      if (!event.isTrusted) return;
      const now = Date.now();
      if (now - lastActivityTouch < ACTIVITY_THROTTLE_MS) return;
      lastActivityTouch = now;
      touch();
    };
    window.addEventListener("pointerdown", markActivity, { capture: true, passive: true });
    window.addEventListener("keydown", markActivity, { capture: true, passive: true });
  }
}

/** Unlocks one wallet with a key already in hand (legacy path and tests). */
export function setSession(kp: Keypair): void {
  assertCurrentTerms();
  setSessionKey(kp);
}
export function touch(): void {
  if (session || masterKey) lastActive = Date.now();
}
/** Manual lock and the idle lock: the wallet key AND the master key leave memory. */
export function lock(): void {
  wipeKeypair(session);
  session = null;
  multichain = null;
  wipe(masterKey);
  masterKey = null;
  mkFromPassword = false;
  notify();
}
export function onSessionChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
/** Checks the idle clock (also catches iOS suspending timers while the app is hidden). */
export function lockIfIdle(): boolean {
  if ((session || masterKey) && Date.now() - lastActive > IDLE_LOCK_MS) {
    lock();
    return true;
  }
  return false;
}

/* ---------------- device data sealed with the vault (claim links) ---------------- */

/** True while the SolPortal password (master key) is unlocked in memory. */
export function deviceSealReady(): boolean {
  return getMasterKey() !== null;
}

const SEAL_INFO = new TextEncoder().encode("solportal.device-seal.claim-links.v1");

async function deviceSealKey(): Promise<CryptoKey> {
  const mk = getMasterKey();
  if (!mk) throw new Error("Unlock SolPortal to continue.");
  const base = await crypto.subtle.importKey("raw", mk as BufferSource, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: SEAL_INFO }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Seals a short local secret (a claim link) under a key derived from the unlocked master key. Memory in, ciphertext out. */
export async function sealDeviceData(plain: string): Promise<{ iv: string; ct: string }> {
  const key = await deviceSealKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain)));
  touch();
  return { iv: b64(iv), ct: b64(ct) };
}

export async function openDeviceData(blob: { iv: string; ct: string }): Promise<string> {
  const key = await deviceSealKey();
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(blob.iv) as BufferSource }, key, unb64(blob.ct) as BufferSource);
  touch();
  return new TextDecoder().decode(plain);
}

/* ---------------- other chains (receive addresses) ---------------- */

export type { MultichainAddresses };

export type MultichainResult =
  | { kind: "ok"; addresses: MultichainAddresses }
  /** Imported from a private key: there is no recovery phrase to derive other chains from. */
  | { kind: "no-phrase" }
  /** Locked, or unlocked with a wallet's old password only (the SolPortal password opens these). */
  | { kind: "locked" };

/**
 * The active wallet's Ethereum / BNB Chain, Bitcoin and TON receive addresses, derived on this device
 * from its recovery phrase the first time they're asked for after unlock (lazy), then kept in memory
 * until lock or wallet switch. Never stored, never sent anywhere by this function.
 */
export async function getMultichainAddresses(): Promise<MultichainResult> {
  const kp = getSession();
  const active = activeWallet(localStorage);
  if (!kp || !active || kp.publicKey.toBase58() !== active.address) return { kind: "locked" };
  if (multichain && multichain.sol === active.address) return { kind: "ok", addresses: multichain.addresses };
  const mk = getMasterKey();
  if (!mk) return { kind: "locked" };
  const addresses = active.kind === "mnemonic"
    ? await (async () => { const sealed = sealedFor(localStorage, active.address); return sealed ? sealedMultichainAddresses(mk, sealed) : null; })()
    : await companionAddresses(mk, localStorage, active.address);
  if (!addresses) return { kind: "no-phrase" };
  // Still the same unlocked wallet once the derivation finished.
  if (getSession()?.publicKey.toBase58() !== active.address) return { kind: "locked" };
  multichain = { sol: active.address, addresses };
  return { kind: "ok", addresses };
}


/** Companion other-chain addresses (private-key wallets, opt-in). */
export function companionStatus(): { eligible: boolean; attached: boolean } {
  const active = activeWallet(localStorage);
  return { eligible: active?.kind === "secretKey", attached: active ? hasCompanion(localStorage, active.address) : false };
}
/** Fresh companion phrase for the backup screen. Shown once by UI, never stored until attach. */
export function beginCompanionSetup(): string {
  const kp = getSession(); const active = activeWallet(localStorage);
  if (!kp || !active || kp.publicKey.toBase58() !== active.address || !getMasterKey()) throw new Error("Unlock your wallet first.");
  if (active.kind !== "secretKey") throw new Error("This wallet already has other-chain addresses from its recovery phrase.");
  if (hasCompanion(localStorage, active.address)) throw new Error("This wallet already has companion addresses.");
  return newMnemonic();
}
export async function attachCompanionAddresses(phrase: string, backupVerified: boolean): Promise<MultichainAddresses> {
  assertCurrentTerms();
  const kp = getSession(); const active = activeWallet(localStorage); const mk = getMasterKey();
  if (!kp || !active || kp.publicKey.toBase58() !== active.address || !mk) throw new Error("Unlock your wallet first. Nothing was changed.");
  if (active.kind !== "secretKey") throw new Error("This wallet already has other-chain addresses from its recovery phrase.");
  const addresses = await attachCompanion(mk, localStorage, active.address, phrase, backupVerified);
  if (getSession()?.publicKey.toBase58() !== active.address) throw new Error("The wallet changed while saving. Check Security before receiving.");
  multichain = { sol: active.address, addresses };
  notify();
  return addresses;
}

/** Sign a TON transfer for the unlocked phrase/companion wallet only. Locked, switched or private-key state never signs. */
export async function signTonTransfer(args: TonTransferArgs): Promise<SignedTonTransfer> {
  return tonSign((mk, sealed) => sealedSignTonTransfer(mk, sealed, args), (phrase) => signTonTransferFromPhrase(phrase, args));
}

/** Sign GRAM claim funding for the unlocked phrase wallet. Same gates as native TON. */
export async function signTonClaimFunding(args: TonClaimFundingArgs): Promise<SignedTonTransfer> {
  return tonSign((mk, sealed) => sealedSignTonClaimFunding(mk, sealed, args), (phrase) => signTonClaimFundingFromPhrase(phrase, args));
}

/** Dedicated claim sender address for the unlocked phrase wallet. */
export async function tonClaimSenderAddress(network: "mainnet" | "testnet"): Promise<string> {
  return tonSign((mk, sealed) => sealedTonClaimSenderAddress(mk, sealed, network), async (phrase) => tonClaimSenderAddressFromPhrase(phrase, network));
}

/**
 * Sign a pinned-jetton transfer for the unlocked phrase/companion wallet.
 * Prices are fetched HERE, fresh, never caller-supplied: the signer then
 * enforces unit + 25 GRAM-equivalent caps on the exact units signed.
 */
export async function signTonJetton(args: Omit<TonJettonArgs, "prices" | "nowMs">): Promise<SignedTonTransfer> {
  const id = args.jettonId ?? "usdt";
  let quotes: Array<{ source?: string; gramPerUnit: number; atMs: number }> = [];
  try {
    const res = await fetch(`/api/ton-send-price?id=${encodeURIComponent(id)}`, { cache: "no-store" });
    if (res.ok) quotes = ((await res.json()) as { quotes?: typeof quotes }).quotes ?? [];
  } catch { quotes = []; }
  const prices = ["pinned-pool", "dexscreener"].map((src) => quotes.find((q) => q.source === src && q.gramPerUnit > 0)).filter(Boolean).map((q) => ({ solPerUnit: q!.gramPerUnit, atMs: q!.atMs }));
  const full: TonJettonArgs = { ...args, jettonId: id, prices: [prices[0] ?? null, prices[1] ?? null], nowMs: Date.now() };
  return tonSign((mk, sealed) => sealedSignTonJetton(mk, sealed, full), (phrase) => signTonJettonFromPhrase(phrase, full));
}

/* ---------------- TON Connect (Telegram beta) ---------------- */

/** The gates every TON Connect key path shares, copied from signTonTransfer: unlocked, active, phrase. */
function unlockedPhraseWallet() {
  const kp = getSession();
  const active = activeWallet(localStorage);
  if (!kp || !active || kp.publicKey.toBase58() !== active.address) throw new Error("Unlock your wallet first. Nothing was sent.");
  const mk = getMasterKey();
  if (!mk) throw new Error("Unlock your wallet first. Nothing was sent.");
  const sealed = active.kind === "mnemonic" ? sealedFor(localStorage, active.address) : null;
  if (active.kind === "mnemonic" && !sealed) throw new Error("Unlock your wallet first. Nothing was sent.");
  return { mk, sealed, address: active.address, kind: active.kind };
}
/** TON signing: phrase wallet via sealed secret, private-key wallet via companion phrase. Same caps in signer. */
async function tonSign<T>(sealedFn: (mk: Uint8Array, sealed: NonNullable<ReturnType<typeof sealedFor>>) => Promise<T>, phraseFn: (phrase: string) => Promise<T>): Promise<T> {
  const { mk, sealed, address, kind } = unlockedPhraseWallet();
  let out: T;
  if (kind === "mnemonic") out = await sealedFn(mk, sealed!);
  else {
    const phrase = await openCompanionPhrase(mk, localStorage, address);
    if (!phrase) throw new Error("Add companion other-chain addresses in Security first. Nothing was sent.");
    try { out = await phraseFn(phrase); } finally { /* phrase string dropped */ }
  }
  stillActive(address);
  return out;
}
function stillActive(address: string): void {
  if (getSession()?.publicKey.toBase58() !== address) throw new Error("The wallet changed while signing. Nothing was sent.");
}

/**
 * Telegram-only signing gate, re-checked at the session signer (defence in
 * depth: the host mounts only on a verified launch, but no mount/exec
 * regression may reach a signer). Honest limit: telegramLaunch() is this
 * page load's cached server verdict, not a fresh initData verification at
 * signing time — that design item stays parked.
 */
export async function requireVerifiedTelegramLaunch(
  message: string,
  getLaunch: typeof telegramLaunch = telegramLaunch,
): Promise<void> {
  const launch = await getLaunch().catch(() => null);
  if (!launch || !telegramSigningAllowed(launch.state)) throw new Error(message);
}

/** Public TON Connect account for the unlocked phrase wallet. */
export async function tonConnectAccount(): Promise<TonConnectAccountInfo & { solAddress: string }> {
  await requireVerifiedTelegramLaunch("TON Connect is inside Telegram only. Nothing was shared.");
  const account = await tonSign((mk, sealed) => sealedTonConnectAccount(mk, sealed), async (phrase) => tonConnectAccountFromPhrase(phrase));
  return { ...account, solAddress: activeWallet(localStorage)!.address };
}

/** Sign one ton_proof for the unlocked phrase wallet only. */
export async function signTonProof(args: { domain: string; payload: string; timestamp: number }): Promise<TonProofReply> {
  await requireVerifiedTelegramLaunch("TON Connect is inside Telegram only. Nothing was sent.");
  return tonSign((mk, sealed) => sealedSignTonProof(mk, sealed, args), (phrase) => signTonProofFromPhrase(phrase, args));
}

/** Sign one SignData text request for the unlocked phrase wallet only. Same gates as native TON. */
export async function signTonConnectText(args: { domain: string; text: string; timestamp: number; expectedAddress: string }): Promise<TonSignDataTextReply> {
  await requireVerifiedTelegramLaunch("TON Connect is inside Telegram only. Nothing was sent.");
  return tonSign((mk, sealed) => sealedSignTonConnectText(mk, sealed, args), (phrase) => signTonConnectTextFromPhrase(phrase, args));
}

/**
 * The keystore payload policy, for the approval sheet. Display and enforcement are the same
 * function: the signer runs it again on the exact values it signs.
 */
export { decodeTonConnectMessages };

/**
 * Sign one first-party DeDust TON/pinned-jetton trade. Telegram ONLY: the server-verified
 * launch (mini-app.ts) is re-checked here, at the session signer, so no web,
 * extension, dApp or TON Connect path can reach it — then the same unlocked
 * phrase-wallet gates as native TON.
 */
export async function signDedustTrade(args: DedustTradeArgs): Promise<SignedDedustTrade> {
  await requireVerifiedTelegramLaunch("GRAM jetton trading is inside Telegram only. Nothing was sent.");
  return tonSign((mk, sealed) => sealedSignDedustTrade(mk, sealed, args), (phrase) => signDedustTradeFromPhrase(phrase, args));
}

/** STON.fi twin: identical verified-Telegram + unlocked phrase-wallet gates. */
export async function signStonfiTrade(args: DedustTradeArgs): Promise<SignedDedustTrade> {
  await requireVerifiedTelegramLaunch("GRAM jetton trading is inside Telegram only. Nothing was sent.");
  return tonSign((mk, sealed) => sealedSignStonfiTrade(mk, sealed, args), (phrase) => signStonfiTradeFromPhrase(phrase, args));
}

/**
 * Sign one GRAM staking message. Telegram ONLY: the server-verified launch is
 * re-checked here at the session signer, then the unlocked phrase-wallet gates.
 */
export async function signGramStaking(args: GramStakingArgs): Promise<SignedGramStaking> {
  await requireVerifiedTelegramLaunch("GRAM staking is inside Telegram only. Nothing was sent.");
  return tonSign((mk, sealed) => sealedSignGramStaking(mk, sealed, args), (phrase) => signGramStakingFromPhrase(phrase, args));
}

/** Sign one TON Connect transaction for the unlocked phrase wallet only. Same gates as native TON. */
export async function signTonConnect(args: TonConnectSignArgs): Promise<SignedTonTransfer> {
  await requireVerifiedTelegramLaunch("TON Connect is inside Telegram only. Nothing was sent.");
  return tonSign((mk, sealed) => sealedSignTonConnect(mk, sealed, args), (phrase) => signTonConnectFromPhrase(phrase, args));
}

const TON_CONNECT_PURPOSE = "solportal.ton-connect.sessions.v1";

/** Seal the TON Connect session list under the unlocked master key. Locked means no sessions, by design. */
export async function sealTonConnectData(plain: string): Promise<{ iv: string; ct: string }> {
  const mk = getMasterKey();
  if (!mk) throw new Error("Unlock SolPortal to continue.");
  return sealBlob(mk, TON_CONNECT_PURPOSE, plain);
}
export async function openTonConnectData(blob: { iv: string; ct: string }): Promise<string> {
  const mk = getMasterKey();
  if (!mk) throw new Error("Unlock SolPortal to continue.");
  return openBlob(mk, TON_CONNECT_PURPOSE, blob);
}

/* ---------------- RPC ---------------- */

/**
 * iOS Safari drops the odd request ("Load failed"). Retry reads; never resend a transaction blindly.
 * A 429 is retried the same way: Helius's free plan is ~10 requests/second, so a burst (Home load)
 * trips it even with credits to spare. The proxy retries upstream first; this covers a 429 the
 * client still sees. The last 429 response is returned (not thrown), so the caller gets the same
 * error it would have without the retry.
 */
const retryingFetch: typeof fetch = async (input, init) => {
  const body = typeof init?.body === "string" ? init.body : "";
  const tries = body.includes('"sendTransaction"') ? 1 : 3;
  let lastError: unknown;
  let lastRateLimited: Response | null = null;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const res = await fetch(input, init);
      if (res.status !== 429) return res;
      lastRateLimited = res;
    } catch (error) {
      lastError = error;
    }
    if (attempt < tries - 1) await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
  }
  if (lastRateLimited) return lastRateLimited;
  throw lastError;
};

let connection: Connection | null = null;
function conn(): Connection {
  connection ??= new Connection(`${window.location.origin}/api/rpc`, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: retryingFetch,
  });
  return connection;
}

export function errText(error: unknown): string {
  const stale = chunkErrorText(error);
  if (stale) return stale;
  const raw = error instanceof Error ? error.message : String(error);
  if (/load failed/i.test(raw)) return "Connection dropped. Check your signal and try again.";
  if (/insufficient funds for rent|InsufficientFundsForRent/i.test(raw))
    return "Solana rejected it: an account would end up below Solana's current rent minimum.";
  if (/insufficient (funds|lamports)|0x1\b|Attempt to debit an account but found no record/i.test(raw))
    return "Not enough SOL for this amount plus the network fee.";
  if (/blockhash not found|block height exceeded|expired/i.test(raw))
    return "The network didn't pick it up in time. Nothing was sent; try again.";
  const friendly = friendlyRpcError(error, "mainnet");
  return friendly.length > 180 ? `${friendly.slice(0, 180)}…` : friendly;
}

export function solscanTx(sig: string): string {
  return `https://solscan.io/tx/${sig}`;
}
export function solscanAccount(address: string): string {
  return `https://solscan.io/account/${address}`;
}

export async function getBalanceLamports(address: string): Promise<number> {
  return conn().getBalance(new PublicKey(address), "confirmed");
}

export async function accountExists(address: string): Promise<boolean> {
  const info = await conn().getAccountInfo(new PublicKey(address), "confirmed");
  return info !== null && info.lamports > 0;
}

export async function rentMinLamports(): Promise<number> {
  try {
    return await conn().getMinimumBalanceForRentExemption(0);
  } catch {
    return RENT_EXEMPT_MIN_LAMPORTS;
  }
}

/** Compute budget picked at review time and kept for the send, so the fee shown is the fee paid. */
export type Priority = { microLamports: number; units: number };

export type Prepared = {
  tx: Transaction;
  from: string;
  to: string;
  lamports: number;
  priority: Priority;
  lastValidBlockHeight: number;
  feeLamports: number;
  sim: { ok: true; unitsConsumed: number | null } | { ok: false; error: string };
};

function simError(err: unknown, logs: string[] | null | undefined): string {
  const blob = `${JSON.stringify(err)} ${(logs ?? []).join(" ")}`;
  if (/InsufficientFundsForRent/i.test(blob)) return "Simulation failed: an account would be left below the rent minimum.";
  if (/insufficient lamports|0x1|InsufficientFunds/i.test(blob)) return "Simulation failed: not enough SOL for this amount plus the fee.";
  if (/AccountNotFound/i.test(blob)) return "Simulation failed: this wallet has no SOL on mainnet yet.";
  return `Simulation failed: ${JSON.stringify(err).slice(0, 140)}`;
}

/** Recent prioritization fees (micro-lamports per CU) for these writable accounts; [] on failure. */
export async function recentPriorityFees(writable: string[]): Promise<number[]> {
  try {
    const list = await conn().getRecentPrioritizationFees({ lockedWritableAccounts: writable.slice(0, 128).map((a) => new PublicKey(a)) });
    return list.map((f) => f.prioritizationFee);
  } catch {
    return [];
  }
}

/** Plain transfer CU fallback when simulation can't tell (2 compute budget ixs + 1 transfer ≈ 450). */
const TRANSFER_CU_FALLBACK = 3_000;
const SIM_CU_LIMIT = 200_000;

export function buildTransferTx(from: string, to: string, lamports: number, priority: Priority, blockhash: string, lastValidBlockHeight: number): Transaction {
  const payer = new PublicKey(from);
  return new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: priority.units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priority.microLamports }),
    SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(to), lamports }),
  );
}

/**
 * Builds the transfer with a priority fee, sizes its compute limit from simulation, asks the real
 * fee for the final message. Pass `priority` to reuse an earlier pick (send-all re-prepares).
 */
export async function prepareTransfer(from: string, to: string, lamports: number, opts: { priority?: Priority } = {}): Promise<Prepared> {
  if (overCap(lamports)) throw new Error(OVER_SEND_CAP_MESSAGE);
  const [{ blockhash, lastValidBlockHeight }, fees] = await Promise.all([
    conn().getLatestBlockhash("confirmed"),
    opts.priority ? Promise.resolve([] as number[]) : recentPriorityFees([from, to]),
  ]);
  let sim: Prepared["sim"];
  let units = opts.priority?.units ?? TRANSFER_CU_FALLBACK;
  const simPrice = opts.priority?.microLamports ?? pickPriorityMicroLamports(fees, TRANSFER_CU_FALLBACK);
  try {
    const probe = buildTransferTx(from, to, lamports, { microLamports: simPrice, units: SIM_CU_LIMIT }, blockhash, lastValidBlockHeight);
    const res = await conn().simulateTransaction(new VersionedTransaction(probe.compileMessage()), { sigVerify: false, commitment: "confirmed" });
    if (res.value.err) sim = { ok: false, error: simError(res.value.err, res.value.logs) };
    else {
      sim = { ok: true, unitsConsumed: res.value.unitsConsumed ?? null };
      if (!opts.priority) units = sizeComputeUnits(res.value.unitsConsumed, TRANSFER_CU_FALLBACK);
    }
  } catch (error) {
    sim = { ok: false, error: `Couldn't simulate: ${errText(error)}` };
  }
  const priority: Priority = opts.priority ?? { units, microLamports: pickPriorityMicroLamports(fees, units) };
  const tx = buildTransferTx(from, to, lamports, priority, blockhash, lastValidBlockHeight);
  let feeLamports = DEFAULT_FEE_LAMPORTS + Math.ceil((priority.units * priority.microLamports) / 1_000_000);
  try {
    const fee = await conn().getFeeForMessage(tx.compileMessage(), "confirmed");
    if (typeof fee.value === "number") feeLamports = fee.value;
  } catch {
    /* fall back to base + priority */
  }
  return { tx, from, to, lamports, priority, lastValidBlockHeight, feeLamports, sim };
}

/** Checks a transfer about to be signed: compute budget within cap + exactly one capped System transfer. */
export function checkTransferTx(tx: Transaction): void {
  const cb = readComputeBudget(tx.instructions.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data })));
  assertPriorityWithinCap(cb, SEND_PRIORITY_MAX_LAMPORTS);
  let transfers = 0;
  for (const ix of tx.instructions) {
    if (ix.programId.equals(ComputeBudgetProgram.programId) && (ix.data[0] === 2 || ix.data[0] === 3)) continue;
    if (!ix.programId.equals(SystemProgram.programId) || ix.data.length < 12 || ix.data.readUInt32LE(0) !== 2) {
      throw new Error("Only plain SOL transfers are allowed in the beta. Nothing was sent.");
    }
    if (overCap(Number(ix.data.readBigUInt64LE(4)))) throw new Error(OVER_SEND_CAP_MESSAGE);
    transfers++;
  }
  if (transfers !== 1) throw new Error("Only plain SOL transfers are allowed in the beta. Nothing was sent.");
}

/* ---------------- landing (send + rebroadcast + poll) ---------------- */

type RpcReply = { id?: number; result?: unknown; error?: { message?: string } };

/** getSignatureStatuses + getBlockHeight as ONE batched request (counts once against /api/rpc's limit). */
async function pollBatch(sig: string): Promise<{ status: { err: unknown; confirmationStatus?: string | null } | null; blockHeight: number | null }> {
  const res = await fetch(`${window.location.origin}/api/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    cache: "no-store",
    body: JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "getSignatureStatuses", params: [[sig]] },
      { jsonrpc: "2.0", id: 2, method: "getBlockHeight", params: [{ commitment: "confirmed" }] },
    ]),
  });
  if (!res.ok) throw new Error(`poll HTTP ${res.status}`);
  const body = (await res.json()) as RpcReply[];
  if (!Array.isArray(body)) throw new Error("poll: bad reply");
  const statusReply = body.find((r) => r.id === 1);
  const heightReply = body.find((r) => r.id === 2);
  if (!statusReply || statusReply.error) throw new Error("poll: no status");
  const value = (statusReply.result as { value?: Array<{ err: unknown; confirmationStatus?: string | null } | null> } | undefined)?.value;
  const height = typeof heightReply?.result === "number" ? heightReply.result : null;
  return { status: value?.[0] ?? null, blockHeight: height };
}

function landingRpc(): LandingRpc {
  return {
    send: (raw, { skipPreflight }) =>
      conn().sendRawTransaction(raw, { skipPreflight, preflightCommitment: "confirmed", maxRetries: 0 }),
    poll: pollBatch,
  };
}

/** Sends signed bytes, rebroadcasts every ~2 s and polls until confirmed / failed / expired. */
export async function landSigned(raw: Uint8Array, lastValidBlockHeight: number, onSent?: (sig: string) => void): Promise<string> {
  const { signature } = await landTransaction({ raw, lastValidBlockHeight, rpc: landingRpc(), onSent });
  return signature;
}

/**
 * For a transaction an outside wallet already sent itself (Wallet Standard signAndSendTransaction):
 * polls until confirmed / failed / expired. "Rebroadcast" just returns the known signature.
 */
export async function awaitWalletSent(signature: string, lastValidBlockHeight: number, onSent?: (sig: string) => void): Promise<string> {
  const rpc: LandingRpc = { send: async () => signature, poll: pollBatch };
  const res = await landTransaction({ raw: new Uint8Array(), lastValidBlockHeight, rpc, onSent });
  return res.signature;
}

/**
 * Signs with the in-memory key and lands it. The blockhash is fetched right here, just before
 * signing (the review could be a minute old); amount, recipient and priority stay as reviewed.
 */
export async function signAndSend(p: Prepared, onSent?: (sig: string) => void): Promise<string> {
  const kp = getSession();
  if (!kp) throw new Error("Wallet locked. Unlock and try again; nothing was sent.");
  if (p.from !== kp.publicKey.toBase58()) throw new Error("This wallet isn't the sender. Nothing was sent.");
  const { blockhash, lastValidBlockHeight } = await conn().getLatestBlockhash("confirmed");
  const tx = buildTransferTx(p.from, p.to, p.lamports, p.priority, blockhash, lastValidBlockHeight);
  // Re-check the cap on the exact bytes about to be signed (System transfer: u32 index, u64 lamports).
  checkTransferTx(tx);
  tx.sign(kp);
  touch();
  return landSigned(tx.serialize(), lastValidBlockHeight, onSent);
}

/* ---------------- PR1 SPL / Token-2022 plain send ---------------- */

export type PreparedSplSend = {
  plan: SplSendPlan;
  ledger: SendReviewLedger;
  feeLamports: bigint;
  rentLamports: bigint;
  recipientGetsUnits: bigint;
  sourceBalanceUnits: bigint;
  intentId: string;
};

const SPL_LOCK_KEY = "solportal.splSendLock.v1";
const usedSplIntents = new Set<string>();

function readSplLock(): SendLockState {
  try {
    const raw = localStorage.getItem(SPL_LOCK_KEY);
    if (!raw) return { kind: "idle" };
    const parsed = JSON.parse(raw) as SendLockState;
    if (parsed.kind === "idle" || ((parsed.kind === "armed" || parsed.kind === "unknown") && typeof parsed.intentId === "string")) return parsed;
    return { kind: "unknown", intentId: "", corrupt: true };
  } catch {
    return { kind: "unknown", intentId: "", corrupt: true };
  }
}
function writeSplLock(state: SendLockState & { sig?: string }): boolean {
  try {
    if (state.kind === "idle") localStorage.removeItem(SPL_LOCK_KEY);
    else localStorage.setItem(SPL_LOCK_KEY, JSON.stringify(state));
    const back = splSendLockState();
    return back.kind === state.kind &&
      (state.kind === "idle" || ("intentId" in back && back.intentId === state.intentId));
  } catch { return false; }
}

/** Current SPL unknown-outcome lock, for recovery UI. */
export function splSendLockState(): SendLockState & { sig?: string } {
  try {
    const raw = localStorage.getItem(SPL_LOCK_KEY);
    if (!raw) return { kind: "idle" };
    const parsed = JSON.parse(raw) as SendLockState & { sig?: string };
    if (parsed.kind === "idle" || ((parsed.kind === "armed" || parsed.kind === "unknown") && typeof parsed.intentId === "string")) return parsed;
  } catch { /* corrupt below */ }
  return { kind: "unknown", intentId: "", corrupt: true };
}

/** Recovery: only after activity checked + duplicate acknowledged (PR0 reducer). */
export function recoverSplSendLock(): boolean {
  let state: SendLockState = splSendLockState();
  if (state.kind === "armed") state = sendLockReduce(state, { type: "broadcast-unknown", intentId: state.intentId });
  state = sendLockReduce(state, { type: "activity-checked" });
  state = sendLockReduce(state, { type: "duplicate-ack" });
  state = sendLockReduce(state, { type: "recover" });
  return state.kind === "idle" && writeSplLock(state);
}

async function fetchSplPrices(mint: string): Promise<[PriceQuote | null, PriceQuote | null]> {
  try {
    const res = await fetch(`/api/send-price?mint=${encodeURIComponent(mint)}`, { cache: "no-store" });
    if (!res.ok) return [null, null];
    const body = (await res.json()) as { quotes?: Array<{ tokenUsd: number; solUsd: number; atMs: number }> };
    const quotes = (body.quotes ?? []).filter((q) => q.tokenUsd > 0 && q.solUsd > 0)
      .map((q) => ({ solPerUnit: q.tokenUsd / q.solUsd, atMs: q.atMs }));
    return [quotes[0] ?? null, quotes[1] ?? null];
  } catch { return [null, null]; }
}

type SplChainState = {
  plan: SplSendPlan; rentLamports: bigint; recipientGetsUnits: bigint;
  sourceBalanceUnits: bigint; destBalanceUnits: bigint; capSharePct: number; valueSol: number; solPerUnit: number;
  transferFeeUnits: bigint;
};

/** Re-reads every signer input from chain + fresh prices; throws a plain refusal. */
async function readSplSendState(intent: SplSendIntent, priority?: { units: number; microLamports: number }): Promise<SplChainState> {
  const asset = splSendAsset(intent.asset.mint);
  if (!asset || asset.programId !== intent.asset.programId || asset.decimals !== intent.asset.decimals)
    throw new Error("This coin isn't in the pinned send registry, so sending is paused for it. Nothing was sent.");
  if (Date.now() > intent.expiresAtMs) throw new Error("This send review expired. Review again before sending. Nothing was sent.");
  const dest = validateSplDestination(intent);
  if (!dest.ok) throw new Error(dest.reason);
  const sourceAta = splSourceAta(asset, intent.from);
  const [mintInfo, sourceInfo, destAtaInfo, destOwnerInfo, solBalance, prices] = await Promise.all([
    conn().getAccountInfo(new PublicKey(asset.mint), "confirmed"),
    conn().getAccountInfo(sourceAta, "confirmed"),
    conn().getAccountInfo(dest.value.ata, "confirmed"),
    conn().getAccountInfo(dest.value.owner, "confirmed"),
    conn().getBalance(new PublicKey(intent.from), "confirmed"),
    fetchSplPrices(asset.mint),
  ]);
  if (!mintInfo) throw new Error("Coin mint couldn't be read, so sending is paused. Nothing was sent.");
  const mint = parseSplMint(mintInfo.owner.toBase58(), mintInfo.data, asset);
  if (!mint.ok) throw new Error(mint.reason);
  if (!sourceInfo) throw new Error(`No ${asset.symbol} account found for this wallet. Nothing was sent.`);
  const source = parseSplTokenAccount(sourceInfo.owner.toBase58(), sourceInfo.data, asset);
  if (!source.ok) throw new Error(source.reason);
  if (source.value.owner !== intent.from) throw new Error("Token account isn't owned by this wallet. Nothing was sent.");
  if (source.value.amount < intent.amountUnits) throw new Error(`Not enough ${asset.symbol} for this send. Nothing was sent.`);
  // A pasted token account (any mint) is not an owner address.
  if (destOwnerInfo && (destOwnerInfo.executable || ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"].includes(destOwnerInfo.owner.toBase58())))
    throw new Error("That's a token account, not a wallet. Paste the recipient's wallet address. Nothing was sent.");
  let createDestinationAta = false;
  let destBalance = 0n;
  if (!destAtaInfo) {
    createDestinationAta = true;
    if (mint.value.defaultFrozen)
      throw new Error("New recipient accounts for this coin start frozen, so sending is paused until they have an account. Nothing was sent.");
  } else {
    const destAcct = parseSplTokenAccount(destAtaInfo.owner.toBase58(), destAtaInfo.data, asset);
    if (!destAcct.ok) throw new Error(destAcct.reason);
    if (destAcct.value.owner !== intent.destination) throw new Error("Recipient token account owner doesn't match. Nothing was sent.");
    destBalance = destAcct.value.amount;
  }
  const rentLamports = createDestinationAta
    ? BigInt(await conn().getMinimumBalanceForRentExemption(asset.programId === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" ? 182 : 165, "confirmed"))
    : 0n;
  const cap = checkSplSendCap({ asset, amountUnits: intent.amountUnits, rentLamports, prices, nowMs: Date.now() });
  if (!cap.ok) throw new Error(cap.reason);
  if (BigInt(solBalance) < rentLamports + SPL_SEND_FEE_CEILING_LAMPORTS)
    throw new Error(`You need SOL for the network fee${createDestinationAta ? " and recipient-account rent" : ""}. Add SOL first. Nothing was sent.`);
  // Transfer fee: epoch isn't readable through the RPC allowlist, so
  // bound by the larger schedule and bind the exact net by simulation.
  const feeOlder = splTransferFee(mint.value, intent.amountUnits, 0n);
  const feeNewer = mint.value.transferFee ? splTransferFee(mint.value, intent.amountUnits, mint.value.transferFee.newerEpoch) : 0n;
  const transferFeeUnits = feeOlder > feeNewer ? feeOlder : feeNewer;
  const recipientGetsUnits = intent.amountUnits - transferFeeUnits;
  if (recipientGetsUnits <= 0n) throw new Error("This coin's transfer fee would take the whole amount, so sending is paused. Nothing was sent.");
  const plan: SplSendPlan = {
    intent: { ...intent, asset },
    sourceAta: sourceAta.toBase58(), destinationAta: dest.value.ata.toBase58(), createDestinationAta,
    units: priority?.units ?? 60_000, microLamports: priority?.microLamports ?? 10_000,
  };
  return { plan, rentLamports, recipientGetsUnits, sourceBalanceUnits: source.value.amount, destBalanceUnits: destBalance, capSharePct: cap.value.capSharePct, valueSol: cap.value.valueSol, solPerUnit: cap.value.solPerUnit, transferFeeUnits };
}

/** Simulates and binds recipient net exactly; returns sized priority + fee. */
async function simulateSplSend(state: SplChainState): Promise<{ units: number; microLamports: number; feeLamports: bigint }> {
  const { blockhash, lastValidBlockHeight } = await conn().getLatestBlockhash("confirmed");
  const probe = buildSplSendTx({ ...state.plan, units: SIM_CU_LIMIT }, blockhash, lastValidBlockHeight);
  const res = await conn().simulateTransaction(new VersionedTransaction(probe.compileMessage()), {
    sigVerify: false, commitment: "confirmed",
    accounts: { encoding: "base64", addresses: [state.plan.destinationAta] },
  });
  if (res.value.err) throw new Error(`${simError(res.value.err, res.value.logs)} Nothing was sent.`);
  const post = res.value.accounts?.[0];
  if (!post) throw new Error("Simulation couldn't prove what the recipient gets, so sending is paused. Nothing was sent.");
  const postAcct = parseSplTokenAccount(post.owner, Buffer.from(post.data[0], "base64"), state.plan.intent.asset);
  if (!postAcct.ok) throw new Error(postAcct.reason);
  // Exact net: post balance must equal reviewed recipient-gets plus
  // any pre-existing balance the state read proved (0 when creating).
  // readSplSendState re-reads dest balance at sign; here creation and
  // existing cases both bind via the delta the caller reviewed.
  if (postAcct.value.amount !== state.destBalanceUnits + state.recipientGetsUnits)
    throw new Error("Simulation shows the recipient would get a different amount than reviewed. Review again. Nothing was sent.");
  const units = sizeComputeUnits(res.value.unitsConsumed, 60_000);
  const fees = await recentPriorityFees([state.plan.intent.from, state.plan.destinationAta]);
  const microLamports = pickPriorityMicroLamports(fees, units);
  const tx = buildSplSendTx({ ...state.plan, units, microLamports }, blockhash, lastValidBlockHeight);
  let feeLamports = BigInt(DEFAULT_FEE_LAMPORTS) + BigInt(Math.ceil((units * microLamports) / 1_000_000));
  try {
    const fee = await conn().getFeeForMessage(tx.compileMessage(), "confirmed");
    if (typeof fee.value === "number") feeLamports = BigInt(fee.value);
  } catch { /* base + priority fallback */ }
  if (feeLamports > SPL_SEND_FEE_CEILING_LAMPORTS) throw new Error("Network fee is over the beta ceiling right now. Try again later. Nothing was sent.");
  return { units, microLamports, feeLamports };
}

export async function prepareSplSend(intent: SplSendIntent): Promise<PreparedSplSend> {
  if (sendLockBlocks(readSplLock()))
    throw new Error("A previous coin send is still unconfirmed. Check activity before sending again. Nothing was sent.");
  const state = await readSplSendState(intent);
  const sim = await simulateSplSend(state);
  const plan = { ...state.plan, units: sim.units, microLamports: sim.microLamports };
  const asset: SplSendAsset = plan.intent.asset;
  const amt = formatUnits(intent.amountUnits, asset.decimals);
  const gets = formatUnits(state.recipientGetsUnits, asset.decimals);
  const ledger = buildSendReviewLedger({
    youSend: `${amt} ${asset.symbol}`,
    youSendUsd: null,
    network: "Solana",
    assetIdentity: asset.mint,
    to: intent.destination, intentDestination: intent.destination,
    recipientGets: state.transferFeeUnits > 0n ? `${gets} ${asset.symbol} after the coin's transfer fee` : `${gets} ${asset.symbol}`,
    feeEstimate: `${formatUnits(sim.feeLamports + state.rentLamports, 9)} SOL${state.rentLamports > 0n ? " incl. recipient-account rent" : ""}`,
    feeMaximum: `${formatUnits(SPL_SEND_FEE_CEILING_LAMPORTS + state.rentLamports, 9)} SOL maximum`,
    betaCap: `1 SOL of value per send (uses ${state.capSharePct.toFixed(1)}%)`,
    capSharePct: state.capSharePct,
    leftInWallet: `${formatUnits(state.sourceBalanceUnits - intent.amountUnits, asset.decimals)} ${asset.symbol}`,
    checkResult: "Simulation: recipient amount checked exactly",
    finality: "Sends on Solana are final. No undo.",
    swipeLabel: `Swipe to send ${amt} ${asset.symbol} on Solana`,
  });
  if (!ledger.ok) throw new Error(ledger.reason);
  return {
    plan, ledger: ledger.value, feeLamports: sim.feeLamports, rentLamports: state.rentLamports,
    recipientGetsUnits: state.recipientGetsUnits, sourceBalanceUnits: state.sourceBalanceUnits,
    intentId: `${intent.asset.mint}:${intent.destination}:${intent.amountUnits}:${intent.expiresAtMs}`,
  };
}

/**
 * Signs an SPL send: re-reads chain state + fresh prices, rebuilds
 * exact bytes, decode-checks them, arms the unknown-outcome lock
 * BEFORE broadcast, and clears it only on confirmed/failed/expired.
 */
export async function signAndSendSpl(p: PreparedSplSend, onSent?: (sig: string) => void): Promise<string> {
  const kp = getSession();
  if (!kp) throw new Error("Wallet locked. Unlock and try again; nothing was sent.");
  if (p.plan.intent.from !== kp.publicKey.toBase58()) throw new Error("This wallet isn't the sender. Nothing was sent.");
  if (usedSplIntents.has(p.intentId)) throw new Error("This send was already submitted. Nothing was sent again.");
  if (sendLockBlocks(readSplLock())) throw new Error("A previous coin send is still unconfirmed. Nothing was sent.");
  usedSplIntents.add(p.intentId); // synchronous claim before any await: concurrent calls refuse
  let broadcast = false;
  try {
  const state = await readSplSendState(p.plan.intent, { units: p.plan.units, microLamports: p.plan.microLamports });
  if (state.plan.sourceAta !== p.plan.sourceAta || state.plan.destinationAta !== p.plan.destinationAta ||
      state.plan.createDestinationAta !== p.plan.createDestinationAta || state.recipientGetsUnits !== p.recipientGetsUnits)
    throw new Error("Send details changed since review. Review again. Nothing was sent.");
  await simulateSplSend(state);
  const { blockhash, lastValidBlockHeight } = await conn().getLatestBlockhash("confirmed");
  const tx = buildSplSendTx(state.plan, blockhash, lastValidBlockHeight);
  checkSplSendTx(tx, state.plan);
  const armed = sendLockReduce(readSplLock(), { type: "arm", intentId: p.intentId });
  if (armed.kind !== "armed" || armed.intentId !== p.intentId || !writeSplLock(armed))
    throw new Error("Send lock couldn't be stored, so nothing was signed or sent.");
  tx.sign(kp);
  touch();
  broadcast = true;
  let sentSig: string | null = null;
  try {
    const sig = await landSigned(tx.serialize(), lastValidBlockHeight, (s) => {
      sentSig = s;
      { const cur = splSendLockState(); if (cur.kind !== "idle" && cur.intentId === p.intentId) writeSplLock({ kind: "unknown", intentId: p.intentId, sig: s }); }
      onSent?.(s);
    });
    writeSplLock(sendLockReduce(readSplLock(), { type: "confirmed", intentId: p.intentId }));
    return sig;
  } catch (error) {
    const text = errText(error);
    if (isBlockhashExpired(error) || /Transaction failed on mainnet/.test(text) ||
        (!sentSig && /preflight|simulation failed|custom program error|insufficient/i.test(text))) {
      writeSplLock({ kind: "idle" });
    } else {
      { const cur = splSendLockState(); if (cur.kind !== "idle" && cur.intentId === p.intentId)
        writeSplLock({ kind: "unknown", intentId: p.intentId, ...(sentSig ? { sig: sentSig } : {}) }); }
    }
    throw error;
  }
  } catch (error) {
    if (!broadcast) usedSplIntents.delete(p.intentId);
    throw error;
  }
}


/* ---------------- PR3/PR4 Ethereum sends (native ETH + pinned ERC-20) ---------------- */

export type PreparedEthSend = {
  intent: EthSendIntent;
  from: string;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  feeMaxWei: bigint;
  balanceWei: bigint;
  ledger: SendReviewLedger;
  intentId: string;
};

const ETH_LOCK_KEY = "solportal.ethSendLock.v1";
const BNB_LOCK_KEY = "solportal.bnbSendLock.v1";
const usedEthIntents = new Set<string>();
const usedBnbIntents = new Set<string>();
let ethNonceInFlight: string | null = null;
let bnbNonceInFlight: string | null = null;

type EvmSendLock = SendLockState & { hash?: string; swapFee?: EthSwapFeeResume };

/** Chain-scoped unknown-outcome lock: Ethereum and BNB Chain nonce
 *  spaces are separate, so their locks, used-intent sets and
 *  in-flight guards are separate too — one chain's unconfirmed send
 *  never blocks (or unlocks) the other. */
function readEvmLock(key: string): EvmSendLock {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { kind: "idle" };
    const parsed = JSON.parse(raw) as SendLockState & { hash?: unknown; swapFee?: unknown };
    if (parsed.kind === "idle") return { kind: "idle" };
    // A stored swap-fee resume record must validate exact or the
    // whole lock is corrupt (fail closed, never silently dropped).
    const swapFee = parsed.swapFee === undefined ? undefined : parseEthSwapFeeResume(parsed.swapFee);
    if (parsed.swapFee !== undefined && !swapFee)
      return { kind: "unknown", intentId: "", corrupt: true };
    if (swapFee && swapFee.intentId !== parsed.intentId)
      return { kind: "unknown", intentId: "", corrupt: true };
    if (parsed.kind === "armed" && typeof parsed.intentId === "string")
      return { kind: "armed", intentId: parsed.intentId, ...(swapFee ? { swapFee } : {}) };
    if (parsed.kind === "unknown" && typeof parsed.intentId === "string" &&
        (parsed.hash === undefined || (typeof parsed.hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(parsed.hash))))
      return { kind: "unknown", intentId: parsed.intentId,
        ...(typeof parsed.hash === "string" ? { hash: parsed.hash } : {}),
        ...(swapFee ? { swapFee } : {}) };
  } catch { /* corrupt below */ }
  return { kind: "unknown", intentId: "", corrupt: true };
}
function writeEvmLock(key: string, state: EvmSendLock): boolean {
  try {
    if (state.kind === "idle") localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(state));
    const back = readEvmLock(key);
    if (back.kind !== state.kind) return false;
    if (state.kind === "idle") return true;
    if (!("intentId" in back) || back.intentId !== state.intentId) return false;
    if (state.swapFee) {
      return Boolean(back.swapFee &&
        back.swapFee.intentId === state.swapFee.intentId &&
        back.swapFee.swapHash === state.swapFee.swapHash &&
        back.swapFee.feeHash === state.swapFee.feeHash &&
        back.swapFee.feeRawTx === state.swapFee.feeRawTx &&
        back.hash === state.hash);
    }
    return true;
  } catch { return false; }
}
/** Cross-tab guard: write only if the lock still belongs to this intent. */
function writeEvmLockFor(key: string, intentId: string, state: EvmSendLock): boolean {
  const cur = readEvmLock(key);
  if (cur.kind !== "idle" && cur.intentId !== intentId) return false;
  return writeEvmLock(key, state);
}
function recoverEvmLock(key: string): boolean {
  let state: SendLockState = readEvmLock(key);
  if (state.kind === "armed") state = sendLockReduce(state, { type: "broadcast-unknown", intentId: state.intentId });
  state = sendLockReduce(state, { type: "activity-checked" });
  state = sendLockReduce(state, { type: "duplicate-ack" });
  state = sendLockReduce(state, { type: "recover" });
  return state.kind === "idle" && writeEvmLock(key, state);
}

export function ethSendLockState(): EvmSendLock { return readEvmLock(ETH_LOCK_KEY); }
function readEthLock(): EvmSendLock { return readEvmLock(ETH_LOCK_KEY); }
function writeEthLock(state: EvmSendLock): boolean { return writeEvmLock(ETH_LOCK_KEY, state); }

/** Recovery: only after activity checked + duplicate acknowledged (PR0 reducer).
 *  Refuses while a swap-fee resume record is stored: that fee must
 *  resolve through resumeEthSwapFee (chain proof), never checkboxes. */
export function recoverEthSendLock(): boolean {
  if (readEthLock().swapFee) return false;
  return recoverEvmLock(ETH_LOCK_KEY);
}

export function bnbSendLockState(): EvmSendLock { return readEvmLock(BNB_LOCK_KEY); }
function readBnbLock(): EvmSendLock { return readEvmLock(BNB_LOCK_KEY); }
function writeBnbLock(state: EvmSendLock): boolean { return writeEvmLock(BNB_LOCK_KEY, state); }
/** Recovery: activity-checked + duplicate-ack (PR0 reducer).
 *  Refuses while a BNB swap record is stored: that swap/fee must
 *  resolve through resumeBnbSwap / recoverBnbSwapLock (chain
 *  proof), never the plain-send checkboxes — clearing the lock
 *  alone would let a plain send consume the swap/fee nonce. */
export function recoverBnbSendLock(): boolean {
  if (readBnbSwapRecord() !== null) return false;
  return recoverEvmLock(BNB_LOCK_KEY);
}

type EvmRpcFn = (source: "primary" | "secondary", method: string, params: unknown[]) => Promise<unknown>;

function evmRpc(path: string, label: string): EvmRpcFn {
  return async (source, method, params) => {
    const res = await fetch(path, {
      method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
      body: JSON.stringify({ source, method, params }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => null)) as { result?: unknown; error?: string } | null;
    if (!res.ok || !body || body.error) throw new Error(body?.error ?? `${label} network couldn't be read. Nothing was sent.`);
    return body.result;
  };
}
const ethRpc: EvmRpcFn = evmRpc("/api/eth-rpc", "Ethereum");
const bnbRpc: EvmRpcFn = evmRpc("/api/bnb-rpc", "BNB Chain");
function hexQuantity(value: unknown, what: string, label = "Ethereum"): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value))
    throw new Error(`${label} ${what} couldn't be read, so sending is paused. Nothing was sent.`);
  return BigInt(value);
}

async function fetchEvmSendPrices(path: string, nativeField: string, assetId?: string): Promise<{
  native: [PriceQuote | null, PriceQuote | null];
  token: [PriceQuote | null, PriceQuote | null];
}> {
  const none: [PriceQuote | null, PriceQuote | null] = [null, null];
  try {
    const res = await fetch(assetId ? `${path}?asset=${encodeURIComponent(assetId)}` : path, { cache: "no-store" });
    if (!res.ok) return { native: none, token: none };
    const body = (await res.json()) as {
      quotes?: Array<Record<string, unknown>>;
      stableQuotes?: Array<{ assetId?: string; source?: string; solPerUnit: number; atMs: number }>;
    };
    const pickNative = (src: string) => {
      const q = (body.quotes ?? []).find((x) => x.source === src && typeof x[nativeField] === "number" && (x[nativeField] as number) > 0);
      return q ? { solPerUnit: q[nativeField] as number, atMs: q.atMs as number } : null;
    };
    const pickToken = (src: string) => {
      const q = (body.stableQuotes ?? []).find((x) => x.assetId === assetId && x.source === src && x.solPerUnit > 0);
      return q ? { solPerUnit: q.solPerUnit, atMs: q.atMs } : null;
    };
    return {
      native: [pickNative("dexscreener"), pickNative("geckoterminal")],
      token: [pickToken("dexscreener"), pickToken("geckoterminal")],
    };
  } catch { return { native: none, token: none }; }
}

async function fetchEthSendPrices(assetId?: string): Promise<{
  eth: [PriceQuote | null, PriceQuote | null];
  token: [PriceQuote | null, PriceQuote | null];
}> {
  const r = await fetchEvmSendPrices("/api/eth-send-price", "solPerEth", assetId);
  return { eth: r.native, token: r.token };
}

async function fetchEthPrices(): Promise<[PriceQuote | null, PriceQuote | null]> {
  return (await fetchEthSendPrices()).eth;
}

async function fetchBnbSendPrices(assetId?: string): Promise<{
  bnb: [PriceQuote | null, PriceQuote | null];
  token: [PriceQuote | null, PriceQuote | null];
}> {
  const r = await fetchEvmSendPrices("/api/bnb-send-price", "solPerBnb", assetId);
  return { bnb: r.native, token: r.token };
}

/**
 * Sign native ETH for the unlocked phrase/companion wallet only. Prices
 * are fetched HERE, fresh, never caller-supplied; the signer enforces
 * dual cap + fee ceilings on exact fields. The EVM key is never derived
 * from an imported Solana private key (companion phrase only there).
 */
async function signEthTransfer(args: Omit<EthSendArgs, "prices" | "nowMs">): Promise<SignedEthTransfer> {
  const prices = await fetchEthPrices();
  const full: EthSendArgs = { ...args, prices, nowMs: Date.now() };
  return tonSign((mk, sealed) => sealedSignEthTransfer(mk, sealed, full),
    async (phrase) => signEthTransferFromPhrase(phrase, full));
}

type EthChainState = {
  nonce: bigint; balanceWei: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint;
  feeMaxWei: bigint; capSharePct: number; valueSol: number;
};

/** Two-endpoint cross-checked chain read; any disagreement refuses. */
async function readEthSendState(from: string, intent: EthSendIntent): Promise<EthChainState> {
  if (!Number.isFinite(intent.expiresAtMs) || Date.now() > intent.expiresAtMs)
    throw new Error("This send review expired. Review again before sending. Nothing was sent.");
  const dest = validateEthDestination(intent.destination, from);
  if (!dest.ok) throw new Error(dest.reason);
  const read = async (source: "primary" | "secondary") => {
    const [chainId, nonce, balance, block, priority, code] = await Promise.all([
      ethRpc(source, "eth_chainId", []),
      ethRpc(source, "eth_getTransactionCount", [from, "pending"]),
      ethRpc(source, "eth_getBalance", [from, "latest"]),
      ethRpc(source, "eth_getBlockByNumber", ["latest", false]),
      ethRpc(source, "eth_maxPriorityFeePerGas", []),
      ethRpc(source, "eth_getCode", [dest.value.address, "latest"]),
    ]);
    const baseFee = (block as { baseFeePerGas?: unknown } | null)?.baseFeePerGas;
    return {
      chainId: hexQuantity(chainId, "chain"),
      nonce: hexQuantity(nonce, "nonce"),
      balance: hexQuantity(balance, "balance"),
      baseFee: hexQuantity(baseFee, "base fee"),
      priority: hexQuantity(priority, "priority fee"),
      code,
    };
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  if (a.chainId !== 1n || b.chainId !== 1n)
    throw new Error("Ethereum network check failed (wrong chain). Nothing was sent.");
  if (a.nonce !== b.nonce)
    throw new Error("Ethereum reads disagree on the nonce, so sending is paused. Nothing was sent.");
  if (a.code !== "0x" || b.code !== "0x")
    throw new Error("That's a contract address, not a wallet. Paste a wallet address. Nothing was sent.");
  const balanceWei = a.balance < b.balance ? a.balance : b.balance;
  const baseFee = a.baseFee > b.baseFee ? a.baseFee : b.baseFee;
  let priority = a.priority > b.priority ? a.priority : b.priority;
  if (priority < 1_000_000n) priority = 1_000_000n; // 0.001 gwei floor
  const maxFeePerGas = baseFee * 2n + priority;
  const prices = await fetchEthPrices();
  const cap = checkEthSendCap({
    amountWei: intent.amountWei, maxFeePerGas, maxPriorityFeePerGas: priority,
    gasLimit: ETH_GAS_LIMIT, prices, nowMs: Date.now(),
  });
  if (!cap.ok) throw new Error(cap.reason);
  if (balanceWei < intent.amountWei + cap.value.feeMaxWei)
    throw new Error(`Not enough ETH: this send needs ${formatEth(intent.amountWei + cap.value.feeMaxWei)} ETH including the fee maximum. Nothing was sent.`);
  return {
    nonce: a.nonce, balanceWei, maxFeePerGas, maxPriorityFeePerGas: priority,
    feeMaxWei: cap.value.feeMaxWei, capSharePct: cap.value.capSharePct, valueSol: cap.value.valueSol,
  };
}

export async function prepareEthSend(intent: EthSendIntent): Promise<PreparedEthSend> {
  if (sendLockBlocks(readEthLock()))
    throw new Error("A previous ETH send is still unconfirmed. Check activity before sending again. Nothing was sent.");
  const addresses = await getMultichainAddresses();
  if (addresses.kind !== "ok")
    throw new Error("Add companion other-chain addresses in Security first. Nothing was sent.");
  const from = addresses.addresses.evm;
  const state = await readEthSendState(from, intent);
  const amt = formatEth(intent.amountWei);
  const ledger = buildSendReviewLedger({
    youSend: `${amt} ETH`,
    youSendUsd: null,
    network: "Ethereum",
    assetIdentity: "Native coin",
    to: intent.destination, intentDestination: intent.destination,
    recipientGets: `${amt} ETH`,
    feeEstimate: `up to ${formatEth(state.feeMaxWei)} ETH network fee`,
    feeMaximum: `${formatEth(state.feeMaxWei)} ETH maximum`,
    betaCap: `0.04 ETH and 1 SOL of value per send (uses ${state.capSharePct.toFixed(1)}%)`,
    capSharePct: state.capSharePct,
    leftInWallet: `${formatEth(state.balanceWei - intent.amountWei - state.feeMaxWei)} ETH after the fee maximum`,
    checkResult: "Chain, nonce and balance checked on two Ethereum reads",
    finality: "Sends on Ethereum are final. No undo.",
    swipeLabel: `Swipe to send ${amt} ETH on Ethereum`,
  });
  if (!ledger.ok) throw new Error(ledger.reason);
  return {
    intent, from, nonce: state.nonce, maxFeePerGas: state.maxFeePerGas,
    maxPriorityFeePerGas: state.maxPriorityFeePerGas, feeMaxWei: state.feeMaxWei,
    balanceWei: state.balanceWei, ledger: ledger.value,
    intentId: `eth:${from.toLowerCase()}:${intent.destination.toLowerCase()}:${intent.amountWei}:${intent.expiresAtMs}`,
  };
}

type EthReceipt = { status: "0x1" | "0x0" } | null;
/** Receipt counts only when BOTH endpoints return it bound to hash/from/to and agree. */
async function readEthReceiptBoth(hash: string, from: string, to: string, rpc: EvmRpcFn = ethRpc): Promise<EthReceipt> {
  const read = async (source: "primary" | "secondary"): Promise<EthReceipt> => {
    try {
      const r = await rpc(source, "eth_getTransactionReceipt", [hash]) as
        { status?: unknown; transactionHash?: unknown; from?: unknown; to?: unknown } | null;
      if (!r || typeof r !== "object") return null;
      if (typeof r.transactionHash !== "string" || r.transactionHash.toLowerCase() !== hash.toLowerCase()) return null;
      if (typeof r.from !== "string" || r.from.toLowerCase() !== from.toLowerCase()) return null;
      if (typeof r.to !== "string" || r.to.toLowerCase() !== to.toLowerCase()) return null;
      return r.status === "0x1" || r.status === "0x0" ? { status: r.status } : null;
    } catch { return null; }
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  return a && b && a.status === b.status ? a : null;
}
/** Chain proof our tx cannot land (pure rule in eth-send.ts): nonce
 *  strictly advanced on both reads + explicit no-receipt each side.
 *  Error text alone never clears the lock. */
async function ethProofNotLanded(p: { from: string; nonce: bigint }, hash: string, rpc: EvmRpcFn = ethRpc): Promise<boolean> {
  const receiptState = async (source: "primary" | "secondary"): Promise<"absent" | "present" | "unreadable"> => {
    try {
      const r = await rpc(source, "eth_getTransactionReceipt", [hash]);
      return r === null ? "absent" : "present";
    } catch { return "unreadable"; }
  };
  const nonceState = async (source: "primary" | "secondary"): Promise<bigint | null> => {
    try { return hexQuantity(await rpc(source, "eth_getTransactionCount", [p.from, "latest"]), "nonce"); }
    catch { return null; }
  };
  const [receiptA, receiptB, latestNonceA, latestNonceB] = await Promise.all([
    receiptState("primary"), receiptState("secondary"), nonceState("primary"), nonceState("secondary"),
  ]);
  return ethNotLandedProof({ reviewedNonce: p.nonce, latestNonceA, latestNonceB, receiptA, receiptB });
}
function writeEthLockFor(intentId: string, state: EvmSendLock): boolean {
  return writeEvmLockFor(ETH_LOCK_KEY, intentId, state);
}
function writeBnbLockFor(intentId: string, state: EvmSendLock): boolean {
  return writeEvmLockFor(BNB_LOCK_KEY, intentId, state);
}
async function pollEvmOutcome(
  p: { intentId: string; from: string }, hash: string, receiptTo: string,
  rpc: EvmRpcFn, writeFor: (intentId: string, state: EvmSendLock) => boolean,
  lockKey: string, networkLabel: string, symbol: string,
): Promise<string> {
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const receipt = await readEthReceiptBoth(hash, p.from, receiptTo, rpc);
    if (receipt?.status === "0x1") {
      writeFor(p.intentId, sendLockReduce(readEvmLock(lockKey), { type: "confirmed", intentId: p.intentId }));
      return hash;
    }
    if (receipt?.status === "0x0") {
      writeFor(p.intentId, sendLockReduce(readEvmLock(lockKey), { type: "failed", intentId: p.intentId }));
      throw new Error(`${networkLabel} send failed on-chain. The fee may still have been charged. Nothing was sent again.`);
    }
  }
  throw new Error(`${symbol} send is still unconfirmed. Check activity before sending again — the send lock stays on.`);
}
async function pollEthOutcome(p: { intentId: string; from: string }, hash: string, receiptTo: string): Promise<string> {
  return pollEvmOutcome(p, hash, receiptTo, ethRpc, writeEthLockFor, ETH_LOCK_KEY, "Ethereum", "ETH");
}
async function pollBnbOutcome(p: { intentId: string; from: string }, hash: string, receiptTo: string): Promise<string> {
  return pollEvmOutcome(p, hash, receiptTo, bnbRpc, writeBnbLockFor, BNB_LOCK_KEY, "BNB Chain", "BNB");
}

/**
 * Signs and broadcasts one reviewed ETH send. Re-reads chain state,
 * arms the unknown-outcome lock BEFORE signing, clears it only on
 * two-endpoint chain proof. Pre-broadcast refusals clear the armed
 * lock (zero signatures, bytes never left the device).
 *
 * onSigned fires synchronously after signing and BEFORE broadcast,
 * mirroring the claim-funding onHashes callback, so a payer receipt can
 * capture the hash while it still exists only on this device. It
 * receives the hash string only — never the signed bytes — so it cannot
 * alter the destination, amount, caps or fees the signer already bound.
 * If onSigned throws, nothing is broadcast: the armed lock clears and
 * the intent stays reusable, exactly like any pre-broadcast refusal.
 * onSent still fires only on broadcast acceptance / already-known.
 */
export async function signAndSendEth(
  p: PreparedEthSend,
  onSent?: (hash: string) => void,
  onSigned?: (hash: string) => void,
): Promise<string> {
  if (usedEthIntents.has(p.intentId)) throw new Error("This send was already submitted. Nothing was sent again.");
  if (sendLockBlocks(readEthLock())) throw new Error("A previous ETH send is still unconfirmed. Nothing was sent.");
  if (ethNonceInFlight !== null) throw new Error("Another ETH send is in flight. Nothing was sent.");
  usedEthIntents.add(p.intentId); // synchronous claim before any await
  ethNonceInFlight = p.intentId;
  let broadcast = false;
  try {
    const addresses = await getMultichainAddresses();
    if (addresses.kind !== "ok" || addresses.addresses.evm.toLowerCase() !== p.from.toLowerCase())
      throw new Error("This wallet isn't the Ethereum sender. Nothing was sent.");
    const state = await readEthSendState(p.from, p.intent);
    if (state.nonce !== p.nonce)
      throw new Error("Ethereum nonce changed since review. Review again. Nothing was sent.");
    if (state.maxFeePerGas > p.maxFeePerGas || state.maxPriorityFeePerGas > p.maxPriorityFeePerGas)
      throw new Error("Ethereum fee rose above the reviewed maximum. Review again. Nothing was sent.");
    const armed = sendLockReduce(readEthLock(), { type: "arm", intentId: p.intentId });
    if (armed.kind !== "armed" || armed.intentId !== p.intentId || !writeEthLock(armed))
      throw new Error("Send lock couldn't be stored, so nothing was signed or sent.");
    const signed = await signEthTransfer({
      destination: p.intent.destination,
      amountWei: p.intent.amountWei,
      nonce: p.nonce,
      maxFeePerGas: p.maxFeePerGas,
      maxPriorityFeePerGas: p.maxPriorityFeePerGas,
      expectedFrom: p.from,
      expiresAtMs: p.intent.expiresAtMs,
    });
    // Capture point: signed, not yet broadcast. A throw here aborts with
    // broadcast still false, so the catch below clears the armed lock.
    onSigned?.(signed.hash);
    touch();
    broadcast = true;
    const hash = signed.hash;
    try {
      const result = await ethRpc("primary", "eth_sendRawTransaction", [signed.rawTx]);
      if (typeof result !== "string" || result.toLowerCase() !== hash.toLowerCase())
        throw new Error("Ethereum broadcast answer didn't match the signed send. Check activity before sending again.");
    } catch (error) {
      const text = errText(error);
      // "Already known" means this exact tx IS in the mempool: pending.
      if (/already known/i.test(text)) {
        writeEthLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash });
        onSent?.(hash);
        return pollEthOutcome(p, hash, p.intent.destination);
      }
      if (/nonce too low|insufficient funds/i.test(text) && await ethProofNotLanded(p, hash)) {
        writeEthLockFor(p.intentId, { kind: "idle" });
        throw new Error(`${text} Nothing was sent again.`);
      }
      writeEthLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash });
      throw error;
    }
    writeEthLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash });
    onSent?.(hash);
    return pollEthOutcome(p, hash, p.intent.destination);
  } catch (error) {
    if (!broadcast) {
      usedEthIntents.delete(p.intentId);
      const lock = readEthLock();
      if (lock.kind === "armed" && lock.intentId === p.intentId) writeEthLock({ kind: "idle" });
    }
    throw error;
  } finally {
    ethNonceInFlight = null;
  }
}

/* ---------------- ETH claim link funding (PR2) ---------------- */

export type PreparedEthClaimFund = {
  intent: EthClaimFundIntent;
  from: string;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  balanceWei: bigint;
  plan: EthClaimFundPlan;
  ledger: SendReviewLedger;
  intentId: string;
};

/** Sign two-leg ETH claim funding; prices fetched HERE fresh, signer pins fee wallet + caps. */
async function signEthClaimFunding(args: Omit<EthClaimFundingArgs, "prices" | "nowMs">): Promise<SignedEthClaimFunding> {
  const prices = await fetchEthPrices();
  const full: EthClaimFundingArgs = { ...args, prices, nowMs: Date.now() };
  return tonSign((mk, sealed) => sealedSignEthClaimFunding(mk, sealed, full),
    async (phrase) => signEthClaimFundingFromPhrase(phrase, full));
}

/**
 * Two-endpoint cross-checked read for claim funding: chainId 1,
 * agreeing pending nonce, envelope + fee wallet plain EOAs (no
 * code), balance covers total debit maximum. The envelope must be
 * fresh: nonce 0 and zero balance on both reads, or a reused
 * envelope could already be claimed/swept.
 */
async function readEthClaimFundState(from: string, intent: EthClaimFundIntent): Promise<{
  nonce: bigint; balanceWei: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; plan: EthClaimFundPlan;
}> {
  if (intent.feeDestination !== ETH_CLAIM_FEE_WALLET)
    throw new Error("The fee destination isn't SolPortal's pinned ETH fee wallet. Nothing was sent.");
  const envelope = validateEthDestination(intent.envelopeAddress, from);
  if (!envelope.ok) throw new Error(envelope.reason);
  const read = async (source: "primary" | "secondary") => {
    const [chainId, nonce, balance, block, priority, envelopeCode, feeCode, envelopeNonce, envelopeBalance] = await Promise.all([
      ethRpc(source, "eth_chainId", []),
      ethRpc(source, "eth_getTransactionCount", [from, "pending"]),
      ethRpc(source, "eth_getBalance", [from, "latest"]),
      ethRpc(source, "eth_getBlockByNumber", ["latest", false]),
      ethRpc(source, "eth_maxPriorityFeePerGas", []),
      ethRpc(source, "eth_getCode", [envelope.value.address, "latest"]),
      ethRpc(source, "eth_getCode", [ETH_CLAIM_FEE_WALLET, "latest"]),
      ethRpc(source, "eth_getTransactionCount", [envelope.value.address, "latest"]),
      ethRpc(source, "eth_getBalance", [envelope.value.address, "latest"]),
    ]);
    const baseFee = (block as { baseFeePerGas?: unknown } | null)?.baseFeePerGas;
    return {
      chainId: hexQuantity(chainId, "chain"), nonce: hexQuantity(nonce, "nonce"),
      balance: hexQuantity(balance, "balance"), baseFee: hexQuantity(baseFee, "base fee"),
      priority: hexQuantity(priority, "priority fee"), envelopeCode, feeCode,
      envelopeNonce: hexQuantity(envelopeNonce, "envelope nonce"),
      envelopeBalance: hexQuantity(envelopeBalance, "envelope balance"),
    };
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  if (a.chainId !== 1n || b.chainId !== 1n)
    throw new Error("Ethereum network check failed (wrong chain). Nothing was sent.");
  if (a.nonce !== b.nonce)
    throw new Error("Ethereum reads disagree on the nonce, so sending is paused. Nothing was sent.");
  if (a.envelopeCode !== "0x" || b.envelopeCode !== "0x" || a.feeCode !== "0x" || b.feeCode !== "0x")
    throw new Error("Claim envelope or fee wallet check failed. Nothing was sent.");
  if (a.envelopeNonce !== 0n || b.envelopeNonce !== 0n || a.envelopeBalance !== 0n || b.envelopeBalance !== 0n)
    throw new Error("That claim envelope isn't fresh. Make a new link. Nothing was sent.");
  const balanceWei = a.balance < b.balance ? a.balance : b.balance;
  const baseFee = a.baseFee > b.baseFee ? a.baseFee : b.baseFee;
  let priority = a.priority > b.priority ? a.priority : b.priority;
  if (priority < 1_000_000n) priority = 1_000_000n;
  const maxFeePerGas = baseFee * 2n + priority;
  const prices = await fetchEthPrices();
  const checked = checkEthClaimFund({
    intent, senderAddress: from, maxFeePerGas, maxPriorityFeePerGas: priority,
    prices, nowMs: Date.now(),
  });
  if (!checked.ok) throw new Error(checked.reason);
  if (balanceWei < checked.value.totalDebitWei)
    throw new Error(`Not enough ETH: this link needs up to ${formatEth(checked.value.totalDebitWei)} ETH including fee, gas reserve and network fee maximum. Nothing was sent.`);
  return { nonce: a.nonce, balanceWei, maxFeePerGas, maxPriorityFeePerGas: priority, plan: checked.value };
}

export async function prepareEthClaimFund(intent: EthClaimFundIntent): Promise<PreparedEthClaimFund> {
  if (sendLockBlocks(readEthLock()))
    throw new Error("A previous ETH send is still unconfirmed. Check activity before sending again. Nothing was sent.");
  const addresses = await getMultichainAddresses();
  if (addresses.kind !== "ok")
    throw new Error("Add companion other-chain addresses in Security first. Nothing was sent.");
  const from = addresses.addresses.evm;
  const state = await readEthClaimFundState(from, intent);
  const amt = formatEth(intent.amountWei);
  const ledger = buildSendReviewLedger({
    youSend: `${amt} ETH by claim link`,
    youSendUsd: null,
    network: "Ethereum",
    assetIdentity: "Native coin · claim envelope",
    to: intent.envelopeAddress, intentDestination: intent.envelopeAddress,
    recipientGets: `${amt} ETH plus unused gas reserve`,
    feeEstimate: `0.5% fee ${formatEth(state.plan.feeWei)} ETH + up to ${formatEth(state.plan.fundingGasMaxWei)} ETH network fee`,
    feeMaximum: `${formatEth(state.plan.totalDebitWei)} ETH maximum total`,
    betaCap: `0.04 ETH and 0.5 SOL of value per claim link (uses ${state.plan.capSharePct.toFixed(1)}%)`,
    capSharePct: state.plan.capSharePct,
    leftInWallet: `${formatEth(state.balanceWei - state.plan.totalDebitWei)} ETH after the maximum`,
    checkResult: "Chain, nonce, balance, fresh envelope and pinned fee wallet checked on two Ethereum reads",
    finality: "Anyone with the link can claim it. Private DM only. Take it back until it's claimed.",
    swipeLabel: `Swipe to seal ${amt} ETH in a claim link`,
  });
  if (!ledger.ok) throw new Error(ledger.reason);
  return {
    intent, from, nonce: state.nonce, maxFeePerGas: state.maxFeePerGas,
    maxPriorityFeePerGas: state.maxPriorityFeePerGas, balanceWei: state.balanceWei,
    plan: state.plan, ledger: ledger.value,
    intentId: `eth-claim:${from.toLowerCase()}:${intent.envelopeAddress.toLowerCase()}:${intent.amountWei}:${intent.reviewExpiresAtMs}`,
  };
}

/**
 * Broadcasts fee leg (nonce N) then envelope leg (N+1); the link is
 * revealed by the caller ONLY when this resolves, which requires
 * both receipts 0x1 on two endpoints. Any unknown outcome keeps
 * the ETH send lock on and throws — the saved pending dispatch
 * row is the recovery path (check / take back the envelope).
 */
export async function signAndSendEthClaimFund(
  p: PreparedEthClaimFund,
  onHashes?: (hashes: { feeHash: string; envelopeHash: string; feeRaw: string; envelopeRaw: string }) => void,
): Promise<{ feeHash: string; envelopeHash: string }> {
  if (usedEthIntents.has(p.intentId)) throw new Error("This claim link was already submitted. Nothing was sent again.");
  if (sendLockBlocks(readEthLock())) throw new Error("A previous ETH send is still unconfirmed. Nothing was sent.");
  if (ethNonceInFlight !== null) throw new Error("Another ETH send is in flight. Nothing was sent.");
  usedEthIntents.add(p.intentId);
  ethNonceInFlight = p.intentId;
  let broadcast = false;
  try {
    const addresses = await getMultichainAddresses();
    if (addresses.kind !== "ok" || addresses.addresses.evm.toLowerCase() !== p.from.toLowerCase())
      throw new Error("This wallet isn't the Ethereum sender. Nothing was sent.");
    const state = await readEthClaimFundState(p.from, p.intent);
    if (state.nonce !== p.nonce)
      throw new Error("Ethereum nonce changed since review. Review again. Nothing was sent.");
    if (state.maxFeePerGas > p.maxFeePerGas || state.maxPriorityFeePerGas > p.maxPriorityFeePerGas)
      throw new Error("Ethereum fee rose above the reviewed maximum. Review again. Nothing was sent.");
    if (state.plan.envelopeValueWei !== p.plan.envelopeValueWei || state.plan.feeWei !== p.plan.feeWei)
      throw new Error("Claim amounts changed since review. Review again. Nothing was sent.");
    const armed = sendLockReduce(readEthLock(), { type: "arm", intentId: p.intentId });
    if (armed.kind !== "armed" || armed.intentId !== p.intentId || !writeEthLock(armed))
      throw new Error("Send lock couldn't be stored, so nothing was signed or sent.");
    const signed = await signEthClaimFunding({
      intent: p.intent, nonce: p.nonce,
      maxFeePerGas: p.maxFeePerGas, maxPriorityFeePerGas: p.maxPriorityFeePerGas,
      expectedFrom: p.from,
    });
    touch();
    broadcast = true;
    const hashes = { feeHash: signed.fee.hash, envelopeHash: signed.envelope.hash };
    onHashes?.({ ...hashes, feeRaw: signed.fee.rawTx, envelopeRaw: signed.envelope.rawTx });
    const sendLeg = async (rawTx: string, hash: string) => {
      try {
        const result = await ethRpc("primary", "eth_sendRawTransaction", [rawTx]);
        if (typeof result !== "string" || result.toLowerCase() !== hash.toLowerCase())
          throw new Error("Ethereum broadcast answer didn't match the signed send. Check activity before sending again.");
      } catch (error) {
        if (/already known/i.test(errText(error))) return;
        throw error;
      }
    };
    try {
      await sendLeg(signed.fee.rawTx, signed.fee.hash);
      await sendLeg(signed.envelope.rawTx, signed.envelope.hash);
    } catch (error) {
      writeEthLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash: signed.envelope.hash });
      throw error;
    }
    writeEthLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash: signed.envelope.hash });
    // Both receipts must land; pollEthOutcome clears the lock on the
    // envelope receipt, so confirm the fee leg first without clearing.
    let feeOk = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      const feeReceipt = await readEthReceiptBoth(signed.fee.hash, p.from, ETH_CLAIM_FEE_WALLET);
      if (feeReceipt?.status === "0x1") { feeOk = true; break; }
      if (feeReceipt?.status === "0x0") break;
      if (attempt < 29) await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    // Envelope poll always runs so the unknown-outcome lock can clear
    // even when the fee leg failed/timed out (partial-leg recovery).
    await pollEthOutcome(p, signed.envelope.hash, p.intent.envelopeAddress);
    if (!feeOk)
      throw new Error("ETH claim funding is still unconfirmed. The link was not revealed — Resume it from your dispatches before sending again.");
    return hashes;
  } catch (error) {
    if (!broadcast) {
      usedEthIntents.delete(p.intentId);
      const lock = readEthLock();
      if (lock.kind === "armed" && lock.intentId === p.intentId) writeEthLock({ kind: "idle" });
    }
    throw error;
  } finally {
    ethNonceInFlight = null;
  }
}

/* ---------------- PR4 Ethereum ERC-20 send (USDC/USDT + ETH Market 5) ---------------- */

export type PreparedErc20Send = {
  intent: Erc20SendIntent;
  asset: Erc20SendAsset;
  from: string;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  feeMaxWei: bigint;
  ethBalanceWei: bigint;
  tokenBalanceUnits: bigint;
  ledger: SendReviewLedger;
  intentId: string;
};

/**
 * Sign pinned ERC-20 for the unlocked phrase/companion wallet only.
 * Prices (token + ETH legs) fetched HERE, fresh, never caller-
 * supplied; signer enforces dual cap + fee ceilings on exact fields.
 */
async function signErc20Transfer(args: Omit<Erc20SendArgs, "tokenPrices" | "ethPrices" | "nowMs">): Promise<SignedErc20Transfer> {
  const prices = await fetchEthSendPrices(args.assetId);
  const full: Erc20SendArgs = { ...args, tokenPrices: prices.token, ethPrices: prices.eth, nowMs: Date.now() };
  return tonSign((mk, sealed) => sealedSignErc20Transfer(mk, sealed, full),
    async (phrase) => signErc20TransferFromPhrase(phrase, full));
}

type Erc20ChainState = {
  nonce: bigint; ethBalanceWei: bigint; tokenBalanceUnits: bigint;
  maxFeePerGas: bigint; maxPriorityFeePerGas: bigint;
  feeMaxWei: bigint; capSharePct: number; valueSol: number;
};

/** Simulation result is success only on explicit empty (USDT) or true (USDC) return. */
function erc20SimOk(result: unknown): boolean {
  return result === "0x" || result === `0x${"0".repeat(63)}1`;
}

/**
 * Two-endpoint cross-checked chain read; any disagreement refuses.
 * Both endpoints must agree on chainId 1 and pending nonce, show the
 * pinned contract deployed (identical code), recipient as a plain
 * wallet (no code), and simulate the exact transfer successfully.
 * Balances take the lower read; fees take the higher.
 */
async function readErc20SendState(from: string, intent: Erc20SendIntent): Promise<Erc20ChainState> {
  const asset = erc20SendAsset(intent.assetId);
  if (!asset) throw new Error("Only pinned coins on Ethereum can be sent here. Nothing was sent.");
  if (!Number.isFinite(intent.expiresAtMs) || Date.now() > intent.expiresAtMs)
    throw new Error("This send review expired. Review again before sending. Nothing was sent.");
  const dest = validateEthDestination(intent.destination, from);
  if (!dest.ok) throw new Error(dest.reason);
  if (dest.value.address.toLowerCase() === asset.contract.toLowerCase())
    throw new Error(`That's the ${asset.symbol} contract itself, not a wallet. Nothing was sent.`);
  const transferData = bytesHex(erc20TransferCalldata(dest.value.address, intent.amountUnits, asset));
  const read = async (source: "primary" | "secondary") => {
    const [chainId, nonce, ethBalance, tokenBalance, block, priority, destCode, contractCode, sim] = await Promise.all([
      ethRpc(source, "eth_chainId", []),
      ethRpc(source, "eth_getTransactionCount", [from, "pending"]),
      ethRpc(source, "eth_getBalance", [from, "latest"]),
      ethRpc(source, "eth_call", [{ to: asset.contract, data: erc20BalanceOfCalldata(from) }, "latest"]),
      ethRpc(source, "eth_getBlockByNumber", ["latest", false]),
      ethRpc(source, "eth_maxPriorityFeePerGas", []),
      ethRpc(source, "eth_getCode", [dest.value.address, "latest"]),
      ethRpc(source, "eth_getCode", [asset.contract, "latest"]),
      ethRpc(source, "eth_call", [{ from, to: asset.contract, data: transferData, value: "0x0" }, "latest"]),
    ]);
    const baseFee = (block as { baseFeePerGas?: unknown } | null)?.baseFeePerGas;
    return {
      chainId: hexQuantity(chainId, "chain"),
      nonce: hexQuantity(nonce, "nonce"),
      ethBalance: hexQuantity(ethBalance, "balance"),
      tokenBalance: hexQuantity(tokenBalance, `${asset.symbol} balance`),
      baseFee: hexQuantity(baseFee, "base fee"),
      priority: hexQuantity(priority, "priority fee"),
      destCode, contractCode, sim,
    };
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  if (a.chainId !== 1n || b.chainId !== 1n)
    throw new Error("Ethereum network check failed (wrong chain). Nothing was sent.");
  if (a.nonce !== b.nonce)
    throw new Error("Ethereum reads disagree on the nonce, so sending is paused. Nothing was sent.");
  if (a.destCode !== "0x" || b.destCode !== "0x")
    throw new Error("That's a contract address, not a wallet. Paste a wallet address. Nothing was sent.");
  if (typeof a.contractCode !== "string" || a.contractCode === "0x" || a.contractCode !== b.contractCode)
    throw new Error(`The ${asset.symbol} contract couldn't be verified on Ethereum. Nothing was sent.`);
  if (!erc20SimOk(a.sim) || !erc20SimOk(b.sim))
    throw new Error(`This ${asset.symbol} transfer would fail on Ethereum (simulation refused it). Nothing was sent.`);
  const ethBalanceWei = a.ethBalance < b.ethBalance ? a.ethBalance : b.ethBalance;
  const tokenBalanceUnits = a.tokenBalance < b.tokenBalance ? a.tokenBalance : b.tokenBalance;
  const baseFee = a.baseFee > b.baseFee ? a.baseFee : b.baseFee;
  let priority = a.priority > b.priority ? a.priority : b.priority;
  if (priority < 1_000_000n) priority = 1_000_000n; // 0.001 gwei floor
  const maxFeePerGas = baseFee * 2n + priority;
  const prices = await fetchEthSendPrices(asset.id);
  const cap = checkErc20SendCap({
    asset, amountUnits: intent.amountUnits, maxFeePerGas, maxPriorityFeePerGas: priority,
    gasLimit: ERC20_GAS_LIMIT, tokenPrices: prices.token, ethPrices: prices.eth, nowMs: Date.now(),
  });
  if (!cap.ok) throw new Error(cap.reason);
  if (tokenBalanceUnits < intent.amountUnits)
    throw new Error(`Not enough ${asset.symbol} on Ethereum: balance is ${formatUnits(tokenBalanceUnits, asset.decimals)} ${asset.symbol}. Nothing was sent.`);
  if (ethBalanceWei < cap.value.feeMaxWei)
    throw new Error(`Not enough ETH for gas: this send needs up to ${formatEth(cap.value.feeMaxWei)} ETH for the network fee. Nothing was sent.`);
  return {
    nonce: a.nonce, ethBalanceWei, tokenBalanceUnits, maxFeePerGas, maxPriorityFeePerGas: priority,
    feeMaxWei: cap.value.feeMaxWei, capSharePct: cap.value.capSharePct, valueSol: cap.value.valueSol,
  };
}

export async function prepareErc20Send(intent: Erc20SendIntent): Promise<PreparedErc20Send> {
  const asset = erc20SendAsset(intent.assetId);
  if (!asset) throw new Error("Only pinned coins on Ethereum can be sent here. Nothing was sent.");
  if (sendLockBlocks(readEthLock()))
    throw new Error("A previous Ethereum send is still unconfirmed. Check activity before sending again. Nothing was sent.");
  const addresses = await getMultichainAddresses();
  if (addresses.kind !== "ok")
    throw new Error("Add companion other-chain addresses in Security first. Nothing was sent.");
  const from = addresses.addresses.evm;
  const state = await readErc20SendState(from, intent);
  const amt = formatUnits(intent.amountUnits, asset.decimals);
  const ledger = buildSendReviewLedger({
    youSend: `${amt} ${asset.symbol} on Ethereum`,
    youSendUsd: null,
    network: "Ethereum",
    assetIdentity: asset.contract,
    to: intent.destination, intentDestination: intent.destination,
    recipientGets: `${amt} ${asset.symbol}`,
    feeEstimate: `up to ${formatEth(state.feeMaxWei)} ETH network fee (gas)`,
    feeMaximum: `${formatEth(state.feeMaxWei)} ETH maximum`,
    betaCap: `${asset.capLabel} ${asset.symbol} and 1 SOL of value per send including gas maximum, lower wins (uses ${state.capSharePct.toFixed(1)}%)`,
    capSharePct: state.capSharePct,
    leftInWallet: `${formatUnits(state.tokenBalanceUnits - intent.amountUnits, asset.decimals)} ${asset.symbol} · ${formatEth(state.ethBalanceWei - state.feeMaxWei)} ETH after the fee maximum`,
    checkResult: "Chain, nonce, balances, contract and transfer simulation checked on two Ethereum reads",
    finality: "Sends on Ethereum are final. No undo.",
    swipeLabel: `Swipe to send ${amt} ${asset.symbol} on Ethereum`,
  });
  if (!ledger.ok) throw new Error(ledger.reason);
  return {
    intent, asset, from, nonce: state.nonce, maxFeePerGas: state.maxFeePerGas,
    maxPriorityFeePerGas: state.maxPriorityFeePerGas, feeMaxWei: state.feeMaxWei,
    ethBalanceWei: state.ethBalanceWei, tokenBalanceUnits: state.tokenBalanceUnits,
    ledger: ledger.value,
    intentId: `erc20:${asset.id}:${from.toLowerCase()}:${intent.destination.toLowerCase()}:${intent.amountUnits}:${intent.expiresAtMs}`,
  };
}

/**
 * Signs and broadcasts one reviewed ERC-20 send. Same shared
 * Ethereum lock/nonce lane as native ETH (one nonce space): re-reads
 * chain state, arms the unknown-outcome lock BEFORE signing, clears
 * it only on two-endpoint chain proof. Pre-broadcast refusals clear
 * the armed lock (zero signatures, bytes never left the device).
 */
export async function signAndSendErc20(p: PreparedErc20Send, onSent?: (hash: string) => void): Promise<string> {
  if (usedEthIntents.has(p.intentId)) throw new Error("This send was already submitted. Nothing was sent again.");
  if (sendLockBlocks(readEthLock())) throw new Error("A previous Ethereum send is still unconfirmed. Nothing was sent.");
  if (ethNonceInFlight !== null) throw new Error("Another Ethereum send is in flight. Nothing was sent.");
  usedEthIntents.add(p.intentId); // synchronous claim before any await
  ethNonceInFlight = p.intentId;
  let broadcast = false;
  try {
    const addresses = await getMultichainAddresses();
    if (addresses.kind !== "ok" || addresses.addresses.evm.toLowerCase() !== p.from.toLowerCase())
      throw new Error("This wallet isn't the Ethereum sender. Nothing was sent.");
    const state = await readErc20SendState(p.from, p.intent);
    if (state.nonce !== p.nonce)
      throw new Error("Ethereum nonce changed since review. Review again. Nothing was sent.");
    if (state.maxFeePerGas > p.maxFeePerGas || state.maxPriorityFeePerGas > p.maxPriorityFeePerGas)
      throw new Error("Ethereum fee rose above the reviewed maximum. Review again. Nothing was sent.");
    const armed = sendLockReduce(readEthLock(), { type: "arm", intentId: p.intentId });
    if (armed.kind !== "armed" || armed.intentId !== p.intentId || !writeEthLock(armed))
      throw new Error("Send lock couldn't be stored, so nothing was signed or sent.");
    const signed = await signErc20Transfer({
      assetId: p.asset.id,
      destination: p.intent.destination,
      amountUnits: p.intent.amountUnits,
      nonce: p.nonce,
      maxFeePerGas: p.maxFeePerGas,
      maxPriorityFeePerGas: p.maxPriorityFeePerGas,
      expectedFrom: p.from,
      expiresAtMs: p.intent.expiresAtMs,
    });
    if (signed.contract !== p.asset.contract || signed.to.toLowerCase() !== p.intent.destination.toLowerCase())
      throw new Error("Signed send didn't match the review. Nothing was sent.");
    touch();
    broadcast = true;
    const hash = signed.hash;
    try {
      const result = await ethRpc("primary", "eth_sendRawTransaction", [signed.rawTx]);
      if (typeof result !== "string" || result.toLowerCase() !== hash.toLowerCase())
        throw new Error("Ethereum broadcast answer didn't match the signed send. Check activity before sending again.");
    } catch (error) {
      const text = errText(error);
      if (/already known/i.test(text)) {
        writeEthLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash });
        onSent?.(hash);
        return pollEthOutcome(p, hash, p.asset.contract);
      }
      if (/nonce too low|insufficient funds/i.test(text) && await ethProofNotLanded(p, hash)) {
        writeEthLockFor(p.intentId, { kind: "idle" });
        throw new Error(`${text} Nothing was sent again.`);
      }
      writeEthLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash });
      throw error;
    }
    writeEthLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash });
    onSent?.(hash);
    return pollEthOutcome(p, hash, p.asset.contract);
  } catch (error) {
    if (!broadcast) {
      usedEthIntents.delete(p.intentId);
      const lock = readEthLock();
      if (lock.kind === "armed" && lock.intentId === p.intentId) writeEthLock({ kind: "idle" });
    }
    throw error;
  } finally {
    ethNonceInFlight = null;
  }
}



/* ---------------- ETH Uniswap V3 swap (ETH <-> ETH Market 5) ---------------- */

export type EthSwapLedger = {
  title: string;
  youSwap: string;
  quotedOut: string;
  minOut: string;
  marketLine: string;
  feeLine: string;
  gasLine: string;
  capLine: string;
  leftLine: string;
  checkResult: string;
  finality: string;
  swipeLabel: string;
};

export type PreparedEthSwap = {
  intent: EthSwapIntent;
  asset: EthSwapAsset;
  from: string;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  allowanceUnits: bigint;
  ethBalanceWei: bigint;
  tokenBalanceUnits: bigint;
  plan: EthSwapPlan;
  ledger: EthSwapLedger;
  intentId: string;
};

/**
 * Sign the swap legs for the unlocked phrase/companion wallet
 * only. Prices (token + ETH) fetched HERE, fresh, never caller-
 * supplied; the signer re-derives caps, fee leg, min-out and
 * deadline from the intent itself.
 */
async function signEthSwap(args: Omit<EthSwapArgs, "tokenPrices" | "ethPrices" | "nowMs">): Promise<SignedEthSwap> {
  const prices = await fetchEthSendPrices(args.intent.assetId);
  const full: EthSwapArgs = { ...args, tokenPrices: prices.token, ethPrices: prices.eth, nowMs: Date.now() };
  return tonSign((mk, sealed) => sealedSignEthSwap(mk, sealed, full),
    async (phrase) => signEthSwapFromPhrase(phrase, full));
}

/** Session cache of both-endpoint-verified immutable swap identity
 *  (pool/router/quoter/decimals) per asset; fresh load re-verifies. */
const ethSwapIdentityCache = new Set<string>();

function ethSwapLedger(p: {
  asset: EthSwapAsset; direction: EthSwapDirection; plan: EthSwapPlan;
  from: string; ethBalanceWei: bigint; tokenBalanceUnits: bigint; allowanceUnits: bigint;
}): EthSwapLedger {
  const { asset, direction, plan } = p;
  const buy = direction === "buy";
  const inLabel = buy ? `${formatEth(plan.amountIn)} ETH` : `${formatUnits(plan.amountIn, asset.decimals)} ${asset.symbol} on Ethereum`;
  const outLabel = (units: bigint) => buy
    ? `${formatUnits(units, asset.decimals)} ${asset.symbol} on Ethereum`
    : `${formatEth(units)} ETH`;
  const needsApprove = !buy && p.allowanceUnits < plan.amountIn;
  const marketPct = plan.marketInValueSol > 0
    ? (plan.marketOutValueSol / plan.marketInValueSol) * 100 : 0;
  return {
    title: buy ? `Buy ${asset.symbol} with ETH` : `Sell ${asset.symbol} for ETH`,
    youSwap: inLabel,
    quotedOut: `≈ ${outLabel(plan.quotedOut)} quoted on Uniswap V3 (${(asset.poolFee / 10000).toFixed(2)}% pool)`,
    minOut: `At least ${outLabel(plan.minOut)} or the swap reverts (1% slippage bound)`,
    marketLine: `Market value ≈ ${plan.marketInValueSol.toFixed(4)} SOL in → ≈ ${plan.marketOutValueSol.toFixed(4)} SOL quoted out (${marketPct.toFixed(1)}%, worst-case price sources)`,
    feeLine: buy
      ? `0.85% SolPortal fee: ${formatEth(plan.feeWei)} ETH (0.85% of the total ETH spent before gas), charged only if the swap fills`
      : `0.85% SolPortal fee: ${formatEth(plan.feeWei)} ETH (0.85% of the quoted ETH out), charged only if the swap fills`,
    // Gas maximum always counts a possible approval on sells, so
    // the label says so even when allowance already covers it.
    gasLine: `Network fee up to ${formatEth(plan.gasMaxWei)} ETH maximum (${buy ? "swap + fee leg" : "approval if needed + swap + fee leg"})`,
    capLine: `Beta cap: 0.04 ETH and ${asset.capLabel} ${asset.symbol} and 1 SOL of value per swap including the 0.85% fee and gas maximum, lower wins (uses ${plan.capSharePct.toFixed(1)}%)`,
    leftLine: buy
      ? `${formatEth(p.ethBalanceWei - plan.totalEthDebitWei)} ETH after the maximum`
      : `${formatUnits(p.tokenBalanceUnits - plan.amountIn, asset.decimals)} ${asset.symbol} · ${formatEth(p.ethBalanceWei - plan.totalEthDebitWei)} ETH after the fee and gas maximum`,
    // M4: never claim a simulation that has not run yet.
    checkResult: needsApprove
      ? "Pinned pool, router, quote and balances checked on two Ethereum reads; simulation runs after the approval lands, before the swap is sent"
      : "Pinned pool, router, quote, balances and simulation checked on two Ethereum reads",
    finality: "Swaps on Ethereum are final. If the price moves past your minimum, the swap reverts and no SolPortal fee is charged; network gas may still be charged." +
      (needsApprove
        ? " The exact-amount approval stays on the Uniswap router if the swap then reverts or expires; only your own signed swap can use it."
        : ""),
    swipeLabel: buy ? `Swipe to buy ${asset.symbol} with ETH` : `Swipe to sell ${asset.symbol} for ETH`,
  };
}

/**
 * Prepare one reviewed swap: one dynamic two-endpoint read (18
 * requests; immutable identity cached after first both-endpoint
 * proof), plan checked against dual caps with fresh two-source
 * prices, balances proven, then a separate 2-request simulation
 * (deferred on sells until the approval lands).
 */
export async function prepareEthSwap(input: {
  assetId: EthSwapAssetId;
  direction: EthSwapDirection;
  amountIn: bigint;
}): Promise<PreparedEthSwap> {
  const asset = ethSwapAsset(input.assetId);
  if (!asset) throw new Error("Only the pinned Ethereum coins can swap here. Nothing was sent.");
  if (sendLockBlocks(readEthLock()))
    throw new Error("A previous Ethereum send is still unconfirmed. Check activity before swapping. Nothing was sent.");
  const addresses = await getMultichainAddresses();
  if (addresses.kind !== "ok")
    throw new Error("Add companion other-chain addresses in Security first. Nothing was sent.");
  const from = addresses.addresses.evm;
  const state = await readEthSwapState(ethRpc, ethSwapIdentityCache, from, asset, input.direction, input.amountIn);
  const intent: EthSwapIntent = {
    assetId: asset.id, direction: input.direction, amountIn: input.amountIn,
    quotedOut: state.quotedOut, quoteAtMs: state.quoteAtMs,
    reviewExpiresAtMs: state.quoteAtMs + 5 * 60_000,
  };
  const prices = await fetchEthSendPrices(asset.id);
  const checked = checkEthSwapPlan({
    intent, senderAddress: from,
    maxFeePerGas: state.maxFeePerGas, maxPriorityFeePerGas: state.maxPriorityFeePerGas,
    tokenPrices: prices.token, ethPrices: prices.eth, nowMs: Date.now(),
  });
  if (!checked.ok) throw new Error(checked.reason);
  const plan = checked.value;
  if (input.direction === "sell" && state.tokenBalanceUnits < input.amountIn)
    throw new Error(`Not enough ${asset.symbol} on Ethereum: balance is ${formatUnits(state.tokenBalanceUnits, asset.decimals)} ${asset.symbol}. Nothing was sent.`);
  if (state.ethBalanceWei < plan.totalEthDebitWei)
    throw new Error(`Not enough ETH: this swap needs up to ${formatEth(plan.totalEthDebitWei)} ETH including the 0.85% fee and network fee maximum. Nothing was sent.`);
  await simulateEthSwap(ethRpc, from, plan, state.allowanceUnits);
  return {
    intent, asset, from, nonce: state.nonce,
    maxFeePerGas: state.maxFeePerGas, maxPriorityFeePerGas: state.maxPriorityFeePerGas,
    allowanceUnits: state.allowanceUnits, ethBalanceWei: state.ethBalanceWei,
    tokenBalanceUnits: state.tokenBalanceUnits, plan,
    ledger: ethSwapLedger({ asset, direction: input.direction, plan, from, ethBalanceWei: state.ethBalanceWei, tokenBalanceUnits: state.tokenBalanceUnits, allowanceUnits: state.allowanceUnits }),
    intentId: `eth-swap:${asset.id}:${input.direction}:${from.toLowerCase()}:${input.amountIn}:${state.quotedOut}:${intent.reviewExpiresAtMs}`,
  };
}

/** Two-endpoint receipt state: agreed status, agreed absence, or unknown. */
async function readEthReceiptStateBoth(hash: string, from: string, to: string): Promise<EthSwapReceiptState> {
  const read = async (source: "primary" | "secondary"): Promise<EthSwapReceiptState> => {
    try {
      const r = await ethRpc(source, "eth_getTransactionReceipt", [hash]) as
        { status?: unknown; transactionHash?: unknown; from?: unknown; to?: unknown } | null;
      if (r === null) return "absent";
      if (!r || typeof r !== "object") return "unknown";
      if (typeof r.transactionHash !== "string" || r.transactionHash.toLowerCase() !== hash.toLowerCase()) return "unknown";
      if (typeof r.from !== "string" || r.from.toLowerCase() !== from.toLowerCase()) return "unknown";
      if (typeof r.to !== "string" || r.to.toLowerCase() !== to.toLowerCase()) return "unknown";
      return r.status === "0x1" || r.status === "0x0" ? r.status : "unknown";
    } catch { return "unknown"; }
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  return a === b ? a : "unknown";
}

function ethSwapFlowDeps(intentId: string, onBroadcast?: () => void): EthSwapFlowDeps {
  return {
    rpc: ethRpc,
    readReceipt: readEthReceiptStateBoth,
    persistLock: (record, currentHash) =>
      writeEthLockFor(intentId, { kind: "unknown", intentId, hash: currentHash, swapFee: record }),
    clearLock: () => { writeEthLockFor(intentId, { kind: "idle" }); },
    nowMs: () => Date.now(),
    pollAttempts: 30,
    pollDelayMs: 2_000,
    onBroadcast,
  };
}

/**
 * Resume a persisted swap-fee record on reopen (M1): swap receipt
 * 0x1 on both endpoints broadcasts the stored signed fee bytes;
 * reverted / past-deadline-absent clears with no fee; anything
 * else stays locked. Returns null when no record is stored.
 */
export async function resumeEthSwapFee(): Promise<
  { outcome: "fee-paid" | "cleared-no-fill" | "fee-failed" | "pending"; swapHash: string; feeHash: string } | null
> {
  const lock = readEthLock();
  if (!lock.swapFee) return null;
  if (ethNonceInFlight !== null)
    return { outcome: "pending", swapHash: lock.swapFee.swapHash, feeHash: lock.swapFee.feeHash };
  ethNonceInFlight = lock.swapFee.intentId;
  try {
    return await resumeEthSwapFeeFlow(ethSwapFlowDeps(lock.swapFee.intentId), lock.swapFee);
  } finally {
    ethNonceInFlight = null;
  }
}

/**
 * Signs and broadcasts one reviewed swap under the shared
 * Ethereum lock/nonce lane: deadline headroom first, one dynamic
 * re-read (fresh quote must still clear the reviewed min-out),
 * separate simulation, lock armed BEFORE signing, then the flow
 * persists the public signed fee bytes + swap hash in the lock
 * before any broadcast and pays the 0.85% fee ONLY after the swap
 * receipt succeeds on two endpoints.
 */
export async function signAndSendEthSwap(
  p: PreparedEthSwap,
  onHash?: (hash: string) => void,
): Promise<{ approveHash: string | null; swapHash: string; feeHash: string }> {
  if (usedEthIntents.has(p.intentId)) throw new Error("This swap was already submitted. Nothing was sent again.");
  if (sendLockBlocks(readEthLock())) throw new Error("A previous Ethereum send is still unconfirmed. Nothing was sent.");
  if (ethNonceInFlight !== null) throw new Error("Another Ethereum send is in flight. Nothing was sent.");
  usedEthIntents.add(p.intentId); // synchronous claim before any await
  ethNonceInFlight = p.intentId;
  let broadcast = false;
  try {
    const needsApprove = p.intent.direction === "sell" && p.allowanceUnits < p.intent.amountIn;
    if (!ethSwapDeadlineOk(p.plan.deadlineSec, Date.now(),
      needsApprove ? ETH_SWAP_APPROVE_DEADLINE_BUFFER_MS : ETH_SWAP_DEADLINE_BUFFER_MS))
      throw new Error("This swap review ran out of time, so nothing was sent. Review again for a fresh quote.");
    const addresses = await getMultichainAddresses();
    if (addresses.kind !== "ok" || addresses.addresses.evm.toLowerCase() !== p.from.toLowerCase())
      throw new Error("This wallet isn't the Ethereum sender. Nothing was sent.");
    const state = await readEthSwapState(ethRpc, ethSwapIdentityCache, p.from, p.asset, p.intent.direction, p.intent.amountIn);
    if (state.nonce !== p.nonce)
      throw new Error("Ethereum nonce changed since review. Review again. Nothing was sent.");
    if (state.maxFeePerGas > p.maxFeePerGas || state.maxPriorityFeePerGas > p.maxPriorityFeePerGas)
      throw new Error("Ethereum fee rose above the reviewed maximum. Review again. Nothing was sent.");
    if (state.quotedOut < p.plan.minOut)
      throw new Error("The quote moved below your minimum. Review again for a fresh quote. Nothing was sent.");
    if (p.intent.direction === "sell" && state.tokenBalanceUnits < p.intent.amountIn)
      throw new Error(`Not enough ${p.asset.symbol} on Ethereum anymore. Nothing was sent.`);
    if (state.ethBalanceWei < p.plan.totalEthDebitWei)
      throw new Error("Not enough ETH anymore for this swap including fee and gas maximum. Nothing was sent.");
    await simulateEthSwap(ethRpc, p.from, p.plan, state.allowanceUnits);
    const armed = sendLockReduce(readEthLock(), { type: "arm", intentId: p.intentId });
    if (armed.kind !== "armed" || armed.intentId !== p.intentId || !writeEthLock(armed))
      throw new Error("Send lock couldn't be stored, so nothing was signed or sent.");
    const signed = await signEthSwap({
      intent: p.intent, nonce: p.nonce,
      maxFeePerGas: p.maxFeePerGas, maxPriorityFeePerGas: p.maxPriorityFeePerGas,
      expectedFrom: p.from, allowanceUnits: state.allowanceUnits,
    });
    if (signed.plan.feeWei !== p.plan.feeWei || signed.plan.minOut !== p.plan.minOut ||
        signed.plan.deadlineSec !== p.plan.deadlineSec || signed.from.toLowerCase() !== p.from.toLowerCase())
      throw new Error("Signed swap didn't match the review. Nothing was sent.");
    touch();
    return await runEthSwapFlow(
      ethSwapFlowDeps(p.intentId, () => { broadcast = true; }),
      {
        intentId: p.intentId,
        from: p.from,
        assetContract: p.asset.contract,
        deadlineSec: p.plan.deadlineSec,
        approve: signed.approve,
        swap: signed.swap,
        fee: signed.fee,
        simulateAfterApprove: async () => {
          await simulateEthSwap(ethRpc, p.from, p.plan, p.intent.amountIn);
        },
        onSwapHash: onHash,
      },
    );
  } catch (error) {
    if (!broadcast) {
      usedEthIntents.delete(p.intentId);
      const lock = readEthLock();
      if (lock.kind !== "idle" && lock.intentId === p.intentId)
        writeEthLock({ kind: "idle" });
    }
    throw error;
  } finally {
    ethNonceInFlight = null;
  }
}

/* ---------------- PR5 BNB Chain sends (native BNB + pinned BEP-20) ---------------- */

export type PreparedBnbSend = {
  intent: BnbSendIntent;
  from: string;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  feeMaxWei: bigint;
  balanceWei: bigint;
  ledger: SendReviewLedger;
  intentId: string;
};

export type PreparedBep20Send = {
  intent: Bep20SendIntent;
  asset: Bep20SendAsset;
  from: string;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  feeMaxWei: bigint;
  bnbBalanceWei: bigint;
  tokenBalanceUnits: bigint;
  ledger: SendReviewLedger;
  intentId: string;
};

/**
 * Sign native BNB for the unlocked phrase/companion wallet only.
 * Prices fetched HERE, fresh, never caller-supplied; signer enforces
 * dual cap + fee ceilings on exact fields (chainId 56).
 */
async function signBnbTransfer(args: Omit<BnbSendArgs, "prices" | "nowMs">): Promise<SignedBnbTransfer> {
  const prices = (await fetchBnbSendPrices()).bnb;
  const full: BnbSendArgs = { ...args, prices, nowMs: Date.now() };
  return tonSign((mk, sealed) => sealedSignBnbTransfer(mk, sealed, full),
    async (phrase) => signBnbTransferFromPhrase(phrase, full));
}

async function signBep20Transfer(args: Omit<Bep20SendArgs, "tokenPrices" | "bnbPrices" | "nowMs">): Promise<SignedBep20Transfer> {
  const prices = await fetchBnbSendPrices(args.assetId);
  const full: Bep20SendArgs = { ...args, tokenPrices: prices.token, bnbPrices: prices.bnb, nowMs: Date.now() };
  return tonSign((mk, sealed) => sealedSignBep20Transfer(mk, sealed, full),
    async (phrase) => signBep20TransferFromPhrase(phrase, full));
}

/**
 * BSC fee derivation: base fee is pinned at 0 (BEP-226), so the
 * priority fee is the whole price and maxFee == maxPriority. A
 * nonzero base fee on either endpoint means the fee model changed
 * under us — refuse rather than guess. Suggested priority below
 * the observed validator minimum floors to 0.05 gwei; the signer
 * ceiling (10 gwei) still bounds everything.
 */
function bnbFeeFromReads(a: { baseFee: bigint; priority: bigint }, b: { baseFee: bigint; priority: bigint }): { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } {
  if (a.baseFee !== 0n || b.baseFee !== 0n)
    throw new Error("BNB Chain fee model changed (nonzero base fee), so sending is paused. Nothing was sent.");
  let priority = a.priority > b.priority ? a.priority : b.priority;
  if (priority < BNB_PRIORITY_FEE_FLOOR) priority = BNB_PRIORITY_FEE_FLOOR;
  return { maxFeePerGas: priority, maxPriorityFeePerGas: priority };
}

type BnbChainState = {
  nonce: bigint; balanceWei: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint;
  feeMaxWei: bigint; capSharePct: number; valueSol: number;
};

/** Two-endpoint cross-checked chain read; any disagreement refuses. */
async function readBnbSendState(from: string, intent: BnbSendIntent): Promise<BnbChainState> {
  if (!Number.isFinite(intent.expiresAtMs) || Date.now() > intent.expiresAtMs)
    throw new Error("This send review expired. Review again before sending. Nothing was sent.");
  const dest = validateBnbDestination(intent.destination, from);
  if (!dest.ok) throw new Error(dest.reason);
  const read = async (source: "primary" | "secondary") => {
    const [chainId, nonce, balance, block, priority, code] = await Promise.all([
      bnbRpc(source, "eth_chainId", []),
      bnbRpc(source, "eth_getTransactionCount", [from, "pending"]),
      bnbRpc(source, "eth_getBalance", [from, "latest"]),
      bnbRpc(source, "eth_getBlockByNumber", ["latest", false]),
      bnbRpc(source, "eth_maxPriorityFeePerGas", []),
      bnbRpc(source, "eth_getCode", [dest.value.address, "latest"]),
    ]);
    const baseFee = (block as { baseFeePerGas?: unknown } | null)?.baseFeePerGas;
    return {
      chainId: hexQuantity(chainId, "chain", "BNB Chain"),
      nonce: hexQuantity(nonce, "nonce", "BNB Chain"),
      balance: hexQuantity(balance, "balance", "BNB Chain"),
      baseFee: hexQuantity(baseFee, "base fee", "BNB Chain"),
      priority: hexQuantity(priority, "priority fee", "BNB Chain"),
      code,
    };
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  if (a.chainId !== 56n || b.chainId !== 56n)
    throw new Error("BNB Chain network check failed (wrong chain). Nothing was sent.");
  if (a.nonce !== b.nonce)
    throw new Error("BNB Chain reads disagree on the nonce, so sending is paused. Nothing was sent.");
  if (a.code !== "0x" || b.code !== "0x")
    throw new Error("That's a contract address, not a wallet. Paste a wallet address. Nothing was sent.");
  const balanceWei = a.balance < b.balance ? a.balance : b.balance;
  const { maxFeePerGas, maxPriorityFeePerGas } = bnbFeeFromReads(a, b);
  const prices = (await fetchBnbSendPrices()).bnb;
  const cap = checkBnbSendCap({
    amountWei: intent.amountWei, maxFeePerGas, maxPriorityFeePerGas,
    gasLimit: BNB_GAS_LIMIT, prices, nowMs: Date.now(),
  });
  if (!cap.ok) throw new Error(cap.reason);
  if (balanceWei < intent.amountWei + cap.value.feeMaxWei)
    throw new Error(`Not enough BNB: this send needs ${formatBnb(intent.amountWei + cap.value.feeMaxWei)} BNB including the fee maximum. Nothing was sent.`);
  return {
    nonce: a.nonce, balanceWei, maxFeePerGas, maxPriorityFeePerGas,
    feeMaxWei: cap.value.feeMaxWei, capSharePct: cap.value.capSharePct, valueSol: cap.value.valueSol,
  };
}

export async function prepareBnbSend(intent: BnbSendIntent): Promise<PreparedBnbSend> {
  if (sendLockBlocks(readBnbLock()))
    throw new Error("A previous BNB Chain send is still unconfirmed. Check activity before sending again. Nothing was sent.");
  const addresses = await getMultichainAddresses();
  if (addresses.kind !== "ok")
    throw new Error("Add companion other-chain addresses in Security first. Nothing was sent.");
  const from = addresses.addresses.evm;
  const state = await readBnbSendState(from, intent);
  const amt = formatBnb(intent.amountWei);
  const ledger = buildSendReviewLedger({
    youSend: `${amt} BNB`,
    youSendUsd: null,
    network: "BNB Chain",
    assetIdentity: "Native coin",
    to: intent.destination, intentDestination: intent.destination,
    recipientGets: `${amt} BNB`,
    feeEstimate: `up to ${formatBnb(state.feeMaxWei)} BNB network fee`,
    feeMaximum: `${formatBnb(state.feeMaxWei)} BNB maximum`,
    betaCap: `0.2 BNB and 1 SOL of value per send (uses ${state.capSharePct.toFixed(1)}%)`,
    capSharePct: state.capSharePct,
    leftInWallet: `${formatBnb(state.balanceWei - intent.amountWei - state.feeMaxWei)} BNB after the fee maximum`,
    checkResult: "Chain, nonce and balance checked on two BNB Chain reads",
    finality: "Sends on BNB Chain are final. No undo.",
    swipeLabel: `Swipe to send ${amt} BNB on BNB Chain`,
  });
  if (!ledger.ok) throw new Error(ledger.reason);
  return {
    intent, from, nonce: state.nonce, maxFeePerGas: state.maxFeePerGas,
    maxPriorityFeePerGas: state.maxPriorityFeePerGas, feeMaxWei: state.feeMaxWei,
    balanceWei: state.balanceWei, ledger: ledger.value,
    intentId: `bnb:${from.toLowerCase()}:${intent.destination.toLowerCase()}:${intent.amountWei}:${intent.expiresAtMs}`,
  };
}

type Bep20ChainState = {
  nonce: bigint; bnbBalanceWei: bigint; tokenBalanceUnits: bigint;
  maxFeePerGas: bigint; maxPriorityFeePerGas: bigint;
  feeMaxWei: bigint; capSharePct: number; valueSol: number;
};

/**
 * Two-endpoint cross-checked chain read; any disagreement refuses.
 * Both endpoints must agree on chainId 56 and pending nonce, show
 * the pinned contract deployed (identical code), report decimals()
 * exactly 18 (the BSC pin — never assume 6), recipient as a plain
 * wallet (no code), and simulate the exact transfer successfully.
 * Balances take the lower read; fees take the higher.
 */
async function readBep20SendState(from: string, intent: Bep20SendIntent): Promise<Bep20ChainState> {
  const asset = bep20SendAsset(intent.assetId);
  if (!asset) throw new Error("Only the pinned BNB Chain coins (USDT, USDC, ASTER, CAKE, TWT) can be sent here. Nothing was sent.");
  if (!Number.isFinite(intent.expiresAtMs) || Date.now() > intent.expiresAtMs)
    throw new Error("This send review expired. Review again before sending. Nothing was sent.");
  const dest = validateBnbDestination(intent.destination, from);
  if (!dest.ok) throw new Error(dest.reason);
  if (dest.value.address.toLowerCase() === asset.contract.toLowerCase())
    throw new Error(`That's the ${asset.symbol} contract itself, not a wallet. Nothing was sent.`);
  const transferData = bytesHex(bep20TransferCalldata(dest.value.address, intent.amountUnits, asset));
  const read = async (source: "primary" | "secondary") => {
    const [chainId, nonce, bnbBalance, tokenBalance, block, priority, destCode, contractCode, decimals, sim] = await Promise.all([
      bnbRpc(source, "eth_chainId", []),
      bnbRpc(source, "eth_getTransactionCount", [from, "pending"]),
      bnbRpc(source, "eth_getBalance", [from, "latest"]),
      bnbRpc(source, "eth_call", [{ to: asset.contract, data: bep20BalanceOfCalldata(from) }, "latest"]),
      bnbRpc(source, "eth_getBlockByNumber", ["latest", false]),
      bnbRpc(source, "eth_maxPriorityFeePerGas", []),
      bnbRpc(source, "eth_getCode", [dest.value.address, "latest"]),
      bnbRpc(source, "eth_getCode", [asset.contract, "latest"]),
      bnbRpc(source, "eth_call", [{ to: asset.contract, data: ERC20_DECIMALS_SELECTOR }, "latest"]),
      bnbRpc(source, "eth_call", [{ from, to: asset.contract, data: transferData, value: "0x0" }, "latest"]),
    ]);
    const baseFee = (block as { baseFeePerGas?: unknown } | null)?.baseFeePerGas;
    return {
      chainId: hexQuantity(chainId, "chain", "BNB Chain"),
      nonce: hexQuantity(nonce, "nonce", "BNB Chain"),
      bnbBalance: hexQuantity(bnbBalance, "balance", "BNB Chain"),
      tokenBalance: hexQuantity(tokenBalance, `${asset.symbol} balance`, "BNB Chain"),
      baseFee: hexQuantity(baseFee, "base fee", "BNB Chain"),
      priority: hexQuantity(priority, "priority fee", "BNB Chain"),
      decimals: hexQuantity(decimals, "decimals", "BNB Chain"),
      destCode, contractCode, sim,
    };
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  if (a.chainId !== 56n || b.chainId !== 56n)
    throw new Error("BNB Chain network check failed (wrong chain). Nothing was sent.");
  if (a.nonce !== b.nonce)
    throw new Error("BNB Chain reads disagree on the nonce, so sending is paused. Nothing was sent.");
  if (a.destCode !== "0x" || b.destCode !== "0x")
    throw new Error("That's a contract address, not a wallet. Paste a wallet address. Nothing was sent.");
  if (typeof a.contractCode !== "string" || a.contractCode === "0x" || a.contractCode !== b.contractCode)
    throw new Error(`The ${asset.symbol} contract couldn't be verified on BNB Chain. Nothing was sent.`);
  if (a.decimals !== BigInt(asset.decimals) || b.decimals !== BigInt(asset.decimals))
    throw new Error(`The ${asset.symbol} contract decimals don't match the pinned ${asset.decimals}, so sending is paused. Nothing was sent.`);
  if (!erc20SimOk(a.sim) || !erc20SimOk(b.sim))
    throw new Error(`This ${asset.symbol} transfer would fail on BNB Chain (simulation refused it). Nothing was sent.`);
  const bnbBalanceWei = a.bnbBalance < b.bnbBalance ? a.bnbBalance : b.bnbBalance;
  const tokenBalanceUnits = a.tokenBalance < b.tokenBalance ? a.tokenBalance : b.tokenBalance;
  const { maxFeePerGas, maxPriorityFeePerGas } = bnbFeeFromReads(a, b);
  const prices = await fetchBnbSendPrices(asset.id);
  const cap = checkBep20SendCap({
    asset, amountUnits: intent.amountUnits, maxFeePerGas, maxPriorityFeePerGas,
    gasLimit: BEP20_GAS_LIMIT, tokenPrices: prices.token, bnbPrices: prices.bnb, nowMs: Date.now(),
  });
  if (!cap.ok) throw new Error(cap.reason);
  if (tokenBalanceUnits < intent.amountUnits)
    throw new Error(`Not enough ${asset.symbol} on BNB Chain: balance is ${formatUnits(tokenBalanceUnits, asset.decimals)} ${asset.symbol}. Nothing was sent.`);
  if (bnbBalanceWei < cap.value.feeMaxWei)
    throw new Error(`Not enough BNB for gas: this send needs up to ${formatBnb(cap.value.feeMaxWei)} BNB for the network fee. Nothing was sent.`);
  return {
    nonce: a.nonce, bnbBalanceWei, tokenBalanceUnits, maxFeePerGas, maxPriorityFeePerGas,
    feeMaxWei: cap.value.feeMaxWei, capSharePct: cap.value.capSharePct, valueSol: cap.value.valueSol,
  };
}

export async function prepareBep20Send(intent: Bep20SendIntent): Promise<PreparedBep20Send> {
  const asset = bep20SendAsset(intent.assetId);
  if (!asset) throw new Error("Only the pinned BNB Chain coins (USDT, USDC, ASTER, CAKE, TWT) can be sent here. Nothing was sent.");
  if (sendLockBlocks(readBnbLock()))
    throw new Error("A previous BNB Chain send is still unconfirmed. Check activity before sending again. Nothing was sent.");
  const addresses = await getMultichainAddresses();
  if (addresses.kind !== "ok")
    throw new Error("Add companion other-chain addresses in Security first. Nothing was sent.");
  const from = addresses.addresses.evm;
  const state = await readBep20SendState(from, intent);
  const amt = formatUnits(intent.amountUnits, asset.decimals);
  const ledger = buildSendReviewLedger({
    youSend: `${amt} ${asset.symbol} on BNB Chain`,
    youSendUsd: null,
    network: "BNB Chain",
    assetIdentity: asset.contract,
    to: intent.destination, intentDestination: intent.destination,
    recipientGets: `${amt} ${asset.symbol}`,
    feeEstimate: `up to ${formatBnb(state.feeMaxWei)} BNB network fee (gas)`,
    feeMaximum: `${formatBnb(state.feeMaxWei)} BNB maximum`,
    betaCap: `${asset.capUnits / 10n ** 18n} ${asset.symbol} and 1 SOL of value per send including gas maximum, lower wins (uses ${state.capSharePct.toFixed(1)}%)`,
    capSharePct: state.capSharePct,
    leftInWallet: `${formatUnits(state.tokenBalanceUnits - intent.amountUnits, asset.decimals)} ${asset.symbol} · ${formatBnb(state.bnbBalanceWei - state.feeMaxWei)} BNB after the fee maximum`,
    checkResult: "Chain, nonce, balances, contract, decimals and transfer simulation checked on two BNB Chain reads",
    finality: asset.id === "bsc.usdc" || asset.id === "bsc.usdt"
      ? "Sends on BNB Chain are final. No undo. Binance-Peg token — not Solana or Ethereum USDC/USDT."
      : `Sends on BNB Chain are final. No undo. Exact pinned ${asset.symbol} contract on BNB Chain — same-symbol copycats are a different coin.`,
    swipeLabel: `Swipe to send ${amt} ${asset.symbol} on BNB Chain`,
  });
  if (!ledger.ok) throw new Error(ledger.reason);
  return {
    intent, asset, from, nonce: state.nonce, maxFeePerGas: state.maxFeePerGas,
    maxPriorityFeePerGas: state.maxPriorityFeePerGas, feeMaxWei: state.feeMaxWei,
    bnbBalanceWei: state.bnbBalanceWei, tokenBalanceUnits: state.tokenBalanceUnits,
    ledger: ledger.value,
    intentId: `bep20:${asset.id}:${from.toLowerCase()}:${intent.destination.toLowerCase()}:${intent.amountUnits}:${intent.expiresAtMs}`,
  };
}

/**
 * Shared BNB Chain broadcast lane (native + BEP-20 share one nonce
 * space and one chain-scoped lock): re-read state, arm the
 * unknown-outcome lock BEFORE signing, clear only on two-endpoint
 * chain proof. Pre-broadcast refusals clear the armed lock (zero
 * signatures, bytes never left the device).
 *
 * onSigned fires synchronously after signing + signed-bytes
 * verification and BEFORE broadcast, mirroring signAndSendEth, so a
 * payer receipt can capture the hash while it still exists only on
 * this device. It receives the hash string only — never the signed
 * bytes — so it cannot alter the destination, amount, caps or fees
 * the signer already bound. If onSigned throws, nothing is
 * broadcast: the armed lock clears and the intent stays reusable,
 * exactly like any pre-broadcast refusal. onSent still fires only
 * on broadcast acceptance / already-known. Only the native BNB
 * direct-pay door passes onSigned; BEP-20 sends pass none and are
 * unchanged.
 */
async function signAndSendBnbLane<T extends { rawTx: string; hash: string }>(args: {
  intentId: string;
  from: string;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  receiptTo: string;
  reread: () => Promise<{ nonce: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }>;
  sign: () => Promise<T>;
  verifySigned: (signed: T) => void;
  onSent?: (hash: string) => void;
  onSigned?: (hash: string) => void;
}): Promise<string> {
  if (usedBnbIntents.has(args.intentId)) throw new Error("This send was already submitted. Nothing was sent again.");
  if (sendLockBlocks(readBnbLock()) || readBnbSwapRecord() !== null) throw new Error("A previous BNB Chain send or swap is still unconfirmed. Nothing was sent.");
  if (bnbNonceInFlight !== null) throw new Error("Another BNB Chain send is in flight. Nothing was sent.");
  usedBnbIntents.add(args.intentId); // synchronous claim before any await
  bnbNonceInFlight = args.intentId;
  let broadcast = false;
  try {
    const addresses = await getMultichainAddresses();
    if (addresses.kind !== "ok" || addresses.addresses.evm.toLowerCase() !== args.from.toLowerCase())
      throw new Error("This wallet isn't the BNB Chain sender. Nothing was sent.");
    const state = await args.reread();
    if (state.nonce !== args.nonce)
      throw new Error("BNB Chain nonce changed since review. Review again. Nothing was sent.");
    if (state.maxFeePerGas > args.maxFeePerGas || state.maxPriorityFeePerGas > args.maxPriorityFeePerGas)
      throw new Error("BNB Chain fee rose above the reviewed maximum. Review again. Nothing was sent.");
    const armed = sendLockReduce(readBnbLock(), { type: "arm", intentId: args.intentId });
    if (armed.kind !== "armed" || armed.intentId !== args.intentId || !writeBnbLock(armed))
      throw new Error("Send lock couldn't be stored, so nothing was signed or sent.");
    const signed = await args.sign();
    args.verifySigned(signed);
    // Capture point: signed + verified, not yet broadcast. A throw here
    // aborts with broadcast still false, so the catch below clears the
    // armed lock and frees the intent.
    args.onSigned?.(signed.hash);
    touch();
    broadcast = true;
    const hash = signed.hash;
    try {
      const result = await bnbRpc("primary", "eth_sendRawTransaction", [signed.rawTx]);
      if (typeof result !== "string" || result.toLowerCase() !== hash.toLowerCase())
        throw new Error("BNB Chain broadcast answer didn't match the signed send. Check activity before sending again.");
    } catch (error) {
      const text = errText(error);
      if (/already known/i.test(text)) {
        writeBnbLockFor(args.intentId, { kind: "unknown", intentId: args.intentId, hash });
        args.onSent?.(hash);
        return pollBnbOutcome(args, hash, args.receiptTo);
      }
      if (/nonce too low|insufficient funds/i.test(text) &&
          await ethProofNotLanded({ from: args.from, nonce: args.nonce }, hash, bnbRpc)) {
        writeBnbLockFor(args.intentId, { kind: "idle" });
        throw new Error(`${text} Nothing was sent again.`);
      }
      writeBnbLockFor(args.intentId, { kind: "unknown", intentId: args.intentId, hash });
      throw error;
    }
    writeBnbLockFor(args.intentId, { kind: "unknown", intentId: args.intentId, hash });
    args.onSent?.(hash);
    return pollBnbOutcome(args, hash, args.receiptTo);
  } catch (error) {
    if (!broadcast) {
      usedBnbIntents.delete(args.intentId);
      const lock = readBnbLock();
      if (lock.kind === "armed" && lock.intentId === args.intentId) writeBnbLock({ kind: "idle" });
    }
    throw error;
  } finally {
    bnbNonceInFlight = null;
  }
}

export async function signAndSendBnb(
  p: PreparedBnbSend,
  onSent?: (hash: string) => void,
  onSigned?: (hash: string) => void,
): Promise<string> {
  return signAndSendBnbLane({
    intentId: p.intentId, from: p.from, nonce: p.nonce,
    maxFeePerGas: p.maxFeePerGas, maxPriorityFeePerGas: p.maxPriorityFeePerGas,
    receiptTo: p.intent.destination,
    reread: () => readBnbSendState(p.from, p.intent),
    sign: () => signBnbTransfer({
      destination: p.intent.destination, amountWei: p.intent.amountWei, nonce: p.nonce,
      maxFeePerGas: p.maxFeePerGas, maxPriorityFeePerGas: p.maxPriorityFeePerGas,
      expectedFrom: p.from, expiresAtMs: p.intent.expiresAtMs,
    }),
    verifySigned: (signed) => {
      if (signed.to.toLowerCase() !== p.intent.destination.toLowerCase())
        throw new Error("Signed send didn't match the review. Nothing was sent.");
    },
    onSent,
    onSigned,
  });
}

export async function signAndSendBep20(p: PreparedBep20Send, onSent?: (hash: string) => void): Promise<string> {
  return signAndSendBnbLane({
    intentId: p.intentId, from: p.from, nonce: p.nonce,
    maxFeePerGas: p.maxFeePerGas, maxPriorityFeePerGas: p.maxPriorityFeePerGas,
    receiptTo: p.asset.contract,
    reread: () => readBep20SendState(p.from, p.intent),
    sign: () => signBep20Transfer({
      assetId: p.asset.id, destination: p.intent.destination, amountUnits: p.intent.amountUnits,
      nonce: p.nonce, maxFeePerGas: p.maxFeePerGas, maxPriorityFeePerGas: p.maxPriorityFeePerGas,
      expectedFrom: p.from, expiresAtMs: p.intent.expiresAtMs,
    }),
    verifySigned: (signed) => {
      if (signed.contract !== p.asset.contract || signed.to.toLowerCase() !== p.intent.destination.toLowerCase())
        throw new Error("Signed send didn't match the review. Nothing was sent.");
    },
    onSent,
  });
}

/* ---------------- BNB PancakeSwap direct swap (Joe, 2027-01-01) ---------------- */

/**
 * BNB <-> pinned BEP-20 five through the pinned PancakeSwap V3
 * SmartRouter, 0.85% separate fee leg. One state read per prepare
 * (both endpoints, one parallel batch each: chain, nonce, balances,
 * allowance, decimals, factory pool identity, pool token0/1/fee,
 * router code, quoter quote) plus a separate simulation of the
 * exact multicall when it can run (buy always; sell only when the
 * current allowance already covers the input — otherwise the
 * review says plainly that simulation waits for the approval).
 * Sign-time re-reads state once, simulates when the allowance
 * allows, refuses inside the approve-aware deadline buffer, arms
 * the BNB send lock BEFORE signing (cross-tab race, review M2),
 * persists the public signed legs compare-and-set in the swap lock
 * record BEFORE any broadcast, then drives approve -> simulate ->
 * swap -> fee (bnb-swap-flow.ts), each receipt proven on two
 * endpoints. A closed tab resumes from the persisted record
 * (resumeBnbSwap) instead of losing the fee; manual/corrupt
 * records clear only through recoverBnbSwapLock chain proof.
 */
export type PreparedBnbSwap = {
  intent: BnbSwapIntent;
  plan: BnbSwapPlan;
  from: string;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  bnbBalanceWei: bigint;
  tokenBalanceUnits: bigint;
  allowanceUnits: bigint;
  /** True only when the exact multicall simulated clean on both endpoints. */
  simulated: boolean;
  ledger: SendReviewLedger;
  intentId: string;
};

const BNB_SWAP_LOCK_KEY = "solportal.bnbSwapFee.v1";

function readBnbSwapRecord(): BnbSwapLockRecord | null | "corrupt" {
  try { return parseBnbSwapLockRecord(localStorage.getItem(BNB_SWAP_LOCK_KEY)); }
  catch { return "corrupt"; }
}
/**
 * Compare-and-set record write (review M2): refuse to overwrite an
 * existing record for a different intent (or a corrupt record), so
 * a second tab that signed the same nonce can never erase the
 * first tab's persisted fee leg. Read-check-write is synchronous —
 * no await between the check and the store.
 */
function writeBnbSwapRecord(record: BnbSwapLockRecord): boolean {
  try {
    const existing = readBnbSwapRecord();
    if (existing !== null && (existing === "corrupt" || existing.intentId !== record.intentId))
      return false;
    localStorage.setItem(BNB_SWAP_LOCK_KEY, JSON.stringify(record));
    const back = readBnbSwapRecord();
    return back !== null && back !== "corrupt" && back.intentId === record.intentId;
  } catch { return false; }
}
/** Clear only this intent's record + lock (M2): another tab's
 *  record/lock is never erased by this tab's terminal outcome. */
function clearBnbSwapRecordAndLock(record: BnbSwapLockRecord): void {
  try {
    const existing = readBnbSwapRecord();
    if (existing !== null && existing !== "corrupt" && existing.intentId === record.intentId)
      localStorage.removeItem(BNB_SWAP_LOCK_KEY);
  } catch { /* lock clear below still attempted */ }
  writeBnbLockFor(record.intentId, { kind: "idle" });
}

/** Sign swap legs; prices fetched HERE fresh, signer pins router/pools/caps/fee. */
async function signBnbSwap(args: Omit<BnbSwapArgs, "tokenPrices" | "bnbPrices" | "nowMs">): Promise<SignedBnbSwap> {
  const prices = await fetchBnbSendPrices(args.intent.assetId);
  const full: BnbSwapArgs = { ...args, tokenPrices: prices.token, bnbPrices: prices.bnb, nowMs: Date.now() };
  return tonSign((mk, sealed) => sealedSignBnbSwap(mk, sealed, full),
    async (phrase) => signBnbSwapFromPhrase(phrase, full));
}

type BnbSwapChainState = {
  nonce: bigint;
  bnbBalanceWei: bigint;
  tokenBalanceUnits: bigint;
  allowanceUnits: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  quotedOutUnits: bigint;
  plan: BnbSwapPlan;
};

/**
 * The single state read: one parallel batch per endpoint, cross-
 * checked. Identity (factory getPool == pinned pool, pool
 * token0/token1/fee, coin decimals 18, router code present) must
 * agree on both endpoints or the swap refuses before review.
 */
async function readBnbSwapState(
  from: string,
  base: { assetId: Bep20SendAssetId; direction: BnbSwapDirection; amountInUnits: bigint; expiresAtMs: number },
): Promise<BnbSwapChainState> {
  const asset = bep20SendAsset(base.assetId);
  const pool = bnbSwapPool(base.assetId);
  if (!asset || !pool)
    throw new Error("Only the pinned BNB Chain coins (USDT, USDC, ASTER, CAKE, TWT) can be swapped here. Nothing was sent.");
  if (!Number.isFinite(base.expiresAtMs) || Date.now() > base.expiresAtMs)
    throw new Error("This swap review expired. Review again before swapping. Nothing was sent.");
  const quoteData = bnbSwapQuoteCalldata(base);
  const read = async (source: "primary" | "secondary") => {
    const [chainId, nonce, bnbBalance, tokenBalance, allowance, block, priority,
      decimals, factoryPool, poolToken0, poolToken1, poolFee, routerCode, quote] = await Promise.all([
      bnbRpc(source, "eth_chainId", []),
      bnbRpc(source, "eth_getTransactionCount", [from, "pending"]),
      bnbRpc(source, "eth_getBalance", [from, "latest"]),
      bnbRpc(source, "eth_call", [{ to: asset.contract, data: bep20BalanceOfCalldata(from) }, "latest"]),
      bnbRpc(source, "eth_call", [{ to: asset.contract, data: bnbSwapAllowanceCalldata(from) }, "latest"]),
      bnbRpc(source, "eth_getBlockByNumber", ["latest", false]),
      bnbRpc(source, "eth_maxPriorityFeePerGas", []),
      bnbRpc(source, "eth_call", [{ to: asset.contract, data: ERC20_DECIMALS_SELECTOR }, "latest"]),
      bnbRpc(source, "eth_call", [{ to: PANCAKE_V3_FACTORY, data: bnbSwapGetPoolCalldata(asset.id) }, "latest"]),
      bnbRpc(source, "eth_call", [{ to: pool.pool, data: BNB_SWAP_SELECTORS.poolToken0 }, "latest"]),
      bnbRpc(source, "eth_call", [{ to: pool.pool, data: BNB_SWAP_SELECTORS.poolToken1 }, "latest"]),
      bnbRpc(source, "eth_call", [{ to: pool.pool, data: BNB_SWAP_SELECTORS.poolFee }, "latest"]),
      bnbRpc(source, "eth_getCode", [PANCAKE_SMART_ROUTER, "latest"]),
      bnbRpc(source, "eth_call", [{ to: PANCAKE_QUOTER_V2, data: quoteData }, "latest"]),
    ]);
    const baseFee = (block as { baseFeePerGas?: unknown } | null)?.baseFeePerGas;
    const addr = (v: unknown) => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v)
      ? `0x${v.slice(-40).toLowerCase()}` : null;
    return {
      chainId: hexQuantity(chainId, "chain", "BNB Chain"),
      nonce: hexQuantity(nonce, "nonce", "BNB Chain"),
      bnbBalance: hexQuantity(bnbBalance, "balance", "BNB Chain"),
      tokenBalance: hexQuantity(tokenBalance, `${asset.symbol} balance`, "BNB Chain"),
      allowance: hexQuantity(allowance, "allowance", "BNB Chain"),
      baseFee: hexQuantity(baseFee, "base fee", "BNB Chain"),
      priority: hexQuantity(priority, "priority fee", "BNB Chain"),
      decimals: hexQuantity(decimals, "decimals", "BNB Chain"),
      factoryPool: addr(factoryPool),
      poolToken0: addr(poolToken0),
      poolToken1: addr(poolToken1),
      poolFee: hexQuantity(poolFee, "pool fee", "BNB Chain"),
      routerCode,
      quotedOut: parseBnbSwapQuote(quote),
    };
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  if (a.chainId !== 56n || b.chainId !== 56n)
    throw new Error("BNB Chain network check failed (wrong chain). Nothing was sent.");
  if (a.nonce !== b.nonce)
    throw new Error("BNB Chain reads disagree on the nonce, so swapping is paused. Nothing was sent.");
  if (typeof a.routerCode !== "string" || a.routerCode === "0x" || a.routerCode !== b.routerCode)
    throw new Error("The PancakeSwap router couldn't be verified on BNB Chain. Nothing was sent.");
  const poolId = pool.pool.toLowerCase();
  const pair = [WBNB_CONTRACT.toLowerCase(), asset.contract.toLowerCase()].sort().join(",");
  for (const r of [a, b]) {
    if (r.factoryPool !== poolId || [r.poolToken0, r.poolToken1].sort().join(",") !== pair ||
        r.poolFee !== BigInt(pool.feeTier))
      throw new Error(`The PancakeSwap ${asset.symbol}/BNB pool couldn't be verified. Nothing was sent.`);
    if (r.decimals !== BigInt(asset.decimals))
      throw new Error(`The ${asset.symbol} contract decimals don't match the pinned ${asset.decimals}, so swapping is paused. Nothing was sent.`);
  }
  if (a.quotedOut === null || b.quotedOut === null)
    throw new Error(`No PancakeSwap quote for ${asset.symbol} right now, so swapping is paused. Nothing was sent.`);
  // Quote binding: the worse of the two endpoint quotes is the review quote.
  const quotedOutUnits = a.quotedOut < b.quotedOut ? a.quotedOut : b.quotedOut;
  const bnbBalanceWei = a.bnbBalance < b.bnbBalance ? a.bnbBalance : b.bnbBalance;
  const tokenBalanceUnits = a.tokenBalance < b.tokenBalance ? a.tokenBalance : b.tokenBalance;
  const allowanceUnits = a.allowance < b.allowance ? a.allowance : b.allowance;
  const { maxFeePerGas, maxPriorityFeePerGas } = bnbFeeFromReads(a, b);
  const nowMs = Date.now();
  const intent: BnbSwapIntent = {
    assetId: asset.id, direction: base.direction, amountInUnits: base.amountInUnits,
    quotedOutUnits, minOutUnits: bnbSwapMinOut(quotedOutUnits),
    slippageBps: BNB_SWAP_SLIPPAGE_BPS,
    deadlineSec: Math.floor((nowMs + 300_000) / 1000),
    expiresAtMs: base.expiresAtMs,
  };
  const prices = await fetchBnbSendPrices(asset.id);
  const checked = checkBnbSwap({
    intent, from, maxFeePerGas, maxPriorityFeePerGas,
    tokenPrices: prices.token, bnbPrices: prices.bnb, nowMs,
  });
  if (!checked.ok) throw new Error(checked.reason);
  const plan = checked.value;
  if (base.direction === "bnb-to-coin") {
    const need = plan.amountInUnits + plan.feeUnits + plan.gasMaxWei;
    if (bnbBalanceWei < need)
      throw new Error(`Not enough BNB: this swap needs up to ${formatBnb(need)} BNB including the 0.85% fee and gas maximums. Nothing was sent.`);
  } else {
    if (tokenBalanceUnits < plan.amountInUnits + plan.feeUnits)
      throw new Error(`Not enough ${asset.symbol} on BNB Chain: balance is ${formatUnits(tokenBalanceUnits, asset.decimals)} ${asset.symbol}, and the swap plus 0.85% fee needs ${formatUnits(plan.amountInUnits + plan.feeUnits, asset.decimals)}. Nothing was sent.`);
    if (bnbBalanceWei < plan.gasMaxWei)
      throw new Error(`Not enough BNB for gas: this swap needs up to ${formatBnb(plan.gasMaxWei)} BNB for network fees. Nothing was sent.`);
  }
  return {
    nonce: a.nonce, bnbBalanceWei, tokenBalanceUnits, allowanceUnits,
    maxFeePerGas, maxPriorityFeePerGas, quotedOutUnits, plan,
  };
}

/**
 * Separate simulation of the exact multicall bytes (built from the
 * plan, same calldata the signer will sign). Buy always simulates;
 * sell simulates only when allowance already covers the input —
 * otherwise returns false and the review copy says so plainly.
 */
async function simulateBnbSwap(from: string, plan: BnbSwapPlan, deadlineSec: number, allowanceUnits: bigint): Promise<boolean> {
  if (plan.direction === "coin-to-bnb" && allowanceUnits < plan.amountInUnits) return false;
  const data = bytesHex(bnbSwapCalldata(plan, from, deadlineSec));
  const value = plan.direction === "bnb-to-coin" ? `0x${plan.amountInUnits.toString(16)}` : "0x0";
  const sim = async (source: "primary" | "secondary") => {
    try {
      const r = await bnbRpc(source, "eth_call", [{ from, to: PANCAKE_SMART_ROUTER, data, value }, "latest"]);
      return typeof r === "string" && /^0x[0-9a-fA-F]*$/.test(r);
    } catch { return false; }
  };
  const [a, b] = await Promise.all([sim("primary"), sim("secondary")]);
  return a && b;
}

export async function prepareBnbSwap(base: {
  assetId: Bep20SendAssetId;
  direction: BnbSwapDirection;
  amountInUnits: bigint;
  expiresAtMs: number;
}): Promise<PreparedBnbSwap> {
  if (sendLockBlocks(readBnbLock()) || readBnbSwapRecord() !== null)
    throw new Error("A previous BNB Chain send or swap is still unconfirmed. Check activity before swapping again. Nothing was sent.");
  const addresses = await getMultichainAddresses();
  if (addresses.kind !== "ok")
    throw new Error("Add companion other-chain addresses in Security first. Nothing was sent.");
  const from = addresses.addresses.evm;
  const state = await readBnbSwapState(from, base);
  const plan = state.plan;
  const intent: BnbSwapIntent = {
    assetId: base.assetId, direction: base.direction, amountInUnits: base.amountInUnits,
    quotedOutUnits: plan.quotedOutUnits, minOutUnits: plan.minOutUnits,
    slippageBps: BNB_SWAP_SLIPPAGE_BPS,
    deadlineSec: Math.floor((Date.now() + 300_000) / 1000),
    expiresAtMs: base.expiresAtMs,
  };
  const simulated = await simulateBnbSwap(from, plan, intent.deadlineSec, state.allowanceUnits);
  // Simulation is deferred only for an allowance-short sell (it
  // runs after the approval lands, M1). Every other direction
  // simulated here, so a refusal stops the review.
  const simDeferred = plan.direction === "coin-to-bnb" &&
    state.allowanceUnits < plan.amountInUnits;
  if (!simulated && !simDeferred)
    throw new Error("This swap would fail on PancakeSwap right now (simulation refused it). Nothing was sent.");
  const buy = plan.direction === "bnb-to-coin";
  const inText = buy ? `${formatBnb(plan.amountInUnits)} BNB` : `${formatUnits(plan.amountInUnits, 18)} ${plan.asset.symbol}`;
  const outText = buy ? `${formatUnits(plan.quotedOutUnits, 18)} ${plan.asset.symbol}` : `${formatBnb(plan.quotedOutUnits)} BNB`;
  const minText = buy ? `${formatUnits(plan.minOutUnits, 18)} ${plan.asset.symbol}` : `${formatBnb(plan.minOutUnits)} BNB`;
  const feeText = buy ? `${formatBnb(plan.feeUnits)} BNB` : `${formatUnits(plan.feeUnits, 18)} ${plan.asset.symbol}`;
  const capLabel = String(plan.asset.capUnits / 10n ** 18n);
  const ledger = buildSendReviewLedger({
    youSend: `${inText} → about ${outText}`,
    youSendUsd: null,
    network: "BNB Chain · PancakeSwap",
    assetIdentity: plan.asset.contract,
    to: from, intentDestination: from,
    recipientGets: `at least ${minText} (1% slippage floor, in the signed bytes)`,
    feeEstimate: `0.85% SolPortal fee ${feeText} + up to ${formatBnb(plan.gasMaxWei)} BNB network fees`,
    feeMaximum: `${formatBnb(plan.gasMaxWei)} BNB gas maximum across ${buy ? "swap + fee" : "approval if needed + swap + fee"} legs`,
    betaCap: `${capLabel} ${plan.asset.symbol} / 0.2 BNB and 1 SOL of value per swap including fee and gas, lower wins (uses ${plan.capSharePct.toFixed(1)}%)`,
    capSharePct: plan.capSharePct,
    leftInWallet: buy
      ? `${formatBnb(state.bnbBalanceWei - plan.amountInUnits - plan.feeUnits - plan.gasMaxWei)} BNB after fee and gas maximums`
      : `${formatUnits(state.tokenBalanceUnits - plan.amountInUnits - plan.feeUnits, 18)} ${plan.asset.symbol} · ${formatBnb(state.bnbBalanceWei - plan.gasMaxWei)} BNB after gas maximums`,
    checkResult: simulated
      ? "Chain, nonce, balances, pinned pool and exact swap simulation checked on two BNB Chain reads"
      : "Chain, nonce, balances and pinned pool checked on two BNB Chain reads; simulation runs after the exact-amount approval lands",
    finality: `Swaps on BNB Chain are final. No undo. Market check: minimum received is worth ${(plan.marketRatio * 100).toFixed(1)}% of what you pay at worst-case prices. The 0.85% fee is a separate transfer to SolPortal after the swap confirms.`,
    swipeLabel: buy ? `Swipe to swap ${inText} for ${plan.asset.symbol}` : `Swipe to swap ${inText} for BNB`,
  });
  if (!ledger.ok) throw new Error(ledger.reason);
  return {
    intent, plan, from, nonce: state.nonce,
    maxFeePerGas: state.maxFeePerGas, maxPriorityFeePerGas: state.maxPriorityFeePerGas,
    bnbBalanceWei: state.bnbBalanceWei, tokenBalanceUnits: state.tokenBalanceUnits,
    allowanceUnits: state.allowanceUnits, simulated, ledger: ledger.value,
    intentId: `bnb-swap:${plan.asset.id}:${plan.direction}:${from.toLowerCase()}:${plan.amountInUnits}:${plan.minOutUnits}:${base.expiresAtMs}`,
  };
}

/** Receipt status proven on BOTH endpoints, bound to hash/from/to. */
async function bnbReceiptStatusBoth(
  hash: string, from: string, to: string,
): Promise<BnbSwapReceiptState> {
  const read = async (source: "primary" | "secondary"): Promise<BnbSwapReceiptState> => {
    try {
      const r = await bnbRpc(source, "eth_getTransactionReceipt", [hash]) as
        { status?: unknown; transactionHash?: unknown; from?: unknown; to?: unknown } | null;
      if (r === null) return "absent";
      if (!r || typeof r !== "object") return "unknown";
      if (typeof r.transactionHash !== "string" || r.transactionHash.toLowerCase() !== hash.toLowerCase()) return "unknown";
      if (typeof r.from !== "string" || r.from.toLowerCase() !== from.toLowerCase()) return "unknown";
      if (typeof r.to !== "string" || r.to.toLowerCase() !== to.toLowerCase()) return "unknown";
      return r.status === "0x1" ? "success" : r.status === "0x0" ? "failed" : "unknown";
    } catch { return "unknown"; }
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  return a === b ? a : "unknown";
}

function bnbSwapFlowDeps(): BnbSwapFlowDeps {
  return {
    rpc: bnbRpc,
    readReceipt: bnbReceiptStatusBoth,
    clearRecordAndLock: clearBnbSwapRecordAndLock,
    nowMs: () => Date.now(),
    pollAttempts: 30,
    pollDelayMs: 2_000,
  };
}

/**
 * Drives approve -> simulate -> swap -> fee from persisted signed
 * legs (bnb-swap-flow.ts, review M1/M3). Used by both the live send
 * and resume after a closed tab.
 */
async function driveBnbSwapRecord(
  record: BnbSwapLockRecord,
  onHash?: (hash: string) => void,
): Promise<string> {
  return driveBnbSwapRecordFlow(bnbSwapFlowDeps(), record, onHash);
}

/**
 * Signs and broadcasts one reviewed BNB swap. Re-reads state once,
 * refuses inside the approve-aware deadline buffer (105s when an
 * approval must land first, 30s otherwise — review M3) or on
 * quote/cap drift, simulates the exact multicall at sign time when
 * the allowance allows (buy / allowance-covered sell — review M1;
 * allowance-short sells simulate in the drive after the approval
 * lands), arms the BNB send lock BEFORE signing (cross-tab race —
 * review M2), persists the public signed legs compare-and-set
 * BEFORE any broadcast, then drives approve -> simulate -> swap ->
 * fee to proven receipts. Pre-broadcast failures clear only this
 * intent's armed lock; a persisted record is never erased here.
 */
export async function signAndSendBnbSwap(p: PreparedBnbSwap, onHash?: (hash: string) => void): Promise<string> {
  if (usedBnbIntents.has(p.intentId)) throw new Error("This swap was already submitted. Nothing was sent again.");
  if (sendLockBlocks(readBnbLock()) || readBnbSwapRecord() !== null)
    throw new Error("A previous BNB Chain send or swap is still unconfirmed. Nothing was sent.");
  if (bnbNonceInFlight !== null) throw new Error("Another BNB Chain send is in flight. Nothing was sent.");
  usedBnbIntents.add(p.intentId); // synchronous claim before any await
  bnbNonceInFlight = p.intentId;
  let persisted = false;
  try {
    const addresses = await getMultichainAddresses();
    if (addresses.kind !== "ok" || addresses.addresses.evm.toLowerCase() !== p.from.toLowerCase())
      throw new Error("This wallet isn't the BNB Chain sender. Nothing was sent.");
    const state = await readBnbSwapState(p.from, {
      assetId: p.intent.assetId, direction: p.intent.direction,
      amountInUnits: p.intent.amountInUnits, expiresAtMs: p.intent.expiresAtMs,
    });
    if (state.nonce !== p.nonce)
      throw new Error("BNB Chain nonce changed since review. Review again. Nothing was sent.");
    if (state.maxFeePerGas > p.maxFeePerGas || state.maxPriorityFeePerGas > p.maxPriorityFeePerGas)
      throw new Error("BNB Chain fee rose above the reviewed maximum. Review again. Nothing was sent.");
    if (state.quotedOutUnits < p.intent.minOutUnits)
      throw new Error("The PancakeSwap quote moved below your minimum received. Review again. Nothing was sent.");
    const needsApprove = p.intent.direction === "coin-to-bnb" &&
      state.allowanceUnits < p.intent.amountInUnits;
    const deadlineBufferMs = needsApprove
      ? BNB_SWAP_APPROVE_DEADLINE_BUFFER_MS : BNB_SWAP_DEADLINE_MIN_BUFFER_MS;
    if (p.intent.deadlineSec * 1000 <= Date.now() + deadlineBufferMs)
      throw new Error("This swap deadline is too close. Review again before swapping. Nothing was sent.");
    // M1 sign-time simulation: buy and allowance-covered sells
    // simulate the exact multicall on both endpoints before the
    // lock arms or anything signs. Allowance-short sells defer to
    // the drive's post-approval simulation, as the ledger says.
    if (!needsApprove) {
      const simulated = await simulateBnbSwap(p.from, p.plan, p.intent.deadlineSec, state.allowanceUnits);
      if (!simulated)
        throw new Error("This swap would fail on PancakeSwap right now (simulation refused it). Nothing was sent.");
    }
    // M2: arm BEFORE signing, re-checking the swap record in the
    // same synchronous block. A second tab that loses this race
    // signs nothing; one that already armed is refused here.
    if (readBnbSwapRecord() !== null)
      throw new Error("A previous BNB Chain swap is still unconfirmed. Nothing was sent.");
    const armed = sendLockReduce(readBnbLock(), { type: "arm", intentId: p.intentId });
    if (armed.kind !== "armed" || armed.intentId !== p.intentId || !writeBnbLock(armed))
      throw new Error("Send lock couldn't be stored, so nothing was signed or sent.");
    const signed = await signBnbSwap({
      intent: p.intent, nonce: p.nonce,
      maxFeePerGas: p.maxFeePerGas, maxPriorityFeePerGas: p.maxPriorityFeePerGas,
      expectedFrom: p.from, allowanceUnits: state.allowanceUnits,
    });
    touch();
    if (signed.from.toLowerCase() !== p.from.toLowerCase() ||
        signed.plan.feeUnits !== p.plan.feeUnits || signed.plan.minOutUnits !== p.plan.minOutUnits ||
        (signed.approve !== null) !== needsApprove)
      throw new Error("Signed swap didn't match the review. Nothing was sent.");
    const record: BnbSwapLockRecord = {
      v: 1, intentId: p.intentId, from: p.from,
      assetId: p.intent.assetId, direction: p.intent.direction,
      approveRawTx: signed.approve?.rawTx ?? null,
      approveHash: signed.approve?.hash ?? null,
      swapRawTx: signed.swap.rawTx, swapHash: signed.swap.hash,
      swapNonce: String(signed.swap.nonce), deadlineSec: p.intent.deadlineSec,
      feeRawTx: signed.fee.rawTx, feeHash: signed.fee.hash,
      feeNonce: String(signed.fee.nonce), createdAtMs: Date.now(),
    };
    // M2 compare-and-set: never overwrite another intent's record.
    if (!writeBnbSwapRecord(record))
      throw new Error("Another BNB Chain swap is already finishing, so this swap was not broadcast. Resume the previous swap instead.");
    persisted = true;
    writeBnbLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash: signed.swap.hash });
    return await driveBnbSwapRecord(record, onHash);
  } catch (error) {
    if (!persisted) {
      usedBnbIntents.delete(p.intentId);
      // Clear only this intent's armed lock (M2): another tab's
      // lock/record is never erased by this tab's failure.
      const lock = readBnbLock();
      if (lock.kind === "armed" && lock.intentId === p.intentId) writeBnbLock({ kind: "idle" });
    }
    throw error;
  } finally {
    bnbNonceInFlight = null;
  }
}

/**
 * Resume a persisted swap after a closed tab / unknown outcome:
 * drives the same signed legs forward from proven receipts. Returns
 * the swap hash when complete, null when no record is waiting.
 * Corrupt records refuse and keep the lock — recovery is the named
 * recoverBnbSwapLock path below, never a guess here.
 */
export async function resumeBnbSwap(): Promise<string | null> {
  const record = readBnbSwapRecord();
  if (record === null) return null;
  if (record === "corrupt")
    throw new Error("A previous BNB swap record is damaged. Check activity, then use the unlock recovery in this panel — the swap lock stays on until then.");
  if (bnbNonceInFlight !== null) throw new Error("Another BNB Chain send is in flight. Nothing was sent.");
  bnbNonceInFlight = record.intentId;
  try {
    const lock = readBnbLock();
    if (lock.kind === "idle") writeBnbLock({ kind: "unknown", intentId: record.intentId, hash: record.swapHash });
    return await driveBnbSwapRecord(record);
  } finally {
    bnbNonceInFlight = null;
  }
}

/**
 * Named manual recovery for a BNB swap record that can never
 * finish as signed (review M3). The panel gates this behind
 * activity-checked + duplicate-ack checkboxes; this function adds
 * the chain proof a checkbox cannot:
 * - corrupt record: nothing in it can be trusted or driven, so the
 *   checkboxes are the recovery (record + lock clear);
 * - valid record: clears ONLY when the swap receipt is success on
 *   both endpoints AND the fee leg provably cannot land as signed
 *   (fee receipt failed on both, or fee receipt absent on both with
 *   the latest nonce past the fee nonce on both).
 * Anything else returns false — resume, don't unlock.
 */
export async function recoverBnbSwapLock(): Promise<boolean> {
  const record = readBnbSwapRecord();
  if (record === null) return false;
  if (bnbNonceInFlight !== null) return false;
  if (record === "corrupt") {
    try { localStorage.removeItem(BNB_SWAP_LOCK_KEY); } catch { return false; }
    if (readBnbSwapRecord() !== null) return false;
    writeBnbLock({ kind: "idle" });
    return true;
  }
  const asset = bep20SendAsset(record.assetId)!;
  const feeTo = record.direction === "bnb-to-coin" ? BNB_SWAP_FEE_WALLET : asset.contract;
  const [swapStatus, feeStatus] = await Promise.all([
    bnbReceiptStatusBoth(record.swapHash, record.from, PANCAKE_SMART_ROUTER),
    bnbReceiptStatusBoth(record.feeHash, record.from, feeTo),
  ]);
  if (swapStatus !== "success") return false;
  let feeCannotLand = feeStatus === "failed";
  if (!feeCannotLand && feeStatus === "absent") {
    const latest = await readBnbLatestNonceBoth(bnbRpc, record.from);
    feeCannotLand = latest !== null && latest > BigInt(record.feeNonce);
  }
  if (!feeCannotLand) return false;
  clearBnbSwapRecordAndLock(record);
  return readBnbSwapRecord() === null;
}

export function bnbSwapLockPending(): boolean {
  return readBnbSwapRecord() !== null;
}


/* ---------------- BNB claim link funding (PR2) ---------------- */

export type PreparedBnbClaimFund = {
  intent: BnbClaimFundIntent;
  from: string;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  balanceWei: bigint;
  plan: BnbClaimFundPlan;
  ledger: SendReviewLedger;
  intentId: string;
};

/** Sign two-leg BNB claim funding; prices fetched HERE fresh, signer pins fee wallet + caps. */
async function signBnbClaimFunding(args: Omit<BnbClaimFundingArgs, "prices" | "nowMs">): Promise<SignedBnbClaimFunding> {
  const prices = (await fetchBnbSendPrices()).bnb;
  const full: BnbClaimFundingArgs = { ...args, prices, nowMs: Date.now() };
  return tonSign((mk, sealed) => sealedSignBnbClaimFunding(mk, sealed, full),
    async (phrase) => signBnbClaimFundingFromPhrase(phrase, full));
}

/**
 * Two-endpoint cross-checked read for claim funding: chainId 56,
 * agreeing pending nonce, envelope + fee wallet plain EOAs (no
 * code), balance covers total debit maximum. The envelope must be
 * fresh: nonce 0 and zero balance on both reads, or a reused
 * envelope could already be claimed/swept.
 */
async function readBnbClaimFundState(from: string, intent: BnbClaimFundIntent): Promise<{
  nonce: bigint; balanceWei: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; plan: BnbClaimFundPlan;
}> {
  if (intent.feeDestination !== BNB_CLAIM_FEE_WALLET)
    throw new Error("The fee destination isn't SolPortal's pinned BNB Chain fee wallet. Nothing was sent.");
  const envelope = validateBnbDestination(intent.envelopeAddress, from);
  if (!envelope.ok) throw new Error(envelope.reason);
  const read = async (source: "primary" | "secondary") => {
    const [chainId, nonce, balance, block, priority, envelopeCode, feeCode, envelopeNonce, envelopeBalance] = await Promise.all([
      bnbRpc(source, "eth_chainId", []),
      bnbRpc(source, "eth_getTransactionCount", [from, "pending"]),
      bnbRpc(source, "eth_getBalance", [from, "latest"]),
      bnbRpc(source, "eth_getBlockByNumber", ["latest", false]),
      bnbRpc(source, "eth_maxPriorityFeePerGas", []),
      bnbRpc(source, "eth_getCode", [envelope.value.address, "latest"]),
      bnbRpc(source, "eth_getCode", [BNB_CLAIM_FEE_WALLET, "latest"]),
      bnbRpc(source, "eth_getTransactionCount", [envelope.value.address, "latest"]),
      bnbRpc(source, "eth_getBalance", [envelope.value.address, "latest"]),
    ]);
    const baseFee = (block as { baseFeePerGas?: unknown } | null)?.baseFeePerGas;
    return {
      chainId: hexQuantity(chainId, "chain", "BNB Chain"), nonce: hexQuantity(nonce, "nonce", "BNB Chain"),
      balance: hexQuantity(balance, "balance", "BNB Chain"), baseFee: hexQuantity(baseFee, "base fee", "BNB Chain"),
      priority: hexQuantity(priority, "priority fee", "BNB Chain"), envelopeCode, feeCode,
      envelopeNonce: hexQuantity(envelopeNonce, "envelope nonce", "BNB Chain"),
      envelopeBalance: hexQuantity(envelopeBalance, "envelope balance", "BNB Chain"),
    };
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  if (a.chainId !== 56n || b.chainId !== 56n)
    throw new Error("BNB Chain network check failed (wrong chain). Nothing was sent.");
  if (a.nonce !== b.nonce)
    throw new Error("BNB Chain reads disagree on the nonce, so sending is paused. Nothing was sent.");
  if (a.envelopeCode !== "0x" || b.envelopeCode !== "0x" || a.feeCode !== "0x" || b.feeCode !== "0x")
    throw new Error("Claim envelope or fee wallet check failed. Nothing was sent.");
  if (a.envelopeNonce !== 0n || b.envelopeNonce !== 0n || a.envelopeBalance !== 0n || b.envelopeBalance !== 0n)
    throw new Error("That claim envelope isn't fresh. Make a new link. Nothing was sent.");
  const balanceWei = a.balance < b.balance ? a.balance : b.balance;
  // BSC base fee pinned at 0: priority is the whole price (bnbFeeFromReads refuses nonzero).
  const { maxFeePerGas, maxPriorityFeePerGas: priority } = bnbFeeFromReads(a, b);
  const prices = (await fetchBnbSendPrices()).bnb;
  const checked = checkBnbClaimFund({
    intent, senderAddress: from, maxFeePerGas, maxPriorityFeePerGas: priority,
    prices, nowMs: Date.now(),
  });
  if (!checked.ok) throw new Error(checked.reason);
  if (balanceWei < checked.value.totalDebitWei)
    throw new Error(`Not enough BNB: this link needs up to ${formatBnb(checked.value.totalDebitWei)} BNB including fee, gas reserve and network fee maximum. Nothing was sent.`);
  return { nonce: a.nonce, balanceWei, maxFeePerGas, maxPriorityFeePerGas: priority, plan: checked.value };
}

export async function prepareBnbClaimFund(intent: BnbClaimFundIntent): Promise<PreparedBnbClaimFund> {
  if (sendLockBlocks(readBnbLock()))
    throw new Error("A previous BNB send is still unconfirmed. Check activity before sending again. Nothing was sent.");
  const addresses = await getMultichainAddresses();
  if (addresses.kind !== "ok")
    throw new Error("Add companion other-chain addresses in Security first. Nothing was sent.");
  const from = addresses.addresses.evm;
  const state = await readBnbClaimFundState(from, intent);
  const amt = formatBnb(intent.amountWei);
  const ledger = buildSendReviewLedger({
    youSend: `${amt} BNB by claim link`,
    youSendUsd: null,
    network: "BNB Chain",
    assetIdentity: "Native coin · claim envelope",
    to: intent.envelopeAddress, intentDestination: intent.envelopeAddress,
    recipientGets: `${amt} BNB plus unused gas reserve`,
    feeEstimate: `0.5% fee ${formatBnb(state.plan.feeWei)} BNB + up to ${formatBnb(state.plan.fundingGasMaxWei)} BNB network fee`,
    feeMaximum: `${formatBnb(state.plan.totalDebitWei)} BNB maximum total`,
    betaCap: `0.2 BNB and 0.5 SOL of value per claim link (uses ${state.plan.capSharePct.toFixed(1)}%)`,
    capSharePct: state.plan.capSharePct,
    leftInWallet: `${formatBnb(state.balanceWei - state.plan.totalDebitWei)} BNB after the maximum`,
    checkResult: "Chain, nonce, balance, fresh envelope and pinned fee wallet checked on two BNB Chain reads",
    finality: "Anyone with the link can claim it. Private DM only. Take it back until it's claimed.",
    swipeLabel: `Swipe to seal ${amt} BNB in a claim link`,
  });
  if (!ledger.ok) throw new Error(ledger.reason);
  return {
    intent, from, nonce: state.nonce, maxFeePerGas: state.maxFeePerGas,
    maxPriorityFeePerGas: state.maxPriorityFeePerGas, balanceWei: state.balanceWei,
    plan: state.plan, ledger: ledger.value,
    intentId: `bnb-claim:${from.toLowerCase()}:${intent.envelopeAddress.toLowerCase()}:${intent.amountWei}:${intent.reviewExpiresAtMs}`,
  };
}

/**
 * Broadcasts fee leg (nonce N) then envelope leg (N+1); the link is
 * revealed by the caller ONLY when this resolves, which requires
 * both receipts 0x1 on two endpoints. Any unknown outcome keeps
 * the BNB send lock on and throws — the saved pending dispatch
 * row is the recovery path (check / take back the envelope).
 */
export async function signAndSendBnbClaimFund(
  p: PreparedBnbClaimFund,
  onHashes?: (hashes: { feeHash: string; envelopeHash: string; feeRaw: string; envelopeRaw: string }) => void,
): Promise<{ feeHash: string; envelopeHash: string }> {
  if (usedBnbIntents.has(p.intentId)) throw new Error("This claim link was already submitted. Nothing was sent again.");
  if (sendLockBlocks(readBnbLock()) || readBnbSwapRecord() !== null) throw new Error("A previous BNB send or swap is still unconfirmed. Nothing was sent.");
  if (bnbNonceInFlight !== null) throw new Error("Another BNB send is in flight. Nothing was sent.");
  usedBnbIntents.add(p.intentId);
  bnbNonceInFlight = p.intentId;
  let broadcast = false;
  try {
    const addresses = await getMultichainAddresses();
    if (addresses.kind !== "ok" || addresses.addresses.evm.toLowerCase() !== p.from.toLowerCase())
      throw new Error("This wallet isn't the BNB Chain sender. Nothing was sent.");
    const state = await readBnbClaimFundState(p.from, p.intent);
    if (state.nonce !== p.nonce)
      throw new Error("BNB Chain nonce changed since review. Review again. Nothing was sent.");
    if (state.maxFeePerGas > p.maxFeePerGas || state.maxPriorityFeePerGas > p.maxPriorityFeePerGas)
      throw new Error("BNB Chain fee rose above the reviewed maximum. Review again. Nothing was sent.");
    if (state.plan.envelopeValueWei !== p.plan.envelopeValueWei || state.plan.feeWei !== p.plan.feeWei)
      throw new Error("Claim amounts changed since review. Review again. Nothing was sent.");
    const armed = sendLockReduce(readBnbLock(), { type: "arm", intentId: p.intentId });
    if (armed.kind !== "armed" || armed.intentId !== p.intentId || !writeBnbLock(armed))
      throw new Error("Send lock couldn't be stored, so nothing was signed or sent.");
    const signed = await signBnbClaimFunding({
      intent: p.intent, nonce: p.nonce,
      maxFeePerGas: p.maxFeePerGas, maxPriorityFeePerGas: p.maxPriorityFeePerGas,
      expectedFrom: p.from,
    });
    touch();
    broadcast = true;
    const hashes = { feeHash: signed.fee.hash, envelopeHash: signed.envelope.hash };
    onHashes?.({ ...hashes, feeRaw: signed.fee.rawTx, envelopeRaw: signed.envelope.rawTx });
    const sendLeg = async (rawTx: string, hash: string) => {
      try {
        const result = await bnbRpc("primary", "eth_sendRawTransaction", [rawTx]);
        if (typeof result !== "string" || result.toLowerCase() !== hash.toLowerCase())
          throw new Error("BNB Chain broadcast answer didn't match the signed send. Check activity before sending again.");
      } catch (error) {
        if (/already known/i.test(errText(error))) return;
        throw error;
      }
    };
    try {
      await sendLeg(signed.fee.rawTx, signed.fee.hash);
      await sendLeg(signed.envelope.rawTx, signed.envelope.hash);
    } catch (error) {
      writeBnbLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash: signed.envelope.hash });
      throw error;
    }
    writeBnbLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash: signed.envelope.hash });
    // Both receipts must land; pollBnbOutcome clears the lock on the
    // envelope receipt, so confirm the fee leg first without clearing.
    let feeOk = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      const feeReceipt = await readEthReceiptBoth(signed.fee.hash, p.from, BNB_CLAIM_FEE_WALLET, bnbRpc);
      if (feeReceipt?.status === "0x1") { feeOk = true; break; }
      if (feeReceipt?.status === "0x0") break;
      if (attempt < 29) await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    // Envelope poll always runs so the unknown-outcome lock can clear
    // even when the fee leg failed/timed out (partial-leg recovery).
    await pollBnbOutcome(p, signed.envelope.hash, p.intent.envelopeAddress);
    if (!feeOk)
      throw new Error("BNB claim funding is still unconfirmed. The link was not revealed — Resume it from your dispatches before sending again.");
    return hashes;
  } catch (error) {
    if (!broadcast) {
      usedBnbIntents.delete(p.intentId);
      const lock = readBnbLock();
      if (lock.kind === "armed" && lock.intentId === p.intentId) writeBnbLock({ kind: "idle" });
    }
    throw error;
  } finally {
    bnbNonceInFlight = null;
  }
}


/** The shared mainnet connection (same-origin /api/rpc). For previews and simulations. */
export function mainnetConnection(): Connection {
  return conn();
}

/**
 * Signs an already-simulated v0/legacy transaction with the in-memory key and lands it
 * (send, rebroadcast every ~2 s, poll). Callers fetch the blockhash right before calling this.
 * `guard` re-checks the exact bytes about to be signed (caps, fee payer); it throws to abort.
 * Refuses a transaction that needs any other signer, or whose fee payer isn't this wallet.
 */
export async function signAndSendVersioned(
  tx: VersionedTransaction,
  lastValidBlockHeight: number,
  guard: (tx: VersionedTransaction) => void,
  onSent?: (sig: string) => void,
): Promise<string> {
  const kp = getSession();
  if (!kp) throw new Error("Wallet locked. Unlock and try again; nothing was sent.");
  const keys = tx.message.staticAccountKeys;
  if (!keys[0]?.equals(kp.publicKey)) throw new Error("This wallet isn't the fee payer. Nothing was sent.");
  if (tx.message.header.numRequiredSignatures !== 1) throw new Error("This transaction needs another signer. Nothing was sent.");
  guard(tx);
  tx.sign([kp]);
  touch();
  return landSigned(tx.serialize(), lastValidBlockHeight, onSent);
}

/** Signs only (dApp signTransaction). Same signer checks as above, minus the fee-payer rule. */
export function signVersionedOnly(tx: VersionedTransaction, guard: (tx: VersionedTransaction) => void): VersionedTransaction {
  const kp = getSession();
  if (!kp) throw new Error("Wallet locked. Unlock and try again.");
  const idx = tx.message.staticAccountKeys.findIndex((k) => k.equals(kp.publicKey));
  if (idx < 0 || idx >= tx.message.header.numRequiredSignatures) throw new Error("This transaction doesn't ask this wallet to sign.");
  guard(tx);
  tx.sign([kp]);
  touch();
  return tx;
}

export type MainnetTokenAccount = {
  account: string;
  mint: string;
  owner: string;
  programId: string;
  amountRaw: string;
  decimals: number;
  uiAmount: number;
  lamports: number;
  state: string;
  closeBlocked: CloseBlocked | null;
};

const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];

type ParsedTokenInfo = {
  mint?: string;
  owner?: string;
  state?: string;
  closeAuthority?: unknown;
  extensions?: unknown;
  tokenAmount?: { amount?: string; decimals?: number; uiAmount?: number | null };
};

/**
 * One token-account row from a getTokenAccountsByOwner (jsonParsed) reply. Accepts both the
 * web3.js shape (pubkey is a PublicKey) and the raw JSON-RPC shape (pubkey is a string), so the
 * batched holdings call below can reuse it.
 */
function parseTokenAccounts(value: unknown, programId: string, address: string): MainnetTokenAccount[] {
  if (!Array.isArray(value)) return [];
  const out: MainnetTokenAccount[] = [];
  for (const item of value) {
    const raw = item as {
      pubkey?: string | { toBase58?: () => string };
      account?: { lamports?: number; data?: { parsed?: { info?: ParsedTokenInfo } } };
    };
    const info = raw?.account?.data?.parsed?.info;
    if (!info?.mint || !info.tokenAmount) continue;
    out.push({
      account: typeof raw.pubkey === "string" ? raw.pubkey : raw.pubkey?.toBase58?.() ?? "",
      mint: info.mint,
      owner: info.owner ?? address,
      programId,
      amountRaw: info.tokenAmount.amount ?? "0",
      decimals: info.tokenAmount.decimals ?? 0,
      uiAmount: info.tokenAmount.uiAmount ?? 0,
      lamports: raw.account?.lamports ?? 0,
      state: info.state ?? "initialized",
      closeBlocked: closeBlockedFor(info, address),
    });
  }
  return out;
}

/** Every SPL Token and Token-2022 account this wallet owns (getTokenAccountsByOwner, jsonParsed). */
export async function getTokenAccounts(address: string): Promise<MainnetTokenAccount[]> {
  const owner = new PublicKey(address);
  const lists = await Promise.all(TOKEN_PROGRAMS.map((p) => conn().getParsedTokenAccountsByOwner(owner, { programId: new PublicKey(p) }, "confirmed")));
  return lists.flatMap((list, i) => parseTokenAccounts(list.value, TOKEN_PROGRAMS[i]!, address));
}

/**
 * SOL balance + both token programs as ONE batched /api/rpc request. Home fires this on load,
 * and three separate calls in the same instant is what trips Helius's per-second limit — one
 * request carries all three. The batch goes through retryingFetch, so a 429 the proxy still
 * returns is retried with a short backoff like every other read.
 */
export async function getHoldings(address: string): Promise<{ solLamports: number; tokens: MainnetTokenAccount[]; tokensComplete: boolean }> {
  const res = await retryingFetch(`${window.location.origin}/api/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    cache: "no-store",
    body: JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "getBalance", params: [address, { commitment: "confirmed" }] },
      { jsonrpc: "2.0", id: 2, method: "getTokenAccountsByOwner", params: [address, { programId: TOKEN_PROGRAMS[0] }, { encoding: "jsonParsed", commitment: "confirmed" }] },
      { jsonrpc: "2.0", id: 3, method: "getTokenAccountsByOwner", params: [address, { programId: TOKEN_PROGRAMS[1] }, { encoding: "jsonParsed", commitment: "confirmed" }] },
    ]),
  });
  if (!res.ok) throw new Error(`holdings HTTP ${res.status}`);
  const body = (await res.json()) as RpcReply[];
  if (!Array.isArray(body)) throw new Error("holdings: bad reply");
  const reply = (id: number) => body.find((r) => r.id === id);
  const bal = reply(1);
  const balValue = (bal?.result as { value?: unknown } | undefined)?.value;
  if (!bal || bal.error || typeof balValue !== "number") throw new Error("holdings: no balance");
  const tokens: MainnetTokenAccount[] = [];
  const rawLists: unknown[] = [];
  let parsedCountsMatch = true;
  for (const [id, programId] of [
    [2, TOKEN_PROGRAMS[0]],
    [3, TOKEN_PROGRAMS[1]],
  ] as const) {
    const tokenReply = reply(id);
    if (!tokenReply || tokenReply.error) throw new Error("holdings: no token accounts");
    const value = (tokenReply.result as { value?: unknown } | undefined)?.value;
    const parsed = parseTokenAccounts(value, programId!, address);
    rawLists.push(value);
    if (!Array.isArray(value) || parsed.length !== value.length) parsedCountsMatch = false;
    tokens.push(...parsed);
  }
  return { solLamports: balValue, tokens, tokensComplete: parsedCountsMatch && tokenRepliesComplete(rawLists, address) };
}

/**
 * Whether both raw token-program replies prove the whole token list, so a
 * caller may trust a sum — or an absent mint's 0. parseTokenAccounts drops
 * and defaults malformed rows for the screens that only list what is
 * readable, so completeness is judged on the raw replies themselves: both
 * arrays (the caller also checks parsed = raw counts), every pubkey a
 * unique string across both programs, owner exactly this wallet, a mint, a
 * digit amount and integer decimals. Anything less is simply incomplete —
 * the readable rows still return, they just prove no zero.
 */
function tokenRepliesComplete(rawLists: readonly unknown[], address: string): boolean {
  const pubkeys = new Set<string>();
  for (const list of rawLists) {
    if (!Array.isArray(list)) return false;
    for (const item of list) {
      const raw = item as {
        pubkey?: unknown;
        account?: { data?: { parsed?: { info?: ParsedTokenInfo } } };
      } | null;
      const info = raw?.account?.data?.parsed?.info;
      if (typeof raw?.pubkey !== "string" || !raw.pubkey || pubkeys.has(raw.pubkey)) return false;
      pubkeys.add(raw.pubkey);
      if (!info || info.owner !== address || typeof info.mint !== "string" || !info.mint) return false;
      const amount = info.tokenAmount?.amount;
      const decimals = info.tokenAmount?.decimals;
      if (typeof amount !== "string" || !/^\d+$/.test(amount)) return false;
      if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0) return false;
    }
  }
  return true;
}

export type MainnetTx = { signature: string; at: number | null; ok: boolean; /** SOL change for this wallet in lamports (fee included), null when unknown. */ deltaLamports: number | null };

/** getParsedTransactions sends one getTransaction per signature in a single JSON-RPC batch;
 *  the /api/rpc proxy refuses batches over RPC_MAX_BATCH (5), so chunk to fit. A test pins
 *  this to the proxy cap — the server module itself must never be imported client-side. */
export const PARSED_TX_BATCH = 5;

/** Signatures split into proxy-sized batches, order preserved. */
export function parsedTxBatches(signatures: readonly string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < signatures.length; i += PARSED_TX_BATCH) out.push(signatures.slice(i, i + PARSED_TX_BATCH));
  return out;
}

export async function recentTxs(address: string): Promise<MainnetTx[]> {
  const owner = new PublicKey(address);
  const list = await conn().getSignaturesForAddress(owner, { limit: 10 }, "confirmed");
  let deltas: Array<number | null> = list.map(() => null);
  try {
    const parsed = (
      await Promise.all(
        parsedTxBatches(list.map((s) => s.signature)).map((batch) =>
          conn().getParsedTransactions(batch, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }),
        ),
      )
    ).flat();
    deltas = parsed.map((tx) => {
      const meta = tx?.meta;
      if (!tx || !meta) return null;
      const i = tx.transaction.message.accountKeys.findIndex((k) => k.pubkey.toBase58() === address);
      if (i < 0 || meta.preBalances[i] === undefined || meta.postBalances[i] === undefined) return null;
      return meta.postBalances[i] - meta.preBalances[i];
    });
  } catch {
    /* amounts are best-effort; the list still shows */
  }
  return list.map((s, i) => ({ signature: s.signature, at: s.blockTime ? s.blockTime * 1000 : null, ok: !s.err, deltaLamports: deltas[i] ?? null }));
}

/* ---------------- PR6 Bitcoin native BTC send ---------------- */

export type PreparedBtcSend = {
  intent: BtcSendIntent;
  from: string;
  change: string;
  inputs: BtcUtxo[];
  feeSats: bigint;
  changeSats: bigint;
  feeRateSatVb: number;
  balanceSats: bigint;
  ledger: SendReviewLedger;
  intentId: string;
};

const BTC_LOCK_KEY = "solportal.btcSendLock.v1";
const usedBtcIntents = new Set<string>();
let btcInFlight: string | null = null;
type BtcSendLock = SendLockState & { hash?: string };

function readBtcLock(): BtcSendLock {
  try {
    const raw = localStorage.getItem(BTC_LOCK_KEY);
    if (!raw) return { kind: "idle" };
    const parsed = JSON.parse(raw) as SendLockState & { hash?: unknown };
    if (parsed.kind === "idle") return { kind: "idle" };
    if (parsed.kind === "armed" && typeof parsed.intentId === "string") return { kind: "armed", intentId: parsed.intentId };
    if (parsed.kind === "unknown" && typeof parsed.intentId === "string" &&
        (parsed.hash === undefined || (typeof parsed.hash === "string" && /^[0-9a-f]{64}$/.test(parsed.hash))))
      return parsed as BtcSendLock;
  } catch { /* corrupt below */ }
  return { kind: "unknown", intentId: "", corrupt: true };
}
function writeBtcLock(state: BtcSendLock): boolean {
  try {
    if (state.kind === "idle") localStorage.removeItem(BTC_LOCK_KEY);
    else localStorage.setItem(BTC_LOCK_KEY, JSON.stringify(state));
    const back = readBtcLock();
    return back.kind === state.kind &&
      (state.kind === "idle" || ("intentId" in back && back.intentId === state.intentId));
  } catch { return false; }
}
function writeBtcLockFor(intentId: string, state: BtcSendLock): boolean {
  const cur = readBtcLock();
  if (cur.kind !== "idle" && cur.intentId !== intentId) return false;
  return writeBtcLock(state);
}
export function btcSendLockState(): BtcSendLock { return readBtcLock(); }
/** Clear an unknown lock when its stored txid confirms on both sources. */
export async function recheckBtcSendLock(): Promise<boolean> {
  const lock = readBtcLock();
  if (lock.kind !== "unknown" || !lock.hash) return false;
  const read = async (source: "primary" | "secondary") => {
    try { return (await btcApi(source, "status", { txid: lock.hash })).confirmed === true; }
    catch { return false; }
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  if (!(a && b)) return false;
  writeBtcLock({ kind: "idle" });
  return true;
}

export function recoverBtcSendLock(): boolean {
  let state: SendLockState = readBtcLock();
  if (state.kind === "armed") state = sendLockReduce(state, { type: "broadcast-unknown", intentId: state.intentId });
  state = sendLockReduce(state, { type: "activity-checked" });
  state = sendLockReduce(state, { type: "duplicate-ack" });
  state = sendLockReduce(state, { type: "recover" });
  return state.kind === "idle" && writeBtcLock(state);
}

async function btcApi(source: "primary" | "secondary", action: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const res = await fetch("/api/btc-send", {
    method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ source, action, ...extra }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => null)) as { result?: Record<string, unknown>; error?: string } | null;
  if (!res.ok || !body?.result) throw new Error(body?.error ?? "Bitcoin network couldn't be read. Nothing was sent.");
  return body.result;
}

async function fetchBtcPrices(): Promise<[PriceQuote | null, PriceQuote | null]> {
  const none: [PriceQuote | null, PriceQuote | null] = [null, null];
  try {
    const res = await fetch("/api/btc-send-price", { cache: "no-store" });
    if (!res.ok) return none;
    const body = (await res.json()) as { quotes?: Array<{ source?: string; solPerBtc?: number; atMs?: number }> };
    const pick = (src: string) => {
      const q = (body.quotes ?? []).find((x) => x.source === src && typeof x.solPerBtc === "number" && x.solPerBtc > 0);
      return q ? { solPerUnit: q.solPerBtc!, atMs: q.atMs! } : null;
    };
    return [pick("dexscreener"), pick("geckoterminal")];
  } catch { return none; }
}

type BtcChainState = {
  inputs: BtcUtxo[]; feeSats: bigint; changeSats: bigint; feeRateSatVb: number;
  balanceSats: bigint; capSharePct: number;
};

/** Two-source cross-checked read: UTXO intersection, higher fee rate. */
async function readBtcSendState(from: string, change: string, intent: BtcSendIntent): Promise<BtcChainState> {
  if (!Number.isFinite(intent.expiresAtMs) || Date.now() > intent.expiresAtMs)
    throw new Error("This send review expired. Review again before sending. Nothing was sent.");
  const dest = validateBtcDestination(intent.destination, { from, change });
  if (!dest.ok) throw new Error(dest.reason);
  const readUtxos = async (source: "primary" | "secondary"): Promise<BtcUtxo[]> => {
    // Both own addresses: external receive + BIP84 change, so change from a
    // prior send stays visible and spendable instead of stranded in-app.
    const out: BtcUtxo[] = [];
    for (const [address, owner] of [[from, "external"], [change, "change"]] as const) {
      const r = await btcApi(source, "utxos", { address });
      const rows = r.utxos as Array<{ txid: string; vout: number; value: number; confirmed: boolean }> | undefined;
      if (!Array.isArray(rows)) throw new Error("Bitcoin balance couldn't be read. Nothing was sent.");
      out.push(...rows.map((u) => ({ txid: u.txid, vout: u.vout, valueSats: BigInt(u.value), confirmed: u.confirmed, owner })));
    }
    return out;
  };
  const [a, b, feeA, feeB] = await Promise.all([
    readUtxos("primary"), readUtxos("secondary"),
    btcApi("primary", "fees"), btcApi("secondary", "fees"),
  ]);
  const key = (u: BtcUtxo) => `${u.owner}:${u.txid}:${u.vout}:${u.valueSats}:${u.confirmed}`;
  const bKeys = new Set(b.map(key));
  const agreed = a.filter((u) => bKeys.has(key(u)));
  const rateA = feeA.feeRateSatVb, rateB = feeB.feeRateSatVb;
  if (typeof rateA !== "number" || typeof rateB !== "number" || !(rateA > 0) || !(rateB > 0))
    throw new Error("Bitcoin fee rate couldn't be read. Nothing was sent.");
  const feeRateSatVb = Math.max(rateA, rateB);
  const selection = selectBtcUtxos(agreed, intent.amountSats, dest.value.script.length, feeRateSatVb);
  if (!selection.ok) throw new Error(selection.reason);
  const prices = await fetchBtcPrices();
  const cap = checkBtcSendCap({
    amountSats: intent.amountSats, feeSats: selection.value.feeSats,
    feeRateSatVb, prices, nowMs: Date.now(),
  });
  if (!cap.ok) throw new Error(cap.reason);
  const balanceSats = agreed.filter((u) => u.confirmed && u.valueSats > BTC_MIN_INPUT_SATS).reduce((n, u) => n + u.valueSats, 0n);
  return {
    inputs: selection.value.inputs, feeSats: selection.value.feeSats,
    changeSats: selection.value.changeSats, feeRateSatVb,
    balanceSats, capSharePct: cap.value.capSharePct,
  };
}

export async function prepareBtcSend(intent: BtcSendIntent): Promise<PreparedBtcSend> {
  if (sendLockBlocks(readBtcLock()))
    throw new Error("A previous BTC send is still unconfirmed. Check activity before sending again. Nothing was sent.");
  const addresses = await getMultichainAddresses();
  if (addresses.kind !== "ok")
    throw new Error("Add companion other-chain addresses in Security first. Nothing was sent.");
  const from = addresses.addresses.btc;
  const change = addresses.addresses.btcChange;
  const state = await readBtcSendState(from, change, intent);
  const amt = formatBtc(intent.amountSats);
  const ledger = buildSendReviewLedger({
    youSend: `${amt} BTC`,
    youSendUsd: null,
    network: "Bitcoin",
    assetIdentity: "Native coin",
    to: intent.destination, intentDestination: intent.destination,
    recipientGets: `${amt} BTC`,
    feeEstimate: `${formatBtc(state.feeSats)} BTC miner fee (${state.feeRateSatVb} sat/vB)`,
    feeMaximum: `${formatBtc(state.feeSats)} BTC maximum`,
    betaCap: `0.002 BTC and 1 SOL of value per send (uses ${state.capSharePct.toFixed(1)}%)`,
    capSharePct: state.capSharePct,
    leftInWallet: `${formatBtc(state.balanceSats - intent.amountSats - state.feeSats)} BTC after the miner fee`,
    checkResult: "UTXOs and fee checked on two Bitcoin reads; change returns to this wallet",
    finality: "Sends on Bitcoin are final. No undo.",
    swipeLabel: `Swipe to send ${amt} BTC on Bitcoin`,
  });
  if (!ledger.ok) throw new Error(ledger.reason);
  return {
    intent, from, change, inputs: state.inputs, feeSats: state.feeSats,
    changeSats: state.changeSats, feeRateSatVb: state.feeRateSatVb,
    balanceSats: state.balanceSats, ledger: ledger.value,
    intentId: `btc:${from}:${intent.destination.toLowerCase()}:${intent.amountSats}:${intent.expiresAtMs}`,
  };
}

async function signBtcTransfer(args: Omit<BtcSendArgs, "prices" | "nowMs">): Promise<SignedBtcTransfer> {
  const prices = await fetchBtcPrices();
  const full: BtcSendArgs = { ...args, prices, nowMs: Date.now() };
  return tonSign((mk, sealed) => sealedSignBtcTransfer(mk, sealed, full),
    async (phrase) => signBtcTransferFromPhrase(phrase, full));
}

async function pollBtcOutcome(p: PreparedBtcSend, txid: string): Promise<{ txid: string; confirmed: boolean }> {
  for (let attempt = 0; attempt < 15; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    const read = async (source: "primary" | "secondary") => {
      try { return (await btcApi(source, "status", { txid })).confirmed === true; }
      catch { return false; }
    };
    const [a, b] = await Promise.all([read("primary"), read("secondary")]);
    if (a && b) {
      writeBtcLockFor(p.intentId, sendLockReduce(readBtcLock(), { type: "confirmed", intentId: p.intentId }));
      return { txid, confirmed: true };
    }
  }
  // Broadcast accepted, awaiting a Bitcoin block — not a failure. Lock
  // stays until two-source confirmation (auto-rechecked on panel open).
  return { txid, confirmed: false };
}

/**
 * Signs and broadcasts one reviewed BTC send. Re-reads chain state
 * (selection must match review exactly), arms the unknown-outcome
 * lock BEFORE signing, clears only on two-source confirmation.
 *
 * onSigned fires synchronously after signing and BEFORE broadcast,
 * mirroring signAndSendEth, so a payer receipt can capture the txid
 * while it still exists only on this device. It receives the txid
 * string only — never the signed bytes — so it cannot alter the
 * destination, amount, caps or fees the signer already bound. If
 * onSigned throws, nothing is broadcast: the armed lock clears and
 * the intent stays reusable, exactly like any pre-broadcast refusal.
 * onSent still fires only on broadcast acceptance / already-known,
 * and broadcast-accepted is never confirmed: the result's confirmed
 * flag is the two-source confirmation read, nothing less.
 */
export async function signAndSendBtc(
  p: PreparedBtcSend,
  onSent?: (txid: string) => void,
  onSigned?: (txid: string) => void,
): Promise<{ txid: string; confirmed: boolean }> {
  if (usedBtcIntents.has(p.intentId)) throw new Error("This send was already submitted. Nothing was sent again.");
  if (sendLockBlocks(readBtcLock())) throw new Error("A previous BTC send is still unconfirmed. Nothing was sent.");
  if (btcInFlight !== null) throw new Error("Another BTC send is in flight. Nothing was sent.");
  usedBtcIntents.add(p.intentId);
  btcInFlight = p.intentId;
  let broadcast = false;
  try {
    const addresses = await getMultichainAddresses();
    if (addresses.kind !== "ok" || addresses.addresses.btc !== p.from || addresses.addresses.btcChange !== p.change)
      throw new Error("This wallet isn't the Bitcoin sender. Nothing was sent.");
    const state = await readBtcSendState(p.from, p.change, p.intent);
    const sameInputs = state.inputs.length === p.inputs.length &&
      state.inputs.every((u, i) => u.txid === p.inputs[i]!.txid && u.vout === p.inputs[i]!.vout && u.valueSats === p.inputs[i]!.valueSats);
    if (!sameInputs || state.feeSats !== p.feeSats || state.changeSats !== p.changeSats || state.feeRateSatVb !== p.feeRateSatVb)
      throw new Error("Bitcoin fee or coins changed since review. Review again. Nothing was sent.");
    const armed = sendLockReduce(readBtcLock(), { type: "arm", intentId: p.intentId });
    if (armed.kind !== "armed" || armed.intentId !== p.intentId || !writeBtcLock(armed))
      throw new Error("Send lock couldn't be stored, so nothing was signed or sent.");
    const signed = await signBtcTransfer({
      destination: p.intent.destination,
      amountSats: p.intent.amountSats,
      inputs: p.inputs,
      feeSats: p.feeSats,
      changeSats: p.changeSats,
      feeRateSatVb: p.feeRateSatVb,
      expectedFrom: p.from,
      expectedChange: p.change,
      expiresAtMs: p.intent.expiresAtMs,
    });
    // Capture point: signed, not yet broadcast. A throw here aborts with
    // broadcast still false, so the catch below clears the armed lock.
    onSigned?.(signed.txid);
    touch();
    broadcast = true;
    try {
      const result = await btcApi("primary", "broadcast", { rawTx: signed.rawTx });
      if (result.txid !== signed.txid)
        throw new Error("Bitcoin broadcast answer didn't match the signed send. Check activity before sending again.");
    } catch (error) {
      const text = errText(error);
      if (/already|in block chain|txn-already/i.test(text)) {
        writeBtcLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash: signed.txid });
        onSent?.(signed.txid);
        return pollBtcOutcome(p, signed.txid);
      }
      writeBtcLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash: signed.txid });
      throw error;
    }
    writeBtcLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash: signed.txid });
    onSent?.(signed.txid);
    return pollBtcOutcome(p, signed.txid);
  } catch (error) {
    if (!broadcast) {
      writeBtcLockFor(p.intentId, { kind: "idle" });
      usedBtcIntents.delete(p.intentId);
    }
    throw error;
  } finally {
    btcInFlight = null;
  }
}

/* ---------------- BTC claim link funding (PR2, fee-free v1) ---------------- */

export type PreparedBtcClaimFund = {
  intent: BtcClaimFundIntent;
  from: string;
  change: string;
  inputs: BtcUtxo[];
  feeSats: bigint;
  changeSats: bigint;
  feeRateSatVb: number;
  balanceSats: bigint;
  plan: BtcClaimFundingPlan;
  intentId: string;
};

type BtcClaimFundState = {
  plan: BtcClaimFundingPlan; feeRateSatVb: number; balanceSats: bigint;
};

/** Two-source cross-checked funding read: UTXO intersection, higher fee rate. */
async function readBtcClaimFundState(from: string, change: string, intent: BtcClaimFundIntent): Promise<BtcClaimFundState> {
  const readUtxos = async (source: "primary" | "secondary"): Promise<BtcUtxo[]> => {
    const out: BtcUtxo[] = [];
    for (const [address, owner] of [[from, "external"], [change, "change"]] as const) {
      const r = await btcApi(source, "utxos", { address });
      const rows = r.utxos as Array<{ txid: string; vout: number; value: number; confirmed: boolean }> | undefined;
      if (!Array.isArray(rows)) throw new Error("Bitcoin balance couldn't be read. Nothing was sent.");
      out.push(...rows.map((u) => ({ txid: u.txid, vout: u.vout, valueSats: BigInt(u.value), confirmed: u.confirmed, owner })));
    }
    return out;
  };
  const [a, b, feeA, feeB] = await Promise.all([
    readUtxos("primary"), readUtxos("secondary"),
    btcApi("primary", "fees"), btcApi("secondary", "fees"),
  ]);
  const key = (u: BtcUtxo) => `${u.owner}:${u.txid}:${u.vout}:${u.valueSats}:${u.confirmed}`;
  const bKeys = new Set(b.map(key));
  const agreed = a.filter((u) => bKeys.has(key(u)));
  const rateA = feeA.feeRateSatVb, rateB = feeB.feeRateSatVb;
  if (typeof rateA !== "number" || typeof rateB !== "number" || !(rateA > 0) || !(rateB > 0))
    throw new Error("Bitcoin fee rate couldn't be read. Nothing was sent.");
  const feeRateSatVb = Math.max(rateA, rateB);
  const prices = await fetchBtcPrices();
  const planned = planBtcClaimFunding({
    intent, senderAddress: from, changeAddress: change,
    utxos: agreed, feeRateSatVb, prices, nowMs: Date.now(),
  });
  if (!planned.ok) throw new Error(planned.reason);
  const balanceSats = agreed.filter((u) => u.confirmed && u.valueSats > BTC_MIN_INPUT_SATS)
    .reduce((n, u) => n + u.valueSats, 0n);
  return { plan: planned.value, feeRateSatVb, balanceSats };
}

export async function prepareBtcClaimFund(intent: BtcClaimFundIntent): Promise<PreparedBtcClaimFund> {
  if (sendLockBlocks(readBtcLock()))
    throw new Error("A previous BTC send is still unconfirmed. Check activity before sending again. Nothing was sent.");
  const addresses = await getMultichainAddresses();
  if (addresses.kind !== "ok")
    throw new Error("Add companion other-chain addresses in Security first. Nothing was sent.");
  const from = addresses.addresses.btc;
  const change = addresses.addresses.btcChange;
  const state = await readBtcClaimFundState(from, change, intent);
  return {
    intent, from, change,
    inputs: state.plan.selection.inputs,
    feeSats: state.plan.selection.feeSats,
    changeSats: state.plan.selection.changeSats,
    feeRateSatVb: state.feeRateSatVb,
    balanceSats: state.balanceSats,
    plan: state.plan,
    intentId: `btc-claim:${from}:${intent.envelopeAddress.toLowerCase()}:${intent.amountSats}:${intent.reviewExpiresAtMs}`,
  };
}

async function signBtcClaimFunding(args: Omit<BtcClaimFundingArgs, "prices" | "nowMs">): Promise<SignedBtcClaimFunding> {
  const prices = await fetchBtcPrices();
  const full: BtcClaimFundingArgs = { ...args, prices, nowMs: Date.now() };
  return tonSign((mk, sealed) => sealedSignBtcClaimFunding(mk, sealed, full),
    async (phrase) => signBtcClaimFundingFromPhrase(phrase, full));
}

/**
 * Signs and broadcasts one reviewed BTC claim funding transaction.
 * Re-reads chain state (plan must match review exactly), arms the
 * BTC unknown-outcome lock BEFORE signing, hands the signed public
 * bytes to onSigned BEFORE broadcast (rebroadcast-identical
 * recovery, same txid, no double-fund), and reveals success on
 * broadcast acceptance — the receiver page stays "sealing" until
 * 1 confirmation. The lock clears only on two-source confirmation
 * (recheckBtcSendLock), exactly like a plain BTC send.
 */
export async function signAndSendBtcClaimFund(
  p: PreparedBtcClaimFund,
  onSigned?: (signed: { fundingRaw: string; fundingTxid: string }) => void,
): Promise<{ txid: string; confirmed: boolean }> {
  if (usedBtcIntents.has(p.intentId)) throw new Error("This link was already submitted. Nothing was sent again.");
  if (sendLockBlocks(readBtcLock())) throw new Error("A previous BTC send is still unconfirmed. Nothing was sent.");
  if (btcInFlight !== null) throw new Error("Another BTC send is in flight. Nothing was sent.");
  usedBtcIntents.add(p.intentId);
  btcInFlight = p.intentId;
  let broadcast = false;
  try {
    const addresses = await getMultichainAddresses();
    if (addresses.kind !== "ok" || addresses.addresses.btc !== p.from || addresses.addresses.btcChange !== p.change)
      throw new Error("This wallet isn't the Bitcoin sender. Nothing was sent.");
    const state = await readBtcClaimFundState(p.from, p.change, p.intent);
    const inputs = state.plan.selection.inputs;
    const sameInputs = inputs.length === p.inputs.length &&
      inputs.every((u, i) => u.txid === p.inputs[i]!.txid && u.vout === p.inputs[i]!.vout &&
        u.valueSats === p.inputs[i]!.valueSats && u.owner === p.inputs[i]!.owner);
    if (!sameInputs || state.plan.selection.feeSats !== p.feeSats ||
        state.plan.selection.changeSats !== p.changeSats || state.feeRateSatVb !== p.feeRateSatVb ||
        state.plan.reserveSats !== p.plan.reserveSats ||
        state.plan.envelopeValueSats !== p.plan.envelopeValueSats)
      throw new Error("Bitcoin fee or coins changed since review. Review again. Nothing was sent.");
    const armed = sendLockReduce(readBtcLock(), { type: "arm", intentId: p.intentId });
    if (armed.kind !== "armed" || armed.intentId !== p.intentId || !writeBtcLock(armed))
      throw new Error("Send lock couldn't be stored, so nothing was signed or sent.");
    const signed = await signBtcClaimFunding({
      intent: p.intent, inputs: p.inputs, feeSats: p.feeSats, changeSats: p.changeSats,
      feeRateSatVb: p.feeRateSatVb, expectedFrom: p.from, expectedChange: p.change,
    });
    touch();
    onSigned?.({ fundingRaw: signed.rawTx, fundingTxid: signed.txid });
    broadcast = true;
    try {
      const result = await btcApi("primary", "broadcast", { rawTx: signed.rawTx });
      if (result.txid !== signed.txid)
        throw new Error("Bitcoin broadcast answer didn't match the signed funding. Check the dispatch before trying again.");
    } catch (error) {
      const text = errText(error);
      writeBtcLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash: signed.txid });
      if (/already|in block chain|txn-already/i.test(text))
        return { txid: signed.txid, confirmed: false };
      throw error;
    }
    writeBtcLockFor(p.intentId, { kind: "unknown", intentId: p.intentId, hash: signed.txid });
    return { txid: signed.txid, confirmed: false };
  } catch (error) {
    if (!broadcast) {
      writeBtcLockFor(p.intentId, { kind: "idle" });
      usedBtcIntents.delete(p.intentId);
    }
    throw error;
  } finally {
    btcInFlight = null;
  }
}
