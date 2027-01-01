// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * PR1 Solana coin send panel + Home Send picker (network groups).
 * Review ledger is the PR0 contract ledger: full recipient, mint,
 * recipient-gets, fee estimate + maximum, SolPortal fee $0, cap.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PublicKey } from "@solana/web3.js";
import { prepareSplSend, signAndSendSpl, prepareEthSend, signAndSendEth, prepareErc20Send, signAndSendErc20, prepareBnbSend, signAndSendBnb, prepareBep20Send, signAndSendBep20, prepareBtcSend, signAndSendBtc, parseBtc, errText, splSendLockState, recoverSplSendLock, ethSendLockState, recoverEthSendLock, bnbSendLockState, recoverBnbSendLock, bnbSwapLockPending, btcSendLockState, recoverBtcSendLock, recheckBtcSendLock, getMultichainAddresses, getTokenAccounts, type PreparedBtcSend, type PreparedBep20Send, type PreparedBnbSend, type PreparedErc20Send, type PreparedEthSend, type PreparedSplSend } from "@/lib/vela/mainnet";
import { balanceReadLabel, fetchChainBalance } from "@/lib/vela/chain-balance-client";
import { WebGramSendPanel } from "@/components/vela/web-gram-send";
import { SwipeToConfirm } from "@/components/vela/mainnet-ui";
import { SendPicker } from "@/components/vela/send-picker";
import { SendAmountTemplate, SendReviewTemplate, type SendTemplateCoin } from "@/components/vela/send-amount-review";
import { formatUnits, parseUnits, splSendAsset, SPL_SEND_GATED, SPL_SEND_REGISTRY, type SplSendAsset } from "@/lib/vela/spl-send";
import { TOKENS } from "@/lib/vela/tokens";
import { otherEcosystemDisplayName, otherEcosystemNote, SEND_VISIBLE_OTHER_ECOSYSTEM_COINS, type OtherEcosystemCoin } from "@/lib/vela/other-ecosystem-registry";

/** UI asset = pinned registry coin; signer re-pins contract by id (eth-send.ts, test-pinned equal). */
type Erc20SendAsset = OtherEcosystemCoin;
const erc20SendAsset = (id: unknown): Erc20SendAsset | null => SEND_VISIBLE_OTHER_ECOSYSTEM_COINS.find((c) => c.id === id) ?? null;

/** One EVM send selection: native ETH/BNB or a pinned registry stable. */
type EvmSelection =
  | { kind: "native"; chain: "eth" | "bnb" }
  | { kind: "token"; coin: OtherEcosystemCoin };
const evmChainOf = (sel: EvmSelection): "eth" | "bsc" => (sel.kind === "native" ? (sel.chain === "eth" ? "eth" : "bsc") : sel.coin.chain);
const evmNetworkLabel = (sel: EvmSelection): string => (evmChainOf(sel) === "eth" ? "Ethereum" : "BNB Chain");
const evmSymbol = (sel: EvmSelection): string => (sel.kind === "token" ? sel.coin.symbol : sel.chain === "eth" ? "ETH" : "BNB");
type PreparedEvmSend = PreparedEthSend | PreparedErc20Send | PreparedBnbSend | PreparedBep20Send;
import { useMarket } from "@/lib/vela/use-market";
import { sendPickerNativeLogo, type SendPickerItem } from "@/lib/vela/send-picker";

/** Actual Market coins not sendable yet: gated rows with tap-why
 *  reasons (exact mint), never a route to a signer. */
const gatedItems = (balances: Map<string, number> | null): SendPickerItem[] =>
  SPL_SEND_GATED.map((row): SendPickerItem => ({
    id: row.mint, symbol: row.symbol, name: row.name, network: "Solana",
    balance: balances === null ? null : balances.get(row.mint) ?? 0,
    usd: null, image: null, gatedReason: row.reason,
  }));

type Stage =
  | { kind: "pick" }
  | { kind: "sol" }
  | { kind: "gram" }
  | { kind: "evm-form"; sel: EvmSelection }
  | { kind: "evm-preparing"; sel: EvmSelection }
  | { kind: "evm-review"; sel: EvmSelection; prepared: PreparedEvmSend }
  | { kind: "evm-sending"; sel: EvmSelection; hash: string | null }
  | { kind: "evm-done"; sel: EvmSelection; hash: string }
  | { kind: "btc-form" }
  | { kind: "btc-preparing" }
  | { kind: "btc-review"; prepared: PreparedBtcSend }
  | { kind: "btc-sending"; txid: string | null }
  | { kind: "btc-done"; txid: string; confirmed: boolean }
  | { kind: "form"; asset: SplSendAsset }
  | { kind: "preparing"; asset: SplSendAsset }
  | { kind: "review"; asset: SplSendAsset; prepared: PreparedSplSend }
  | { kind: "sending"; asset: SplSendAsset; sig: string | null }
  | { kind: "done"; asset: SplSendAsset; sig: string };

