// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet Recovery & security: Show private key / Show recovery phrase, and Change password.
 *
 * Export rules (real money):
 * - A warning with a checkbox first, then the SolPortal password typed right now, checked by actually
 *   decrypting the wallet (mainnet.revealActiveSecret). Being unlocked or Face ID is never enough.
 *   Wrong passwords are rate limited (5 tries, then 60 s) in mainnet-keyring.ts.
 * - The secret lives only in this component's state while it is on screen: blurred until held or
 *   tapped, hidden and dropped after 60 s, when the app goes to the background, or when the page
 *   unmounts (navigating away). Never logged, stored, put in the global store, or sent anywhere.
 * - Copy writes it to the clipboard and tries to clear the clipboard 60 s later (best effort: the
 *   browser may refuse while SolPortal is in the background).
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, Copy, Eye, EyeOff, KeyRound, ScrollText } from "lucide-react";
import { MIN_PASSWORD, WrongPasswordError, buildPhraseQuiz, checkPassword } from "@/lib/vela/mainnet-core";
import { clearBackupPending } from "@/lib/vela/backup-pending";
import { PhraseQuiz } from "@/components/vela/phrase-quiz";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { useVela } from "@/lib/vela/store";
import { PasswordMeter } from "@/components/vela/password-meter";
import { GhostButton, Overlay, PrimaryButton, SectionLabel } from "@/components/vela/ui";
import { PasswordField, PasswordUsername } from "@/components/vela/password-field";

export type RevealWhat = "key" | "phrase";

/** How long a revealed secret stays on screen, and how long a copied one stays on the clipboard. */
export const REVEAL_VISIBLE_MS = 60_000;
export const CLIPBOARD_CLEAR_MS = 60_000;

const WARNING = "Anyone with this key can take all your funds. SolPortal will never ask for it.";

const inputCls =
  "mt-1 h-12 w-full rounded-control border border-line bg-bg px-3 text-base outline-none focus:border-[#e0b86a]";

/** One timer for the whole app, so leaving the page doesn't cancel the clipboard clear. Holds no secret. */
let clipboardTimer: number | null = null;
function scheduleClipboardClear(): void {
  if (clipboardTimer !== null) window.clearTimeout(clipboardTimer);
  clipboardTimer = window.setTimeout(() => {
    clipboardTimer = null;
    void navigator.clipboard?.writeText("").catch(() => undefined);
  }, CLIPBOARD_CLEAR_MS);
}

function lockText(ms: number): string {
  return `Too many wrong passwords. Try again in ${Math.max(1, Math.ceil(ms / 1000))} seconds.`;
}

/** Export buttons for the active Mainnet Wallet. `hasPhrase`: created or imported from a recovery phrase. */
export function RevealSecretCard({ hasPhrase, address }: { hasPhrase: boolean; address: string | null }) {
  const [open, setOpen] = useState<{ what: RevealWhat; address: string | null } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  // A wallet switch while the flow is open closes it (the secret belongs to the old wallet).
  const flow = open && open.address === address ? open.what : null;
  return (
    <div className="mt-5 rounded-card border border-danger/40 bg-surface p-4" data-testid="mainnet-export">
      <SectionLabel>Export</SectionLabel>
      <p className="mt-2 text-sm text-pretty text-muted">
        Move this wallet to Phantom, Solflare or another wallet. You&apos;ll need your SolPortal password. Never paste it into a website or share it with anyone.
      </p>
      <div className={`mt-3 grid gap-2 ${hasPhrase ? "grid-cols-2" : "grid-cols-1"}`}>
        <GhostButton className="h-11 text-sm" onClick={() => setOpen({ what: "key", address })}>
          <KeyRound className="mr-1.5 size-4" aria-hidden /> Show private key
        </GhostButton>
        {hasPhrase ? (
          <GhostButton className="h-11 text-sm" onClick={() => setOpen({ what: "phrase", address })}>
            <ScrollText className="mr-1.5 size-4" aria-hidden /> Show recovery phrase
          </GhostButton>
        ) : null}
      </div>
      {flow ? <RevealFlow what={flow} onClose={close} /> : null}
    </div>
  );
}

