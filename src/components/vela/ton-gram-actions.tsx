// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Native GRAM coin-screen actions, lazy-loaded so key-handling code stays
 * out of the startup graph. This is wiring only, with no signer math of
 * its own:
 *  - USDT routes mount the existing pinned DeDust panel through its own
 *    verified-launch gate (ton-coin-trade.tsx), GRAM words only;
 *  - SOL routes hand off to the existing Instaswap panel, forward or its
 *    guarded native GRAM -> SOL reverse, with that panel's caps, order
 *    checks, tracking and never-resent unknown deposits;
 *  - Send and Receive are the existing full-screen Send and Receive panel.
 * Locked, private-key and unverified launches get prices only: no trade
 * form, no Send, no Receive. Opening this screen or choosing a side
 * quotes nothing; DeDust quotes on its explicit tap and Instaswap only
 * after an amount is entered there.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, ChevronRight } from "lucide-react";
import PinnedCoinTrade from "@/components/vela/ton-coin-trade";
import { ReceivePanel } from "@/components/vela/mainnet-receive";
import { TonSendScreen } from "@/components/vela/ton-send-screen";
import { TonGramStaking } from "@/components/vela/ton-gram-staking";
import { engravedGoldButton, Overlay } from "@/components/vela/ui";
import { gramActionsGate, gramSolDirection, gramUsdtDirection, type GramTradeSide } from "@/lib/telegram/gram-screen";
import { telegramLaunch, telegramSigningAllowed } from "@/lib/telegram/mini-app";
import { tonWalletState } from "@/lib/telegram/mode";
import { DEDUST_TRADE_CAP_TON, tradableJetton, type DedustDirection } from "@/lib/vela/mainnet-core";
import { useWalletNetwork } from "@/lib/vela/network";
import { useVela, type XchainReturn } from "@/lib/vela/store";
import { TON_SEND_FROM_MARKET_GRAM, tonSendScreenInput } from "@/lib/vela/ton-send-entry";
import { useMultichainAddresses } from "@/lib/vela/use-multichain";
import { XCHAIN_MAX_SOL, XCHAIN_MAX_TON } from "@/lib/vela/xchain";
import { destinationForTarget } from "@/lib/vela/xchain-targets";

const USDT_CAP = tradableJetton("usdt")?.jettonCapText ?? "25";