export function SplSendPanel({ address, initialMint, solBalanceLamports, solPanel, onClose, onFinished, onBusyChange }: {
  address: string;
  initialMint: string | null;
  /** Live SOL balance for the picker medallion; null = unread (dash). */
  solBalanceLamports?: number | null;
  solPanel: ReactNode;
  onClose: () => void;
  onFinished: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const initial = initialMint ? splSendAsset(initialMint) : null;
  const initialErc20 = erc20SendAsset(initialMint);
  const [stage, setStage] = useState<Stage>(initialMint === "ton.gram" ? { kind: "gram" } : initialMint === "eth.native" ? { kind: "evm-form", sel: { kind: "native", chain: "eth" } } : initialMint === "bnb.native" ? { kind: "evm-form", sel: { kind: "native", chain: "bnb" } } : initialMint === "btc.native" ? { kind: "btc-form" } : initialErc20 ? { kind: "evm-form", sel: { kind: "token", coin: initialErc20 } } : initial ? { kind: "form", asset: initial } : { kind: "pick" });
  // Web GRAM: phrase wallet, or private-key wallet with companion phrase. No companion = gated, never faked.
  const [ton, setTon] = useState<{ kind: "loading" } | { kind: "ok"; address: string; balance: string | null } | { kind: "no-phrase" } | { kind: "locked" }>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    getMultichainAddresses().then(async (r) => {
      if (!live) return;
      if (r.kind !== "ok") { setTon({ kind: r.kind }); return; }
      const balance = await fetchChainBalance("ton", r.addresses.ton).catch(() => null);
      if (live) setTon({ kind: "ok", address: r.addresses.ton, balance });
    }).catch(() => { if (live) setTon({ kind: "locked" }); });
    return () => { live = false; };
  }, [address]);
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const [offCurveAck, setOffCurveAck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const market = useMarket();
  // Live token balances by exact mint for the picker; unread stays null (dash).
  const [tokenBalances, setTokenBalances] = useState<Map<string, number> | null>(null);
  useEffect(() => {
    let live = true;
    getTokenAccounts(address).then(
      (accounts) => {
        if (!live) return;
        const byMint = new Map<string, number>();
        for (const account of accounts) byMint.set(account.mint, (byMint.get(account.mint) ?? 0) + account.uiAmount);
        setTokenBalances(byMint);
      },
      () => { if (live) setTokenBalances(null); },
    );
    return () => { live = false; };
  }, [address]);
  const sendingRef = useRef(false);
  const [lock, setLock] = useState(() => splSendLockState());
  const [ethLock, setEthLock] = useState(() => ethSendLockState());
  const [bnbLock, setBnbLock] = useState(() => bnbSendLockState());
  const [btcLock, setBtcLock] = useState(() => btcSendLockState());
  const [btcBalance, setBtcBalance] = useState<string | null>(null);
  const [btcAddress, setBtcAddress] = useState<string | null>(null);
  const [ethBalance, setEthBalance] = useState<string | null>(null);
  const [bnbBalance, setBnbBalance] = useState<string | null>(null);
  const [erc20Balances, setErc20Balances] = useState<Record<string, string | null>>({});
  // Settled separates "still reading" from "read failed": a bare dash beside
  // a real 0 read as broken on Joe's phone (USDT dash, USDC 0, 2026-12-31).
  const [ethBalancesSettled, setEthBalancesSettled] = useState(false);
  const [ethAddress, setEthAddress] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    // Wallet switch: never show the previous wallet's balance as settled.
    setEthBalance(null);
    setBnbBalance(null);
    setErc20Balances({});
    setEthAddress(null);
    setBtcBalance(null);
    setBtcAddress(null);
    setEthBalancesSettled(false);
    getMultichainAddresses().then(async (result) => {
      if (!live) return;
      if (result.kind !== "ok") { setEthBalancesSettled(true); return; }
      setEthAddress(result.addresses.evm);
      setBtcAddress(result.addresses.btc);
      Promise.all([fetchChainBalance("btc", result.addresses.btc), fetchChainBalance("btc", result.addresses.btcChange)])
        .then(([a, b]) => { if (live) setBtcBalance(a !== null && b !== null ? String(Number(a) + Number(b)) : null); }, () => {});
      void recheckBtcSendLock().then((cleared) => { if (live && cleared) setBtcLock({ kind: "idle" }); });
      const evm = result.addresses.evm;
      const [balance, bnbBal, firstTokens] = await Promise.all([
        fetchChainBalance("eth", evm),
        fetchChainBalance("bsc", evm),
        Promise.all(SEND_VISIBLE_OTHER_ECOSYSTEM_COINS.map(async (coin) =>
          [coin.id, await fetchChainBalance(coin.chain, evm, undefined, coin.id)] as const)),
      ]);
      if (!live) return;
      setEthBalance(balance);
      setBnbBalance(bnbBal);
      const tokens: Record<string, string | null> = Object.fromEntries(firstTokens);
      setErc20Balances(tokens);
      const unread = SEND_VISIBLE_OTHER_ECOSYSTEM_COINS.filter((coin) => tokens[coin.id] === null);
      if (balance === null || bnbBal === null || unread.length > 0) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        if (!live) return;
        const [retryBalance, retryBnb, retryTokens] = await Promise.all([
          balance === null ? fetchChainBalance("eth", evm) : Promise.resolve(balance),
          bnbBal === null ? fetchChainBalance("bsc", evm) : Promise.resolve(bnbBal),
          Promise.all(unread.map(async (coin) =>
            [coin.id, await fetchChainBalance(coin.chain, evm, undefined, coin.id)] as const)),
        ]);
        if (!live) return;
        setEthBalance(retryBalance);
        setBnbBalance(retryBnb);
        setErc20Balances({ ...tokens, ...Object.fromEntries(retryTokens) });
      }
      if (live) setEthBalancesSettled(true);
    }, () => { if (live) setEthBalancesSettled(true); /* unread, honestly labeled */ });
    return () => { live = false; };
  }, [address]);
  const [activityChecked, setActivityChecked] = useState(false);
  const [duplicateAck, setDuplicateAck] = useState(false);
  const [ethActivityChecked, setEthActivityChecked] = useState(false);
  const [ethDuplicateAck, setEthDuplicateAck] = useState(false);
  const [bnbActivityChecked, setBnbActivityChecked] = useState(false);
  const [bnbDuplicateAck, setBnbDuplicateAck] = useState(false);
  const [btcActivityChecked, setBtcActivityChecked] = useState(false);
  const [btcDuplicateAck, setBtcDuplicateAck] = useState(false);

  const offCurve = (() => {
    try { return to.trim().length >= 32 && !PublicKey.isOnCurve(new PublicKey(to.trim()).toBuffer()); }
    catch { return false; }
  })();

  async function review(asset: SplSendAsset) {
    const units = parseUnits(amount, asset.decimals);
    if (units === null) { setError(`Enter an amount with at most ${asset.decimals} decimal places.`); return; }
    setError(null);
    setStage({ kind: "preparing", asset });
    try {
      const prepared = await prepareSplSend({
        asset, from: address, destination: to.trim(), amountUnits: units,
        offCurveAck, expiresAtMs: Date.now() + 5 * 60_000,
      });
      setStage({ kind: "review", asset, prepared });
    } catch (e) {
      setError(errText(e));
      setStage({ kind: "form", asset });
    }
  }

  async function send(asset: SplSendAsset, prepared: PreparedSplSend) {
    if (sendingRef.current) return;
    sendingRef.current = true;
    onBusyChange?.(true);
    setError(null);
    setStage({ kind: "sending", asset, sig: null });
    try {
      const sig = await signAndSendSpl(prepared, (s) => setStage({ kind: "sending", asset, sig: s }));
      setStage({ kind: "done", asset, sig });
    } catch (e) {
      setError(errText(e));
      setStage({ kind: "form", asset });
    } finally { sendingRef.current = false; onBusyChange?.(false); setLock(splSendLockState()); }
  }

  async function reviewEvm(sel: EvmSelection) {
    const coin = sel.kind === "token" ? sel.coin : null;
    const symbol = evmSymbol(sel);
    const units = parseUnits(amount, coin ? coin.decimals : 18);
    if (units === null || units <= 0n) {
      setError(coin ? `Enter a ${symbol} amount with at most ${coin.decimals} decimal places.` : `Enter a ${symbol} amount with at most 18 decimal places.`);
      return;
    }
    setError(null);
    setStage({ kind: "evm-preparing", sel });
    try {
      const expiresAtMs = Date.now() + 5 * 60_000;
      const prepared: PreparedEvmSend = coin
        ? coin.chain === "bsc"
          ? await prepareBep20Send({ assetId: coin.id as "bsc.usdc" | "bsc.usdt" | "bsc.aster" | "bsc.cake" | "bsc.twt", destination: to.trim(), amountUnits: units, expiresAtMs })
          : await prepareErc20Send({ assetId: coin.id as Parameters<typeof prepareErc20Send>[0]["assetId"], destination: to.trim(), amountUnits: units, expiresAtMs })
        : sel.kind === "native" && sel.chain === "bnb"
          ? await prepareBnbSend({ destination: to.trim(), amountWei: units, expiresAtMs })
          : await prepareEthSend({ destination: to.trim(), amountWei: units, expiresAtMs });
      setStage({ kind: "evm-review", sel, prepared });
    } catch (e) {
      setError(errText(e));
      setStage({ kind: "evm-form", sel });
    }
  }

  async function sendEvm(sel: EvmSelection, prepared: PreparedEvmSend) {
    if (sendingRef.current) return;
    sendingRef.current = true;
    onBusyChange?.(true);
    setError(null);
    setStage({ kind: "evm-sending", sel, hash: null });
    try {
      const onHash = (h: string) => setStage({ kind: "evm-sending", sel, hash: h });
      const hash = sel.kind === "token"
        ? sel.coin.chain === "bsc"
          ? await signAndSendBep20(prepared as PreparedBep20Send, onHash)
          : await signAndSendErc20(prepared as PreparedErc20Send, onHash)
        : sel.chain === "bnb"
          ? await signAndSendBnb(prepared as PreparedBnbSend, onHash)
          : await signAndSendEth(prepared as PreparedEthSend, onHash);
      setStage({ kind: "evm-done", sel, hash });
    } catch (e) {
      setError(errText(e));
      setStage({ kind: "evm-form", sel });
    } finally {
      sendingRef.current = false; onBusyChange?.(false);
      setEthLock(ethSendLockState()); setBnbLock(bnbSendLockState());
    }
  }

  async function reviewBtc() {
    const sats = parseBtc(amount);
    if (sats === null || sats <= 0n) { setError("Enter a BTC amount with at most 8 decimal places."); return; }
    setError(null);
    setStage({ kind: "btc-preparing" });
    try {
      const prepared = await prepareBtcSend({ destination: to.trim(), amountSats: sats, expiresAtMs: Date.now() + 5 * 60_000 });
      setStage({ kind: "btc-review", prepared });
    } catch (e) {
      setError(errText(e));
      setStage({ kind: "btc-form" });
    }
  }

  async function sendBtc(prepared: PreparedBtcSend) {
    if (sendingRef.current) return;
    sendingRef.current = true;
    onBusyChange?.(true);
    setError(null);
    setStage({ kind: "btc-sending", txid: null });
    try {
      const sent = await signAndSendBtc(prepared, (t) => setStage({ kind: "btc-sending", txid: t }));
      setStage({ kind: "btc-done", txid: sent.txid, confirmed: sent.confirmed });
    } catch (e) {
      setError(errText(e));
      setStage({ kind: "btc-form" });
    } finally { sendingRef.current = false; onBusyChange?.(false); setBtcLock(btcSendLockState()); }
  }

  if (stage.kind === "pick") {
    // Exact identity only: logo/price attach when the market quote mint
    // equals the registry mint; balances read by mint, never by symbol.
    const items: SendPickerItem[] = [
      ...TOKENS.filter((token) => token.symbol === "SOL" || splSendAsset(token.mint) !== null).map((token): SendPickerItem => {
        const quote = market.tokens[token.symbol];
        const exactQuote = quote?.mint === token.mint ? quote : null;
        const balance = token.symbol === "SOL"
          ? (solBalanceLamports == null ? null : solBalanceLamports / 1e9)
          : (tokenBalances === null ? null : tokenBalances.get(token.mint) ?? 0);
        return {
          id: token.mint,
          symbol: token.symbol,
          name: token.name,
          network: "Solana",
          balance,
          usd: balance === null || !exactQuote || exactQuote.priceUsd <= 0 ? null : balance * exactQuote.priceUsd,
          image: token.image ?? exactQuote?.image ?? null,
          gatedReason: null,
          pinHeld: token.symbol === "SOL" || token.symbol === "USDC",
        };
      }),
      // Market send groups: pinned registry rows (exact mint; balance by
      // mint; USD/logo only when the market quote mint matches exactly).
      ...SPL_SEND_REGISTRY.filter((row) => !TOKENS.some((token) => token.mint === row.mint)).map((row): SendPickerItem => {
        const quote = market.tokens[row.symbol];
        const exactQuote = quote?.mint === row.mint ? quote : null;
        const balance = tokenBalances === null ? null : tokenBalances.get(row.mint) ?? 0;
        return {
          id: row.mint, symbol: row.symbol, name: row.name, network: "Solana",
          balance,
          usd: balance === null || !exactQuote || exactQuote.priceUsd <= 0 ? null : balance * exactQuote.priceUsd,
          image: exactQuote?.image ?? null, gatedReason: null,
        };
      }),
      {
        id: "eth.native", symbol: "ETH", name: "Ethereum", network: "Ethereum",
        balance: ethBalance === null ? null : Number(ethBalance),
        usd: ethBalance === null || !(market.tokens.ETH?.priceUsd > 0) ? null : Number(ethBalance) * market.tokens.ETH.priceUsd,
        image: sendPickerNativeLogo("eth.native"), gatedReason: null,
      },
      {
        id: "bnb.native", symbol: "BNB", name: "BNB Chain", network: "BNB",
        balance: bnbBalance === null ? null : Number(bnbBalance),
        usd: bnbBalance === null || !(market.tokens.BNB?.priceUsd > 0) ? null : Number(bnbBalance) * market.tokens.BNB.priceUsd,
        image: sendPickerNativeLogo("bnb.native"), gatedReason: null,
      },
      ...SEND_VISIBLE_OTHER_ECOSYSTEM_COINS.map((coin): SendPickerItem => {
        const balance = erc20Balances[coin.id] ?? null;
        return {
          id: coin.id, symbol: coin.symbol, name: otherEcosystemDisplayName(coin),
          network: coin.chain === "bsc" ? "BNB" : "Ethereum",
          balance: balance === null ? null : Number(balance),
          usd: balance === null || market.tokens[coin.symbol]?.mint !== coin.priceMint || !(market.tokens[coin.symbol]?.priceUsd > 0) ? null : Number(balance) * market.tokens[coin.symbol]!.priceUsd,
          image: coin.icon, gatedReason: null,
          note: otherEcosystemNote(coin),
        };
      }),
      {
        id: "btc.native", symbol: "BTC", name: "Bitcoin", network: "Bitcoin",
        balance: btcBalance === null ? null : Number(btcBalance),
        usd: btcBalance === null || !(market.tokens.BTC?.priceUsd > 0) ? null : Number(btcBalance) * market.tokens.BTC.priceUsd,
        image: sendPickerNativeLogo("btc.native"), gatedReason: null,
      },
      ...gatedItems(tokenBalances),
      // TON tab: GRAM only (Joe 2026-12-31). Jettons stay in Telegram, no gated rows here.
      { id: "ton.gram", symbol: "GRAM", name: "GRAM on TON", network: "TON",
        balance: ton.kind === "ok" && ton.balance !== null ? Number(ton.balance) : null, usd: null,
        image: sendPickerNativeLogo("ton.gram"),
        gatedReason: ton.kind === "ok" ? null
          : ton.kind === "no-phrase" ? "This wallet was imported from a private key, so it has no TON address yet. Add companion addresses in Security (back up the companion phrase first), then GRAM sending opens here."
          : ton.kind === "locked" ? "Unlock your wallet first, then GRAM sending opens here."
          : "Checking your TON address…" },
    ];
    return (
      <div className="mt-4">
        <SendPicker
          items={items}
          onCancel={onClose}
          onPick={(item) => {
            if (item.id === "ton.gram") { setStage({ kind: "gram" }); return; }
            if (item.symbol === "SOL" && item.network === "Solana") { setStage({ kind: "sol" }); return; }
            if (item.id === "eth.native") { setError(null); setAmount(""); setTo(""); setStage({ kind: "evm-form", sel: { kind: "native", chain: "eth" } }); return; }
            if (item.id === "bnb.native") { setError(null); setAmount(""); setTo(""); setStage({ kind: "evm-form", sel: { kind: "native", chain: "bnb" } }); return; }
            if (item.id === "btc.native") { setError(null); setAmount(""); setTo(""); setStage({ kind: "btc-form" }); return; }
            const erc20 = erc20SendAsset(item.id);
            if (erc20) { setError(null); setAmount(""); setTo(""); setStage({ kind: "evm-form", sel: { kind: "token", coin: erc20 } }); return; }
            const asset = splSendAsset(item.id);
            if (!asset) return; // gated/copycat ids never route
            setError(null);
            setStage({ kind: "form", asset });
          }}
        />
      </div>
    );
  }

  // SOL picked from the picker: existing SOL panel, untouched.
  if (stage.kind === "sol") return <>{solPanel}</>;

  if (stage.kind === "gram") {
    if (ton.kind !== "ok") return (
      <div className="mt-4 rounded-[28px] border border-[#e0b86a]/30 bg-[#12100d] p-5" data-testid="web-gram-gated">
        <h3 className="font-serif text-[28px] font-semibold text-[#f7f1e3]">Send GRAM</h3>
        <p className="mt-3 text-sm leading-relaxed text-[#f3e3bd]">{ton.kind === "no-phrase"
          ? "This wallet was imported from a private key, so it has no TON address yet. Add companion addresses in Security (back up the companion phrase first), then GRAM sending opens here. Nothing was sent."
          : ton.kind === "locked" ? "Unlock your wallet first, then GRAM sending opens here. Nothing was sent."
          : "Checking your TON address…"}</p>
        <button type="button" onClick={onClose} className="mt-4 h-12 w-full rounded-2xl border border-white/10 text-sm font-bold">Close</button>
      </div>
    );
    return <WebGramSendPanel from={ton.address} gramBalance={ton.balance} onClose={onClose} onDone={onFinished} onBusyChange={onBusyChange} />;
  }

  if (stage.kind === "evm-form" || stage.kind === "evm-preparing" || stage.kind === "evm-review" || stage.kind === "evm-sending" || stage.kind === "evm-done") {
    const sel = stage.sel;
    const coin = sel.kind === "token" ? sel.coin : null;
    const symbol = evmSymbol(sel);
    const network = evmNetworkLabel(sel);
    const isBnb = evmChainOf(sel) === "bsc";
    const nativeSymbol = isBnb ? "BNB" : "ETH";
    const evmCoin: SendTemplateCoin = coin
      ? { symbol: coin.symbol, network, mode: "Mainnet",
          image: coin.icon, identityLabel: "Contract", identity: coin.contract }
      : { symbol, network, mode: "Mainnet",
          image: sendPickerNativeLogo(isBnb ? "bnb.native" : "eth.native"), identityLabel: "Native coin", identity: null };
    const nativePrice = market.tokens[nativeSymbol]?.priceUsd > 0 ? market.tokens[nativeSymbol].priceUsd : null;
    const nativeUsd = (n: number | null) => (n === null || nativePrice === null ? null : (n * nativePrice).toLocaleString("en-US", { style: "currency", currency: "USD" }));
    const tokenBalance = coin ? erc20Balances[coin.id] ?? null : null;
    const nativeBalance = isBnb ? bnbBalance : ethBalance;
    const balanceNum = coin
      ? (tokenBalance === null ? null : Number(tokenBalance))
      : (nativeBalance === null ? null : Number(nativeBalance));
    const chainLock = isBnb ? bnbLock : ethLock;
    const lockChecked = isBnb ? bnbActivityChecked : ethActivityChecked;
    const lockAck = isBnb ? bnbDuplicateAck : ethDuplicateAck;
    const setLockChecked = isBnb ? setBnbActivityChecked : setEthActivityChecked;
    const setLockAck = isBnb ? setBnbDuplicateAck : setEthDuplicateAck;
    const evmLockBox = chainLock.kind !== "idle" ? (
      <div className="mt-4 rounded-control border border-[#e0b86a]/40 px-3 py-3 text-sm text-[#f3e3bd]">
        <p>A previous {network} send is unconfirmed, so {network} sending is locked. {chainLock.hash ? <>Transaction <span className="break-all font-mono">{chainLock.hash}</span></> : "No transaction hash was stored."}</p>
        {!isBnb && ethLock.swapFee ? <p className="mt-2">This lock holds an unfinished swap fee check. Open the coin swap door to finish it from chain proof; it cannot be unlocked by hand.</p> : null}
        {isBnb && bnbSwapLockPending() ? <p className="mt-2">This lock holds an unfinished BNB swap. Open the coin swap door to resume it from chain proof; it cannot be unlocked here.</p> : null}
        <label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={lockChecked} onChange={(e) => setLockChecked(e.target.checked)} className="mt-1" /> I checked my {network} activity for that send.</label>
        <label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={lockAck} disabled={!lockChecked} onChange={(e) => setLockAck(e.target.checked)} className="mt-1" /> I understand sending again could duplicate it if it landed.</label>
        <button type="button" disabled={!lockChecked || !lockAck} className="mt-3 h-11 w-full rounded-2xl bg-[#e0b86a] font-bold text-black disabled:opacity-40"
          onClick={() => {
            const recovered = isBnb ? recoverBnbSendLock() : recoverEthSendLock();
            if (recovered) {
              if (isBnb) setBnbLock({ kind: "idle" }); else setEthLock({ kind: "idle" });
              setLockChecked(false); setLockAck(false); setError(null);
            }
          }}>Unlock {network} sending</button>
      </div>
    ) : null;
    if (stage.kind === "evm-form" || stage.kind === "evm-preparing") {
      return (
        <div className="mt-4">
          <SendAmountTemplate
            coin={evmCoin}
            balanceLabel={balanceReadLabel(
              { settled: ethBalancesSettled, value: coin ? tokenBalance : nativeBalance },
              symbol,
              coin ? ` on ${network}` : "",
            )}
            balanceUsdLabel={coin ? null : nativeUsd(balanceNum)}
            amount={amount}
            onAmount={setAmount}
            amountUsdLabel={!coin && Number(amount) > 0 ? nativeUsd(Number(amount)) : null}
            percentDisabled={balanceNum === null || balanceNum <= 0}
            onPercent={(pct) => {
              if (balanceNum === null) return;
              const target = Math.min((balanceNum * pct) / 100, coin ? coin.unitCap : isBnb ? 0.2 : 0.04);
              setAmount(target.toFixed(coin ? Math.min(coin.decimals, 9) : 9).replace(/\.?0+$/, ""));
            }}
            recipient={to}
            onRecipient={setTo}
            recipientPlaceholder={`Destination ${network} address (0x…)`}
            warning={coin
              ? isBnb
                ? coin.binancePeg
                  ? `BNB Chain only — this is Binance-Peg ${symbol} on BNB Chain, not ${symbol} on Solana or Ethereum. Sending to other networks will result in permanent loss. You need BNB for gas.`
                  : `BNB Chain only — this is ${symbol} at its exact pinned contract on BNB Chain. Sending to other networks will result in permanent loss. You need BNB for gas.`
                : `Ethereum only — this is ${symbol} on Ethereum, not ${symbol} on Solana. Sending to other networks will result in permanent loss. You need ETH for gas.`
              : `${network} only — sending ${symbol} to other networks will result in permanent loss.`}
            capLine={coin
              ? `Beta cap: up to ${coin.unitCap.toLocaleString("en-US")} ${symbol} and 1 SOL of value per send including the gas maximum, lower wins. SolPortal fee: $0.`
              : `Beta cap: up to ${isBnb ? "0.2 BNB" : "0.04 ETH"} and 1 SOL of value per send, lower wins. SolPortal fee: $0.`}
            error={error}
            reviewDisabled={stage.kind === "evm-preparing" || !amount || !to.trim() || !ethAddress}
            reviewLabel={stage.kind === "evm-preparing" ? "Checking…" : "Review send"}
            onReview={() => void reviewEvm(sel)}
            onCancel={onClose}
          >
            {!ethAddress ? (
              <p className="mt-3 text-sm text-[#f3e3bd]">No {network} address yet. Add companion other-chain addresses in Security first.</p>
            ) : null}
            {evmLockBox}
          </SendAmountTemplate>
        </div>
      );
    }
    if (stage.kind === "evm-review") {
      const ledger = stage.prepared.ledger;
      return (
        <div className="mt-4">
          <SendReviewTemplate
            coin={evmCoin}
            amountLabel={ledger.youSend}
            amountUsdLabel={!coin && Number(amount) > 0 ? nativeUsd(Number(amount)) : null}
            rows={[
              { label: "You send", value: ledger.youSend },
              { label: "Recipient gets", value: ledger.recipientGets },
              { label: "Network", value: ledger.network },
              { label: coin ? "Contract" : "Asset", value: ledger.assetIdentity, mono: Boolean(coin) },
              { label: "Recipient wallet address", value: ledger.to, mono: true },
              { label: `From your ${network} address`, value: stage.prepared.from, mono: true },
              { label: "Network fee estimate", value: ledger.feeEstimate },
              { label: "Fee maximum", value: ledger.feeMaximum },
              { label: "Beta cap", value: ledger.betaCap },
              { label: "Left in wallet", value: ledger.leftInWallet },
              { label: "SolPortal fee", value: ledger.solportalFee },
              { label: "Check", value: ledger.checkResult },
            ]}
            finality={ledger.finality}
            error={error}
            onBack={() => setStage({ kind: "evm-form", sel })}
            swipe={<SwipeToConfirm label={ledger.swipeLabel} disabled={false} onConfirm={() => void sendEvm(sel, stage.prepared)} />}
          />
        </div>
      );
    }
    return (
      <div className="mt-4 rounded-[28px] border border-[#e0b86a]/25 bg-[#12100d] p-5">
        <h3 className="font-serif text-[28px] font-semibold text-[#f7f1e3]">Send {symbol}{coin ? ` on ${network}` : ""}</h3>
        {error ? <p role="alert" className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}
        {evmLockBox}
        {stage.kind === "evm-sending" && (
          <p role="status" className="mt-5 text-sm text-[#f3e3bd]">
            Sending…{stage.hash ? <> Transaction <span className="break-all font-mono">{stage.hash}</span>. Don&apos;t send again while this confirms.</> : null}
          </p>
        )}
        {stage.kind === "evm-done" && (
          <>
            <p role="status" className="mt-5 text-sm text-[#f3e3bd]">Sent. Transaction <span className="break-all font-mono">{stage.hash}</span></p>
            <button type="button" className="mt-4 h-14 w-full rounded-2xl bg-[#e0b86a] text-[15px] font-bold text-black" onClick={onFinished}>Done</button>
          </>
        )}
      </div>
    );
  }

  if (stage.kind === "btc-form" || stage.kind === "btc-preparing" || stage.kind === "btc-review" || stage.kind === "btc-sending" || stage.kind === "btc-done") {
    const btcCoin: SendTemplateCoin = { symbol: "BTC", network: "Bitcoin", mode: "Mainnet",
      image: sendPickerNativeLogo("btc.native"), identityLabel: "Native coin", identity: null };
    const btcPrice = market.tokens.BTC?.priceUsd > 0 ? market.tokens.BTC.priceUsd : null;
    const btcUsd = (n: number | null) => (n === null || btcPrice === null ? null : (n * btcPrice).toLocaleString("en-US", { style: "currency", currency: "USD" }));
    const btcBalanceNum = btcBalance === null ? null : Number(btcBalance);
    const btcLockBox = btcLock.kind !== "idle" ? (
      <div className="mt-4 rounded-control border border-[#e0b86a]/40 px-3 py-3 text-sm text-[#f3e3bd]">
        <p>A previous BTC send is unconfirmed, so BTC sending is locked. {btcLock.hash ? <>Transaction <span className="break-all font-mono">{btcLock.hash}</span></> : "No transaction id was stored."}</p>
        <label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={btcActivityChecked} onChange={(e) => setBtcActivityChecked(e.target.checked)} className="mt-1" /> I checked my Bitcoin activity for that send.</label>
        <label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={btcDuplicateAck} disabled={!btcActivityChecked} onChange={(e) => setBtcDuplicateAck(e.target.checked)} className="mt-1" /> I understand sending again could duplicate it if it landed.</label>
        <button type="button" disabled={!btcActivityChecked || !btcDuplicateAck} className="mt-3 h-11 w-full rounded-2xl bg-[#e0b86a] font-bold text-black disabled:opacity-40"
          onClick={() => { if (recoverBtcSendLock()) { setBtcLock({ kind: "idle" }); setBtcActivityChecked(false); setBtcDuplicateAck(false); setError(null); } }}>Unlock BTC sending</button>
      </div>
    ) : null;
    if (stage.kind === "btc-form" || stage.kind === "btc-preparing") {
      return (
        <div className="mt-4">
          <SendAmountTemplate
            coin={btcCoin}
            balanceLabel={balanceReadLabel({ settled: ethBalancesSettled, value: btcBalance }, "BTC")}
            balanceUsdLabel={btcUsd(btcBalanceNum)}
            amount={amount}
            onAmount={setAmount}
            amountUsdLabel={Number(amount) > 0 ? btcUsd(Number(amount)) : null}
            percentDisabled={btcBalanceNum === null || btcBalanceNum <= 0}
            onPercent={(pct) => {
              if (btcBalanceNum === null) return;
              const target = Math.min((btcBalanceNum * pct) / 100, 0.002);
              setAmount(target.toFixed(8).replace(/\.?0+$/, ""));
            }}
            recipient={to}
            onRecipient={setTo}
            recipientPlaceholder="Destination Bitcoin address (bc1… / 1… / 3…)"
            warning="Bitcoin only — sending BTC to other networks will result in permanent loss. Only confirmed coins in your bc1q address are spent; change returns to this wallet."
            capLine="Beta cap: up to 0.002 BTC and 1 SOL of value per send including the miner fee, lower wins. SolPortal fee: $0."
            error={error}
            reviewDisabled={stage.kind === "btc-preparing" || !amount || !to.trim() || !btcAddress}
            reviewLabel={stage.kind === "btc-preparing" ? "Checking…" : "Review send"}
            onReview={() => void reviewBtc()}
            onCancel={onClose}
          >
            {!btcAddress ? (
              <p className="mt-3 text-sm text-[#f3e3bd]">No Bitcoin address yet. Add companion other-chain addresses in Security first.</p>
            ) : null}
            {btcLockBox}
          </SendAmountTemplate>
        </div>
      );
    }
    if (stage.kind === "btc-review") {
      const ledger = stage.prepared.ledger;
      return (
        <div className="mt-4">
          <SendReviewTemplate
            coin={btcCoin}
            amountLabel={ledger.youSend}
            amountUsdLabel={Number(amount) > 0 ? btcUsd(Number(amount)) : null}
            rows={[
              { label: "You send", value: ledger.youSend },
              { label: "Recipient gets", value: ledger.recipientGets },
              { label: "Network", value: ledger.network },
              { label: "Asset", value: ledger.assetIdentity },
              { label: "Recipient wallet address", value: ledger.to, mono: true },
              { label: "From your Bitcoin address", value: stage.prepared.from, mono: true },
              { label: "Miner fee", value: ledger.feeEstimate },
              { label: "Fee maximum", value: ledger.feeMaximum },
              { label: "Beta cap", value: ledger.betaCap },
              { label: "Left in wallet", value: ledger.leftInWallet },
              { label: "SolPortal fee", value: ledger.solportalFee },
              { label: "Check", value: ledger.checkResult },
            ]}
            finality={ledger.finality}
            error={error}
            onBack={() => setStage({ kind: "btc-form" })}
            swipe={<SwipeToConfirm label={ledger.swipeLabel} disabled={false} onConfirm={() => void sendBtc(stage.prepared)} />}
          />
        </div>
      );
    }
    return (
      <div className="mt-4 rounded-[28px] border border-[#e0b86a]/25 bg-[#12100d] p-5">
        <h3 className="font-serif text-[28px] font-semibold text-[#f7f1e3]">Send BTC</h3>
        {error ? <p role="alert" className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}
        {btcLockBox}
        {stage.kind === "btc-sending" && (
          <p role="status" className="mt-5 text-sm text-[#f3e3bd]">
            Sending…{stage.txid ? <> Transaction <span className="break-all font-mono">{stage.txid}</span>. Don&apos;t send again while this confirms.</> : null}
          </p>
        )}
        {stage.kind === "btc-done" && (
          <>
            <p role="status" className="mt-5 text-sm text-[#f3e3bd]">{stage.confirmed ? "Sent and confirmed." : "Broadcast — waiting for Bitcoin confirmation. Don't send again; BTC sending unlocks when it confirms."} Transaction <span className="break-all font-mono">{stage.txid}</span></p>
            <button type="button" className="mt-4 h-14 w-full rounded-2xl bg-[#e0b86a] text-[15px] font-bold text-black" onClick={onFinished}>Done</button>
          </>
        )}
      </div>
    );
  }

  const asset = stage.asset;
  const token = TOKENS.find((t) => t.mint === asset.mint);
  const quote = token ? market.tokens[token.symbol] : undefined;
  const exactQuote = quote?.mint === asset.mint ? quote : null;
  const coin: SendTemplateCoin = {
    symbol: asset.symbol, network: "Solana", mode: "Mainnet",
    image: token?.image ?? exactQuote?.image ?? null,
    identityLabel: "Mint", identity: asset.mint,
  };
  const balanceUnits = tokenBalances === null ? null : tokenBalances.get(asset.mint) ?? 0;
  const priceUsd = exactQuote && exactQuote.priceUsd > 0 ? exactQuote.priceUsd : null;
  const amountNum = Number(amount);
  const usd = (n: number | null) => (n === null || priceUsd === null ? null : (n * priceUsd).toLocaleString("en-US", { style: "currency", currency: "USD" }));
  const lockBox = lock.kind !== "idle" ? (
    <div className="mt-4 rounded-control border border-[#e0b86a]/40 px-3 py-3 text-sm text-[#f3e3bd]">
      <p>A previous coin send is unconfirmed, so coin sending is locked. {lock.sig ? <>Signature <span className="break-all font-mono">{lock.sig}</span></> : "No signature was stored."}</p>
      <label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={activityChecked} onChange={(e) => setActivityChecked(e.target.checked)} className="mt-1" /> I checked my activity / Solscan for that send.</label>
      <label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={duplicateAck} disabled={!activityChecked} onChange={(e) => setDuplicateAck(e.target.checked)} className="mt-1" /> I understand sending again could duplicate it if it landed.</label>
      <button type="button" disabled={!activityChecked || !duplicateAck} className="mt-3 h-11 w-full rounded-2xl bg-[#e0b86a] font-bold text-black disabled:opacity-40"
        onClick={() => { if (recoverSplSendLock()) { setLock({ kind: "idle" }); setActivityChecked(false); setDuplicateAck(false); setError(null); } }}>Unlock coin sending</button>
    </div>
  ) : null;

  if (stage.kind === "form" || stage.kind === "preparing") {
    return (
      <div className="mt-4">
        <SendAmountTemplate
          coin={coin}
          balanceLabel={balanceUnits === null ? "—" : `${balanceUnits.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${asset.symbol}`}
          balanceUsdLabel={usd(balanceUnits)}
          amount={amount}
          onAmount={setAmount}
          amountUsdLabel={amountNum > 0 ? usd(amountNum) : null}
          percentDisabled={balanceUnits === null || balanceUnits <= 0}
          onPercent={(pct) => {
            if (balanceUnits === null) return;
            const ceiling = Number(formatUnits(asset.unitCeiling, asset.decimals));
            const target = Math.min((balanceUnits * pct) / 100, ceiling);
            setAmount(target.toFixed(Math.min(asset.decimals, 9)).replace(/\.?0+$/, ""));
          }}
          recipient={to}
          onRecipient={(v) => { setTo(v); setOffCurveAck(false); }}
          recipientPlaceholder="Destination Solana address"
          warning={`Solana only — sending ${asset.symbol} to other networks will result in permanent loss.`}
          capLine={`Beta cap: up to ${formatUnits(asset.unitCeiling, asset.decimals)} ${asset.symbol} and 1 SOL of value per send, lower wins. SolPortal fee: $0.`}
          error={error}
          reviewDisabled={stage.kind === "preparing" || !amount || !to.trim() || (offCurve && !offCurveAck)}
          reviewLabel={stage.kind === "preparing" ? "Checking…" : "Review send"}
          onReview={() => void review(asset)}
          onCancel={onClose}
        >
          {offCurve ? (
            <label className="mt-3 flex items-start gap-2 text-sm text-[#f3e3bd]">
              <input type="checkbox" checked={offCurveAck} onChange={(e) => setOffCurveAck(e.target.checked)} className="mt-1" />
              This is an off-curve program-derived address. I confirm it can receive {asset.symbol}.
            </label>
          ) : null}
          {lockBox}
        </SendAmountTemplate>
      </div>
    );
  }

  if (stage.kind === "review") {
    const ledger = stage.prepared.ledger;
    return (
      <div className="mt-4">
        <SendReviewTemplate
          coin={coin}
          amountLabel={ledger.youSend}
          amountUsdLabel={amountNum > 0 ? usd(amountNum) : null}
          rows={[
            { label: "You send", value: ledger.youSend },
            { label: "Recipient gets", value: ledger.recipientGets },
            { label: "Network", value: ledger.network },
            { label: "Mint", value: ledger.assetIdentity, mono: true },
            { label: "Recipient wallet address", value: ledger.to, mono: true },
            { label: "Network fee + rent", value: ledger.feeEstimate },
            { label: "Fee maximum", value: ledger.feeMaximum },
            { label: "Beta cap", value: ledger.betaCap },
            { label: "Left in wallet", value: ledger.leftInWallet },
            { label: "SolPortal fee", value: ledger.solportalFee },
            { label: "Check", value: ledger.checkResult },
          ]}
          finality={ledger.finality}
          error={error}
          onBack={() => setStage({ kind: "form", asset })}
          swipe={<SwipeToConfirm label={ledger.swipeLabel} disabled={false} onConfirm={() => void send(asset, stage.prepared)} />}
        />
      </div>
    );
  }

  return (
    <div className="mt-4 rounded-[28px] border border-[#e0b86a]/25 bg-[#12100d] p-5">
      <h3 className="font-serif text-[28px] font-semibold text-[#f7f1e3]">Send {asset.symbol}</h3>
      {error ? <p role="alert" className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}
      {lockBox}
      {stage.kind === "sending" && (
        <p role="status" className="mt-5 text-sm text-[#f3e3bd]">
          Sending…{stage.sig ? <> Signature <span className="break-all font-mono">{stage.sig}</span>. Don&apos;t send again while this confirms.</> : null}
        </p>
      )}
      {stage.kind === "done" && (
        <>
          <p role="status" className="mt-5 text-sm text-[#f3e3bd]">Sent. Signature <span className="break-all font-mono">{stage.sig}</span></p>
          <button type="button" className="mt-4 h-14 w-full rounded-2xl bg-[#e0b86a] text-[15px] font-bold text-black" onClick={onFinished}>Done</button>
        </>
      )}
    </div>
  );
}
