// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Buffer } from "buffer";
import { ShieldAlert, X } from "lucide-react";
import { VersionedTransaction } from "@solana/web3.js";
import { assertSitePriority, MAINNET_DAPP_CAP_SOL, OVER_CAP_MESSAGE } from "../../../extension/src/shared/networks.ts";
import { approvalExpired, APPROVAL_EXPIRED_MESSAGE, APPROVAL_TTL_MS, assertFreshVerdict, BridgeClaims, capVerdict, ERR_EXPIRED } from "@/lib/vela/bridge-approval";
import type { TxSummary } from "../../../extension/src/shared/summary.ts";
import { approvalAddresses } from "../../../extension/src/shared/approval-addresses.ts";
import { assertMessageBinding, checkMessageToSign, walletSignature } from "../../../extension/src/shared/tx-risk.ts";
import { pricesFetcher, valueSummaries, type TokenOutflow } from "../../../extension/src/shared/token-value.ts";
import { assessDomain, checkDomainRisk, domainAllowsApproval, domainBlocksOnMainnet, localBlocklistRisk, recheckDomainBeforeSigning, type DomainRisk } from "../../../extension/src/shared/domain-risk.ts";
// The phishing blocklist is downloaded whole (same for everyone) over the shipped snapshot
// and checked here, so the server never sees which dApp the user opened and an outage can
// never shrink the check to local rules alone (browser-gate.ts).
import { bridgeAllowedForUrl, bridgeMessageFromFrame, webBlocklist } from "@/lib/vela/browser-gate";
import {
  advertisedChains,
  checkBridgeChain,
  ERR_BUSY,
  ERR_UNAUTHORIZED,
  okMessage,
  originOf,
  parseBridgeRequest,
  rejectMessage,
  type BridgeRequest,
  type HostMessage,
} from "@/lib/vela/bridge";
import { base58Encode } from "@/lib/vela/crypto";
import { formatSol } from "@/lib/vela/mainnet-core";
import { chunkErrorText, importFresh, runCritical } from "@/lib/vela/chunk-reload";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import type { WalletNetworkState } from "@/lib/vela/network";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";
import { MainnetBanner, MainnetUnlock, SwipeToConfirm } from "@/components/vela/mainnet-ui";

const sol = (v: number) => formatSol(Math.round(v * 1e9));

type Pending = { req: BridgeRequest; origin: string; reply: (m: HostMessage) => void; createdAt: number };

// Audit M1: one claim per request id across the page (a double tap can never sign twice).
const claims = new BridgeClaims();

/**
 * Host side of the in-app browser bridge for the Mainnet Wallet. Listens only to the iframe it
 * was given, only from that frame's origin; answers with results, never with key material.
 * The browser only mounts this for a page the gate allowed a bridge for, and eligibility is
 * re-checked here anyway: plain http, a local or raw-IP host, and a local-rules danger site
 * get no announcement, no listener and no approval sheet.
 */
