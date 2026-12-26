// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useVela } from "@/lib/vela/store";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ExternalLink, Flame, RefreshCw, TriangleAlert, X } from "lucide-react";
import { feeWalletAddress } from "@/lib/vela/fee-wallet";
import { formatAmt, formatUsd } from "@/lib/vela/format";
import { incineratorFeeBps } from "@/lib/vela/incinerator";
import { mainnetFeesEnabled } from "@/lib/vela/mainnet-fees";
import { formatSol } from "@/lib/vela/mainnet-core";
import { burnSummary, classifyAccounts, defaultSelected, planIncineration, type BurnItem, type BurnKind, type ScannedAccount } from "@/lib/vela/mainnet-incinerator";
import type { PreparedIncineration } from "@/lib/vela/mainnet-incinerator-client";
import type { WalletNetworkState } from "@/lib/vela/network";
import { tokenMetaSettled, useTokenMeta } from "@/lib/vela/use-token-meta";
import { engravedGoldButton, engravedKicker, engravedSerifTitle, GhostButton, HairlineLabel, medallionRing, PrimaryButton, SectionLabel, TokenMark } from "@/components/vela/ui";
import { MainnetBadge, MainnetBanner, MainnetUnlock, NetworkPill, SwipeToConfirm } from "@/components/vela/mainnet-ui";
import { MainnetSuccessSheet } from "@/components/vela/mainnet-success";
import { OutLink } from "@/components/vela/out-link";
import { useMarket } from "@/lib/vela/use-market";
import { chunkErrorText, importFresh, runCritical } from "@/lib/vela/chunk-reload";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { useTelegramMode } from "@/lib/telegram/mode";
import {
  bronzeSendOutcomeKnownNotLanded,
  claimBronzeEarn,
  commitBronzeFreeReclaim,
  holdBronzeFreeReclaim,
  fetchBronzeStatus,
  releaseBronzeFreeReclaim,
  reserveBronzeFreeReclaim,
  retryBronzePendingSettle,
  type BronzeReservation,
} from "@/lib/vela/solomon-pass-bronze-client";
import { allowanceMonth, MAX_ACCOUNTS_PER_FREE_RECLAIM, MAX_FEE_WAIVED_LAMPORTS } from "@/lib/vela/solomon-pass-bronze";
import { IconTile } from "@/components/vela/more-ui";

const GROUPS: Array<{ kind: BurnKind; title: string; hint: string }> = [
  { kind: "empty", title: "Empty accounts", hint: "Selected. Nothing is burned, only rent is reclaimed" },
  { kind: "dust", title: "Small balances under $1", hint: "Not selected. Pick any you want to burn, or sell them in Swap" },
  { kind: "unpriced", title: "No price found", hint: "Not selected. These may still have value" },
  { kind: "nft", title: "NFTs", hint: "Not selected. Burning removes the NFT" },
];

type Run =
  | { kind: "idle" }
  | { kind: "preparing" }
  | { kind: "confirm"; prepared: PreparedIncineration; bronzeReservation?: BronzeReservation }
  | { kind: "sending"; prepared: PreparedIncineration; bronzeReservation?: BronzeReservation; progress: Array<{ sig?: string; done?: boolean; error?: string }> }
  | { kind: "done"; prepared: PreparedIncineration; sigs: string[] };

