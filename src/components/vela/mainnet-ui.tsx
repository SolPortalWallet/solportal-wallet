// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Check, ChevronsRight, Fingerprint, KeyRound, Lock, RefreshCw, ScanFace, ShieldCheck } from "lucide-react";
import { IDLE_LOCK_MIN, WrongPasswordError } from "@/lib/vela/mainnet-core";
import { createSwipeDrag, type SwipeDrag, type SwipeDragOptions } from "@/lib/vela/swipe-drag";
import { faceIdErrText, faceIdSupport, type FaceIdSupport } from "@/lib/vela/mainnet-faceid";
import { useVela } from "@/lib/vela/store";
import type { WalletNetwork } from "@/lib/vela/network";
import { shortAddr } from "@/lib/vela/format";
import { chunkErrorText } from "@/lib/vela/chunk-reload";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { passwordUpgradeDue, requestChangePassword, snoozePasswordUpgrade } from "@/lib/vela/password-upgrade";
import { MIN_NEW_PASSWORD } from "../../../extension/src/shared/password-strength.ts";
import { ForgotPassword } from "@/components/vela/mainnet-recover";
import { useTelegramBiometric } from "@/lib/telegram/use-biometric";
import { biometricLabel } from "@/lib/telegram/biometric";
import { canOfferTelegramFaceIdSetup, shouldClearUnlockPassword } from "@/lib/vela/unlock-password";
import { PasswordField, PasswordUsername } from "@/components/vela/password-field";
import { requestFaceIdSetup } from "@/lib/vela/mainnet-intent";
import { PRIVACY_URL, TERMS_URL } from "../../../extension/src/shared/networks.ts";

/** Shared mainnet pieces: badge, engraved card, swipe-to-confirm, inline unlock and the network pill. */

function sessionStore(): Storage | null {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Audit M4: after a password unlock, if the SolPortal password is under 12 characters or easy to
 * guess, suggest changing it. Non-blocking (everything keeps working). "Later" hides it for this
 * browser session; it comes back until the password is changed. Reads only a flag, no crypto.
 */
export function PasswordUpgradeNotice({ unlocked, onChange }: { unlocked: boolean; onChange?: () => void }) {
  const [, setTick] = useState(0);
  let due = false;
  try {
    due = unlocked && passwordUpgradeDue(localStorage, sessionStore());
  } catch {
    due = false;
  }
  if (!due) return null;
  return (
    <div data-testid="password-upgrade" className="mt-3 rounded-card border border-[#e0b86a]/50 bg-[#e0b86a]/8 p-3">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <KeyRound className="size-4 text-[#e0b86a]" aria-hidden /> Strengthen your SolPortal password
      </p>
      <p className="mt-1 text-xs text-pretty text-muted">
        Your password is shorter than {MIN_NEW_PASSWORD} characters or easy to guess. Everything keeps working, but a stronger password better protects the encrypted copy of your keys on this device.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => {
            snoozePasswordUpgrade(sessionStore());
            setTick((n) => n + 1);
          }}
          className="h-10 rounded-control border border-line text-sm"
        >
          Later
        </button>
        <button
          type="button"
          onClick={() => {
            requestChangePassword();
            onChange?.();
          }}
          className="h-10 rounded-control bg-[#e0b86a] text-sm font-semibold text-[#15130f]"
        >
          Change password
        </button>
      </div>
    </div>
  );
}

export function MainnetBadge({ label = "Mainnet · beta" }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e0b86a]/60 bg-[#e0b86a]/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold tracking-widest text-[#e0b86a] uppercase">
      <span className="size-1.5 rounded-full bg-[#e0b86a]" aria-hidden /> {label}
    </span>
  );
}

/**
 * Network chip next to the address on the Home balance card. Solid so it reads on every card skin,
 * light or dark. Mainnet is gold; Demo (Playground, practice funds) and Devnet (test SOL) are teal so
 * a practice wallet never looks like the real one.
 */
