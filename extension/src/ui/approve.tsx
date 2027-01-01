// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { DappParams } from "../shared/protocol.ts";
import type { TxSummary } from "../shared/summary.ts";
import { batchCap, betaCheck, MAINNET_DAPP_CAP_SOL, MAINNET_TERMS_REFUSAL, mainnetTermsPrompt, NETWORKS, OPAQUE_PROGRAM_MESSAGE, OVER_CAP_MESSAGE, SIM_BLIND_MESSAGE, type BetaCheck, type Network } from "../shared/networks.ts";
import type { MessageCheck } from "../shared/tx-risk.ts";
import { domainBlocksOnMainnet, type DomainRisk } from "../shared/domain-risk.ts";
import { approvalAddresses } from "../shared/approval-addresses.ts";
import { api, short } from "./api.ts";
import { Shell } from "./shell.tsx";
import "./styles.css";
import { PasswordField } from "./password-field.tsx";

document.body.classList.add("window");

type Pending = { id: string; origin: string; params: DappParams; network: Network; createdAt: number };
type GetResult = {
  missing?: boolean;
  pending?: Pending;
  unlocked?: boolean;
  address?: string | null;
  currentNetwork?: Network;
  mainnetAck?: boolean;
  domainRisk?: DomainRisk;
  message?: MessageCheck | null;
  signIn?: { ok: true; text: string; domain: string; chainId: string } | { ok: false; error: string } | null;
};

const TITLES: Record<DappParams["method"], string> = {
  "standard:connect": "Connect to this site",
  "standard:disconnect": "Disconnect",
  "solana:signMessage": "Sign a message",
  "solana:signTransaction": "Sign a transaction",
  "solana:signAllTransactions": "Sign transactions",
  "solana:signAndSendTransaction": "Sign and send a transaction",
  "solana:signIn": "Sign in to this site",
};

const KNOWN_PROGRAMS: Record<string, string> = {
  "11111111111111111111111111111111": "System Program",
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "SPL Token",
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: "Token-2022",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "Associated Token Account",
  ComputeBudget111111111111111111111111111111: "Compute Budget",
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: "Memo",
};

