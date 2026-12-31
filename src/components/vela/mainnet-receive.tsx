// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useMemo, useState } from "react";
import { encode } from "uqr";
import { AlertTriangle, Copy, ExternalLink, Share2 } from "lucide-react";
import { useVela } from "@/lib/vela/store";
import { OutLink } from "@/components/vela/out-link";
import { engravedGoldButton, engravedInsetTray, TokenMark, medallionRing } from "@/components/vela/ui";
import { SendPicker } from "@/components/vela/send-picker";
import { OTHER_ECOSYSTEM_COINS } from "@/lib/vela/other-ecosystem-registry";
import { sendPickerNativeLogo, type SendPickerItem } from "@/lib/vela/send-picker";
import { getTokenAccounts } from "@/lib/vela/mainnet";
import { TOKENS } from "@/lib/vela/tokens";
import { useMarket } from "@/lib/vela/use-market";
import { useMultichainAddresses } from "@/lib/vela/use-multichain";
import { fetchChainBalance, receiveBalancePill, type BalanceChain } from "@/lib/vela/chain-balance-client";
import { otherEcosystemCoin } from "@/lib/vela/other-ecosystem-registry";
import type { MultichainAddresses } from "@/lib/vela/mainnet";
import { NO_PHRASE_NOTE } from "@/lib/vela/mainnet-portfolio";
import { useOtherChainBalances } from "@/lib/vela/use-other-chain-balances";
import { useTelegramMode } from "@/lib/telegram/mode";
import { receivePhraseNote } from "@/components/vela/mainnet-wallet-text";

export function QrSvg({ value }: { value: string }) {
  // Four light modules are the QR quiet zone. Styling lives around this SVG, never over it.
  const qr = useMemo(() => encode(value, { ecc: "M", border: 4 }), [value]);
  const path = useMemo(() => {
    let d = "";
    qr.data.forEach((row, y) => row.forEach((on, x) => (on ? (d += `M${x} ${y}h1v1h-1z`) : null)));
    return d;
  }, [qr]);
  return (
    <svg viewBox={`0 0 ${qr.size} ${qr.size}`} className="size-52 rounded-lg bg-[#f6f0e3]" shapeRendering="crispEdges" role="img" aria-label="Address QR code">
      <path d={path} fill="#15130f" />
    </svg>
  );
}

export type ReceiveChain = "sol" | "eth" | "bsc" | "btc" | "ton";

type ChainInfo = { id: ReceiveChain; name: string; symbol: string; pick: (a: MultichainAddresses) => string; explorer: (addr: string) => string; note?: string };

const OTHER: ChainInfo[] = [
  { id: "eth", name: "Ethereum", symbol: "ETH", pick: (a) => a.evm, explorer: (x) => `https://etherscan.io/address/${x}`, note: "Same address as on BNB Chain." },
  { id: "bsc", name: "BNB Chain", symbol: "BNB", pick: (a) => a.evm, explorer: (x) => `https://bscscan.com/address/${x}`, note: "BNB Smart Chain (BEP-20). Same address as on Ethereum." },
  { id: "btc", name: "Bitcoin", symbol: "BTC", pick: (a) => a.btc, explorer: (x) => `https://mempool.space/address/${x}`, note: "Native SegWit (bc1q…)." },
  { id: "ton", name: "TON", symbol: "GRAM", pick: (a) => a.ton, explorer: (x) => `https://tonviewer.com/${x}`, note: "Wallet v4R2, non-bounceable. Exchanges asking for a memo need their own deposit address instead." },
];

const RECEIVE_CHAINS: ReadonlyArray<{ id: ReceiveChain; name: string }> = [{ id: "sol", name: "Solana" }, ...OTHER.map((c) => ({ id: c.id, name: c.name }))];

/**
 * Receive screen: Solana plus the same recovery phrase's addresses on Ethereum, BNB Chain, Bitcoin and TON
 * (derived on this device, never stored). Each shows its QR, a copy button, a read-only native balance
 * ("—" when unavailable) and which network may be sent there. Of the other chains only TON can send, and only in Telegram.
 */
