// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { Check, ClipboardPaste, Copy } from "lucide-react";
import { readClipboardAddress } from "@/lib/vela/clipboard-address";
import { copyTextNow } from "@/lib/vela/copy-text";

const gold =
  "inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-full border border-[#f1d08e]/70 bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] px-3 text-xs font-black text-black shadow-[inset_0_1px_0_rgb(255_255_255/0.35)] active:scale-[0.98] disabled:opacity-50";

/**
 * Explicit-tap Paste for a public address/contract field. Fills only;
 * it never submits, quotes, signs, logs or stores the clipboard.
 */
export function PasteAddressButton({ onPaste, onError, compact = false, className = "" }: {
  onPaste: (value: string) => void;
  onError?: (message: string) => void;
  compact?: boolean;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      aria-label="Paste address from clipboard"
      className={`${gold} ${compact ? "min-h-8 px-2.5" : ""} ${className}`}
      onClick={(event) => {
        event.preventDefault(); event.stopPropagation();
        if (busy) return;
        setBusy(true);
        const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : null;
        // Start the read inside the tap (iOS permission window).
        void readClipboardAddress(clipboard?.readText ? () => clipboard.readText() : null)
          .then((result) => result.ok ? onPaste(result.value) : onError?.(result.message))
          .finally(() => setBusy(false));
      }}
    >
      <ClipboardPaste className="size-3.5" aria-hidden />
      {busy ? "Pasting…" : "Paste"}
    </button>
  );
}

/** Copy one exact displayed PUBLIC address/contract. Never use for secrets. */
export function CopyAddressButton({ address, label = "address", className = "" }: {
  address: string;
  label?: string;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);
  if (!address) return null;
  return (
    <button
      type="button"
      aria-label={`Copy ${label}`}
      className={`${gold} min-h-8 px-2.5 ${className}`}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void copyTextNow(address).then((ok) => {
          setState(ok ? "copied" : "failed");
          if (timer.current !== null) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setState("idle"), 1800);
        });
      }}
    >
      {state === "copied" ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Try again" : "Copy"}</span>
    </button>
  );
}

/** Full public address with its exact copy button beside it. */
export function PublicAddress({ address, label = "address", className = "" }: {
  address: string;
  label?: string;
  className?: string;
}) {
  return (
    <span className={`flex min-w-0 items-start gap-2 ${className}`}>
      <span className="min-w-0 flex-1 font-mono text-[11px] leading-relaxed break-all text-muted">{address}</span>
      <CopyAddressButton address={address} label={label} />
    </span>
  );
}
