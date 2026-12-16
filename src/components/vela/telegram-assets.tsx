// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { ArrowLeftRight, BarChart3, Flame, Layers, Radar, Repeat, ScanLine, ShieldCheck, WalletCards } from "lucide-react";
import { useVela } from "@/lib/vela/store";
import { writePreference } from "@/lib/vela/network";
import { destinationForTarget } from "@/lib/vela/xchain-targets";
import { useVisibility } from "@/lib/telegram/mode";
import { PageBar, SettingsGroup, SettingsRow } from "@/components/vela/more-ui";

/**
 * Telegram mode: "Tools for Solana", the wallet's other chains, reached from More, not the TON front page. Telegram's
 * blockchain guidelines (https://core.telegram.org/bots/blockchain-guidelines) let a multichain TON wallet
 * send, receive, swap and stake other chains inside its own screens, so this section only opens SolPortal's
 * own in-app screens: no dApps, outside wallets, catalogs or links out.
 */
export function TelegramAssetsPage() {
  const setMore = useVela((s) => s.setMore);
  const openSwap = useVela((s) => s.openSwap);
  const openXchain = useVela((s) => s.openXchain);
  const show = useVisibility();

  return (
    <div className="pb-10" data-testid="telegram-assets">
      <PageBar title="Tools for Solana" onBack={() => useVela.getState().setTab("home")} />
      <div className="px-4">
        <SettingsGroup title="Solana">
          {show.solanaWallet ? (
            <SettingsRow art="wallets" icon={WalletCards} tone="gold" title="Mainnet Wallet" subtitle="Solana balances, send and receive" onClick={() => setMore("mainnet")} />
          ) : null}
          {show.solToTon ? (
            <SettingsRow
              art="sol-to-ton"
              icon={Repeat}
              tone="sky"
              title="SOL → GRAM"
              subtitle="Instaswap SOL to GRAM in the app"
              onClick={() => openXchain(destinationForTarget("ton.ton"), "assets")}
            />
          ) : null}
          {show.solanaSwap ? (
            <SettingsRow
              art="swap"
              icon={ArrowLeftRight}
              tone="gold"
              title="Swap Solana tokens"
              subtitle="In-app swap on your Mainnet Wallet"
              onClick={() => {
                writePreference("mainnet");
                openSwap();
              }}
            />
          ) : null}
          <SettingsRow art="activity" icon={BarChart3} tone="gold" title="Solana Market" subtitle="Solana token prices, in the app" onClick={() => setMore("solana-market")} />
          {show.solanaStake ? (
            <SettingsRow art="stake" icon={Layers} tone="sky" title="Stake SOL" subtitle="Liquid staking in the app" onClick={() => setMore("stake")} />
          ) : null}
          {show.solanaCleanup ? (
            <SettingsRow
              art="incinerator"
              icon={Flame}
              tone="orange"
              title="Clean up & reclaim rent"
              subtitle="Close empty accounts, burn spam, get SOL back"
              onClick={() => {
                writePreference("mainnet");
                setMore("incinerator");
              }}
            />
          ) : null}
          {show.xray ? (
            <SettingsRow art="xray-dragon.svg" icon={ScanLine} tone="lime" title="Wallet X-ray" subtitle="Safety report card for any address (beta)" onClick={() => window.location.assign("/xray")} />
          ) : null}
          {show.tokenCheck ? (
            <SettingsRow art="tokencheck" icon={ShieldCheck} tone="emerald" title="Token Check" subtitle="See the Trap Map before you swap" onClick={() => window.location.assign("/token-check")} />
          ) : null}
          {show.survivalRadar ? (
            <SettingsRow art="survival-radar.svg" icon={Radar} tone="gold" title="Survival Radar" subtitle="See how many liquidity pools survive" onClick={() => window.location.assign("/survival-radar")} />
          ) : null}
        </SettingsGroup>
      </div>
    </div>
  );
}
