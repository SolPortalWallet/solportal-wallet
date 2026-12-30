// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, Copy, ExternalLink, RefreshCw } from "lucide-react";
import { DEFAULT_FEE_LAMPORTS, checkSend, formatSol, lamportsToInput, overCap, parseSolToLamports, percentSendLamports, remainingAfterSend } from "@/lib/vela/mainnet-core";
import { errText, prepareTransfer, signAndSend, solscanTx, type Prepared } from "@/lib/vela/mainnet";
import { runCritical } from "@/lib/vela/chunk-reload";
import { formatAmt, formatUsd, shortAddr } from "@/lib/vela/format";
import { GhostButton, PrimaryButton, TokenMark } from "@/components/vela/ui";
import { rateLine } from "@/lib/vela/swap-quote";
import { SwipeToConfirm } from "@/components/vela/mainnet-ui";
import { xchainQuoteStatusText } from "@/components/vela/mainnet-sol-to-gram-text";
import { OutLink } from "@/components/vela/out-link";
import {
  DEFAULT_XCHAIN_TARGET,
  XCHAIN_CHAINS,
  XCHAIN_MAX_SOL,
  XCHAIN_STEPS,
  XCHAIN_TARGETS,
  bigXchainDestination,
  destinationForTarget,
  formatXchainMinimumSol,
  isFinalState,
  isXchainTarget,
  parseXchainAmount,
  targetChain,
  targetSymbol,
  targetsOnChain,
  telegramXchainForwardDestination,
  xchainInitialDirection,
  validateXchainRecipient,
  type XchainChainId,
  type XchainDirection,
  type XchainDestination,
  type XchainQuote,
  type XchainState,
  type XchainStatus,
  type XchainSwap,
} from "@/lib/vela/xchain";
import { XchainError, createXchainSwap, fetchXchainQuoteRetrying, fetchXchainStatus, isOtherToSolLocalSwap, isTonToSolLocalSwap, quoteErrorText, patchLocalSwap, readLocalSwaps, saveLocalSwap, solDepositOutcome, type LocalSwap } from "@/lib/vela/xchain-client";
import { XchainChainGrid, XchainCoinChips, XchainCountdown as Countdown, XchainFlipMedallion, XchainOption2Header, XchainRow as Row } from "@/components/vela/xchain-panel-ui";
import { XCHAIN_CHAIN_ICON as CHAIN_ICON, XCHAIN_GOLD as GOLD, xchainEtaText as etaText, xchainExpired as expired, xchainCoinIcon, xchainOption2CardCls, xchainOption2CoinPillCls, xchainOption2PercentCls } from "@/components/vela/xchain-panel-format";
import { TELEGRAM_COIN_OPTIONS, forwardPanelIdAllowed, localSwapLabel, localSwapVisible, reverseBlockedReason, xchainDisplaySymbol, xchainStepLabel } from "@/components/vela/telegram-xchain-ui";
import { OtherToSolPanel } from "@/components/vela/mainnet-other-to-sol";
import { TonToSolPanel } from "@/components/vela/mainnet-ton-to-sol";
import { XCHAIN_OUT_TOLERANCE, checkXchainOrder } from "@/lib/vela/xchain-guard";
import { readPartnerRef } from "@/lib/vela/partner-ref";
import { QrSvg } from "@/components/vela/mainnet-receive";
import { checkExternalSender, checkExternalXchainOrder, externalDepositUsable, localSwapNeedsTracking, singleFlight, solanaPayDepositUrl } from "@/lib/vela/external-xchain-pay";
import { useMultichainAddresses } from "@/lib/vela/use-multichain";
import type { MultichainAddresses } from "@/lib/vela/mainnet";
import { PasteAddressButton } from "@/components/vela/address-actions";

/** The wallet's own address on a target's network, from its recovery phrase. */
function ownAddressFor(chain: XchainChainId, a: MultichainAddresses | null): string | null {
  if (!a) return null;
  const kind = XCHAIN_CHAINS[chain].addressKind;
  return kind === "ton" ? a.ton : kind === "btc" ? a.btc : a.evm;
}

/** Why the recipient didn't fill itself in, so the empty box isn't a dead end. */
function ownMissingNote(kind: "ok" | "no-phrase" | "locked" | null, network: string): string {
  if (kind === "no-phrase") return `This wallet was imported with a private key, so it has no ${network} address of its own. Paste your ${network} wallet address, or add companion addresses in Security.`;
  if (kind === "locked") return `Unlock with your SolPortal password to fill in this wallet's ${network} address, or paste your own.`;
  if (kind === null) return `Finding this wallet's ${network} address…`;
  return `Paste your ${network} wallet address.`;
}

function sameAddress(a: string, b: string): boolean {
  return a === b || (a.startsWith("0x") && a.toLowerCase() === b.toLowerCase());
}

const inputCls = "h-12 w-full overflow-hidden rounded-full border border-[#ffd21f]/60 bg-black px-4 text-[16px] text-ellipsis whitespace-nowrap outline-none focus:border-[#ffd21f]";

/** Coin logo for the receive pill: the curated target's bundled icon, else the letter mark. */
function destIcon(d: XchainDestination): string | null {
  return (isXchainTarget(d.id) ? XCHAIN_TARGETS[d.id].icon : null) ?? xchainCoinIcon(d.symbol);
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mt-3 block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      {children}
    </label>
  );
}

type Stage =
  | { kind: "form" }
  | { kind: "creating"; to: string }
  | { kind: "confirm"; swap: LocalSwap; order: XchainSwap; p: Prepared; lamports: number; quote: XchainQuote; approved: XchainQuote; remaining: number; minReceived: number }
  | { kind: "sending"; swap: LocalSwap; sig: string | null }
  | { kind: "track"; swap: LocalSwap };

/**
 * "Swap to other chains": SOL -> a coin on TON (GRAM by default, TON, USDT), Ethereum (ETH, USDC, USDT),
 * BNB Chain (BNB, USDT, USDC), Bitcoin (BTC) or Base (ETH) via Instaswap — or any other Instaswap token
 * the Market or token picker hands over (PEPE on Ethereum, say). When the wallet has a recovery
 * phrase the recipient starts as its own address on that network (still editable). The only transaction SolPortal signs is a plain SOL Send to the
 * one-time deposit address Instaswap returns, through the same prepare/sign path (and per-send cap)
 * as Send. Refunds go to this wallet's own SOL address.
 *
 * Telegram (tonOnly) is its own two-way panel instead: GRAM (prev. TON, internal ton.ton) or
 * USDT on TON, SOL -> coin through this form, coin -> SOL only for the native coin
 * (mainnet-ton-to-sol.tsx; USDT is a jetton, so reverse says so and calls nothing). No other
 * chain, whatever was handed over. The web panel is unchanged and never shows a reverse record.
 */