type Shown = { what: RevealWhat; value: string };

/**
 * "Back up now" from Home, for a wallet created with "Skip for now": the same warning and password as
 * Show recovery phrase, then the words, then the 3-word check. Passing it clears the Home banner.
 */
export function BackupNowFlow({ address, onClose }: { address: string; onClose: () => void }) {
  const setToast = useVela((state) => state.setToast);
  return (
    <RevealFlow
      what="phrase"
      onClose={onClose}
      onBackedUp={() => {
        clearBackupPending(address);
        setToast("Wallet backed up");
        onClose();
      }}
    />
  );
}

function RevealFlow({ what, onClose: closeFlow, onBackedUp }: { what: RevealWhat; onClose: () => void; onBackedUp?: () => void }) {
  const cancelToHome = useVela((state) => state.cancelToHome);
  const onClose = useCallback(() => { closeFlow(); cancelToHome(); }, [closeFlow, cancelToHome]);
  const [stage, setStage] = useState<"warn" | "password">("warn");
  const [agreed, setAgreed] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockedMs, setLockedMs] = useState(0);
  const [shown, setShown] = useState<Shown | null>(null);
  const [quiz, setQuiz] = useState<ReturnType<typeof buildPhraseQuiz> | null>(null);
  const label = what === "key" ? "private key" : "recovery phrase";

  // Close (and drop whatever is in state) when the app goes to the background or the page is left.
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === "hidden") onClose();
    };
    const leave = () => onClose();
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
    };
  }, [onClose]);

  // Lockout countdown, read from the guard so a reload doesn't reset it.
  useEffect(() => {
    if (stage !== "password") return;
    let live = true;
    const read = () =>
      void loadMainnet()
        .then((m) => {
          if (live) setLockedMs(m.passwordLockRemainingMs());
        })
        .catch(() => undefined);
    read();
    const id = window.setInterval(read, 1000);
    return () => {
      live = false;
      window.clearInterval(id);
    };
  }, [stage]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || lockedMs > 0) return;
    setBusy(true);
    setError(null);
    const typed = password;
    setPassword("");
    try {
      const m = await loadMainnet();
      const revealed = await m.revealActiveSecret(typed);
      const value = what === "phrase" ? revealed.phrase : revealed.privateKey;
      if (!value) throw new Error("This wallet wasn't made from a recovery phrase. Show its private key instead.");
      setShown({ what, value });
    } catch (e) {
      if (e instanceof Error && e.name === "PasswordLockedError") {
        const ms = (e as Error & { retryInMs?: number }).retryInMs ?? 60_000;
        setLockedMs(ms);
        setError(lockText(ms));
      } else if (e instanceof WrongPasswordError) {
        const left = (e as WrongPasswordError & { triesLeft?: number }).triesLeft;
        setError(typeof left === "number" ? `Wrong password. ${left} ${left === 1 ? "try" : "tries"} left before a 60-second wait.` : "Wrong password.");
      } else {
        setError(await mainnetErrText(e));
      }
    } finally {
      setBusy(false);
    }
  }

  if (shown && quiz && onBackedUp) {
    return (
      <Overlay label="Check your recovery phrase" onClose={onClose}>
        <div data-testid="backup-quiz">
          <PhraseQuiz key={quiz.map((q) => q.position).join(",")} quiz={quiz} onBack={() => setQuiz(null)} onPassed={onBackedUp} />
        </div>
      </Overlay>
    );
  }
  if (shown) return <SecretView shown={shown} onDone={onClose} onSaved={onBackedUp ? () => setQuiz(buildPhraseQuiz(shown.value)) : undefined} />;

  return (
    <Overlay label={`Show ${label}`} onClose={onClose}>
      {stage === "warn" ? (
        <div data-testid="export-warning">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full border border-danger/50 bg-danger/10 text-danger">
              <AlertTriangle className="size-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="text-lg font-semibold">Show your {label}?</p>
              <p className="mt-1 text-sm text-pretty text-muted">
                It is the master key to this wallet. Make sure nobody can see your screen, and never type or paste it into a website.
              </p>
            </div>
          </div>
          <label className="mt-4 flex items-start gap-3 rounded-control border border-danger/40 p-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[#e0b86a]" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            <span className="text-pretty">{WARNING}</span>
          </label>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <GhostButton onClick={onClose}>Cancel</GhostButton>
            <PrimaryButton disabled={!agreed} onClick={() => setStage("password")}>
              Continue
            </PrimaryButton>
          </div>
        </div>
      ) : (
        <form method="post" onSubmit={(e) => void submit(e)} data-testid="export-password">
          <p className="text-lg font-semibold">Enter your SolPortal password</p>
          <p className="mt-1 text-sm text-pretty text-muted">Needed every time, even while SolPortal is unlocked. Face ID can&apos;t be used to show your {label}.</p>
          <label className="mt-3 block text-sm">
            <span className="text-muted">Password</span>
            <PasswordField
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy || lockedMs > 0}
              className={inputCls}
            />
          </label>
          {lockedMs > 0 ? (
            <p className="mt-2 text-sm text-danger" role="alert">
              {lockText(lockedMs)}
            </p>
          ) : error ? (
            <p className="mt-2 text-sm text-danger" role="alert">
              {error}
            </p>
          ) : null}
          <div className="mt-4 grid grid-cols-2 gap-2">
            <GhostButton type="button" onClick={onClose}>
              Cancel
            </GhostButton>
            <PrimaryButton type="submit" disabled={busy || !password || lockedMs > 0}>
              {busy ? "Checking…" : `Show ${what === "key" ? "key" : "phrase"}`}
            </PrimaryButton>
          </div>
        </form>
      )}
    </Overlay>
  );
}

