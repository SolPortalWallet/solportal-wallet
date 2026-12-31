// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Keypair } from "@solana/web3.js";
import { AlertTriangle, ArrowDownLeft, ArrowLeftRight, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, ExternalLink, Flame, Gem, KeyRound, Lock, RefreshCw, ScanFace, Send, ShieldCheck } from "lucide-react";
import {
  DEFAULT_FEE_LAMPORTS,
  IDLE_LOCK_MIN,
  MAINNET_DAPP_CAP_SOL,
  MAINNET_SEND_CAP_SOL,
  MAINNET_SWAP_CAP_SOL,
  MIN_PASSWORD,
  RENT_EXEMPT_MIN_LAMPORTS,
  REMOVE_CONFIRM_WORD,
  WrongPasswordError,
  buildPhraseQuiz,
  checkPassword,
  checkSend,
  formatSol,
  lamportsToInput,
  parseSolToLamports,
  overCap,
  remainingAfterSend,
  removeConfirmed,
  percentSendLamports,
  sendAllLamports,
  validateRecipient,
  type QuizQuestion,
  type StoredSecret,
} from "@/lib/vela/mainnet-core";
import { importAddress, newMnemonic, parseImportAs, type ImportMode } from "@/lib/vela/mainnet-vault";
import { faceIdErrText, faceIdSupport, type FaceIdSupport } from "@/lib/vela/mainnet-faceid";
import { MAX_MAINNET_WALLETS, type MainnetWallet } from "@/lib/vela/mainnet-wallets";
import {
  MAINNET_IMPORT_EVENT,
  PHRASE_WALLET_EVENT,
  TON_HOME_ADD_EVENT,
  clearHomeAfterSwitch,
  clearSwapAfterUnlock,
  hasSwapAfterUnlock,
  requestSwapAfterUnlock,
  takeFaceIdSetupRequest,
  takeMainnetImportRequest,
  takePhraseWalletRequest,
  takeTonHomeAddWalletRequest,
  takeUnlockLanding,
} from "@/lib/vela/mainnet-intent";
import {
  accountExists,
  addMainnetWallet,
  changeAppPassword,
  createFirstWallet,
  dismissFaceIdOffer,
  errText,
  faceIdOfferDismissed,
  getBalanceLamports,
  getSession,
  getTokenAccounts,
  hasAcked,
  lock,
  onSessionChange,
  prepareTransfer,
  readActiveWallet,
  readWallets,
  recentTxs,
  removeWalletFromDevice,
  rentMinLamports,
  securityState,
  setAcked,
  signAndSend,
  solscanAccount,
  solscanTx,
  switchWallet,
  turnOffFaceId,
  turnOnFaceId,
  unlockWithFaceIdNow,
  type SecurityState,
  type MainnetTx,
  type MainnetTokenAccount,
  type Prepared,
} from "@/lib/vela/mainnet";
import { PasswordField, PasswordUsername } from "@/components/vela/password-field";
import { formatAmt, formatUsd, shortAddr } from "@/lib/vela/format";
import { useTokenMeta } from "@/lib/vela/use-token-meta";
import { useVela } from "@/lib/vela/store";
import { writePreference } from "@/lib/vela/network";
import { PageBar } from "@/components/vela/more-ui";
import { MainnetSuccessSheet } from "@/components/vela/mainnet-success";
import { SolToGramPanel } from "@/components/vela/mainnet-sol-to-gram";
import { TON_NO_PHRASE_NOTE, telegramPrivateKeyWallet, useTelegramMode, useVisibility, walletActivationNavigation } from "@/lib/telegram/mode";
import { OutLink } from "@/components/vela/out-link";
import { ReceivePanel } from "@/components/vela/mainnet-receive";
import { mainnetWalletNotes, solanaReceiveChains } from "@/components/vela/mainnet-wallet-text";
import { xchainInitialDirection, type XchainDestination, type XchainDirection } from "@/lib/vela/xchain-targets";
import { useMarket } from "@/lib/vela/use-market";
import { runCritical } from "@/lib/vela/chunk-reload";
import { isSolanaAddress } from "@/lib/vela/address";
import { PRIVACY_URL, TERMS_URL } from "../../../extension/src/shared/networks.ts";
import { onAddressBookChange, readAddressBook, type SavedAddress } from "@/lib/vela/address-book";
import { DangerButton, engravedGoldButton, GhostButton, Overlay, PrimaryButton, SectionLabel, TokenMark } from "@/components/vela/ui";
import { CardNetworkBadge, Engraved, MainnetBadge, MainnetUnlock, PasswordUpgradeNotice, SecurityGradeBadge, SwipeToConfirm } from "@/components/vela/mainnet-ui";
import { TelegramFaceIdCard } from "@/components/vela/telegram-faceid";
import { useTelegramBiometric } from "@/lib/telegram/use-biometric";
import { BalanceCard } from "@/components/vela/balance-card";
import { balanceCardAmountClass } from "@/lib/vela/card-skins";
import { PasswordMeter } from "@/components/vela/password-meter";
import { ForgotPassword } from "@/components/vela/mainnet-recover";
import { WRONG_PASSWORD_ADD_TEXT, recoverDoneText } from "@/components/vela/mainnet-recover-text";
import { PhraseQuiz } from "@/components/vela/phrase-quiz";
import { WalletSwitcher } from "@/components/vela/mainnet-wallet-switcher";
import { markBackupPending } from "@/lib/vela/backup-pending";
import { SplSendPanel } from "@/components/vela/spl-send-panel";
import { CHANGE_PASSWORD_EVENT, takeChangePasswordRequest } from "@/lib/vela/password-upgrade";
import { shouldClearUnlockPassword } from "@/lib/vela/unlock-password";

const GOLD = "#e0b86a";
const TITLE = "Mainnet Wallet";

function Field({ label, premium = false, children }: { label: string; premium?: boolean; children: ReactNode }) {
  return (
    <label className={`${premium ? "mt-4" : "mt-3"} block`}>
      <span className={premium ? "mb-1.5 block text-[13px] font-semibold text-fg/90" : "mb-1 block text-xs font-medium text-muted"}>{label}</span>
      {children}
    </label>
  );
}

const inputCls = "h-12 w-full rounded-control border border-line bg-bg px-3 text-[16px] outline-none focus:border-[#e0b86a]/70";
/** Import-confirm fields only: inset dark metal, never a replacement for the native input. */
const importInputCls =
  "h-[52px] w-full rounded-[14px] border border-[#e0b86a]/30 bg-[linear-gradient(180deg,#100e0a_0%,#17130d_100%)] px-4 text-[16px] text-fg shadow-[inset_0_2px_5px_rgba(0,0,0,.55),inset_0_-1px_0_rgba(255,230,170,.08)] outline-none transition-[border-color,box-shadow] placeholder:text-muted/70 focus:border-[#e0b86a]/80 focus:shadow-[inset_0_2px_5px_rgba(0,0,0,.55),0_0_0_3px_rgba(224,184,106,.14)]";

/**
 * `onExit`: where Back goes from the first-run screens (warning, set up). Onboarding passes it so
 * Back returns to the Mainnet / Playground choice instead of More.
 * `tonFirst`: Telegram first run. TON-first warning and set up, recovery phrase only (TON is derived
 * from the phrase); adding another wallet later keeps every option.
 */
export default function MainnetPage({ onExit, tonFirst = false }: { onExit?: () => void; tonFirst?: boolean } = {}) {
  const [acked, setAckedState] = useState<boolean | null>(null);
  const [wallets, setWallets] = useState<MainnetWallet[]>([]);
  const [active, setActive] = useState<MainnetWallet | null>(null);
  const [keypair, setKeypair] = useState<Keypair | null>(null);
  const [adding, setAdding] = useState<AddStart | null>(null);
  /** TON Home's private-key state asked for Add, recovery phrase only. */
  const [addingPhrase, setAddingPhrase] = useState(false);
  /** The add flow was asked for from TON Home: saving or cancelling returns there. */
  const [addReturnHome, setAddReturnHome] = useState(false);
  const telegram = useTelegramMode();
  const [sec, setSec] = useState<SecurityState>({ keyring: false, faceId: false, tgFaceId: false, unlockedByPassword: false, appUnlocked: false, waiting: [] });

  useEffect(() => {
    setAckedState(hasAcked());
    const sync = () => {
      const kp = getSession();
      const act = readActiveWallet();
      setWallets(readWallets());
      setActive(act);
      setKeypair(kp);
      setSec(securityState());
      // Unlocked (Face ID or password): an explicit "take me to Swap" lands on Swap, a
      // web wallet switch lands on the normal Home card, and a deliberate Send/Receive or
      // cross-chain destination waiting on this page stays put. Read once (mainnet-intent).
      if (kp && act && kp.publicKey.toBase58() === act.address) {
        const state = useVela.getState();
        const landing = takeUnlockLanding(act.id, Boolean(state.mainnetAction || state.xchainTarget));
        if (landing?.kind === "swap") {
          writePreference("mainnet");
          state.openSwap(landing.prefill ?? undefined);
        } else if (landing?.kind === "buy") {
          // Asked for Buy while locked: unlock returns to Buy, not the wallet screen.
          useVela.setState({ tab: "more", more: "buy" });
        } else if (landing?.kind === "home") {
          useVela.setState({ tab: "home", more: "root" });
        }
      }
    };
    sync();
    // Opened from the sandbox "Have a real private key?" link: go straight to the encrypted import.
    const takeImport = () => {
      if (takeMainnetImportRequest()) setAdding("key");
    };
    takeImport();
    window.addEventListener(MAINNET_IMPORT_EVENT, takeImport);
    const takePhrase = () => {
      if (takePhraseWalletRequest()) {
        setAddReturnHome(true);
        setAddingPhrase(true);
      }
    };
    takePhrase();
    window.addEventListener(PHRASE_WALLET_EVENT, takePhrase);
    // TON Home's switcher sheet asked for Add: open the add flow itself, never the Solana
    // screen as a detour, and remember to return home either way.
    const takeTonHomeAdd = () => {
      if (takeTonHomeAddWalletRequest()) {
        setAddReturnHome(true);
        setAdding("choose");
      }
    };
    takeTonHomeAdd();
    window.addEventListener(TON_HOME_ADD_EVENT, takeTonHomeAdd);
    const off = onSessionChange(sync);
    return () => {
      off();
      window.removeEventListener(MAINNET_IMPORT_EVENT, takeImport);
      window.removeEventListener(PHRASE_WALLET_EVENT, takePhrase);
      window.removeEventListener(TON_HOME_ADD_EVENT, takeTonHomeAdd);
    };
  }, []);

  // Idle-lock activity is watched app-wide in mainnet.ts (watchIdle), not here: this page
  // unmounts on Home/Market/Swap/Explore, and taps there must reset the timer too.

  // A private-key wallet becoming active in Telegram lands on TON Home (TON unavailable),
  // never on this full Solana screen as if Home had flipped chains (mode.ts).
  const landAfterActivation = (kind: string) => {
    const nav = walletActivationNavigation(telegram, kind);
    if (nav) useVela.setState(nav);
  };
  const returnToTonHome = () => {
    setAddReturnHome(false);
    useVela.getState().cancelToHome();
  };

  // "key" only ever comes from the private-key import intent; a stale one is ignored in TON-first.
  const pendingStart = tonFirst && adding === "key" ? null : adding;

  if (acked === null) return <PageBar title={tonFirst ? "TON Wallet" : TITLE} />;
  if (!acked)
    return (
      <Warning
        tonFirst={tonFirst}
        onBack={onExit}
        onAccept={() => {
          setAcked();
          setAckedState(true);
        }}
      />
    );
  if (!active)
    return (
      <Setup
        key={`first-${pendingStart ?? "choose"}`}
        mode="first"
        tonFirst={tonFirst}
        start={pendingStart ?? "choose"}
        onExit={onExit}
        wallets={[]}
        passwordMode={sec.keyring && !sec.appUnlocked ? "existing" : sec.keyring ? "none" : "new"}
        faceId={sec.faceId}
        save={async (secret, _name, password) => {
          await createFirstWallet(secret, password);
          setAdding(null);
          landAfterActivation(secret.kind);
        }}
      />
    );
  if (addingPhrase)
    return (
      <Setup
        key="add-phrase-wallet"
        mode="add"
        start="choose"
        phraseOnly
        wallets={wallets}
        passwordMode={sec.appUnlocked ? "none" : "existing"}
        faceId={sec.faceId}
        onImportPrivateKey={
          tonFirst
            ? undefined
            : () => {
                // Leave the forced-phrase flow for the one existing private-key import.
                // addReturnHome stays as it was, so TON Home still gets the user back.
                setAddingPhrase(false);
                setAdding("key");
              }
        }
        onCancel={() => {
          setAddingPhrase(false);
          returnToTonHome();
        }}
        save={async (secret, name, password) => {
          await addMainnetWallet(name, secret, password || undefined);
          setAddingPhrase(false);
          // Asked for from TON Home: the new phrase wallet's TON address is shown there.
          useVela.setState({ tab: "home", more: "root" });
        }}
      />
    );
  if (pendingStart)
    return (
      <Setup
        key={`add-${pendingStart}`}
        mode="add"
        start={pendingStart}
        wallets={wallets}
        passwordMode={sec.appUnlocked ? "none" : "existing"}
        faceId={sec.faceId}
        onCancel={() => {
          setAdding(null);
          returnToTonHome();
        }}
        save={async (secret, name, password) => {
          await addMainnetWallet(name, secret, password || undefined);
          setAdding(null);
          // Asked for from TON Home: both kinds land there (TON, or TON unavailable).
          if (addReturnHome) returnToTonHome();
          else landAfterActivation(secret.kind);
        }}
      />
    );
  const onAdd = () => {
    setAddReturnHome(false);
    setAdding("choose");
  };
  const switcher = <WalletSwitcher wallets={wallets} active={active} sec={sec} onAdd={onAdd} />;
  if (!keypair || keypair.publicKey.toBase58() !== active.address) return <Unlock key={active.id} wallet={active} switcher={switcher} sec={sec} />;
  return (
    <WalletScreen
      key={active.id}
      wallet={active}
      keypair={keypair}
      onAdd={onAdd}
      onAddPhrase={() => {
        setAddReturnHome(false);
        setAddingPhrase(true);
      }}
      sec={sec}
      wallets={wallets}
    />
  );
}