export function CardNetworkBadge({ network }: { network: "mainnet" | "demo" | "devnet" }) {
  const label = network === "mainnet" ? "Mainnet" : network === "demo" ? "Demo" : "Devnet";
  const tone =
    network === "mainnet" ? "border-[#e0b86a]/70 text-[#e0b86a]" : "border-[#5fd4c4]/70 text-[#5fd4c4]";
  const dot = network === "mainnet" ? "bg-[#e0b86a]" : "bg-[#5fd4c4]";
  return (
    <span
      data-testid={`card-badge-${network}`}
      className={`inline-flex h-7 items-center gap-1.5 rounded-full border bg-[#15130f]/85 px-2.5 font-mono text-[10px] font-semibold tracking-widest uppercase ${tone}`}
    >
      <span className={`size-1.5 rounded-full ${dot}`} aria-hidden /> {label}
    </span>
  );
}

export const OBSERVATORY_URL = "https://developer.mozilla.org/en-US/observatory/analyze?host=app.solportalwallet.com";

/** Free third-party security grade (Mozilla HTTP Observatory, A+ on 2026-12-04). Links to the live report. */
export function SecurityGradeBadge() {
  return (
    <a
      href={OBSERVATORY_URL}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-2 rounded-full border border-emerald-400/60 bg-emerald-400/10 px-3 py-1 text-xs font-semibold text-emerald-300"
    >
      <ShieldCheck className="size-4" aria-hidden />
      Security A+ · Mozilla Observatory
    </a>
  );
}

/** Full-width banner for approval sheets: impossible to miss that this is real money. */
export function MainnetBanner({ detail }: { detail?: string }) {
  return (
    <div role="note" className="flex items-center gap-2 rounded-control border border-[#e0b86a]/60 bg-[#e0b86a]/12 px-3 py-2">
      <span className="size-2 shrink-0 rounded-full bg-[#e0b86a]" aria-hidden />
      <span className="font-mono text-[11px] font-semibold tracking-[0.2em] text-[#e0b86a] uppercase">Mainnet</span>
      <span className="min-w-0 truncate text-xs text-[#e0b86a]/80">{detail ?? "Real SOL · final once sent"}</span>
    </div>
  );
}

export function Engraved({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`relative isolate overflow-hidden rounded-card border border-[#e0b86a]/25 p-4 [contain:paint] ${className ?? ""}`}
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

/** Mainnet / Practice switch. Only shown when a Mainnet Wallet exists on this device.
 *  The stored value stays "sandbox"; only the words people see say Practice. */
export function NetworkPill({ network, onChange }: { network: WalletNetwork; onChange: (n: WalletNetwork) => void }) {
  return (
    <div role="radiogroup" aria-label="Network" className="inline-flex shrink-0 rounded-full border border-[#e0b86a]/40 bg-[#100e0a] p-0.5 text-[11px] font-semibold">
      {(["mainnet", "sandbox"] as const).map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={network === n}
          onClick={() => onChange(n)}
          className={`h-7 rounded-full px-2.5 tracking-wide uppercase ${
            network === n
              ? n === "mainnet"
                ? "bg-[#e0b86a] text-[#15130f]"
                : "bg-[#e0b86a]/15 text-[#e0b86a] shadow-[inset_0_0_0_1px_rgba(224,184,106,0.7)]"
              : "text-muted"
          }`}
        >
          {n === "sandbox" ? "Practice" : "Mainnet"}
        </button>
      ))}
    </div>
  );
}

type UnlockInfo = {
  keyring: boolean;
  faceId: boolean;
  tgFaceId: boolean;
  appUnlocked: boolean;
  activeWaiting: boolean;
  name: string;
  address: string;
  otherWallets: number;
  acked: boolean;
};

const unlockInputCls =
  "h-12 w-full rounded-control border border-line bg-bg px-3 text-[16px] outline-none focus:border-[#e0b86a]/70";

