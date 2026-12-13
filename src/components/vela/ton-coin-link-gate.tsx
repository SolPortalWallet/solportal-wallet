// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet state for a pending partner coin link, loaded on demand like
 * TON Connect so the keystore chunk stays out of startup. Renders
 * nothing: it only reports whether the active wallet's phrase-derived
 * TON address is ready, from the same cached derivation every TON
 * screen reads. No Toncenter or other network read, no storage.
 */
import { useEffect } from "react";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { tonWalletState, type TonWalletState } from "@/lib/telegram/mode";

export function TonCoinLinkGate({ onWallet }: { onWallet: (state: TonWalletState) => void }) {
  useEffect(() => {
    let live = true;
    let off: (() => void) | undefined;
    let seq = 0;
    void loadMainnet().then((m) => {
      if (!live) return;
      const sync = () => {
        const mine = ++seq;
        void m.getMultichainAddresses().then(
          (r) => live && mine === seq && onWallet(tonWalletState(r.kind)),
          () => live && mine === seq && onWallet("locked"),
        );
      };
      sync();
      off = m.onSessionChange(sync);
    });
    return () => {
      live = false;
      off?.();
    };
  }, [onWallet]);
  return null;
}

export default TonCoinLinkGate;