function RouteButton({ testid, title, body, onClick }: { testid: string; title: string; body: string; onClick: () => void }) {
  return (
    <button
      type="button"
      data-testid={testid}
      onClick={onClick}
      className="flex min-h-16 w-full items-center gap-3 rounded-card border-2 border-[#e0b86a]/45 bg-[linear-gradient(180deg,rgba(224,184,106,0.12),rgba(224,184,106,0.03)_55%,rgba(0,0,0,0.35))] px-4 py-3 text-left shadow-[inset_0_1px_0_rgba(240,205,132,0.25)] active:border-[#e0b86a]"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-base font-black text-white">{title}</span>
        <span className="mt-0.5 block text-xs leading-relaxed font-bold text-[#f3e3bd]/85">{body}</span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-[#e0b86a]" aria-hidden />
    </button>
  );
}

export default function TonGramActions({ gramBalance, usdtUnits, returnTo, onDone, onClose, onBusyChange }: {
  /** Home-proven GRAM only; unknown stays null, never 0. */
  gramBalance?: string | null;
  /** Proven USDT units when known; unknown stays null. */
  usdtUnits?: string | null;
  returnTo: Extract<XchainReturn, "market" | "ton-home">;
  onDone?: () => void;
  onClose: () => void;
  /** True while a USDT trade or staking is quoting/signing/submitting: the sheet must not close. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const net = useWalletNetwork();
  const multi = useMultichainAddresses(net.mainnetAddress ?? "");
  const [verifiedLaunch, setVerifiedLaunch] = useState<boolean | null>(null);
  const [side, setSide] = useState<GramTradeSide | null>(null);
  const [usdtDirection, setUsdtDirection] = useState<DedustDirection | null>(null);
  const [sending, setSending] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [staking, setStaking] = useState(false);
  const [tradeBusy, setTradeBusy] = useState(false);
  const [stakingBusy, setStakingBusy] = useState(false);
  useEffect(() => {
    onBusyChange?.(tradeBusy || stakingBusy);
    return () => onBusyChange?.(false);
  }, [tradeBusy, stakingBusy, onBusyChange]);
  const routes = useRef<HTMLDivElement>(null);
  const openXchain = useVela((s) => s.openXchain);
  const cancelToHome = useVela((s) => s.cancelToHome);

  useEffect(() => {
    let live = true;
    void telegramLaunch().then(
      (r) => live && setVerifiedLaunch(telegramSigningAllowed(r.state)),
      () => live && setVerifiedLaunch(false),
    );
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (side) routes.current?.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [side]);

  const walletState = tonWalletState(multi?.kind);
  const ton = multi?.kind === "ok" ? multi.addresses.ton : null;
  const gate = gramActionsGate({ walletState, verifiedLaunch, unlocked: net.unlocked, hasTonAddress: Boolean(ton) });

  if (gate === "loading") {
    return <p className="mt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-sm text-muted" data-testid="ton-gram-actions-loading">Checking your wallet…</p>;
  }
  if (gate !== "ready" || !ton) {
    return (
      <div className="mt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]" data-testid="ton-gram-read-only">
        <p className="rounded-card border border-[#e0b86a]/35 bg-[#e0b86a]/10 px-4 py-3 text-sm font-bold text-pretty">
          {gate === "no-phrase"
            ? "Prices only for this wallet. It was imported with a private key, so it has no TON address to trade, send or receive GRAM with. A recovery-phrase wallet can."
            : gate === "unverified"
              ? "Prices only here. GRAM trading, Send and Receive are inside the verified Telegram app."
              : "Prices only while locked. Unlock your wallet to buy, sell, send or receive GRAM."}
        </p>
        <button
          type="button"
          onClick={() => { onClose(); cancelToHome(); }}
          className={`mt-3 h-12 w-full rounded-xl ${engravedGoldButton}`}
        >
          Go to Home
        </button>
      </div>
    );
  }

  if (usdtDirection) {
    return (
      <div className="pb-[max(1.25rem,env(safe-area-inset-bottom))]" data-testid="ton-gram-usdt-trade">
        <button type="button" data-testid="ton-gram-trade-back" onClick={() => { if (!tradeBusy) setUsdtDirection(null); }} className="mt-3 min-h-11 px-1 text-sm font-black text-[#e0b86a]">
          ← GRAM routes
        </button>
        <PinnedCoinTrade
          tradeId="usdt"
          direction={usdtDirection}
          gramPerspective
          gramBalance={gramBalance}
          holdingUnits={usdtUnits && /^\d{1,40}$/.test(usdtUnits) && BigInt(usdtUnits) > 0n ? usdtUnits : undefined}
          onDone={onDone}
          onClose={onClose}
          onBusyChange={setTradeBusy}
        />
      </div>
    );
  }

  const openSol = (next: GramTradeSide) => {
    onClose();
    openXchain(destinationForTarget("ton.ton"), returnTo, gramSolDirection(next));
  };

  return (
    <>
      <div className="mt-3 grid grid-cols-2 gap-2" data-testid="ton-gram-secondary">
        <button type="button" data-testid="ton-gram-receive" onClick={() => setReceiving(true)} className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[#e0b86a]/55 text-sm font-black text-[#e0b86a] active:bg-[#e0b86a]/10">
          <ArrowDownLeft className="size-4" aria-hidden /> Receive
        </button>
        <button type="button" data-testid="ton-gram-send" onClick={() => setSending(true)} className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[#e0b86a]/55 text-sm font-black text-[#e0b86a] active:bg-[#e0b86a]/10">
          <ArrowUpRight className="size-4" aria-hidden /> Send
        </button>
      </div>

      <div className="mt-2">
        <RouteButton
          testid="ton-gram-stake"
          title="Stake GRAM · tsTON"
          body="Tonstakers liquid staking · 1–25 GRAM · best-rate unstake · SolPortal fee $0 · no promised yield"
          onClick={() => setStaking(true)}
        />
      </div>

      {side ? (
        <div ref={routes} className="mt-3 space-y-2" data-testid={`ton-gram-${side}-routes`}>
          <p className="text-[11px] font-black tracking-[0.2em] text-[#e0b86a] uppercase">
            {side === "buy" ? "Buy GRAM with" : "Sell GRAM to"}
          </p>
          {side === "buy" ? (
            <>
              <RouteButton
                testid="ton-gram-buy-usdt"
                title="USDT"
                body={`Spend USDT, receive GRAM · pinned DeDust pool · up to ${USDT_CAP} USDT · SolPortal fee $0`}
                onClick={() => setUsdtDirection(gramUsdtDirection("buy"))}
              />
              <RouteButton
                testid="ton-gram-buy-sol"
                title="SOL"
                body={`Spend SOL, receive GRAM · Instaswap · up to ${XCHAIN_MAX_SOL} SOL · fees, including SolPortal's split, are in the quote`}
                onClick={() => openSol("buy")}
              />
            </>
          ) : (
            <>
              <RouteButton
                testid="ton-gram-sell-usdt"
                title="USDT"
                body={`Spend GRAM, receive USDT · pinned DeDust pool · up to ${DEDUST_TRADE_CAP_TON} GRAM · SolPortal fee $0`}
                onClick={() => setUsdtDirection(gramUsdtDirection("sell"))}
              />
              <RouteButton
                testid="ton-gram-sell-sol"
                title="SOL"
                body={`Spend GRAM, receive SOL · Instaswap · up to ${XCHAIN_MAX_TON} GRAM · fees, including SolPortal's split, are in the quote`}
                onClick={() => openSol("sell")}
              />
            </>
          )}
          <p className="text-[11px] text-muted">Nothing is quoted until you choose a route and enter an amount there. Beta caps apply and trades are final.</p>
        </div>
      ) : null}

      <div className="sticky bottom-0 -mx-4 mt-3 flex gap-2 border-t border-[#e0b86a]/25 bg-bg px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] before:pointer-events-none before:absolute before:inset-x-0 before:-top-7 before:h-7 before:bg-[linear-gradient(to_top,var(--color-bg),transparent)] before:content-['']" data-testid="ton-gram-sticky-trade">
        <button
          type="button"
          data-testid="ton-gram-sell"
          aria-pressed={side === "sell"}
          onClick={() => setSide("sell")}
          className={`h-14 flex-1 rounded-full border text-base font-black ${side === "sell" ? "border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "border-line bg-surface"}`}
        >
          Sell
        </button>
        <button
          type="button"
          data-testid="ton-gram-buy"
          aria-pressed={side === "buy"}
          onClick={() => setSide("buy")}
          className="h-14 flex-1 rounded-full bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] text-base font-black text-black shadow-[0_4px_24px_rgba(224,184,106,0.35)]"
        >
          Buy
        </button>
      </div>

      {sending ? (
        <TonSendScreen
          {...tonSendScreenInput(TON_SEND_FROM_MARKET_GRAM, {
            from: ton,
            walletState,
            unlocked: net.unlocked,
            gramBalance,
            usdtWallet: usdtUnits ? { units: usdtUnits } : null,
          })}
          onDone={() => onDone?.()}
          onClose={() => { setSending(false); onClose(); cancelToHome(); }}
        />
      ) : null}
      {staking ? (
        <Overlay label="Stake GRAM" surface="plain" onClose={() => { if (stakingBusy) return; setStaking(false); onClose(); cancelToHome(); }}>
          <TonGramStaking from={ton} onDone={onDone} onBusyChange={setStakingBusy} />
        </Overlay>
      ) : null}
      {receiving ? (
        <Overlay label="Receive GRAM" surface="plain" onClose={() => { setReceiving(false); onClose(); cancelToHome(); }}>
          <ReceivePanel solAddress={net.mainnetAddress ?? ""} onCopySol={() => {}} chains={["ton"]} initial="ton" />
        </Overlay>
      ) : null}
    </>
  );
}
