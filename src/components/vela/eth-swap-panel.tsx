// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
"use client";

/**
 * ETH Uniswap V3 swap panel (Joe, 2027-01-01): Buy/Sell the ETH
 * Market 5 (LINK/UNI/PEPE/AAVE/SHIB) with ETH, in-wallet, exact
 * pinned contracts and pools. Never SOL. The signer enforces the
 * 0.85% fee leg, dual caps, min-out and deadline; this panel only
 * collects amount + direction and shows the reviewed ledger.
 * Practice twin below is simulated: no signer, no broadcast, caps
 * removed, mainnet cap copy truthful.
 */

import { useEffect, useRef, useState } from "react";
import { parseUnits } from "@/lib/vela/spl-send";
import { ethSwapAsset, type EthSwapAssetId, type EthSwapDirection } from "@/lib/vela/eth-send";
import {
  prepareEthSwap, signAndSendEthSwap, getMultichainAddresses,
  ethSendLockState, recoverEthSendLock, resumeEthSwapFee, type PreparedEthSwap,
} from "@/lib/vela/mainnet";
import { otherEcosystemCoin } from "@/lib/vela/other-ecosystem-registry";
import { SwipeToConfirm } from "@/components/vela/mainnet-ui";
import { fetchChainBalance } from "@/lib/vela/chain-balance-client";
import { TokenMark } from "@/components/vela/ui";

const shell = "relative overflow-hidden rounded-[28px] border border-[#e0b86a]/30 bg-[radial-gradient(circle_at_50%_-10%,rgba(224,184,106,0.16),transparent_45%),linear-gradient(180deg,#17130d,#0c0a08_60%)] p-5 shadow-[inset_0_1px_0_rgba(224,184,106,0.3)]";
const goldButton = "w-full rounded-2xl border border-[#e0b86a]/70 bg-[#e0b86a] px-4 py-3.5 text-sm font-bold text-[#171204] disabled:cursor-not-allowed disabled:opacity-40";
const ghostButton = "w-full rounded-2xl border border-white/15 bg-white/[0.04] px-4 py-3 text-sm font-semibold text-[#f7f1e3]";

function assetOf(assetId: string) {
  return ethSwapAsset(assetId as EthSwapAssetId);
}

function DirectionToggle({ direction, onDirection, symbol, practice }: {
  direction: EthSwapDirection;
  onDirection: (d: EthSwapDirection) => void;
  symbol: string;
  practice: boolean;
}) {
  const word = practice ? "Practice " : "";
  return (
    <div className="grid grid-cols-2 gap-2" role="group" aria-label={`${symbol} swap direction`}>
      <button type="button" onClick={() => onDirection("buy")} aria-pressed={direction === "buy"}
        className={`rounded-2xl border px-3 py-3 text-sm font-bold ${direction === "buy" ? "border-[#e0b86a] bg-[#e0b86a] text-[#171204]" : "border-white/15 bg-white/[0.04] text-[#f7f1e3]"}`}>
        Buy {word}{symbol} with {word}ETH
      </button>
      <button type="button" onClick={() => onDirection("sell")} aria-pressed={direction === "sell"}
        className={`rounded-2xl border px-3 py-3 text-sm font-bold ${direction === "sell" ? "border-[#e0b86a] bg-[#e0b86a] text-[#171204]" : "border-white/15 bg-white/[0.04] text-[#f7f1e3]"}`}>
        Sell {word}{symbol} for {word}ETH
      </button>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <dt className="shrink-0 text-xs font-semibold tracking-wide text-[#b8ab90] uppercase">{label}</dt>
      <dd className="min-w-0 text-right text-sm break-words text-[#f7f1e3]">{value}</dd>
    </div>
  );
}