export function MainnetBridgeHost({ iframeRef, url, net, loadTick }: { iframeRef: RefObject<HTMLIFrameElement | null>; url: string; net: WalletNetworkState; loadTick: number }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const connected = useRef(new Set<string>());
  const netRef = useRef(net);
  netRef.current = net;
  const eligible = bridgeAllowedForUrl(url);
  const frameOrigin = eligible ? originOf(url) : null;

  const setP = useCallback((p: Pending | null) => {
    pendingRef.current = p;
    setPending(p);
  }, []);

  // Tell the page which chains/accounts are available (on load and whenever the network changes).
  const announce = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !frameOrigin) return;
    const n = netRef.current;
    const accounts = n.network === "mainnet" && n.mainnetAddress && connected.current.has(frameOrigin) ? [n.mainnetAddress] : [];
    win.postMessage({ source: "vela-host", type: "wallet", name: "SolPortal", chains: advertisedChains(n.network), accounts } satisfies HostMessage, frameOrigin);
  }, [iframeRef, frameOrigin]);
  useEffect(() => {
    announce();
  }, [announce, loadTick, net.network, net.unlocked]);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const win = iframeRef.current?.contentWindow;
      // Exact iframe, exact opening origin: a redirect to another site keeps no wallet.
      if (!win || !bridgeMessageFromFrame({ frameOrigin, eventOrigin: event.origin, sourceIsFrame: event.source === win })) return;
      const req = parseBridgeRequest(event.data);
      if (!req) return;
      const origin = event.origin;
      const reply = (m: HostMessage) => win.postMessage(m, origin);
      const chainErr = checkBridgeChain(req.payload?.chain, netRef.current.network);
      if (chainErr) return reply(rejectMessage(req.id, chainErr));
      if (req.method === "standard:disconnect") {
        connected.current.delete(origin);
        reply(okMessage(req.id, null));
        return announce();
      }
      if (req.method !== "standard:connect" && !connected.current.has(origin)) return reply(rejectMessage(req.id, ERR_UNAUTHORIZED));
      if (req.method === "standard:connect" && connected.current.has(origin) && netRef.current.mainnetAddress) {
        return reply(okMessage(req.id, { accounts: [{ address: netRef.current.mainnetAddress, chains: advertisedChains("mainnet") }] }));
      }
      if (pendingRef.current) return reply(rejectMessage(req.id, ERR_BUSY));
      claims.release(req.id);
      setP({ req, origin, reply, createdAt: Date.now() });
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [iframeRef, frameOrigin, announce, setP]);

  // Closing the browser with a request open answers it as a rejection.
  useEffect(() => () => pendingRef.current?.reply(rejectMessage(pendingRef.current.req.id)), []);

  if (!pending) return null;
  return (
    <ApprovalSheet
      key={pending.req.id}
      pending={pending}
      net={net}
      onDone={(m, connectedNow) => {
        if (connectedNow) connected.current.add(pending.origin);
        pending.reply(m);
        setP(null);
        if (connectedNow) announce();
      }}
    />
  );
}

type Analysis = { loading: true } | { loading: false; summaries: TxSummary[]; tokens: TokenOutflow[]; error: string | null };

function txList(req: BridgeRequest): string[] {
  if (req.method === "solana:signAndSendTransaction") return [req.payload!.transaction!];
  if (req.method === "solana:signTransaction" || req.method === "solana:signAllTransactions") return req.payload!.transactions!;
  return [];
}

