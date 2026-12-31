// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { privateImageSrc } from "@/lib/vela/private-image";
import { useState } from "react";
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
import { DangerButton, engravedGoldButton, GhostButton, Overlay, PercentChips, percentAmount, PrimaryButton, TokenMark } from "@/components/vela/ui";
import { PRACTICE_STRIP } from "@/lib/vela/practice-pitch";
import { SendPicker } from "@/components/vela/send-picker";
import type { SendPickerItem } from "@/lib/vela/send-picker";
import { TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";

export function Sheets() {
  const sheet = useVela((state) => state.sheet);
  const hasPlayground = useVela((state) => Boolean(state.wallet));
  const telegram = useTelegramMode();
  if (!sheet) return null;
  // Telegram: only Card style (see sheetAllowed). A refused sheet renders nothing at all, however
  // it was opened, so no Playground, dApp or coin sheet can appear in the Mini App.
  if (!sheetAllowed(sheet, telegram)) return null;
  // Simulated send / receive act on the Playground wallet; a mainnet-only device has none.
  if ((sheet.kind === "send" || sheet.kind === "receive") && !hasPlayground) return <PlaygroundOnlySheet />;
  if (sheet.kind === "sign") return <SignSheet intent={sheet.intent} />;
  if (sheet.kind === "practice-swap-success") return <PracticeSwapSuccessSheet sheet={sheet} />;
  if (sheet.kind === "receive") return <ReceiveSheet />;
  if (sheet.kind === "send") return <SendSheet mint={sheet.mint} />;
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

function ReceiveSheet() {
  const wallet = useVela((state) => state.wallet);
  const holdings = useVela((state) => state.holdings);
  const receiveNft = useVela((state) => state.receiveNft);
  const cancelToHome = useVela((state) => state.cancelToHome);
  const setToast = useVela((state) => state.setToast);
  const address = wallet?.address ?? "";
  // Design 2 twin: picker first, then simulated QR detail. Practice only
  // ever shows the simulated Solana address — other networks explain.
  const [picked, setPicked] = useState<SendPickerItem | null>(null);

  if (!picked) {
    const items: SendPickerItem[] = [
      ...TOKENS.filter((t) => t.symbol === "SOL" || t.symbol === "USDC").map((token): SendPickerItem => {
        const balance = holdings[token.symbol] ?? 0;
        return { id: token.mint, symbol: token.symbol, name: token.name, network: "Solana",
          balance, usd: token.priceUsd > 0 ? balance * token.priceUsd : null,
          image: token.image ?? null, gatedReason: null, pinHeld: true };
      }),
      { id: "btc.native", symbol: "BTC", name: "Bitcoin", network: "Bitcoin", balance: null, usd: null, image: null, gatedReason: null, note: "Bitcoin address" },
      { id: "eth.native", symbol: "ETH", name: "Ethereum", network: "Ethereum", balance: null, usd: null, image: null, gatedReason: null, note: "Ethereum address" },
      { id: "bnb.native", symbol: "BNB", name: "BNB Chain", network: "BNB", balance: null, usd: null, image: null, gatedReason: null, note: "BNB Chain address" },
      { id: "eth.usdc", symbol: "USDC", name: "USD Coin on Ethereum", network: "Ethereum", balance: null, usd: null, image: null, gatedReason: null, note: "Not Solana USDC" },
      { id: "ton.gram", symbol: "GRAM", name: "GRAM on TON", network: "TON", balance: null, usd: null, image: null, gatedReason: null, note: "Receive in Telegram" },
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
      ) : (
        <p className="mt-5 rounded-2xl border border-dashed border-[#e0b86a]/40 bg-black/35 px-4 py-4 text-sm leading-relaxed text-[#f3e3bd]">
          {picked.symbol} on {picked.network} receive lives on the mainnet wallet{picked.network === "TON" ? " and in Telegram" : ""}. Practice only simulates the Solana address, so there is no {picked.network} address to show here — and never send {picked.network} assets to a Solana address.
        </p>
      )}
    </Overlay>
  );
}

function SendSheet({ mint }: { mint?: string }) {
  const holdings = useVela((state) => state.holdings);
  const setMore = useVela((state) => state.setMore);
  const priority = useVela((state) => state.priority);
  const setSheet = useVela((state) => state.setSheet);
  const cancelToHome = useVela((state) => state.cancelToHome);
  const [symbol, setSymbol] = useState(() => TOKENS.find((t) => t.mint === mint)?.symbol ?? "SOL");
  // Design 2 Vault Treasury twin: no preselected mint = picker first.
  const [picking, setPicking] = useState(!mint);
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
      { id: "eth.native", symbol: "ETH", name: "Ethereum", network: "Ethereum", balance: null, usd: null, image: null,
        gatedReason: "ETH sending is coming, with its own signer and proof. Practice sends Solana coins only." },
      { id: "eth.usdc", symbol: "USDC", name: "USD Coin on Ethereum", network: "Ethereum", balance: null, usd: null, image: null,
        gatedReason: "USDC on Ethereum sending is coming. It is a different coin from USDC on Solana." },
      { id: "bnb.native", symbol: "BNB", name: "BNB Chain", network: "BNB", balance: null, usd: null, image: null,
        gatedReason: "BNB sending is coming after Ethereum, with its own signer and proof." },
      { id: "btc.native", symbol: "BTC", name: "Bitcoin", network: "Bitcoin", balance: null, usd: null, image: null,
        gatedReason: "BTC sending is coming last, with its own signer and proof." },
      { id: "ton.gram", symbol: "GRAM", name: "GRAM on TON", network: "TON", balance: null, usd: null, image: null,
        gatedReason: "GRAM sending lives in Telegram today. Open SolPortal in Telegram to send GRAM." },
      ...TRADABLE_JETTONS.map((e): SendPickerItem => ({
        id: `ton.jetton.${e.id}`, symbol: e.symbol, name: `${e.name} on TON`, network: "TON",
        balance: null, usd: null, image: null,
        gatedReason: `${e.symbol} sending lives in Telegram today, under the pinned beta caps. Open SolPortal in Telegram to send ${e.symbol}. Practice never signs a real TON send.`,
      })),
    ];
    return (
      <Overlay label="Send" onClose={cancelToHome}>
        <SendPicker
          practice
          items={items}
          onCancel={cancelToHome}
          onPick={(item) => {
            const token = TOKENS.find((t) => t.mint === item.id);
            if (!token) return; // gated ids never route
            setSymbol(token.symbol);
            setPicking(false);
          }}
        />
      </Overlay>
    );
  }

  return (
    <Overlay label="Send" onClose={cancelToHome}>
      {/* Option 4 twin (Joe 2026-12-25): same Big Amount design as mainnet Send SOL, honest Practice pill. */}
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-serif text-[28px] leading-none font-semibold text-[#f7f1e3]" style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}>
          Send
        </h2>
        <span className="rounded-full border border-[#e0b86a]/55 bg-[#e0b86a]/10 px-3 py-1.5 font-mono text-[10px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">Practice</span>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 gap-2 overflow-x-auto">
          {walletTokens().filter((item) => (holdings[item.symbol] ?? 0) > 0).map((item) => (
            <button
              key={item.symbol}
              onClick={() => setSymbol(item.symbol)}
              className={`h-10 shrink-0 rounded-full border px-3 text-sm ${symbol === item.symbol ? "border-accent bg-accent text-on-accent" : "border-line"}`}
            >
              {item.symbol}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="shrink-0 text-sm text-accent"
          onClick={() => {
            setSheet(null);
            setMore("collectibles");
          }}
        >
          Send an NFT
        </button>
      </div>
      <div aria-hidden className="relative my-5 h-px bg-[linear-gradient(90deg,transparent,rgba(224,184,106,0.55),transparent)]">
        <span className="absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-[#e0b86a]/80 bg-[#14110c]" />
      </div>
      <div data-send-hero="amount" className="relative px-2 pt-1 pb-2 text-center">
        <span aria-hidden className="pointer-events-none absolute inset-x-0 top-7 h-28 rounded-[50%] border border-[#e0b86a]/25" />
        <span aria-hidden className="pointer-events-none absolute inset-x-6 top-10 h-24 rounded-[50%] border border-[#e0b86a]/15" />
        <label htmlFor="practice-send-amount" className="relative font-mono text-[11px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">
          Amount ({symbol})
        </label>
        <div className="relative mt-2 flex items-center justify-center gap-3">
          <TokenMark symbol={symbol} />
          <input
            id="practice-send-amount"
            inputMode="decimal"
            value={amount}
            placeholder="0.00"
            onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ""))}
            className={`w-full min-w-0 bg-transparent text-center font-semibold tracking-tight text-[#fffaf0] tabular-nums caret-[#e0b86a] outline-none placeholder:text-[#fffaf0]/85 ${
              amount.length > 9 ? "text-4xl" : amount.length > 6 ? "text-5xl" : "text-6xl"
            }`}
          />
          <span aria-hidden className="size-10 shrink-0" />
        </div>
        <span aria-hidden className="relative mx-auto mt-3 block h-px w-44 bg-[linear-gradient(90deg,transparent,rgba(224,184,106,0.85),transparent)]" />
        <p className="relative mt-3 text-xs text-muted">Balance {formatAmt(holdings[symbol] ?? 0)}</p>
        <PercentChips
          className="relative mt-4 [&>button]:h-12 [&>button]:border-[#e0b86a]/35 [&>button]:bg-black/35 [&>button]:text-[15px] [&>button]:font-bold [&>button]:text-[#f7f1e3]"
          disabled={!(holdings[symbol] ?? 0)}
          onPick={(pct) => {
            const bal = holdings[symbol] ?? 0;
            // Keep a little SOL for network fees.
            setAmount(percentAmount(bal, symbol === "SOL" ? bal - 0.01 : bal, pct));
          }}
        />
      </div>
      <label htmlFor="practice-send-to" className="mt-4 block text-sm font-medium text-[#f7f1e3]">
        Recipient
      </label>
      <input
        id="practice-send-to"
        value={to}
        onChange={(event) => setTo(event.target.value)}
        placeholder="Destination address"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className="mt-2 h-14 w-full rounded-2xl border border-[#e0b86a]/35 bg-black/50 px-4 font-mono text-[14px] text-[#f7f1e3] outline-none placeholder:text-[#f7f1e3]/55 focus:border-[#e0b86a]/80"
      />
      <div aria-hidden className="relative mt-5 h-px bg-[linear-gradient(90deg,transparent,rgba(224,184,106,0.5),transparent)]">
        <span className="absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-[#e0b86a]/80 bg-[#14110c]" />
      </div>
      <div className="mt-5 grid grid-cols-2 gap-3">
        <GhostButton plain className="h-14 rounded-2xl border border-white/10 text-[15px] font-bold" style={{ backgroundColor: "#17171a" }} onClick={cancelToHome}>
          Cancel
        </GhostButton>
        <button type="button" disabled={!enough} onClick={review} className={`flex h-14 w-full items-center justify-center rounded-2xl px-4 text-[15px] ${engravedGoldButton}`}>
          Review send
        </button>
      </div>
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
