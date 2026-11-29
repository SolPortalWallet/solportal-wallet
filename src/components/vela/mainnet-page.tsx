import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Keypair } from "@solana/web3.js";
import { encode } from "uqr";
import { AlertTriangle, ArrowDownLeft, Check, ChevronsRight, Copy, ExternalLink, Lock, RefreshCw, Send, ShieldCheck } from "lucide-react";
import {
  CAP_LAMPORTS,
  DEFAULT_FEE_LAMPORTS,
  MAINNET_BETA_CAP_SOL,
  MIN_PASSWORD,
  RENT_EXEMPT_MIN_LAMPORTS,
  REMOVE_CONFIRM_WORD,
  WrongPasswordError,
  buildPhraseQuiz,
  checkPassword,
  checkSend,
  createVaultRecord,
  formatSol,
  lamportsToInput,
  newMnemonic,
  parseImport,
  parseSolToLamports,
  quizPickCorrect,
  quizWrongMessage,
  overCap,
  remainingAfterSend,
  removeConfirmed,
  sendAllLamports,
  swipeConfirms,
  swipeProgress,
  unlockVaultRecord,
  validateRecipient,
  type QuizQuestion,
  type VaultRecord,
} from "@/lib/vela/mainnet-core";
import {
  accountExists,
  errText,
  getBalanceLamports,
  getSession,
  hasAcked,
  lock,
  onSessionChange,
  prepareTransfer,
  readVault,
  recentTxs,
  removeVaultFromDevice,
  rentMinLamports,
  setAcked,
  setSession,
  signAndSend,
  solscanAccount,
  solscanTx,
  touch,
  writeVault,
  type MainnetTx,
  type Prepared,
} from "@/lib/vela/mainnet";
import { shortAddr } from "@/lib/vela/format";
import { useVela } from "@/lib/vela/store";
import { PageBar } from "@/components/vela/more-ui";
import { DangerButton, GhostButton, PrimaryButton, SectionLabel } from "@/components/vela/ui";

const GOLD = "#e0b86a";
const TITLE = "Mainnet Wallet";

function MainnetBadge() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e0b86a]/60 bg-[#e0b86a]/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold tracking-widest text-[#e0b86a] uppercase">
      <span className="size-1.5 rounded-full bg-[#e0b86a]" aria-hidden /> Mainnet · beta
    </span>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mt-3 block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      {children}
    </label>
  );
}

const inputCls = "h-12 w-full rounded-control border border-line bg-bg px-3 text-[16px] outline-none focus:border-[#e0b86a]/70";

function Engraved({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`relative overflow-hidden rounded-card border border-[#e0b86a]/25 p-4 ${className ?? ""}`}
      style={{ background: "linear-gradient(135deg, #1d1a14 0%, #15130f 55%, #262014 100%)" }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute -top-16 -right-12 size-48 rounded-full"
        style={{ background: "radial-gradient(circle, rgb(224 184 106 / 0.18) 0%, transparent 70%)" }}
      />
      <div className="relative">{children}</div>
    </div>
  );
}

export default function MainnetPage() {
  const [acked, setAckedState] = useState<boolean | null>(null);
  const [vault, setVault] = useState<VaultRecord | null>(null);
  const [keypair, setKeypair] = useState<Keypair | null>(null);

  useEffect(() => {
    setAckedState(hasAcked());
    setVault(readVault());
    setKeypair(getSession());
    return onSessionChange(() => setKeypair(getSession()));
  }, []);

  useEffect(() => {
    const mark = () => touch();
    window.addEventListener("pointerdown", mark);
    window.addEventListener("keydown", mark);
    return () => {
      window.removeEventListener("pointerdown", mark);
      window.removeEventListener("keydown", mark);
    };
  }, []);

  if (acked === null) return <PageBar title={TITLE} />;
  if (!acked)
    return (
      <Warning
        onAccept={() => {
          setAcked();
          setAckedState(true);
        }}
      />
    );
  if (!vault)
    return (
      <Setup
        onCreated={(record, kp) => {
          setVault(record);
          setSession(kp);
        }}
      />
    );
  if (!keypair || keypair.publicKey.toBase58() !== vault.address)
    return <Unlock vault={vault} onUnlocked={(kp) => setSession(kp)} onRemoved={() => setVault(null)} />;
  return <WalletScreen vault={vault} keypair={keypair} onRemoved={() => setVault(null)} />;
}

