// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * useCopy(): iOS-safe copy for the Claim links page and Invite card.
 *
 * copy(text) and copyLater(get) must be called synchronously from the tap (see copy-text.ts).
 * When the browser refuses every clipboard method, the text opens in a visible, selectable box
 * with a fresh Copy button (a new tap, so it works) and the native Share sheet when there is one.
 *
 * Sensitive mode ({ sensitive: true }, claim links) is the opposite: the text is a bearer
 * secret, so the fallback never renders it, never offers Share and has no reveal. Copy again
 * is the only way out, plus the saved link on the sender's device. The mode is explicit at
 * every call site — never guessed from a label.
 */
import { useCallback, useState, type ReactNode } from "react";
import { Copy, Share2, X } from "lucide-react";
import { useVela } from "@/lib/vela/store";
import { canShare, copyTextLater, copyTextNow, shareText } from "@/lib/vela/copy-text";

type Manual = { text: string; label: string; sensitive: boolean };

/** sensitive: bearer-secret text (a claim link). Never rendered, never shared, no reveal. */
export type CopyOptions = { sensitive?: boolean };

/**
 * The sensitive fallback. It is deliberately not handed the text at all — only a label and
 * two taps — so no render, attribute or share sheet in here can carry the secret.
 */
function SensitiveCopyFallback({ label, onCopyAgain, onClose }: { label: string; onCopyAgain: () => void; onClose: () => void }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-50 p-3" role="dialog" aria-label={`Copy ${label}`} data-testid="copy-fallback-sensitive">
      <div className="mx-auto max-w-md rounded-card border border-[#e0b86a]/45 bg-surface p-4 shadow-xl">
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-semibold">{label}</p>
          <button type="button" aria-label="Close" className="-m-1 grid size-11 place-items-center text-muted" onClick={onClose}>
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <p className="mt-1 text-xs text-pretty text-muted">
          Your browser blocked the copy. The link stays sealed — it is never shown on screen, because anyone who can see it can claim it. Tap Copy
          again, or use the saved link in My claim links, where Take back is too.
        </p>
        <button
          type="button"
          className="mt-3 flex h-11 w-full items-center justify-center rounded-control border border-[#e0b86a]/70 bg-surface text-sm font-semibold text-[#e0b86a]"
          onClick={onCopyAgain}
        >
          <Copy className="mr-2 size-4" aria-hidden /> Copy again
        </button>
      </div>
    </div>
  );
}

export function useCopy(): {
  copy: (text: string, label: string, okToast?: string, options?: CopyOptions) => Promise<boolean>;
  copyLater: (get: () => Promise<string>, label: string, okToast?: string, options?: CopyOptions) => Promise<boolean>;
  fallbackUi: ReactNode;
} {
  const setToast = useVela((state) => state.setToast);
  const [manual, setManual] = useState<Manual | null>(null);

  const copy = useCallback(
    (text: string, label: string, okToast?: string, options?: CopyOptions) => {
      const pending = copyTextNow(text); // synchronous start, inside the tap
      return pending.then((ok) => {
        if (ok) {
          setManual(null);
          if (okToast) setToast(okToast);
        } else setManual({ text, label, sensitive: options?.sensitive === true });
        return ok;
      });
    },
    [setToast],
  );

  const copyLater = useCallback(
    (get: () => Promise<string>, label: string, okToast?: string, options?: CopyOptions) => {
      const pending = copyTextLater(get); // synchronous start, inside the tap
      return pending.then((r) => {
        if (r.ok) {
          setManual(null);
          if (okToast) setToast(okToast);
          return true;
        }
        if (r.text !== null) setManual({ text: r.text, label, sensitive: options?.sensitive === true });
        else setToast(r.error instanceof Error && r.error.message ? r.error.message : "Couldn't open this link");
        return false;
      });
    },
    [setToast],
  );

  const fallbackUi = !manual ? null : manual.sensitive ? (
    <SensitiveCopyFallback
      label={manual.label}
      onClose={() => setManual(null)}
      onCopyAgain={() => void copy(manual.text, manual.label, "Copied", { sensitive: true })}
    />
  ) : (
    <div className="fixed inset-x-0 bottom-0 z-50 p-3" role="dialog" aria-label={`Copy ${manual.label}`}>
      <div className="mx-auto max-w-md rounded-card border border-line bg-surface p-4 shadow-xl">
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-semibold">{manual.label}</p>
          <button type="button" aria-label="Close" className="grid size-8 place-items-center text-muted" onClick={() => setManual(null)}>
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <p className="mt-1 text-xs text-muted">Your browser blocked the copy. Tap Copy again, press and hold the text to copy it, or share it.</p>
        <p
          className="mt-2 max-h-32 overflow-auto rounded-control border border-line bg-bg px-3 py-2 font-mono text-xs break-all select-all"
          style={{ WebkitUserSelect: "all", userSelect: "all" }}
          data-testid="copy-fallback-text"
        >
          {manual.text}
        </p>
        <div className={`mt-3 grid gap-2 ${canShare() ? "grid-cols-2" : "grid-cols-1"}`}>
          <button
            type="button"
            className="flex h-11 items-center justify-center rounded-control border border-line bg-surface text-sm font-medium"
            onClick={() => void copy(manual.text, manual.label, "Copied")}
          >
            <Copy className="mr-2 size-4" aria-hidden /> Copy
          </button>
          {canShare() ? (
            <button
              type="button"
              className="flex h-11 items-center justify-center rounded-control border border-line bg-surface text-sm font-medium"
              onClick={() => void shareText(manual.text, manual.label)}
            >
              <Share2 className="mr-2 size-4" aria-hidden /> Share
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );

  return { copy, copyLater, fallbackUi };
}

/** A wallet address as selectable text with its own Copy button. */
export function AddressCopyRow({ label, address, onCopy }: { label: string; address: string; onCopy: () => void }) {
  return (
    <div className="mt-3 rounded-control border border-line bg-bg px-3 py-2" data-testid="devnet-address">
      <p className="text-[11px] text-muted">{label}</p>
      <div className="mt-1 flex items-center gap-2">
        <span className="min-w-0 flex-1 font-mono text-xs break-all select-all" style={{ WebkitUserSelect: "all", userSelect: "all" }}>
          {address}
        </span>
        <button type="button" aria-label="Copy address" className="flex h-8 shrink-0 items-center gap-1 rounded-full border border-line px-3 text-xs" onClick={onCopy}>
          <Copy className="size-3.5" aria-hidden /> Copy
        </button>
      </div>
    </div>
  );
}
