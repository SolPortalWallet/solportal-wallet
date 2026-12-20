// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Shared back control for the standalone public tools. One slim engraved-gold
 * pill instead of the plain dark pill each tool header used to draw itself:
 * single hairline gold border, plain arrow, flat dark center — the logo coin
 * opposite it stays the only coin in the header. Always the wallet home
 * ("/"), always a 44px tap target.
 */
import { ArrowLeft } from "lucide-react";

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
