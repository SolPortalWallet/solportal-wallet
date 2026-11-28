import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { newMnemonic } from "../shared/keys.ts";
import { FAUCET_URL } from "../shared/protocol.ts";
import { api, explorerAddress, explorerTx, short } from "./api.ts";
import { Shell } from "./shell.tsx";
import "./styles.css";

type State = { hasVault: boolean; unlocked: boolean; address: string | null; connected: string[] };

function Onboarding({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<"create" | "phrase" | "key">("create");
  const [phrase] = useState(() => newMnemonic());
  const [saved, setSaved] = useState(false);
  const [secret, setSecret] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setError("");
    if (pw.length < 8) return setError("Password must be at least 8 characters.");
    if (pw !== pw2) return setError("Passwords do not match.");
    setBusy(true);
    try {
      if (mode === "create") await api({ type: "ui:create", phrase, password: pw });
      else if (mode === "phrase") await api({ type: "ui:import", phrase: secret, password: pw });
      else await api({ type: "ui:import", privateKey: secret, password: pw });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell>
      <div className="tabs">
        <button className={mode === "create" ? "" : "ghost"} onClick={() => setMode("create")}>Create</button>
        <button className={mode === "phrase" ? "" : "ghost"} onClick={() => { setMode("phrase"); setSecret(""); }}>Import phrase</button>
        <button className={mode === "key" ? "" : "ghost"} onClick={() => { setMode("key"); setSecret(""); }}>Private key</button>
      </div>
      {mode === "create" ? (
        <div className="card">
          <p className="engraved">Your recovery phrase</p>
          <p className="muted">Write these 12 words down in order. They are the only way to restore this wallet. Devnet only: never send real funds here.</p>
          <div className="words">
            {phrase.split(" ").map((w, i) => (
              <span key={i}><i>{i + 1}</i>{w}</span>
            ))}
          </div>
          <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 10 }}>
            <input type="checkbox" style={{ width: "auto" }} checked={saved} onChange={(e) => setSaved(e.target.checked)} />
            I saved my recovery phrase
          </label>
        </div>
      ) : (
        <div className="card">
          <p className="engraved">{mode === "phrase" ? "Recovery phrase" : "Base58 private key"}</p>
          <textarea
            autoFocus
            spellCheck={false}
            autoComplete="off"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={mode === "phrase" ? "12 or 24 words separated by spaces" : "Base58 secret key (64 bytes)"}
          />
        </div>
      )}
      <div className="card">
        <p className="engraved">Password</p>
        <input type="password" placeholder="At least 8 characters" value={pw} onChange={(e) => setPw(e.target.value)} />
        <input type="password" placeholder="Confirm password" value={pw2} style={{ marginTop: 8 }} onChange={(e) => setPw2(e.target.value)} />
        <p className="muted">Encrypts the wallet on this device (AES-GCM, PBKDF2 600k).</p>
      </div>
      {error && <div className="err">{error}</div>}
      <button disabled={busy || (mode === "create" ? !saved : !secret.trim())} onClick={submit}>
        {busy ? "Encrypting…" : mode === "create" ? "Create wallet" : "Import wallet"}
      </button>
    </Shell>
  );
}

function Unlock({ onDone, onReset }: { onDone: () => void; onReset: () => void }) {
  const [pw, setPw] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api({ type: "ui:unlock", password: pw });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Shell>
      <form className="card" onSubmit={submit}>
        <p className="engraved">Locked</p>
        <input autoFocus type="password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} />
        {error && <p className="err">{error}</p>}
        <button style={{ marginTop: 10, width: "100%" }} disabled={busy || !pw}>{busy ? "Unlocking…" : "Unlock"}</button>
      </form>
      <button className="danger" onClick={onReset}>Forgot password? Remove wallet</button>
    </Shell>
  );
}

