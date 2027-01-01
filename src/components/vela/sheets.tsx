// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { privateImageSrc } from "@/lib/vela/private-image";
import { lazy, Suspense, useEffect, useState } from "react";
import { BackupSheet } from "@/components/vela/backup";
import { Check, ShieldAlert } from "lucide-react";
import { dappByHost, dappById, normalizeHost } from "@/lib/vela/dapps";
import { formatAmt, formatUsd, shortAddr } from "@/lib/vela/format";
import { intentBlocked, type TxIntent } from "@/lib/vela/provider";
import { priorityFeeSol, useVela } from "@/lib/vela/store";
import { sheetAllowed, useTelegramMode } from "@/lib/telegram/mode";
import { TOKENS, tokenBySymbol, walletTokens } from "@/lib/vela/tokens";
import { AssetSheet } from "@/components/vela/asset-sheet";
import { CardSkinSheet } from "@/components/vela/balance-card";
import { AddWalletSheet, WalletsSheet } from "@/components/vela/wallets-sheet";
import { PlaygroundOnlySheet } from "@/components/vela/playground-prompt";
import { DangerButton, engravedGoldButton, GhostButton, Overlay, percentAmount, PrimaryButton, TokenMark } from "@/components/vela/ui";
import { PRACTICE_STRIP } from "@/lib/vela/practice-pitch";
import { SendPicker } from "@/components/vela/send-picker";
import { PracticeEthSwapPanel } from "@/components/vela/practice-eth-swap-panel";
import { sendPickerNativeLogo, type SendPickerItem } from "@/lib/vela/send-picker";
import { SendAmountTemplate, SendReviewTemplate } from "@/components/vela/send-amount-review";
import { otherEcosystemDisplayName, otherEcosystemNote, OTHER_ECOSYSTEM_COINS, SEND_VISIBLE_OTHER_ECOSYSTEM_COINS, type OtherEcosystemCoin } from "@/lib/vela/other-ecosystem-registry";
import { formatUnits, parseUnits, splSendAsset, SPL_SEND_GATED, SPL_SEND_REGISTRY, type SplSendAsset } from "@/lib/vela/spl-send";

/** Lazy: mainnet swap signing code stays out of the startup bundle. */
const BnbSwapPanel = lazy(() => import("@/components/vela/bnb-swap-panel").then((m) => ({ default: m.BnbSwapPanel })));

export function Sheets() {
  const sheet = useVela((state) => state.sheet);
  const hasPlayground = useVela((state) => Boolean(state.wallet));
  const telegram = useTelegramMode();
  if (!sheet) return null;
  // Telegram: only Card style (see sheetAllowed). A refused sheet renders nothing at all, however
  // it was opened, so no Playground, dApp or coin sheet can appear in the Mini App.
  if (!sheetAllowed(sheet, telegram)) return null;
  // Simulated send / receive act on the Playground wallet; a mainnet-only device has none.
  if ((sheet.kind === "send" || sheet.kind === "receive" || sheet.kind === "eth-swap") && !hasPlayground) return <PlaygroundOnlySheet />;
  if (sheet.kind === "sign") return <SignSheet intent={sheet.intent} />;
  if (sheet.kind === "practice-swap-success") return <PracticeSwapSuccessSheet sheet={sheet} />;
  if (sheet.kind === "receive") return <ReceiveSheet coinId={sheet.coinId} />;
  if (sheet.kind === "send") return <SendSheet mint={sheet.mint} />;
  if (sheet.kind === "eth-swap") return <PracticeEthSwapSheet assetId={sheet.assetId} direction={sheet.direction} />;
  if (sheet.kind === "bnb-swap") return (
    <Suspense fallback={null}>
      <BnbSwapPanel assetId={sheet.assetId} direction={sheet.direction} practice={sheet.practice} />
    </Suspense>
  );
  if (sheet.kind === "url") return <UrlSheet />;
  if (sheet.kind === "connect") return <ConnectSheet dappId={sheet.dappId} next={sheet.next} />;
  if (sheet.kind === "wallets") return <WalletsSheet />;
  if (sheet.kind === "add-wallet") return <AddWalletSheet />;
  if (sheet.kind === "card-skin") return <CardSkinSheet />;
  if (sheet.kind === "backup") return <BackupSheet />;
  if (sheet.kind === "nft") return <NftSheet id={sheet.id} />;
  if (sheet.kind === "asset") return <AssetSheet key={sheet.token.mint} token={sheet.token} amount={sheet.amount} amountText={sheet.amountText} viewOnly={sheet.viewOnly} />;
  return null;
}