function unlockErr(err: unknown, wrong: string): string {
  if (err instanceof WrongPasswordError) return wrong;
  return chunkErrorText(err) ?? (err instanceof Error ? err.message : "Couldn't unlock.");
}

/**
 * Material Terms/18+ clickwrap for an existing vault, inside the one shared unlock so Swap,
 * Explore, Incinerator, staking, claim links, Telegram TON and TON Connect cannot bypass the
 * Mainnet page. Declining only keeps mainnet locked here; read-only tools and practice stay open,
 * and Review Terms is the way back. mainnet.ts also refuses every key door without the exact ack.
 */
function MainnetTermsGate({ page, onAccept }: { page: boolean; onAccept: () => boolean }) {
  const [checked, setChecked] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (declined)
    return (
      <Engraved className={page ? "mt-3" : "mt-4"}>
        <div data-testid="mainnet-terms-declined">
          <MainnetBadge />
          <p className="mt-3 font-semibold">Mainnet stays locked</p>
          <p className="mt-1 text-xs text-pretty text-muted">Read-only tools and practice still work. Review the current Terms whenever you are ready.</p>
          <button type="button" onClick={() => setDeclined(false)} className="mt-3 flex h-12 w-full items-center justify-center rounded-control border border-[#e0b86a]/70 px-4 text-base font-semibold text-[#e0b86a]">
            Review Terms
          </button>
        </div>
      </Engraved>
    );
  return (
    <Engraved className={page ? "mt-3" : "mt-4"}>
      <div data-testid="mainnet-terms-gate">
        <MainnetBadge />
        <p className={`mt-3 font-semibold ${page ? "text-lg" : ""}`}>Before you unlock Mainnet</p>
        <p className="mt-1 text-xs text-pretty text-muted">SolPortal asks once for the current Terms before any mainnet wallet unlocks or signs.</p>
        <label className="mt-3 flex items-start gap-3 rounded-control border border-line px-3 py-3 text-sm">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[#e0b86a]" />
          <span>
            I agree to the{" "}
            <a href={TERMS_URL} target="_blank" rel="noreferrer" className="font-semibold text-[#e0b86a] underline">Terms of Service</a>{" "}
            and{" "}
            <a href={PRIVACY_URL} target="_blank" rel="noreferrer" className="font-semibold text-[#e0b86a] underline">Privacy Policy</a>. I am 18 or older (SolPortal is 18+ only, with no parent-or-guardian exception), and I understand that I'm responsible for my recovery phrase and that transactions are final.
          </span>
        </label>
        {error ? <p className="mt-2 text-sm text-danger" role="alert">{error}</p> : null}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => setDeclined(true)} className="h-12 rounded-control border border-line px-3 text-base font-semibold">Not now</button>
          <button
            type="button"
            disabled={!checked}
            onClick={() => { if (!onAccept()) setError("SolPortal couldn't save that on this device. Mainnet stays locked."); }}
            className="h-12 rounded-control bg-[#e0b86a] px-3 text-base font-bold text-[#15130f] disabled:opacity-40"
          >
            Agree
          </button>
        </div>
      </div>
    </Engraved>
  );
}

/**
 * The one unlock for every Mainnet Wallet (page and inline: Swap, Incinerator, in-app browser).
 * - First unlock after the update: "Set one password for SolPortal" (the active wallet's password
 *   becomes the SolPortal password; wallets with the same password move with it).
 * - Then: "Unlock with Face ID" first when it is on, the SolPortal password always available.
 * - A wallet that still needs its old password asks for it once, after SolPortal is unlocked.
 * Keys go straight into the mainnet.ts session (memory), never into React state.
 */