function Wallet({ state, refresh }: { state: State; refresh: () => void }) {
  const [sol, setSol] = useState<number | null>(null);
  const [balErr, setBalErr] = useState("");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [sendMsg, setSendMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadBalance = useCallback(async () => {
    setBalErr("");
    try {
      const r = await api<{ sol: number | null }>({ type: "ui:balance" });
      setSol(r.sol);
    } catch (e) {
      setBalErr((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void loadBalance();
  }, [loadBalance]);

  async function send() {
    setBusy(true);
    setSendMsg(null);
    try {
      const r = await api<{ signature: string }>({ type: "ui:send", to, sol: Number(amount) });
      setSendMsg({ ok: true, text: "Sent on devnet.", sig: r.signature });
      setTo("");
      setAmount("");
      void loadBalance();
    } catch (e) {
      setSendMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell
      right={
        <button className="ghost" style={{ padding: "4px 8px", fontSize: 12 }} onClick={async () => { await api({ type: "ui:lock" }); refresh(); }}>
          Lock
        </button>
      }
    >
      <div className="card">
        <p className="engraved">Devnet balance</p>
        <div className="balance">{sol === null ? "…" : `${sol.toLocaleString(undefined, { maximumFractionDigits: 6 })} SOL`}</div>
        {balErr && <p className="err">{balErr}</p>}
        <p className="mono" style={{ marginTop: 8 }}>{state.address}</p>
        <div className="row" style={{ marginTop: 8 }}>
          <button className="ghost" onClick={async () => { await navigator.clipboard.writeText(state.address ?? ""); setCopied(true); setTimeout(() => setCopied(false), 1200); }}>
            {copied ? "Copied" : "Copy address"}
          </button>
          <button className="ghost" onClick={() => void loadBalance()}>Refresh</button>
        </div>
        <p className="muted" style={{ marginTop: 8 }}>
          Need devnet SOL? <a href={FAUCET_URL} target="_blank" rel="noreferrer">Open the Solana faucet</a> ·{" "}
          <a href={state.address ? explorerAddress(state.address) : "#"} target="_blank" rel="noreferrer">Explorer</a>
        </p>
      </div>
      <div className="card">
        <p className="engraved">Send SOL (devnet)</p>
        <input placeholder="Recipient address" value={to} spellCheck={false} onChange={(e) => setTo(e.target.value)} />
        <input placeholder="Amount in SOL" inputMode="decimal" value={amount} style={{ marginTop: 8 }} onChange={(e) => setAmount(e.target.value)} />
        <button style={{ marginTop: 10, width: "100%" }} disabled={busy || !to || !(Number(amount) > 0)} onClick={send}>
          {busy ? "Sending…" : "Send"}
        </button>
        {sendMsg && (
          <p className={sendMsg.ok ? "ok" : "err"}>
            {sendMsg.text}{" "}
            {sendMsg.sig && <a href={explorerTx(sendMsg.sig)} target="_blank" rel="noreferrer">{short(sendMsg.sig, 6)}</a>}
          </p>
        )}
      </div>
      <div className="card">
        <p className="engraved">Connected sites</p>
        {state.connected.length === 0 && <p className="muted">None yet.</p>}
        {state.connected.map((o) => (
          <div className="kv" key={o}>
            <span className="mono">{o}</span>
            <a href="#" onClick={async (e) => { e.preventDefault(); await api({ type: "ui:revoke", origin: o }); refresh(); }}>Revoke</a>
          </div>
        ))}
      </div>
    </Shell>
  );
}

function App() {
  const [state, setState] = useState<State | null>(null);
  const refresh = useCallback(() => {
    void api<State>({ type: "ui:state" }).then(setState);
  }, []);
  useEffect(refresh, [refresh]);

  if (!state) return <Shell><p className="muted">Loading…</p></Shell>;
  if (!state.hasVault) return <Onboarding onDone={refresh} />;
  if (!state.unlocked)
    return (
      <Unlock
        onDone={refresh}
        onReset={async () => {
          if (confirm("Remove this wallet from the extension? You can only restore it with its recovery phrase or private key.")) {
            await api({ type: "ui:reset" });
            refresh();
          }
        }}
      />
    );
  return <Wallet state={state} refresh={refresh} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