/* ---------------- 1. warning ---------------- */

function Warning({ onAccept }: { onAccept: () => void }) {
  const [checked, setChecked] = useState(false);
  return (
    <div>
      <PageBar title={TITLE} />
      <div className="px-5 pt-5 pb-10">
        <div className="grid size-14 place-items-center rounded-full border border-[#e0b86a]/50 bg-[#e0b86a]/10">
          <AlertTriangle className="size-6 text-[#e0b86a]" aria-hidden />
        </div>
        <div className="mt-4">
          <MainnetBadge />
        </div>
        <h2 className="mt-3 text-2xl font-semibold text-balance">This wallet uses real money</h2>
        <ul className="mt-4 space-y-2.5 text-sm text-pretty">
          <li>• It holds real SOL on Solana mainnet. Sends are final and can't be reversed.</li>
          <li>• It's a beta and hasn't had a security audit. Only keep small amounts here.</li>
          <li>• Each send is limited to {MAINNET_BETA_CAP_SOL} SOL during the beta.</li>
          <li>• Your key is encrypted with your password and stays on this device. SolPortal can't recover it: your recovery phrase is the only backup.</li>
          <li>• Send and receive SOL only. Swaps on mainnet coming soon.</li>
        </ul>
        <label className="mt-6 flex items-start gap-3 rounded-control border border-line px-3 py-3 text-sm">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            className="mt-0.5 size-5 shrink-0 accent-[#e0b86a]"
          />
          <span>I understand this is real money in an unaudited beta, and I could lose what I put in it.</span>
        </label>
        <div className="mt-5">
          <PrimaryButton disabled={!checked} onClick={onAccept}>
            Continue
          </PrimaryButton>
        </div>
      </div>
    </div>
  );
}

/* ---------------- 2. create / import ---------------- */

type SetupStep =
  | { kind: "choose" }
  | { kind: "phrase"; phrase: string }
  | { kind: "quiz"; phrase: string; quiz: QuizQuestion[] }
  | { kind: "password"; phrase: string }
  | { kind: "import" };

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

/** Asks for 3 random word positions. A wrong pick locks the check; Back shows the phrase and the next try uses new positions. */
function PhraseQuiz({ quiz, onBack, onPassed }: { quiz: QuizQuestion[]; onBack: () => void; onPassed: () => void }) {
  const [picks, setPicks] = useState<Record<number, string>>({});
  const wrong = quiz.find((q) => picks[q.position] !== undefined && !quizPickCorrect(q, picks[q.position]));
  const allRight = quiz.every((q) => picks[q.position] !== undefined && quizPickCorrect(q, picks[q.position]));

  return (
    <>
      <h2 className="mt-3 text-2xl font-semibold">Check your recovery phrase</h2>
      <p className="mt-2 text-sm text-pretty text-muted">Tap the right word for each position, using what you wrote down.</p>
      <div className="mt-4 space-y-4">
        {quiz.map((q) => {
          const pick = picks[q.position];
          const done = pick !== undefined;
          return (
            <section key={q.position} data-quiz-position={q.position} className="rounded-card border border-[#e0b86a]/30 bg-surface p-3">
              <p className="font-mono text-xs tracking-[0.18em] text-[#e0b86a] uppercase">Word #{q.position}</p>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {q.options.map((opt) => {
                  const picked = pick === opt;
                  const right = picked && quizPickCorrect(q, opt);
                  return (
                    <button
                      key={opt}
                      type="button"
                      disabled={done || !!wrong}
                      onClick={() => setPicks((p) => ({ ...p, [q.position]: opt }))}
                      aria-pressed={picked}
                      className={`h-11 rounded-control border px-1 font-mono text-sm ${
                        right ? "border-emerald-400 bg-emerald-400/10 text-emerald-300" : picked ? "border-danger bg-danger/10 text-danger" : "border-line bg-bg text-fg"
                      } ${!picked && (done || wrong) ? "opacity-40" : ""}`}
                    >
                      {opt}
                    </button>
                  );
                })}
              </div>
              {done && !quizPickCorrect(q, pick) ? <p className="mt-2 text-sm text-danger" role="alert">{quizWrongMessage(q.position)}</p> : null}
            </section>
          );
        })}
      </div>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <GhostButton onClick={onBack}>Back to phrase</GhostButton>
        <PrimaryButton disabled={!allRight} onClick={onPassed}>
          Continue
        </PrimaryButton>
      </div>
    </>
  );
}

