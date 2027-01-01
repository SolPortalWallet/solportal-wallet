// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
"use client";

/**
 * Practice ETH Uniswap swap twin (Joe, 2027-01-01): simulated
 * Buy/Sell of the ETH Market 5 with Practice ETH. No signer, no
 * broadcast, caps removed, mainnet cap copy truthful. Kept in its
 * own module with no mainnet/eth-send import so the startup graph
 * never reaches key-handling code (key-bundle guard).
 */

import { useState } from "react";
import { parseUnits } from "@/lib/vela/spl-send";
import { isEthMarketCoinId, otherEcosystemCoin } from "@/lib/vela/other-ecosystem-registry";
import { SwipeToConfirm } from "@/components/vela/mainnet-ui";
import { TokenMark } from "@/components/vela/ui";

const shell = "relative overflow-hidden rounded-[28px] border border-[#e0b86a]/30 bg-[radial-gradient(circle_at_50%_-10%,rgba(224,184,106,0.16),transparent_45%),linear-gradient(180deg,#17130d,#0c0a08_60%)] p-5 shadow-[inset_0_1px_0_rgba(224,184,106,0.3)]";
const goldButton = "w-full rounded-2xl border border-[#e0b86a]/70 bg-[#e0b86a] px-4 py-3.5 text-sm font-bold text-[#171204] disabled:cursor-not-allowed disabled:opacity-40";
const ghostButton = "w-full rounded-2xl border border-white/15 bg-white/[0.04] px-4 py-3 text-sm font-semibold text-[#f7f1e3]";

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <dt className="shrink-0 text-xs font-semibold tracking-wide text-[#b8ab90] uppercase">{label}</dt>
      <dd className="min-w-0 text-right text-sm break-words text-[#f7f1e3]">{value}</dd>
    </div>
  );
}

