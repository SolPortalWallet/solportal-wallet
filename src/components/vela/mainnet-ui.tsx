import { useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Check, ChevronsRight, Lock, RefreshCw } from "lucide-react";
import { WrongPasswordError, swipeConfirms, swipeProgress, unlockVaultRecord, type VaultRecord } from "@/lib/vela/mainnet-core";
import type { WalletNetwork } from "@/lib/vela/network";
import { shortAddr } from "@/lib/vela/format";
import { chunkErrorText } from "@/lib/vela/chunk-reload";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";

/** Shared mainnet pieces: badge, engraved card, swipe-to-confirm, inline unlock and the network pill. */

export function MainnetBadge({ label = "Mainnet · beta" }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e0b86a]/60 bg-[#e0b86a]/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold tracking-widest text-[#e0b86a] uppercase">
      <span className="size-1.5 rounded-full bg-[#e0b86a]" aria-hidden /> {label}
    </span>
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

/** Mainnet / Sandbox switch. Only shown when a Mainnet Wallet exists on this device. */
export function NetworkPill({ network, onChange }: { network: WalletNetwork; onChange: (n: WalletNetwork) => void }) {
  return (
    <div role="radiogroup" aria-label="Network" className="inline-flex shrink-0 rounded-full border border-line bg-surface p-0.5 text-[11px] font-semibold">
      {(["mainnet", "sandbox"] as const).map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={network === n}
          onClick={() => onChange(n)}
          className={`h-7 rounded-full px-2.5 tracking-wide uppercase ${
            network === n ? (n === "mainnet" ? "bg-[#e0b86a] text-[#15130f]" : "bg-surface-2 text-fg") : "text-muted"
          }`}
        >
          {n}
        </button>
      ))}
    </div>
  );
}

/**
 * Inline password prompt for a locked Mainnet Wallet. Decrypts in this tab only; the key goes
 * straight into the mainnet.ts session (memory), never into React state that outlives it.
 */
export function MainnetUnlock({ vault, purpose }: { vault: VaultRecord; purpose: string }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const kp = await unlockVaultRecord(vault, password);
      setPassword("");
      const m = await loadMainnet();
      m.setSession(kp);
    } catch (err) {
      setError(err instanceof WrongPasswordError ? "Wrong password." : (chunkErrorText(err) ?? (err instanceof Error ? err.message : "Couldn't unlock.")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Engraved className="mt-4">
      <MainnetBadge />
      <p className="mt-3 flex items-center gap-2 font-semibold">
        <Lock className="size-4 text-[#e0b86a]" aria-hidden /> Mainnet Wallet locked
      </p>
      <p className="mt-1 text-xs text-pretty text-muted">
        Unlock {shortAddr(vault.address)} to {purpose}. It locks again after 15 minutes without use.
      </p>
      <form onSubmit={(e) => void submit(e)} className="mt-3 flex gap-2">
        <input
          type="password"
          autoComplete="current-password"
          aria-label="Mainnet Wallet password"
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="h-11 min-w-0 flex-1 rounded-control border border-line bg-bg px-3 text-[16px] outline-none focus:border-[#e0b86a]/70"
        />
        <button type="submit" disabled={busy || !password} className="h-11 shrink-0 rounded-control bg-accent px-4 text-sm font-semibold text-on-accent disabled:opacity-40">
          {busy ? "Unlocking…" : "Unlock"}
        </button>
      </form>
      {error ? <p className="mt-2 text-sm text-danger" role="alert">{error}</p> : null}
    </Engraved>
  );
}

const THUMB_PX = 52;

/**
 * Swipe-to-confirm: drag the gold thumb to the end (90%+ of its travel) to sign and send.
 * Shared by mainnet Send, Swap, Incinerator and the in-app browser approval.
 * Releasing early snaps back. Enter or Space confirms for keyboard and screen-reader users.
 * Fires at most once per mount.
 */
export function SwipeToConfirm({
  label,
  disabled,
  onConfirm,
  idleText = "Swipe to send",
  busyText = "Sending…",
}: {
  label: string;
  disabled: boolean;
  onConfirm: () => void;
  idleText?: string;
  busyText?: string;
}) {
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
      aria-label={done ? busyText.replace(/…$/, "") : label}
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
            <RefreshCw className="mr-2 size-4 animate-spin" aria-hidden /> {busyText}
          </>
        ) : (
          idleText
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

