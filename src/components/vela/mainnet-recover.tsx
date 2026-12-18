// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, KeyRound, ScanFace } from "lucide-react";
import { checkPassword, MIN_PASSWORD, type StoredSecret } from "@/lib/vela/mainnet-core";
import { faceIdErrText } from "@/lib/vela/mainnet-faceid";
import { shortAddr } from "@/lib/vela/format";
import { chunkErrorText } from "@/lib/vela/chunk-reload";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { PasswordMeter } from "@/components/vela/password-meter";
import { RECOVER_UNAVAILABLE_TEXT, recoverStep1Text, type RecoverContext } from "@/components/vela/mainnet-recover-text";
import { PasswordField, PasswordUsername } from "@/components/vela/password-field";

type Mainnet = Awaited<ReturnType<typeof loadMainnet>>;
type Mode = "phrase" | "key";
type Info = NonNullable<ReturnType<Mainnet["recoveryInfo"]>>;

const CONFIRM_WORD = "REMOVE";

const inputCls = "h-12 w-full rounded-control border border-line bg-bg px-3 text-[16px] outline-none focus:border-[#e0b86a]/70";

function errMsg(err: unknown, fallback: string): string {
  return chunkErrorText(err) ?? (err instanceof Error ? err.message : fallback);
}

/**
 * "Forgot password?" on the Mainnet unlock screen and on Add mainnet wallet (context "add"). Step 1: the active wallet's recovery phrase or
 * private key, checked (same derivation as Import) against the wallet's address. Step 2: a new
 * SolPortal password (same rules as creating one).
 * - Face ID on: one Face ID tap recovers the master key, so every wallet and Face ID stay as they are.
 * - Otherwise: a new master key. Other wallets won't open with the new password; the user sees how
 *   many and must type REMOVE (see recoverKeyringWithSecret).
 * The phrase/key lives in this component only (a ref, never rendered back, never stored or logged)
 * and is dropped on success, Cancel and unmount.
 */