/* ---------------- 1. warning ---------------- */

function Warning({ onAccept, onBack, tonFirst = false }: { onAccept: () => void; onBack?: () => void; tonFirst?: boolean }) {
  const [checked, setChecked] = useState(false);
  return (
    <div>
      <PageBar title={tonFirst ? "TON Wallet" : TITLE} onBack={onBack} />
      <div className="px-5 pt-5 pb-10">
        <div className="grid size-14 place-items-center rounded-full border border-[#e0b86a]/50 bg-[#e0b86a]/10">
          <AlertTriangle className="size-6 text-[#e0b86a]" aria-hidden />
        </div>
        <div className="mt-4">
          <MainnetBadge />
        </div>
        <h2 className="mt-3 text-2xl font-semibold text-balance">{tonFirst ? "Before you set up your TON wallet" : "Before you use Mainnet"}</h2>
        <ul className="mt-4 space-y-2.5 text-sm text-pretty">
          {tonFirst ? (
            <>
              <li>• This is a real TON wallet in Telegram. The same recovery phrase also gives you a Solana wallet, under Assets. Transactions are final once confirmed.</li>
              <li>• SolPortal is in beta and has not had an independent security audit. Start with small amounts.</li>
              <li>• Each Solana send is limited to {MAINNET_SEND_CAP_SOL} SOL and each swap to {MAINNET_SWAP_CAP_SOL} SOL during the beta.</li>
              <li>• Your key is encrypted with your password and stays on this device. SolPortal never sees it, so your recovery phrase is your only backup.</li>
              <li>• Send and receive GRAM (75 GRAM beta cap) and USDT (50 USDT beta cap), and see your balance and history here.</li>
            </>
          ) : (
            <>
              <li>• This wallet holds real SOL on Solana mainnet. Transactions are final once confirmed.</li>
              <li>• SolPortal is in beta. We suggest starting with small amounts.</li>
              <li>• Each send is limited to {MAINNET_SEND_CAP_SOL} SOL and each swap to {MAINNET_SWAP_CAP_SOL} SOL during the beta.</li>
              <li>• Your key is encrypted with your password and stays on this device. SolPortal never sees it, so your recovery phrase is your only backup.</li>
              <li>• Send, receive and swap on mainnet. Swap, Incinerator and the in-app browser use this wallet once it exists. Buy SOL with Coinbase from More › Earn & Buy.</li>
            </>
          )}
        </ul>
        {tonFirst ? null : (
          <div className="mt-4">
            <SecurityGradeBadge />
          </div>
        )}
        <label className="mt-6 flex items-start gap-3 rounded-control border border-line px-3 py-3 text-sm">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            className="mt-0.5 size-5 shrink-0 accent-[#e0b86a]"
          />
          <span>
            I agree to the{" "}
            <a href={TERMS_URL} target="_blank" rel="noreferrer" className="font-semibold text-[#e0b86a] underline">Terms of Service</a>{" "}
            and{" "}
            <a href={PRIVACY_URL} target="_blank" rel="noreferrer" className="font-semibold text-[#e0b86a] underline">Privacy Policy</a>. I
            am 18 or older (SolPortal is 18+ only, with no parent-or-guardian exception), and I understand that I'm responsible for my recovery phrase and that transactions are final.
          </span>
        </label>
        <div className="mt-5">
          <PrimaryButton disabled={!checked} onClick={onAccept}>
            Agree and continue
          </PrimaryButton>
        </div>
      </div>
    </div>
  );
}

/* ---------------- 2. create / import ---------------- */

type SetupStep =
  | { kind: "choose" }
  | { kind: "askBackup"; phrase: string }
  | { kind: "phrase"; phrase: string }
  | { kind: "quiz"; phrase: string; quiz: QuizQuestion[] }
  | { kind: "password"; phrase: string }
  | { kind: "import" }
  | { kind: "confirmImport"; secret: StoredSecret; address: string };

const COPY_WARNING = "Anyone who sees these words can take your funds. Don't paste them into chats, notes that sync, or screenshots. Paste them only into a password manager.";

/** Copy the phrase, but only after an inline warning. */
function CopyPhrase({ phrase }: { phrase: string }) {
  const [state, setState] = useState<"idle" | "warn" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state !== "copied") return;
    const t = setTimeout(() => setState("idle"), 4000);
    return () => clearTimeout(t);
  }, [state]);

  function doCopy() {
    if (!navigator.clipboard?.writeText) return setState("failed");
    navigator.clipboard.writeText(phrase).then(
      () => setState("copied"),
      () => setState("failed"),
    );
  }

  if (state === "warn") {
    return (
      <div role="alert" className="mt-3 rounded-card border border-[#e0b86a]/60 bg-[#e0b86a]/10 p-3">
        <p className="flex items-start gap-2 text-sm text-pretty">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[#e0b86a]" aria-hidden />
          <span>{COPY_WARNING}</span>
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <GhostButton className="h-10 text-sm" onClick={() => setState("idle")}>
            Cancel
          </GhostButton>
          <PrimaryButton className="h-10 text-sm" onClick={doCopy}>
            Copy anyway
          </PrimaryButton>
        </div>
      </div>
    );
  }
  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => setState("warn")}
        className="flex items-center gap-1.5 rounded-control border border-[#e0b86a]/40 px-3 py-2 text-xs font-medium text-[#e0b86a] active:bg-[#e0b86a]/10"
      >
        {state === "copied" ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
        {state === "copied" ? "Copied" : "Copy phrase"}
      </button>
      {state === "copied" ? <p className="mt-1.5 text-xs text-muted" aria-live="polite">Copied. Paste it into your password manager, then copy something else to clear the clipboard.</p> : null}
      {state === "failed" ? <p className="mt-1.5 text-xs text-danger" aria-live="polite">Couldn't copy. Write the words down instead.</p> : null}
    </div>
  );
}

type AddStart = "choose" | "phrase" | "key";