function TxCard({ s, index, total, cap }: { s: TxSummary; index: number; total: number; cap: BetaCheck }) {
  const sim = s.simulation;
  const risks = s.risks ?? [];
  return (
    <div className={`card ${s.warnings.length || risks.length || cap.overCap ? "warn" : ""}`} data-testid="tx-card">
      <p className="engraved">{total > 1 ? `Transaction ${index + 1} of ${total}` : "Estimated changes"} · {s.version === 0 ? "v0" : "legacy"}</p>
      {sim.ok ? (
        <>
          <div className="kv">
            <span>SOL</span>
            <b style={{ color: sim.solDelta < 0 ? "var(--red)" : "var(--green)" }}>
              {sim.solDelta >= 0 ? "+" : ""}
              {sim.solDelta.toFixed(9).replace(/0+$/, "").replace(/\.$/, "")}
            </b>
          </div>
          {sim.tokenChanges.map((t) => (
            <div className="kv" key={t.account}>
              <span className="mono">Token {short(t.mint)}</span>
              <b style={{ color: t.delta.startsWith("-") ? "var(--red)" : "var(--green)" }}>
                {t.delta.startsWith("-") ? t.delta : `+${t.delta}`} <span className="muted">(raw units)</span>
              </b>
            </div>
          ))}
          <div className="kv"><span className="muted">Network fee</span><span className="muted">{sim.feeSol} SOL</span></div>
        </>
      ) : (
        <p className="err">
          {sim.unavailable ? "Simulation unavailable" : "Simulation failed"}: {sim.error}
        </p>
      )}
      {risks.map((r) => (
        <p className={r.level === "danger" ? "limit" : "err"} key={`${r.kind}${r.account ?? ""}${r.to ?? ""}`} data-testid="tx-risk">
          {r.level === "danger" ? "⚠ " : ""}
          {r.message}
        </p>
      ))}
      {cap.blocked.some((r) => r.message === SIM_BLIND_MESSAGE) && <p className="err" data-testid="sim-blind">{SIM_BLIND_MESSAGE}.</p>}
      {cap.blocked
        .filter((r) => r.kind === "priority-fee" || (r.kind === "unverifiable" && r.message !== SIM_BLIND_MESSAGE))
        .map((r) => (
          <p className="limit" key={`cap-${r.kind}`} data-testid="cap-block">⚠ Blocked: {r.message}.</p>
        ))}
      {cap.blocked.length > 0 && <p className="limit">Approve is disabled on Mainnet for this transaction.</p>}
      {cap.overCap && (
        <p className="limit">
          {OVER_CAP_MESSAGE}: this sends about {cap.totalOutSol.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")} SOL of value (SOL, fees and tokens) out of your wallet.
        </p>
      )}
      {cap.unpricedMints.length > 0 && <p className="err">Tokens leaving your wallet without a price: {cap.unpricedMints.map((m) => short(m)).join(", ")}.</p>}
      {s.solTransfers.map((t, i) => (
        <div key={i} style={{ padding: "4px 0" }}>
          <span>Sends {t.sol} SOL to</span>
          <div className="mono">{t.to}</div>
        </div>
      ))}
      <p className="muted" style={{ marginTop: 6 }}>
        Programs: {s.programs.map((p) => KNOWN_PROGRAMS[p] ?? short(p)).join(", ")}
        {s.lookupTables.length > 0 && ` · ${s.lookupTables.length} lookup table(s)`}
        {!s.signerIsFeePayer && " · fee paid by another account"}
      </p>
      {s.warnings.map((w) => (
        <p className="err" key={w}>{w}</p>
      ))}
      <details data-testid="full-addresses" style={{ marginTop: 8 }}>
        <summary className="muted" style={{ cursor: "pointer" }}>Full addresses (check every character)</summary>
        {approvalAddresses(s, cap.unpricedMints).map((a) => (
          <div key={`${a.label}${a.address}`} style={{ marginTop: 6 }}>
            <div className="muted">{a.label}</div>
            <div className="mono">{a.address}</div>
          </div>
        ))}
      </details>
    </div>
  );
}

function App() {
  const id = new URLSearchParams(location.search).get("id") ?? "";
  const [data, setData] = useState<GetResult | null>(null);
  const [summaries, setSummaries] = useState<TxSummary[] | null | "loading">("loading");
  const [checks, setChecks] = useState<BetaCheck[] | null>(null);
  const [summaryErr, setSummaryErr] = useState("");
  const [pw, setPw] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  /** Synchronous in-flight flag: state alone can be stale across a double submit. The background guard serializes too. */
  const unlockingRef = useRef(false);
  const [ackSim, setAckSim] = useState(false);
  const [ackPrograms, setAckPrograms] = useState(false);

  const load = () => api<GetResult>({ type: "approval:get", id }).then(setData, (e) => setError(e.message));
  useEffect(() => {
    void load();
    api<{ summaries: TxSummary[] | null; checks?: BetaCheck[] | null }>({ type: "approval:summary", id }).then(
      (r) => {
        setChecks(r?.checks ?? null);
        setSummaries(r?.summaries ?? null);
      },
      (e) => {
        setSummaries(null);
        setSummaryErr(e.message);
      },
    );
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function decide(approve: boolean) {
    setBusy(true);
    setError("");
    try {
      await api({ type: "approval:decide", id, approve, ackSimFailure: approve && ackSim, ackUnknownPrograms: approve && ackPrograms });
      window.close();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  async function unlock(e: React.FormEvent) {
    e.preventDefault();
    if (unlockingRef.current) return;
    unlockingRef.current = true;
    setUnlocking(true);
    setError("");
    try {
      await api({ type: "ui:unlock", password: pw });
      setPw("");
      await load();
    } catch (err) {
      setPw("");
      setError((err as Error).message);
    } finally {
      unlockingRef.current = false;
      setUnlocking(false);
    }
  }

  if (!data) return <Shell><p className="muted">Loading…</p>{error && <p className="err">{error}</p>}</Shell>;
  if (data.missing || !data.pending)
    return (
      <Shell>
        <p className="muted">This request is no longer pending.</p>
        <button onClick={() => window.close()}>Close</button>
      </Shell>
    );

  const p = data.pending;
  const network: Network = p.network ?? "devnet";
  const net = NETWORKS[network];
  const isMainnet = network === "mainnet";
  const isTx =
    p.params.method !== "standard:connect" && p.params.method !== "solana:signMessage" && p.params.method !== "solana:signIn";
  // The background computes the checks with token prices; fall back to SOL-only + risks locally.
  const caps = Array.isArray(summaries)
    ? summaries.map((s, i) => checks?.[i] ?? betaCheck({ ...s, batchSize: summaries.length, signOnly: p.params.method !== "solana:signAndSendTransaction" }, network))
    : [];
  const batch = batchCap(caps, network);
  const overCap = caps.some((c) => c.overCap) || batch.overCap || batch.blocked;
  const blocked = caps.some((c) => c.blocked.length > 0);
  const needsSimAck = caps.some((c) => c.needsSimAck);
  const needsProgramAck = caps.some((c) => c.needsProgramAck);
  const unknownPrograms = [...new Set(caps.flatMap((c) => c.unknownPrograms ?? []))];
  const msg = data.message ?? null;
  const msgRefused = p.params.method === "solana:signMessage" && (!msg || !msg.ok);
  const signIn = data.signIn ?? null;
  const signInRefused = p.params.method === "solana:signIn" && (!signIn || !signIn.ok);
  const domainBlocked = isMainnet && !!data.domainRisk && domainBlocksOnMainnet(data.domainRisk);
  const termsBlocked = mainnetTermsPrompt(network, data.mainnetAck === true);
  const networkChanged = !!data.currentNetwork && data.currentNetwork !== network;
  // Mainnet transactions: wait for the preview, and refuse when the beta limit cannot be checked.
  const mainnetTxBlocked = isMainnet && isTx && (summaries === "loading" || summaries === null);
  const approveDisabled =
    busy || termsBlocked || !data.unlocked || networkChanged || overCap || blocked || mainnetTxBlocked || msgRefused || signInRefused || domainBlocked || (needsSimAck && !ackSim) || (needsProgramAck && !ackPrograms);
  return (
    <Shell network={network}>
      <div className={`netbanner ${network}`} data-testid="network-banner">
        {isMainnet ? (
          <>
            SOLANA MAINNET
            <small>Real funds · beta, not audited · limit {MAINNET_DAPP_CAP_SOL} SOL per approval</small>
          </>
        ) : (
          "SOLANA DEVNET · test network"
        )}
      </div>
      {termsBlocked && (
        <div className="card warn" data-testid="terms-blocked" role="alert">
          <p className="limit">{MAINNET_TERMS_REFUSAL}</p>
          <p className="muted">Use the SolPortal toolbar popup, then check again before this request expires.</p>
          <button className="ghost" onClick={() => void load()}>Check again</button>
        </div>
      )}
      {networkChanged && (
        <div className="card warn">
          <p className="err">
            SolPortal is now on {NETWORKS[data.currentNetwork!].label}, but this request is for {net.label}. Reject it and ask the site to try again.
          </p>
        </div>
      )}
      <div className="card">
        <p className="engraved">{TITLES[p.params.method]}</p>
        <div className="origin">{p.origin}</div>
        <p className="muted">{p.origin.startsWith("https://") ? "Secure connection" : "Not HTTPS. Be careful."} · Solana {net.label}</p>
        {data.address && <p className="muted">Wallet <span className="mono">{data.address}</span></p>}
      </div>
      {(data.domainRisk?.level === "warning" || data.domainRisk?.level === "danger") && (
        <div className="card warn" data-testid="domain-risk" role="alert">
          <p className="limit">{data.domainRisk.level === "danger" ? "This looks like a scam site" : "Be careful with this site"}</p>
          {data.domainRisk.reasons.map((r) => (
            <p className="err" key={r}>{r}</p>
          ))}
          {domainBlocked && <p className="muted">SolPortal won't connect or sign for it on Mainnet.</p>}
        </div>
      )}

      {p.params.method === "standard:connect" && (
        <div className="card">
          <p className="muted">The site will see your public address and can ask you to approve transactions. It cannot move funds without your approval.</p>
        </div>
      )}
      {p.params.method === "solana:signMessage" &&
        (msg?.ok ? (
          <div className={`card ${msg.warning ? "warn" : ""}`}>
            <p className="engraved">{msg.utf8 ? "Message" : "Message (hex, not readable text)"}</p>
            <pre className="mono" style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 200, overflow: "auto" }}>{msg.text}</pre>
            {msg.warning && <p className="limit" data-testid="msg-warning">{msg.warning}</p>}
          </div>
        ) : (
          <div className="card warn" data-testid="msg-refused">
            <p className="limit">{msg && !msg.ok ? msg.error : "Could not read this message."}</p>
          </div>
        ))}
      {p.params.method === "solana:signIn" &&
        (signIn?.ok ? (
          <div className="card" data-testid="signin-card">
            <p className="muted">
              Signing in proves this wallet is yours to {signIn.domain}. It does not move funds. Approving also
              connects this site, so it can ask you to approve transactions later. This is the exact text you will
              sign:
            </p>
            <pre className="mono" style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 260, overflow: "auto" }}>{signIn.text}</pre>
          </div>
        ) : (
          <div className="card warn" data-testid="signin-refused">
            <p className="limit">{signIn && !signIn.ok ? signIn.error : "Could not read this sign-in request."}</p>
          </div>
        ))}
      {isTx &&
        (summaries === "loading" ? (
          <div className="card"><p className="muted">Simulating on {net.label}…</p></div>
        ) : summaries ? (
          summaries.map((s, i) => <TxCard key={i} s={s} index={i} total={summaries.length} cap={caps[i]!} />)
        ) : (
          <div className="card warn">
            <p className="err">Could not preview this transaction{summaryErr ? `: ${summaryErr}` : "."}</p>
            {isMainnet && <p className="limit">Approve is disabled: the beta limit cannot be checked without a preview.</p>}
          </div>
        ))}
      {(batch.overCap || batch.blocked) && (
        <div className="card warn" data-testid="batch-over-cap" role="alert">
          <p className="limit">{batch.reason}</p>
          <p className="muted">The beta limit covers everything in one approval. Ask the site to send less.</p>
        </div>
      )}
      {isMainnet && needsSimAck && !overCap && !blocked && (
        <div className="card warn" data-testid="sim-warning">
          <p className="limit">Simulation did not succeed on Mainnet.</p>
          <p className="muted">
            SolPortal could not confirm what this transaction does with real funds. It may fail, or do something other than the site says. Only continue if you trust this site completely.
          </p>
          <label className="check">
            <input type="checkbox" checked={ackSim} onChange={(e) => setAckSim(e.target.checked)} />
            I understand the risk and want to approve without a successful simulation.
          </label>
        </div>
      )}
      {isMainnet && needsProgramAck && !overCap && !blocked && (
        <div className="card warn" data-testid="program-warning" role="alert">
          <p className="limit">⚠ {OPAQUE_PROGRAM_MESSAGE}.</p>
          {unknownPrograms.map((id) => (
            <p className="muted mono" key={id}>Program {id}</p>
          ))}
          <label className="check">
            <input type="checkbox" checked={ackPrograms} onChange={(e) => setAckPrograms(e.target.checked)} />
            I trust this site and want to approve a transaction that calls a program SolPortal doesn't know.
          </label>
        </div>
      )}

      {!data.unlocked && !termsBlocked ? (
        <form className="card" onSubmit={unlock}>
          <p className="engraved">Unlock to continue</p>
          <PasswordField name="password" autoComplete="current-password" autoFocus placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} />
          <button style={{ marginTop: 8, width: "100%" }} disabled={!pw || unlocking}>{unlocking ? "Unlocking…" : "Unlock"}</button>
        </form>
      ) : null}
      {error && <p className="err">{error}</p>}
      <div className="row">
        <button className="ghost" disabled={busy} onClick={() => decide(false)}>Reject</button>
        <button disabled={approveDisabled} onClick={() => decide(true)}>{busy ? "Working…" : "Approve"}</button>
      </div>
    </Shell>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
