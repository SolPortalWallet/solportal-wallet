// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { newMnemonic } from "../shared/keys.ts";
import { newPasswordProblem, passwordStrength } from "../shared/password-strength.ts";
import { FAUCET_URL } from "../shared/protocol.ts";
import { BUY_SOL_URL, CLAIM_LINKS_URL, INCINERATOR_URL, MAINNET_DAPP_CAP_SOL, MAINNET_SEND_CAP_SOL, NETWORKS, OVER_SEND_CAP_MESSAGE, PRIVACY_URL, TERMS_URL, TOKEN_CHECK_URL, mainnetTermsPrompt, sendOverCap, xrayUrl, type Network } from "../shared/networks.ts";
import { api, explorerAddress, explorerTx, short } from "./api.ts";
import { Shell } from "./shell.tsx";
import "./styles.css";
import { PasswordField } from "./password-field.tsx";
import { RESET_CONFIRMATION, resetConfirmed, sanitizeAddress, sanitizeConnected } from "../shared/vault-guard.ts";

type State = {
  hasVault: boolean;
  unlocked: boolean;
  address: string | null;
  connected: string[];
  network: Network;
  mainnetAck: boolean;
};

function Onboarding({ onDone, network }: { onDone: () => void; network: Network }) {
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
    const weak = newPasswordProblem(pw);
    if (weak) return setError(weak);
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
    <Shell network={network}>
      <div className="tabs">
        <button className={mode === "create" ? "" : "ghost"} onClick={() => setMode("create")}>Create</button>
        <button className={mode === "phrase" ? "" : "ghost"} onClick={() => { setMode("phrase"); setSecret(""); }}>Import phrase</button>
        <button className={mode === "key" ? "" : "ghost"} onClick={() => { setMode("key"); setSecret(""); }}>Private key</button>
      </div>
      {mode === "create" ? (
        <div className="card">
          <p className="engraved">Your recovery phrase</p>
          <p className="muted">Write these 12 words down in order. They are the only way to restore this wallet. SolPortal starts on Devnet (test network). Mainnet is in beta, so we suggest starting with small amounts.</p>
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
        <PasswordField name="new-password" autoComplete="new-password" placeholder="At least 12 characters" value={pw} onChange={(e) => setPw(e.target.value)} />
        {pw && (
          <p className="muted" data-testid="password-strength">
            Strength: {passwordStrength(pw).label}
            {passwordStrength(pw).hint ? ` · ${passwordStrength(pw).hint}` : ""}
          </p>
        )}
        <PasswordField name="confirm-password" autoComplete="new-password" placeholder="Confirm password" value={pw2} style={{ marginTop: 8 }} onChange={(e) => setPw2(e.target.value)} />
        <p className="muted">Encrypts the wallet on this device (AES-GCM, PBKDF2 600k).</p>
      </div>
      {error && <div className="err">{error}</div>}
      <button disabled={busy || (mode === "create" ? !saved : !secret.trim())} onClick={submit}>
        {busy ? "Encrypting…" : mode === "create" ? "Create wallet" : "Import wallet"}
      </button>
    </Shell>
  );
}

function Unlock({ onDone, onReset, network, address }: { onDone: () => void; onReset: (confirmation: string) => Promise<void>; network: Network; address: string | null }) {
  const [pw, setPw] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** Synchronous in-flight flag: state alone can be stale across a double submit. The background guard serializes too. */
  const unlockingRef = useRef(false);
  const [removing, setRemoving] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [resetError, setResetError] = useState("");
  const [resetBusy, setResetBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (unlockingRef.current) return;
    unlockingRef.current = true;
    setBusy(true);
    setError("");
    try {
      await api({ type: "ui:unlock", password: pw });
      setPw("");
      onDone();
    } catch (err) {
      setPw("");
      setError((err as Error).message);
    } finally {
      unlockingRef.current = false;
      setBusy(false);
    }
  }
  return (
    <Shell network={network}>
      <form className="card" onSubmit={submit}>
        <p className="engraved">Locked</p>
        <PasswordField name="password" autoComplete="current-password" autoFocus placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} />
        {error && <p className="err">{error}</p>}
        <button style={{ marginTop: 10, width: "100%" }} disabled={busy || !pw}>{busy ? "Unlocking…" : "Unlock"}</button>
      </form>
      {removing ? (
        <div className="card warn" role="dialog" aria-label="Remove this wallet">
          <p className="engraved">Remove this wallet?</p>
          {address ? (
            <>
              <p className="muted">The wallet being removed:</p>
              <p className="mono">{address}</p>
            </>
          ) : (
            <p className="muted">Its address could not be read from storage.</p>
          )}
          <p className="muted">
            You can only restore it with its recovery phrase or private key. No password is needed. Type {RESET_CONFIRMATION} exactly to confirm.
          </p>
          <input
            autoFocus
            spellCheck={false}
            autoComplete="off"
            aria-label={`Type ${RESET_CONFIRMATION} to confirm`}
            placeholder={RESET_CONFIRMATION}
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
          />
          {resetError && <p className="err">{resetError}</p>}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="ghost" disabled={resetBusy} onClick={() => { setRemoving(false); setConfirmation(""); setResetError(""); }}>Cancel</button>
            <button
              className="danger"
              disabled={resetBusy || !resetConfirmed(confirmation)}
              onClick={async () => {
                setResetBusy(true);
                setResetError("");
                try {
                  await onReset(confirmation);
                } catch (err) {
                  setResetError((err as Error).message);
                  setResetBusy(false);
                }
              }}
            >
              {resetBusy ? "Removing…" : "Remove wallet"}
            </button>
          </div>
        </div>
      ) : (
        <button className="danger" onClick={() => setRemoving(true)}>Forgot password? Remove wallet</button>
      )}
    </Shell>
  );
}