export function MainnetUnlock({
  purpose,
  variant = "inline",
  offerTelegramFaceIdSetup = false,
}: {
  purpose: string;
  variant?: "inline" | "page";
  /** TON Home only: offer setup on the lock screen instead of making people find Security. */
  offerTelegramFaceIdSetup?: boolean;
}) {
  const setToast = useVela((state) => state.setToast);
  const setMore = useVela((state) => state.setMore);
  const [info, setInfo] = useState<UnlockInfo | null>(null);
  const [face, setFace] = useState<FaceIdSupport | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<"password" | "face" | "face-setup" | "old" | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [recovering, setRecovering] = useState(false);
  /** Loaded at render so the Face ID tap can call WebAuthn with no await before it (Safari user activation). */
  const mainnetRef = useRef<Awaited<ReturnType<typeof loadMainnet>> | null>(null);

  useEffect(() => {
    let live = true;
    let off: (() => void) | undefined;
    void loadMainnet().then((m) => {
      mainnetRef.current = m;
      if (!live) return;
      const sync = () => {
        const active = m.readActiveWallet();
        if (!active) return setInfo(null);
        const sec = m.securityState();
        setInfo({
          keyring: sec.keyring,
          faceId: sec.faceId,
          tgFaceId: sec.tgFaceId,
          appUnlocked: sec.appUnlocked,
          activeWaiting: sec.waiting.includes(active.address),
          name: active.name,
          address: active.address,
          otherWallets: m.readWallets().length - 1,
          acked: m.hasAcked(),
        });
      };
      sync();
      off = m.onSessionChange(sync);
    });
    return () => {
      live = false;
      off?.();
    };
  }, []);

  const { bio, refresh: refreshBio } = useTelegramBiometric();
  // Telegram biometrics win inside Telegram (passkeys don't exist there); the button shows only
  // when a copy is set up AND this verified launch really has Face ID / fingerprint.
  const tgFaceOn = Boolean(info?.keyring && info.tgFaceId && bio?.accessGranted && bio.tokenSaved);
  // A verified Telegram launch with biometrics never also shows the WebAuthn button:
  // passkeys don't exist there, and two Face ID buttons would fight.
  const faceOn = Boolean(info?.keyring && info.faceId) && !tgFaceOn && !bio;
  const faceSetupCandidate = Boolean(info?.keyring && !info.faceId) && !bio;
  useEffect(() => {
    if (faceOn || faceSetupCandidate) void faceIdSupport().then(setFace);
  }, [faceOn, faceSetupCandidate]);

  if (!info) return null;
  if (!info.acked)
    return (
      <MainnetTermsGate
        page={variant === "page"}
        onAccept={() => {
          const m = mainnetRef.current;
          if (!m) return false;
          m.setAcked();
          if (!m.hasAcked()) return false;
          setInfo({ ...info, acked: true });
          return true;
        }}
      />
    );
  const stage: "set" | "old" | "unlock" = !info.keyring ? "set" : info.appUnlocked && info.activeWaiting ? "old" : "unlock";

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(stage === "old" ? "old" : "password");
    setError(null);
    setNote(null);
    try {
      const m = await loadMainnet();
      if (stage === "old") {
        await m.migrateActiveWallet(password);
        setPassword("");
        setToast(`${info?.name ?? "Wallet"} now uses your SolPortal password`);
        return;
      }
      const out = await m.unlockWithPassword(password);
      setPassword("");
      if (out.kind === "unlocked" && out.started) {
        const left = out.started.waiting.length;
        setToast(left ? `One password set. ${left} wallet${left > 1 ? "s" : ""} still need${left > 1 ? "" : "s"} its old password once.` : "One password set for all your wallets");
      } else if (out.kind === "legacy-only") {
        setToast(info?.keyring ? "Unlocked with this wallet's old password. Your SolPortal password is different." : "Unlocked");
      }
    } catch (err) {
      if (shouldClearUnlockPassword(err)) setPassword("");
      setError(unlockErr(err, stage === "old" ? `That isn't the old password for ${info?.name ?? "this wallet"}.` : "Wrong password."));
    } finally {
      setBusy(null);
    }
  }

  async function turnOnTelegramFaceId() {
    if (busy) return;
    if (!password) {
      setError(null);
      setNote(`Enter your SolPortal password first, then tap Turn on ${bio ? biometricLabel(bio.type) : "Face ID"}.`);
      passwordRef.current?.focus();
      return;
    }
    const label = bio ? biometricLabel(bio.type) : "Face ID";
    setBusy("face-setup");
    setError(null);
    setNote(null);
    let unlocked = false;
    let typed = password;
    try {
      const m = await loadMainnet();
      // Password proof first, under the same 5-wrong / 60-second guard. Only the
      // password-unlocked session #240 requires may then create the biometric wrap.
      const out = await m.unlockWithPassword(typed);
      typed = ""; // strings can't be wiped, but no copy is held through the native prompts
      setPassword("");
      unlocked = true;
      if (out.kind === "legacy-only") {
        setToast(`${label} needs your SolPortal password, not this wallet's old password`);
        return;
      }
      await m.turnOnTelegramFaceId();
      setToast(`${label} unlock is on`);
    } catch (err) {
      typed = "";
      if (!unlocked && shouldClearUnlockPassword(err)) setPassword("");
      const message = unlocked
        ? err instanceof Error
          ? err.message
          : `Couldn't turn on ${label}. Your password still works.`
        : unlockErr(err, "Wrong password.");
      // A successful unlock unmounts this lock screen, so setup results go to the toast.
      if (unlocked) setToast(message);
      else setError(message);
    } finally {
      setBusy(null);
      refreshBio();
    }
  }

  function faceUnlock() {
    if (busy) return;
    const m = mainnetRef.current;
    if (!m) return; // the Face ID button only shows once the module is loaded
    // Telegram: the native biometric prompt. Safari: navigator.credentials.get() runs
    // synchronously inside this call, still within the tap.
    const call = tgFaceOn ? m.unlockWithTelegramFaceIdNow() : m.unlockWithFaceIdNow();
    setBusy("face");
    setError(null);
    void call.then(
      () => setBusy(null),
      (err: unknown) => {
        setError(tgFaceOn && err instanceof Error ? err.message : faceIdErrText(err));
        setBusy(null);
      },
    );
  }

  const page = variant === "page";
  const title =
    stage === "set" ? "Set one password for SolPortal" : stage === "old" ? `${info.name} needs its old password once` : page ? "SolPortal is locked" : "Mainnet Wallet locked";
  const body =
    stage === "set"
      ? `Enter the password for ${info.name} (${shortAddr(info.address)}). It becomes your one SolPortal password${
          info.otherWallets > 0 ? " and unlocks every wallet that uses it. A wallet with a different password asks for it once" : ""
        }.`
      : stage === "old"
        ? `SolPortal is unlocked. Enter the password ${info.name} used before, once, to move it under your SolPortal password. Its old copy stays on this device as a backup.`
        : page
          ? `One password unlocks all your mainnet wallets. It locks again after ${IDLE_LOCK_MIN} minutes without use.`
          : `Unlock ${shortAddr(info.address)} to ${purpose}. It locks again after ${IDLE_LOCK_MIN} minutes without use.`;
  const label = stage === "set" ? `Password for ${info.name}` : stage === "old" ? `Old password for ${info.name}` : "SolPortal password";
  const faceReady = stage === "unlock" && (faceOn || tgFaceOn);
  const tgLabel = bio ? biometricLabel(bio.type) : "Face ID";
  const faceSetupReady = canOfferTelegramFaceIdSetup({
    offered: offerTelegramFaceIdSetup,
    stage,
    keyring: info.keyring,
    tgFaceId: info.tgFaceId,
    bio,
  });

  if (recovering && stage !== "old") {
    return (
      <Engraved className={page ? "mt-3" : "mt-4"}>
        <MainnetBadge />
        <ForgotPassword
          onCancel={() => setRecovering(false)}
          onDone={(message) => {
            setRecovering(false);
            setToast(message);
          }}
        />
      </Engraved>
    );
  }

  return (
    <Engraved className={page ? "mt-3" : "mt-4"}>
      <div data-testid="mainnet-unlock" data-stage={stage}>
        <MainnetBadge />
        <p className={`mt-3 flex items-center gap-2 font-semibold ${page ? "text-lg" : ""}`}>
          {stage === "set" ? <KeyRound className="size-4 shrink-0 text-[#e0b86a]" aria-hidden /> : <Lock className="size-4 shrink-0 text-[#e0b86a]" aria-hidden />} {title}
        </p>
        <p className="mt-1 text-xs text-pretty text-muted">{body}</p>
        {faceReady ? (
          <div className="mt-3">
            <button
              type="button"
              onClick={faceUnlock}
              disabled={busy !== null || (!tgFaceOn && face?.ok === false)}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-control bg-[#e0b86a] px-4 text-base font-bold text-[#15130f] disabled:opacity-45"
            >
              {tgFaceOn && bio?.type === "finger" ? <Fingerprint className="size-5" aria-hidden /> : <ScanFace className="size-5" aria-hidden />}{" "}
              {busy === "face" ? `Waiting for ${tgFaceOn ? tgLabel : "Face ID"}…` : `Unlock with ${tgFaceOn ? tgLabel : "Face ID"}`}
            </button>
            {!tgFaceOn && face?.ok === false ? <p className="mt-1.5 text-xs text-muted">{face.reason}</p> : null}
            <p className="mt-3 text-center text-[11px] tracking-wide text-muted uppercase">or use your password</p>
          </div>
        ) : null}
        <form method="post" onSubmit={(e) => void submit(e)} className="mt-3">
          <PasswordUsername />
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
            <PasswordField
              ref={passwordRef}
              name="password"
              autoComplete="current-password"
              aria-label={label}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={unlockInputCls}
            />
          </label>
          <button
            type="submit"
            disabled={busy !== null || !password}
            className={`mt-3 flex h-12 w-full items-center justify-center rounded-control px-4 text-base font-semibold disabled:opacity-40 ${
              faceReady ? "border border-line bg-surface text-fg" : "bg-accent text-on-accent"
            }`}
          >
            {busy === "password" || busy === "old"
              ? stage === "set"
                ? "Setting up…"
                : "Unlocking…"
              : stage === "set"
                ? "Set password and unlock"
                : stage === "old"
                  ? "Move to one password"
                  : "Unlock"}
          </button>
        </form>
        {stage === "unlock" && faceSetupCandidate && face?.ok ? (
          <button
            type="button"
            data-testid="unlock-turn-on-faceid"
            disabled={busy !== null}
            onClick={() => {
              requestFaceIdSetup();
              setToast("Unlock with your SolPortal password — Face ID setup is next.");
              setMore("mainnet");
            }}
            className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-control border border-[#e0b86a]/50 px-4 text-sm font-semibold text-[#e0b86a] disabled:opacity-45"
          >
            <ScanFace className="size-4" aria-hidden /> Turn on Face ID
          </button>
        ) : null}
        {faceSetupReady ? (
          <div className="mt-3">
            <button
              type="button"
              data-testid="ton-turn-on-faceid"
              onClick={() => void turnOnTelegramFaceId()}
              disabled={busy !== null}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-control border border-[#e0b86a]/70 bg-[#e0b86a]/10 px-4 text-base font-bold text-[#e0b86a] disabled:opacity-45"
            >
              {bio?.type === "finger" ? <Fingerprint className="size-5" aria-hidden /> : <ScanFace className="size-5" aria-hidden />}{" "}
              {busy === "face-setup" ? `Waiting for ${tgLabel}…` : `Turn on ${tgLabel}`}
            </button>
            <p className="mt-1.5 text-center text-[11px] text-pretty text-muted">
              Enter your password above first. Your password and phrase are never stored for this.
            </p>
          </div>
        ) : null}
        {stage !== "old" ? (
          <button
            type="button"
            data-testid="forgot-password"
            onClick={() => {
              setPassword("");
              setError(null);
              setNote(null);
              setRecovering(true);
            }}
            disabled={busy !== null}
            className="mt-2 w-full text-center text-xs text-[#e0b86a] underline underline-offset-2 disabled:opacity-40"
          >
            Forgot password?
          </button>
        ) : null}
        {stage === "set" ? (
          <p className="mt-2 text-[11px] text-pretty text-muted">Nothing is deleted: each wallet's current encrypted copy stays on this device as a backup.</p>
        ) : null}
        {note ? <p className="mt-2 text-xs text-muted" aria-live="polite">{note}</p> : null}
        {error ? (
          <p className="mt-2 text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Engraved>
  );
}

const THUMB_PX = 56;
const TRACK_PX = 64;
const INSET_PX = 4;
const SNAP = "transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)";

function haptic(ms: number) {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* no haptics (iOS Safari) */
  }
}

/**
 * Swipe-to-confirm: drag the gold thumb to the end (90%+ of its travel) to sign and send.
 * Shared by mainnet Send, Swap, Incinerator and the in-app browser approval.
 * Releasing early snaps back. Enter or Space confirms for keyboard and screen-reader users.
 * Fires at most once per mount.
 *
 * iPhone: the drag lives in a ref (createSwipeDrag) and paints with transforms on the next frame,
 * so parent re-renders (quote countdown, balance polling) never reset it mid-drag. The thumb takes
 * the gesture outright (touch-action none + non-passive touch listeners), so the sheet's scroll,
 * text selection, the callout and the edge back-swipe can't cancel it halfway.
 */
export function SwipeToConfirm({
  label,
  disabled,
  onConfirm,
  onDragChange,
  idleText = "Swipe to send",
  busyText = "Sending…",
}: {
  label: string;
  disabled: boolean;
  onConfirm: () => void;
  /** True while a finger is on the thumb (the swap sheet holds its quote steady meanwhile). */
  onDragChange?: (dragging: boolean) => void;
  idleText?: string;
  busyText?: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [done, setDone] = useState(false);
  const inactive = disabled || done;

  const latest = useRef({ onConfirm, onDragChange });
  latest.current = { onConfirm, onDragChange };

  const paint = (p: number, animate: boolean) => {
    const track = trackRef.current;
    if (!track) return;
    const travel = Number(track.dataset.travel) || 0;
    const x = travel * p;
    const transition = animate ? SNAP : "none";
    if (thumbRef.current) {
      thumbRef.current.style.transition = transition;
      thumbRef.current.style.transform = `translate3d(${x}px, 0, 0)`;
    }
    if (fillRef.current) {
      fillRef.current.style.transition = transition;
      fillRef.current.style.transform = `translate3d(${x - travel}px, 0, 0)`;
    }
    if (textRef.current) textRef.current.style.opacity = String(Math.max(0, 1 - p * 1.6));
    track.dataset.swipeProgress = p.toFixed(2);
  };

  const options = (): SwipeDragOptions => ({
    disabled,
    measureTravel: () => {
      const track = trackRef.current;
      const travel = Math.max(0, (track?.getBoundingClientRect().width ?? 0) - THUMB_PX - INSET_PX * 2);
      if (track) track.dataset.travel = String(travel);
      return travel;
    },
    paint,
    onConfirm: () => {
      setDone(true);
      haptic(20);
      latest.current.onConfirm();
    },
    onDragChange: (d) => latest.current.onDragChange?.(d),
    onArmed: () => haptic(8),
  });
  const drag = useRef<SwipeDrag | null>(null);
  if (!drag.current) drag.current = createSwipeDrag(options());
  useEffect(() => {
    drag.current?.update(options());
  });
  useEffect(() => () => drag.current?.dispose(), []);

  // Block the native gesture outright: iOS fires pointercancel when it starts a scroll or a
  // back-swipe, and touch-action alone isn't honoured everywhere. React's touch listeners are passive.
  useEffect(() => {
    const thumb = thumbRef.current;
    if (!thumb) return;
    const block = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };
    thumb.addEventListener("touchstart", block, { passive: false });
    thumb.addEventListener("touchmove", block, { passive: false });
    return () => {
      thumb.removeEventListener("touchstart", block);
      thumb.removeEventListener("touchmove", block);
    };
  }, []);

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (inactive || (e.pointerType === "mouse" && e.button !== 0)) return;
    if (!drag.current?.down(e.pointerId, e.clientX)) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* pointer already gone */
    }
  }
  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    drag.current?.move(e.pointerId, e.clientX);
  }
  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    drag.current?.up(e.pointerId, e.clientX);
  }
  function onPointerCancel(e: ReactPointerEvent<HTMLDivElement>) {
    drag.current?.cancel(e.pointerId);
  }
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      drag.current?.confirm();
    }
  }

  const noTouchUi = { WebkitUserSelect: "none", userSelect: "none", WebkitTouchCallout: "none", WebkitTapHighlightColor: "transparent" } as const;

  return (
    <div
      ref={trackRef}
      role="button"
      tabIndex={inactive ? -1 : 0}
      aria-label={done ? busyText.replace(/…$/, "") : label}
      aria-disabled={inactive}
      data-swipe-progress="0.00"
      data-swipe-confirm=""
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      className={`relative mx-1 w-auto overflow-hidden rounded-full border border-[#e0b86a]/40 bg-[#100e0b] outline-none select-none focus-visible:ring-2 focus-visible:ring-[#e0b86a]/70 ${
        disabled ? "opacity-45" : ""
      }`}
      style={{
        ...noTouchUi,
        height: TRACK_PX,
        touchAction: "pan-y",
        overscrollBehavior: "contain",
        boxShadow: "inset 0 2px 6px rgb(0 0 0 / 0.55), inset 0 -1px 0 rgb(224 184 106 / 0.12)",
      }}
    >
      <span
        ref={fillRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-full"
        style={{
          transform: `translate3d(calc(-100% + ${THUMB_PX + (INSET_PX - 1) * 2}px), 0, 0)`,
          background: "linear-gradient(90deg, rgb(224 184 106 / 0.08), rgb(224 184 106 / 0.28))",
          willChange: "transform",
        }}
      />
      <span
        ref={textRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 flex items-center justify-center pl-12 text-sm font-semibold tracking-wide text-[#e0b86a]"
        style={done ? { opacity: 1 } : undefined}
      >
        {done ? (
          <>
            <RefreshCw className="mr-2 size-4 animate-spin" aria-hidden /> {busyText}
          </>
        ) : (
          idleText
        )}
      </span>
      <div
        ref={thumbRef}
        aria-hidden
        data-swipe-thumb=""
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onLostPointerCapture={onPointerCancel}
        className={`absolute grid place-items-center rounded-full text-[#15130f] ${inactive ? "" : "cursor-grab active:cursor-grabbing"}`}
        style={{
          ...noTouchUi,
          top: INSET_PX - 1,
          left: INSET_PX - 1,
          width: THUMB_PX,
          height: THUMB_PX,
          touchAction: "none",
          willChange: "transform",
          background: "linear-gradient(145deg, #f3d899 0%, #e0b86a 45%, #b48a3e 100%)",
          boxShadow: "0 2px 8px rgb(0 0 0 / 0.5), inset 0 1px 0 rgb(255 245 220 / 0.6), inset 0 -2px 3px rgb(90 64 20 / 0.45)",
        }}
      >
        {/* Bigger invisible hit area around the thumb. */}
        <span aria-hidden className="absolute -inset-3 rounded-full" />
        {done ? <Check className="pointer-events-none size-5" /> : <ChevronsRight className="pointer-events-none size-6" />}
      </div>
    </div>
  );
}
