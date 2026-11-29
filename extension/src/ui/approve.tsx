import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { DappParams } from "../shared/protocol.ts";
import type { TxSummary } from "../shared/summary.ts";
import { capStatus, MAINNET_BETA_CAP_SOL, NETWORKS, OVER_CAP_MESSAGE, type CapStatus, type Network } from "../shared/networks.ts";
import { api, short } from "./api.ts";
import { Shell } from "./shell.tsx";
import "./styles.css";

document.body.classList.add("window");

type Pending = { id: string; origin: string; params: DappParams; network: Network; createdAt: number };
type GetResult = {
  missing?: boolean;
  pending?: Pending;
  unlocked?: boolean;
  address?: string | null;
  currentNetwork?: Network;
};

const TITLES: Record<DappParams["method"], string> = {
  "standard:connect": "Connect to this site",
  "standard:disconnect": "Disconnect",
  "solana:signMessage": "Sign a message",
  "solana:signTransaction": "Sign a transaction",
  "solana:signAllTransactions": "Sign transactions",
  "solana:signAndSendTransaction": "Sign and send a transaction",
};

const KNOWN_PROGRAMS: Record<string, string> = {
  "11111111111111111111111111111111": "System Program",
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "SPL Token",
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PCnBxCrPsxbQ8f: "Token-2022",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "Associated Token Account",
  ComputeBudget111111111111111111111111111111: "Compute Budget",
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: "Memo",
};

function decodeMessage(b64: string): string {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
}

function TxCard({ s, index, total, cap }: { s: TxSummary; index: number; total: number; cap: CapStatus }) {
  const sim = s.simulation;
  return (
    <div className={`card ${s.warnings.length || cap.overCap ? "warn" : ""}`} data-testid="tx-card">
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
      {cap.overCap && (
        <p className="limit">
          {OVER_CAP_MESSAGE}: this sends about {cap.outSol.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")} SOL out of your wallet.
        </p>
      )}
      {s.solTransfers.map((t, i) => (
        <div className="kv" key={i}>
          <span>Sends {t.sol} SOL to</span>
          <span className="mono">{short(t.to, 6)}</span>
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
    </div>
  );
}

function App() {
  const id = new URLSearchParams(location.search).get("id") ?? "";
  const [data, setData] = useState<GetResult | null>(null);
  const [summaries, setSummaries] = useState<TxSummary[] | null | "loading">("loading");
  const [summaryErr, setSummaryErr] = useState("");
  const [pw, setPw] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ackSim, setAckSim] = useState(false);

  const load = () => api<GetResult>({ type: "approval:get", id }).then(setData, (e) => setError(e.message));
  useEffect(() => {
    void load();
    api<{ summaries: TxSummary[] | null }>({ type: "approval:summary", id }).then(
      (r) => setSummaries(r?.summaries ?? null),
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
      await api({ type: "approval:decide", id, approve, ackSimFailure: approve && ackSim });
      window.close();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  async function unlock(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await api({ type: "ui:unlock", password: pw });
      setPw("");
      await load();
    } catch (err) {
      setError((err as Error).message);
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
  const isTx = p.params.method !== "standard:connect" && p.params.method !== "solana:signMessage";
  const caps = Array.isArray(summaries) ? summaries.map((s) => capStatus(s, network)) : [];
  const overCap = caps.some((c) => c.overCap);
  const needsSimAck = caps.some((c) => c.needsSimAck);
  const networkChanged = !!data.currentNetwork && data.currentNetwork !== network;
  // Mainnet transactions: wait for the preview, and refuse when the beta limit cannot be checked.
  const mainnetTxBlocked = isMainnet && isTx && (summaries === "loading" || summaries === null);
  const approveDisabled =
    busy || !data.unlocked || networkChanged || overCap || mainnetTxBlocked || (needsSimAck && !ackSim);
  return (
    <Shell network={network}>
      <div className={`netbanner ${network}`} data-testid="network-banner">
        {isMainnet ? (
          <>
            SOLANA MAINNET
            <small>Real funds · beta, not audited · limit {MAINNET_BETA_CAP_SOL} SOL per transaction</small>
          </>
        ) : (
          "SOLANA DEVNET · test network"
        )}
      </div>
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
        {data.address && <p className="muted">Wallet <span className="mono">{short(data.address, 6)}</span></p>}
      </div>

      {p.params.method === "standard:connect" && (
        <div className="card">
          <p className="muted">The site will see your public address and can ask you to approve transactions. It cannot move funds without your approval.</p>
        </div>
      )}
      {p.params.method === "solana:signMessage" && (
        <div className="card">
          <p className="engraved">Message</p>
          <pre className="mono" style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 200, overflow: "auto" }}>{decodeMessage(p.params.message)}</pre>
        </div>
      )}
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
      {isMainnet && needsSimAck && !overCap && (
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

      {!data.unlocked ? (
        <form className="card" onSubmit={unlock}>
          <p className="engraved">Unlock to continue</p>
          <input autoFocus type="password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} />
          <button style={{ marginTop: 8, width: "100%" }} disabled={!pw}>Unlock</button>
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