export function ReceivePanel({
  solAddress,
  onCopySol,
  chains,
  initial,
  initialCoin,
  solBalanceLamports,
}: {
  solAddress: string;
  onCopySol: () => void;
  /** Live SOL balance for the picker medallion; null/undefined = unread (dash). */
  solBalanceLamports?: number | null;
  /** Networks offered (default all). Telegram passes ["ton"] on TON Home and ["sol"] in the Solana section. */
  chains?: readonly ReceiveChain[];
  /** Network shown first (default the first offered). */
  initial?: ReceiveChain;
  /** Exact coin preselected by a coin-detail door; skips the picker. */
  initialCoin?: { id: string; symbol: string; icon: string | null };
}) {
  const setToast = useVela((s) => s.setToast);
  const telegram = useTelegramMode();
  const offered = chains ? RECEIVE_CHAINS.filter((c) => chains.includes(c.id)) : RECEIVE_CHAINS;
  const [chain, setChain] = useState<ReceiveChain>(() => (initial && offered.some((c) => c.id === initial) ? initial : (offered[0]?.id ?? "sol")));
  // Design 2 twin: picker first when several networks are offered and no
  // coin door preselected one; single-network (Telegram) goes straight to QR.
  const [picking, setPicking] = useState(() => !initial && !initialCoin && offered.length > 1);
  const [coin, setCoin] = useState<{ id: string; symbol: string; image: string | null }>(
    () => initialCoin ? { id: initialCoin.id, symbol: initialCoin.symbol, image: initialCoin.icon } : { id: "sol.native", symbol: "SOL", image: null },
  );
  const market = useMarket();
  const otherBalances = useOtherChainBalances(solAddress, 0, picking);
  const [usdcBalance, setUsdcBalance] = useState<number | null>(null);
  useEffect(() => {
    if (!picking) return;
    let live = true;
    const usdcMint = TOKENS.find((t) => t.symbol === "USDC")!.mint;
    getTokenAccounts(solAddress).then(
      (accounts) => { if (live) setUsdcBalance(accounts.filter((a) => a.mint === usdcMint).reduce((sum, a) => sum + a.uiAmount, 0)); },
      () => { if (live) setUsdcBalance(null); },
    );
    return () => { live = false; };
  }, [picking, solAddress]);
  const multi = useMultichainAddresses(solAddress, chain !== "sol");
  const info = OTHER.find((c) => c.id === chain) ?? null;
  const address = chain === "sol" ? solAddress : info && multi?.kind === "ok" ? info.pick(multi.addresses) : null;

  // Exact coin identity decides the balance read: a pinned Ethereum stable
  // reads its own token balance, native ETH rides along labeled gas. Symbol
  // alone never picks the read (Receive USDC showed "0 ETH", Joe 2026-12-31).
  const pinnedToken = chain === "eth" ? otherEcosystemCoin(coin.id) : null;
  const [balance, setBalance] = useState<{ key: string; value: string | null; tokenValue: string | null } | null>(null);
  useEffect(() => {
    if (chain === "sol" || !address) return;
    const ctrl = new AbortController();
    const key = `${chain}|${coin.id}|${address}`;
    void Promise.all([
      fetchChainBalance(chain as BalanceChain, address, ctrl.signal),
      pinnedToken ? fetchChainBalance("eth", address, ctrl.signal, pinnedToken.id) : Promise.resolve(null),
    ]).then(([value, tokenValue]) => {
      if (!ctrl.signal.aborted) setBalance({ key, value, tokenValue });
    });
    return () => ctrl.abort();
    // pinnedToken is derived from coin.id + chain, both already deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, coin.id, address]);
  const bal = balance && balance.key === `${chain}|${coin.id}|${address}` ? balance : null;

  function copy() {
    if (chain === "sol") return onCopySol();
    if (!address || !info) return;
    navigator.clipboard?.writeText(address).then(
      () => setToast(`${info.name} address copied`),
      () => setToast("Couldn't copy the address"),
    );
  }

  const selected = offered.find((c) => c.id === chain) ?? offered[0]!;

  if (picking) {
    const quote = (symbol: string, mint: string) => {
      const q = market.tokens[symbol];
      return q?.mint === mint ? q : null;
    };
    const solToken = TOKENS.find((t) => t.symbol === "SOL")!;
    const usdcToken = TOKENS.find((t) => t.symbol === "USDC")!;
    const solBal = solBalanceLamports == null ? null : solBalanceLamports / 1e9;
    const allItems: SendPickerItem[] = [
      { id: solToken.mint, symbol: "SOL", name: "Solana", network: "Solana", balance: solBal,
        usd: solBal === null || !quote("SOL", solToken.mint) ? null : solBal * quote("SOL", solToken.mint)!.priceUsd,
        image: quote("SOL", solToken.mint)?.image ?? null, gatedReason: null, pinHeld: true },
      { id: usdcToken.mint, symbol: "USDC", name: "USD Coin", network: "Solana", balance: usdcBalance,
        usd: usdcBalance === null || !quote("USDC", usdcToken.mint) ? null : usdcBalance * quote("USDC", usdcToken.mint)!.priceUsd,
        image: quote("USDC", usdcToken.mint)?.image ?? null, gatedReason: null, pinHeld: true },
      { id: "btc.native", symbol: "BTC", name: "Bitcoin", network: "Bitcoin", balance: otherBalances.amounts.btc, usd: otherBalances.amounts.btc === null || !(market.tokens.BTC?.priceUsd > 0) ? null : otherBalances.amounts.btc * market.tokens.BTC.priceUsd, image: sendPickerNativeLogo("btc.native"), gatedReason: null, note: "Bitcoin address" },
      { id: "eth.native", symbol: "ETH", name: "Ethereum", network: "Ethereum", balance: otherBalances.amounts.eth, usd: otherBalances.amounts.eth === null || !(market.tokens.ETH?.priceUsd > 0) ? null : otherBalances.amounts.eth * market.tokens.ETH.priceUsd, image: sendPickerNativeLogo("eth.native"), gatedReason: null, note: "Ethereum address" },
      { id: "bnb.native", symbol: "BNB", name: "BNB Chain", network: "BNB", balance: otherBalances.amounts.bsc, usd: otherBalances.amounts.bsc === null || !(market.tokens.BNB?.priceUsd > 0) ? null : otherBalances.amounts.bsc * market.tokens.BNB.priceUsd, image: sendPickerNativeLogo("bnb.native"), gatedReason: null, note: "BNB Chain address" },
      ...OTHER_ECOSYSTEM_COINS.map((coin): SendPickerItem => ({
        id: coin.id, symbol: coin.symbol, name: coin.name,
        network: coin.chain === "bsc" ? "BNB" : "Ethereum",
        balance: otherBalances.tokenAmounts[coin.id], usd: otherBalances.tokenAmounts[coin.id] === null || market.tokens[coin.symbol]?.mint !== coin.priceMint || !(market.tokens[coin.symbol]?.priceUsd > 0) ? null : otherBalances.tokenAmounts[coin.id]! * market.tokens[coin.symbol]!.priceUsd, image: coin.icon, gatedReason: null,
        note: coin.chain === "bsc" ? `Binance-Peg · not Solana ${coin.symbol}` : `Not Solana ${coin.symbol}`,
      })),
      { id: "ton.gram", symbol: "GRAM", name: "GRAM on TON", network: "TON", balance: otherBalances.amounts.ton, usd: otherBalances.amounts.ton === null || !(market.tokens.GRAM?.priceUsd > 0) ? null : otherBalances.amounts.ton * market.tokens.GRAM.priceUsd, image: sendPickerNativeLogo("ton.gram"), gatedReason: null, note: "Receive in Telegram" },
    ];
    const items = allItems.filter((item) => {
      const chainOf: Record<string, ReceiveChain> = { Solana: "sol", Ethereum: "eth", BNB: "bsc", Bitcoin: "btc", TON: "ton" };
      return offered.some((c) => c.id === chainOf[item.network]);
    });
    return (
      <div className="mt-2">
        <SendPicker
          title="Receive"
          subtitle="Pick a coin and network. Check both before sharing."
          actionLabel="Receive"
          footer="Same symbol, different network = different address."
          sendableLabel="Receive on other networks"
          items={items}
          onCancel={() => setPicking(false)}
          onPick={(item) => {
            const chainOf: Record<string, ReceiveChain> = { Solana: "sol", Ethereum: "eth", BNB: "bsc", Bitcoin: "btc", TON: "ton" };
            setChain(chainOf[item.network]!);
            setCoin({ id: item.id, symbol: item.symbol, image: item.image });
            setPicking(false);
          }}
        />
      </div>
    );
  }

  async function share() {
    if (!address) return;
    try {
      if (navigator.share) await navigator.share({ title: `Receive ${coin.symbol} on ${selected.name}`, text: address });
      else copy();
    } catch { /* user dismissed the share sheet */ }
  }

  return (
    <div className="relative mt-2 overflow-hidden rounded-[28px] border border-[#e0b86a]/30 bg-[radial-gradient(circle_at_50%_-10%,rgba(224,184,106,0.16),transparent_45%),linear-gradient(180deg,#17130d,#0c0a08_60%)] p-5 shadow-[inset_0_1px_0_rgba(224,184,106,0.3)]">
      <h3 className="text-center font-serif text-[34px] leading-none font-semibold text-[#f7f1e3]">Receive {coin.symbol}</h3>
      <p className="mt-2 text-center text-sm text-muted">{selected.name} network only</p>
      {offered.length > 1 ? (
        <button type="button" onClick={() => setPicking(true)} className="mx-auto mt-3 mb-10 block rounded-full border border-[#e0b86a]/35 px-4 py-1.5 text-xs font-bold text-[#f3e3bd]">
          ← Pick another coin
        </button>
      ) : null}

      {chain !== "sol" && multi?.kind === "no-phrase" ? (
        <p className={`mt-4 px-3.5 py-3 text-sm text-muted ${engravedInsetTray}`}>{NO_PHRASE_NOTE}</p>
      ) : chain !== "sol" && multi?.kind === "locked" ? (
        <p className={`mt-4 px-3.5 py-3 text-sm text-muted ${engravedInsetTray}`}>Lock and unlock with your SolPortal password to show this wallet's {info?.name} address.</p>
      ) : !address ? (
        <p className={`mt-4 px-3.5 py-3 text-sm text-muted ${engravedInsetTray}`}>Making your {info?.name} address on this device…</p>
      ) : (
        <div className="mt-5 flex flex-col items-center">
          <div className="relative w-full max-w-[320px] rounded-[24px] border border-[#e0b86a]/40 bg-[linear-gradient(180deg,#1d1710,#0e0c09)] px-4 pt-12 pb-5 shadow-[inset_0_1px_0_rgba(224,184,106,0.35)]">
            <span aria-hidden className="pointer-events-none absolute inset-1.5 rounded-[20px] border border-[#e0b86a]/15" />
            <span className={`absolute -top-9 left-1/2 grid size-[72px] -translate-x-1/2 place-items-center rounded-full border border-[#e0b86a]/60 bg-[radial-gradient(circle_at_50%_35%,#2a2113,#0d0b08_72%)] ${medallionRing} [&>span]:size-12`}>
              <TokenMark symbol={coin.symbol} src={coin.image} borderClassName="border-transparent" />
            </span>
            <div className="relative mx-auto w-fit rounded-[18px] bg-[#f6f0e3] p-2">
              <QrSvg value={address} />
            </div>
          </div>
          <p className="mt-5 font-mono text-[11px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">Your {selected.name} address</p>
          <p className={`mt-2 w-full px-3.5 py-3 text-center font-mono text-xs leading-relaxed break-all select-all ${engravedInsetTray}`}>{address}</p>
          {chain !== "sol" && info ? (
            <p className="mt-2.5 rounded-full border border-[#e0b86a]/30 bg-[#e0b86a]/10 px-3 py-1 text-xs font-semibold text-[#e0b86a] tabular-nums">
              {receiveBalancePill(
                pinnedToken ? { read: { settled: bal !== null, value: bal?.tokenValue ?? null }, symbol: pinnedToken.symbol } : null,
                { read: { settled: bal !== null, value: bal?.value ?? null }, symbol: info.symbol },
              )}
            </p>
          ) : null}
          <div className="mt-4 grid w-full grid-cols-2 gap-3">
            <button type="button" onClick={copy} className={`flex h-12 items-center justify-center rounded-full px-3 text-sm whitespace-nowrap ${engravedGoldButton}`}>
              <Copy className="mr-1.5 size-4" aria-hidden /> Copy address
            </button>
            <button type="button" onClick={() => void share()} className="flex h-12 items-center justify-center rounded-full border border-[#e0b86a]/45 px-4 text-[15px] font-bold text-[#f3e3bd]">
              <Share2 className="mr-1.5 size-4" aria-hidden /> Share
            </button>
          </div>
          <p className="mt-4 flex w-full gap-2.5 rounded-2xl border border-dashed border-amber-300/40 bg-amber-300/5 px-3.5 py-3 text-[13px] leading-relaxed text-amber-100">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              {chain === "sol"
                ? "Only send SOL and Solana tokens to this address. Ethereum, BNB, Bitcoin, and TON assets sent here may be lost."
                : `Only send ${selected.name} network assets to this address. Assets from other networks sent here may be lost.`}
              {info?.note ? ` ${info.note}` : ""}
            </span>
          </p>
          {coin.symbol === "USDC" || coin.symbol === "USDT" ? (
            <p className="mt-3 w-full text-center text-xs text-muted">
              {chain === "sol" ? `${coin.symbol} on Solana uses this address · ${coin.symbol} on Ethereum does not.` : `${coin.symbol} on Ethereum uses this address · ${coin.symbol} on Solana does not.`}
            </p>
          ) : null}
          {chain !== "sol" && info ? <p className="mt-2 w-full text-xs text-muted">{receivePhraseNote(telegram, chain, info.name)}</p> : null}
          {chain === "ton" ? (
            <details className="mt-2 w-full rounded-control border border-line px-3 py-2 text-xs text-muted" data-testid="ton-receive-address-details">
              <summary className="min-h-8 cursor-pointer font-bold text-fg">Details</summary>
              <p className="pb-1 leading-relaxed">This TON address is SolPortal&apos;s own, made from your recovery phrase on this device (wallet v4R2). Tonkeeper or Telegram Wallet may show a different TON address for the same phrase, so receive GRAM here using the address above.</p>
            </details>
          ) : null}
          {chain !== "sol" && info ? (
            <OutLink href={info.explorer(address)} className="mt-3 inline-flex items-center gap-1 text-xs text-muted">
              View on explorer <ExternalLink className="size-3" aria-hidden />
            </OutLink>
          ) : null}
        </div>
      )}
    </div>
  );
}
