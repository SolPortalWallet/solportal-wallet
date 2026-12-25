// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Coinbase Buy SOL (this screen only renders when the server says staging or production is configured). Web Mainnet Wallet only; explicit confirmation
 * before signing; top-level redirect to Coinbase, whose checkout owns the amount, fees and KYC.
 */
import { useRef, useState } from "react";
import { CreditCard } from "lucide-react";
import { importFresh } from "@/lib/vela/chunk-reload";
import { coinbaseGate } from "@/lib/vela/coinbase";
import { startCoinbaseBuy } from "@/lib/vela/coinbase-client";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { useWalletNetwork } from "@/lib/vela/network";
import { useVela } from "@/lib/vela/store";
import { useTelegramMode } from "@/lib/telegram/mode";
import { IconTile, PageBar } from "@/components/vela/more-ui";
import { GhostButton, Overlay, PrimaryButton } from "@/components/vela/ui";

export function CoinbaseBuyPage({ mode = "staging" }: { mode?: "staging" | "production" }) {
  const { network, mainnetAddress, unlocked } = useWalletNetwork();
  const telegram = useTelegramMode();
  const watchAddress = useVela((state) => state.watchAddress);
  const setMore = useVela((state) => state.setMore);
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
        { address: mainnetAddress, host: window.location.host },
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

  return (
    <div className="buy-portal-bg">
      <PageBar title="Buy" />
      <div className="px-5 pt-4 pb-8">
        <div className="rounded-card border border-line bg-surface px-4 py-6 text-center">
          <IconTile icon={CreditCard} tone="emerald" size="lg" />
          <p className="mt-3 text-lg font-semibold">Buy SOL with Coinbase</p>
          <p className="mt-2 text-sm text-pretty text-muted">
            {mode === "staging" ? "Staging test. " : ""}You need a Coinbase account, and Coinbase runs the checkout: you choose the amount there, and Coinbase shows its own fees
            and spread before you pay. SolPortal's beta caps do not limit Coinbase's checkout, so start small.
          </p>
        </div>
        {gate === "hidden" ? (
          <p className="mt-4 text-sm text-pretty text-muted">Coinbase Buy is for your Mainnet Wallet on the web. It is not in Telegram, Practice mode or a watched wallet.</p>
        ) : gate === "locked" ? (
          <div className="mt-4">
            <p className="text-sm text-pretty text-muted">Unlock your Mainnet Wallet first, then come back here.</p>
            <div className="mt-3">
              <PrimaryButton onClick={() => setMore("mainnet")}>Unlock Mainnet Wallet</PrimaryButton>
            </div>
          </div>
        ) : (
          <>
            <p className="mt-4 text-xs text-muted">SOL goes to this wallet</p>
            <p className="mt-1 rounded-control border border-line bg-surface px-3 py-3 font-mono text-xs break-all">{mainnetAddress}</p>
            <p className="mt-3 text-sm text-pretty text-muted">
              Coming back here afterwards is not proof anything was paid or delivered. Your balance is the evidence.
            </p>
            <div className="mt-4">
              <PrimaryButton disabled={busy} onClick={() => setConfirm(true)}>
                {busy ? "Opening Coinbase..." : "Continue to Coinbase"}
              </PrimaryButton>
            </div>
          </>
        )}
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      </div>
      {confirm && mainnetAddress ? (
        <Overlay label="Prove this wallet is yours" onClose={() => !busy && setConfirm(false)}>
          <div>
            <p className="text-lg font-semibold">Prove this wallet is yours</p>
            <p className="mt-2 text-sm text-pretty text-muted">
              SolPortal asks your wallet to sign a short message naming Coinbase Buy SOL and this address. No transaction, no fee, and it cannot move
              funds. Then you leave for Coinbase.
            </p>
            <p className="mt-3 rounded-control border border-line bg-surface px-3 py-3 font-mono text-xs break-all">{mainnetAddress}</p>
            <div className="mt-4 grid gap-2">
              <PrimaryButton disabled={busy} onClick={() => void go()}>
                {busy ? "Opening Coinbase..." : "Sign and go to Coinbase"}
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