export function MainnetIncinerator({ net }: { net: WalletNetworkState }) {
  const telegram = useTelegramMode();
  const address = net.mainnetAddress!;
  const [accounts, setAccounts] = useState<ScannedAccount[] | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [run, setRun] = useState<Run>({ kind: "idle" });
  const cancelToHome = useVela((state) => state.cancelToHome);
  const [error, setError] = useState<string | null>(null);
  const feeBps = mainnetFeesEnabled() ? incineratorFeeBps() : 0;
  const feeWallet = feeWalletAddress();
  // Bronze Status (gated server-side): badge read only decides whether a
  // reservation is attempted. Any failure = normal fee, never blocked.
  const [bronzeBadge, setBronzeBadge] = useState(false);
  useEffect(() => {
    let live = true;
    setBronzeBadge(false);
    // Settle any persisted pending earn/commit first (fresh signed
    // intents), then read the badge so a just-settled earn shows.
    void retryBronzePendingSettle(address)
      .catch(() => {})
      .then(() => fetchBronzeStatus(address))
      .then((status) => {
        if (live) setBronzeBadge(status.badge);
      });
    return () => {
      live = false;
    };
  }, [address]);

  const scan = useCallback(async () => {
    setScanError(null);
    try {
      const m = await loadMainnet();
      setAccounts(await m.getTokenAccounts(address));
      setSelected(null);
    } catch (e) {
      setScanError(await mainnetErrText(e));
    }
  }, [address]);
  useEffect(() => {
    void scan();
  }, [scan]);

  const meta = useTokenMeta((accounts ?? []).filter((a) => a.amountRaw !== "0").map((a) => a.mint));
  const metaReady = (accounts ?? []).every((a) => a.amountRaw === "0" || tokenMetaSettled(a.mint));
  const items = useMemo(() => classifyAccounts(accounts ?? [], meta), [accounts, meta]);
  // Default picks are made once the metadata settles, so unpriced tokens never sneak in as "dust".
  const picks = useMemo(() => selected ?? defaultSelected(items), [selected, items]);
  const chosen = items.filter((i) => picks.has(i.account));
  const plan = planIncineration(chosen, feeBps);
  const burning = burnSummary(chosen);

  function toggle(account: string) {
    const next = new Set(picks);
    if (next.has(account)) next.delete(account);
    else next.add(account);
    setSelected(next);
  }

  async function review() {
    if (!chosen.length) return;
    setError(null);
    setRun({ kind: "preparing" });
    try {
      const { prepareIncineration } = await importFresh(() => import("@/lib/vela/mainnet-incinerator-client"));
      const prepared = await prepareIncineration(address, chosen, feeBps, feeWallet);
      // Bronze free reclaim: one transaction, <=10 accounts, fee within
      // the approved cap. Reserve against the simulated exact batch,
      // then re-prepare fee-free and require the same accounts; any
      // mismatch releases the reservation and keeps the normal fee.
      const batch = prepared.batches.length === 1 ? prepared.batches[0] : undefined;
      if (
        bronzeBadge &&
        batch &&
        prepared.ok &&
        batch.plan.items.length >= 1 &&
        batch.plan.items.length <= MAX_ACCOUNTS_PER_FREE_RECLAIM &&
        batch.plan.feeLamports >= 1 &&
        batch.plan.feeLamports <= MAX_FEE_WAIVED_LAMPORTS
      ) {
        const reply = await reserveBronzeFreeReclaim(address, batch.plan.items.length, batch.plan.feeLamports);
        if (reply.waiveFee) {
          const free = await prepareIncineration(address, batch.plan.items, 0, feeWallet);
          const sameAccounts =
            free.batches.length === 1 &&
            free.ok &&
            free.feeLamports === 0 &&
            free.batches[0]!.plan.items.map((i) => i.account).join(",") ===
              batch.plan.items.map((i) => i.account).join(",");
          if (sameAccounts) {
            setRun({ kind: "confirm", prepared: free, bronzeReservation: reply.reservation });
            return;
          }
          void releaseBronzeFreeReclaim(address, reply.reservation);
        }
      }
      setRun({ kind: "confirm", prepared });
    } catch (e) {
      setError(chunkErrorText(e) ?? (e instanceof Error ? e.message : "Couldn't simulate."));
      setRun({ kind: "idle" });
    }
  }

  const feePct = `${feeBps / 100}%`;
  const burnItems = items.filter((i) => i.kind !== "empty");
  const emptyItems = items.filter((i) => i.kind === "empty");
  const chosenBurns = chosen.some((i) => i.kind !== "empty");
  const heroReady = accounts !== null && metaReady && items.length > 0;

  return (
    <div className="mt-8">
      <div className="flex items-center justify-between gap-2">
        {telegram ? (
          <span className="flex items-center gap-2">
            <SectionLabel>Incinerator</SectionLabel>
            <MainnetBadge label="Mainnet" />
          </span>
        ) : (
          <span className="flex min-w-0 items-center gap-2.5">
            <span className={engravedSerifTitle}>Incinerator</span>
            <MainnetBadge label="Mainnet" />
          </span>
        )}
        {net.showPill ? <NetworkPill network={net.network} onChange={net.setNetwork} /> : null}
      </div>
      <div className={telegram ? "mt-3 rounded-card border border-[#e0b86a]/25 bg-surface p-4" : "mt-3"}>
        {/* Web hero (v2 still): net SOL back first, rent/fee ledger under it.
            Mainnet has no swap leg, so no swaps column is promised here. */}
        {!telegram && heroReady ? (
          <div className="mb-3 overflow-hidden rounded-[24px] border border-[#e0b86a]/45 bg-[radial-gradient(circle_at_85%_0%,rgba(224,184,106,0.22),transparent_45%),linear-gradient(180deg,#211a10,#100e0a_60%)] p-4 shadow-[inset_0_1px_0_rgba(255,248,220,0.2)]">
            <p className={engravedKicker}>You get back</p>
            {chosen.length ? (
              <>
                <p className="mt-1 bg-[linear-gradient(180deg,#f6dc9f,#d9ae5c)] bg-clip-text text-[40px] leading-none font-bold tracking-tight text-transparent tabular-nums">
                  ≈{formatSol(plan.netLamports)}
                </p>
                <p className="mt-1.5 text-sm text-fg">
                  SOL · from {chosen.length} account{chosen.length === 1 ? "" : "s"} · minus network fees
                </p>
                <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[#e0b86a]/25 pt-3">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-[10px] tracking-[0.18em] text-muted uppercase">Rent back</p>
                    <p className="truncate text-sm font-semibold tabular-nums">{formatSol(plan.reclaimLamports)}</p>
                  </div>
                  <div className="min-w-0">
                    <p className="truncate font-mono text-[10px] tracking-[0.18em] text-muted uppercase">{feeBps > 0 ? `Fee ${feePct}` : "Fee"}</p>
                    <p className="truncate text-sm font-semibold text-[#ff8a66] tabular-nums">{feeBps > 0 ? `-${formatSol(plan.feeLamports)}` : "None"}</p>
                  </div>
                  <div className="min-w-0">
                    <p className="truncate font-mono text-[10px] tracking-[0.18em] text-muted uppercase">Transactions</p>
                    <p className="truncate text-sm font-semibold tabular-nums">{plan.batches.length}</p>
                  </div>
                </div>
              </>
            ) : (
              <p className="mt-2 text-sm text-muted">Pick accounts below to see what you get back.</p>
            )}
          </div>
        ) : null}
        {/* Telegram: the engraved tile its Assets row already carries, beside the same words.
            The picks and the confirm below stay plain in both modes. */}
        <div className={telegram ? "flex items-start gap-3" : undefined}>
          {telegram ? <IconTile icon={Flame} tone="orange" size="lg" art="incinerator" /> : null}
          <div className="min-w-0">
            <p className="font-medium">Close token accounts, reclaim rent</p>
            <p className="mt-1 text-sm text-pretty text-muted">
              Closes unused token accounts in your Mainnet Wallet and returns each account&apos;s actual rent. A new standard account holds about 0.00075 SOL; older or larger accounts can hold more.{" "}
              {feeBps > 0 ? `${feeBps / 100}% of the reclaimed SOL goes to SolPortal in the same transaction.` : "No SolPortal fee: you keep all the reclaimed SOL."}
            </p>
          </div>
        </div>
        {!net.unlocked && net.vault ? <MainnetUnlock purpose="burn and close token accounts" /> : null}
        {scanError ? <p className="mt-3 text-sm text-danger">{scanError}</p> : null}
        {accounts === null && !scanError ? <p className="mt-3 text-sm text-muted">Scanning your token accounts…</p> : null}
        {accounts !== null && !metaReady ? <p className="mt-3 text-sm text-muted">Pricing tokens…</p> : null}
        {accounts !== null && metaReady && items.length === 0 ? <p className="mt-3 text-sm text-muted">Nothing to clean up. No empty accounts or balances under $1.</p> : null}

        {metaReady && telegram
          ? GROUPS.map((g) => {
              const rows = items.filter((i) => i.kind === g.kind);
              if (!rows.length) return null;
              return (
                <div key={g.kind} className="mt-4">
                  <p className="text-xs font-medium tracking-wide text-muted uppercase">
                    {g.title} · <span className="normal-case">{g.hint}</span>
                  </p>
                  <ul className="mt-1 divide-y divide-line">
                    {rows.map((item) => (
                      <BurnRow key={item.account} item={item} on={picks.has(item.account)} onToggle={() => toggle(item.account)} disabled={run.kind !== "idle"} />
                    ))}
                  </ul>
                </div>
              );
            })
          : null}

        {/* Web groups (v2 still): burn+close is gone forever; empty is close-only. */}
        {metaReady && !telegram && burnItems.length ? (
          <div className="mt-4">
            <HairlineLabel tone="danger">Burn + Close — Gone Forever · {burnItems.length}</HairlineLabel>
            {GROUPS.filter((g) => g.kind !== "empty").map((g) => {
              const rows = burnItems.filter((i) => i.kind === g.kind);
              if (!rows.length) return null;
              return (
                <div key={g.kind} className="mt-3">
                  <p className="text-xs text-muted">
                    <span className="font-medium tracking-wide uppercase">{g.title}</span> · {g.hint}
                  </p>
                  <ul className="mt-1.5 divide-y divide-[#ff6b4a]/10 overflow-hidden rounded-[20px] border border-[#ff6b4a]/30 bg-[linear-gradient(180deg,rgba(255,107,74,0.07),rgba(255,107,74,0.01)_40%),#14110c] px-3.5">
                    {rows.map((item) => (
                      <BurnRow key={item.account} item={item} pill="BURN" on={picks.has(item.account)} onToggle={() => toggle(item.account)} disabled={run.kind !== "idle"} />
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        ) : null}
        {metaReady && !telegram && emptyItems.length ? (
          <div className="mt-4">
            <HairlineLabel tone="muted">Empty Accounts · {emptyItems.length}</HairlineLabel>
            <p className="mt-2 text-xs text-muted">Selected. Nothing is burned, only rent is reclaimed.</p>
            <ul className="mt-1.5 divide-y divide-[#e0b86a]/10 overflow-hidden rounded-[20px] border border-[#e0b86a]/25 bg-[linear-gradient(180deg,rgba(224,184,106,0.06),rgba(224,184,106,0.01)_40%),#14110c] px-3.5">
              {emptyItems.map((item) => (
                <BurnRow key={item.account} item={item} pill="CLOSE" on={picks.has(item.account)} onToggle={() => toggle(item.account)} disabled={run.kind !== "idle"} />
              ))}
            </ul>
          </div>
        ) : null}


        {chosen.length && telegram ? (
          <div className="mt-4 space-y-0.5 text-sm">
            <p>
              {chosen.length} account{chosen.length === 1 ? "" : "s"} · {plan.batches.length} transaction{plan.batches.length === 1 ? "" : "s"}
            </p>
            <p className="text-muted">Rent reclaimed {formatSol(plan.reclaimLamports)} SOL</p>
            {burning.burns ? (
              <p className="text-muted">
                Burns {burning.burns} token balance{burning.burns === 1 ? "" : "s"}
                {burning.valueUsd > 0 ? ` worth about ${formatUsd(burning.valueUsd)}` : ""}
                {burning.unpriced + burning.nfts ? ` (${burning.unpriced + burning.nfts} without a price)` : ""}
              </p>
            ) : null}
            {feeBps > 0 ? (
              <p className="text-muted">
                Fee {formatSol(plan.feeLamports)} SOL ({feeBps / 100}%) to SolPortal
              </p>
            ) : null}
            <p className="font-medium text-[#e0b86a]">You get back about {formatSol(plan.netLamports)} SOL, minus network fees</p>
          </div>
        ) : null}
        {chosen.length && !telegram && burning.burns ? (
          <p className="mt-3 text-sm text-muted">
            Burns {burning.burns} token balance{burning.burns === 1 ? "" : "s"}
            {burning.valueUsd > 0 ? ` worth about ${formatUsd(burning.valueUsd)}` : ""}
            {burning.unpriced + burning.nfts ? ` (${burning.unpriced + burning.nfts} without a price)` : ""}
          </p>
        ) : null}
        {error ? <p className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}
        {telegram ? (
          <div className="mt-4">
            <PrimaryButton disabled={!net.unlocked || !chosen.length || run.kind !== "idle"} onClick={() => void review()}>
              <Flame className="mr-1.5 size-4" />
              {run.kind === "preparing" ? "Simulating…" : !net.unlocked ? "Unlock to incinerate" : chosen.length ? `Review ${chosen.length} account${chosen.length === 1 ? "" : "s"}` : "Select accounts"}
            </PrimaryButton>
          </div>
        ) : (
          <>
            {items.length ? (
              <p className="mt-4 flex items-start gap-2 text-sm font-medium text-[#ff8a66]">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                {burnItems.length ? "Burned coins can't come back. Unpriced is not worthless." : "Closing empty accounts is final once sent."}
              </p>
            ) : null}
            <button
              type="button"
              disabled={!net.unlocked || !chosen.length || run.kind !== "idle"}
              onClick={() => void review()}
              className={`mt-2 flex h-14 w-full items-center justify-center gap-1.5 rounded-2xl px-4 text-base whitespace-nowrap ${engravedGoldButton}`}
            >
              <Flame className="size-4 shrink-0" aria-hidden />
              {run.kind === "preparing"
                ? "Simulating…"
                : !net.unlocked
                  ? "Unlock to incinerate"
                  : chosen.length
                    ? `${chosenBurns ? "Review burn" : "Review close"} · get ≈${formatSol(plan.netLamports)} SOL`
                    : "Select accounts"}
            </button>
            <p className="mt-2 text-center text-xs text-muted">
              {feeBps > 0 ? `${feePct} fee on reclaimed SOL · estimate, minus network fees` : "No SolPortal fee · estimate, minus network fees"}
            </p>
          </>
        )}
      </div>

      {run.kind === "confirm" || run.kind === "sending" || run.kind === "done" ? (
        <ConfirmSheet
          run={run}
          feeBps={feeBps}
          onClose={() => {
            if (run.kind === "confirm" && run.bronzeReservation) {
              void releaseBronzeFreeReclaim(address, run.bronzeReservation);
            }
            setRun({ kind: "idle" });
            cancelToHome();
          }}
          onSend={async (prepared) => {
            const bronzeReservation = run.kind === "confirm" ? run.bronzeReservation : undefined;
            let sentSig: string | undefined;
            const progress = prepared.batches.map(() => ({}));
            setRun({ kind: "sending", prepared, bronzeReservation, progress });
            // Broadcast fee-free only on a successful hold in the
            // current month: a failed hold or a month-boundary send
            // could otherwise land a waiver the ledger never settles
            // and free a second one. Abort to re-review instead; the
            // reclaim itself is never blocked, only the waiver.
            if (bronzeReservation) {
              const hold =
                bronzeReservation.month === allowanceMonth(Date.now())
                  ? await holdBronzeFreeReclaim(address, bronzeReservation)
                  : null;
              if (!hold || hold.code !== "pending_commit") {
                if (!hold) void releaseBronzeFreeReclaim(address, bronzeReservation);
                setRun({ kind: "idle" });
                setError(
                  "Your Bronze free reclaim couldn't be held for this month, so nothing was sent. Review again to continue with the normal fee or a fresh reservation.",
                );
                return;
              }
            }
            try {
              // In flight: a stale-deploy failure shows the reload banner instead of reloading mid-burn.
              const sigs = await runCritical(async () => {
                const { sendIncineration } = await importFresh(() => import("@/lib/vela/mainnet-incinerator-client"));
                return sendIncineration(address, prepared, feeWallet, (i, state) => {
                  if (state.sig) sentSig = state.sig;
                  setRun((r) => (r.kind === "sending" ? { ...r, progress: r.progress.map((p, j) => (j === i ? { ...p, ...state } : p)) } : r));
                });
              });
              setRun({ kind: "done", prepared, sigs });
              // Bronze settle/earn, best-effort after landing: commit the
              // free reclaim, or claim Bronze from this fee-paying batch.
              // Failure here never undoes the reclaim.
              if (sigs[0]) {
                if (bronzeReservation) void commitBronzeFreeReclaim(address, bronzeReservation, sigs[0]);
                else if (!bronzeBadge && prepared.feeLamports > 0) void claimBronzeEarn(address, sigs[0], "reclaim");
              }
            } catch (e) {
              if (bronzeReservation) {
                if (bronzeSendOutcomeKnownNotLanded(e)) {
                  void releaseBronzeFreeReclaim(address, bronzeReservation);
                } else if (sentSig) {
                  // Unknown outcome with a known signature: persist
                  // pending-commit and settle-retry; never release, or a
                  // landed free reclaim could earn a second waiver.
                  void commitBronzeFreeReclaim(address, bronzeReservation, sentSig);
                }
                // Unknown outcome, no signature: keep the reservation
                // held until expiry rather than freeing the slot.
              }
              // The failing batch shows its error in the sheet; a missing chunk means nothing was sent yet.
              const friendly = chunkErrorText(e);
              if (friendly) {
                setError(friendly);
                setRun({ kind: "idle" });
              }
            }
          }}
          onFinished={() => {
            setRun({ kind: "idle" });
            void scan();
            cancelToHome();
          }}
        />
      ) : null}
    </div>
  );
}

function BurnRow({ item, on, onToggle, disabled, pill }: { item: BurnItem; on: boolean; onToggle: () => void; disabled: boolean; pill?: "BURN" | "CLOSE" }) {
  return (
    <li>
      <button type="button" role="checkbox" aria-checked={on} disabled={disabled} onClick={onToggle} className={`flex w-full items-center gap-3 text-left text-sm ${pill ? "py-3" : "py-2"}`}>
        <span className={`flex size-5 shrink-0 items-center justify-center rounded border ${on ? "border-[#e0b86a] bg-[#e0b86a] text-[#15130f]" : "border-line"}`}>
          {on ? <Check className="size-3.5" /> : null}
        </span>
        {pill ? (
          <span className={`inline-flex shrink-0 rounded-full ${medallionRing}`}>
            <TokenMark symbol={item.symbol} src={item.icon} />
          </span>
        ) : (
          <TokenMark small symbol={item.symbol} src={item.icon} />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">
            {item.symbol}
            {item.programId === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" ? <span className="ml-1.5 rounded bg-line px-1 py-0.5 text-[10px] text-muted">Token-2022</span> : null}
          </span>
          <span className="text-xs text-muted">
            {item.kind === "empty" ? "empty · rent only" : item.kind === "nft" ? "NFT · no floor price" : `${formatAmt(item.uiAmount, item.uiAmount >= 1000 ? 0 : 4)} ${item.valueUsd !== null ? `· ${formatUsd(item.valueUsd)}` : "· no price"}`}
          </span>
        </span>
        {pill ? (
          <span className="flex shrink-0 flex-col items-end gap-1">
            <span className={`rounded-full border px-2.5 py-1 font-mono text-[10px] font-bold tracking-[0.14em] ${pill === "BURN" ? "border-[#ff6b4a]/60 text-[#ff8a66]" : "border-line text-muted"}`}>{pill}</span>
            <span className="text-[11px] text-muted tabular-nums">{formatSol(item.lamports)} SOL</span>
          </span>
        ) : (
          <span className="text-xs text-muted tabular-nums">{formatSol(item.lamports)} SOL</span>
        )}
      </button>
    </li>
  );
}

function ConfirmSheet({
  run,
  feeBps,
  onClose,
  onSend,
  onFinished,
}: {
  run: Extract<Run, { kind: "confirm" | "sending" | "done" }>;
  feeBps: number;
  onClose: () => void;
  onSend: (p: PreparedIncineration) => void;
  onFinished: () => void;
}) {
  const p = run.prepared;
  const fired = useRef(false);
  const market = useMarket();
  const solPrice = market.tokens.SOL?.priceUsd ?? null;
  const all = p.batches.flatMap((b) => b.plan.items);
  const burns = all.filter((i) => i.amountRaw !== "0");
  const nfts = all.filter((i) => i.kind === "nft").length;
  const burning = burnSummary(all);
  const failedAt = run.kind === "sending" ? run.progress.findIndex((x) => x.error) : -1;
  if (run.kind === "done") {
    const back = p.simulatedNetLamports;
    return (
      <MainnetSuccessSheet
        amount={`${back < 0 ? "-" : "+"}${formatSol(Math.abs(back))} SOL`}
        usd={solPrice && solPrice > 0 ? `≈ ${formatUsd((Math.abs(back) / 1e9) * solPrice)}` : null}
        subline={`Reclaimed ${formatSol(p.reclaimLamports)} SOL · ${all.length} account${all.length === 1 ? "" : "s"} closed`}
        signatures={run.sigs}
        showChannel
        dragonFire
        onClose={onFinished}
      />
    );
  }
  return (
    <div className="absolute inset-0 z-40 flex flex-col justify-end bg-black/60" role="dialog" aria-modal="true" aria-label="Confirm incinerate">
      <div className="max-h-[92%] overflow-y-auto rounded-t-[28px] border-t border-[#e0b86a]/30 bg-bg px-5 pt-4 pb-8">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Confirm incinerate</h2>
          {run.kind !== "sending" || failedAt >= 0 ? (
            <button type="button" aria-label="Close" onClick={onClose} className="grid size-10 place-items-center text-muted">
              <X className="size-5" />
            </button>
          ) : null}
        </div>
        <div className="mt-2">
          <MainnetBanner detail={burns.length ? "Burned tokens can't be recovered" : "Closing accounts is final once sent"} />
        </div>

        <div className="mt-3 rounded-control bg-surface px-3 py-3 text-sm">
          <p className="text-xs text-muted">What gets burned and closed</p>
          <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
            {all.map((i) => (
              <li key={i.account} className="flex justify-between gap-3">
                <span className="truncate">{i.symbol}</span>
                <span className="shrink-0 text-muted tabular-nums">{i.amountRaw === "0" ? "close" : `burn ${formatAmt(i.uiAmount, i.uiAmount >= 1000 ? 0 : 6)} + close`}</span>
              </li>
            ))}
          </ul>
        </div>
        {p.excluded.length ? (
          <div className="mt-2 rounded-control border border-amber-400/40 px-3 py-2 text-xs text-amber-300">
            Left out (simulation said they can't close):
            {p.excluded.map((x) => (
              <p key={x.item.account}>
                • {x.item.symbol}: {x.reason}
              </p>
            ))}
          </div>
        ) : null}
        <dl className="mt-3 space-y-2 rounded-control bg-surface px-3 py-3 text-sm">
          <Row k="Accounts closed" v={`${all.length}${burns.length ? ` (${burns.length} with a burn)` : ""}`} />
          {burns.length ? <Row k="Token value burned" v={burning.valueUsd > 0 ? `≈ ${formatUsd(burning.valueUsd)}${burning.unpriced + burning.nfts ? ` + ${burning.unpriced + burning.nfts} unpriced` : ""}` : `${burning.unpriced + burning.nfts} unpriced`} /> : null}
          <Row k="Rent reclaimed" v={`${formatSol(p.reclaimLamports)} SOL`} />
          {feeBps > 0 ? <Row k={`SolPortal fee (${feeBps / 100}%)`} v={`${formatSol(p.feeLamports)} SOL`} /> : <Row k="SolPortal fee" v="None" />}
          <Row k="Network fees" v={`${formatSol(p.networkFeeLamports)} SOL`} />
          <Row k="SOL back (simulated)" v={`${p.simulatedNetLamports < 0 ? "-" : "+"}${formatSol(Math.abs(p.simulatedNetLamports))} SOL`} strong />
          <Row k="Transactions" v={String(p.batches.length)} />
          <Row k="Simulation" v={p.ok ? "Will succeed" : "Would fail"} tone={p.ok ? "text-emerald-300" : "text-danger"} />
        </dl>
        {nfts ? <p className="mt-2 text-xs font-semibold text-danger">Includes {nfts} NFT{nfts === 1 ? "" : "s"}. Burning removes {nfts === 1 ? "it" : "them"} from your wallet permanently.</p> : null}

        {run.kind === "confirm" ? (
          <div className="mt-3">
            <SwipeToConfirm
              label={`Swipe to burn and close ${all.length} accounts. Press Enter or Space to confirm.`}
              idleText="Swipe to incinerate"
              busyText="Burning…"
              disabled={!p.ok || fired.current}
              onConfirm={() => {
                fired.current = true;
                onSend(p);
              }}
            />
            <div className="mt-2">
              <GhostButton onClick={onClose} className="h-10 text-sm">
                Back
              </GhostButton>
            </div>
          </div>
        ) : null}

        {run.kind === "sending" ? (
          <ul className="mt-3 space-y-1.5 text-sm">
            {p.batches.map((b, i) => {
              const st = run.progress[i]!;
              return (
                <li key={i} className="flex items-center justify-between gap-2 rounded-control border border-line px-3 py-2">
                  <span className="flex items-center gap-2">
                    {st.done ? <Check className="size-4 text-[#e0b86a]" /> : st.error ? <X className="size-4 text-danger" /> : <RefreshCw className="size-4 animate-spin text-[#e0b86a]" />}
                    Transaction {i + 1} · {b.plan.items.length} account{b.plan.items.length === 1 ? "" : "s"}
                  </span>
                  {st.sig ? (
                    <OutLink href={`https://solscan.io/tx/${st.sig}`} copyText={st.sig} className="flex items-center gap-1 text-xs text-[#e0b86a]">
                      Solscan <ExternalLink className="size-3" />
                    </OutLink>
                  ) : null}
                </li>
              );
            })}
            {failedAt >= 0 && run.kind === "sending" ? <li className="text-xs text-danger">{run.progress[failedAt]!.error}. Later transactions were not sent.</li> : null}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

function Row({ k, v, tone, strong }: { k: string; v: string; tone?: string; strong?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="shrink-0 text-muted">{k}</dt>
      <dd className={`text-right tabular-nums ${strong ? "font-semibold" : ""} ${tone ?? ""}`}>{v}</dd>
    </div>
  );
}