function Setup({
  mode,
  start,
  wallets,
  passwordMode,
  save,
  onCancel,
  onExit,
  onImportPrivateKey,
  faceId = false,
  tonFirst = false,
  phraseOnly = false,
}: {
  /** Face ID is on: a locked SolPortal can be unlocked here instead of typing the password. */
  faceId?: boolean;
  /** Telegram first run only: recovery phrase only, since TON is derived from the phrase. */
  tonFirst?: boolean;
  /** Add from TON Home's private-key state: recovery phrase only, same forcing as the TON first run. */
  phraseOnly?: boolean;
  mode: "first" | "add";
  start: AddStart;
  wallets: MainnetWallet[];
  /** new: choose the SolPortal password (first wallet). existing: SolPortal is locked, enter it. none: unlocked, no password. */
  passwordMode: "new" | "existing" | "none";
  /** Seals the secret under the SolPortal password and stores it. Throws (wrong password, duplicate, limit, private mode) to show the error here. */
  save: (secret: StoredSecret, name: string, password: string) => Promise<void>;
  onCancel?: () => void;
  /** First run only: Back from the page bar (onboarding returns to its choice screen). */
  onExit?: () => void;
  /** Phrase-only add only: leave this forced-phrase flow for the existing private-key import. */
  onImportPrivateKey?: () => void;
}) {
  const adding = mode === "add";
  const tonFirstRun = (tonFirst && !adding) || phraseOnly;
  const [step, setStep] = useState<SetupStep>(start === "choose" || (tonFirstRun && start === "key") ? { kind: "choose" } : { kind: "import" });
  const [pickedImportMode, setImportMode] = useState<ImportMode>(start === "key" ? "key" : "phrase");
  // Forced, not just hidden: a stale private-key choice can never be what the first run imports.
  const importMode: ImportMode = tonFirstRun ? "phrase" : pickedImportMode;
  const [saved, setSaved] = useState(false);
  /** "Skip for now" on the backup step: Home shows "Back up now" until the phrase check passes. */
  const [skipBackup, setSkipBackup] = useState(false);
  const [secretInput, setSecretInput] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Add mainnet wallet: "Forgot password?" under the SolPortal password field opens the reset flow in place. */
  const [recovering, setRecovering] = useState(false);
  /** The reset flow's done message, shown under the password field when it returns here. */
  const [recoverNote, setRecoverNote] = useState<string | null>(null);
  /** A reset is running in ForgotPassword: Back is held so its result (or error) isn't lost to an unmount. */
  const [recoverBusy, setRecoverBusy] = useState(false);

  // TON-first can turn on after mount: anything typed for a private-key import goes, and a private
  // key already checked is dropped back to the choice screen instead of being saved.
  useEffect(() => {
    if (tonFirstRun) setSecretInput("");
  }, [tonFirstRun]);
  useEffect(() => {
    if (tonFirstRun && step.kind === "confirmImport" && step.secret.kind !== "mnemonic") {
      setSecretInput("");
      setError(null);
      setStep({ kind: "choose" });
    }
  }, [tonFirstRun, step]);

  function reset() {
    setSecretInput("");
    setPassword("");
    setConfirm("");
    setError(null);
    setRecoverNote(null);
  }
  function backToChoose() {
    reset();
    setStep({ kind: "choose" });
  }

  function checkImport() {
    setError(null);
    try {
      const secret = parseImportAs(secretInput, importMode);
      const address = importAddress(secret);
      setSecretInput("");
      setStep({ kind: "confirmImport", secret, address });
    } catch (e) {
      const message = e instanceof Error ? e.message : "That couldn't be read.";
      // This forced-phrase screen has no Private key tab; point at its clear entry instead.
      setError(
        adding && phraseOnly && onImportPrivateKey && message === "That looks like a private key. Use the Private key tab."
          ? "That looks like a private key. Use Import private key below."
          : message,
      );
    }
  }

  async function finish(secret: StoredSecret) {
    if (tonFirstRun && secret.kind !== "mnemonic") return;
    setError(null);
    if (passwordMode === "new") {
      const pwError = checkPassword(password, confirm);
      if (pwError) return setError(pwError);
    } else if (passwordMode === "existing" && !password) return setError("Enter your SolPortal password.");
    setBusy(true);
    try {
      await save(secret, name, passwordMode === "none" ? "" : password);
      if (skipBackup && secret.kind === "mnemonic") {
        try {
          markBackupPending(importAddress(secret));
        } catch {
          // The banner is a reminder only; the wallet is already saved.
        }
      }
      reset();
    } catch (e) {
      // Locked add-wallet: a wrong or paused existing password is never left typed for
      // one-character guessing. A brand-new password being chosen is not a verdict.
      if (passwordMode === "existing" && shouldClearUnlockPassword(e)) setPassword("");
      setError(e instanceof WrongPasswordError ? (adding ? WRONG_PASSWORD_ADD_TEXT : "Wrong SolPortal password.") : e instanceof Error ? e.message : "Couldn't save the wallet.");
    } finally {
      setBusy(false);
    }
  }

  /** Face ID instead of the password: the prompt must open inside the tap, then the wallet saves with no password. */
  function finishWithFaceId(secret: StoredSecret) {
    if (busy || (tonFirstRun && secret.kind !== "mnemonic")) return;
    setError(null);
    const call = unlockWithFaceIdNow(); // navigator.credentials.get() runs here, within the tap
    setBusy(true);
    void call
      .then(async () => {
        await save(secret, name, "");
        reset();
      })
      .catch((e: unknown) => setError(faceIdErrText(e)))
      .finally(() => setBusy(false));
  }
  const pendingSecret: StoredSecret | null =
    step.kind === "password" ? { kind: "mnemonic", phrase: step.phrase } : step.kind === "confirmImport" ? step.secret : null;

  const nameFieldFor = (premium = false) =>
    adding ? (
      <Field label="Nickname" premium={premium}>
        <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="e.g. Savings" className={premium ? importInputCls : inputCls} />
      </Field>
    ) : null;

  // `premium` is presentation only for the import-confirm step: same fields,
  // handlers, password rules and notes as the create-wallet step.
  const passwordFieldsFor = (premium = false) =>
    passwordMode === "new" ? (
      <>
        <PasswordUsername />
        <Field label={`SolPortal password (at least ${MIN_PASSWORD} characters)`} premium={premium}>
          <PasswordField name="new-password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className={premium ? importInputCls : inputCls} />
        </Field>
        <PasswordMeter password={password} variant={premium ? "engraved" : "default"} />
        <Field label="Confirm password" premium={premium}>
          <PasswordField name="confirm-password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={premium ? importInputCls : inputCls} />
        </Field>
        {premium ? (
          <div className="mt-4 flex items-start gap-3 rounded-[14px] border border-[#e0b86a]/18 bg-[#e0b86a]/[0.045] px-3.5 py-3 shadow-[inset_0_1px_0_rgba(255,230,170,.06)]">
            <Lock className="mt-0.5 size-4 shrink-0 text-[#e0b86a]" aria-hidden />
            <div className="text-xs leading-5 text-pretty text-muted">
              <p>
                <span className="font-semibold text-fg/90">One password</span> unlocks all your mainnet wallets on this device, and you can turn on Face ID after.
              </p>
              <p className="mt-1">If you forget it, you can reset it with your recovery phrase{tonFirstRun ? "" : " or private key"} from the unlock screen.</p>
            </div>
          </div>
        ) : (
          <p className="mt-2 text-xs text-pretty text-muted">
            One password unlocks all your mainnet wallets on this device, and you can turn on Face ID after. If you forget it, you can reset it with your recovery phrase{tonFirstRun ? "" : " or private key"} from the unlock screen.
          </p>
        )}
      </>
    ) : passwordMode === "existing" ? (
      <>
        <PasswordUsername />
        <Field label="SolPortal password" premium={premium}>
          <PasswordField name="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={premium ? importInputCls : inputCls} />
        </Field>
        <p className={premium ? "mt-2 text-xs leading-5 text-muted" : "mt-2 text-xs text-muted"}>The password you already use to unlock SolPortal. Not a new one.</p>
        {adding ? (
          <button
            type="button"
            data-testid="forgot-password-add"
            onClick={() => {
              setPassword("");
              setError(null);
              setRecoverNote(null);
              setRecovering(true);
            }}
            disabled={busy}
            className="mt-2 w-full text-center text-xs text-[#e0b86a] underline underline-offset-2 disabled:opacity-40"
          >
            Forgot password?
          </button>
        ) : null}
        {faceId && pendingSecret ? (
          <GhostButton className="mt-3 border-[#e0b86a]/50" disabled={busy} onClick={() => finishWithFaceId(pendingSecret)}>
            <ScanFace className="mr-1.5 size-5 text-[#e0b86a]" aria-hidden /> Use Face ID instead
          </GhostButton>
        ) : null}
      </>
    ) : (
      <p
        className={
          premium
            ? "mt-4 flex items-start gap-3 rounded-[14px] border border-[#e0b86a]/18 bg-[#e0b86a]/[0.045] px-3.5 py-3 text-xs leading-5 text-pretty text-muted shadow-[inset_0_1px_0_rgba(255,230,170,.06)]"
            : "mt-3 flex items-start gap-2 text-xs text-pretty text-muted"
        }
      >
        <ShieldCheck className={`mt-0.5 shrink-0 text-[#e0b86a] ${premium ? "size-4" : "size-3.5"}`} aria-hidden />
        <span>No new password: it's encrypted under your SolPortal password and unlocks with your other wallets.</span>
      </p>
    );

  // After a reset SolPortal is unlocked, so the parent may switch to passwordMode "none" (no field).
  // The note names the button on this step, and drops the instruction when the import is already on this device.
  const recoverDone = (buttonLabel: string, duplicate = false) =>
    recoverNote ? (
      <p data-testid="forgot-password-add-done" className="mt-2 text-xs text-pretty text-[#7cc49a]" aria-live="polite">
        {recoverDoneText(recoverNote, { passwordMode, buttonLabel, duplicate })}
      </p>
    ) : null;

  const cancelOut = adding && onCancel ? onCancel : null;

  // The phrase-wallet add stays forced to phrases, but private-key import is no longer
  // hidden behind Switch wallet → Add wallet: this clear entry leaves for that existing
  // flow. Anything typed here is dropped first, never carried across. Adding only, so
  // the Telegram first run is unchanged.
  const privateKeyEntry =
    adding && phraseOnly && onImportPrivateKey ? (
      <div>
        <GhostButton
          data-testid="phrase-only-import-private-key"
          onClick={() => {
            reset();
            onImportPrivateKey();
          }}
          className="border-[#e0b86a]/40"
        >
          <KeyRound className="mr-1.5 size-4 text-[#e0b86a]" aria-hidden /> Import private key
        </GhostButton>
        <p className="mt-1.5 text-xs text-pretty text-muted">A private-key wallet is Solana only. It has no TON address.</p>
      </div>
    ) : null;

  if (adding && recovering) {
    // The wallet being added stays in `step` (held in memory as before) while this is open; the reset
    // flow keeps its own phrase/key in a ref and drops it on done, Cancel and unmount.
    return (
      <div>
        <PageBar
          title="Add mainnet wallet"
          backDisabled={recoverBusy}
          onBack={() => {
            if (!recoverBusy) setRecovering(false);
          }}
        />
        <div className="px-5 pt-5 pb-10">
          <Engraved>
            <MainnetBadge />
            <ForgotPassword
              context="add"
              onBusyChange={setRecoverBusy}
              onCancel={() => setRecovering(false)}
              onDone={(message) => {
                setRecovering(false);
                setPassword("");
                setConfirm("");
                setError(null);
                setRecoverNote(message);
              }}
            />
          </Engraved>
        </div>
      </div>
    );
  }

  return (
    <div>
      <PageBar
        title={adding ? "Add mainnet wallet" : tonFirstRun ? "TON Wallet" : TITLE}
        onBack={
          cancelOut
            ? () => {
                reset();
                cancelOut();
              }
            : onExit
        }
      />
      <div className="px-5 pt-5 pb-10">
        <MainnetBadge />
        {step.kind === "choose" ? (
          <>
            <h2 className="mt-3 text-2xl font-semibold text-balance">{adding ? "Add another mainnet wallet" : tonFirstRun ? "Set up your TON wallet" : "Set up your mainnet wallet"}</h2>
            <p className="mt-2 text-sm text-pretty text-muted">
              {adding && phraseOnly
                ? `Create a new wallet with a 12-word recovery phrase, or import a recovery phrase you already have. The same phrase gives you your TON wallet on Home and a Solana wallet under Assets. Up to ${MAX_MAINNET_WALLETS} wallets.`
                : adding
                ? `Create a new wallet, or import one you already have with its recovery phrase or private key. It's encrypted on this device under your SolPortal password. Up to ${MAX_MAINNET_WALLETS} wallets.`
                : tonFirstRun
                  ? "Create a new wallet with a 12-word recovery phrase, or import a recovery phrase you already have. The same phrase gives you your TON wallet here and a Solana wallet under Assets."
                  : "Create a new wallet with a 12-word recovery phrase, or import one you already have."}
            </p>
            <div className="mt-6 space-y-3">
              <PrimaryButton
                onClick={() => {
                  setSaved(false);
                  setSkipBackup(false);
                  setStep({ kind: "askBackup", phrase: newMnemonic() });
                }}
              >
                Create new wallet
              </PrimaryButton>
              <GhostButton
                onClick={() => {
                  setImportMode("phrase");
                  setStep({ kind: "import" });
                }}
              >
                Import recovery phrase
              </GhostButton>
              {tonFirstRun ? null : (
                <GhostButton
                  onClick={() => {
                    setImportMode("key");
                    setStep({ kind: "import" });
                  }}
                  className="border-[#e0b86a]/40"
                >
                  <KeyRound className="mr-1.5 size-4 text-[#e0b86a]" aria-hidden /> Import private key
                </GhostButton>
              )}
              {privateKeyEntry}
              {cancelOut ? <GhostButton onClick={cancelOut}>Cancel</GhostButton> : null}
            </div>
          </>
        ) : null}

        {step.kind === "askBackup" ? (
          <div data-testid="ask-backup">
            <h2 className="mt-3 text-2xl font-semibold text-balance">Back up your wallet now?</h2>
            <p className="mt-2 text-sm text-pretty text-muted">
              Your 12-word recovery phrase is the only way to get this wallet back if you lose this phone. Writing it down takes about a minute.
            </p>
            <div className="mt-6 space-y-3">
              <PrimaryButton
                onClick={() => {
                  setSkipBackup(false);
                  setStep({ kind: "phrase", phrase: step.phrase });
                }}
              >
                Back up now
              </PrimaryButton>
              <GhostButton
                onClick={() => {
                  setSkipBackup(true);
                  setStep({ kind: "password", phrase: step.phrase });
                }}
              >
                Skip for now
              </GhostButton>
            </div>
            <p className="mt-4 flex items-start gap-2 text-xs text-pretty text-[#e0b86a]">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>If you skip, a Back up now banner stays on your Home until you do it. Don&apos;t add money you can&apos;t lose until it&apos;s backed up.</span>
            </p>
          </div>
        ) : null}

        {step.kind === "phrase" ? (
          <>
            <h2 className="mt-3 text-2xl font-semibold">Write down your recovery phrase</h2>
            <p className="mt-2 text-sm text-pretty text-muted">
              These 12 words are the only way to restore this wallet. Write them on paper in order. Never share them or type them into a website. You can show them again later with your SolPortal password.
            </p>
            <ol className="mt-4 grid grid-cols-3 gap-2 rounded-card border border-[#e0b86a]/30 bg-surface p-3">
              {step.phrase.split(" ").map((word, i) => (
                <li key={i} className="flex items-baseline gap-1.5 rounded-control bg-bg px-2 py-2 text-sm">
                  <span className="w-4 text-right font-mono text-[10px] text-muted">{i + 1}</span>
                  <span className="font-mono">{word}</span>
                </li>
              ))}
            </ol>
            <CopyPhrase phrase={step.phrase} />
            <label className="mt-4 flex items-start gap-3 text-sm">
              <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[#e0b86a]" />
              <span>I saved my recovery phrase somewhere safe.</span>
            </label>
            <div className="mt-5 grid grid-cols-2 gap-2">
              <GhostButton onClick={cancelOut ?? backToChoose}>Cancel</GhostButton>
              <PrimaryButton disabled={!saved} onClick={() => setStep({ kind: "quiz", phrase: step.phrase, quiz: buildPhraseQuiz(step.phrase) })}>
                I saved it
              </PrimaryButton>
            </div>
          </>
        ) : null}

        {step.kind === "quiz" ? (
          <PhraseQuiz
            key={step.quiz.map((q) => `${q.position}:${q.options.join(",")}`).join("|")}
            quiz={step.quiz}
            onBack={() => setStep({ kind: "phrase", phrase: step.phrase })}
            onPassed={() => setStep({ kind: "password", phrase: step.phrase })}
          />
        ) : null}

        {step.kind === "password" ? (
          <>
            <h2 className="mt-3 text-2xl font-semibold">{adding ? "Nickname your wallet" : passwordMode === "new" ? "Choose your SolPortal password" : "Save your wallet"}</h2>
            {nameFieldFor()}
            {passwordFieldsFor()}
            {recoverDone("Create wallet")}
            {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
            <div className="mt-5 grid grid-cols-2 gap-2">
              <GhostButton disabled={busy} onClick={backToChoose}>
                Cancel
              </GhostButton>
              <PrimaryButton disabled={busy} onClick={() => void finish({ kind: "mnemonic", phrase: step.phrase })}>
                {busy ? "Encrypting…" : "Create wallet"}
              </PrimaryButton>
            </div>
          </>
        ) : null}

        {step.kind === "import" ? (
          <>
            <h2 className="mt-3 text-2xl font-semibold">{tonFirstRun ? "Import a recovery phrase" : "Import a wallet"}</h2>
            {tonFirstRun ? null : (
            <div role="tablist" aria-label="Import with" className="mt-4 grid grid-cols-2 rounded-control border border-line bg-surface p-1 text-sm font-semibold">
              {(
                [
                  ["phrase", "Recovery phrase"],
                  ["key", "Private key"],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={importMode === m}
                  onClick={() => {
                    setImportMode(m);
                    setSecretInput("");
                    setError(null);
                  }}
                  className={`h-10 rounded-[10px] ${importMode === m ? "bg-[#e0b86a] text-[#15130f]" : "text-muted"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            )}
            {importMode === "key" ? (
              <>
                <Field label="Private key (base58)">
                  <textarea
                    value={secretInput}
                    onChange={(e) => {
                      setSecretInput(e.target.value);
                      setError(null);
                    }}
                    rows={3}
                    placeholder="Paste the private key, one long string of letters and numbers"
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full rounded-control border border-line bg-bg px-3 py-2 font-mono text-[16px] break-all outline-none focus:border-[#e0b86a]/70"
                  />
                </Field>
                <p className="mt-1 text-xs text-pretty text-muted">From Phantom: Settings → your account → Show Private Key. Solflare and Backpack export the same base58 format.</p>
              </>
            ) : (
              <>
                <Field label="Recovery phrase (12 or 24 words)">
                  <textarea
                    value={secretInput}
                    onChange={(e) => {
                      setSecretInput(e.target.value);
                      setError(null);
                    }}
                    rows={3}
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full rounded-control border border-line bg-bg px-3 py-2 font-mono text-[16px] outline-none focus:border-[#e0b86a]/70"
                  />
                </Field>
                <p className="mt-1 text-xs text-muted">Phrases use the standard Solana path (m/44'/501'/0'/0'), the same as Phantom and Solflare.</p>
                {tonFirstRun ? (
                  <p className="mt-2 text-xs text-pretty text-muted">
                    Your TON address is SolPortal&apos;s own (wallet v4R2), made from this phrase on this device. Tonkeeper or Telegram Wallet may show a different TON address for the same phrase, so receive GRAM here using the address SolPortal shows on Home.
                  </p>
                ) : null}
              </>
            )}
            <p className="mt-3 flex items-start gap-2 text-xs text-pretty text-muted">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-[#e0b86a]" aria-hidden />
              <span>Encrypted on this device under your SolPortal password. It never leaves this device and isn't sent anywhere.</span>
            </p>
            {error ? <p className="mt-3 text-sm text-danger" role="alert">{error}</p> : null}
            <div className="mt-5 grid grid-cols-2 gap-2">
              <GhostButton onClick={cancelOut ?? backToChoose}>Cancel</GhostButton>
              <PrimaryButton disabled={!secretInput.trim()} onClick={checkImport}>
                Continue
              </PrimaryButton>
            </div>
            {privateKeyEntry ? <div className="mt-3">{privateKeyEntry}</div> : null}
          </>
        ) : null}

        {step.kind === "confirmImport" ? (
          <>
            <h2 className="mt-4 text-[28px] leading-tight font-bold tracking-tight">Is this your wallet?</h2>
            <p className="mt-2 text-sm leading-6 text-pretty text-muted">
              {tonFirstRun
                ? "This recovery phrase controls the Solana address below. Check it matches the wallet you expect before saving. Your TON address will be shown on Home."
                : `This ${step.secret.kind === "mnemonic" ? "recovery phrase" : "private key"} controls the address below. Check it matches the wallet you expect before saving.`}
            </p>
            <div className="relative mt-5 overflow-hidden rounded-[20px] border border-[#e0b86a]/38 bg-[linear-gradient(145deg,#231c11_0%,#13100b_52%,#29200f_100%)] p-5 shadow-[inset_0_1px_0_rgba(255,230,170,.16),inset_0_0_0_1px_rgba(0,0,0,.35),0_14px_32px_rgba(0,0,0,.3)]">
              <span
                aria-hidden
                className="pointer-events-none absolute -top-20 -right-14 size-52 rounded-full bg-[radial-gradient(circle,rgba(224,184,106,.2)_0%,transparent_70%)]"
              />
              <span aria-hidden className="pointer-events-none absolute inset-x-5 top-0 h-px bg-[linear-gradient(90deg,transparent,rgba(255,230,170,.65),transparent)]" />
              <div className="relative">
                <div className="flex items-start justify-between gap-4">
                  <p className="pt-1 font-mono text-[10px] font-medium tracking-[0.22em] text-[#e0b86a] uppercase">{tonFirstRun ? "Solana address" : "Address"}</p>
                  <span
                    aria-hidden
                    className="grid size-10 shrink-0 place-items-center rounded-full border border-[#e0b86a]/40 bg-[linear-gradient(180deg,#2b2213,#17120b)] text-[#e0b86a] shadow-[inset_0_1px_0_rgba(255,230,170,.18),inset_0_-2px_4px_rgba(0,0,0,.35)]"
                  >
                    <KeyRound className="size-[18px]" />
                  </span>
                </div>
                <p className="mt-1 text-[27px] leading-none font-bold tracking-tight">{shortAddr(step.address)}</p>
                <p data-testid="import-address" className="mt-4 border-t border-[#e0b86a]/16 pt-3.5 font-mono text-[11.5px] leading-[1.7] break-all text-fg/82">
                  {step.address}
                </p>
              </div>
            </div>
            {wallets.some((w) => w.address === step.address) ? (
              <p className="mt-3 rounded-[14px] border border-danger/40 bg-danger/10 px-3.5 py-3 text-sm leading-5 text-danger" role="alert">
                This wallet is already on this device as "{wallets.find((w) => w.address === step.address)?.name}".
              </p>
            ) : null}
            {nameFieldFor(true)}
            {passwordFieldsFor(true)}
            {recoverDone("Save wallet", wallets.some((w) => w.address === step.address))}
            {error ? (
              <p className="mt-3 rounded-[14px] border border-danger/40 bg-danger/10 px-3.5 py-3 text-sm leading-5 text-danger" role="alert">
                {error}
              </p>
            ) : null}
            <div className="mt-6 grid grid-cols-2 gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  reset();
                  setStep({ kind: "import" });
                }}
                className="flex h-[52px] w-full items-center justify-center rounded-control border border-[#e0b86a]/35 bg-[linear-gradient(180deg,#221c13_0%,#15110c_100%)] px-4 text-base font-semibold text-fg shadow-[inset_0_1px_0_rgba(255,230,170,.13),inset_0_-2px_0_rgba(0,0,0,.4),0_2px_5px_rgba(0,0,0,.35)] transition-[filter,transform] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f1d08e] active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40"
              >
                Back
              </button>
              <button
                type="button"
                disabled={busy || wallets.some((w) => w.address === step.address)}
                onClick={() => void finish(step.secret)}
                className={`flex h-[52px] w-full items-center justify-center rounded-control px-4 text-base ${engravedGoldButton}`}
              >
                {busy ? "Encrypting…" : "Save wallet"}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

/* ---------------- unlock / remove ---------------- */

function Unlock({ wallet, switcher, sec }: { wallet: MainnetWallet; switcher: ReactNode; sec: SecurityState }) {
  // "Take me to Swap": remembered while locked, read once by MainnetPage the moment it unlocks.
  const [toSwap, setToSwap] = useState(() => hasSwapAfterUnlock());
  const show = useVisibility();
  // Leaving the lock screen without unlocking drops the request (unlocking consumes it first).
  useEffect(
    () => () => {
      clearSwapAfterUnlock();
      // Buy return is NOT cleared here: it was requested before this screen mounted and
      // this screen remounts while the wallet loads — clearing on unmount ate the request
      // before unlock (fixture-proved). Its TTL in mainnet-intent bounds it instead.
      // Leaving this wallet's lock screen without unlocking drops its switch-to-Home
      // request; a switch remounts this screen, and the new wallet's request survives.
      clearHomeAfterSwitch(wallet.id);
    },
    [wallet.id],
  );
  function toggleSwap() {
    if (toSwap) clearSwapAfterUnlock();
    else requestSwapAfterUnlock();
    setToSwap(!toSwap);
  }
  return (
    <div>
      <PageBar title={TITLE} />
      <div className="px-5 pt-4 pb-10">
        {switcher}
        <MainnetUnlock variant="page" purpose="use it" />
        {show.solanaSwap ? (
        <button
          type="button"
          onClick={toggleSwap}
          aria-pressed={toSwap}
          data-testid="unlock-to-swap"
          className={`mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-control border px-4 text-sm font-medium ${
            toSwap ? "border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "border-line text-fg"
          }`}
        >
          <ArrowLeftRight className="size-4" aria-hidden /> {toSwap ? "Opens Swap after unlock" : "Go to Swap after unlock"}
        </button>
        ) : null}
        <p className="mt-4 text-xs text-pretty text-muted">SolPortal locks after {IDLE_LOCK_MIN} minutes without use, when you tap the lock, and every time the app reloads.</p>
        <RemoveWallet
          wallet={wallet}
          hint={
            sec.keyring
              ? "Forgot your password? Use Forgot password above with your recovery phrase or private key. An old per-wallet password no longer unlocks a wallet that moved under your SolPortal password."
              : "Forgot the password? Remove this wallet here, then import its recovery phrase or private key again."
          }
        />
      </div>
    </div>
  );
}

function RemoveWallet({ wallet, hint }: { wallet: MainnetWallet; hint?: string }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  if (!open)
    return (
      <div className="mt-10 text-center">
        {hint ? <p className="mb-2 text-xs text-muted">{hint}</p> : null}
        <button type="button" onClick={() => setOpen(true)} className="text-xs text-danger">
          Remove "{wallet.name}" from this device
        </button>
      </div>
    );
  return (
    <div className="mt-8 rounded-card border border-danger/60 p-4">
      <p className="text-sm font-semibold text-danger">Remove "{wallet.name}" from this device</p>
      <p className="mt-1 text-xs text-pretty text-muted">
        This deletes the encrypted key for {shortAddr(wallet.address)} from this device. Your other mainnet wallets stay. Any SOL stays on the blockchain, but you can only get it back with this wallet's recovery phrase or private key. Type {REMOVE_CONFIRM_WORD} to confirm.
      </p>
      <input value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" placeholder={REMOVE_CONFIRM_WORD} className={`${inputCls} mt-3 font-mono`} />
      <div className="mt-3 grid grid-cols-2 gap-2">
        <GhostButton
          onClick={() => {
            setOpen(false);
            setTyped("");
          }}
        >
          Keep it
        </GhostButton>
        <DangerButton disabled={!removeConfirmed(typed)} onClick={() => removeWalletFromDevice(wallet.id)}>
          Remove
        </DangerButton>
      </div>
    </div>
  );
}

/* ---------------- 3. wallet ---------------- */

function RoundAction({
  icon: Icon,
  label,
  active,
  onClick,
  ariaLabel,
}: {
  icon: typeof Send;
  label: string;
  active?: boolean;
  onClick: () => void;
  ariaLabel?: string;
}) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active || undefined} aria-label={ariaLabel} className="flex min-h-11 flex-col items-center justify-center gap-1.5 py-1">
      <span
        className={`grid size-12 place-items-center rounded-full ${
          active ? "border border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "bg-[#18181B] text-fg"
        }`}
      >
        <Icon className="size-5" aria-hidden />
      </span>
      <span className={`text-xs font-medium ${active ? "text-[#e0b86a]" : "text-fg"}`}>{label}</span>
    </button>
  );
}

function WalletScreen({
  wallet,
  keypair,
  onAdd,
  onAddPhrase,
  sec,
  wallets,
}: {
  wallet: MainnetWallet;
  keypair: Keypair;
  onAdd: () => void;
  onAddPhrase: () => void;
  sec: SecurityState;
  wallets: MainnetWallet[];
}) {
  const setToast = useVela((state) => state.setToast);
  const openSwap = useVela((state) => state.openSwap);
  const setMore = useVela((state) => state.setMore);
  // Telegram mode: Swap, Burn (in-app cleanup) and SOL → GRAM stay (in-app features are allowed); links out
  // to Solscan become "copy transaction ID" (see OutLink).
  const show = useVisibility();
  const telegram = useTelegramMode();
  // Telegram: Receive here is Solana only (TON is on TON Home) and the notes name only what the
  // Mini App shows; a private-key wallet's backup is its key, in either mode.
  const notes = mainnetWalletNotes({
    telegram,
    phraseWallet: wallet.kind === "mnemonic",
    sendCapSol: MAINNET_SEND_CAP_SOL,
    swapCapSol: MAINNET_SWAP_CAP_SOL,
    dappCapSol: MAINNET_DAPP_CAP_SOL,
  });
  const actionCols = ACTION_COLS[2 + (show.solanaSwap ? 1 : 0) + (show.solanaCleanup ? 1 : 0)];
  const market = useMarket();
  const address = keypair.publicKey.toBase58();
  const solPrice = market.tokens.SOL?.priceUsd ?? 0;

  // Both open on this wallet: pin the device to mainnet first, in case it was left on the sandbox.
  function swapOnMainnet() {
    writePreference("mainnet");
    openSwap();
  }
  function openIncinerator() {
    writePreference("mainnet");
    setMore("incinerator");
  }
  const [balance, setBalance] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [txs, setTxs] = useState<MainnetTx[] | null>(null);
  const [txError, setTxError] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [sending, setSending] = useState(false);
  const [gram, setGram] = useState(false);
  // A coin on another chain tapped in the Swap token picker lands here: open Swap to other chains on that coin.
  const xchainTarget = useVela((state) => state.xchainTarget);
  const xchainReturn = useVela((state) => state.xchainReturn);
  const xchainDirection = useVela((state) => state.xchainDirection);
  const clearXchainTarget = useVela((state) => state.clearXchainTarget);
  const [gramTarget, setGramTarget] = useState<XchainDestination | undefined>(undefined);
  // Who opened the panel is recorded, but Cancel lands Home from every door
  // (Joe, 2026-12-22) instead of the scrolled wallet page underneath. While
  // an order is being created or a send is signing/submitting the sheet
  // cannot close at all, so a close can never fake-cancel a submitted swap.
  /** Cross-chain order creation or signing/submitting under way: the sheet must not close. */
  const [gramBusy, setGramBusy] = useState(false);
  /** Mainnet Send signing/submitting under way: its sheet must not close. */
  const [sendBusy, setSendBusy] = useState(false);
  const cancelToHome = useVela((state) => state.cancelToHome);
  const [gramDirection, setGramDirection] = useState<XchainDirection | null>(null);
  useEffect(() => {
    if (!xchainTarget) return;
    setSending(false);
    setShowQr(false);
    setGramTarget(xchainTarget);
    setGramDirection(xchainDirection);
    setGram(true);
    clearXchainTarget();
  }, [xchainTarget, xchainReturn, xchainDirection, clearXchainTarget]);
  const closeGram = useCallback(() => {
    if (gramBusy) return;
    setGram(false);
    setGramDirection(null);
    cancelToHome();
  }, [gramBusy, cancelToHome]);
  // Send / Receive tapped on Home: open it as a sheet over this page; closing it goes back to Home.
  const mainnetAction = useVela((state) => state.mainnetAction);
  const mainnetReceiveChain = useVela((state) => state.mainnetReceiveChain);
  const mainnetSendMint = useVela((state) => state.mainnetSendMint);
  const [homeSendMint, setHomeSendMint] = useState<string | null>(null);
  const clearMainnetAction = useVela((state) => state.clearMainnetAction);
  const [homeSheet, setHomeSheet] = useState<"send" | "receive" | null>(null);
  const [homeReceiveChain, setHomeReceiveChain] = useState<"sol" | "eth" | "bsc" | "btc" | "ton" | undefined>(undefined);
  useEffect(() => {
    if (!mainnetAction) return;
    setGram(false);
    setSending(false);
    setShowQr(false);
    setHomeSheet(mainnetAction);
    // Capture the door's preselected Receive network before clearing
    // the intent, so companion/GRAM detail opens on its own network.
    setHomeReceiveChain(mainnetReceiveChain ?? undefined);
    setHomeSendMint(mainnetSendMint);
    clearMainnetAction();
  }, [mainnetAction, mainnetReceiveChain, mainnetSendMint, clearMainnetAction]);
  const closeHomeSheet = useCallback(() => {
    if (sendBusy) return;
    setHomeSheet(null);
    cancelToHome();
  }, [sendBusy, cancelToHome]);
  const [rentMin, setRentMin] = useState(RENT_EXEMPT_MIN_LAMPORTS);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setBalance(await getBalanceLamports(address));
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
    try {
      setTxs(await recentTxs(address));
      setTxError(false);
    } catch {
      setTxError(true);
    }
  }, [address]);

  useEffect(() => {
    void refresh();
    void rentMinLamports().then(setRentMin);
  }, [refresh]);

  function copy() {
    navigator.clipboard?.writeText(address).then(
      () => setToast("Mainnet address copied"),
      () => setToast("Couldn't copy the address"),
    );
  }

  const usdText =
    balance === null ? null : solPrice > 0 ? `${formatUsd((balance / 1e9) * solPrice)} USD` : balance === 0 ? "$0.00 USD" : null;
  const balanceText = balance === null ? (loading ? "…" : "—") : `${formatSol(balance)} SOL`;

  return (
    <div className="min-h-full bg-[#0E0E10]">
      <header className="sticky top-0 z-20 flex h-14 items-center gap-1 border-b border-white/10 bg-[#0E0E10]/95 px-1.5 backdrop-blur-md">
        <button
          type="button"
          aria-label="Back"
          onClick={cancelToHome}
          className="grid size-11 shrink-0 place-items-center rounded-full text-fg active:bg-white/5"
        >
          <ChevronLeft className="size-6" aria-hidden />
        </button>
        <div className="flex min-w-0 flex-1 justify-center px-1">
          <WalletSwitcher variant="pill" wallets={wallets} active={wallet} sec={sec} onAdd={onAdd} />
        </div>
        <button type="button" aria-label="Lock wallet" onClick={lock} className="grid size-11 shrink-0 place-items-center rounded-full text-fg active:bg-white/5">
          <Lock className="size-5" aria-hidden />
        </button>
      </header>
      <div className="px-5 pt-5 pb-10">
        <PasswordUpgradeNotice unlocked={sec.keyring && sec.appUnlocked} />
        <FaceIdOffer sec={sec} />
        {telegramPrivateKeyWallet(telegram, wallet.kind) ? (
          <>
            {/* Reached on purpose through Assets / Manage wallets: TON still comes first.
                No TON address or balance is faked and TON is never derived from the Solana
                private key; everything Solana below is the secondary section. The wallet
                switcher is the pill in the bar above. */}
            <div className="mt-1 rounded-card border border-[#5fb4f4]/50 bg-surface px-4 py-4" data-testid="ton-unavailable">
              <p className="text-base font-semibold">TON unavailable for this wallet</p>
              <p className="mt-1.5 text-sm text-pretty text-fg" data-testid="ton-no-phrase">{TON_NO_PHRASE_NOTE}</p>
              <p className="mt-2 text-xs text-pretty text-muted">Tap the wallet name above to switch wallet.</p>
              <GhostButton className="mt-3 w-full" data-testid="ton-no-phrase-add" onClick={onAddPhrase}>
                Create or import a phrase wallet
              </GhostButton>
            </div>
            <div className="mt-6 mb-3">
              <SectionLabel>Solana wallet</SectionLabel>
            </div>
          </>
        ) : null}
        <div className="mt-1">
          {/* Telegram has no Solana Home, so this page is where the Solana balance lives there:
              it gets the same engraved card, in the card style already picked, as the web Home.
              The web keeps its plain header here, word for word. Same balance, USD line, copy
              chip and refresh either way; the name is plain text on the card because the wallet
              switcher is in the bar above, and Solscan never showed in Telegram. */}
          {telegram ? (
            <BalanceCard
              label="Mainnet · beta · real SOL · sends are final"
              address={address}
              onCopy={copy}
              identity={{ name: wallet.name }}
              badge={<CardNetworkBadge network="mainnet" />}
              amount={<span className={balanceCardAmountClass(balanceText)}>{balanceText}</span>}
              change={null}
              footer={
                <div className="mt-1 flex items-center gap-2 text-xs tabular-nums opacity-80">
                  {usdText ? <span>{usdText}</span> : null}
                  <button
                    type="button"
                    aria-label="Refresh balance"
                    disabled={loading}
                    onClick={() => void refresh()}
                    className="grid size-8 place-items-center rounded-full disabled:opacity-50"
                  >
                    <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden />
                  </button>
                </div>
              }
            />
          ) : (
            <>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-[10px] font-semibold tracking-[0.18em] text-[#e0b86a] uppercase">Mainnet · beta</p>
                  <p className="mt-2 text-[2rem] leading-none font-semibold tracking-tight tabular-nums">{balanceText}</p>
                  {usdText ? <p className="mt-1.5 text-sm text-muted tabular-nums">{usdText}</p> : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <OutLink href={solscanAccount(address)} className="flex h-11 items-center gap-1 px-2 text-xs text-muted">
                    Solscan <ExternalLink className="size-3" aria-hidden />
                  </OutLink>
                  <button
                    type="button"
                    aria-label="Refresh balance"
                    disabled={loading}
                    onClick={() => void refresh()}
                    className="grid size-11 shrink-0 place-items-center rounded-full bg-[#18181B] text-muted disabled:opacity-50"
                  >
                    <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden />
                  </button>
                </div>
              </div>
              <button type="button" onClick={copy} aria-label="Copy address" className="mt-3 flex min-h-11 items-center gap-1.5 font-mono text-xs text-muted active:text-fg">
                {shortAddr(address)} <Copy className="size-3.5" aria-hidden />
              </button>
            </>
          )}
          <p className={`${telegram ? "mt-3 " : ""}text-[11px] text-muted`}>{wallet.kind === "mnemonic" ? "Recovery-phrase wallet" : "Imported private key"} · encrypted on this device</p>
          <div className={`mt-4 grid ${actionCols} gap-1`}>
            <RoundAction
              icon={Send}
              label="Send"
              active={sending}
              onClick={() => {
                if (sendBusy || gramBusy) return;
                setGram(false);
                setShowQr(false);
                setSending((s) => !s);
              }}
            />
            <RoundAction
              icon={ArrowDownLeft}
              label="Receive"
              active={showQr}
              onClick={() => {
                if (sendBusy || gramBusy) return;
                setGram(false);
                setSending(false);
                setShowQr((s) => !s);
              }}
            />
            {show.solanaSwap ? <RoundAction icon={ArrowLeftRight} label="Swap" onClick={swapOnMainnet} /> : null}
            {show.solanaCleanup ? <RoundAction icon={Flame} label="Burn" ariaLabel="Burn, opens Incinerator" onClick={openIncinerator} /> : null}
          </div>
          {show.solToTon ? (
          <button
            type="button"
            onClick={() => {
              if (sendBusy || gramBusy) return;
              setSending(false);
              setShowQr(false);
              setGramTarget(undefined);
              setGramDirection(null);
              setGram(true);
            }}
            aria-expanded={gram}
            className={`mt-3 flex min-h-11 w-full items-center gap-3 rounded-2xl px-3.5 text-left ${
              gram ? "border border-[#e0b86a] bg-[#e0b86a]/10" : "border border-transparent bg-[#18181B]"
            }`}
          >
            <Gem className="size-4 shrink-0 text-[#e0b86a]" aria-hidden />
            <span className="min-w-0 flex-1 text-sm font-medium">{telegram ? "SOL → GRAM" : "Swap to other chains"}</span>
            <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
          </button>
          ) : null}
        </div>

        {error ? <p className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}

        {showQr ? <ReceivePanel solAddress={address} onCopySol={copy} solBalanceLamports={balance} chains={solanaReceiveChains(telegram)} /> : null}

        {sending ? (
          <SplSendPanel address={address} initialMint={null} solBalanceLamports={balance} onBusyChange={setSendBusy} onClose={() => { setSending(false); cancelToHome(); }} onFinished={() => { setSending(false); void refresh(); cancelToHome(); }} solPanel={(
          <SendPanel
            address={address}
            balance={balance}
            rentMin={rentMin}
            onBusyChange={setSendBusy}
            onClose={() => { setSending(false); cancelToHome(); }}
            onFinished={() => {
              setSending(false);
              void refresh();
              cancelToHome();
            }}
            onDone={() => {
              void refresh();
              window.setTimeout(() => void refresh(), 4000);
            }}
          />
          )} />
        ) : null}

        {homeSheet === "receive" ? (
          <Overlay label="Receive" surface="plain" onClose={closeHomeSheet}>
            {/* A coin-detail door's network wins over the Telegram Solana-only
                list, or Receive GRAM would land on the Solana address. */}
            <ReceivePanel
              solAddress={address}
              onCopySol={copy}
              solBalanceLamports={balance}
              chains={homeReceiveChain && homeReceiveChain !== "sol" ? undefined : solanaReceiveChains(telegram)}
              initial={homeReceiveChain}
            />
          </Overlay>
        ) : null}

        {homeSheet === "send" ? (
          <Overlay label="Send" surface="plain" onClose={closeHomeSheet}>
            <SplSendPanel address={address} initialMint={homeSendMint} solBalanceLamports={balance} onBusyChange={setSendBusy} onClose={closeHomeSheet} onFinished={() => { closeHomeSheet(); void refresh(); }} solPanel={(
            <SendPanel
              address={address}
              balance={balance}
              rentMin={rentMin}
              onBusyChange={setSendBusy}
              onClose={closeHomeSheet}
              onFinished={() => {
                closeHomeSheet();
                void refresh();
              }}
              onDone={() => {
                void refresh();
                window.setTimeout(() => void refresh(), 4000);
              }}
            />
            )} />
          </Overlay>
        ) : null}

        {gram ? (
          <Overlay label={telegram ? (xchainInitialDirection({ tonOnly: true, targetId: gramTarget?.id, requested: gramDirection }) === "ton_to_sol" ? "GRAM → SOL" : "SOL → GRAM") : "Swap to other chains"} surface="plain" onClose={closeGram}>
            <SolToGramPanel
              key={`${gramTarget?.id ?? "default"}:${gramDirection ?? "forward"}`}
              address={address}
              balance={balance}
              rentMin={rentMin}
              tonOnly={telegram}
              initialTarget={gramTarget}
              initialDirection={gramDirection}
              onClose={closeGram}
              onAddCompanion={() => {
                if (gramBusy) return;
                setGram(false);
                setGramDirection(null);
                writePreference("mainnet");
                setMore("security");
              }}
              onBusyChange={setGramBusy}
              onDone={() => {
                void refresh();
                window.setTimeout(() => void refresh(), 4000);
              }}
            />
          </Overlay>
        ) : null}

        <p className="mt-4 flex items-start gap-2 rounded-2xl bg-[#18181B] px-3 py-3 text-xs text-pretty text-muted">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-[#e0b86a]" aria-hidden />
          <span>{notes.backup}</span>
        </p>
        <p className="mt-2 rounded-2xl bg-[#18181B] px-3 py-3 text-xs text-muted">{notes.beta}</p>

        <TokenList address={address} refreshKey={txs?.[0]?.signature ?? ""} />

        <SecuritySection sec={sec} wallets={wallets} />

        <div className="mt-8">
          <SectionLabel>Recent activity</SectionLabel>
          {txs === null ? (
            <p className="mt-3 text-sm text-muted">{txError ? "Couldn't load activity. Tap refresh, or check Solscan." : "Loading…"}</p>
          ) : txs.length === 0 ? (
            <p className="mt-3 text-sm text-muted">No transactions yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-white/10 overflow-hidden rounded-2xl bg-[#18181B]">
              {txs.map((tx) => (
                <li key={tx.signature}>
                  <OutLink
                    href={solscanTx(tx.signature)}
                    className="flex min-h-11 items-center justify-between px-3 py-3 text-sm"
                    tgClassName="flex min-h-11 w-full items-center justify-between px-3 py-3 text-left text-sm"
                    copyText={tx.signature}
                    copyLabel={<TxRowBody tx={tx} copy />}
                  >
                    <TxRowBody tx={tx} />
                  </OutLink>
                </li>
              ))}
            </ul>
          )}
        </div>

        <RemoveWallet wallet={wallet} />
      </div>
    </div>
  );
}

/* ---------------- security: one password + Face ID ---------------- */

function useFaceIdSupport(enabled: boolean): FaceIdSupport | null {
  const [support, setSupport] = useState<FaceIdSupport | null>(null);
  useEffect(() => {
    if (enabled) void faceIdSupport().then(setSupport);
  }, [enabled]);
  return support;
}

/**
 * Face ID setup button state. `start` must run straight from the click: turnOnFaceId() calls
 * navigator.credentials synchronously (no await before it) so Safari keeps the tap's user
 * activation. iOS 18 needs a second tap to read the passkey's PRF output ("Tap to finish").
 */
function useFaceIdSetup(sec: SecurityState) {
  const setToast = useVela((state) => state.setToast);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finishing = Boolean(sec.faceIdPending);
  function start() {
    if (busy) return;
    let call: Promise<"on" | "needs-finish">;
    try {
      call = turnOnFaceId(); // WebAuthn prompt opens here, inside the tap
    } catch (e) {
      call = Promise.reject(e);
    }
    setBusy(true);
    setError(null);
    void call.then(
      (result) => {
        setBusy(false);
        if (result === "on") setToast("Face ID unlock is on");
      },
      (e: unknown) => {
        setBusy(false);
        setError(faceIdErrText(e));
      },
    );
  }
  return { busy, error, finishing, start };
}

/** Offered once the SolPortal password exists and Face ID is off (dismissable). */
function FaceIdOffer({ sec }: { sec: SecurityState }) {
  // Tapped on the Security page while locked (or unlocked): the request waits here until the
  // session allows setup, then the offer opens even if it was dismissed before. The WebAuthn prompt
  // itself still needs its own tap — WebKit only allows navigator.credentials inside the gesture.
  const [forced, setForced] = useState(false);
  useEffect(() => {
    if (takeFaceIdSetupRequest()) setForced(true);
  }, []);
  const show = sec.keyring && sec.appUnlocked && !sec.faceId && (forced || Boolean(sec.faceIdPending) || !faceIdOfferDismissed());
  const support = useFaceIdSupport(show);
  const { busy, error, finishing, start } = useFaceIdSetup(sec);
  if (!show || !support) return null;
  if (!support.ok) {
    // Asked for setup from the Security page, but this browser can't do it (Telegram, no PRF):
    // say so here instead of silently hiding the offer after the unlock.
    if (!forced) return null;
    return (
      <div data-testid="faceid-offer" className="mt-3 rounded-2xl bg-[#18181B] p-3">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <ScanFace className="size-4 text-[#e0b86a]" aria-hidden /> Unlock with Face ID?
        </p>
        <p className="mt-1 text-xs text-pretty text-muted">{support.reason}</p>
        <div className="mt-3">
          <GhostButton className="h-11 text-sm" onClick={() => setForced(false)}>
            OK
          </GhostButton>
        </div>
      </div>
    );
  }
  return (
    <div data-testid="faceid-offer" className="mt-3 rounded-2xl bg-[#18181B] p-3">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <ScanFace className="size-4 text-[#e0b86a]" aria-hidden /> Unlock with Face ID?
      </p>
      <p className="mt-1 text-xs text-pretty text-muted">
        {finishing
          ? "Face ID is set up. Tap Finish, then look at your iPhone to confirm with Face ID."
          : "Open all your mainnet wallets with Face ID. Your iPhone will ask to save a passkey for SolPortal; that is how Face ID works in the app. Tap Continue. Your password always works too."}
      </p>
      {error ? (
        <p className="mt-2 text-xs text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <GhostButton
          className="h-11 text-sm"
          disabled={busy}
          onClick={() => {
            dismissFaceIdOffer();
            setForced(false);
          }}
        >
          Not now
        </GhostButton>
        <PrimaryButton className="h-11 text-sm" disabled={busy} onClick={start}>
          {busy ? "Waiting…" : finishing ? "Finish" : "Turn on Face ID"}
        </PrimaryButton>
      </div>
    </div>
  );
}

/** Settings in the Mainnet Wallet: Face ID, change the SolPortal password, wallets still waiting. */
function SecuritySection({ sec, wallets }: { sec: SecurityState; wallets: MainnetWallet[] }) {
  const setToast = useVela((state) => state.setToast);
  const support = useFaceIdSupport(sec.keyring);
  const { busy: faceBusy, error: faceError, finishing, start: startFaceId } = useFaceIdSetup(sec);
  const { bio, refresh: refreshBio } = useTelegramBiometric();
  const [changing, setChanging] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwBusy, setPwBusy] = useState(false);
  const sectionRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const open = () => {
      if (!takeChangePasswordRequest()) return;
      setChanging(true);
      sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    open(); // asked from Home before this page mounted
    window.addEventListener(CHANGE_PASSWORD_EVENT, open);
    return () => window.removeEventListener(CHANGE_PASSWORD_EVENT, open);
  }, []);
  if (!sec.keyring) return null;
  const waiting = wallets.filter((w) => sec.waiting.includes(w.address));

  async function savePassword() {
    setPwError(null);
    const bad = checkPassword(next, confirm);
    if (bad) return setPwError(bad);
    if (!current) return setPwError("Enter your current password.");
    setPwBusy(true);
    try {
      await changeAppPassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      setChanging(false);
      setToast("SolPortal password changed");
    } catch (e) {
      setPwError(e instanceof WrongPasswordError ? "That isn't your current password." : e instanceof Error ? e.message : "Couldn't change the password.");
    } finally {
      setPwBusy(false);
    }
  }

  return (
    <div ref={sectionRef} className="mt-8 scroll-mt-4" data-testid="security-section">
      <SectionLabel>Security</SectionLabel>
      {bio ? (
        <div className="mt-3">
          <TelegramFaceIdCard sec={sec} bio={bio} refresh={refreshBio} />
        </div>
      ) : null}
      <div className="mt-3 divide-y divide-white/10 overflow-hidden rounded-2xl bg-[#18181B]">
        {bio ? null : (
        <div className="px-3 py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm font-medium">
                <ScanFace className="size-4 text-[#e0b86a]" aria-hidden /> Face ID unlock
              </span>
              <span className="block text-xs text-muted">{sec.faceId ? "On. Your password always works too." : finishing ? "Face ID is set up. Tap Finish." : "Off"}</span>
            </span>
            {sec.faceId ? (
              <button
                type="button"
                onClick={() => {
                  turnOffFaceId();
                  setToast("Face ID unlock is off");
                }}
                className="h-11 shrink-0 rounded-full bg-[#0E0E10] px-3 text-sm"
              >
                Turn off
              </button>
            ) : (
              <button
                type="button"
                disabled={faceBusy || support?.ok === false || !sec.appUnlocked}
                onClick={startFaceId}
                className="h-11 shrink-0 rounded-full bg-[#e0b86a] px-3 text-sm font-semibold text-[#15130f] disabled:opacity-40"
              >
                {faceBusy ? "Waiting…" : finishing ? "Finish" : "Turn on"}
              </button>
            )}
          </div>
          {!sec.faceId && support?.ok === false ? <p className="mt-1.5 text-xs text-muted">{support.reason}</p> : null}
          {sec.faceId ? <p className="mt-1.5 text-[11px] text-muted">Turning it off deletes the Face ID copy here. The SolPortal passkey can be deleted in iPhone Settings → Passwords.</p> : null}
          {faceError ? (
            <p className="mt-1.5 text-xs text-danger" role="alert">
              {faceError}
            </p>
          ) : null}
        </div>
        )}
        <div className="px-3 py-3">
          {!changing ? (
            <button type="button" onClick={() => setChanging(true)} className="flex w-full items-center justify-between text-left text-sm font-medium">
              <span className="flex items-center gap-1.5">
                <KeyRound className="size-4 text-[#e0b86a]" aria-hidden /> Change SolPortal password
              </span>
              <ChevronDown className="size-4 -rotate-90 text-muted" aria-hidden />
            </button>
          ) : (
            <div>
              <p className="text-sm font-medium">Change SolPortal password</p>
              <PasswordUsername />
              <Field label="Current password">
                <PasswordField name="current-password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={inputCls} />
              </Field>
              <Field label={`New password (at least ${MIN_PASSWORD} characters)`}>
                <PasswordField name="new-password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={inputCls} />
              </Field>
              <PasswordMeter password={next} />
              <Field label="Confirm new password">
                <PasswordField name="confirm-password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={inputCls} />
              </Field>
              {pwError ? (
                <p className="mt-2 text-sm text-danger" role="alert">
                  {pwError}
                </p>
              ) : null}
              <div className="mt-3 grid grid-cols-2 gap-2">
                <GhostButton
                  disabled={pwBusy}
                  onClick={() => {
                    setChanging(false);
                    setCurrent("");
                    setNext("");
                    setConfirm("");
                    setPwError(null);
                  }}
                >
                  Cancel
                </GhostButton>
                <PrimaryButton disabled={pwBusy} onClick={() => void savePassword()}>
                  {pwBusy ? "Saving…" : "Save"}
                </PrimaryButton>
              </div>
              <p className="mt-2 text-[11px] text-pretty text-muted">Safari Face ID stays on; Telegram Face ID turns off and can be turned back on after. Old per-wallet backup copies keep their old passwords.</p>
            </div>
          )}
        </div>
        {waiting.length ? (
          <div className="px-3 py-3">
            <p className="text-sm font-medium">Needs its old password once</p>
            <p className="mt-0.5 text-xs text-pretty text-muted">These wallets had a different password. Open one and enter its old password once to move it under your SolPortal password. Until then its old password still works.</p>
            <ul className="mt-2 space-y-1.5">
              {waiting.map((w) => (
                <li key={w.id}>
                  <button
                    type="button"
                    onClick={() => void switchWallet(w.id)}
                    className="flex min-h-11 w-full items-center justify-between rounded-2xl bg-[#0E0E10] px-3 py-2 text-left text-sm"
                  >
                    <span className="min-w-0 truncate">
                      {w.name} <span className="font-mono text-xs text-muted">{shortAddr(w.address)}</span>
                    </span>
                    <Lock className="size-3.5 shrink-0 text-[#e0b86a]" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/* ---------------- tokens ---------------- */

/** SPL + Token-2022 balances (getTokenAccountsByOwner), with symbol and logo from the token search. */
function TokenList({ address, refreshKey }: { address: string; refreshKey: string }) {
  const [list, setList] = useState<MainnetTokenAccount[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    getTokenAccounts(address).then(
      (v) => live && (setList(v), setFailed(false)),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [address, refreshKey]);
  const held = (list ?? []).filter((t) => t.amountRaw !== "0");
  const meta = useTokenMeta(held.map((t) => t.mint));
  return (
    <div className="mt-8">
      <SectionLabel>Tokens</SectionLabel>
      {list === null ? (
        <p className="mt-3 text-sm text-muted">{failed ? "Couldn't load tokens. Tap refresh." : "Loading…"}</p>
      ) : held.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No tokens yet. Swap SOL for a token and it shows up here.</p>
      ) : (
        <ul className="mt-3 divide-y divide-white/10 overflow-hidden rounded-2xl bg-[#18181B]">
          {held.map((t) => {
            const m = meta[t.mint];
            const symbol = m?.symbol ?? `${t.mint.slice(0, 4)}…`;
            return (
              <li key={t.account} className="flex items-center gap-3 px-3 py-2.5">
                <TokenMark small symbol={symbol} src={m?.icon ?? null} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{symbol}</p>
                  <p className="truncate text-[11px] text-muted">{m?.name ?? shortAddr(t.mint)}</p>
                </div>
                <div className="text-right">
                  <p className="text-sm tabular-nums">{formatAmt(t.uiAmount, t.uiAmount >= 1000 ? 2 : 6)}</p>
                  {m?.priceUsd ? <p className="text-[11px] text-muted tabular-nums">{formatUsd(t.uiAmount * m.priceUsd)}</p> : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ---------------- 4. send ---------------- */

type Stage =
  | { kind: "form" }
  | { kind: "preparing" }
  | { kind: "confirm"; p: Prepared; to: string; lamports: number; remaining: number; all: boolean }
  | { kind: "sending"; sig: string | null }
  | { kind: "done"; sig: string; to: string; lamports: number };

function SendPanel({
  address,
  balance,
  rentMin,
  onClose,
  onFinished,
  onDone,
  onBusyChange,
}: {
  address: string;
  balance: number | null;
  rentMin: number;
  onClose: () => void;
  /** True while signing/submitting: the sheet around the panel must not close. */
  onBusyChange?: (busy: boolean) => void;
  /** Done on the success screen: close the card and refresh the balance. */
  onFinished: () => void;
  onDone: () => void;
}) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [exists, setExists] = useState<boolean | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [error, setError] = useState<string | null>(null);
  /** Set by "Send all"; cleared when the amount is edited. Review then re-reads the balance and the real fee. */
  const [sendAll, setSendAll] = useState(false);
  /** Which % chip filled the amount; cleared when the amount is edited. */
  const [pctChip, setPctChip] = useState<number | null>(null);
  const sendingRef = useRef(false);
  useEffect(() => {
    onBusyChange?.(stage.kind === "sending");
    return () => onBusyChange?.(false);
  }, [stage.kind, onBusyChange]);
  const market = useMarket();
  const solPrice = market.tokens.SOL?.priceUsd ?? 0;
  const [book, setBook] = useState<SavedAddress[]>([]);
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    const load = () => setBook(readAddressBook(isSolanaAddress));
    load();
    return onAddressBookChange(load);
  }, []);

  const recipient = to.trim() ? validateRecipient(to, address) : null;
  const lamports = parseSolToLamports(amount);
  const check = checkSend({ amountLamports: lamports, balanceLamports: balance, feeLamports: DEFAULT_FEE_LAMPORTS, recipientExists: exists, rentMinLamports: rentMin });
  const validTo = recipient?.ok ? recipient.address : null;

  useEffect(() => {
    setExists(null);
    if (!validTo) return;
    let live = true;
    const timer = window.setTimeout(() => {
      accountExists(validTo).then(
        (v) => live && setExists(v),
        () => live && setExists(null),
      );
    }, 300);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [validTo]);

  async function review() {
    if (!validTo || lamports === null) return;
    setError(null);
    setStage({ kind: "preparing" });
    try {
      if (sendAll) {
        // Empty the wallet to exactly 0: fresh balance minus the fee the network quotes for this message.
        const fresh = await getBalanceLamports(address);
        let amt = sendAllLamports(fresh, DEFAULT_FEE_LAMPORTS);
        let p = await prepareTransfer(address, validTo, amt);
        if (p.feeLamports !== DEFAULT_FEE_LAMPORTS) {
          amt = sendAllLamports(fresh, p.feeLamports);
          // Same priority pick as the first pass, so the fee (and the amount that empties the wallet) holds.
          p = await prepareTransfer(address, validTo, amt, { priority: p.priority });
        }
        const recheck = checkSend({ amountLamports: amt, balanceLamports: fresh, feeLamports: p.feeLamports, recipientExists: exists, rentMinLamports: rentMin });
        if (!recheck.ok) throw new Error(recheck.reason);
        setAmount(lamportsToInput(amt));
        setStage({ kind: "confirm", p, to: validTo, lamports: amt, remaining: remainingAfterSend(fresh, amt, p.feeLamports), all: true });
        return;
      }
      const p = await prepareTransfer(address, validTo, lamports);
      setStage({ kind: "confirm", p, to: validTo, lamports, remaining: balance === null ? 0 : remainingAfterSend(balance, lamports, p.feeLamports), all: false });
    } catch (e) {
      setError(errText(e));
      setStage({ kind: "form" });
    }
  }

  async function send(p: Prepared, sentTo: string, sentLamports: number) {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setError(null);
    setStage({ kind: "sending", sig: null });
    try {
      const sig = await runCritical(() => signAndSend(p, (s) => setStage({ kind: "sending", sig: s })));
      setStage({ kind: "done", sig, to: sentTo, lamports: sentLamports });
      onDone();
    } catch (e) {
      setError(errText(e));
      setStage({ kind: "form" });
      onDone();
    } finally {
      sendingRef.current = false;
    }
  }

  const overCapNow = lamports !== null && overCap(lamports);
  const reviewDisabled = !validTo || !check.ok || exists === null || stage.kind === "preparing";

  return (
    <div className="mt-4 rounded-[28px] border border-[#e0b86a]/25 bg-[radial-gradient(circle_at_50%_0%,rgba(224,184,106,0.12),transparent_46%),linear-gradient(180deg,#171410,#0d0c0a_62%)] p-5 shadow-[inset_0_1px_0_rgba(224,184,106,0.22)]">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-serif text-[28px] leading-none font-semibold text-[#f7f1e3]" style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}>
          Send SOL
        </h3>
        <span className="rounded-full border border-[#e0b86a]/55 bg-[#e0b86a]/10 px-3 py-1.5 font-mono text-[10px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">Mainnet</span>
      </div>

      {stage.kind === "form" || stage.kind === "preparing" ? (
        <>
          <div aria-hidden className="relative my-5 h-px bg-[linear-gradient(90deg,transparent,rgba(224,184,106,0.55),transparent)]">
            <span className="absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-[#e0b86a]/80 bg-[#14110c]" />
          </div>
          {/* Option 4 (Joe 2026-12-25): amount is the hero, recipient below. */}
          <div data-send-hero="amount" className="relative px-2 pt-1 pb-2 text-center">
            <span aria-hidden className="pointer-events-none absolute inset-x-0 top-7 h-28 rounded-[50%] border border-[#e0b86a]/25" />
            <span aria-hidden className="pointer-events-none absolute inset-x-6 top-10 h-24 rounded-[50%] border border-[#e0b86a]/15" />
            <label htmlFor="send-sol-amount" className="relative font-mono text-[11px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">
              Amount (SOL)
            </label>
            <input
              id="send-sol-amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                setSendAll(false);
                setPctChip(null);
                setAmount(e.target.value.replace(/[^0-9.]/g, ""));
              }}
              placeholder="0.00"
              className={`relative mt-2 w-full bg-transparent text-center font-semibold tracking-tight text-[#fffaf0] tabular-nums caret-[#e0b86a] outline-none placeholder:text-[#fffaf0]/85 ${
                amount.length > 9 ? "text-4xl" : amount.length > 6 ? "text-5xl" : "text-6xl"
              }`}
            />
            <span aria-hidden className="relative mx-auto mt-3 block h-px w-44 bg-[linear-gradient(90deg,transparent,rgba(224,184,106,0.85),transparent)]" />
            <div className="relative mt-5 grid grid-cols-4 gap-2">
              {[25, 50, 75, 100].map((pct) => {
                const on = pctChip === pct;
                return (
                  <button
                    key={pct}
                    type="button"
                    disabled={balance === null}
                    aria-pressed={on}
                    aria-label={pct === 100 ? "Send all (100%)" : `Send ${pct}%`}
                    onClick={() => {
                      if (balance === null) return;
                      setPctChip(pct);
                      setSendAll(pct === 100);
                      setAmount(lamportsToInput(percentSendLamports(balance, DEFAULT_FEE_LAMPORTS, rentMin, pct)));
                    }}
                    className={`h-12 rounded-full border text-[15px] font-bold tabular-nums transition-colors disabled:opacity-40 ${
                      on ? "border-[#e0b86a] bg-[#e0b86a]/20 text-[#f3e3bd]" : "border-[#e0b86a]/35 bg-black/35 text-[#f7f1e3] active:bg-[#e0b86a]/15"
                    }`}
                  >
                    {pct}%
                  </button>
                );
              })}
            </div>
          </div>

          <Field label="Recipient">
            <div className="flex gap-2">
              <input
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="Solana address"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="h-14 min-w-0 flex-1 rounded-2xl border border-[#e0b86a]/35 bg-black/50 px-4 font-mono text-[14px] text-[#f7f1e3] outline-none placeholder:text-[#f7f1e3]/55 focus:border-[#e0b86a]/80"
              />
              <button
                type="button"
                aria-expanded={picking}
                disabled={!book.length}
                onClick={() => setPicking((v) => !v)}
                className={`h-14 shrink-0 rounded-2xl px-4 text-sm font-bold whitespace-nowrap disabled:opacity-40 ${
                  picking ? "border border-[#e0b86a] bg-[#e0b86a]/20 text-[#f3e3bd]" : "border border-[#e0b86a]/45 bg-[#e0b86a]/10 text-[#f3e3bd]"
                }`}
              >
                Saved{book.length ? ` (${book.length})` : ""}
              </button>
            </div>
          </Field>
          {picking && book.length ? (
            <ul className="mt-2 max-h-56 divide-y divide-white/10 overflow-y-auto rounded-control bg-[#0E0E10]">
              {book.map((e) => (
                <li key={e.address}>
                  <button
                    type="button"
                    onClick={() => {
                      setTo(e.address);
                      setPicking(false);
                    }}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm active:bg-surface"
                  >
                    <span className="truncate font-medium">{e.name ?? "Unnamed"}</span>
                    <span className="shrink-0 font-mono text-xs text-muted">{shortAddr(e.address)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {recipient && !recipient.ok ? <p className="mt-1.5 text-xs text-danger">{recipient.error}</p> : null}
          {validTo && exists === null ? <p className="mt-1.5 text-xs text-muted">Checking address…</p> : null}
          {validTo && exists === false ? (
            <p className="mt-1.5 text-xs text-amber-300">New address: it has never held SOL, so the first send must be at least {formatSol(rentMin)} SOL.</p>
          ) : null}

          <p className="mt-4 border-l-2 border-[#e0b86a]/70 pl-3 text-[13px] leading-relaxed text-[#f7f1e3]/80">
            {sendAll ? "100%: sends everything minus the network fee. This wallet ends at 0 SOL." : `Partial sends must leave at least ${formatSol(rentMin)} SOL, or tap 100%.`}
          </p>

          {amount && !check.ok ? (
            <p className={`mt-2 text-xs ${overCapNow ? "font-semibold text-danger" : "text-danger"}`}>{check.reason}</p>
          ) : null}
          {error ? <p className="mt-2 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}

          <div aria-hidden className="relative mt-5 h-px bg-[linear-gradient(90deg,transparent,rgba(224,184,106,0.5),transparent)]">
            <span className="absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-[#e0b86a]/80 bg-[#14110c]" />
          </div>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <GhostButton plain className="h-14 rounded-2xl border border-white/10 text-[15px] font-bold" style={{ backgroundColor: "#17171a" }} onClick={onClose}>Cancel</GhostButton>
            <button type="button" disabled={reviewDisabled} onClick={() => void review()} className={`flex h-14 w-full items-center justify-center rounded-2xl px-4 text-[15px] ${engravedGoldButton}`}>
              {stage.kind === "preparing" ? "Simulating…" : overCapNow ? "Over limit" : "Review"}
            </button>
          </div>
        </>
      ) : null}

      {stage.kind === "confirm" ? (
        <>
          <dl className="mt-3 space-y-2.5 rounded-control bg-bg px-3 py-3 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Amount</dt>
              <dd className="font-semibold tabular-nums">{formatSol(stage.lamports)} SOL</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="shrink-0 text-muted">To</dt>
              <dd className="min-w-0 text-right">
                {/* PR0 review ledger: full recipient always, never truncated. */}
                <span className="font-mono text-xs break-all text-fg" data-testid="send-review-full-recipient">{stage.to}</span>
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Network fee</dt>
              <dd className="tabular-nums">{formatSol(stage.p.feeLamports)} SOL</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">SolPortal fee</dt>
              <dd className="tabular-nums">$0</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Left in this wallet</dt>
              <dd className="tabular-nums">{formatSol(stage.remaining)} SOL</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Network</dt>
              <dd className="font-medium text-[#e0b86a]">Solana Mainnet</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Simulation</dt>
              <dd className={stage.p.sim.ok ? "text-emerald-300" : "text-danger"}>{stage.p.sim.ok ? "Will succeed" : "Would fail"}</dd>
            </div>
          </dl>
          {!stage.p.sim.ok ? <p className="mt-2 text-xs text-danger">{stage.p.sim.error}</p> : null}
          <p className="mt-2 text-xs text-muted">Mainnet transactions are final once sent.</p>
          <div className="mt-3">
            <SwipeToConfirm
              label={`Swipe to send ${formatSol(stage.lamports)} SOL. Press Enter or Space to send.`}
              disabled={!stage.p.sim.ok || overCap(stage.lamports)}
              onConfirm={() => void send(stage.p, stage.to, stage.lamports)}
            />
          </div>
          <div className="mt-2">
            <GhostButton onClick={() => setStage({ kind: "form" })} className="h-10 text-sm">
              Back
            </GhostButton>
          </div>
        </>
      ) : null}

      {stage.kind === "sending" ? (
        <div className="mt-3 text-sm">
          <p className="flex items-center gap-2">
            <RefreshCw className="size-4 animate-spin text-[#e0b86a]" aria-hidden /> {stage.sig ? "Sent. Waiting for confirmation…" : "Signing and sending…"}
          </p>
          {stage.sig ? (
            <OutLink href={solscanTx(stage.sig)} copyText={stage.sig} className="mt-2 inline-flex items-center gap-1 text-xs text-[#e0b86a]">
              View on Solscan <ExternalLink className="size-3" aria-hidden />
            </OutLink>
          ) : null}
        </div>
      ) : null}

      {stage.kind === "done" ? (
        <>
          <p className="mt-3 flex items-center gap-2 text-sm font-medium" style={{ color: GOLD }}>
            <Check className="size-4" aria-hidden /> Confirmed on mainnet
          </p>
          <MainnetSuccessSheet
            amount={`${formatSol(stage.lamports)} SOL`}
            usd={solPrice > 0 ? `≈ ${formatUsd((stage.lamports / 1e9) * solPrice)}` : null}
            subline={`Sent to ${shortAddr(stage.to)}`}
            signatures={[stage.sig]}
            saveAddress={stage.to}
            onClose={onFinished}
          />
        </>
      ) : null}
    </div>
  );
}

const ACTION_COLS: Record<number, string> = { 2: "grid-cols-2", 3: "grid-cols-3", 4: "grid-cols-4" };

/** One recent-transaction row. On the web it sits in a Solscan link; in Telegram mode in a copy-ID button. */
function TxRowBody({ tx, copy = false }: { tx: MainnetTx; copy?: boolean }) {
  return (
    <>
      <span className="flex flex-col">
        {tx.ok && tx.deltaLamports !== null && tx.deltaLamports !== 0 ? (
          <span className={`text-sm font-medium tabular-nums ${tx.deltaLamports > 0 ? "text-emerald-400" : ""}`}>
            {tx.deltaLamports > 0 ? "+" : "−"}
            {formatSol(Math.abs(tx.deltaLamports))} SOL
          </span>
        ) : null}
        <span className="font-mono text-xs text-muted">{shortAddr(tx.signature)}</span>
      </span>
      <span className={`flex items-center gap-1 text-xs ${tx.ok ? "text-muted" : "text-danger"}`}>
        {tx.ok
          ? tx.at
            ? new Date(tx.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
            : "Confirmed"
          : "Failed"}
        {copy ? <Copy className="size-3" aria-label="Copy transaction ID" /> : <ExternalLink className="size-3" aria-hidden />}
      </span>
    </>
  );
}