export function ForgotPassword({
  onDone,
  onCancel,
  onBusyChange,
  context = "unlock",
}: {
  onDone: (message: string) => void;
  onCancel: () => void;
  /** Told when a reset starts and ends (and false on unmount), so the host can hold its own Back while it runs. */
  onBusyChange?: (busy: boolean) => void;
  /** add: opened from Add mainnet wallet, so step 1 also says it isn't the wallet being added. */
  context?: RecoverContext;
}) {
  const [info, setInfo] = useState<Info | null>(null);
  /** recoveryInfo() has been read; if info is still null there's no active wallet to reset against. */
  const [loaded, setLoaded] = useState(false);
  const [step, setStep] = useState<"enter" | "password">("enter");
  const [mode, setMode] = useState<Mode>("phrase");
  const [input, setInput] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [removeText, setRemoveText] = useState("");
  const [useFace, setUseFace] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const secretRef = useRef<StoredSecret | null>(null);
  /** Loaded up front so the Face ID tap calls WebAuthn with nothing awaited first (Safari). */
  const mainnetRef = useRef<Mainnet | null>(null);

  useEffect(() => {
    let live = true;
    void loadMainnet().then((m) => {
      mainnetRef.current = m;
      if (!live) return;
      const i = m.recoveryInfo();
      setInfo(i);
      setUseFace(Boolean(i?.faceIdCanKeepAll));
      setLoaded(true);
    });
    return () => {
      live = false;
      secretRef.current = null;
    };
  }, []);

  const busyChangeRef = useRef(onBusyChange);
  busyChangeRef.current = onBusyChange;
  useEffect(() => {
    busyChangeRef.current?.(busy);
  }, [busy]);
  useEffect(() => () => busyChangeRef.current?.(false), []);

  function clearAll() {
    secretRef.current = null;
    setInput("");
    setNext("");
    setConfirm("");
    setRemoveText("");
  }

  function cancel() {
    clearAll();
    setError(null);
    onCancel();
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!input.trim() || busy) return;
    setError(null);
    try {
      const m = mainnetRef.current ?? (await loadMainnet());
      secretRef.current = m.verifyRecoveryForActive(input, mode);
      setInput("");
      setStep("password");
    } catch (err) {
      secretRef.current = null;
      setError(errMsg(err, "That couldn't be read."));
    }
  }

  function finished(out: { kept: number; removed: number; faceIdOff: boolean }, viaFace: boolean) {
    clearAll();
    setBusy(false);
    if (viaFace) return onDone("Password reset. All your wallets and Face ID stay as they were.");
    const parts = ["Password reset."];
    if (out.removed) parts.push(`${out.removed} wallet${out.removed > 1 ? "s were" : " was"} removed; import ${out.removed > 1 ? "their" : "its"} recovery phrase to add ${out.removed > 1 ? "them" : "it"} back.`);
    if (out.kept) parts.push(`${out.kept} wallet${out.kept > 1 ? "s" : ""} will ask for ${out.kept > 1 ? "their" : "its"} old password once.`);
    if (out.faceIdOff) parts.push("Face ID is off; turn it on again from More.");
    onDone(parts.join(" "));
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !info) return;
    const secret = secretRef.current;
    if (!secret) {
      setStep("enter");
      return setError("Enter your recovery phrase or private key again.");
    }
    const pwError = checkPassword(next, confirm);
    if (pwError) return setError(pwError);
    const m = mainnetRef.current;
    if (!m) return;
    setError(null);
    if (useFace && info.faceIdCanKeepAll) {
      // navigator.credentials.get() runs synchronously inside this call, still within the tap.
      const call = m.recoverWithFaceIdNow(secret, mode, next);
      setBusy(true);
      void call.then(
        (out) => finished(out, true),
        (err: unknown) => {
          setBusy(false);
          setError(err instanceof m.RecoveryMismatchError ? err.message : faceIdErrText(err));
        },
      );
      return;
    }
    if (info.others.length > 0 && removeText !== CONFIRM_WORD) return setError(`Type ${CONFIRM_WORD} to continue.`);
    setBusy(true);
    void m.recoverWithSecret(secret, mode, next, removeText).then(
      (out) => finished(out, false),
      (err: unknown) => {
        setBusy(false);
        setError(errMsg(err, "Couldn't reset the password. Nothing was changed."));
      },
    );
  }

  if (!info) {
    if (!loaded) return null;
    return (
      <div data-testid="mainnet-forgot" data-step="unavailable">
        <p className="mt-3 flex items-center gap-2 font-semibold">
          <KeyRound className="size-4 shrink-0 text-[#e0b86a]" aria-hidden /> Reset your SolPortal password
        </p>
        <p data-testid="forgot-unavailable" role="alert" className="mt-1 text-xs text-pretty text-muted">
          {RECOVER_UNAVAILABLE_TEXT}
        </p>
        <button type="button" onClick={cancel} className="mt-3 h-10 w-full rounded-control border border-line text-sm">
          Cancel
        </button>
      </div>
    );
  }
  const kept = info.others.filter((o) => o.keepsOldCopy);
  const removed = info.others.filter((o) => !o.keepsOldCopy);
  const faceMode = useFace && info.faceIdCanKeepAll;
  const n = info.others.length;

  return (
    <div data-testid="mainnet-forgot" data-step={step}>
      <p className="mt-3 flex items-center gap-2 font-semibold">
        <KeyRound className="size-4 shrink-0 text-[#e0b86a]" aria-hidden /> Reset your SolPortal password
      </p>

      {step === "enter" ? (
        <form onSubmit={(e) => void verify(e)}>
          <p data-testid="forgot-current-wallet" className="mt-1 text-xs text-pretty text-muted">
            {recoverStep1Text(info.name, info.address, context)}
          </p>
          <div role="tablist" aria-label="Recover with" className="mt-3 grid grid-cols-2 gap-1 rounded-control border border-line bg-surface p-1 text-sm">
            {(["phrase", "key"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => {
                  setMode(m);
                  setInput("");
                  setError(null);
                }}
                className={`h-9 rounded-control ${mode === m ? "bg-[#e0b86a] font-semibold text-[#15130f]" : "text-muted"}`}
              >
                {m === "phrase" ? "Recovery phrase" : "Private key"}
              </button>
            ))}
          </div>
          <label className="mt-3 block">
            <span className="mb-1 block text-xs font-medium text-muted">{mode === "phrase" ? "12 or 24 words, in order" : "Base58 private key"}</span>
            <textarea
              aria-label={mode === "phrase" ? "Recovery phrase" : "Private key"}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              rows={mode === "phrase" ? 3 : 2}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              data-1p-ignore=""
              data-lpignore="true"
              className="w-full rounded-control border border-line bg-bg px-3 py-2 font-mono text-[16px] outline-none focus:border-[#e0b86a]/70"
            />
          </label>
          <button
            type="submit"
            disabled={!input.trim() || busy}
            className="mt-3 flex h-12 w-full items-center justify-center rounded-control bg-accent px-4 text-base font-semibold text-on-accent disabled:opacity-40"
          >
            Check
          </button>
        </form>
      ) : (
        <form method="post" onSubmit={submit}>
          <p className="mt-1 text-xs text-pretty text-[#7cc49a]">Matches {info.name} ({shortAddr(info.address)}). Choose a new password.</p>
          <PasswordUsername />
          <label className="mt-3 block">
            <span className="mb-1 block text-xs font-medium text-muted">New SolPortal password (at least {MIN_PASSWORD} characters)</span>
            <PasswordField name="new-password" autoComplete="new-password" aria-label="New SolPortal password" value={next} onChange={(e) => setNext(e.target.value)} className={inputCls} />
          </label>
          <PasswordMeter password={next} />
          <label className="mt-3 block">
            <span className="mb-1 block text-xs font-medium text-muted">Confirm new password</span>
            <PasswordField name="confirm-password" autoComplete="new-password" aria-label="Confirm new password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={inputCls} />
          </label>

          {faceMode ? (
            <div className="mt-3 rounded-control border border-line bg-surface p-3 text-xs text-pretty text-muted">
              <p className="flex items-center gap-2 font-semibold text-fg">
                <ScanFace className="size-4 text-[#e0b86a]" aria-hidden /> Confirm with Face ID
              </p>
              <p className="mt-1">
                Face ID is on, so {n > 0 ? `all ${n + 1} wallets` : "this wallet"} and Face ID keep working with the new password. Nothing else changes.
              </p>
              <button type="button" onClick={() => setUseFace(false)} className="mt-2 text-xs text-[#e0b86a] underline underline-offset-2">
                Can't use Face ID?
              </button>
            </div>
          ) : (
            <>
              {n > 0 ? (
                <div data-testid="recover-warning" role="alert" className="mt-3 rounded-control border border-danger/50 bg-danger/8 p-3 text-xs text-pretty">
                  <p className="flex items-center gap-2 font-semibold text-danger">
                    <AlertTriangle className="size-4" aria-hidden /> {n} other wallet{n > 1 ? "s" : ""} won't open with your new password
                  </p>
                  <p className="mt-1 text-muted">They're encrypted under the password you forgot, and this phrase only unlocks {info.name}.</p>
                  {kept.length > 0 ? (
                    <p className="mt-2 text-muted">
                      <span className="font-medium text-fg">{kept.length} stay{kept.length > 1 ? "" : "s"} on this device</span> and will ask for {kept.length > 1 ? "their" : "its"} own old password once:{" "}
                      {kept.map((o) => `${o.name} (${shortAddr(o.address)})`).join(", ")}.
                    </p>
                  ) : null}
                  {removed.length > 0 ? (
                    <p className="mt-2 text-muted">
                      <span className="font-medium text-danger">{removed.length} will be removed from this device</span> because {removed.length > 1 ? "they have" : "it has"} no other copy:{" "}
                      {removed.map((o) => `${o.name} (${shortAddr(o.address)})`).join(", ")}. Make sure you have {removed.length > 1 ? "their" : "its"} recovery phrase or private key to import {removed.length > 1 ? "them" : "it"} again. A locked copy stays on this device, but only the forgotten password opens it.
                    </p>
                  ) : null}
                  <label className="mt-3 block">
                    <span className="mb-1 block font-medium text-fg">Type {CONFIRM_WORD} to continue</span>
                    <input
                      value={removeText}
                      onChange={(e) => setRemoveText(e.target.value)}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      aria-label={`Type ${CONFIRM_WORD} to continue`}
                      className={inputCls}
                    />
                  </label>
                </div>
              ) : null}
              {info.faceIdOn ? (
                <p className="mt-2 text-[11px] text-pretty text-muted">Face ID unlock will be off after this; you can turn it on again from More.</p>
              ) : null}
            </>
          )}

          <button
            type="submit"
            disabled={busy || !next || !confirm || (!faceMode && n > 0 && removeText !== CONFIRM_WORD)}
            className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-control bg-accent px-4 text-base font-semibold text-on-accent disabled:opacity-40"
          >
            {faceMode ? <ScanFace className="size-5" aria-hidden /> : null}
            {busy ? (faceMode ? "Waiting for Face ID…" : "Resetting…") : faceMode ? "Confirm with Face ID" : "Reset password and unlock"}
          </button>
        </form>
      )}

      <button type="button" onClick={cancel} disabled={busy} className="mt-2 h-10 w-full rounded-control border border-line text-sm disabled:opacity-40">
        Cancel
      </button>
      {error ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
