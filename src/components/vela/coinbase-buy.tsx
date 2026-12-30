// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Coinbase Buy SOL (this screen only renders when the server says staging or production is configured). Web Mainnet Wallet only; amount picked here
 * (Joe-approved still 2026-12-24) is bound into the signed message and the Coinbase session; explicit confirmation before signing; top-level redirect
 * to Coinbase, whose checkout owns fees, final limits and KYC.
 */
import { useRef, useState } from "react";
import { importFresh } from "@/lib/vela/chunk-reload";
import { COINBASE_AMOUNT_DEFAULT_USD, COINBASE_AMOUNT_MAX_USD, COINBASE_AMOUNT_MIN_USD, COINBASE_AMOUNT_PRESETS_USD, coinbaseAmountUsd, coinbaseGate } from "@/lib/vela/coinbase";
import { startCoinbaseBuy } from "@/lib/vela/coinbase-client";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { requestBuyAfterUnlock } from "@/lib/vela/mainnet-intent";
import { useWalletNetwork } from "@/lib/vela/network";
import { useVela } from "@/lib/vela/store";
import { useTelegramMode } from "@/lib/telegram/mode";
import { PageBar } from "@/components/vela/more-ui";
import { CoinbaseMark } from "@/components/vela/coinbase-mark";
import { GhostButton, Overlay, PrimaryButton, engravedGoldButton, engravedGoldCard, engravedGhostButton, engravedInsetTray, engravedKicker } from "@/components/vela/ui";