function Setup({ onCreated }: { onCreated: (record: VaultRecord, kp: Keypair) => void }) {
  const [step, setStep] = useState<SetupStep>({ kind: "choose" });
  const [saved, setSaved] = useState(false);
  const [secretInput, setSecretInput] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function finish(raw: { kind: "mnemonic"; phrase: string } | { kind: "import"; input: string }) {
    setError(null);
    const pwError = checkPassword(password, confirm);
    if (pwError) return setError(pwError);
    setBusy(true);
    try {
      const secret = raw.kind === "mnemonic" ? { kind: "mnemonic" as const, phrase: raw.phrase } : parseImport(raw.input);
      const { record, keypair } = await createVaultRecord(secret, password);
      writeVault(record);
      setPassword("");
      setConfirm("");
      setSecretInput("");
      onCreated(record, keypair);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't create the wallet.");
    } finally {
      setBusy(false);
    }
  }

  const passwordFields = (
    <>
      <Field label={`Password (at least ${MIN_PASSWORD} characters)`}>
        <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} />
      </Field>
      <Field label="Confirm password">
        <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={inputCls} />
      </Field>
      <p className="mt-2 text-xs text-muted">The password unlocks the wallet on this device. It can't be reset: if you forget it, import your recovery phrase again.</p>
    </>
  );

  return (
    <div>
      <PageBar title={TITLE} />
      <div className="px-5 pt-5 pb-10">
        <MainnetBadge />
        {step.kind === "choose" ? (
          <>
            <h2 className="mt-3 text-2xl font-semibold text-balance">Set up your mainnet wallet</h2>
            <p className="mt-2 text-sm text-pretty text-muted">Create a new wallet with a 12-word recovery phrase, or import one you already have.</p>
            <div className="mt-6 space-y-3">
              <PrimaryButton
                onClick={() => {
                  setSaved(false);
                  setStep({ kind: "phrase", phrase: newMnemonic() });
                }}
              >
                Create new wallet
              </PrimaryButton>
              <GhostButton onClick={() => setStep({ kind: "import" })}>Import phrase or private key</GhostButton>
            </div>
          </>
        ) : null}

        {step.kind === "phrase" ? (
          <>
            <h2 className="mt-3 text-2xl font-semibold">Write down your recovery phrase</h2>
            <p className="mt-2 text-sm text-pretty text-muted">
              These 12 words are the only way to restore this wallet. Write them on paper in order. Never share them or type them into a website. This is the only time they're shown.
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
              <GhostButton onClick={() => setStep({ kind: "choose" })}>Cancel</GhostButton>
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
            <h2 className="mt-3 text-2xl font-semibold">Choose a password</h2>
            {passwordFields}
            {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
            <div className="mt-5 grid grid-cols-2 gap-2">
              <GhostButton disabled={busy} onClick={() => setStep({ kind: "choose" })}>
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
            <h2 className="mt-3 text-2xl font-semibold">Import a wallet</h2>
            <Field label="Recovery phrase (12 or 24 words) or base58 private key">
              <textarea
                value={secretInput}
                onChange={(e) => setSecretInput(e.target.value)}
                rows={3}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="w-full rounded-control border border-line bg-bg px-3 py-2 font-mono text-[16px] outline-none focus:border-[#e0b86a]/70"
              />
            </Field>
            <p className="mt-1 text-xs text-muted">Phrases use the standard Solana path (m/44'/501'/0'/0'), the same as Phantom and Solflare.</p>
            {passwordFields}
            {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
            <div className="mt-5 grid grid-cols-2 gap-2">
              <GhostButton disabled={busy} onClick={() => setStep({ kind: "choose" })}>
                Cancel
              </GhostButton>
              <PrimaryButton disabled={busy || !secretInput.trim()} onClick={() => void finish({ kind: "import", input: secretInput })}>
                {busy ? "Encrypting…" : "Import"}
              </PrimaryButton>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

/* ---------------- unlock / remove ---------------- */

function Unlock({ vault, onUnlocked, onRemoved }: { vault: VaultRecord; onUnlocked: (kp: Keypair) => void; onRemoved: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function unlock() {
    setBusy(true);
    setError(null);
    try {
      const kp = await unlockVaultRecord(vault, password);
      setPassword("");
      onUnlocked(kp);
    } catch (e) {
      setError(e instanceof WrongPasswordError ? "Wrong password." : e instanceof Error ? e.message : "Couldn't unlock.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <PageBar title={TITLE} />
      <div className="px-5 pt-5 pb-10">
        <Engraved>
          <MainnetBadge />
          <p className="mt-3 flex items-center gap-2 text-lg font-semibold">
            <Lock className="size-4 text-[#e0b86a]" aria-hidden /> Locked
          </p>
          <p className="mt-1 font-mono text-xs text-muted">{shortAddr(vault.address)}</p>
        </Engraved>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void unlock();
          }}
        >
          <Field label="Password">
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} />
          </Field>
          {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}
          <div className="mt-4">
            <PrimaryButton type="submit" disabled={busy || !password}>
              {busy ? "Unlocking…" : "Unlock"}
            </PrimaryButton>
          </div>
        </form>
        <p className="mt-4 text-xs text-pretty text-muted">The wallet locks after 15 minutes without use, and every time the app reloads.</p>
        <RemoveWallet onRemoved={onRemoved} hint="Forgot the password? Remove the wallet here, then import your recovery phrase again." />
      </div>
    </div>
  );
}

function RemoveWallet({ onRemoved, hint }: { onRemoved: () => void; hint?: string }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  if (!open)
    return (
      <div className="mt-10 text-center">
        {hint ? <p className="mb-2 text-xs text-muted">{hint}</p> : null}
        <button type="button" onClick={() => setOpen(true)} className="text-xs text-danger">
          Remove wallet from this device
        </button>
      </div>
    );
  return (
    <div className="mt-8 rounded-card border border-danger/60 p-4">
      <p className="text-sm font-semibold text-danger">Remove wallet from this device</p>
      <p className="mt-1 text-xs text-pretty text-muted">
        This deletes the encrypted key from this device. Any SOL stays on the blockchain, but you can only get it back with your recovery phrase or private key. Type {REMOVE_CONFIRM_WORD} to confirm.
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
        <DangerButton
          disabled={!removeConfirmed(typed)}
          onClick={() => {
            removeVaultFromDevice();
            onRemoved();
          }}
        >
          Remove
        </DangerButton>
      </div>
    </div>
  );
}

/* ---------------- 3. wallet ---------------- */

function QrSvg({ value }: { value: string }) {
  const qr = useMemo(() => encode(value, { ecc: "M", border: 2 }), [value]);
  const path = useMemo(() => {
    let d = "";
    qr.data.forEach((row, y) => row.forEach((on, x) => (on ? (d += `M${x} ${y}h1v1h-1z`) : null)));
    return d;
  }, [qr]);
  return (
    <svg viewBox={`0 0 ${qr.size} ${qr.size}`} className="size-52 rounded-lg bg-[#f6f0e3]" shapeRendering="crispEdges" role="img" aria-label="Address QR code">
      <path d={path} fill="#15130f" />
    </svg>
  );
}

function WalletScreen({ vault, keypair, onRemoved }: { vault: VaultRecord; keypair: Keypair; onRemoved: () => void }) {
  const setToast = useVela((state) => state.setToast);
  const address = keypair.publicKey.toBase58();
  const [balance, setBalance] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [txs, setTxs] = useState<MainnetTx[] | null>(null);
  const [txError, setTxError] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [sending, setSending] = useState(false);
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

  return (
    <div>
      <PageBar
        title={TITLE}
        right={
          <button type="button" aria-label="Lock wallet" onClick={lock} className="grid size-10 place-items-center text-muted active:text-fg">
            <Lock className="size-4" aria-hidden />
          </button>
        }
      />
      <div className="px-5 pt-4 pb-10">
        <Engraved>
          <div className="flex items-center justify-between">
            <MainnetBadge />
            <a href={solscanAccount(address)} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-muted">
              Solscan <ExternalLink className="size-3" aria-hidden />
            </a>
          </div>
          <div className="mt-3 flex items-end justify-between gap-3">
            <p className="text-3xl font-semibold tabular-nums">{balance === null ? (loading ? "…" : "—") : `${formatSol(balance)} SOL`}</p>
            <button
              type="button"
              aria-label="Refresh balance"
              disabled={loading}
              onClick={() => void refresh()}
              className="grid size-10 shrink-0 place-items-center rounded-full border border-[#e0b86a]/30 text-[#e0b86a] disabled:opacity-50"
            >
              <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden />
            </button>
          </div>
          <button type="button" onClick={copy} className="mt-1 flex items-center gap-1.5 font-mono text-xs text-muted active:text-fg">
            {shortAddr(address)} <Copy className="size-3" aria-hidden />
          </button>
          <p className="mt-2 text-[11px] text-muted">{vault.kind === "mnemonic" ? "Recovery-phrase wallet" : "Imported private key"} · encrypted on this device</p>
          <div className="mt-4 grid grid-cols-3 gap-2 whitespace-nowrap">
            <GhostButton onClick={() => setSending((s) => !s)} className="border-[#e0b86a]/40 px-2 text-[15px]">
              <Send className="mr-1 size-4 shrink-0" aria-hidden /> Send
            </GhostButton>
            <GhostButton onClick={() => setShowQr((s) => !s)} className="px-2 text-[15px]">
              <ArrowDownLeft className="mr-1 size-4 shrink-0" aria-hidden /> Receive
            </GhostButton>
            <GhostButton onClick={copy} className="px-2 text-[15px]">
              <Copy className="mr-1 size-4 shrink-0" aria-hidden /> Copy
            </GhostButton>
          </div>
        </Engraved>

        {error ? <p className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}

        {showQr ? (
          <div className="mt-4 flex flex-col items-center rounded-card border border-line bg-surface p-4">
            <QrSvg value={address} />
            <p className="mt-3 font-mono text-[11px] break-all text-center">{address}</p>
            <p className="mt-2 text-xs text-muted">Send only SOL on Solana mainnet to this address.</p>
            <div className="mt-3 w-full">
              <GhostButton onClick={copy}>
                <Copy className="mr-1 size-4" aria-hidden /> Copy address
              </GhostButton>
            </div>
          </div>
        ) : null}

        {sending ? (
          <SendPanel
            address={address}
            balance={balance}
            rentMin={rentMin}
            onClose={() => setSending(false)}
            onFinished={() => {
              setSending(false);
              void refresh();
            }}
            onDone={() => {
              void refresh();
              window.setTimeout(() => void refresh(), 4000);
            }}
          />
        ) : null}

        <p className="mt-4 flex items-start gap-2 rounded-control border border-line px-3 py-3 text-xs text-pretty text-muted">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-[#e0b86a]" aria-hidden />
          <span>Your recovery phrase is your backup. Deleting the Home Screen app or clearing Safari data removes this wallet from this device.</span>
        </p>
        <p className="mt-2 rounded-control border border-line px-3 py-3 text-xs text-muted">
          Beta: send and receive SOL only, up to {MAINNET_BETA_CAP_SOL} SOL per send. Swaps on mainnet coming soon.
        </p>

        <div className="mt-8">
          <SectionLabel>Recent activity</SectionLabel>
          {txs === null ? (
            <p className="mt-3 text-sm text-muted">{txError ? "Couldn't load activity. Tap refresh, or check Solscan." : "Loading…"}</p>
          ) : txs.length === 0 ? (
            <p className="mt-3 text-sm text-muted">No transactions yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-line rounded-control border border-line">
              {txs.map((tx) => (
                <li key={tx.signature}>
                  <a href={solscanTx(tx.signature)} target="_blank" rel="noreferrer" className="flex items-center justify-between px-3 py-3 text-sm">
                    <span className="font-mono text-xs">{shortAddr(tx.signature)}</span>
                    <span className={`flex items-center gap-1 text-xs ${tx.ok ? "text-muted" : "text-danger"}`}>
                      {tx.ok
                        ? tx.at
                          ? new Date(tx.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
                          : "Confirmed"
                        : "Failed"}
                      <ExternalLink className="size-3" aria-hidden />
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>

        <RemoveWallet onRemoved={onRemoved} />
      </div>
    </div>
  );
}

/* ---------------- 4. send ---------------- */

type Stage =
  | { kind: "form" }
  | { kind: "preparing" }
  | { kind: "confirm"; p: Prepared; to: string; lamports: number; remaining: number; all: boolean }
  | { kind: "sending"; sig: string | null }
  | { kind: "done"; sig: string };

const THUMB_PX = 52;

/**
 * Swipe-to-confirm: drag the gold thumb to the end (90%+ of its travel) to sign and send.
 * Releasing early snaps back. Enter or Space confirms for keyboard and screen-reader users.
 * Fires at most once per mount.
 */
function SwipeToSend({ label, disabled, onConfirm }: { label: string; disabled: boolean; onConfirm: () => void }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; id: number } | null>(null);
  const fired = useRef(false);
  const [progress, setProgress] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [done, setDone] = useState(false);
  const inactive = disabled || done;

  function fire() {
    if (fired.current || disabled) return;
    fired.current = true;
    setDone(true);
    setProgress(1);
    try {
      navigator.vibrate?.(20);
    } catch {
      /* no haptics (iOS Safari) */
    }
    onConfirm();
  }

  function progressAt(clientX: number): number {
    const width = trackRef.current?.getBoundingClientRect().width ?? 0;
    return swipeProgress(clientX - (start.current?.x ?? clientX), width - 8, THUMB_PX);
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (inactive || (e.pointerType === "mouse" && e.button !== 0)) return;
    start.current = { x: e.clientX, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  }
  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!start.current || start.current.id !== e.pointerId || inactive) return;
    setProgress(progressAt(e.clientX));
  }
  function onPointerEnd(e: ReactPointerEvent<HTMLDivElement>) {
    if (!start.current || start.current.id !== e.pointerId) return;
    const p = progressAt(e.clientX);
    start.current = null;
    setDragging(false);
    if (e.type === "pointerup" && swipeConfirms(p)) fire();
    else setProgress(0);
  }
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fire();
    }
  }

  return (
    <div
      ref={trackRef}
      role="button"
      tabIndex={inactive ? -1 : 0}
      aria-label={done ? "Sending" : label}
      aria-disabled={inactive}
      data-swipe-progress={progress.toFixed(2)}
      onKeyDown={onKeyDown}
      className={`relative h-[60px] w-full overflow-hidden rounded-full border border-[#e0b86a]/40 bg-[#100e0b] outline-none select-none focus-visible:ring-2 focus-visible:ring-[#e0b86a]/70 ${
        disabled ? "opacity-45" : ""
      }`}
      style={{ touchAction: "pan-y", boxShadow: "inset 0 2px 6px rgb(0 0 0 / 0.55), inset 0 -1px 0 rgb(224 184 106 / 0.12)" }}
    >
      <span
        aria-hidden
        className="absolute inset-y-0 left-0 rounded-full"
        style={{
          width: `calc(${THUMB_PX + 8}px + (100% - ${THUMB_PX + 8}px) * ${progress})`,
          background: "linear-gradient(90deg, rgb(224 184 106 / 0.08), rgb(224 184 106 / 0.28))",
          transition: dragging ? "none" : "width 220ms ease-out",
        }}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 flex items-center justify-center pl-10 text-sm font-semibold tracking-wide text-[#e0b86a]"
        style={{ opacity: done ? 1 : Math.max(0, 1 - progress * 1.6) }}
      >
        {done ? (
          <>
            <RefreshCw className="mr-2 size-4 animate-spin" aria-hidden /> Sending…
          </>
        ) : (
          "Swipe to send"
        )}
      </span>
      <div
        aria-hidden
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        className={`absolute top-[3px] grid place-items-center rounded-full text-[#15130f] ${inactive ? "" : "cursor-grab active:cursor-grabbing"}`}
        style={{
          width: THUMB_PX,
          height: THUMB_PX,
          left: `calc(3px + (100% - ${THUMB_PX + 8}px) * ${progress})`,
          transition: dragging ? "none" : "left 220ms ease-out",
          background: "linear-gradient(145deg, #f3d899 0%, #e0b86a 45%, #b48a3e 100%)",
          boxShadow: "0 2px 8px rgb(0 0 0 / 0.5), inset 0 1px 0 rgb(255 245 220 / 0.6), inset 0 -2px 3px rgb(90 64 20 / 0.45)",
          touchAction: "pan-y",
        }}
      >
        {done ? <Check className="size-5" /> : <ChevronsRight className="size-6" />}
      </div>
    </div>
  );
}

function SendPanel({
  address,
  balance,
  rentMin,
  onClose,
  onFinished,
  onDone,
}: {
  address: string;
  balance: number | null;
  rentMin: number;
  onClose: () => void;
  /** Done on the success screen: close the card and refresh the balance. */
  onFinished: () => void;
  onDone: () => void;
}) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [exists, setExists] = useState<boolean | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [error, setError] = useState<string | null>(null);
  const [fullTo, setFullTo] = useState(false);
  /** Set by "Send all"; cleared when the amount is edited. Review then re-reads the balance and the real fee. */
  const [sendAll, setSendAll] = useState(false);
  const sendingRef = useRef(false);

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
          p = await prepareTransfer(address, validTo, amt);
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

  async function send(p: Prepared) {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setError(null);
    setStage({ kind: "sending", sig: null });
    try {
      const sig = await signAndSend(p, (s) => setStage({ kind: "sending", sig: s }));
      setStage({ kind: "done", sig });
      onDone();
    } catch (e) {
      setError(errText(e));
      setStage({ kind: "form" });
      onDone();
    } finally {
      sendingRef.current = false;
    }
  }

  const overCapNow = lamports !== null && lamports > CAP_LAMPORTS;
  const reviewDisabled = !validTo || !check.ok || exists === null || stage.kind === "preparing";

  return (
    <div className="mt-4 rounded-card border border-[#e0b86a]/30 bg-surface p-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Send SOL</h3>
        <span className="font-mono text-[10px] tracking-widest text-[#e0b86a] uppercase">Mainnet</span>
      </div>

      {stage.kind === "form" || stage.kind === "preparing" ? (
        <>
          <Field label="Recipient">
            <input
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="Solana address"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className={`${inputCls} font-mono text-[14px]`}
            />
          </Field>
          {recipient && !recipient.ok ? <p className="mt-1.5 text-xs text-danger">{recipient.error}</p> : null}
          {validTo && exists === null ? <p className="mt-1.5 text-xs text-muted">Checking address…</p> : null}
          {validTo && exists === false ? (
            <p className="mt-1.5 text-xs text-amber-300">New address: it has never held SOL, so the first send must be at least {formatSol(rentMin)} SOL.</p>
          ) : null}

          <Field label="Amount (SOL)">
            <div className="flex gap-2">
              <input
                inputMode="decimal"
                value={amount}
                onChange={(e) => {
                  setSendAll(false);
                  setAmount(e.target.value.replace(/[^0-9.]/g, ""));
                }}
                placeholder="0.00"
                className={`${inputCls} tabular-nums`}
              />
              <button
                type="button"
                disabled={balance === null}
                aria-pressed={sendAll}
                onClick={() => {
                  if (balance === null) return;
                  setSendAll(true);
                  setAmount(lamportsToInput(sendAllLamports(balance, DEFAULT_FEE_LAMPORTS)));
                }}
                className={`h-12 shrink-0 rounded-control border px-3 text-sm font-semibold whitespace-nowrap disabled:opacity-40 ${
                  sendAll ? "border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "border-[#e0b86a]/50 text-[#e0b86a]"
                }`}
              >
                Send all
              </button>
            </div>
          </Field>
          <p className="mt-1.5 text-[11px] text-muted">
            {sendAll ? "Sends everything minus the network fee. This wallet ends at 0 SOL." : `Partial sends must leave at least ${formatSol(rentMin)} SOL, or use Send all.`}
          </p>

          {amount && !check.ok ? (
            <p className={`mt-2 text-xs ${overCapNow ? "font-semibold text-danger" : "text-danger"}`}>{check.reason}</p>
          ) : null}
          {error ? <p className="mt-2 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}

          <div className="mt-4 grid grid-cols-2 gap-2">
            <GhostButton onClick={onClose}>Cancel</GhostButton>
            <PrimaryButton disabled={reviewDisabled} onClick={() => void review()}>
              {stage.kind === "preparing" ? "Simulating…" : overCapNow ? "Over limit" : "Review"}
            </PrimaryButton>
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
                <button type="button" onClick={() => setFullTo((v) => !v)} className="font-mono text-xs break-all text-fg">
                  {fullTo ? stage.to : shortAddr(stage.to)}
                </button>
                {!fullTo ? <span className="block text-[10px] text-muted">Tap to see the full address</span> : null}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Network fee</dt>
              <dd className="tabular-nums">{formatSol(stage.p.feeLamports)} SOL</dd>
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
          <p className="mt-2 text-xs text-muted">Real SOL. Final once sent; it can't be reversed.</p>
          <div className="mt-3">
            <SwipeToSend
              label={`Swipe to send ${formatSol(stage.lamports)} SOL. Press Enter or Space to send.`}
              disabled={!stage.p.sim.ok || overCap(stage.lamports)}
              onConfirm={() => void send(stage.p)}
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
            <a href={solscanTx(stage.sig)} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs text-[#e0b86a]">
              View on Solscan <ExternalLink className="size-3" aria-hidden />
            </a>
          ) : null}
        </div>
      ) : null}

      {stage.kind === "done" ? (
        <div className="mt-3">
          <p className="flex items-center gap-2 text-sm font-medium" style={{ color: GOLD }}>
            <Check className="size-4" aria-hidden /> Confirmed on mainnet
          </p>
          <a href={solscanTx(stage.sig)} target="_blank" rel="noreferrer" className="mt-2 flex items-center justify-between rounded-control border border-[#e0b86a]/50 px-3 py-2 text-sm">
            <span className="font-mono text-xs">{shortAddr(stage.sig)}</span>
            <span className="flex items-center gap-1 text-[#e0b86a]">
              Solscan <ExternalLink className="size-3" aria-hidden />
            </span>
          </a>
          <div className="mt-4">
            <PrimaryButton onClick={onFinished}>Done</PrimaryButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}
