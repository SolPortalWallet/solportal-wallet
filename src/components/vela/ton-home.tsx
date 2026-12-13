// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState, type ButtonHTMLAttributes } from "react";
import { ArrowDownLeft, ArrowUpRight, ExternalLink, Info, Lock, RefreshCw, Repeat } from "lucide-react";
import { useWalletNetwork } from "@/lib/vela/network";
import { useVela } from "@/lib/vela/store";
import { useMultichainAddresses } from "@/lib/vela/use-multichain";
import { fetchChainBalance } from "@/lib/vela/chain-balance-client";
import { fetchTonHistory } from "@/lib/vela/ton-history-client";
import { formatTon, type TonTx } from "@/lib/vela/ton-parse";
import { TON_NO_PHRASE_NOTE, tonWalletState, useVerifiedTelegramLaunch } from "@/lib/telegram/mode";
import { requestPhraseWallet, requestTonHomeAddWallet } from "@/lib/vela/mainnet-intent";
import type { TradableJettonId } from "@/lib/vela/mainnet-core";
import type { PinnedMarketHoldings } from "@/lib/telegram/market";
import { balanceCardAmountClass } from "@/lib/vela/card-skins";
import { GhostButton, Overlay, SectionLabel } from "@/components/vela/ui";
import { Engraved, MainnetUnlock } from "@/components/vela/mainnet-ui";
import { BalanceCard } from "@/components/vela/balance-card";
import { ReceivePanel } from "@/components/vela/mainnet-receive";
import { TonSendPanel } from "@/components/vela/ton-send-panel";
import { TonUsdtPanel } from "@/components/vela/ton-usdt-panel";
import { TonTradePanel } from "@/components/vela/ton-trade-panel";
import { TonConnectApps } from "@/components/vela/ton-connect-apps";
import { fetchUsdtWallet, type UsdtWallet } from "@/lib/vela/ton-jetton-client";
import { TonHomeBanners } from "@/components/vela/explore-banners";
import { TonJettonsSection, useTonJettons } from "@/components/vela/ton-jettons-section";
import { TonBalanceChart, useTonBalanceGraph } from "@/components/vela/ton-balance-graph";
import { formatUsd } from "@/lib/telegram/ton-balance-graph";
import { TonHomeMarket } from "@/components/vela/telegram-market";
import { destinationForTarget } from "@/lib/vela/xchain-targets";
import { TonHomeWalletSwitcherSheet } from "@/components/vela/mainnet-wallet-switcher";
import { useTonContacts } from "@/components/vela/ton-contacts";
import { tonContactFor, type TonContact } from "@/lib/vela/ton-contacts";

/** The address is derived by SolPortal (m/44'/607'/0', wallet v4R2), which not every TON wallet uses. */
export const TON_OWN_ADDRESS_NOTE =
  "This TON address is SolPortal's own, made from your recovery phrase on this device (wallet v4R2). Tonkeeper or Telegram Wallet may show a different TON address for the same phrase, so receive GRAM here using the address above.";

/** Telegram TON Home's gold actions: brand gold, black label and icon. */
function TonPrimaryButton({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={`flex h-12 w-full items-center justify-center rounded-control px-4 text-base border border-[#f1d08e]/70 bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] font-semibold text-black shadow-[0_1px_0_rgb(255_255_255/0.35)_inset,0_8px_20px_-10px_rgb(224_184_106/0.65)] transition-[filter,transform] hover:brightness-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f1d08e] active:scale-[0.98] active:brightness-95 disabled:pointer-events-none disabled:opacity-40 ${className ?? ""}`}
    />
  );
}