function SecretView({ shown, onDone, onSaved }: { shown: Shown; onDone: () => void; onSaved?: () => void }) {
  const setToast = useVela((state) => state.setToast);
  const [held, setHeld] = useState(false);
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState(Math.round(REVEAL_VISIBLE_MS / 1000));
  const until = useRef(Date.now() + REVEAL_VISIBLE_MS);
  const visible = held || open;

  // Auto-hide after 60 s: the parent unmounts this view and the secret leaves React state.
  useEffect(() => {
    const id = window.setInterval(() => {
      const ms = until.current - Date.now();
      if (ms <= 0) onDone();
      else setLeft(Math.ceil(ms / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, [onDone]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(shown.value);
      scheduleClipboardClear();
      setToast(`Copied. SolPortal will try to clear the clipboard in ${CLIPBOARD_CLEAR_MS / 1000} seconds.`);
    } catch {
      setToast("Couldn't copy. Hold to reveal and write it down instead.");
    }
  }

  const words = shown.what === "phrase" ? shown.value.split(" ") : null;
  const label = shown.what === "key" ? "Private key" : "Recovery phrase";
  return (
    <Overlay label={label} onClose={onDone}>
      <div data-testid="export-secret">
        <div className="flex items-center justify-between gap-3">
          <p className="text-lg font-semibold">{label}</p>
          <span className="font-mono text-xs text-muted tabular-nums">Hides in {left}s</span>
        </div>
        <p className="mt-1 text-xs text-pretty text-muted">
          {shown.what === "key" ? "Base58, 64 bytes. Import it in Phantom or Solflare as a private key." : "Write the words down in order, on paper. Anyone with them controls this wallet."}
        </p>
        <div
          role="button"
          tabIndex={0}
          aria-label={visible ? `${label} shown` : `Hold to reveal ${label.toLowerCase()}`}
          onPointerDown={() => setHeld(true)}
          onPointerUp={() => setHeld(false)}
          onPointerLeave={() => setHeld(false)}
          onPointerCancel={() => setHeld(false)}
          onContextMenu={(e) => e.preventDefault()}
          className="relative mt-3 rounded-control border border-danger/40 bg-bg p-3 select-none [-webkit-touch-callout:none]"
        >
          <div className={visible ? "" : "pointer-events-none blur-md"} aria-hidden={!visible}>
            {words ? (
              <ol className="grid grid-cols-3 gap-1.5">
                {words.map((word, index) => (
                  <li key={index} className="rounded-md border border-line px-1.5 py-1 text-sm">
                    <span className="mr-1 font-mono text-[10px] text-muted">{index + 1}</span>
                    {word}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="font-mono text-sm break-all">{shown.value}</p>
            )}
          </div>
          {visible ? null : (
            <span className="absolute inset-0 grid place-items-center text-sm font-medium text-fg">Hold to reveal</span>
          )}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <GhostButton className="h-11 text-sm" onClick={() => setOpen((v) => !v)}>
            {open ? <EyeOff className="mr-1.5 size-4" aria-hidden /> : <Eye className="mr-1.5 size-4" aria-hidden />}
            {open ? "Hide" : "Tap to reveal"}
          </GhostButton>
          <GhostButton className="h-11 text-sm" onClick={() => void copy()}>
            <Copy className="mr-1.5 size-4" aria-hidden /> Copy
          </GhostButton>
        </div>
        <p className="mt-3 flex items-start gap-1.5 text-xs text-pretty text-danger">
          <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden /> {WARNING}
        </p>
        <div className="mt-3">
          {onSaved ? <PrimaryButton onClick={onSaved}>I wrote it down</PrimaryButton> : <PrimaryButton onClick={onDone}>Done</PrimaryButton>}
        </div>
      </div>
    </Overlay>
  );
}

/** Change the SolPortal password: the current one unwraps the master key, the new one re-wraps it. */
export function ChangePasswordCard({ keyring }: { keyring: boolean }) {
  const setToast = useVela((state) => state.setToast);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function reset() {
    setOpen(false);
    setCurrent("");
    setNext("");
    setConfirm("");
    setError(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const bad = checkPassword(next, confirm);
    if (bad) return setError(bad);
    if (!current) return setError("Enter your current password.");
    setBusy(true);
    try {
      await (await loadMainnet()).changeAppPassword(current, next);
      reset();
      setToast("SolPortal password changed");
    } catch (e) {
      if (e instanceof WrongPasswordError) {
        const left = (e as WrongPasswordError & { triesLeft?: number }).triesLeft;
        setError(typeof left === "number" ? `That isn't your current password. ${left} ${left === 1 ? "try" : "tries"} left.` : "That isn't your current password.");
      } else setError(await mainnetErrText(e));
      setCurrent("");
    } finally {
      setBusy(false);
    }
  }

  if (!keyring) {
    return <p className="mt-2 text-xs text-pretty text-muted">Unlock your wallet once to set your SolPortal password; then you can change it here.</p>;
  }
  if (!open) {
    return (
      <GhostButton className="mt-2" data-change-password-open onClick={() => setOpen(true)}>
        <KeyRound className="mr-1.5 size-4" aria-hidden /> Change password
      </GhostButton>
    );
  }
  return (
    <form method="post" onSubmit={(e) => void save(e)} className="mt-3 rounded-card border border-line bg-surface p-4" data-testid="change-password">
      <PasswordUsername />
      <p className="font-semibold">Change SolPortal password</p>
      <label className="mt-3 block text-sm">
        <span className="text-muted">Current password</span>
        <PasswordField name="current-password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={inputCls} />
      </label>
      <label className="mt-3 block text-sm">
        <span className="text-muted">New password (at least {MIN_PASSWORD} characters)</span>
        <PasswordField name="new-password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={inputCls} />
      </label>
      <PasswordMeter password={next} />
      <label className="mt-3 block text-sm">
        <span className="text-muted">Confirm new password</span>
        <PasswordField name="confirm-password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={inputCls} />
      </label>
      {error ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <GhostButton type="button" disabled={busy} onClick={reset}>
          Cancel
        </GhostButton>
        <PrimaryButton type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </PrimaryButton>
      </div>
      <p className="mt-2 text-[11px] text-pretty text-muted">Unlocks every wallet on this device. Safari Face ID stays on; Telegram Face ID turns off and can be turned back on after. Old per-wallet backup copies keep their old passwords.</p>
    </form>
  );
}
