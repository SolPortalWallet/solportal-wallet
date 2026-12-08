// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { getMultichainAddresses, onSessionChange, type MultichainResult } from "@/lib/vela/mainnet";

/**
 * The unlocked wallet's own receive addresses on Ethereum / BNB Chain, Bitcoin and TON, derived on this
 * device the first time a screen asks (see getMultichainAddresses). `null` while deriving.
 * Pass enabled=false to skip the derivation until it's needed.
 */
export function useMultichainAddresses(solAddress: string, enabled = true): MultichainResult | null {
  const [state, setState] = useState<{ sol: string; result: MultichainResult } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const run = () =>
      void getMultichainAddresses().then(
        (result) => live && setState({ sol: solAddress, result }),
        () => live && setState({ sol: solAddress, result: { kind: "locked" } }),
      );
    run();
    const off = onSessionChange(run);
    return () => {
      live = false;
      off();
    };
  }, [solAddress, enabled]);
  return state && state.sol === solAddress ? state.result : null;
}