export function EthSwapPanel({ assetId, direction: initialDirection, onClose, onFinished, onBusyChange }: {
  assetId: string;
  direction: EthSwapDirection;
  onClose: () => void;
  onFinished: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const asset = assetOf(assetId);
  const registry = otherEcosystemCoin(assetId);
  const [direction, setDirection] = useState<EthSwapDirection>(initialDirection);
  const [amount, setAmount] = useState("");
  const [stage, setStage] = useState<"form" | "preparing" | "review" | "sending" | "done">("form");
  const [prepared, setPrepared] = useState<PreparedEthSwap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const [result, setResult] = useState<{ approveHash: string | null; swapHash: string; feeHash: string } | null>(null);
  const [ethBalance, setEthBalance] = useState<string | null>(null);
  const [tokenBalance, setTokenBalance] = useState<string | null>(null);
  const [evmAddress, setEvmAddress] = useState<string | null>(null);
  const [lock, setLock] = useState(() => ethSendLockState());
  const [checkedActivity, setCheckedActivity] = useState(false);
  const [checkedNonce, setCheckedNonce] = useState(false);
  const [resumeNote, setResumeNote] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    let live = true;
    getMultichainAddresses().then(async (addresses) => {
      if (!live || addresses.kind !== "ok" || !asset) return;
      setEvmAddress(addresses.addresses.evm);
      const [eth, token] = await Promise.all([
        fetchChainBalance("eth", addresses.addresses.evm),
        fetchChainBalance("eth", addresses.addresses.evm, undefined, asset.id),
      ]);
      if (!live) return;
      setEthBalance(eth);
      setTokenBalance(token);
    }, () => {});
    return () => { live = false; };
  }, [asset]);

  const resumeFee = async () => {
    if (resuming) return;
    setResuming(true);
    try {
      const resumed = await resumeEthSwapFee();
      setLock(ethSendLockState());
      if (!resumed) return;
      setResumeNote(
        resumed.outcome === "fee-paid"
          ? "Your earlier swap filled and its 0.85% SolPortal fee leg has now landed. Swapping is unlocked."
          : resumed.outcome === "cleared-no-fill"
            ? "Your earlier swap did not fill, so no SolPortal fee was charged. Swapping is unlocked."
            : resumed.outcome === "fee-failed"
              ? "Your earlier swap filled, but its signed fee leg failed on Ethereum and cannot be resent. Swapping is unlocked."
              : "Your earlier swap is still unconfirmed on Ethereum, so swapping stays locked and no fee has been sent yet. Check again in a minute.",
      );
    } catch {
      setLock(ethSendLockState());
      setResumeNote("The earlier swap fee check could not finish, so swapping stays locked. Check again in a minute.");
    } finally {
      setResuming(false);
    }
  };

  // Reopen resume (M1): a persisted fee record resolves from chain
  // proof automatically; it can never be cleared by checkboxes.
  useEffect(() => {
    if (ethSendLockState().swapFee) void resumeFee();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!asset || !registry) {
    return (
      <div className={shell}>
        <h3 className="font-serif text-2xl font-semibold text-[#f7f1e3]">Swap unavailable</h3>
        <p className="mt-3 text-sm leading-relaxed text-[#cdbfa3]">
          Only the pinned Ethereum coins (LINK, UNI, PEPE, AAVE, SHIB) can swap with ETH here.
          A coin with the same symbol at a different contract never opens this door.
        </p>
        <button type="button" className={`${goldButton} mt-5`} onClick={onClose}>Back</button>
      </div>
    );
  }

  const buy = direction === "buy";
  const inputSymbol = buy ? "ETH" : asset.symbol;
  const parsed = (() => {
    try { return amount.trim() ? parseUnits(amount.trim(), 18) : null; } catch { return null; }
  })();
  const amountValid = parsed !== null && parsed > 0n;
  const balanceLabel = buy
    ? ethBalance !== null ? `Balance ${ethBalance} ETH` : "Balance —"
    : tokenBalance !== null ? `Balance ${tokenBalance} ${asset.symbol}` : "Balance —";
  const capLine = `Beta cap: 0.04 ETH and ${asset.capLabel} ${asset.symbol} and 1 SOL of value per swap including the 0.85% SolPortal fee and gas maximum, lower wins.`;

  const review = async () => {
    if (!amountValid || busyRef.current) return;
    busyRef.current = true;
    setStage("preparing");
    setError(null);
    try {
      const next = await prepareEthSwap({ assetId: asset.id, direction, amountIn: parsed });
      setPrepared(next);
      setStage("review");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Quote failed. Nothing was sent.");
      setStage("form");
    } finally {
      busyRef.current = false;
    }
  };

  const confirm = async () => {
    if (!prepared || busyRef.current) return;
    busyRef.current = true;
    onBusyChange(true);
    setStage("sending");
    setError(null);
    try {
      const sent = await signAndSendEthSwap(prepared, setHash);
      setResult(sent);
      setStage("done");
      onFinished();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Swap failed. Check activity before sending again.");
      setPrepared(null);
      setStage("form");
      setLock(ethSendLockState());
    } finally {
      busyRef.current = false;
      onBusyChange(false);
    }
  };

  return (
    <div className={shell}>
      <div className="flex items-center gap-3">
        <span className="grid size-14 shrink-0 place-items-center rounded-full border border-[#e0b86a]/60 bg-[radial-gradient(circle_at_50%_35%,#2a2113,#0d0b08_72%)] [&>span]:size-10">
          <TokenMark symbol={asset.symbol} src={registry.icon} borderClassName="border-transparent" />
        </span>
        <div className="min-w-0">
          <h3 className="font-serif text-[26px] leading-tight font-semibold text-[#f7f1e3]">
            {buy ? `Buy ${asset.symbol} with ETH` : `Sell ${asset.symbol} for ETH`}
          </h3>
          <p className="text-xs text-[#b8ab90]">{asset.symbol} on Ethereum · Uniswap V3 · Mainnet</p>
        </div>
      </div>
      <p className="mt-3 text-xs break-all text-[#8f8268]">Contract {asset.contract} · Pool {asset.pool}</p>

      {stage === "done" && result ? (
        <div className="mt-5">
          <p className="text-sm leading-relaxed text-[#f7f1e3]">
            Swap filled on Ethereum. The 0.85% SolPortal fee leg landed too.
          </p>
          <dl className="mt-3 divide-y divide-white/[0.07]">
            {result.approveHash ? <Row label="Approval" value={result.approveHash} /> : null}
            <Row label="Swap" value={result.swapHash} />
            <Row label="Fee leg" value={result.feeHash} />
          </dl>
          <a className="mt-3 block text-sm font-semibold text-[#e0b86a] underline"
            href={`https://etherscan.io/tx/${result.swapHash}`} target="_blank" rel="noreferrer">
            View swap on Etherscan
          </a>
          <button type="button" className={`${goldButton} mt-5`} onClick={onClose}>Done</button>
        </div>
      ) : stage === "review" && prepared ? (
        <div className="mt-5">
          <p className="text-center font-serif text-3xl font-semibold text-[#f7f1e3]">{prepared.ledger.youSwap}</p>
          <dl className="mt-4 divide-y divide-white/[0.07]">
            <Row label="Quoted" value={prepared.ledger.quotedOut} />
            <Row label="Minimum" value={prepared.ledger.minOut} />
            <Row label="Market value" value={prepared.ledger.marketLine} />
            <Row label="SolPortal fee" value={prepared.ledger.feeLine} />
            <Row label="Network fee" value={prepared.ledger.gasLine} />
            <Row label="Beta cap" value={prepared.ledger.capLine} />
            <Row label="Left in wallet" value={prepared.ledger.leftLine} />
            <Row label="Recipient" value={`Your Ethereum address ${prepared.from}`} />
            <Row label="Checks" value={prepared.ledger.checkResult} />
          </dl>
          <p className="mt-3 text-xs leading-relaxed text-[#b8ab90]">{prepared.ledger.finality}</p>
          {error ? <p className="mt-3 text-sm text-red-300">{error}</p> : null}
          <div className="mt-5">
            <SwipeToConfirm label={prepared.ledger.swipeLabel} idleText={prepared.ledger.swipeLabel} busyText="Swapping…" disabled={false} onConfirm={() => void confirm()} />
          </div>
          <button type="button" className={`${ghostButton} mt-3`} onClick={() => { setPrepared(null); setStage("form"); }}>
            Back
          </button>
        </div>
      ) : stage === "sending" ? (
        <div className="mt-5">
          <p className="text-sm leading-relaxed text-[#f7f1e3]">
            {buy ? `Buying ${asset.symbol} with ETH` : `Selling ${asset.symbol} for ETH`} on Ethereum…
            Don&apos;t send again while this finishes.
          </p>
          {hash ? <p className="mt-3 text-xs break-all text-[#b8ab90]">Swap transaction {hash}</p> : null}
        </div>
      ) : (
        <div className="mt-5 flex flex-col gap-4">
          <DirectionToggle direction={direction} symbol={asset.symbol} practice={false}
            onDirection={(d) => { setDirection(d); setAmount(""); setError(null); }} />
          {resumeNote ? <p className="text-sm leading-relaxed text-[#f7f1e3]">{resumeNote}</p> : null}
          {lock.kind !== "idle" && lock.swapFee ? (
            <div className="rounded-2xl border border-red-300/40 bg-red-950/30 p-4">
              <p className="text-sm font-semibold text-red-200">An earlier swap fee check is unfinished.</p>
              <p className="mt-1 text-xs leading-relaxed text-red-100/80">
                Swap {lock.swapFee.swapHash}. The 0.85% fee is sent only if that swap filled on
                Ethereum; this check reads the chain and finishes it. It cannot be cleared by hand.
              </p>
              <button type="button" disabled={resuming}
                className={`${ghostButton} mt-3 disabled:opacity-40`}
                onClick={() => void resumeFee()}>
                {resuming ? "Checking Ethereum…" : "Check swap and finish fee"}
              </button>
            </div>
          ) : lock.kind !== "idle" ? (
            <div className="rounded-2xl border border-red-300/40 bg-red-950/30 p-4">
              <p className="text-sm font-semibold text-red-200">A previous Ethereum send is unconfirmed.</p>
              <p className="mt-1 text-xs leading-relaxed text-red-100/80">
                Swapping stays locked until you check activity{lock.kind === "unknown" && lock.hash ? ` for ${lock.hash}` : ""}.
              </p>
              <label className="mt-3 flex items-start gap-2 text-xs text-[#f7f1e3]">
                <input type="checkbox" checked={checkedActivity} onChange={(e) => setCheckedActivity(e.target.checked)} />
                I checked Ethereum activity for that transaction.
              </label>
              <label className="mt-2 flex items-start gap-2 text-xs text-[#f7f1e3]">
                <input type="checkbox" checked={checkedNonce} onChange={(e) => setCheckedNonce(e.target.checked)} />
                I understand clearing the lock does not cancel a transaction that already landed.
              </label>
              <button type="button" disabled={!checkedActivity || !checkedNonce}
                className={`${ghostButton} mt-3 disabled:opacity-40`}
                onClick={() => { recoverEthSendLock(); setLock(ethSendLockState()); }}>
                Clear send lock
              </button>
            </div>
          ) : null}
          <div>
            <label htmlFor="eth-swap-amount" className="text-xs font-semibold tracking-wide text-[#b8ab90] uppercase">
              {buy ? "ETH to spend" : `${asset.symbol} to sell`}
            </label>
            <div className="mt-2 flex items-center gap-2 rounded-2xl border border-white/15 bg-black/40 px-4 py-3">
              <input id="eth-swap-amount" inputMode="decimal" autoComplete="off" value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
                placeholder="0.0"
                className="min-w-0 flex-1 bg-transparent font-serif text-3xl font-semibold text-[#f7f1e3] outline-none placeholder:text-[#5d5340]" />
              <span className="shrink-0 text-sm font-bold text-[#e0b86a]">{inputSymbol}</span>
            </div>
            <p className="mt-2 text-xs text-[#b8ab90]">
              {balanceLabel}{evmAddress ? ` · ${evmAddress}` : " · companion Ethereum address needed (Security)"}
            </p>
          </div>
          <p className="text-xs leading-relaxed text-[#b8ab90]">
            Swaps {buy ? `ETH → ${asset.symbol}` : `${asset.symbol} → ETH`} on Uniswap V3, straight to your own
            Ethereum address. 0.85% SolPortal fee, charged only if the swap fills. {capLine}
          </p>
          {error ? <p className="text-sm text-red-300">{error}</p> : null}
          <button type="button" className={goldButton} disabled={!amountValid || stage === "preparing" || lock.kind !== "idle"}
            onClick={() => void review()}>
            {stage === "preparing" ? "Checking pool and quote…" : buy ? `Review buy ${asset.symbol} with ETH` : `Review sell ${asset.symbol} for ETH`}
          </button>
          <button type="button" className={ghostButton} onClick={onClose}>Cancel</button>
        </div>
      )}
    </div>
  );
}