function SignSheet({ intent }: { intent: TxIntent }) {
  const approve = useVela((state) => state.approve);
  const reject = useVela((state) => state.reject);
  const holdings = useVela((state) => state.holdings);
  const priority = useVela((state) => state.priority);
  const blocked = intentBlocked(intent, holdings);
  const critical = intent.warnings.some((item) => item.level === "critical") || intent.authorities.some((item) => item.level === "critical") || intent.kind === "drain";

  const swap = intent.kind === "swap";
  return (
    <Overlay label="Review transaction" onClose={reject}>
      {/* Option 2 Yellow/Black (Joe 2026-12-29): yellow Practice pill replaces the teal banner. */}
      <p className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-[#ffd21f] px-3 py-1.5 font-mono text-[10px] font-black tracking-[0.14em] text-black uppercase">
        <span className="size-1.5 rounded-full bg-black" aria-hidden />
        {swap ? "PRACTICE · NO REAL MONEY" : `${PRACTICE_STRIP} · simulated approval`}
      </p>
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className={`font-mono text-xs tracking-[0.24em] uppercase ${swap ? "font-bold text-[#ffd21f]" : "text-muted"}`}>
            {intent.verified ? "Verified" : "Unverified"}
          </p>
          <h2 className={swap ? "mt-1 text-[28px] leading-[1.05] font-black tracking-tight uppercase" : "text-xl font-semibold"}>{intent.title}</h2>
        </div>
        {critical ? <ShieldAlert className="size-6 text-danger" /> : null}
      </div>
      <p className="mt-1 font-mono text-xs text-muted">
        {intent.origin}
        {swap ? " · Simulated approval" : ""}
      </p>

      {critical ? (
        <div className="mt-4 rounded-control border border-danger bg-bg px-3 py-3 text-sm text-danger">
          This transaction does more than the button claimed. Read the deltas before you approve.
        </div>
      ) : null}

      {intent.kind === "incinerate" ? (
        <ul className="mt-4 divide-y divide-line rounded-control border border-line">
          {intent.items.map((item) => (
            <li key={item.mint} className="flex items-center gap-3 px-3 py-3">
              <TokenMark symbol={item.symbol} src={item.image} />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{item.symbol}</p>
                <p className="text-xs text-muted">
                  {item.amount === 0 ? "Empty account" : formatAmt(item.amount, item.amount >= 1_000 ? 0 : 4)}
                  {item.valueUsd !== null ? ` · ${formatUsd(item.valueUsd)}` : " · no price"}
                  {item.action === "swap" ? " · swap to SOL" : " · burn + close"}
                  {item.swapSol ? ` · ${formatAmt(item.swapSol, 6)} SOL` : ""}
                </p>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {intent.kind === "send-nft" ? (
        <div className="mt-4 flex items-center gap-3 rounded-control border border-line px-3 py-3">
          <NftArt nft={intent.nft} className="size-14 shrink-0 rounded-control" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{intent.nft.name}</p>
            <p className="truncate text-xs text-muted">{intent.nft.collection}</p>
          </div>
          <span className="text-sm text-danger tabular-nums">−1</span>
        </div>
      ) : null}
      {intent.kind === "send-nft" ? (
        <p className="mt-2 rounded-control bg-bg px-3 py-2 font-mono text-xs break-all text-muted">To {intent.to}</p>
      ) : null}

      <div className={swap ? "mt-4 space-y-2.5" : "mt-4 space-y-2"}>
        {intent.kind === "send-nft" ? null : intent.kind === "incinerate" ? (
          <div className="rounded-control border border-line px-3 py-3 text-sm">
            <p>Rent {formatAmt(intent.rentSol, 6)} SOL</p>
            <p className="mt-1">Swaps {formatAmt(intent.swapSol, 6)} SOL</p>
            <p className="mt-1">Fee {formatAmt(intent.feeSol, 6)} SOL ({(intent.feeBps / 100).toFixed(intent.feeBps % 100 === 0 ? 0 : 1)}%) to SolPortal cold wallet</p>
            <p className="mt-2 font-medium">Net +{formatAmt(intent.netSol, 6)} SOL</p>
          </div>
        ) : intent.effects.length === 0 ? (
          <p className="rounded-control border border-line px-3 py-3 text-sm text-muted">No token movement.</p>
        ) : (
          intent.effects.map((effect, index) => (
            <div key={`${effect.symbol}-${effect.delta}`} className="relative">
              <div
                className={`flex items-center justify-between gap-3 px-3 py-3 ${
                  swap ? "rounded-2xl border border-white/10 bg-[#111113]" : "rounded-control border border-line"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5 font-bold">
                  {swap ? <TokenMark symbol={effect.symbol} /> : null}
                  <span className="truncate">{effect.symbol}</span>
                </span>
                <span
                  className={`shrink-0 text-right font-bold tabular-nums ${
                    effect.delta < 0 ? "text-[#ff7a59]" : swap ? "text-[#ffd21f]" : "text-accent"
                  }`}
                >
                  {effect.delta > 0 ? "+" : ""}
                  {formatAmt(effect.delta, 4)}
                  <span className="mt-0.5 block text-xs font-normal text-muted">{formatUsd(effect.usd)}</span>
                </span>
              </div>
              {swap && index === 0 && intent.effects.length > 1 ? (
                <span
                  aria-hidden
                  className="absolute -bottom-3.5 left-1/2 z-10 grid size-7 -translate-x-1/2 place-items-center rounded-full border border-[#ffd21f]/70 bg-black text-sm font-black text-[#ffd21f]"
                >
                  ↓
                </span>
              ) : null}
            </div>
          ))
        )}
      </div>

      {intent.kind === "message" ? (
        <p className="mt-3 rounded-control bg-bg px-3 py-3 font-mono text-xs break-all text-muted">{intent.message}</p>
      ) : null}

      {intent.authorities.length > 0 ? (
        <ul className="mt-4 space-y-2">
          {intent.authorities.map((item) => (
            <li key={item.title} className="rounded-control border border-line px-3 py-3">
              <p className={`text-sm font-medium ${item.level === "critical" ? "text-danger" : "text-fg"}`}>{item.title}</p>
              <p className="mt-1 text-xs leading-relaxed text-pretty text-muted">{item.detail}</p>
            </li>
          ))}
        </ul>
      ) : null}

      {intent.warnings.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {intent.warnings.map((item) => (
            <li key={item.title} className={swap ? "text-sm leading-relaxed font-semibold" : "text-sm"}>
              <span className={item.level === "info" ? "text-fg" : "text-danger"}>{item.title}. </span>
              <span className="text-muted">{item.detail}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <p className="mt-4 text-xs text-muted">
        Network fee {formatAmt(intent.networkFeeSol, 6)} SOL · {priority === "protect" ? "Protected" : priority === "fast" ? "Fast" : "Standard"}
        {blocked ? ` · ${blocked}` : ""}
      </p>

      <div className={`mt-4 grid gap-2 ${swap ? "grid-cols-[1fr_1.35fr]" : "grid-cols-2"}`}>
        <GhostButton
          onClick={reject}
          className={swap ? "h-14 rounded-xl border-[#ffd21f]/40 bg-black font-bold" : undefined}
        >
          Reject
        </GhostButton>
        {critical ? (
          <DangerButton
            disabled={Boolean(blocked) && intent.kind !== "drain"}
            onClick={() => approve(intent)}
            className={swap ? "h-14 rounded-xl" : undefined}
          >
            Approve anyway
          </DangerButton>
        ) : (
          <PrimaryButton
            disabled={Boolean(blocked)}
            onClick={() => approve(intent)}
            className={swap ? "h-14 rounded-xl font-black" : undefined}
            style={swap ? { background: "#ffd21f", color: "#000" } : undefined}
          >
            Approve
          </PrimaryButton>
        )}
      </div>
    </Overlay>
  );
}

/**
 * Practice swap approved sheet (Joe, 2026-12-29): mirrors mainnet's gold-check
 * Success moment so a Practice buy visibly lands instead of a 2.4s toast.
 * Clearly Practice, exact amounts, no fake transaction ID or explorer link.
 * Done lands Home like mainnet; the Swap amount was already cleared on approve.
 */
function PracticeSwapSuccessSheet({
  sheet,
}: {
  sheet: { input: string; output: string; amountIn: number; amountOut: number };
}) {
  const finish = useVela((state) => state.finishPracticeSwapSuccess);
  return (
    <div
      className="safe-header absolute inset-0 z-50 flex flex-col overflow-y-auto bg-black/85 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Practice swap complete"
    >
      <div className="flex flex-1 flex-col items-center justify-end px-6 pt-4 pb-6 text-center">
        <p className="max-w-full text-[34px] leading-tight font-semibold tracking-tight break-all tabular-nums">
          {formatAmt(sheet.amountOut, 6)} {sheet.output}
        </p>
        <p className="mt-2 text-sm text-fg/85">
          Swapped {formatAmt(sheet.amountIn, 6)} {sheet.input} → {formatAmt(sheet.amountOut, 6)} {sheet.output}
        </p>
      </div>

      <div
        className="success-rise nav-safe rounded-t-[28px] border-t border-[#e0b86a]/40 px-5 pt-3 pb-6"
        style={{ background: "linear-gradient(180deg, #1d1a14 0%, #121110 70%)" }}
      >
        <div className="flex items-center justify-center">
          <span className="h-1 w-10 rounded-full bg-[#e0b86a]/30" aria-hidden />
        </div>

        <div className="mt-4 flex flex-col items-center">
          <span
            className="success-pop relative grid size-20 place-items-center rounded-[24px] border border-[#f5dca0]/60"
            style={{
              background: "linear-gradient(145deg, #f3d48f 0%, #e0b86a 45%, #a9822f 100%)",
              boxShadow:
                "0 10px 30px rgb(224 184 106 / 0.28), inset 0 1px 0 rgb(255 255 255 / 0.45), inset 0 -2px 0 rgb(0 0 0 / 0.18)",
            }}
          >
            <span
              aria-hidden
              className="pointer-events-none absolute inset-1.5 rounded-[19px] border border-[#15130f]/15"
            />
            <Check className="size-10 text-[#15130f]" strokeWidth={3} aria-hidden />
          </span>
          <p className="mt-3 text-xl font-semibold">Practice swap complete</p>
          <p className="mt-1 text-sm text-muted">Practice — no real money moved</p>
        </div>

        <div className="mt-5">
          <PrimaryButton onClick={finish}>Done</PrimaryButton>
        </div>
      </div>
    </div>
  );
}

function ReceiveSheet({ coinId }: { coinId?: string }) {
  const practiceChainHoldings = useVela((state) => state.practiceChainHoldings);
  const wallet = useVela((state) => state.wallet);
  const holdings = useVela((state) => state.holdings);
  const receiveNft = useVela((state) => state.receiveNft);
  const cancelToHome = useVela((state) => state.cancelToHome);
  const setToast = useVela((state) => state.setToast);
  const address = wallet?.address ?? "";
  // Design 2 twin: picker first, then simulated QR detail. Practice only
  // ever shows the simulated Solana address — other networks explain.
  const [picked, setPicked] = useState<SendPickerItem | null>(null);
  useEffect(() => {
    if (!coinId || picked) return;
    const registry = OTHER_ECOSYSTEM_COINS.find((c) => c.id === coinId);
    if (registry) { setPicked({ id: registry.id, symbol: registry.symbol, name: registry.name, network: registry.chain === "bsc" ? "BNB" : "Ethereum", balance: null, usd: null, image: registry.icon, gatedReason: null }); return; }
    const native: Record<string, SendPickerItem> = {
      "eth.native": { id: "eth.native", symbol: "ETH", name: "Ethereum", network: "Ethereum", balance: null, usd: null, image: sendPickerNativeLogo("eth.native"), gatedReason: null },
      "eth.eth": { id: "eth.native", symbol: "ETH", name: "Ethereum", network: "Ethereum", balance: null, usd: null, image: sendPickerNativeLogo("eth.native"), gatedReason: null },
      "bnb.native": { id: "bnb.native", symbol: "BNB", name: "BNB Chain", network: "BNB", balance: null, usd: null, image: sendPickerNativeLogo("bnb.native"), gatedReason: null },
      "bsc.bnb": { id: "bnb.native", symbol: "BNB", name: "BNB Chain", network: "BNB", balance: null, usd: null, image: sendPickerNativeLogo("bnb.native"), gatedReason: null },
      "btc.native": { id: "btc.native", symbol: "BTC", name: "Bitcoin", network: "Bitcoin", balance: null, usd: null, image: sendPickerNativeLogo("btc.native"), gatedReason: null },
      "btc.btc": { id: "btc.native", symbol: "BTC", name: "Bitcoin", network: "Bitcoin", balance: null, usd: null, image: sendPickerNativeLogo("btc.native"), gatedReason: null },
      "ton.gram": { id: "ton.gram", symbol: "GRAM", name: "GRAM on TON", network: "TON", balance: null, usd: null, image: sendPickerNativeLogo("ton.gram"), gatedReason: null },
    };
    if (native[coinId]) setPicked(native[coinId]);
  }, [coinId, picked]);

  if (!picked) {
    const items: SendPickerItem[] = [
      ...TOKENS.filter((t) => t.symbol === "SOL" || t.symbol === "USDC").map((token): SendPickerItem => {
        const balance = holdings[token.symbol] ?? 0;
        return { id: token.mint, symbol: token.symbol, name: token.name, network: "Solana",
          balance, usd: token.priceUsd > 0 ? balance * token.priceUsd : null,
          image: token.image ?? null, gatedReason: null, pinHeld: true };
      }),
      { id: "btc.native", symbol: "BTC", name: "Bitcoin", network: "Bitcoin", balance: practiceChainHoldings["btc.btc"]?.amount ?? 0, usd: null, image: sendPickerNativeLogo("btc.native"), gatedReason: null, note: "Bitcoin address" },
      { id: "eth.native", symbol: "ETH", name: "Ethereum", network: "Ethereum", balance: null, usd: null, image: sendPickerNativeLogo("eth.native"), gatedReason: null, note: "Ethereum address" },
      { id: "bnb.native", symbol: "BNB", name: "BNB Chain", network: "BNB", balance: practiceChainHoldings["bsc.bnb"]?.amount ?? 0, usd: null, image: sendPickerNativeLogo("bnb.native"), gatedReason: null, note: "BNB Chain address" },
      ...OTHER_ECOSYSTEM_COINS.map((coin): SendPickerItem => ({
        id: coin.id, symbol: coin.symbol, name: otherEcosystemDisplayName(coin),
        network: coin.chain === "bsc" ? "BNB" : "Ethereum",
        balance: null, usd: null, image: coin.icon, gatedReason: null,
        note: otherEcosystemNote(coin),
      })),
      { id: "ton.gram", symbol: "GRAM", name: "GRAM on TON", network: "TON", balance: practiceChainHoldings["ton.gram"]?.amount ?? practiceChainHoldings["ton.ton"]?.amount ?? 0, usd: null, image: sendPickerNativeLogo("ton.gram"), gatedReason: null, note: "Receive in Telegram" },
    ];
    return (
      <Overlay label="Receive" onClose={cancelToHome}>
        <SendPicker
          practice
          title="Receive"
          subtitle="Pick a coin and network. Check both before sharing."
          actionLabel="Receive"
          footer="Same symbol, different network = different address."
          sendableLabel="Receive on other networks"
          items={items}
          onCancel={cancelToHome}
          onPick={setPicked}
        />
      </Overlay>
    );
  }

  const solana = picked.network === "Solana";
  return (
    <Overlay label="Receive" onClose={cancelToHome}>
      <h2 className="text-center font-serif text-[34px] leading-none font-semibold text-[#f7f1e3]">Receive {picked.symbol}</h2>
      <p className="mt-2 text-center text-sm text-muted">{picked.network} network only · Practice</p>
      <button type="button" onClick={() => setPicked(null)} className="mx-auto mt-3 block rounded-full border border-[#e0b86a]/35 px-4 py-1.5 text-xs font-bold text-[#f3e3bd]">
        ← Pick another coin
      </button>
      {solana ? (
        <>
          <div className="mt-4 rounded-control border border-danger px-3 py-3 text-sm text-danger">
            Simulated address. Sending real SOL here burns it. Nobody has the key.
          </div>
          <div className="mx-auto mt-5 w-full max-w-[320px] rounded-[24px] border border-[#e0b86a]/40 bg-[linear-gradient(180deg,#1d1710,#0e0c09)] p-4">
            <div className="grid grid-cols-8 gap-1 rounded-[18px] bg-[#f6f0e3] p-3">
              {Array.from({ length: 64 }, (_, index) => {
                const code = address.charCodeAt(index % Math.max(address.length, 1)) || 0;
                const on = (code + index) % 3 !== 0;
                return <span key={index} className={`h-4 ${on ? "bg-[#15130f]" : "bg-transparent"}`} />;
              })}
            </div>
          </div>
          <p className="mt-5 text-center font-mono text-[11px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">Your simulated Solana address</p>
          <p className="mt-2 font-mono text-xs break-all text-center text-muted">{address}</p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <button
              type="button"
              className={`flex h-12 items-center justify-center rounded-full px-4 text-[15px] ${engravedGoldButton}`}
              onClick={() => {
                void navigator.clipboard?.writeText(address);
                setToast("Copied a simulated address. Do not fund it.");
              }}
            >
              Copy address
            </button>
            <button
              type="button"
              className="flex h-12 items-center justify-center rounded-full border border-[#e0b86a]/45 px-4 text-[15px] font-bold text-[#f3e3bd]"
              onClick={() => setToast("Practice address — sharing stays off so nobody funds it.")}
            >
              Share
            </button>
          </div>
          <p className="mt-4 text-center text-xs text-muted">Works for SOL, tokens and NFTs in Practice. USDC on Solana uses this address · USDC on Ethereum does not.</p>
          <div className="mt-2">
            <GhostButton onClick={receiveNft}>Simulate a friend sending you an NFT</GhostButton>
          </div>
        </>
      ) : (() => {
        const simulated = picked.network === "Bitcoin" ? "bc1qpractice000000000000000000000000000000"
          : picked.network === "TON" ? "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c"
          : "0x0000000000000000000000000000000000000000";
        return (
        <>
          <div className="mt-4 rounded-control border border-danger px-3 py-3 text-sm text-danger">
            Simulated {picked.network} address. Sending real {picked.symbol} here burns it. Nobody has the key.
          </div>
          <div className="mx-auto mt-5 w-full max-w-[320px] rounded-[24px] border border-[#e0b86a]/40 bg-[linear-gradient(180deg,#1d1710,#0e0c09)] p-4">
            <div className="grid grid-cols-8 gap-1 rounded-[18px] bg-[#f6f0e3] p-3" aria-label={`Simulated ${picked.symbol} on ${picked.network} QR`}>
              {Array.from({ length: 64 }, (_, index) => {
                const code = simulated.charCodeAt(index % simulated.length) || 0;
                const on = (code + index) % 3 !== 0;
                return <span key={index} className={`h-4 ${on ? "bg-[#15130f]" : "bg-transparent"}`} />;
              })}
            </div>
          </div>
          <p className="mt-5 text-center font-mono text-[11px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">Your simulated {picked.network} address</p>
          <p className="mt-2 font-mono text-xs break-all text-center text-muted">{simulated}</p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <button type="button" className={`flex h-12 items-center justify-center rounded-full px-4 text-[15px] ${engravedGoldButton}`}
              onClick={() => { void navigator.clipboard?.writeText(simulated); setToast("Copied a simulated address. Do not fund it."); }}>Copy address</button>
            <button type="button" className="flex h-12 items-center justify-center rounded-full border border-[#e0b86a]/45 px-4 text-[15px] font-bold text-[#f3e3bd]"
              onClick={() => setToast("Practice address — sharing stays off so nobody funds it.")}>Share</button>
          </div>
          <p className="mt-4 text-center text-xs text-muted">{picked.symbol} on {picked.network} only in Practice. Real {picked.symbol} needs your mainnet {picked.network} address{picked.network === "TON" ? " or Telegram" : ""} — never send it here.</p>
        </>
        );
      })()}
    </Overlay>
  );
}

function SendSheet({ mint }: { mint?: string }) {
  const practiceChainHoldings = useVela((state) => state.practiceChainHoldings);
  const holdings = useVela((state) => state.holdings);
  const setMore = useVela((state) => state.setMore);
  const priority = useVela((state) => state.priority);
  const setSheet = useVela((state) => state.setSheet);
  const cancelToHome = useVela((state) => state.cancelToHome);
  const [symbol, setSymbol] = useState(() => TOKENS.find((t) => t.mint === mint)?.symbol ?? "SOL");
  // Market registry preselect: exact mint opens its simulated form;
  // an unknown/gated mint opens the picker — never a SOL fallback.
  const [spl, setSpl] = useState<SplSendAsset | null>(() =>
    mint && !TOKENS.some((t) => t.mint === mint) ? splSendAsset(mint) : null);
  const [splStage, setSplStage] = useState<"form" | "review" | "done">("form");
  const knownMint = !mint || mint === "ton.gram" || mint === "eth.native" || mint === "bnb.native" || mint === "btc.native"
    || TOKENS.some((t) => t.mint === mint) || splSendAsset(mint) !== null
    || SEND_VISIBLE_OTHER_ECOSYSTEM_COINS.some((c) => c.id === mint);
  // Design 2 Vault Treasury twin: no preselected mint = picker first.
  const [picking, setPicking] = useState(!mint || !knownMint);
  const [gram, setGram] = useState(mint === "ton.gram");
  const [gramReview, setGramReview] = useState(false);
  const [gramDone, setGramDone] = useState(false);
  const [btc, setBtc] = useState(mint === "btc.native");
  const [btcReview, setBtcReview] = useState(false);
  const [btcDone, setBtcDone] = useState(false);
  // PR3/PR4/PR5 Practice twin: native ETH/BNB + pinned USDC/USDT on
  // Ethereum/BNB Chain simulated, no signer reachable.
  const [erc20, setErc20] = useState<OtherEcosystemCoin | null>(() => SEND_VISIBLE_OTHER_ECOSYSTEM_COINS.find((c) => c.id === mint) ?? null);
  const [evmNative, setEvmNative] = useState<"eth" | "bnb" | null>(mint === "eth.native" ? "eth" : mint === "bnb.native" ? "bnb" : null);
  const [ethStage, setEthStage] = useState<"form" | "review" | "done" | null>(mint === "eth.native" || mint === "bnb.native" || erc20 ? "form" : null);
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const token = tokenBySymbol(symbol);
  const value = Number(amount);
  const fee = priorityFeeSol(priority);
  const enough = value > 0 && value <= (holdings[symbol] ?? 0) && (symbol === "SOL" ? value + fee <= (holdings.SOL ?? 0) : fee <= (holdings.SOL ?? 0));

  function review() {
    const intent: TxIntent = {
      kind: "send",
      origin: "https://solportal.wallet",
      site: "SolPortal Send",
      verified: true,
      title: `Send ${symbol}`,
      symbol,
      amount: value,
      to: to.trim() || "Unknown address",
      networkFeeSol: fee,
      effects: [{ symbol, delta: -value, usd: -value * token.priceUsd }],
      authorities: [],
      warnings: to.trim().length < 32 ? [{ level: "warn", title: "Address looks short", detail: "A real Solana address is 32 bytes, base58." }] : [],
    };
    setSheet({ kind: "sign", intent });
  }

  if (picking) {
    const items: SendPickerItem[] = [
      ...TOKENS.map((token): SendPickerItem => {
        const balance = holdings[token.symbol] ?? 0;
        return {
          id: token.mint, symbol: token.symbol, name: token.name, network: "Solana",
          balance, usd: token.priceUsd > 0 ? balance * token.priceUsd : null,
          image: token.image ?? null, gatedReason: null,
        };
      }),
      // Actual Market registry coins (exact mint) + gated Market
      // coins with tap-why reasons; balance 0 in Practice, never seeded.
      ...SPL_SEND_REGISTRY.filter((row) => !TOKENS.some((t) => t.mint === row.mint)).map((row): SendPickerItem => ({
        id: row.mint, symbol: row.symbol, name: row.name, network: "Solana",
        balance: 0, usd: null, image: null, gatedReason: null,
      })),
      ...SPL_SEND_GATED.map((row): SendPickerItem => ({
        id: row.mint, symbol: row.symbol, name: row.name, network: "Solana",
        balance: 0, usd: null, image: null, gatedReason: row.reason,
      })),
      { id: "eth.native", symbol: "ETH", name: "Ethereum", network: "Ethereum", balance: 0.25, usd: null, image: sendPickerNativeLogo("eth.native"),
        gatedReason: null },
      { id: "bnb.native", symbol: "BNB", name: "BNB Chain", network: "BNB", balance: practiceChainHoldings["bsc.bnb"]?.amount ?? 0, usd: null, image: sendPickerNativeLogo("bnb.native"),
        gatedReason: null },
      ...SEND_VISIBLE_OTHER_ECOSYSTEM_COINS.map((coin): SendPickerItem => ({
        id: coin.id, symbol: coin.symbol, name: otherEcosystemDisplayName(coin),
        network: coin.chain === "bsc" ? "BNB" : "Ethereum", balance: null, usd: null,
        image: coin.icon, gatedReason: null,
        note: otherEcosystemNote(coin),
      })),
      { id: "btc.native", symbol: "BTC", name: "Bitcoin", network: "Bitcoin", balance: practiceChainHoldings["btc.btc"]?.amount ?? 0, usd: null, image: sendPickerNativeLogo("btc.native"),
        gatedReason: null },
      // TON tab: GRAM only, simulated here. Jettons stay in Telegram, no gated rows.
      { id: "ton.gram", symbol: "GRAM", name: "GRAM on TON", network: "TON", balance: practiceChainHoldings["ton.gram"]?.amount ?? practiceChainHoldings["ton.ton"]?.amount ?? 0, usd: null, image: sendPickerNativeLogo("ton.gram"), gatedReason: null },
    ];
    return (
      <Overlay label="Send" onClose={cancelToHome}>
        <SendPicker
          practice
          items={items}
          onCancel={cancelToHome}
          onPick={(item) => {
            if (item.id === "ton.gram") { setGram(true); setPicking(false); return; }
            if (item.id === "eth.native") { setAmount(""); setTo(""); setErc20(null); setEvmNative("eth"); setEthStage("form"); setPicking(false); return; }
            if (item.id === "bnb.native") { setAmount(""); setTo(""); setErc20(null); setEvmNative("bnb"); setEthStage("form"); setPicking(false); return; }
            if (item.id === "btc.native") { setAmount(""); setTo(""); setBtc(true); setPicking(false); return; }
            const coin = SEND_VISIBLE_OTHER_ECOSYSTEM_COINS.find((c) => c.id === item.id);
            if (coin) { setAmount(""); setTo(""); setErc20(coin); setEvmNative(null); setEthStage("form"); setPicking(false); return; }
            const token = TOKENS.find((t) => t.mint === item.id);
            if (token) { setSpl(null); setSymbol(token.symbol); setPicking(false); return; }
            const asset = splSendAsset(item.id);
            if (!asset) return; // gated/copycat ids never route
            setAmount(""); setTo(""); setSpl(asset); setSplStage("form"); setPicking(false);
          }}
        />
      </Overlay>
    );
  }

  if (spl) {
    const coin = { symbol: spl.symbol, network: "Solana", mode: "Practice" as const, image: null, identityLabel: "Mint", identity: spl.mint };
    const units = parseUnits(amount, spl.decimals);
    if (splStage === "done") return (
      <Overlay label={`Send ${spl.symbol}`} onClose={cancelToHome}>
        <div className="rounded-[28px] border border-[#e0b86a]/30 bg-[#12100d] p-5" data-testid="practice-spl-done">
          <p className="text-lg font-black text-[#f7f1e3]">Practice {spl.symbol} send simulated. No real money moved.</p>
          <button type="button" onClick={cancelToHome} className="mt-4 h-12 w-full rounded-2xl border border-white/10 text-sm font-bold">Close</button>
        </div>
      </Overlay>
    );
    if (splStage === "review") return (
      <Overlay label={`Review ${spl.symbol} send`} onClose={cancelToHome}>
        <SendReviewTemplate coin={coin} amountLabel={`${amount} ${spl.symbol}`} amountUsdLabel={null}
          rows={[{ label: "You send", value: `${amount} ${spl.symbol} on Solana` }, { label: "Network", value: "Solana" },
            { label: "Mint", value: spl.mint, mono: true },
            { label: "Recipient (full)", value: to.trim(), mono: true },
            { label: "Recipient gets", value: `${amount} ${spl.symbol}` },
            { label: "Network fee", value: "Simulated" },
            { label: "Beta cap", value: `${formatUnits(spl.unitCeiling, spl.decimals)} ${spl.symbol} and 1 SOL of value mainnet · Practice caps removed` },
            { label: "SolPortal fee", value: "$0" },
            { label: "Check", value: "Practice simulated — nothing broadcasts" }]}
          finality={`Practice only — simulated ${spl.symbol} on Solana. No real money moves, and never send real ${spl.symbol} to a Practice address.`}
          onBack={() => setSplStage("form")}
          swipe={<button type="button" onClick={() => setSplStage("done")} className={`h-14 w-full rounded-2xl text-[16px] ${engravedGoldButton}`}>Simulate send {amount} {spl.symbol} on Solana</button>} />
      </Overlay>
    );
    return (
      <Overlay label={`Send ${spl.symbol}`} onClose={cancelToHome}>
        <SendAmountTemplate coin={coin} balanceLabel={`Practice ${spl.symbol}`} balanceUsdLabel={null}
          amount={amount} onAmount={setAmount} amountUsdLabel={null}
          percentDisabled onPercent={() => undefined}
          recipient={to} onRecipient={setTo} recipientPlaceholder="Destination Solana address"
          warning={`Practice only — simulated ${spl.symbol} on Solana. No real money moves.`}
          capLine={`Practice caps removed. Mainnet beta cap: ${formatUnits(spl.unitCeiling, spl.decimals)} ${spl.symbol} and 1 SOL of value per send including recipient-account rent. SolPortal fee: $0.`}
          reviewDisabled={!(units !== null && to.trim().length >= 32)} reviewLabel="Review send"
          onReview={() => setSplStage("review")} onCancel={cancelToHome} />
      </Overlay>
    );
  }
  if (gram) {
    const coin = { symbol: "GRAM", network: "TON", mode: "Practice", image: sendPickerNativeLogo("ton.gram"), identityLabel: "Native coin", identity: null };
    if (gramDone) return (
      <Overlay label="Send GRAM" onClose={cancelToHome}>
        <div className="rounded-[28px] border border-[#e0b86a]/30 bg-[#12100d] p-5" data-testid="practice-gram-done">
          <p className="text-lg font-black text-[#f7f1e3]">Practice GRAM send simulated. No real money moved.</p>
          <button type="button" onClick={cancelToHome} className="mt-4 h-12 w-full rounded-2xl border border-white/10 text-sm font-bold">Close</button>
        </div>
      </Overlay>
    );
    if (gramReview) return (
      <Overlay label="Review GRAM send" onClose={cancelToHome}>
        <SendReviewTemplate coin={coin} amountLabel={`${amount} GRAM`} amountUsdLabel={null}
          rows={[{ label: "Network", value: "TON" }, { label: "Recipient (full)", value: to.trim(), mono: true },
            { label: "Recipient gets", value: `${amount} GRAM` }, { label: "Beta cap", value: "75 GRAM mainnet · Practice caps removed" },
            { label: "SolPortal fee", value: "$0" }]}
          finality="Practice only — simulated GRAM on TON. No real money moves, and never send real GRAM to a Practice address."
          onBack={() => setGramReview(false)}
          swipe={<button type="button" onClick={() => setGramDone(true)} className={`h-14 w-full rounded-2xl text-[16px] ${engravedGoldButton}`}>Simulate send {amount} GRAM on TON</button>} />
      </Overlay>
    );
    return (
      <Overlay label="Send GRAM" onClose={cancelToHome}>
        <SendAmountTemplate coin={coin} balanceLabel="Practice GRAM" balanceUsdLabel={null}
          amount={amount} onAmount={setAmount} amountUsdLabel={null}
          percentDisabled onPercent={() => undefined}
          recipient={to} onRecipient={setTo} recipientPlaceholder="Destination TON address (UQ… or EQ…)"
          warning="Practice only — simulated GRAM on TON. No real money moves."
          capLine="Practice caps removed. Mainnet beta cap: 75 GRAM per send. SolPortal fee: $0."
          reviewDisabled={!(value > 0 && to.trim().length >= 48)} reviewLabel="Review send"
          onReview={() => setGramReview(true)} onCancel={cancelToHome} />
      </Overlay>
    );
  }
  if (btc) {
    const coin = { symbol: "BTC", network: "Bitcoin", mode: "Practice" as const, image: sendPickerNativeLogo("btc.native"), identityLabel: "Native coin", identity: null };
    if (btcDone) return (
      <Overlay label="Send BTC" onClose={cancelToHome}>
        <div className="rounded-[28px] border border-[#e0b86a]/30 bg-[#12100d] p-5" data-testid="practice-btc-done">
          <p className="text-lg font-black text-[#f7f1e3]">Practice BTC send simulated. No real money moved.</p>
          <button type="button" onClick={cancelToHome} className="mt-4 h-12 w-full rounded-2xl border border-white/10 text-sm font-bold">Close</button>
        </div>
      </Overlay>
    );
    if (btcReview) return (
      <Overlay label="Review BTC send" onClose={cancelToHome}>
        <SendReviewTemplate coin={coin} amountLabel={`${amount} BTC`} amountUsdLabel={null}
          rows={[{ label: "Network", value: "Bitcoin" }, { label: "Recipient (full)", value: to.trim(), mono: true },
            { label: "Recipient gets", value: `${amount} BTC` }, { label: "Miner fee", value: "Simulated" },
            { label: "Beta cap", value: "0.002 BTC and 1 SOL of value mainnet · Practice caps removed" },
            { label: "SolPortal fee", value: "$0" }]}
          finality="Practice only — simulated BTC on Bitcoin. No real money moves, and never send real BTC to a Practice address."
          onBack={() => setBtcReview(false)}
          swipe={<button type="button" onClick={() => setBtcDone(true)} className={`h-14 w-full rounded-2xl text-[16px] ${engravedGoldButton}`}>Simulate send {amount} BTC on Bitcoin</button>} />
      </Overlay>
    );
    return (
      <Overlay label="Send BTC" onClose={cancelToHome}>
        <SendAmountTemplate coin={coin} balanceLabel="Practice BTC" balanceUsdLabel={null}
          amount={amount} onAmount={setAmount} amountUsdLabel={null}
          percentDisabled onPercent={() => undefined}
          recipient={to} onRecipient={setTo} recipientPlaceholder="Destination Bitcoin address (bc1… / 1… / 3…)"
          warning="Practice only — simulated BTC on Bitcoin. No real money moves."
          capLine="Practice caps removed. Mainnet beta cap: 0.002 BTC and 1 SOL of value per send including the miner fee. SolPortal fee: $0."
          reviewDisabled={!(value > 0 && to.trim().length >= 26)} reviewLabel="Review send"
          onReview={() => setBtcReview(true)} onCancel={cancelToHome} />
      </Overlay>
    );
  }
  if (ethStage) {
    const isBnb = erc20 ? erc20.chain === "bsc" : evmNative === "bnb";
    const network = isBnb ? "BNB Chain" : "Ethereum";
    const symbol = erc20 ? erc20.symbol : isBnb ? "BNB" : "ETH";
    const ethCoin = erc20
      ? { symbol: erc20.symbol, network, mode: "Practice" as const,
          image: erc20.icon, identityLabel: "Contract", identity: erc20.contract }
      : { symbol, network, mode: "Practice" as const,
          image: sendPickerNativeLogo(isBnb ? "bnb.native" : "eth.native"), identityLabel: "Native coin", identity: null };
    if (ethStage === "form") {
      return (
        <Overlay label="Send" onClose={cancelToHome}>
          <SendAmountTemplate
            coin={ethCoin}
            balanceLabel={erc20 ? `Practice ${symbol} on ${network}` : isBnb ? "Practice BNB" : "0.25 ETH"}
            balanceUsdLabel={null}
            amount={amount}
            onAmount={setAmount}
            amountUsdLabel={null}
            percentDisabled={Boolean(erc20) || isBnb}
            onPercent={(pct) => setAmount(percentAmount(0.25, 0.25, pct))}
            recipient={to}
            onRecipient={setTo}
            recipientPlaceholder={`Destination ${network} address (0x…)`}
            warning={erc20
              ? isBnb
                ? erc20.binancePeg
                  ? `Practice only — simulated Binance-Peg ${symbol} on BNB Chain, not ${symbol} on Solana or Ethereum. No real money moves, and never send real ${symbol} to a Practice address.`
                  : `Practice only — simulated ${symbol} on BNB Chain at its exact pinned contract. No real money moves, and never send real ${symbol} to a Practice address.`
                : `Practice only — simulated ${symbol} on Ethereum, not ${symbol} on Solana. No real money moves, and never send real ${symbol} to a Practice address.`
              : `Practice only — simulated ${symbol} on ${network}. No real money moves, and never send real ${symbol} to a Practice address.`}
            capLine={erc20
              ? `Practice caps removed. Mainnet beta cap: ${erc20.unitCap.toLocaleString("en-US")} ${symbol} and 1 SOL of value per send including the gas maximum. SolPortal fee: $0.`
              : `Practice caps removed. Mainnet beta cap: ${isBnb ? "0.2 BNB" : "0.04 ETH"} and 1 SOL of value per send. SolPortal fee: $0.`}
            reviewDisabled={!(value > 0 && (erc20 || isBnb || value <= 0.25) && /^0x[0-9a-fA-F]{40}$/.test(to.trim()))}
            reviewLabel="Review send"
            onReview={() => setEthStage("review")}
            onCancel={cancelToHome}
          />
        </Overlay>
      );
    }
    if (ethStage === "review") {
      return (
        <Overlay label="Review send" onClose={cancelToHome}>
          <SendReviewTemplate
            coin={ethCoin}
            amountLabel={`${amount} ${symbol}${erc20 ? ` on ${network}` : ""}`}
            amountUsdLabel={null}
            rows={[
              { label: "You send", value: `${amount} ${symbol}${erc20 ? ` on ${network}` : ""}` },
              { label: "Recipient gets", value: `${amount} ${symbol}` },
              { label: "Network", value: network },
              { label: erc20 ? "Contract" : "Asset", value: erc20 ? erc20.contract : "Native coin", mono: Boolean(erc20) },
              { label: "Recipient wallet address", value: to.trim(), mono: true },
              { label: "Network fee", value: "Simulated" },
              { label: "SolPortal fee", value: "$0" },
              { label: "Check", value: "Practice simulated — nothing broadcasts" },
            ]}
            finality="Practice sends are simulated and final nowhere."
            onBack={() => setEthStage("form")}
            swipe={(
              <button type="button" className={`h-14 w-full rounded-2xl text-[15px] ${engravedGoldButton}`} onClick={() => setEthStage("done")}>
                Confirm Practice send {amount} {symbol} on {network}
              </button>
            )}
          />
        </Overlay>
      );
    }
    return (
      <Overlay label="Send" onClose={cancelToHome}>
        <div className="rounded-[28px] border border-[#e0b86a]/25 bg-[#12100d] p-5">
          <h3 className="font-serif text-[28px] font-semibold text-[#f7f1e3]">Practice {symbol} sent</h3>
          <p role="status" className="mt-3 text-sm text-[#f3e3bd]">Simulated only — no real {symbol} moved and nothing broadcast.</p>
          <button type="button" className="mt-4 h-14 w-full rounded-2xl bg-[#e0b86a] text-[15px] font-bold text-black" onClick={cancelToHome}>Done</button>
        </div>
      </Overlay>
    );
  }

  const practiceUsd = (n: number) => (token.priceUsd > 0 ? formatUsd(n * token.priceUsd) : null);
  return (
    <Overlay label="Send" onClose={cancelToHome}>
      <div className="mb-3 flex min-w-0 gap-2 overflow-x-auto">
        {walletTokens().filter((item) => (holdings[item.symbol] ?? 0) > 0).map((item) => (
          <button key={item.symbol} onClick={() => setSymbol(item.symbol)}
            className={`h-10 shrink-0 rounded-full border px-3 text-sm ${symbol === item.symbol ? "border-accent bg-accent text-on-accent" : "border-line"}`}>
            {item.symbol}
          </button>
        ))}
        <button type="button" className="h-10 shrink-0 px-2 text-sm text-accent"
          onClick={() => { setSheet(null); setMore("collectibles"); }}>
          Send an NFT
        </button>
      </div>
      <SendAmountTemplate
        coin={{
          symbol, network: "Solana", mode: "Practice",
          image: token.image ?? null,
          identityLabel: symbol === "SOL" ? "Native coin" : "Mint",
          identity: symbol === "SOL" ? null : token.mint,
        }}
        balanceLabel={`${formatAmt(holdings[symbol] ?? 0)} ${symbol}`}
        balanceUsdLabel={practiceUsd(holdings[symbol] ?? 0)}
        amount={amount}
        onAmount={setAmount}
        amountUsdLabel={value > 0 ? practiceUsd(value) : null}
        percentDisabled={!(holdings[symbol] ?? 0)}
        onPercent={(pct) => {
          const bal = holdings[symbol] ?? 0;
          setAmount(percentAmount(bal, symbol === "SOL" ? bal - 0.01 : bal, pct));
        }}
        recipient={to}
        onRecipient={setTo}
        recipientPlaceholder="Destination Solana address"
        warning={`Practice only — simulated ${symbol} on Solana. No real money moves, and never send real ${symbol} to a Practice address.`}
        capLine="Practice caps removed. Mainnet beta caps show on review there. SolPortal fee: $0."
        reviewDisabled={!enough}
        reviewLabel="Review send"
        onReview={review}
        onCancel={cancelToHome}
      />
    </Overlay>
  );
}

function UrlSheet() {
  const setSheet = useVela((state) => state.setSheet);
  const cancelToHome = useVela((state) => state.cancelToHome);
  const openDapp = useVela((state) => state.openDapp);
  const openExternal = useVela((state) => state.openExternal);
  const [value, setValue] = useState("");

  function go() {
    const host = normalizeHost(value);
    const known = host ? dappByHost(host) : undefined;
    setSheet(null);
    if (known) openDapp(known.id);
    else openExternal(value || "https://unknown.example");
  }

  return (
    <Overlay label="Open link" onClose={cancelToHome}>
      <h2 className="text-xl font-semibold">Open a link</h2>
      <p className="mt-2 text-sm text-muted">Only http and https links. Directory hosts open the sandbox preview; anything else stops on a warning. You can open the real site in a new tab from there — the sandbox wallet cannot connect to it.</p>
      <input
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder="https://"
        className="mt-4 h-12 w-full rounded-control border border-line bg-bg px-3 text-sm outline-none"
      />
      <div className="mt-4">
        <PrimaryButton onClick={go}>Open</PrimaryButton>
      </div>
    </Overlay>
  );
}

function ConnectSheet({ dappId, next }: { dappId: string; next: TxIntent | { redirect: "swap" } | null }) {
  const dapp = dappById(dappId);
  const wallet = useVela((state) => state.wallet);
  const connectSite = useVela((state) => state.connectSite);
  const setSheet = useVela((state) => state.setSheet);
  const setTab = useVela((state) => state.setTab);
  const closeBrowser = useVela((state) => state.closeBrowser);
  const cancelToHome = useVela((state) => state.cancelToHome);
  if (!dapp) return null;

  return (
    <Overlay label="Connect" onClose={cancelToHome}>
      <p className="font-mono text-xs tracking-widest text-muted uppercase">Connect</p>
      <h2 className="mt-1 text-2xl font-semibold">{dapp.name}</h2>
      <p className="mt-2 text-sm leading-relaxed text-pretty text-muted">
        The site can request transactions. SolPortal simulates each one. The site never receives the key, only a public address ({wallet ? shortAddr(wallet.address) : "—"}).
      </p>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <GhostButton onClick={cancelToHome}>Reject</GhostButton>
        <PrimaryButton
          onClick={() => {
            connectSite(dapp.id);
            if (next && "redirect" in next) {
              closeBrowser();
              setTab("swap");
              setSheet(null);
              return;
            }
            if (next) setSheet({ kind: "sign", intent: next });
            else setSheet(null);
          }}
        >
          Connect
        </PrimaryButton>
      </div>
    </Overlay>
  );
}

export function NftArt({ nft, className }: { nft: { image?: string | null; pattern?: string }; className?: string }) {
  const image = privateImageSrc(nft.image);
  return image ? (
    <img src={image} referrerPolicy="no-referrer" alt="" className={`border border-line object-cover ${className ?? ""}`} />
  ) : (
    <div className={`border border-line ${nft.pattern ?? "bg-surface-2"} ${className ?? ""}`} />
  );
}

function NftSheet({ id }: { id: string }) {
  const nft = useVela((state) => state.nfts.find((item) => item.id === id) ?? null);
  const watching = useVela((state) => Boolean(state.watchAddress));
  const priority = useVela((state) => state.priority);
  const setSheet = useVela((state) => state.setSheet);
  const cancelToHome = useVela((state) => state.cancelToHome);
  const [sending, setSending] = useState(false);
  const [to, setTo] = useState("");
  if (!nft) {
    return (
      <Overlay label="Collectible" onClose={cancelToHome}>
        <p className="text-sm text-muted">This NFT is no longer in the wallet.</p>
      </Overlay>
    );
  }
  const address = to.trim();
  function review() {
    if (!nft) return;
    const intent: TxIntent = {
      kind: "send-nft",
      origin: "https://solportal.wallet",
      site: "SolPortal Send",
      verified: true,
      title: `Send ${nft.name}`,
      nft,
      to: address || "Unknown address",
      networkFeeSol: priorityFeeSol(priority),
      effects: [],
      authorities: [],
      warnings:
        address.length < 32
          ? [{ level: "warn", title: "Address looks short", detail: "A real Solana address is 32 bytes, base58." }]
          : [{ level: "info", title: "NFT transfers are final", detail: "Double-check the address. Nobody can reverse it." }],
    };
    setSheet({ kind: "sign", intent });
  }
  return (
    <Overlay label={nft.name} onClose={cancelToHome}>
      <NftArt nft={nft} className="aspect-square w-full rounded-card" />
      <h2 className="mt-4 text-xl font-semibold">{nft.name}</h2>
      <p className="text-sm text-muted">{nft.collection}</p>
      {watching ? null : sending ? (
        <div className="mt-4">
          <input
            value={to}
            autoFocus
            onChange={(event) => setTo(event.target.value)}
            placeholder="Destination address"
            className="h-12 w-full rounded-control border border-line bg-bg px-3 font-mono text-xs outline-none"
          />
          <div className="mt-3 grid grid-cols-2 gap-2">
            <GhostButton onClick={cancelToHome}>Cancel</GhostButton>
            <PrimaryButton disabled={!address} onClick={review}>
              Review
            </PrimaryButton>
          </div>
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-2">
          <PrimaryButton onClick={() => setSending(true)}>Send</PrimaryButton>
          <GhostButton onClick={() => setSheet({ kind: "receive" })}>Receive</GhostButton>
        </div>
      )}
    </Overlay>
  );
}


function PracticeEthSwapSheet({ assetId, direction }: { assetId: string; direction: "buy" | "sell" }) {
  const setSheet = useVela((state) => state.setSheet);
  return (
    <Overlay label="Practice swap with ETH" surface="plain" onClose={() => setSheet(null)}>
      <PracticeEthSwapPanel assetId={assetId} direction={direction} onClose={() => setSheet(null)} />
    </Overlay>
  );
}