export function CoinbaseBuyPage({ mode = "staging" }: { mode?: "staging" | "production" }) {
  const { network, mainnetAddress, unlocked } = useWalletNetwork();
  const telegram = useTelegramMode();
  const watchAddress = useVela((state) => state.watchAddress);
  const setMore = useVela((state) => state.setMore);
  const [amountUsd, setAmountUsd] = useState<number>(COINBASE_AMOUNT_DEFAULT_USD);
  const [custom, setCustom] = useState("");
  const [customOpen, setCustomOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  const gate = coinbaseGate({ network, telegram, address: mainnetAddress, unlocked, watchOnly: Boolean(watchAddress) });

  async function go() {
    // One tap, one session: a double-tap or a racing tap gets nothing.
    if (started.current || !mainnetAddress) return;
    started.current = true;
    setBusy(true);
    setError(null);
    try {
      const url = await startCoinbaseBuy(
        { address: mainnetAddress, host: window.location.host, amountUsd },
        {
          sign: async (message) => {
            const m = await loadMainnet();
            const kp = m.getSession();
            if (!kp || kp.publicKey.toBase58() !== mainnetAddress) throw new Error("Wallet locked. Unlock and try again.");
            const { signMessage } = await importFresh(() => import("../../../extension/src/shared/sign.ts"));
            // signMessage itself refuses transaction-shaped bytes, whatever this screen shows.
            const signature = signMessage(message, kp);
            m.touch();
            return signature;
          },
        },
      );
      window.location.href = url;
    } catch (e) {
      started.current = false;
      setBusy(false);
      setConfirm(false);
      setError(e instanceof Error ? e.message : "Coinbase Buy isn't available right now.");
    }
  }

  const customAmount = /^[0-9]+$/.test(custom) ? coinbaseAmountUsd(Number(custom)) : null;
  const customInvalid = customOpen && custom !== "" && customAmount === null;
  const shortAddress = mainnetAddress ? `${mainnetAddress.slice(0, 4)}…${mainnetAddress.slice(-4)}` : "";

  return (
    <div className="buy-portal-bg">
      <PageBar title="Buy" />
      <div className="px-5 pt-4 pb-8">
        <div className={`${engravedGoldCard} px-4 py-6 text-center`}>
          <div className="flex justify-center">
            <CoinbaseMark />
          </div>
          <p className="mt-3 text-lg font-semibold">Buy SOL with Coinbase</p>
          <p className="mt-2 text-sm text-pretty text-muted">
            {mode === "staging" ? "Staging test. " : ""}Pick an amount here, then continue to Coinbase checkout. Coinbase shows the final amount and limits there.
          </p>
          {gate === "ok" ? (
            <>
              <div className={`${engravedInsetTray} mt-5 px-4 py-3`}>
                <p className={engravedKicker}>You pay at Coinbase</p>
                <p className="mt-1 text-4xl font-black text-[#e0b86a] tabular-nums">${amountUsd.toLocaleString("en-US")}</p>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label="Buy amount in US dollars">
                {COINBASE_AMOUNT_PRESETS_USD.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={busy}
                    aria-pressed={!customOpen && amountUsd === preset}
                    onClick={() => { setCustomOpen(false); setCustom(""); setAmountUsd(preset); setError(null); }}
                    className={`h-12 rounded-2xl text-base ${!customOpen && amountUsd === preset ? engravedGoldButton : engravedGhostButton}`}
                  >
                    ${preset}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={customOpen}
                  onClick={() => { setCustomOpen(true); setError(null); }}
                  className={`h-12 rounded-2xl text-base ${customOpen ? engravedGoldButton : engravedGhostButton}`}
                >
                  Custom
                </button>
              </div>
              {customOpen ? (
                <label className="mt-3 block text-left">
                  <span className="text-xs font-semibold text-muted">Custom amount (whole dollars)</span>
                  <span className={`${engravedInsetTray} mt-1 flex items-center gap-1 px-3`}>
                    <span aria-hidden className="text-lg font-bold text-[#e0b86a]">$</span>
                    <input
                      value={custom}
                      disabled={busy}
                      inputMode="numeric"
                      autoComplete="off"
                      aria-invalid={customInvalid}
                      placeholder="75"
                      onChange={(e) => {
                        // Never rewrite what was typed: "75.5" must error, not silently become $755.
                        const next = e.target.value.slice(0, 8);
                        setCustom(next);
                        const parsed = /^[0-9]+$/.test(next) ? coinbaseAmountUsd(Number(next)) : null;
                        if (parsed !== null) setAmountUsd(parsed);
                      }}
                      className="h-12 min-w-0 flex-1 bg-transparent text-lg font-bold tabular-nums outline-none placeholder:text-muted/50"
                    />
                  </span>
                  {customInvalid ? <span className="mt-1 block text-xs text-danger">Enter ${COINBASE_AMOUNT_MIN_USD} to ${COINBASE_AMOUNT_MAX_USD.toLocaleString("en-US")}.</span> : null}
                </label>
              ) : null}
              <p className="mt-4 text-left text-sm font-semibold">Custom: ${COINBASE_AMOUNT_MIN_USD} – ${COINBASE_AMOUNT_MAX_USD.toLocaleString("en-US")}</p>
              <p className="mt-1 text-left text-sm text-pretty text-muted">
                Coinbase sets the final limit for your account and payment method. Debit card was shown up to $2,500/week.
              </p>
              <p className={`${engravedInsetTray} mt-3 px-3 py-3 text-left text-sm`}>
                SOL goes to <span className="font-mono">{shortAddress}</span>
              </p>
              <div className="mt-4">
                <button
                  type="button"
                  disabled={busy || customInvalid || (customOpen && customAmount === null)}
                  onClick={() => setConfirm(true)}
                  className={`${engravedGoldButton} flex h-14 w-full items-center justify-center rounded-2xl px-4 text-base`}
                >
                  {busy ? "Opening Coinbase..." : `Continue with $${amountUsd.toLocaleString("en-US")}`}
                </button>
              </div>
              <p className="mt-3 text-xs text-muted">Coinbase shows fees before you pay.</p>
              <p className="mt-2 text-xs text-pretty text-muted">
                Coming back here afterwards is not proof anything was paid or delivered. Your balance is the evidence.
              </p>
            </>
          ) : null}
        </div>
        {gate === "hidden" ? (
          <p className="mt-4 text-sm text-pretty text-muted">Coinbase Buy is for your Mainnet Wallet on the web. It is not in Telegram, Practice mode or a watched wallet.</p>
        ) : gate === "locked" ? (
          <div className="mt-4">
            <p className="text-sm text-pretty text-muted">Unlock your Mainnet Wallet first, then come back here.</p>
            <div className="mt-3">
              <PrimaryButton onClick={() => { requestBuyAfterUnlock(); setMore("mainnet"); }}>Unlock Mainnet Wallet</PrimaryButton>
            </div>
          </div>
        ) : null}
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      </div>
      {confirm && mainnetAddress ? (
        <Overlay label="Prove this wallet is yours" onClose={() => !busy && setConfirm(false)}>
          <div>
            <p className="text-lg font-semibold">Prove this wallet is yours</p>
            <p className="mt-2 text-sm text-pretty text-muted">
              SolPortal asks your wallet to sign a short message naming Coinbase Buy SOL, ${amountUsd.toLocaleString("en-US")} USD and this address. No
              transaction, no fee, and it cannot move funds. Then you continue to Coinbase checkout, where Coinbase shows the final amount and limits.
            </p>
            <p className="mt-3 rounded-control border border-line bg-surface px-3 py-3 font-mono text-xs break-all">{mainnetAddress}</p>
            <div className="mt-4 grid gap-2">
              <PrimaryButton disabled={busy} onClick={() => void go()}>
                {busy ? "Opening Coinbase..." : `Sign and go to Coinbase · $${amountUsd.toLocaleString("en-US")}`}
              </PrimaryButton>
              <GhostButton disabled={busy} onClick={() => setConfirm(false)}>
                Not now
              </GhostButton>
            </div>
          </div>
        </Overlay>
      ) : null}
    </div>
  );
}