function MainnetWarning({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="card warn" role="dialog" aria-label="Switch to Mainnet">
      <p className="engraved">Switch to Mainnet?</p>
      <p>Mainnet uses real SOL. Transactions are final once confirmed.</p>
      <ul className="muted" style={{ paddingLeft: 18, margin: "6px 0" }}>
        <li>SolPortal is in beta. We suggest starting with small amounts.</li>
        <li>Beta limits: at most {MAINNET_SEND_CAP_SOL} SOL per Send, and {MAINNET_DAPP_CAP_SOL} SOL out per site approval.</li>
        <li>Back up your recovery phrase. SolPortal can't recover it for you.</li>
      </ul>
      <label className="check">
        <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
        I agree to the <a href={TERMS_URL} target="_blank" rel="noreferrer">Terms of Service</a> and{" "}
        <a href={PRIVACY_URL} target="_blank" rel="noreferrer">Privacy Policy</a>. I am 18 or older (SolPortal is 18+ only, with no parent-or-guardian exception), and I understand that I'm responsible for my
        recovery phrase and that transactions are final.
      </label>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="ghost" onClick={onCancel}>Cancel</button>
        <button disabled={!ok} onClick={onConfirm}>Agree and switch</button>
      </div>
    </div>
  );
}

function Wallet({ state, refresh }: { state: State; refresh: () => void }) {
  const network = state.network;
  const net = NETWORKS[network];
  const [warn, setWarn] = useState(false);
  const [netErr, setNetErr] = useState("");
  const [sol, setSol] = useState<number | null>(null);
  const [balErr, setBalErr] = useState("");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [sendMsg, setSendMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadBalance = useCallback(async () => {
    setBalErr("");
    try {
      const r = await api<{ sol: number | null }>({ type: "ui:balance" });
      setSol(r.sol);
    } catch (e) {
      setSol(null);
      setBalErr((e as Error).message);
    }
  }, []);
  useEffect(() => {
    setSol(null);
    setSendMsg(null);
    void loadBalance();
  }, [loadBalance, network]);

  async function switchTo(next: Network, acceptMainnetRisk = false) {
    setNetErr("");
    if (next === network && !acceptMainnetRisk) return;
    if (mainnetTermsPrompt(next, state.mainnetAck) && !acceptMainnetRisk) return setWarn(true);
    try {
      await api({ type: "ui:setNetwork", network: next, acceptMainnetRisk });
      setWarn(false);
      refresh();
    } catch (e) {
      setNetErr((e as Error).message);
    }
  }

  const amountNum = Number(amount);
  const overCap = sendOverCap(amountNum, network);

  async function send() {
    setBusy(true);
    setSendMsg(null);
    try {
      const r = await api<{ signature: string }>({ type: "ui:send", to, sol: Number(amount), confirmed: true });
      setSendMsg({ ok: true, text: `Sent on ${net.label}.`, sig: r.signature });
      setConfirming(false);
      setTo("");
      setAmount("");
      void loadBalance();
    } catch (e) {
      setSendMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  // A Terms bump re-prompts a wallet already left on mainnet too. Declining goes to devnet;
  // accepting records the current version in the background, so refresh cannot loop.
  if (mainnetTermsPrompt(network, state.mainnetAck))
    return (
      <Shell network={network}>
        {netErr && <p className="err">{netErr}</p>}
        <MainnetWarning onConfirm={() => void switchTo("mainnet", true)} onCancel={() => void switchTo("devnet")} />
      </Shell>
    );

  return (
    <Shell
      network={network}
      right={
        <button className="ghost" style={{ padding: "4px 8px", fontSize: 12 }} onClick={async () => { await api({ type: "ui:lock" }); refresh(); }}>
          Lock
        </button>
      }
    >
      <div className="netswitch" role="group" aria-label="Network">
        {(["devnet", "mainnet"] as const).map((n) => (
          <button key={n} className={n === network ? "" : "ghost"} aria-pressed={n === network} onClick={() => void switchTo(n)}>
            {NETWORKS[n].label}
          </button>
        ))}
      </div>
      {netErr && <p className="err">{netErr}</p>}
      {warn && <MainnetWarning onConfirm={() => void switchTo("mainnet", true)} onCancel={() => setWarn(false)} />}
      <div className="card">
        <p className="engraved">{net.label} balance</p>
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
          {net.faucet && (
            <>
              Need devnet SOL? <a href={FAUCET_URL} target="_blank" rel="noreferrer">Open the Solana faucet</a> ·{" "}
            </>
          )}
          <a href={state.address ? explorerAddress(state.address, network) : "#"} target="_blank" rel="noreferrer">Explorer</a>
        </p>
      </div>
      <div className="tools" aria-label="Tools">
        <p className="engraved">Tools</p>
        <a className="promo" href={xrayUrl(state.address)} target="_blank" rel="noreferrer" data-testid="tool-xray">
          <img src="/banners/xray.webp" alt="" />
          <span className="promo-text">
            <span className="promo-kicker">Free scan</span>
            <span className="promo-title">Wallet X-ray</span>
            <span className="promo-body">Spam tokens, risky approvals and locked SOL in this wallet.</span>
            <span className="promo-cta">Scan this wallet →</span>
          </span>
        </a>
        <a className="promo" href={INCINERATOR_URL} target="_blank" rel="noreferrer" data-testid="tool-incinerator">
          <img src="/banners/incinerate.webp" alt="" />
          <span className="promo-text">
            <span className="promo-kicker">Mainnet</span>
            <span className="promo-title">Incinerator</span>
            <span className="promo-body">Close empty accounts and get rent SOL back. You approve each step.</span>
            <span className="promo-cta">Clean up →</span>
          </span>
        </a>
        <a className="door" href={CLAIM_LINKS_URL} target="_blank" rel="noreferrer" data-testid="tool-claim-links">
          <span><strong>Claim Links · Mainnet web app</strong><small>Opens the web app wallet, not this extension wallet. Private DM only — anyone with the link can claim.</small></span><span aria-hidden="true">→</span>
        </a>
        <a className="door" href={TOKEN_CHECK_URL} target="_blank" rel="noreferrer" data-testid="tool-token-check">
          <span><strong>Token Check</strong><small>See token signals before you swap.</small></span><span aria-hidden="true">→</span>
        </a>
        <a className="door" href={BUY_SOL_URL} target="_blank" rel="noreferrer" data-testid="tool-buy-sol">
          <span><strong>Buy SOL · Mainnet web app</strong><small>Opens the web app wallet, not this extension wallet. Pick an amount, continue to Coinbase.</small></span><span aria-hidden="true">→</span>
        </a>
      </div>
      <div className="card">
        <p className="engraved">Send SOL ({net.label})</p>
        {network === "mainnet" && <p className="muted">Real funds. Beta limit {MAINNET_SEND_CAP_SOL} SOL per send.</p>}
        <input placeholder="Recipient address" value={to} spellCheck={false} onChange={(e) => { setTo(e.target.value); setConfirming(false); }} />
        <input placeholder="Amount in SOL" inputMode="decimal" value={amount} style={{ marginTop: 8 }} onChange={(e) => { setAmount(e.target.value); setConfirming(false); }} />
        {overCap && <p className="limit">{OVER_SEND_CAP_MESSAGE}</p>}
        {confirming ? (
          <div className="card warn" role="dialog" aria-label="Confirm send" style={{ marginTop: 10 }}>
            <p className="engraved">Confirm send on {net.label}</p>
            <p className="muted">Send <strong>{amount} SOL</strong> to:</p>
            <p className="mono">{to}</p>
            <p className="muted">Check every character. {network === "mainnet" ? "Real funds, final once confirmed." : "Devnet test SOL."}</p>
            <div className="row" style={{ marginTop: 10 }}>
              <button className="ghost" disabled={busy} onClick={() => setConfirming(false)}>Back</button>
              <button disabled={busy} onClick={send}>{busy ? "Sending…" : `Confirm send ${amount} SOL`}</button>
            </div>
          </div>
        ) : (
          <button style={{ marginTop: 10, width: "100%" }} disabled={busy || !to || !(amountNum > 0) || overCap} onClick={() => setConfirming(true)}>
            Review send
          </button>
        )}
        {sendMsg && (
          <p className={sendMsg.ok ? "ok" : "err"}>
            {sendMsg.text}{" "}
            {sendMsg.sig && <a href={explorerTx(sendMsg.sig, network)} target="_blank" rel="noreferrer">{short(sendMsg.sig, 6)}</a>}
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
    // The background sanitizes already; repeat it here so no reply shape can put an
    // object where the address renders or a non-array where connected sites map.
    void api<State>({ type: "ui:state" }).then((s) =>
      setState({ ...s, address: sanitizeAddress(s.address), connected: sanitizeConnected(s.connected) }),
    );
  }, []);
  useEffect(refresh, [refresh]);

  if (!state) return <Shell><p className="muted">Loading…</p></Shell>;
  if (!state.hasVault) return <Onboarding onDone={refresh} network={state.network} />;
  if (!state.unlocked)
    return (
      <Unlock
        network={state.network}
        address={state.address}
        onDone={refresh}
        onReset={async (confirmation) => {
          await api({ type: "ui:reset", confirmation });
          refresh();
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
