// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Shared back control for the standalone public tools. One slim engraved-gold
 * pill instead of the plain dark pill each tool header used to draw itself:
 * single hairline gold border, plain arrow, flat dark center — the logo coin
 * opposite it stays the only coin in the header. Always the wallet home
 * ("/"), always a 44px tap target.
 */
import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { isPracticeReturn, PRACTICE_STRIP } from "@/lib/vela/practice-pitch";

export function ToolWalletBack({ wideLabel }: { wideLabel?: string }) {
  return (
    <a
      href="/"
      aria-label="Back to wallet"
      className="tool-wallet-back flex h-11 min-h-11 shrink-0 items-center gap-1.5 rounded-full pr-3.5 pl-3 transition-[filter,transform] duration-150 hover:brightness-125 active:translate-y-px motion-reduce:transition-none motion-reduce:active:translate-y-0"
    >
      <ArrowLeft className="size-[18px] shrink-0" strokeWidth={2.5} aria-hidden />
      <span className="tool-wallet-back__label">
        {wideLabel ? (
          <>
            <span className="sm:hidden">Wallet</span>
            <span className="hidden sm:inline">{wideLabel}</span>
          </>
        ) : (
          "Wallet"
        )}
      </span>
    </a>
  );
}

/**
 * Practice return bar for the standalone tools: when Practice sent the user
 * here (`?from=practice`), every frame still says DEMO/PRACTICE and one tap
 * returns to the wallet. Captured on mount, so in-page URL rewrites (a
 * check, a share link) cannot strand the recording. Absent otherwise.
 */
export function PracticeReturnBar() {
  const [practice, setPractice] = useState(false);
  useEffect(() => {
    setPractice(isPracticeReturn(window.location.search));
  }, []);
  if (!practice) return null;
  return (
    <div
      data-testid="practice-return-bar"
      className="relative z-30 flex items-center justify-between gap-3 border-b border-[#5fd4c4]/40 bg-[#0b2420] px-4 py-2"
    >
      <span className="min-w-0 truncate font-mono text-[10px] font-bold tracking-[0.14em] text-[#5fd4c4] uppercase">{PRACTICE_STRIP}</span>
      <a href="/" className="shrink-0 rounded-full border border-[#5fd4c4]/60 px-3 py-1.5 text-xs font-bold text-[#5fd4c4]">
        Back to Practice
      </a>
    </div>
  );
}