/**
 * Home inside Telegram (Telegram mode): TON-first. The wallet's TON address from its recovery
 * phrase, its TON balance, Send (75 GRAM beta cap), Receive (QR + copy) and recent TON history. Solana and
 * Recovery & security live in More, not on this front page; no Solana dapp or portfolio UI appears here, and the highlights are TON-first only (lib/telegram/banners.ts).
 * The balance sits on the same engraved card as the web Home, in the card style the user already
 * picked there (one pick in the store, shared by every balance card; the card's palette button
 * opens Card style, the one sheet Telegram allows), and like the Solana card the wallet-value graph (TON + official USDT only, not profit) is drawn inside it: dollar value, change line, TON amount, line over the artwork, range pills. No honest dollar value (loading, unavailable) leaves TON as the big number; no Solana balance. Locked, loading and private-key wallets get no card at all, so no
 * balance or address is drawn before the wallet is unlocked and has a TON address.
 */
export function TonHome() {
  const net = useWalletNetwork();
  const solAddress = net.mainnetAddress ?? "";
  const setMore = useVela((s) => s.setMore);
  const openXchain = useVela((s) => s.openXchain);
  const setToast = useVela((s) => s.setToast);
  const multi = useMultichainAddresses(solAddress);
  const state = tonWalletState(multi?.kind);
  const ton = multi?.kind === "ok" ? multi.addresses.ton : null;
  const [refresh, setRefresh] = useState(0);
  const [receiving, setReceiving] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendingUsdt, setSendingUsdt] = useState(false);
  const [trading, setTrading] = useState<TradableJettonId | null>(null);
  // Trading is Telegram-only on the VERIFIED launch, not the spoofable hash hint.
  const verifiedLaunch = useVerifiedTelegramLaunch();
  const [switching, setSwitching] = useState(false);
  const [usdt, setUsdt] = useState<{ key: string; wallet: UsdtWallet | null } | null>(null);

  const [balance, setBalance] = useState<{ key: string; value: string | null } | null>(null);
  const contacts = useTonContacts();
  const [history, setHistory] = useState<{ key: string; txs: TonTx[] | null } | null>(null);
  const key = `${ton}|${refresh}`;
  useEffect(() => {
    if (!ton) return;
    const ctrl = new AbortController();
    const k = `${ton}|${refresh}`;
    void fetchChainBalance("ton", ton, ctrl.signal).then((value) => !ctrl.signal.aborted && setBalance({ key: k, value }));
    void fetchTonHistory(ton, ctrl.signal).then((txs) => !ctrl.signal.aborted && setHistory({ key: k, txs }));
    void fetchUsdtWallet(ton).then((wallet) => !ctrl.signal.aborted && setUsdt({ key: k, wallet }));
    return () => ctrl.abort();
  }, [ton, refresh]);
  function refreshHome() {
    setRefresh((n) => n + 1);
  }
  const bal = balance?.key === key ? balance.value : undefined;
  const txs = history?.key === key ? history.txs : undefined;
  const usdtWallet = usdt?.key === key ? usdt.wallet : undefined;
  // Toncenter pacing is per server request, so fixed client delays still let
  // this screen's own routes collide keyless (~1 rps): graph at 1.2 s inside
  // balance/history/USDT retries, jettons at 3.5 s inside the graph's
  // (phone, 2026-12-13: 0 GRAM loaded, graph unavailable). Sequence them
  // instead, budget-neutral: first reads, then graph, then jettons. The
  // graph gate is bounded — a stalled first read cannot hold it forever —
  // and the jettons gate latches per refresh, so a later graph pill fetch
  // never aborts or repeats the jettons read. Shared egress and the
  // per-IP budget can still refuse; that stays honest unavailable + Retry.
  const [graphGateTimedOut, setGraphGateTimedOut] = useState<string | null>(null);
  useEffect(() => {
    if (!ton) return;
    const k = key;
    const timer = window.setTimeout(() => setGraphGateTimedOut(k), 8_000);
    return () => window.clearTimeout(timer);
  }, [ton, key]);
  const firstReadsSettled = bal !== undefined && txs !== undefined && usdtWallet !== undefined;
  const loading = Boolean(ton) && (bal === undefined || txs === undefined);

  const tonAmount = bal === undefined ? "…" : bal === null ? "— GRAM" : `${bal} GRAM`;
  // Wallet-value graph for the card; no address (locked, private key) means no fetch.
  const graph = useTonBalanceGraph(ton, String(refresh), firstReadsSettled || graphGateTimedOut === key);
  const [graphSettledKey, setGraphSettledKey] = useState<string | null>(null);
  useEffect(() => {
    if (ton && graph.status !== "loading") setGraphSettledKey(key);
  }, [ton, graph.status, key]);
  // Tradable jettons are ordinary Market rows below (Joe, 2026-12-13: no
  // plain Home boxes, no Show buttons, no prices-only rows). Holdings add
  // no automatic Toncenter read: USDT is the contract read above, the rest
  // come from the jetton-wallets answer the collapsed sections already
  // fetch (display only; signing re-reads the pinned contract).
  // Auto-reading contracts on mount is
  // what broke the per-IP budget (review 2026-12-13), and it stays out.
  const jettons = useTonJettons(ton, String(refresh), graphSettledKey === key);
  // Proven non-zero only: a zero or unknown balance draws no holding line
  // and is never claimed as zero. An unknown USDT read still keeps the Send
  // path in its Market sheet, where the panel re-reads the contract fresh.
  const holdings: PinnedMarketHoldings = {
    ...(jettons?.pinned ?? {}),
    ...(usdtWallet && BigInt(usdtWallet.units) > 0n ? { usdt: usdtWallet.units } : {}),
  };
  const amount = graph.valueUsd !== null ? formatUsd(graph.valueUsd) : tonAmount;
  const refreshButton = (
    <button
      type="button"
      aria-label="Refresh"
      disabled={loading}
      onClick={refreshHome}
      className="grid size-6 shrink-0 place-items-center rounded-full disabled:opacity-50"
    >
      <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden />
    </button>
  );

  function copy() {
    if (!ton) return;
    navigator.clipboard?.writeText(ton).then(
      () => setToast("TON address copied"),
      () => setToast("Couldn't copy the address"),
    );
  }

  return (
    <div className="px-5 pt-5 pb-6" data-testid="ton-home">
      <div className="mb-3 flex items-center justify-between gap-2">
        <SectionLabel>TON wallet</SectionLabel>
        <span className="rounded-full border border-[#5fb4f4]/60 bg-[#5fb4f4]/10 px-3 py-1.5 font-mono text-[10px] font-semibold tracking-widest text-[#5fb4f4] uppercase">TON</span>
      </div>

      {state === "loading" ? (
        <Engraved>
          <p className="text-sm text-muted">Making your TON address on this device…</p>
        </Engraved>
      ) : state === "no-phrase" ? (
        <Engraved>
          {/* No TON address, balance or graph is faked, and TON is never derived from the
              Solana private key. Solana stays secondary, in Assets / More. */}
          <p className="text-base font-semibold" data-testid="ton-unavailable">TON unavailable for this wallet</p>
          <p className="mt-1.5 text-sm text-pretty text-fg" data-testid="ton-no-phrase">{TON_NO_PHRASE_NOTE}</p>
          <div className="mt-3 space-y-2">
            <GhostButton className="w-full" data-testid="ton-no-phrase-switch" onClick={() => setSwitching(true)}>
              Switch wallet
            </GhostButton>
            <GhostButton
              className="w-full"
              data-testid="ton-no-phrase-add"
              onClick={() => {
                requestPhraseWallet();
                setMore("mainnet");
              }}
            >
              Create or import a phrase wallet
            </GhostButton>
          </div>
          <p className="mt-3 text-xs text-pretty text-muted">This wallet&apos;s Solana balance and tools are under Assets in More.</p>
        </Engraved>
      ) : state === "locked" ? (
        <>
          <p className="flex items-center gap-2 text-sm text-fg">
            <Lock className="size-4 shrink-0" aria-hidden /> Unlock your wallet to show its TON address and balance.
          </p>
          {/* The one unlock, on the spot: no detour through the Solana wallet page. The page
              variant names no Solana address. */}
          <MainnetUnlock variant="page" purpose="show your TON wallet" />
        </>
      ) : (
        <>
          <BalanceCard
            label="TON · real GRAM · sends are final"
            address={ton}
            onCopy={copy}
            copyLabel="Copy TON address"
            identity={{ name: net.mainnetName ?? "Mainnet Wallet", label: "Switch wallet", onClick: () => setSwitching(true) }}
            badge={
              <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[#5fb4f4]/70 bg-[#15130f]/85 px-2.5 font-mono text-[10px] font-semibold tracking-widest text-[#5fb4f4] uppercase">
                <span className="size-1.5 rounded-full bg-[#5fb4f4]" aria-hidden /> TON
              </span>
            }
            amount={
              <span className={balanceCardAmountClass(amount)} data-testid={graph.valueUsd !== null ? "ton-balance-value" : "ton-balance"}>
                {amount}
              </span>
            }
            change={graph.change}
            chart={(theme) => <TonBalanceChart graph={graph} theme={theme} />}
            footer={
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs tabular-nums opacity-80">
                {graph.valueUsd !== null ? (
                  <>
                    <span data-testid="ton-balance">{tonAmount}</span>
                    {refreshButton}
                    <span>Wallet v4R2</span>
                  </>
                ) : (
                  <>
                    <span>Wallet v4R2</span>
                    {refreshButton}
                  </>
                )}
              </div>
            }
          />

          <div className="mt-4 grid grid-cols-3 gap-2">
            <TonPrimaryButton onClick={() => setSending(true)} data-testid="ton-send-entry">
              <ArrowUpRight className="mr-1 size-4" aria-hidden /> Send
            </TonPrimaryButton>
            <TonPrimaryButton onClick={() => setReceiving(true)}>
              <ArrowDownLeft className="mr-1 size-4" aria-hidden /> Receive
            </TonPrimaryButton>
            <TonPrimaryButton onClick={() => openXchain(destinationForTarget("ton.ton"), "ton-home")} data-testid="ton-sol-to-ton-entry" className="px-2 text-sm whitespace-nowrap">
              <Repeat className="mr-1 size-4" aria-hidden /> SOL → GRAM
            </TonPrimaryButton>
          </div>

          {verifiedLaunch ? (
            <div className="mt-2">
              <TonPrimaryButton onClick={() => setTrading("usdt")} data-testid="ton-trade-entry">
                <Repeat className="mr-1 size-4" aria-hidden /> Trade GRAM ↔ USDT
              </TonPrimaryButton>
            </div>
          ) : null}

          <TonJettonsSection reply={jettons} />

          <TonHomeBanners state={state} onReceive={() => setReceiving(true)} />

          <TonHomeMarket
            onNative={() => setReceiving(true)}
            unlocked={net.unlocked}
            solAddress={net.mainnetAddress}
            holdings={holdings}
            gramBalance={bal ?? null}
            onTradeDone={refreshHome}
            onSendUsdt={usdtWallet === null || holdings.usdt ? () => setSendingUsdt(true) : undefined}
          />

          <p className="mt-4 flex gap-2 rounded-control border border-line bg-surface px-3 py-2.5 text-xs text-pretty text-muted" data-testid="ton-own-address-note">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{TON_OWN_ADDRESS_NOTE}</span>
          </p>

          <TonConnectApps solAddress={solAddress} tonAddress={ton!} />

          <div className="mt-6 flex items-center justify-between gap-2">
            <SectionLabel>TON activity</SectionLabel>
            <a
              href={`https://tonviewer.com/${ton}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-9 items-center gap-1 px-1 text-sm font-medium text-accent"
              data-testid="ton-explorer-entry"
            >
              Explorer <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </div>
          <ul className="mt-3 divide-y divide-line rounded-card border-2 border-[#e0b86a]/45 bg-surface" data-testid="ton-history">
            {txs === undefined ? (
              <li className="px-4 py-6 text-sm text-muted">Loading…</li>
            ) : txs === null ? (
              <li className="px-4 py-6 text-sm text-muted">Couldn&apos;t load TON activity. Tap refresh to try again.</li>
            ) : txs.length === 0 ? (
              <li className="px-4 py-6 text-sm text-muted">No TON activity yet.</li>
            ) : (
              txs.map((tx) => <TonTxRow key={tx.hash} tx={tx} contacts={contacts} />)
            )}
          </ul>

          {sending ? (
            <Overlay label="Send GRAM" surface="plain" onClose={() => setSending(false)}>
              <TonSendPanel from={ton!} onDone={refreshHome} />
            </Overlay>
          ) : null}
          {sendingUsdt ? (
            <Overlay label="Send USDT" surface="plain" onClose={() => setSendingUsdt(false)}>
              <TonUsdtPanel from={ton!} onDone={refreshHome} />
            </Overlay>
          ) : null}
          {trading && verifiedLaunch ? (
            <Overlay label="Trade GRAM and USDT" surface="plain" onClose={() => setTrading(null)}>
              <TonTradePanel key={trading} from={ton!} initialJettonId={trading} onDone={refreshHome} gramBalance={bal ?? null} holdingUnits={holdings[trading]} />
            </Overlay>
          ) : null}
          {receiving ? (
            <Overlay label="Receive GRAM" surface="plain" onClose={() => setReceiving(false)}>
              <ReceivePanel solAddress={solAddress} onCopySol={copy} chains={["ton"]} initial="ton" />
            </Overlay>
          ) : null}
        </>
      )}
      {/* Public TON prices, like the Market tab: locked and private-key wallets read them
          below their own card. A locked wallet draws no balance or address; an unlocked
          private-key wallet still has a Solana account, so its own SOL row may show.
          Ready wallets get the Market under the banners. */}
      {state === "locked" || state === "no-phrase" ? (
        <TonHomeMarket unlocked={state === "no-phrase" && net.unlocked} solAddress={net.mainnetAddress} />
      ) : null}
      {/* The wallet name and the private-key state's Switch wallet open the switcher here,
          in place: switching never detours through the Solana screen, and closing the
          sheet navigates nowhere. Add alone hands off to the add flow, which returns here. */}
      {switching ? (
        <TonHomeWalletSwitcherSheet
          onClose={() => setSwitching(false)}
          onAdd={() => {
            setSwitching(false);
            requestTonHomeAddWallet();
            setMore("mainnet");
          }}
        />
      ) : null}
    </div>
  );
}

function TonTxRow({ tx, contacts }: { tx: TonTx; contacts: TonContact[] }) {
  const contact = tonContactFor(contacts, tx.counterparty);
  const label = tx.direction === "in" ? "Received GRAM" : tx.direction === "out" ? "Sent GRAM" : "Other TON activity";
  const sign = tx.direction === "in" ? "+" : tx.direction === "out" ? "−" : "";
  const Icon = tx.direction === "in" ? ArrowDownLeft : ArrowUpRight;
  const when = new Date(tx.utime * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <li>
      <a
        href={`https://tonviewer.com/transaction/${tx.hash}`}
        target="_blank"
        rel="noreferrer"
        className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 active:bg-white/5"
      >
        <span className="flex min-w-0 items-center gap-3">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[#5fb4f4]/15 text-[#5fb4f4]">
            <Icon className="size-4" aria-hidden />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-extrabold">{label}{contact ? ` · ${contact.name}` : ""}</span>
            <span className="block text-xs text-muted">
              {when}{tx.feeNano !== "0" ? ` · fee ${formatTon(tx.feeNano)} GRAM` : ""}
              {tx.direction === "out" && !tx.counterparty ? " · multiple or unknown recipients" : ""}
            </span>
            {tx.counterparty ? <span className="block font-mono text-[10px] break-all text-muted">{tx.counterparty}</span> : null}
          </span>
        </span>
        <span className={`shrink-0 text-sm font-semibold tabular-nums ${tx.direction === "in" ? "text-[#5fd4c4]" : ""}`}>
          {tx.direction === "other" ? "" : `${sign}${formatTon(tx.amountNano)} GRAM`}
        </span>
      </a>
    </li>
  );
}

export default TonHome;