function ApprovalSheet({ pending, net, onDone }: { pending: Pending; net: WalletNetworkState; onDone: (m: HostMessage, connectedNow?: boolean) => void }) {
  const { req, origin } = pending;
  const host = origin.replace(/^https?:\/\//, "");
  const txs = txList(req);
  const isTx = txs.length > 0;
  const [analysis, setAnalysis] = useState<Analysis>(isTx ? { loading: true } : { loading: false, summaries: [], tokens: [], error: null });
  // H5: phishing/lookalike check of the requesting site (local rules at once, the blocklist when it answers).
  const [domain, setDomain] = useState<DomainRisk>(() => assessDomain(origin));
  const [domainChecked, setDomainChecked] = useState(false);
  useEffect(() => {
    let live = true;
    // Audit M4: "checked" only once the check really answered (a thrown failure leaves
    // approval disabled; no usable list answers blocklistUnavailable, which blocks too).
    void checkDomainRisk(origin, localBlocklistRisk(webBlocklist)).then(
      (r) => {
        if (!live) return;
        setDomain(r);
        setDomainChecked(true);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [origin]);
  const domainBlocked = domainBlocksOnMainnet(domain);
  // Audit M4: nothing can be approved until the full check (blocklist included) has answered.
  const domainOk = domainAllowsApproval(domainChecked, domain);
  const [ack, setAck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Re-mounts the swipe after a failed attempt (it fires once per mount). */
  const [attempt, setAttempt] = useState(0);
  const owner = net.mainnetAddress;

  useEffect(() => {
    if (!isTx || !owner) return;
    let live = true;
    void (async () => {
      try {
        const [{ summarizeTx }, m, { PublicKey }] = await importFresh(() => Promise.all([import("../../../extension/src/shared/summary.ts"), import("@/lib/vela/mainnet"), import("@solana/web3.js")]));
        const summaries: TxSummary[] = [];
        for (const t of txs) summaries.push(await summarizeTx(m.mainnetConnection(), Buffer.from(t, "base64"), new PublicKey(owner), "mainnet", { exactBlockhash: req.method !== "solana:signAndSendTransaction" }));
        const tokens = await valueSummaries(summaries, pricesFetcher(""));
        if (live) setAnalysis({ loading: false, summaries, tokens, error: null });
      } catch (e) {
        if (live) setAnalysis({ loading: false, summaries: [], tokens: [], error: chunkErrorText(e) ?? (e instanceof Error ? e.message : "Couldn't read this transaction.") });
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req.id, owner]);

  const summaries = !analysis.loading ? analysis.summaries : [];
  const tokenValues = !analysis.loading ? analysis.tokens : [];
  // H1: SOL + fee + token value against the cap; SetAuthority/Approve/foreign close/nonce, stake
  // hand-overs, priority fees over the site cap etc. block.
  // Audit H1-H3: the fee and priority cap, the watch-list check and stake outflows (bridge-approval.ts).
  const verdict = capVerdict(summaries, tokenValues, { signOnly: req.method !== "solana:signAndSendTransaction" });
  const { outSol, overCap, blockedReason, needsAck, simFailed, notSigner, unknownPrograms } = verdict;
  // Audit M1: the request expires 60 s after it arrived; the site is told and nothing can be signed.
  const [expired, setExpired] = useState(() => approvalExpired(pending.createdAt));
  useEffect(() => {
    const left = Math.max(0, pending.createdAt + APPROVAL_TTL_MS - Date.now());
    const t = setTimeout(() => setExpired(true), left + 50);
    return () => clearTimeout(t);
  }, [pending.createdAt]);
  useEffect(() => {
    if (expired && !busy && claims.tryClaim(req.id)) onDone(rejectMessage(req.id, ERR_EXPIRED));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expired]);
  const analysisError = !analysis.loading ? analysis.error : null;
  const txReady = isTx && !analysis.loading && !analysisError && !overCap && !blockedReason && !notSigner && domainOk && !expired && (!needsAck || ack);
  // C1: a "message" that parses as a transaction is refused; non-UTF8 gets a warning.
  const msgCheck = req.method === "solana:signMessage" ? checkMessageToSign(new Uint8Array(Buffer.from(req.payload!.message!, "base64")), { origin, address: owner ?? undefined, network: "mainnet" }) : null;

  async function approve() {
    if (busy) return;
    if (approvalExpired(pending.createdAt)) {
      setExpired(true);
      setError(APPROVAL_EXPIRED_MESSAGE);
      return;
    }
    // Audit M1: claimed exactly once; a second tap or a racing approval gets nothing.
    if (!claims.tryClaim(req.id)) return;
    setBusy(true);
    setError(null);
    // Signing/sending: a stale-deploy failure in here shows the reload banner instead of reloading.
    await runCritical(approveInner);
  }

  async function approveInner() {
    try {
      const m = await loadMainnet();
      const kp = m.getSession();
      if (!kp || kp.publicKey.toBase58() !== owner) throw new Error("Wallet locked. Unlock and try again.");
      if (!domainOk) throw new Error(domainBlocked ? `Blocked: SolPortal won't connect or sign for ${host} on Mainnet.` : "Still checking this site. Try again in a moment.");
      // Audit M4: check the site again now (blocklist included); the screen's result may be stale.
      await recheckDomainBeforeSigning(origin, localBlocklistRisk(webBlocklist));
      if (req.method === "standard:connect") {
        onDone(okMessage(req.id, { accounts: [{ address: owner, publicKey: Buffer.from(kp.publicKey.toBytes()).toString("base64"), chains: advertisedChains("mainnet") }] }), true);
        return;
      }
      if (req.method === "solana:signMessage") {
        const { signMessage } = await importFresh(() => import("../../../extension/src/shared/sign.ts"));
        const msg = Buffer.from(req.payload!.message!, "base64");
        // Audit M2: a sign-in (SIWS) message must name this origin, this wallet, Mainnet.
        assertMessageBinding(new Uint8Array(msg), { origin, address: owner ?? undefined, network: "mainnet" });
        // signMessage itself also refuses transaction-shaped bytes (C1), whatever the UI shows.
        const sig = signMessage(new Uint8Array(msg), kp);
        m.touch();
        onDone(okMessage(req.id, { signature: Buffer.from(sig).toString("base64"), signedMessage: req.payload!.message, publicKey: owner }));
        return;
      }
      // Transactions: the cap is re-checked right before signing.
      const guard = () => {
        if (blockedReason) throw new Error(blockedReason);
        if (overCap) throw new Error(OVER_CAP_MESSAGE);
        if (!summaries.length || summaries.length !== txs.length) throw new Error("This transaction hasn't been checked yet. Nothing was signed.");
      };
      const { computeBudgetOf, summarizeTx } = await importFresh(() => import("../../../extension/src/shared/summary.ts"));
      // Audit M1: the preview may be stale (balances, authorities, blockhash). Simulate and check
      // the cap again now, and refuse if anything got worse than what the user saw.
      if (approvalExpired(pending.createdAt)) throw new Error(APPROVAL_EXPIRED_MESSAGE);
      const { PublicKey } = await import("@solana/web3.js");
      const fresh: TxSummary[] = [];
      for (const t of txs) fresh.push(await summarizeTx(m.mainnetConnection(), Buffer.from(t, "base64"), new PublicKey(owner!), "mainnet", { exactBlockhash: req.method !== "solana:signAndSendTransaction" }));
      const freshTokens = await valueSummaries(fresh, pricesFetcher(""));
      assertFreshVerdict(capVerdict(fresh, freshTokens, { signOnly: req.method !== "solana:signAndSendTransaction" }), verdict, ack, txs.length, fresh.length);
      if (approvalExpired(pending.createdAt)) throw new Error(APPROVAL_EXPIRED_MESSAGE);
      const signed = txs.map((t) => {
        const tx = VersionedTransaction.deserialize(Buffer.from(t, "base64"));
        // Audit H1: site priority-fee cap on the exact bytes being signed.
        assertSitePriority(computeBudgetOf(tx), "mainnet");
        return m.signVersionedOnly(tx, guard);
      });
      if (req.method === "solana:signAndSendTransaction") {
        const sig = await m.mainnetConnection().sendRawTransaction(signed[0]!.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 });
        onDone(okMessage(req.id, { signature: sig, signatureBase64: Buffer.from(walletSignature(signed[0]!, owner!)).toString("base64") }));
        return;
      }
      onDone(okMessage(req.id, { signedTransactions: signed.map((s) => Buffer.from(s.serialize()).toString("base64")), signatures: signed.map((s) => base58Encode(walletSignature(s, owner!))) }));
    } catch (e) {
      claims.release(req.id);
      if (approvalExpired(pending.createdAt)) setExpired(true);
      setError(await mainnetErrText(e));
      setBusy(false);
      setAttempt((a) => a + 1);
    }
  }

  const reject = () => {
    if (claims.tryClaim(req.id)) onDone(rejectMessage(req.id));
  };
  const title =
    req.method === "standard:connect"
      ? "Connect to your Mainnet Wallet"
      : req.method === "solana:signMessage"
        ? "Sign message"
        : req.method === "solana:signAndSendTransaction"
          ? "Approve transaction"
          : txs.length > 1
            ? `Sign ${txs.length} transactions`
            : "Sign transaction";
  const preview = msgCheck?.ok ? msgCheck : null;

  return (
    <div className="absolute inset-0 z-40 flex flex-col justify-end bg-black/60" role="dialog" aria-modal="true" aria-label="Approve request">
      <div className="max-h-[92%] overflow-y-auto rounded-t-[28px] border-t border-[#e0b86a]/30 bg-bg px-5 pt-4 pb-8">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button type="button" aria-label="Reject" onClick={reject} className="grid size-10 place-items-center text-muted">
            <X className="size-5" />
          </button>
        </div>
        <div className="mt-2">
          <MainnetBanner detail={req.method === "standard:connect" || preview ? "Mainnet Wallet" : undefined} />
        </div>
        <p className="mt-3 flex items-center gap-2 font-mono text-xs break-all">
          <ShieldAlert className="size-3.5 shrink-0 text-amber-300" /> {host}
        </p>
        <p className="mt-1 text-xs text-muted">Check every character of the site before you approve.</p>
        <DomainRiskNotice risk={domain} checked={domainChecked} />

        {!net.unlocked && net.vault ? <MainnetUnlock purpose={`answer ${host}`} /> : null}

        {req.method === "standard:connect" ? (
          <div className="mt-3 rounded-control bg-surface px-3 py-3 text-sm text-pretty">
            <p>The site will see your Mainnet Wallet address and can ask you to sign. It can&apos;t move funds without your approval.</p>
            {owner ? <p className="mt-1 font-mono text-xs break-all">{owner}</p> : null}
          </div>
        ) : null}

        {msgCheck && !msgCheck.ok ? <p className="mt-3 rounded-control border border-danger px-3 py-3 text-sm font-semibold text-danger">{msgCheck.error}</p> : null}
        {preview ? (
          <div className="mt-3 rounded-control bg-surface px-3 py-3">
            <p className="text-xs text-muted">{preview.utf8 ? "Message" : "Message (hex, not readable text)"}</p>
            <p className="mt-1 max-h-48 overflow-y-auto font-mono text-xs break-all whitespace-pre-wrap">{preview.text}</p>
            {preview.warning ? <p className="mt-2 text-xs font-semibold text-amber-300">{preview.warning}</p> : null}
            <p className="mt-2 text-[11px] text-muted">Signing a message costs nothing and moves no funds.</p>
          </div>
        ) : null}

        {isTx ? (
          <div className="mt-3 rounded-control bg-surface px-3 py-3 text-sm">
            {analysis.loading ? <p className="text-muted">Simulating on mainnet…</p> : null}
            {analysisError ? <p className="text-danger">{analysisError}</p> : null}
            {summaries.map((s, i) => (
              <div key={i} className={i ? "mt-3 border-t border-line pt-3" : ""}>
                {summaries.length > 1 ? <p className="text-xs text-muted">Transaction {i + 1}</p> : null}
                <p className="text-xs text-muted">Balance changes (simulated)</p>
                {s.simulation.ok ? (
                  <>
                    <Change label="SOL (incl. network fee)" value={s.simulation.solDelta} />
                    {s.simulation.tokenChanges.map((c) => (
                      <Change key={c.account} label={`${c.mint.slice(0, 4)}…${c.mint.slice(-4)}`} value={Number(c.delta)} raw />
                    ))}
                    {!s.simulation.tokenChanges.length && Math.abs(s.simulation.solDelta) < 1e-9 ? <p className="text-xs text-muted">No balance change.</p> : null}
                    <p className="mt-1 text-[11px] text-muted">Network fee {sol(s.simulation.feeSol)} SOL</p>
                  </>
                ) : (
                  <p className="text-xs text-danger">Simulation failed: {s.simulation.error.slice(0, 140)}</p>
                )}
                {s.risks.map((r) => (
                  <p key={`${r.kind}${r.account ?? ""}${r.to ?? ""}`} className={`mt-1 text-xs ${r.level === "danger" ? "font-semibold text-danger" : "text-amber-300"}`}>
                    {r.level === "danger" ? "⚠ " : ""}
                    {r.message}
                  </p>
                ))}
                {s.warnings.map((w) => (
                  <p key={w} className="mt-1 text-xs text-amber-300">
                    {w}
                  </p>
                ))}
                {s.solTransfers.map((t, j) => (
                  <div key={j} className="mt-2">
                    <p className="text-xs text-muted">Sends {t.sol} SOL to</p>
                    <p className="font-mono text-xs break-all">{t.to}</p>
                  </div>
                ))}
                <details data-testid="full-addresses" className="mt-2">
                  <summary className="cursor-pointer text-xs text-muted">Full addresses (check every character)</summary>
                  {approvalAddresses(s).map((a) => (
                    <div key={`${a.label}${a.address}`} className="mt-2">
                      <p className="text-[11px] text-muted">{a.label}</p>
                      <p className="font-mono text-xs break-all">{a.address}</p>
                    </div>
                  ))}
                </details>
              </div>
            ))}
            {!analysis.loading && !analysisError ? (
              <p className={`mt-2 text-xs ${overCap || blockedReason ? "font-semibold text-danger" : "text-muted"}`}>
                {blockedReason ?? (overCap ? `${OVER_CAP_MESSAGE}: this sends about ${sol(outSol)} SOL of value out (SOL, fees and tokens).` : `Value leaving your wallet: about ${sol(outSol)} SOL (SOL, fees and tokens) of ${MAINNET_DAPP_CAP_SOL} SOL beta limit.`)}
              </p>
            ) : null}
            {needsAck && !overCap && !blockedReason ? (
              <label className="mt-2 flex items-start gap-2 text-xs text-amber-300">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 size-4 accent-[#e0b86a]" />
                {simFailed
                  ? "The simulation failed, so I can't see what this does. Sign anyway."
                  : unknownPrograms
                    ? "⚠ This calls a program SolPortal doesn't know, so it can't tell what that program may do with your accounts. I trust this site. Sign anyway."
                    : "Some tokens leaving your wallet have no price, so the beta limit can't be checked. Sign anyway."}
              </label>
            ) : null}
          </div>
        ) : null}

        {error ? <p className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}

        <div className="mt-4 space-y-2">
          {isTx ? (
            <SwipeToConfirm
              key={attempt}
              label={`Swipe to approve for ${host}. Press Enter or Space to approve.`}
              idleText={req.method === "solana:signAndSendTransaction" ? "Swipe to approve" : "Swipe to sign"}
              busyText="Signing…"
              disabled={!net.unlocked || !txReady || busy}
              onConfirm={() => void approve()}
            />
          ) : (
            <PrimaryButton disabled={!net.unlocked || busy || expired || !domainOk || (msgCheck !== null && !msgCheck.ok)} onClick={() => void approve()}>
              {req.method === "standard:connect" ? "Connect" : "Sign"}
            </PrimaryButton>
          )}
          <GhostButton onClick={reject} disabled={busy}>
            Reject
          </GhostButton>
        </div>
      </div>
    </div>
  );
}

function Change({ label, value, raw }: { label: string; value: number; raw?: boolean }) {
  return (
    <p className="mt-1 flex justify-between gap-3 tabular-nums">
      <span className="truncate">{label}</span>
      <span className={value < 0 ? "text-danger" : "text-emerald-300"}>
        {value > 0 ? "+" : ""}
        {raw ? value.toLocaleString("en-US") : `${value < 0 ? "-" : ""}${sol(Math.abs(value))}`}
        {raw ? " (raw)" : ""}
      </span>
    </p>
  );
}

function DomainRiskNotice({ risk, checked }: { risk: DomainRisk; checked: boolean }) {
  if (risk.level === "trusted") return null;
  if (risk.level === "unknown") return checked ? null : <p className="mt-1 text-[11px] text-muted">Checking this site against known scams…</p>;
  const danger = risk.level === "danger";
  const blocked = domainBlocksOnMainnet(risk);
  return (
    <div role="alert" className={`mt-3 rounded-control border px-3 py-3 text-sm ${blocked ? "border-danger text-danger" : "border-amber-300/60 text-amber-300"}`}>
      <p className="font-semibold">{danger ? "Blocked: this looks like a scam site" : blocked ? "Blocked on Mainnet" : "Be careful with this site"}</p>
      {risk.reasons.map((r) => (
        <p key={r} className="mt-1 text-xs">
          {r}
        </p>
      ))}
      {danger ? <p className="mt-1 text-xs">SolPortal won't connect or sign for it on Mainnet.</p> : null}
    </div>
  );
}
