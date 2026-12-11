// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import type { ReactNode } from "react";
import { Copy } from "lucide-react";
import { useVela } from "@/lib/vela/store";
import { outboundLinkAllowed, useTelegramMode } from "@/lib/telegram/mode";

/**
 * A link out to another site (an explorer, a partner). Outside Telegram it is exactly the
 * `<a target="_blank" rel="noreferrer">` it always was. In Telegram mode, links out for non-TON assets
 * aren't allowed (https://core.telegram.org/bots/blockchain-guidelines), so it becomes a button that
 * copies `copyText` (a transaction ID, say), or nothing when there is nothing to copy. TON explorer
 * links still open.
 */
export function OutLink({
  href,
  className,
  children,
  copyText,
  copyLabel,
  tgClassName,
  ariaLabel,
}: {
  href: string;
  className?: string;
  children: ReactNode;
  /** What to copy in Telegram mode instead of opening the link. Omit to render nothing there. */
  copyText?: string;
  /** Button content in Telegram mode (default "Copy transaction ID"). */
  copyLabel?: ReactNode;
  /** Class for the Telegram copy button (default: className). */
  tgClassName?: string;
  ariaLabel?: string;
}) {
  const telegram = useTelegramMode();
  const setToast = useVela((s) => s.setToast);
  if (outboundLinkAllowed(href, telegram))
    return (
      <a href={href} target="_blank" rel="noreferrer" className={className} aria-label={ariaLabel}>
        {children}
      </a>
    );
  if (!copyText) return null;
  function copy() {
    void (navigator.clipboard?.writeText(copyText!) ?? Promise.reject(new Error("no clipboard"))).then(
      () => setToast("Transaction ID copied"),
      () => setToast("Couldn't copy"),
    );
  }
  return (
    <button type="button" onClick={copy} className={tgClassName ?? className}>
      {copyLabel ?? (
        <>
          Copy transaction ID <Copy className="size-3" aria-hidden />
        </>
      )}
    </button>
  );
}