/** Practice twin: simulated estimate from the live price read, no signer. */
export function PracticeEthSwapPanel({ assetId, direction: initialDirection, onClose }: {
  assetId: string;
  direction: "buy" | "sell";
  onClose: () => void;
}) {
  const registry = isEthMarketCoinId(assetId) ? otherEcosystemCoin(assetId) : null;
  const asset = registry ? { id: registry.id, symbol: registry.symbol, capLabel: registry.unitCap.toLocaleString("en-US") } : null;
  const [direction, setDirection] = useState<"buy" | "sell">(initialDirection);
  const [amount, setAmount] = useState("");
  const [stage, setStage] = useState<"form" | "review" | "done">("form");
  const [estimate, setEstimate] = useState<{ out: number; feeEth: number; minOut: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!asset || !registry) {
    return (
      <div className={shell}>
        <h3 className="font-serif text-2xl font-semibold text-[#f7f1e3]">Practice swap unavailable</h3>
        <p className="mt-3 text-sm text-[#cdbfa3]">Only the pinned Ethereum coins can practice-swap here.</p>
        <button type="button" className={`${goldButton} mt-5`} onClick={onClose}>Back</button>
      </div>
    );
  }

  const buy = direction === "buy";
  const parsed = (() => {
    try { return amount.trim() ? parseUnits(amount.trim(), 18) : null; } catch { return null; }
  })();
  const amountValid = parsed !== null && parsed > 0n && (!buy || parsed <= 250_000_000_000_000_000n);
  const capLine = `Practice caps are removed. On mainnet the beta cap is 0.04 ETH and ${asset.capLabel} ${asset.symbol} and 1 SOL of value per swap including the 0.85% fee and gas maximum, lower wins.`;

  const review = async () => {
    if (!amountValid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/eth-send-price?asset=${asset.id}`, { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as {
        quotes?: { solPerEth?: number }[];
        stableQuotes?: { assetId?: string; solPerUnit?: number }[];
      } | null;
      const solPerEth = body?.quotes?.find((q) => (q.solPerEth ?? 0) > 0)?.solPerEth;
      const solPerCoin = body?.stableQuotes?.find((q) => q.assetId === asset.id && (q.solPerUnit ?? 0) > 0)?.solPerUnit;
      if (!res.ok || !solPerEth || !solPerCoin)
        throw new Error("Practice price read unavailable right now. Nothing was simulated.");
      const amountNumber = Number(parsed) / 1e18;
      const grossOut = buy ? (amountNumber * solPerEth) / solPerCoin : (amountNumber * solPerCoin) / solPerEth;
      // Match mainnet shape: quoted out is gross, the 1% minimum
      // binds that gross, and the 0.85% fee is a separate leg.
      const feeEth = buy ? amountNumber * (85 / 9915) : grossOut * (85 / 10000);
      setEstimate({ out: grossOut, feeEth, minOut: grossOut * 0.99 });
      setStage("review");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Practice price read unavailable. Nothing was simulated.");
    } finally {
      setBusy(false);
    }
  };

  const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 8 });

  return (
    <div className={shell}>
      <div className="flex items-center gap-3">
        <span className="grid size-14 shrink-0 place-items-center rounded-full border border-[#e0b86a]/60 bg-[radial-gradient(circle_at_50%_35%,#2a2113,#0d0b08_72%)] [&>span]:size-10">
          <TokenMark symbol={asset.symbol} src={registry.icon} borderClassName="border-transparent" />
        </span>
        <div className="min-w-0">
          <h3 className="font-serif text-[26px] leading-tight font-semibold text-[#f7f1e3]">
            {buy ? `Buy Practice ${asset.symbol} with Practice ETH` : `Sell Practice ${asset.symbol} for Practice ETH`}
          </h3>
          <p className="text-xs text-[#b8ab90]">Practice · simulated · no real money</p>
        </div>
      </div>
      {stage === "done" ? (
        <div className="mt-5">
          <p className="text-sm leading-relaxed text-[#f7f1e3]">
            Practice swap simulated. No transaction was sent and no balance changed.
          </p>
          <button type="button" className={`${goldButton} mt-5`} onClick={onClose}>Done</button>
        </div>
      ) : stage === "review" && estimate ? (
        <div className="mt-5">
          <p className="text-center font-serif text-3xl font-semibold text-[#f7f1e3]">
            {amount} Practice {buy ? "ETH" : asset.symbol}
          </p>
          <dl className="mt-4 divide-y divide-white/[0.07]">
            <Row label="Simulated out" value={`≈ ${fmt(estimate.out)} Practice ${buy ? asset.symbol : "ETH"}`} />
            <Row label="Minimum" value={`At least ${fmt(estimate.minOut)} Practice ${buy ? asset.symbol : "ETH"} (1% bound, simulated)`} />
            <Row label="SolPortal fee" value={`0.85% fee: ${fmt(estimate.feeEth)} Practice ETH as a separate leg, only if the swap fills, simulated`} />
            <Row label="Beta cap" value={capLine} />
          </dl>
          <p className="mt-3 text-xs leading-relaxed text-[#b8ab90]">
            Practice only: the estimate uses a live price read, but nothing is signed or sent.
          </p>
          <div className="mt-5">
            <SwipeToConfirm label={buy ? `Swipe to buy Practice ${asset.symbol} with Practice ETH` : `Swipe to sell Practice ${asset.symbol} for Practice ETH`}
              idleText={buy ? `Swipe to buy Practice ${asset.symbol} with Practice ETH` : `Swipe to sell Practice ${asset.symbol} for Practice ETH`}
              busyText="Simulating…" disabled={false} onConfirm={() => setStage("done")} />
          </div>
          <button type="button" className={`${ghostButton} mt-3`} onClick={() => setStage("form")}>Back</button>
        </div>
      ) : (
        <div className="mt-5 flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-2" role="group" aria-label={`${asset.symbol} practice swap direction`}>
            <button type="button" aria-pressed={buy}
              onClick={() => { setDirection("buy"); setAmount(""); setError(null); }}
              className={`rounded-2xl border px-3 py-3 text-sm font-bold ${buy ? "border-[#e0b86a] bg-[#e0b86a] text-[#171204]" : "border-white/15 bg-white/[0.04] text-[#f7f1e3]"}`}>
              Buy Practice {asset.symbol} with Practice ETH
            </button>
            <button type="button" aria-pressed={!buy}
              onClick={() => { setDirection("sell"); setAmount(""); setError(null); }}
              className={`rounded-2xl border px-3 py-3 text-sm font-bold ${!buy ? "border-[#e0b86a] bg-[#e0b86a] text-[#171204]" : "border-white/15 bg-white/[0.04] text-[#f7f1e3]"}`}>
              Sell Practice {asset.symbol} for Practice ETH
            </button>
          </div>
          <div>
            <label htmlFor="practice-eth-swap-amount" className="text-xs font-semibold tracking-wide text-[#b8ab90] uppercase">
              {buy ? "Practice ETH to spend" : `Practice ${asset.symbol} to sell`}
            </label>
            <div className="mt-2 flex items-center gap-2 rounded-2xl border border-white/15 bg-black/40 px-4 py-3">
              <input id="practice-eth-swap-amount" inputMode="decimal" autoComplete="off" value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
                placeholder="0.0"
                className="min-w-0 flex-1 bg-transparent font-serif text-3xl font-semibold text-[#f7f1e3] outline-none placeholder:text-[#5d5340]" />
              <span className="shrink-0 text-sm font-bold text-[#e0b86a]">{buy ? "ETH" : asset.symbol}</span>
            </div>
            <p className="mt-2 text-xs text-[#b8ab90]">
              {buy ? "Practice balance 0.25 ETH" : `Practice ${asset.symbol} balance simulated`}
            </p>
          </div>
          <p className="text-xs leading-relaxed text-[#b8ab90]">
            Simulated Uniswap swap with ETH — never SOL. 0.85% SolPortal fee shown in review. {capLine}
          </p>
          {error ? <p className="text-sm text-red-300">{error}</p> : null}
          <button type="button" className={goldButton} disabled={!amountValid || busy} onClick={() => void review()}>
            {busy ? "Reading Practice price…" : buy ? `Review buy Practice ${asset.symbol} with Practice ETH` : `Review sell Practice ${asset.symbol} for Practice ETH`}
          </button>
          <button type="button" className={ghostButton} onClick={onClose}>Cancel</button>
        </div>
      )}
    </div>
  );
}