export function SolToGramPanel({
  address,
  balance,
  rentMin,
  initialTarget,
  initialDirection,
  tonOnly = false,
  onClose,
  onDone,
  onBusyChange,
  onAddCompanion,
}: {
  address: string;
  balance: number | null;
  rentMin: number;
  /** Coin to receive; set when opened from the Swap token picker or the Market. Defaults to GRAM on TON. */
  initialTarget?: XchainDestination;
  /** Direction to open in (GRAM coin screen Sell to SOL). Re-checked below: reverse only ever opens for Telegram native GRAM. */
  initialDirection?: XchainDirection | null;
  /** Telegram: two-way SOL ↔ GRAM, plus SOL → USDT on TON. No other chain, whatever was handed over. */
  tonOnly?: boolean;
  onClose: () => void;
  onDone: () => void;
  /** True while an order is being created or a send is signing/submitting: the sheet must not close. */
  onBusyChange?: (busy: boolean) => void;
  /** Reverse panel, imported key with no companion: leave for Security to add companion addresses. */
  onAddCompanion?: () => void;
}) {
  const [picked, setPicked] = useState<XchainDestination>(initialTarget ?? destinationForTarget(DEFAULT_XCHAIN_TARGET));
  // Derived from the pick, so a stale pick or hand-over can never reach a quote or an order:
  // Telegram canonicalises to ton.ton | ton.usdt, web to the big natives (a handed-over CAP
  // or stablecoin becomes its chain's native). Memoised because the quote and
  // minimum effects key on it — a fresh object every render would re-quote in a loop.
  const target = useMemo(() => (tonOnly ? telegramXchainForwardDestination(picked) : bigXchainDestination(picked)), [picked, tonOnly]);
  /** Telegram only; the web panel only ever runs forward. The opening direction reads the RAW pick, not the canonicalised target, so another chain's intent cannot become native GRAM reverse by canonicalisation. */
  const [direction, setDirection] = useState<XchainDirection>(() =>
    !tonOnly && initialDirection === "other_to_sol" && (picked.id === "eth.eth" || picked.id === "bsc.bnb" || picked.id === "btc.btc")
      ? "other_to_sol"
      : !tonOnly && initialDirection === "ton_to_sol" && (picked.id === "ton.gram" || picked.id === "ton.ton")
        ? "ton_to_sol"
        : xchainInitialDirection({ tonOnly, targetId: picked.id, requested: initialDirection }),
  );
  // GRAM reverse runs on web too (Joe 2026-12-30): same TonToSolPanel, same 75 GRAM signer cap.
  const reverse = direction === "ton_to_sol" && (target.id === "ton.gram" || target.id === "ton.ton");
  const otherReverse = !tonOnly && direction === "other_to_sol" && (target.id === "eth.eth" || target.id === "bsc.bnb" || target.id === "btc.btc");
  /** The reverse panel has an order or a send under way: flip and the dropdown stay hidden. */
  const [reverseLocked, setReverseLocked] = useState(false);
  const [reverseBusy, setReverseBusy] = useState(false);
  /** Latest mode, for the checks after an await (the closure still holds the mode the tap started in). */
  const tonOnlyRef = useRef(tonOnly);
  tonOnlyRef.current = tonOnly;
  const sym = tonOnly ? xchainDisplaySymbol(target.id, true) : target.symbol;
  const chain = target.chain;
  const net = XCHAIN_CHAINS[chain];
  const [amount, setAmount] = useState("");
  const [recipient, setRecipient] = useState("");
  /** Last address filled in automatically, so a chain change replaces it but never a pasted one. */
  const autoRef = useRef<string | null>(null);
  const multi = useMultichainAddresses(address);
  const own = ownAddressFor(chain, multi?.kind === "ok" ? multi.addresses : null);
  const [ack, setAck] = useState(false);
  /** Telegram forward only: pay the Instaswap deposit from another Solana wallet, no connection. */
  const [payExternal, setPayExternal] = useState(false);
  const [sender, setSender] = useState("");
  const [senderAck, setSenderAck] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);
  /** A creation call that got no answer may still have made an order: never auto-retry it. */
  const [creationUnknown, setCreationUnknown] = useState(false);
  const externalFlight = useRef(singleFlight<void>());
  const [quote, setQuote] = useState<XchainQuote | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  /** Last route minimum seen, so a too-small amount (whose own quote fails) still shows the minimum. */
  const [minSol, setMinSol] = useState<number | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [error, setError] = useState<string | null>(null);
  const [recent, setRecent] = useState<LocalSwap[]>([]);
  const sendingRef = useRef(false);
  useEffect(() => setRecent(readLocalSwaps()), [stage.kind]);
  useEffect(() => {
    onBusyChange?.(stage.kind === "creating" || stage.kind === "sending" || reverseBusy);
    return () => onBusyChange?.(false);
  }, [stage.kind, reverseBusy, onBusyChange]);
  // Opened again from the picker with another coin while already open. TON-only ignores the hand-over.
  useEffect(() => {
    if (initialTarget && !tonOnly) setPicked(initialTarget);
  }, [initialTarget, tonOnly]);
  // Turning TON-only on is a different route: the recipient acknowledgement doesn't carry over.
  useEffect(() => {
    if (tonOnly) setAck(false);
  }, [tonOnly]);
  // A stage built for another coin (mode flipped after mount) goes back to the form. Sending is left
  // alone: that SOL send is already under way, and its tracking stage is dropped here when it lands.
  useEffect(() => {
    if (!tonOnly) return;
    if (stage.kind === "confirm" && !forwardPanelIdAllowed(stage.swap.to, tonOnly)) setStage({ kind: "form" });
    else if (stage.kind === "track" && !localSwapVisible(stage.swap, tonOnly)) setStage({ kind: "form" });
    // Creating carries no swap yet, only the derived destination the order was started for.
    else if (stage.kind === "creating" && !forwardPanelIdAllowed(stage.to, tonOnly)) setStage({ kind: "form" });
  }, [tonOnly, stage]);
  // A different coin is a different route: its minimum doesn't carry over.
  useEffect(() => setMinSol(null), [target]);
  // Recipient starts as this wallet's own address on the target's network (when it has a recovery phrase).
  useEffect(() => {
    setRecipient((cur) => {
      if (cur.trim() && cur !== autoRef.current) return cur;
      autoRef.current = own;
      return own ?? "";
    });
  }, [own]);

  const amt = parseXchainAmount(amount);
  const lamports = amt ? parseSolToLamports(amt) : null;
  const recipientCheck = recipient.trim() ? validateXchainRecipient(target.chain, recipient) : null;
  const isOwn = Boolean(own && recipientCheck?.ok && sameAddress(recipientCheck.address, own));
  const external = tonOnly && payExternal && !reverse;
  const senderCheck = checkExternalSender(sender, address);
  const check = checkSend({ amountLamports: lamports, balanceLamports: balance, feeLamports: DEFAULT_FEE_LAMPORTS, recipientExists: null, rentMinLamports: rentMin });
  const overCapNow = lamports !== null && overCap(lamports);

  // Live quote, debounced; refreshed every 30 s while the form is open (Instaswap's per-minute budget is small).
  useEffect(() => {
    setQuote(null);
    setQuoteErr(null);
    if (!amt || reverse || otherReverse || stage.kind !== "form") return; // reverse quotes its own route, never this one
    const ctrl = new AbortController();
    let live = true;
    const run = () => {
      setQuoting(true);
      // A busy route is re-asked quietly (the box keeps saying "Getting a quote…"); real errors show at once.
      fetchXchainQuoteRetrying(amt, readPartnerRef()?.code ?? null, { signal: ctrl.signal, to: target.id, onRetry: () => live && setQuoteErr(null) }).then(
        (r) => {
          if (!live) return;
          setQuote(r.quote);
          setQuoteErr(null);
          if (r.quote.minAmountSol !== null) setMinSol(r.quote.minAmountSol);
        },
        (e: unknown) => {
          if (!live || ctrl.signal.aborted) return;
          // A too-small refusal may carry the route minimum even though no quote came back: remember it
          // for this route, so the minimum line shows the figure and later amounts are judged against it.
          if (e instanceof XchainError && e.minAmountSol !== null) setMinSol(e.minAmountSol);
          setQuoteErr(quoteErrorText(e));
        },
      ).finally(() => live && setQuoting(false));
    };
    const first = window.setTimeout(run, 500);
    const every = window.setInterval(run, 30_000);
    return () => {
      live = false;
      ctrl.abort();
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [amt, reverse, otherReverse, stage.kind, target]);

  const minNow = quote?.minAmountSol ?? minSol;
  const belowMin = Boolean(amt && minNow !== null && Number(amt) < minNow);
  const canReview = Boolean(
    amt && lamports !== null && recipientCheck?.ok && (ack || isOwn) && quote && !belowMin && stage.kind === "form" && forwardPanelIdAllowed(target.id, tonOnly) &&
      (external ? senderCheck.ok && senderAck && !creationUnknown && !overCapNow : check.ok),
  );
  // No quote for an amount already known to be under the minimum: the minimum line is the explanation,
  // so the call's own error (a refusal repeating it, or a dropped connection) is not shown as the cause.
  // The quote still refreshes on its interval, so a minimum that moves is picked up.
  const shownQuoteErr = belowMin && !quote ? null : quoteErr;
  const quoteStatus = xchainQuoteStatusText({ input: amount, amount: amt, quoteError: shownQuoteErr, hasQuote: Boolean(quote), belowMinimum: belowMin });

  function pickChain(c: XchainChainId) {
    if (tonOnly || c === chain) return;
    setPicked(destinationForTarget(targetsOnChain(c)[0]!.id));
    if (c === "ton") setDirection("sol_to_other");
    else if (direction === "ton_to_sol") setDirection("other_to_sol");
    setAck(false);
  }

  async function createExternal() {
    if (!amt || lamports === null || !recipientCheck?.ok || !senderCheck.ok || !senderAck || creationUnknown || !tonOnlyRef.current || !forwardPanelIdAllowed(target.id, true)) return;
    const approved = quote;
    if (!approved || approved.amountSol !== amt) return;
    const senderAddress = senderCheck.address;
    const recipientAddress = recipientCheck.address;
    const to = target.id;
    // Single flight: a double tap makes no second call.
    const started = externalFlight.current(async () => {
      setError(null);
      setStage({ kind: "creating", to });
      try {
        const r = await createXchainSwap({ amount: amt, recipientAddress, refundAddress: senderAddress, ref: readPartnerRef()?.code ?? null, to, expectedOut: approved.estimatedOut });
        const guard = checkExternalXchainOrder(
          { amountSol: amt, to, recipientAddress, senderAddress, estimatedOut: approved.estimatedOut, quote: approved },
          { swap: r.swap, to: r.to, recipientAddress: r.recipientAddress, refundAddress: r.refundAddress, quote: r.quote },
        );
        if (!guard.ok) throw new Error(guard.error);
        if (!tonOnlyRef.current || !forwardPanelIdAllowed(r.to, true)) throw new Error("That swap isn't available here. Nothing was sent.");
        const local: LocalSwap = {
          id: r.swap.id, ref: r.ref, amountSol: amt, tonAddress: recipientAddress,
          depositAddress: r.swap.depositAddress, depositAmount: r.swap.depositAmount,
          depositMemo: null, expiresAt: r.swap.expiresAt, estimatedOut: guard.expectedOut,
          createdAt: Date.now(), sig: null, state: "awaiting_deposit", to,
          external: true, refundAddress: senderAddress, minReceived: guard.minReceived, statusToken: r.statusToken,
        };
        // Saved and read back BEFORE any deposit address is shown, so closing Telegram cannot lose it.
        saveLocalSwap(local);
        if (!readLocalSwaps().some((x) => x.id === local.id && x.external === true))
          throw new Error("This device couldn't save the swap, so the deposit address isn't shown. Nothing was sent; the order expires on its own.");
        setStage({ kind: "track", swap: local });
      } catch (e) {
        if (e instanceof XchainError && e.status === 0) {
          setCreationUnknown(true);
          setError("The connection dropped while creating the swap. An order may exist, but no deposit address was shown and nothing was sent. Don't create another one in this session.");
        } else setError(e instanceof XchainError ? e.message : errText(e));
        setStage({ kind: "form" });
      }
    });
    if (started) await started;
  }

  async function review() {
    if (external) return createExternal();
    if (!amt || lamports === null || !recipientCheck?.ok || !forwardPanelIdAllowed(target.id, tonOnlyRef.current)) return;
    // The quote on screen right now is what the user approves; a quote for another amount is stale.
    const approved = quote;
    if (!approved || approved.amountSol !== amt) return;
    setError(null);
    setStage({ kind: "creating", to: target.id });
    try {
      const ref = readPartnerRef()?.code ?? null;
      const r = await createXchainSwap({ amount: amt, recipientAddress: recipientCheck.address, refundAddress: address, ref, to: target.id, expectedOut: approved.estimatedOut });
      // Min-received guard (audit M8), fail-closed, BEFORE anything is prepared or signed: the created order must
      // match the approved coin, recipient, SOL deposit and amount, and pay no worse than the approved quote allows.
      const guard = checkXchainOrder(
        { amountSol: amt, to: target.id, recipientAddress: recipientCheck.address, estimatedOut: approved.estimatedOut, quote: approved },
        { swap: r.swap, to: r.to, recipientAddress: r.recipientAddress, quote: r.quote },
      );
      if (!guard.ok) throw new Error(guard.error);
      // The mode may have turned TON-only while the order was being created: fail closed, sign nothing.
      if (!forwardPanelIdAllowed(target.id, tonOnlyRef.current) || !forwardPanelIdAllowed(r.to, tonOnlyRef.current)) throw new Error("That swap isn't available here. Nothing was sent.");
      const local: LocalSwap = {
        id: r.swap.id,
        ref: r.ref,
        amountSol: amt,
        tonAddress: recipientCheck.address,
        depositAddress: r.swap.depositAddress,
        depositAmount: r.swap.depositAmount,
        depositMemo: r.swap.depositMemo,
        expiresAt: r.swap.expiresAt,
        estimatedOut: guard.expectedOut,
        createdAt: Date.now(),
        sig: null,
        state: "awaiting_deposit",
        to: target.id,
        statusToken: r.statusToken,
      };
      saveLocalSwap(local);
      // Send exactly depositAmountExact. Re-run the Send checks on that amount (balance, rent, cap).
      const exact = parseSolToLamports(r.swap.depositAmount);
      if (exact === null) throw new Error("Swap provider returned an unreadable deposit amount. Nothing was sent.");
      const recheck = checkSend({ amountLamports: exact, balanceLamports: balance, feeLamports: DEFAULT_FEE_LAMPORTS, recipientExists: null, rentMinLamports: rentMin });
      if (!recheck.ok) throw new Error(recheck.reason);
      // Same path as Send: cap check, simulation, real fee. Throws over the per-send cap.
      const p = await prepareTransfer(address, r.swap.depositAddress, exact);
      if (!forwardPanelIdAllowed(local.to, tonOnlyRef.current)) throw new Error("That swap isn't available here. Nothing was sent.");
      setStage({ kind: "confirm", swap: local, order: r.swap, p, lamports: exact, quote: r.quote, approved, remaining: balance === null ? 0 : remainingAfterSend(balance, exact, p.feeLamports), minReceived: guard.minReceived });
    } catch (e) {
      setError(e instanceof XchainError ? e.message : errText(e));
      setStage({ kind: "form" });
    }
  }

  async function send(s: Extract<Stage, { kind: "confirm" }>) {
    if (sendingRef.current || s.swap.depositMemo || expired(s.swap.expiresAt) || !forwardPanelIdAllowed(target.id, tonOnlyRef.current) || !forwardPanelIdAllowed(s.swap.to, tonOnlyRef.current)) return;
    // Signing-time re-guard (audit B-M3): the whole order check again at `now`, so a review
    // screen left open into the expiry margin — or any field that no longer matches what was
    // approved — signs nothing instead of depositing into a dying order.
    const reguard = checkXchainOrder(
      { amountSol: s.swap.amountSol, to: s.swap.to ?? target.id, recipientAddress: s.swap.tonAddress, estimatedOut: s.approved.estimatedOut, quote: s.approved },
      { swap: s.order, to: s.swap.to, recipientAddress: s.swap.tonAddress, quote: s.quote },
    );
    if (!reguard.ok) {
      setError(reguard.error);
      setStage({ kind: "form" });
      return;
    }
    sendingRef.current = true;
    setError(null);
    setStage({ kind: "sending", swap: s.swap, sig: null });
    let sentSig: string | null = null;
    try {
      const sig = await runCritical(() =>
        signAndSend(s.p, (sg) => {
          // Persist the signature the moment the network takes the bytes, before polling: a
          // timeout or a closed app after this must still leave a tracked deposit (B-M5).
          sentSig = sg;
          patchLocalSwap(s.swap.id, { sig: sg, depositOutcome: "unknown" });
          setStage({ kind: "sending", swap: { ...s.swap, sig: sg, depositOutcome: "unknown" }, sig: sg });
        }),
      );
      const swap: LocalSwap = { ...s.swap, sig, depositOutcome: undefined };
      patchLocalSwap(swap.id, { sig, depositOutcome: undefined });
      setStage({ kind: "track", swap });
      onDone();
    } catch (e) {
      const outcome = solDepositOutcome(e);
      if (outcome === null) {
        // Provably pre-broadcast (locked, cap, plain-transfer check): a plain error is honest.
        setError(errText(e));
        setStage({ kind: "form" });
      } else {
        // Unknown may have landed; failed/expired are evidence it did not. Either way the
        // record is kept and tracked, with no resend for this order — never a bare error
        // back on the form inviting a second swap.
        const swap: LocalSwap = { ...s.swap, sig: sentSig, depositOutcome: outcome };
        patchLocalSwap(swap.id, { sig: sentSig, depositOutcome: outcome });
        setStage({ kind: "track", swap });
      }
      onDone();
    } finally {
      sendingRef.current = false;
    }
  }

  /** Opening a saved swap also points the panel its way, so Back lands on the same route. */
  function openSwap(s: LocalSwap) {
    if (!tonOnly && isTonToSolLocalSwap(s)) {
      setDirection("ton_to_sol");
      setPicked(destinationForTarget("ton.gram"));
    } else if (!tonOnly && isOtherToSolLocalSwap(s)) {
      setDirection("other_to_sol");
      setPicked(destinationForTarget(s.from));
    } else if (!tonOnly) setDirection("sol_to_other");
    if (tonOnly) {
      if (isTonToSolLocalSwap(s)) {
        setDirection("ton_to_sol");
        setPicked(destinationForTarget("ton.ton"));
      } else {
        setDirection("sol_to_other");
        const coin = TELEGRAM_COIN_OPTIONS.find((o) => o.id === s.to);
        if (coin) setPicked(destinationForTarget(coin.id));
      }
    }
    setStage({ kind: "track", swap: s });
  }

  const recentList = <RecentSwaps list={recent.filter((s) => localSwapVisible(s, tonOnly))} tonOnly={tonOnly} onOpen={openSwap} />;
  const trackReverse = stage.kind === "track" && isTonToSolLocalSwap(stage.swap);
  const trackOtherReverse = stage.kind === "track" && isOtherToSolLocalSwap(stage.swap);
  const blocked = reverse ? reverseBlockedReason(target.id) : null;
  const heading = !tonOnly
    ? reverse || trackReverse ? "GRAM → SOL" : otherReverse || trackOtherReverse ? `${sym} → SOL` : "Swap to other chains"
    : trackReverse || reverse
      ? `${trackReverse ? "GRAM" : sym} → SOL`
      : `SOL → ${stage.kind === "track" ? xchainDisplaySymbol(stage.swap.to, true) : sym}`;

  return (
    <div>
      {tonOnly ? (
        <div className="relative overflow-hidden rounded-[24px] border border-[#e0b86a]/40 px-4 py-3.5 shadow-[inset_0_1px_0_rgba(224,184,106,0.3)]">
          <img src="/more-art/sol-to-ton.webp" alt="" aria-hidden draggable={false} className="absolute inset-0 size-full object-cover opacity-40" />
          <div aria-hidden className="absolute inset-0 bg-[linear-gradient(90deg,rgba(10,8,5,0.97)_18%,rgba(10,8,5,0.72)_68%,rgba(10,8,5,0.35))]" />
          <div className="relative flex items-center gap-3">
            <img src="/solportal-mark.jpg" alt="" aria-hidden draggable={false} className="size-12 shrink-0 rounded-2xl border border-[#e0b86a]/70 object-cover" />
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[10px] font-bold tracking-[0.2em] text-[#e0b86a] uppercase">{trackReverse || reverse ? "TON → Solana" : "Solana → TON"}</p>
              <h3 className="text-2xl leading-tight font-bold">{heading}</h3>
            </div>
          </div>
        </div>
      ) : (
        <XchainOption2Header title={heading} route={reverse || trackReverse || otherReverse || trackOtherReverse ? `${net.name} > Solana` : `Solana > ${net.name}`} banner="Live quote — estimate not guaranteed" />
      )}

      {tonOnly && stage.kind === "form" && !reverseLocked ? (
        <div className="mt-3 flex items-center gap-2">
          <label className="min-w-0 flex-1">
            <span className="sr-only">Coin on the TON network</span>
            <select
              aria-label="Coin on the TON network"
              value={target.id}
              onChange={(e) => {
                const coin = TELEGRAM_COIN_OPTIONS.find((o) => o.id === e.target.value);
                if (!coin) return;
                setError(null);
                setPicked(destinationForTarget(coin.id));
              }}
              className="h-12 w-full rounded-2xl border border-[#e0b86a]/35 bg-[#171208] px-3 text-sm font-semibold outline-none focus:border-[#e0b86a]"
            >
              {TELEGRAM_COIN_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      {reverse && stage.kind === "form" ? (<>
          {!tonOnly ? <XchainChainGrid chain={chain} disabled={reverseLocked} onPick={pickChain} /> : null}
        {blocked ? (
          <div>
            <p className="mt-3 rounded-control border border-amber-300/40 bg-amber-300/5 px-3 py-2.5 text-xs text-amber-200" data-testid="ton-to-sol-blocked">
              {blocked}
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <GhostButton plain onClick={onClose}>Cancel</GhostButton>
              <PrimaryButton disabled>Review</PrimaryButton>
            </div>
            {recentList}
          </div>
        ) : (
          <TonToSolPanel
            address={address}
            tonAddress={own}
            walletKind={multi?.kind ?? null}
            recent={recentList}
            onClose={onClose}
            onDone={onDone}
            onTrack={(swap) => setStage({ kind: "track", swap })}
            onLocalChange={() => setRecent(readLocalSwaps())}
            onControlsLocked={setReverseLocked}
            onBusyChange={setReverseBusy}
            onFlip={() => { setError(null); setAck(false); setDirection("sol_to_other"); }}
          />
        )}</>
      ) : null}

      {otherReverse && stage.kind === "form" ? (
        <>
          <XchainChainGrid chain={chain} disabled={reverseLocked} onPick={pickChain} />
          <OtherToSolPanel address={address} target={target} ownRefund={own} walletKind={multi?.kind ?? null} recent={recentList} onClose={onClose}
            onTrack={(swap) => { setStage({ kind: "track", swap }); onDone(); }} onBusyChange={(b) => { setReverseBusy(b); setReverseLocked(b); }}
            onAddCompanion={onAddCompanion}
            onFlip={() => { setError(null); setAck(false); setDirection("sol_to_other"); }} />
        </>
      ) : null}
      {!reverse && !otherReverse && (stage.kind === "form" || stage.kind === "creating") ? (
        <>
          {tonOnly ? null : (
            <>
          <XchainChainGrid chain={chain} disabled={stage.kind === "creating"} onPick={pickChain} />
          <XchainCoinChips chain={chain} targetId={target.id} disabled={stage.kind === "creating"} onPick={(dest) => { setError(null); setPicked(dest); }} />
            </>
          )}
          {tonOnly ? (
            <div role="radiogroup" aria-label="How to pay the SOL" className="mt-3 grid grid-cols-2 gap-1.5">
              {([false, true] as const).map((ext) => (
                <button key={String(ext)} type="button" role="radio" aria-checked={payExternal === ext} disabled={stage.kind === "creating"}
                  onClick={() => { setError(null); setPayExternal(ext); }}
                  className={`flex min-h-14 items-center justify-center rounded-2xl px-3 text-center text-sm leading-tight font-semibold ${payExternal === ext ? "border border-[#e0b86a] bg-[linear-gradient(180deg,rgba(224,184,106,0.24),rgba(224,184,106,0.1))] text-[#e0b86a] shadow-[inset_0_1px_0_rgba(224,184,106,0.35)]" : "border border-white/10 bg-[#171410] text-fg"}`}>
                  {ext ? "Pay from another Solana wallet" : "Pay with SolPortal"}
                </button>
              ))}
            </div>
          ) : null}
          <p className="mt-2.5 text-xs leading-relaxed text-muted">
            {tonOnly ? (
              <>
                Up to {XCHAIN_MAX_SOL} SOL via Instaswap. {target.id === "ton.ton" ? "GRAM is TON's new name — same coin, same address. " : ""}
                {external ? "No connection: you send the exact SOL yourself." : "You only sign the SOL send."}
              </>
            ) : (
              <>
                Swap SOL for {target.native ? `native ${sym} on ${net.name}` : `${sym} on ${net.name}`}, delivered to {own ? "your own address there" : `your own ${net.name} wallet`}. {external ? `No wallet connection: you send the exact SOL yourself, up to ${XCHAIN_MAX_SOL} SOL per swap.` : `You only sign a SOL send, up to ${XCHAIN_MAX_SOL} SOL per swap.`} Powered by Instaswap.
              </>
            )}
          </p>

          <div className="relative mt-3">
            <div className={tonOnly ? "rounded-[24px] border border-[#e0b86a]/35 bg-[radial-gradient(circle_at_0%_0%,rgba(224,184,106,0.14),transparent_45%),linear-gradient(180deg,#211a10,#14110c)] p-4 shadow-[inset_0_1px_0_rgba(224,184,106,0.22)]" : xchainOption2CardCls}>
              <div className="flex items-center justify-between">
                <p className={tonOnly ? "text-xs font-semibold tracking-wide text-muted uppercase" : "text-xs font-bold tracking-[0.18em] text-[#ffd21f] uppercase"}>You pay</p>
                <div className="flex gap-1.5">
                  {external ? null : [25, 50, 75, 100].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      aria-label={`Use ${pct}% of balance`}
                      disabled={balance === null || stage.kind === "creating"}
                      className={tonOnly ? "h-7 rounded-full border border-accent/40 px-2 text-xs font-medium text-accent tabular-nums active:bg-accent/15 disabled:opacity-40" : xchainOption2PercentCls}
                      onClick={() => {
                        if (balance === null) return;
                        // Same rule as Send's chips: keeps fee + rent minimum on a partial share, never above the per-send cap.
                        setAmount(lamportsToInput(percentSendLamports(balance, DEFAULT_FEE_LAMPORTS, rentMin, pct)));
                      }}
                    >
                      {pct}%
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <span className={tonOnly ? "inline-flex h-11 shrink-0 items-center gap-2 rounded-full border border-line bg-surface-2 py-1 pr-3 pl-1" : xchainOption2CoinPillCls}>
                  <TokenMark key="SOL" small symbol="SOL" src={xchainCoinIcon("SOL")} />
                  <span className="text-base font-semibold">SOL</span>
                </span>
                <input
                  inputMode="decimal"
                  aria-label={`You pay amount (SOL, up to ${XCHAIN_MAX_SOL})`}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
                  placeholder="0"
                  className="w-full min-w-0 scroll-mb-36 bg-transparent text-right text-2xl font-semibold tabular-nums outline-none"
                />
              </div>
              <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted">
                <span className="truncate">{external ? "Paid from your other wallet" : `Balance ${balance === null ? "…" : formatSol(balance)} SOL`}</span>
                <span className="shrink-0 tabular-nums">{quote?.depositAmountUsd ? `≈ ${formatUsd(quote.depositAmountUsd)}` : ""}</span>
              </div>
            </div>
            <XchainFlipMedallion
              gold={tonOnly}
              disabled={stage.kind === "creating" || reverseLocked}
              onFlip={
                stage.kind !== "form"
                  ? undefined
                  : tonOnly
                    ? target.id === "ton.ton"
                      ? () => { setError(null); setAck(false); setDirection("ton_to_sol"); }
                      : undefined
                    : target.id === "ton.gram" || target.id === "ton.ton"
                      ? () => { setError(null); setAck(false); setDirection("ton_to_sol"); }
                      : target.id === "eth.eth" || target.id === "bsc.bnb" || target.id === "btc.btc"
                        ? () => { setError(null); setAck(false); setDirection("other_to_sol"); }
                        : undefined
              }
              label={`Flip direction: swap ${sym} for SOL instead`}
            />
            <div className="h-2" />
            <div className={tonOnly ? "rounded-[24px] border border-[#e0b86a]/35 bg-[radial-gradient(circle_at_100%_0%,rgba(224,184,106,0.14),transparent_45%),linear-gradient(180deg,#211a10,#14110c)] p-4 shadow-[inset_0_1px_0_rgba(224,184,106,0.22)]" : xchainOption2CardCls}>
              <p className={tonOnly ? "text-xs font-semibold tracking-wide text-muted uppercase" : "text-xs font-bold tracking-[0.18em] text-[#ffd21f] uppercase"}>You receive</p>
              <div className="mt-2 flex items-center gap-3">
                <span className={tonOnly ? "inline-flex h-11 max-w-[60%] shrink-0 items-center gap-2 rounded-full border border-line bg-surface-2 py-1 pr-3 pl-1" : `${xchainOption2CoinPillCls} max-w-[60%]`}>
                  <span className="relative shrink-0">
                    <TokenMark key={target.id} small symbol={sym} src={destIcon(target)} />
                    <img src={CHAIN_ICON[chain]} alt="" width={12} height={12} draggable={false} className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full border border-bg object-cover" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-base leading-tight font-semibold">{sym}</span>
                    <span className="block truncate text-[10px] leading-tight text-muted">on {net.name}</span>
                  </span>
                </span>
                <output
                  aria-label="You receive amount (estimated)"
                  className={`w-full min-w-0 truncate text-right text-2xl font-semibold tabular-nums ${quote ? "" : "text-muted"}`}
                >
                  {quote ? formatAmt(quote.estimatedOut) : amt && !quoteErr ? "…" : "0"}
                </output>
              </div>
              <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted">
                <span>Estimated, not guaranteed · live Instaswap quote</span>
                <span className="shrink-0 tabular-nums">{quote?.estimatedOutUsd != null ? `≈ ${formatUsd(quote.estimatedOutUsd)}` : ""}</span>
              </div>
            </div>
          </div>
          {amount && !external && !check.ok ? <p className={`mt-1.5 text-xs ${overCapNow ? "font-semibold text-danger" : "text-danger"}`}>{check.reason}</p> : null}

          {quoteStatus !== null ? (
            <div className="mt-3 flex items-center justify-between gap-3 px-1 text-xs">
              <span className="inline-flex min-w-0 items-center gap-2">
                <span className={`size-2 shrink-0 rounded-full ${quote && !shownQuoteErr ? "animate-pulse bg-emerald-400" : shownQuoteErr || belowMin ? "bg-danger" : "bg-muted"}`} />
                <span className={shownQuoteErr || (belowMin && !quote) ? "text-danger" : "text-muted"}>{quoteStatus}</span>
                {quote && Number(quote.amountSol) > 0 ? <span className="truncate text-fg">{rateLine("SOL", sym, quote.estimatedOut / Number(quote.amountSol))}</span> : null}
              </span>
              {amt && (quoting || (!quote && !quoteErr)) ? <RefreshCw className="size-3.5 shrink-0 animate-spin text-muted" aria-label="Refreshing quote" /> : null}
            </div>
          ) : null}
          {shownQuoteErr ? <p className="mt-1 px-1 text-xs text-danger">{shownQuoteErr}</p> : null}
          {belowMin && minNow !== null ? (
            <p className="mt-1 px-1 text-xs text-danger">
              Minimum for this route is about {formatXchainMinimumSol(minNow)} SOL{quote?.minAmountUsd != null ? ` (${formatUsd(quote.minAmountUsd)})` : ""}.
            </p>
          ) : null}
          {quote ? <QuoteRows quote={quote} sym={sym} /> : null}

          <Field label={`Your ${net.name} address`}>
            {tonOnly ? <span className="mb-2 flex justify-end"><PasteAddressButton onPaste={(v) => { setPasteError(null); setAck(false); setRecipient(v); }} onError={setPasteError} /></span> : null}
            {tonOnly ? (
              <textarea value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder={net.placeholder} autoCapitalize="none" autoCorrect="off" spellCheck={false} rows={2} className="w-full resize-none scroll-mb-36 rounded-2xl border border-[#e0b86a]/35 bg-black/45 px-3.5 py-3 font-mono text-xs leading-relaxed break-all outline-none focus:border-[#e0b86a]" />
            ) : (
              <input value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder={net.placeholder} autoCapitalize="none" autoCorrect="off" spellCheck={false} className={`${inputCls} font-mono text-[14px]`} />
            )}
          </Field>
          {pasteError ? <p className="mt-1.5 text-xs text-danger" role="alert">{pasteError}</p> : null}
          {recipientCheck && !recipientCheck.ok ? <p className="mt-1.5 text-xs text-danger">{recipientCheck.error}</p> : null}
          {isOwn ? <p className="mt-1.5 text-xs text-emerald-300">This wallet's own {net.name} address, from your recovery phrase.</p> : null}
          {!own && !recipient.trim() ? (
            <p data-testid="xchain-own-missing" className="mt-1.5 text-xs text-muted">
              {ownMissingNote(multi?.kind ?? null, net.name)}
            </p>
          ) : null}
          {own && !isOwn ? (
            <button
              type="button"
              onClick={() => {
                autoRef.current = own;
                setRecipient(own);
              }}
              className="mt-1.5 inline-flex min-h-11 items-center text-xs text-[#e0b86a]"
            >
              Use this wallet's {net.name} address
            </button>
          ) : null}

          <div className="mt-3 flex gap-2 rounded-control border border-amber-300/40 bg-amber-300/5 px-3 py-2.5 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              Only {net.name} network addresses work here. {chain === "ton" ? "Don't paste an exchange or game deposit address: they often need a memo, and coins sent without one can be lost." : chain === "btc" ? "Bitcoin is sent on the Bitcoin network only." : `${sym} arrives on ${net.name}, not on any other network that uses 0x addresses.`}
            </span>
          </div>
          {!isOwn ? (
            <label className="mt-2 flex items-start gap-2 text-xs">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 accent-[#e0b86a]" />
              <span>This is my own {net.name} wallet address, not an exchange or game deposit address.</span>
            </label>
          ) : null}

          {external ? (
            <>
              <Field label="Sending wallet address — refunds go here">
                <span className="mb-2 flex justify-end"><PasteAddressButton onPaste={(v) => { setPasteError(null); setSender(v); setSenderAck(false); }} onError={setPasteError} /></span>
                <textarea value={sender} onChange={(e) => { setSender(e.target.value); setSenderAck(false); }} placeholder="Public Solana address" autoCapitalize="none" autoCorrect="off" spellCheck={false} rows={2} className="w-full resize-none scroll-mb-36 rounded-2xl border border-[#e0b86a]/35 bg-black/45 px-3.5 py-3 font-mono text-xs leading-relaxed break-all outline-none focus:border-[#e0b86a]" />
              </Field>
              {sender.trim() && !senderCheck.ok ? <p className="mt-1.5 text-xs text-danger">{senderCheck.error}</p> : null}
              <p className="mt-1.5 text-xs text-muted">Public address only. Never paste a recovery phrase or private key. SolPortal does not connect to or control that wallet.</p>
              <label className="mt-2 flex items-start gap-2 text-xs">
                <input type="checkbox" checked={senderAck} onChange={(e) => setSenderAck(e.target.checked)} className="mt-0.5 accent-[#e0b86a]" />
                <span>This is my own self-custody Solana wallet, not an exchange, and I will send only from this address.</span>
              </label>
            </>
          ) : null}

          {error ? <p className="mt-2 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}

          {/* Telegram: Recent swaps sit above the sticky footer, never underneath it. The
              footer is opaque and flush with the sheet edges (-mx-5/-bottom-6 undo the
              sheet's px-5/pb-6), so no card or address can peek through or below it, and
              because it stays in flow every field scrolls fully above it. */}
          {tonOnly ? recentList : null}
          <div
            data-testid="sol-gram-actions"
            className={tonOnly ? "sticky -bottom-6 z-20 -mx-5 mt-4 grid grid-cols-2 gap-2 border-t border-[#e0b86a]/25 bg-[#0E0E10] px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-12px_24px_rgb(0_0_0/0.45)]" : "mt-4 grid grid-cols-2 gap-2"}
          >
            <GhostButton plain disabled={stage.kind === "creating"} onClick={onClose}>Cancel</GhostButton>
            <PrimaryButton disabled={!canReview} onClick={() => void review()}>
              {stage.kind === "creating" ? "Preparing…" : overCapNow ? "Over limit" : external ? "Get deposit address" : "Review"}
            </PrimaryButton>
          </div>

          {tonOnly ? null : recentList}
        </>
      ) : null}

      {stage.kind === "confirm" ? (
        <>
          <dl className="mt-3 space-y-2.5 rounded-control bg-[#18181B] px-3 py-3 text-sm">
            <Row k="You send (exact)" v={`${formatSol(stage.lamports)} SOL`} strong />
            <Row k="You get (est.)" v={`${formatAmt(stage.swap.estimatedOut ?? stage.quote.estimatedOut)} ${xchainDisplaySymbol(stage.swap.to, tonOnly)}`} strong gold />
            <Row k="Minimum order check" v={`${formatAmt(stage.minReceived)} ${xchainDisplaySymbol(stage.swap.to, tonOnly)}`} strong />
            <Row k={`To (${targetChain(stage.swap.to).name})`} v={shortAddr(stage.swap.tonAddress)} mono />
            <Row k="Deposit address" v={shortAddr(stage.swap.depositAddress)} mono />
            {stage.swap.depositMemo ? <Row k="Deposit memo" v={stage.swap.depositMemo} mono /> : null}
            {stage.swap.expiresAt ? <Row k="Address expires in" v={<Countdown iso={stage.swap.expiresAt} />} /> : null}
            <Row k="Swap fees" v={stage.quote.feeUsd === null ? "Included in estimate" : `≈ ${formatUsd(stage.quote.feeUsd)}`} />
            <Row k="Network fee" v={`${formatSol(stage.p.feeLamports)} SOL`} />
            <Row k="Left in this wallet" v={`${formatSol(stage.remaining)} SOL`} />
            <Row k="Refunds go to" v="This wallet" />
            <Row k="Simulation" v={stage.p.sim.ok ? "Will succeed" : "Would fail"} tone={stage.p.sim.ok ? "ok" : "bad"} />
          </dl>
          {!stage.p.sim.ok ? <p className="mt-2 text-xs text-danger">{stage.p.sim.error}</p> : null}
          {stage.swap.depositMemo ? (
            <p className="mt-2 rounded-control border border-danger px-3 py-2 text-xs text-danger">
              This route needs the memo above on the deposit, and SolPortal's beta send can't attach one, so sending is turned off for this swap. Nothing was sent; the order expires on its own.
            </p>
          ) : null}
          {expired(stage.swap.expiresAt) ? <p className="mt-2 text-xs text-danger">This deposit address has expired. Go back and start a new swap.</p> : null}
          <p className="mt-2 text-xs text-muted">
            SolPortal checked Instaswap's order against your quote and won't send if its estimate is under the check above (the quote less {XCHAIN_OUT_TOLERANCE * 100}%). That is an estimate check, not a guaranteed minimum: Instaswap holds your SOL while the swap runs and the {xchainDisplaySymbol(stage.swap.to, tonOnly)} delivered can come in under it as the market moves. The SOL send is final once made; if the swap fails, Instaswap refunds SOL to this wallet.
          </p>
          <div className="mt-3">
            <SwipeToConfirm
              label={`Swipe to send ${formatSol(stage.lamports)} SOL for ${xchainDisplaySymbol(stage.swap.to, tonOnly)}. Press Enter or Space to send.`}
              idleText="Swipe to swap"
              busyText="Sending…"
              disabled={!stage.p.sim.ok || overCap(stage.lamports) || Boolean(stage.swap.depositMemo) || expired(stage.swap.expiresAt) || !forwardPanelIdAllowed(stage.swap.to, tonOnly)}
              onConfirm={() => void send(stage)}
            />
          </div>
          <div className="mt-2">
            <GhostButton onClick={() => setStage({ kind: "form" })} className="h-10 text-sm">
              Back
            </GhostButton>
          </div>
        </>
      ) : null}

      {stage.kind === "sending" ? (
        <div className="mt-3 text-sm">
          <p className="flex items-center gap-2">
            <RefreshCw className="size-4 animate-spin text-[#e0b86a]" aria-hidden /> {stage.sig ? "Sent. Waiting for confirmation…" : "Signing and sending…"}
          </p>
          {stage.sig ? (
            <OutLink href={solscanTx(stage.sig)} copyText={stage.sig} className="mt-2 inline-flex items-center gap-1 text-xs text-[#e0b86a]">
              View on Solscan <ExternalLink className="size-3" aria-hidden />
            </OutLink>
          ) : null}
        </div>
      ) : null}

      {stage.kind === "track" ? <Tracker swap={stage.swap} tonOnly={tonOnly} onBack={() => setStage({ kind: "form" })} /> : null}
    </div>
  );
}

/** Details card under the live-quote row, styled like the Solana Swap screen's route card. */
function QuoteRows({ quote, sym }: { quote: XchainQuote; sym: string }) {
  const feePct = quote.feeUsd !== null && quote.depositAmountUsd ? (quote.feeUsd / quote.depositAmountUsd) * 100 : null;
  const rate = Number(quote.amountSol) > 0 ? quote.estimatedOut / Number(quote.amountSol) : null;
  return (
    <dl className="mt-3 space-y-2 rounded-card border border-line bg-surface p-4 text-sm">
      <Row k="Route" v="Instaswap" />
      {rate !== null ? <Row k="Rate" v={rateLine("SOL", sym, rate)} /> : null}
      <Row k="You get (est.)" v={`${formatAmt(quote.estimatedOut)} ${sym}`} strong gold />
      <Row k="Fees" v={quote.feeUsd === null ? "Included" : `≈ ${formatUsd(quote.feeUsd)}${feePct !== null ? ` (${feePct.toFixed(2)}%)` : ""}`} />
      <Row k="Arrives in" v={etaText(quote.etaSeconds)} />
      {quote.minAmountSol !== null ? <Row k="Minimum" v={`${formatXchainMinimumSol(quote.minAmountSol)} SOL`} /> : null}
    </dl>
  );
}

function RecentSwaps({ list, tonOnly = false, onOpen }: { list: LocalSwap[]; tonOnly?: boolean; onOpen: (s: LocalSwap) => void }) {
  if (!list.length) return null;
  return (
    <div className="mt-4">
      <p className="text-xs font-medium text-muted">{tonOnly ? "Recent SOL and GRAM swaps on this device" : "Recent swaps to other chains on this device"}</p>
      <ul className="mt-2 divide-y divide-white/10 overflow-hidden rounded-control bg-[#18181B]">
        {list.slice(0, 5).map((s) => {
          const rev = isTonToSolLocalSwap(s);
          const revOther = isOtherToSolLocalSwap(s);
          const paySym = rev ? "GRAM" : revOther ? targetSymbol(s.from) : "SOL";
          const outSym = rev || revOther ? "SOL" : xchainDisplaySymbol(s.to, tonOnly);
          return (
            <li key={s.id}>
              <button type="button" onClick={() => onOpen(s)} className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm">
                <span className="tabular-nums">{localSwapLabel(s, tonOnly)}</span>
                <span className="shrink-0 text-xs text-muted">
                  {s.depositOutcome === "unknown" ? "Deposit unconfirmed" : s.sig || s.external ? stateText(s.state, paySym, outSym) : "Not sent"}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function stateText(s: XchainState, paySym: string, outSym: string): string {
  if ((XCHAIN_STEPS as readonly string[]).includes(s)) return xchainStepLabel(s as (typeof XCHAIN_STEPS)[number], paySym, outSym);
  if (s === "failed") return "Failed";
  if (s === "refund") return "Refunded";
  if (s === "expired") return "Expired";
  return "Checking…";
}

/** Polls /api/xchain/status every 30 s (backing off to 2 min on errors) until a final state: the fallback for the server webhook. */
function Tracker({ swap, tonOnly = false, onBack }: { swap: LocalSwap; tonOnly?: boolean; onBack: () => void }) {
  const [status, setStatus] = useState<XchainStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const rev = isTonToSolLocalSwap(swap);
  const revOther = isOtherToSolLocalSwap(swap);
  // An unconfirmed TON deposit may have landed, so it is polled like a funded swap.
  const tracking = localSwapNeedsTracking(swap);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (swap.external !== true) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [swap.external]);

  useEffect(() => {
    let live = true;
    let delay = 30_000;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const r = await fetchXchainStatus(swap.id, swap.statusToken);
        if (!live) return;
        setStatus(r.status);
        setErr(null);
        patchLocalSwap(swap.id, { state: r.status.state });
        // Final, or never funded from this device: one look is enough.
        if (isFinalState(r.status.state) || !tracking) return;
        delay = 30_000;
      } catch (e) {
        if (!live) return;
        setErr(e instanceof Error ? e.message : "Status unavailable");
        delay = Math.min(120_000, delay * 2);
      }
      timer = window.setTimeout(() => void tick(), delay);
    };
    void tick();
    return () => {
      live = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [swap.id, tracking]);

  const state = status?.state ?? swap.state;
  const idx = (XCHAIN_STEPS as readonly string[]).indexOf(state);
  const bad = state === "failed" || state === "refund" || state === "expired";
  const paySym = rev ? "GRAM" : revOther ? targetSymbol(swap.from) : "SOL";
  const sym = rev || revOther ? "SOL" : xchainDisplaySymbol(swap.to, tonOnly);
  const refundTo = rev ? "your TON address" : revOther ? `your ${paySym} refund address` : "your SOL wallet";
  const unknownDeposit = swap.depositOutcome === "unknown";
  const badText = unknownDeposit && !status?.depositSeen && state !== "refund"
    ? `Instaswap says this swap ${state === "expired" ? "expired" : "failed"} without seeing a deposit, and your ${paySym} send was never confirmed here. Check your ${rev ? "TON" : "Solana"} activity before starting a new swap.`
    : state === "refund"
      ? `This swap was refunded to ${refundTo}.`
      : state === "expired"
        ? status?.depositSeen
          ? `The deposit arrived after the address expired. Instaswap refunds it to ${refundTo}.`
          : `This swap expired before any ${paySym} arrived. Nothing was taken.`
        : status?.depositSeen
          ? `This swap failed after your ${paySym} arrived. Instaswap refunds it to ${refundTo}.`
          : `This swap failed before any ${paySym} arrived. Nothing was taken.`;

  return (
    <div className="mt-3">
      <p className="text-sm">
        <span className="tabular-nums">{rev ? `${swap.amountTon} GRAM` : revOther ? `${swap.amountDeposit} ${paySym}` : `${swap.amountSol} SOL`}</span> → <span style={{ color: GOLD }}>
          {formatAmt(status?.actualOut ?? status?.expectedOut ?? swap.estimatedOut ?? 0)} {sym}
        </span>
        <span className="block font-mono text-[11px] text-muted">to {shortAddr(rev || revOther ? swap.recipientAddress : swap.tonAddress)} · id {swap.id}</span>
      </p>
      {unknownDeposit && !bad && !status?.depositSeen ? (
        <p className="mt-2 rounded-control border border-amber-300/40 bg-amber-300/5 px-3 py-2.5 text-xs text-amber-200" data-testid={rev ? "ton-to-sol-unknown" : "sol-deposit-unknown"}>
          Couldn't confirm your {paySym} send. It may have gone through, so don't send again — this screen keeps checking with Instaswap. Check your {rev ? "TON" : "Solana"} activity too.
        </p>
      ) : null}
      {!unknownDeposit && swap.external !== true && (swap.depositOutcome === "failed" || swap.depositOutcome === "expired" || !swap.sig) ? (
        <p className="mt-2 text-xs text-amber-300">
          {swap.depositOutcome === "failed"
            ? `The transfer didn't land, so no ${paySym} was deposited for this swap. It will expire on its own.`
            : swap.depositOutcome === "expired"
              ? `The signed ${rev ? "message" : "transaction"} expired without landing, so no ${paySym} was deposited for this swap. It will expire on its own.`
              : `No ${paySym} was sent from this device for this swap. It will expire on its own.`}
        </p>
      ) : null}
      {state === "awaiting_deposit" && swap.expiresAt ? (
        <p className="mt-2 text-xs text-muted">
          Deposit address expires in <Countdown iso={swap.expiresAt} />
        </p>
      ) : null}
      {swap.external === true && (tonOnly || revOther) ? <ExternalDeposit swap={swap} state={state} depositSeen={Boolean(status?.depositSeen)} now={now} sym={sym} paySym={paySym} /> : null}
      <ol className="mt-3 space-y-2">
        {XCHAIN_STEPS.map((s, i) => {
          const done = idx >= i || state === "complete";
          const current = idx === i && !done;
          return (
            <li key={s} className={`flex items-center gap-2 text-sm ${done ? "" : "text-muted"}`}>
              <span className={`grid size-5 place-items-center rounded-full border ${done ? "border-[#e0b86a] bg-[#e0b86a]/15" : "border-line"}`}>
                {done ? <Check className="size-3 text-[#e0b86a]" aria-hidden /> : current ? <RefreshCw className="size-3 animate-spin" aria-hidden /> : null}
              </span>
              {xchainStepLabel(s, paySym, sym)}
            </li>
          );
        })}
      </ol>
      {bad ? <p className="mt-3 rounded-control border border-danger px-3 py-2 text-xs text-danger">{badText}</p> : null}
      {err ? <p className="mt-2 text-xs text-danger">{err}</p> : null}
      <div className="mt-3 flex flex-wrap gap-3 text-xs">
        {swap.sig ? (
          <OutLink
            href={rev ? `https://tonviewer.com/transaction/${swap.sig}` : solscanTx(swap.sig)}
            copyText={swap.sig}
            copyLabel={<>Copy {paySym} send ID <Copy className="size-3" aria-hidden /></>}
            className="inline-flex items-center gap-1 text-[#e0b86a]"
          >
            Your {paySym} send <ExternalLink className="size-3" aria-hidden />
          </OutLink>
        ) : null}
        {status?.payoutTxUrl ? (
          <OutLink href={status.payoutTxUrl} className="inline-flex items-center gap-1 text-[#e0b86a]">
            {sym} payout <ExternalLink className="size-3" aria-hidden />
          </OutLink>
        ) : null}
      </div>
      <div className="mt-3">
        <GhostButton onClick={onBack} className="h-10 text-sm">
          Back
        </GhostButton>
      </div>
    </div>
  );
}

/** One-time deposit instructions. QR and copy actions exist only while the order is usable. */
function ExternalDeposit({ swap, state, depositSeen, now, sym, paySym = "SOL" }: { swap: LocalSwap; state: XchainState; depositSeen: boolean; now: number; sym: string; paySym?: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  const usable = externalDepositUsable(swap, state, depositSeen, now);
  const qr = usable ? (paySym === "SOL" ? solanaPayDepositUrl(swap.depositAddress, swap.depositAmount, sym) : swap.depositAddress) : null;
  if (depositSeen || (state !== "awaiting_deposit" && state !== "expired")) return null;
  if (!usable || !qr)
    return (
      <p className="mt-3 rounded-control border border-danger px-3 py-2.5 text-xs text-danger" data-testid="external-deposit-expired">
        Do not send to this order. Its deposit address has expired or can't be checked. Go back and get a new quote.
      </p>
    );
  const copy = (label: string, value: string) => {
    navigator.clipboard?.writeText(value).then(() => setCopied(label), () => setCopied(null));
  };
  return (
    <div className="mt-3 rounded-card border border-line bg-surface p-4" data-testid="external-deposit">
      <p className="text-sm font-semibold">Send exactly {swap.depositAmount} {paySym}</p>
      <p className="mt-1 text-xs text-muted">
        Send only {paySym} on {paySym === "SOL" ? "Solana" : targetChain(swap.from).name}, only once, before expiry. The network fee is extra. You get about {formatAmt(swap.estimatedOut ?? 0)} {sym} — estimated, not guaranteed.
      </p>
      <div className="mt-3 flex justify-center"><QrSvg value={qr} /></div>
      <p className="mt-3 text-xs text-muted">Exact amount</p>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 font-mono text-sm tabular-nums">{swap.depositAmount} {paySym}</span>
        <button type="button" onClick={() => copy("amount", swap.depositAmount)} className="inline-flex min-h-11 shrink-0 items-center gap-1 text-xs text-[#e0b86a]"><Copy className="size-3.5" aria-hidden /> {copied === "amount" ? "Copied" : "Copy amount"}</button>
      </div>
      <p className="mt-2 text-xs text-muted">One-time deposit address</p>
      <p className="font-mono text-xs break-all">{swap.depositAddress}</p>
      <button type="button" onClick={() => copy("address", swap.depositAddress)} className="inline-flex min-h-11 items-center gap-1 text-xs text-[#e0b86a]"><Copy className="size-3.5" aria-hidden /> {copied === "address" ? "Copied" : "Copy address"}</button>
      <dl className="mt-2 space-y-2 text-sm">
        {swap.expiresAt ? <Row k="Address expires in" v={<Countdown iso={swap.expiresAt} />} /> : null}
        <Row k="Delivers to" v={shortAddr(isOtherToSolLocalSwap(swap) ? swap.recipientAddress : swap.tonAddress)} mono />
      </dl>
      <p className="mt-2 text-xs text-muted">Refunds go to</p>
      <p className="font-mono text-xs break-all">{swap.refundAddress}</p>
      <p className="mt-2 text-xs text-amber-300">Wrong amount, wrong coin, an exchange send, a second send or a late send can be lost or need provider support. This screen keeps checking while you switch wallets.</p>
    </div>
  );
}
