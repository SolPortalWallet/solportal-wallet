// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { TonTradePanel } from "@/components/vela/ton-trade-panel";
import { useWalletNetwork } from "@/lib/vela/network";
import { useMultichainAddresses } from "@/lib/vela/use-multichain";
import { tonWalletState } from "@/lib/telegram/mode";
import { telegramLaunch, telegramSigningAllowed } from "@/lib/telegram/mini-app";
import { useVela } from "@/lib/vela/store";
import type { DedustDirection, TradableJettonId } from "@/lib/vela/mainnet-core";
import { engravedGoldButton } from "@/components/vela/ui";

/**
 * Buy/Sell for one pinned coin, gated exactly as Home's trade always was:
 * the server-verified Telegram launch (not the spoofable hash hint) and a
 * ready TON wallet derived on this device. Locked and private-key wallets
 * get one line and the way to Home, never a dead form; the panel, signer,
 * caps and quote checks are the existing ones, untouched. Derivation and
 * launch verification read no Toncenter.
 */
export default function PinnedCoinTrade({ tradeId, gramBalance, holdingUnits, onDone, onClose, direction, gramPerspective, onBusyChange }: {
  tradeId: TradableJettonId;
  gramBalance?: string | null;
  holdingUnits?: string;
  onDone?: () => void;
  onClose: () => void;
  direction?: DedustDirection;
  /** Native GRAM screen words; the panel itself refuses them for anything but pinned USDT DeDust. */
  gramPerspective?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const net = useWalletNetwork();
  const multi = useMultichainAddresses(net.mainnetAddress ?? "");
  // Pending is its own state: a verified launch must never flash "inside
  // Telegram only" while the (cached) check settles.
  const [verifiedLaunch, setVerifiedLaunch] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void telegramLaunch().then((r) => live && setVerifiedLaunch(telegramSigningAllowed(r.state)), () => live && setVerifiedLaunch(false));
    return () => { live = false; };
  }, []);
  const cancelToHome = useVela((s) => s.cancelToHome);
  const state = tonWalletState(multi?.kind);
  const ton = multi?.kind === "ok" ? multi.addresses.ton : null;
  if (state === "loading" || verifiedLaunch === null) return <p className="mt-4 text-sm text-muted">Loading your wallet…</p>;
  if (!verifiedLaunch || !ton) {
    return (
      <div className="mt-4" data-testid="ton-coin-trade-gated">
        <p className="text-sm text-muted">
          {state === "locked"
            ? "Unlock your wallet to trade this coin."
            : state === "no-phrase"
              ? "This wallet has no TON address, so it can't trade. A phrase wallet can."
              : "Trading is inside Telegram only."}
        </p>
        <button type="button" onClick={() => { onClose(); cancelToHome(); }} className={`mt-3 h-12 w-full rounded-xl ${engravedGoldButton}`}>
          Go to Home
        </button>
      </div>
    );
  }
  return (
    <TonTradePanel
      key={`${tradeId}:${direction ?? "buy"}`}
      from={ton}
      initialJettonId={tradeId}
      onDone={onDone ?? (() => {})}
      gramBalance={gramBalance}
      holdingUnits={holdingUnits}
      embedded
      initialDirection={direction}
      gramPerspective={gramPerspective}
      onBusyChange={onBusyChange}
    />
  );
}
