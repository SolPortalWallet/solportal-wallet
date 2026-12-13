// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Shared back control for the standalone public tools. One compact struck-gold
 * control instead of the plain dark pill each tool header used to draw itself:
 * dark engraved center, bright double gold bevel, and the arrow set in a small
 * coin-like circle. Always the wallet home ("/"), always a 44px tap target.
 */
import { ArrowLeft } from "lucide-react";

export function ToolWalletBack({ wideLabel }: { wideLabel?: string }) {
  return (
    <a
      href="/"
      aria-label="Back to wallet"
      className="tool-wallet-back flex h-11 min-h-11 shrink-0 items-center gap-1.5 rounded-full pr-2.5 pl-[5px] transition-[filter,transform] duration-150 hover:brightness-110 active:translate-y-px motion-reduce:transition-none motion-reduce:active:translate-y-0"
    >
      <span className="tool-wallet-back__coin" aria-hidden="true">
        <ArrowLeft className="size-[18px]" strokeWidth={2.75} aria-hidden />
      </span>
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
