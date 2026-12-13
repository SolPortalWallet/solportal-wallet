// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * /ton-connect-demo: a tiny test game that connects to SolPortal through the official TON
 * Connect SDK, the way a real Telegram game would. See src/lib/vela/ton-connect-demo.ts for
 * the safety shape (fixed self-only transactions, independent ton_proof verification,
 * analytics off) and docs/ton-connect-demo.md for the phone checklist. The SDK is a static
 * import of this route's own lazy chunk — the wallet never loads it, and there is no second
 * dynamic import() in an effect that can hang silently (src/lib/vela/ton-demo-loading.ts). Nothing here holds keys, asks for a phrase, or sends anything on its own: every
 * request needs a tap here and an approval (or a refusal) in SolPortal.
 */
import { useEffect, useRef, useState } from "react";
import { CHAIN, TonConnect, type Wallet } from "@tonconnect/sdk";
import {
  TON_DEMO_UNIVERSAL_LINK, TON_DEMO_WALLET_SOURCE, buildTonDemoTransaction, newTonDemoProofPayload,
  tonDemoConnectorOptions, verifyTonDemoProof, type TonDemoTxKind,
} from "@/lib/vela/ton-connect-demo";
import { TON_DEMO_CONNECT_ID, TON_DEMO_RESTORE_TIMEOUT_MS, TON_DEMO_STUCK_ID, withTonDemoTimeout } from "@/lib/vela/ton-demo-loading";

/** The pending proof payload survives a phone killing this tab while Telegram is in front. */
const CHALLENGE_KEY = "solportal.ton-demo.proof-payload";
const errText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : "Something went wrong.").slice(0, 300);

const TESTS: { kind: TonDemoTxKind; title: string; body: string; money: boolean }[] = [
  { kind: "tiny", title: "Tiny send — 0.01 GRAM to yourself", body: "Real mainnet money, from your wallet to your own address, plus a small network fee. SolPortal should show an approval sheet.", money: true },
  { kind: "comment", title: "Comment — 0.01 GRAM to yourself", body: "Same tiny send with the comment “SolPortal demo test”. The sheet should show that exact comment.", money: true },
  { kind: "opaque", title: "Hidden contract call (must be refused)", body: "A payload SolPortal can't read, dressed as a 0.01 GRAM send to yourself. No approval sheet should appear — a plain refusal is the pass.", money: false },
  { kind: "over-cap", title: "Over the beta cap — 76 GRAM (must be refused)", body: "Above SolPortal's 75 GRAM beta cap, to your own address. No approval sheet should appear. If one ever does, tap Decline.", money: false },
];

export function TonConnectDemoView() {
  const connectorRef = useRef<TonConnect | null>(null);
  const usedPayloads = useRef(new Set<string>());
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [proof, setProof] = useState<string>("Not checked yet.");
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<TonDemoTxKind | null>(null);
  const [connectLink, setConnectLink] = useState<string | null>(null);
  const [coins, setCoins] = useState(0);

  const note = (line: string) => setLog((l) => [...l.slice(-39), `${new Date().toLocaleTimeString()} — ${line}`]);

  useEffect(() => {
    // Hydration happened, so the non-React watchdog note (if it already fired) goes away.
    const stuck = document.getElementById(TON_DEMO_STUCK_ID);
    if (stuck) stuck.hidden = true;
    let off: (() => void) | undefined;
    try {
      // Reused on a remount, but always re-subscribed below: an early return here is how a
      // page ends up with a connector nobody is listening to.
      const fresh = !connectorRef.current;
      const connector = connectorRef.current ?? new TonConnect(tonDemoConnectorOptions());
      connector.setConnectionNetwork(CHAIN.MAINNET);
      connectorRef.current = connector;
      off = connector.onStatusChange(
        (next) => {
          setWallet(next);
          if (!next) { setProof("Not checked yet."); note("Disconnected."); return; }
          note(`Connected: ${next.account.address} (${next.device.appName}, network ${next.account.chain}).`);
          void checkProof(next);
        },
        (e) => note(`Connect failed or was declined — ${errText(e)}`),
      );
      setLoadError(null);
      setReady(true);
      // Ready first: a slow or hung restore must never block Connect, and it is reported.
      if (fresh)
        void withTonDemoTimeout(connector.restoreConnection(), TON_DEMO_RESTORE_TIMEOUT_MS, "Session restore")
          .catch((e) => note(`No session restored — ${errText(e)} You can still connect.`));
    } catch (e) {
      connectorRef.current = null;
      setReady(false);
      setLoadError(errText(e));
      note(`The TON Connect SDK couldn't start — ${errText(e)}`);
    }
    return () => { off?.(); };
    // One connector for the page (retry bumps `attempt` only after a failed start);
    // note/checkProof read refs and setters only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  async function checkProof(next: Wallet) {
    const expected = sessionStorage.getItem(CHALLENGE_KEY);
    const reply = next.connectItems?.tonProof;
    if (!expected) {
      // A session restored from storage carries its old connect reply. That is not a fresh
      // proof of anything, and this page never presents it as one.
      setProof("Session restored — no fresh proof. Disconnect and connect again to test ton_proof.");
      return;
    }
    sessionStorage.removeItem(CHALLENGE_KEY); // single-use, whatever happens next
    if (!reply || !("proof" in reply)) { setProof("The wallet sent no ton_proof."); note("No ton_proof in the connect reply."); return; }
    const result = await verifyTonDemoProof({
      address: next.account.address,
      publicKey: next.account.publicKey,
      walletStateInit: next.account.walletStateInit,
      proof: reply.proof,
      expectedPayload: expected,
      usedPayloads: usedPayloads.current,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    if (result.ok) {
      setProof(`Verified here, not trusted: StateInit → ${result.friendly}, v4R2, domain, fresh single-use payload, signature OK.`);
      note("ton_proof verified independently.");
    } else {
      setProof(`Proof refused: ${result.reason}`);
      note(`ton_proof refused — ${result.reason}`);
    }
  }

  function connect() {
    const connector = connectorRef.current;
    if (!connector) return;
    try {
      const payload = newTonDemoProofPayload();
      sessionStorage.setItem(CHALLENGE_KEY, payload);
      const link = connector.connect(TON_DEMO_WALLET_SOURCE, { request: { tonProof: payload } });
      setConnectLink(link);
      note("Connect link made. Opening SolPortal in Telegram — approve or decline there, then come back here.");
      window.location.href = link;
    } catch (e) {
      note(`Connect couldn't start — ${errText(e)}`);
    }
  }

  async function send(kind: TonDemoTxKind) {
    const connector = connectorRef.current;
    if (!connector || !wallet || busy) return;
    const test = TESTS.find((t) => t.kind === kind)!;
    if (test.money && confirming !== kind) { setConfirming(kind); return; }
    setConfirming(null);
    setBusy(kind);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 310_000);
    try {
      const tx = await buildTonDemoTransaction(kind, wallet.account.address, Math.floor(Date.now() / 1000));
      note(`Asking SolPortal: ${test.title}. Tap “Open SolPortal” below and unlock it — the request waits about 5 minutes.`);
      const result = await connector.sendTransaction(tx, {
        signal: abort.signal,
        onRequestSent: () => note("Request sent to the bridge."),
      });
      note(test.money
        ? `Wallet returned the signed transaction (${result.boc.length} characters). Check Recent activity in SolPortal for it landing.`
        : `UNEXPECTED: the wallet signed a test it should refuse (${result.boc.length} characters). Do not approve anything else; report this.`);
    } catch (e) {
      note(test.money ? `No transaction — ${errText(e)}` : `Refused, as expected — ${errText(e)}`);
    } finally {
      clearTimeout(timer);
      setBusy(null);
    }
  }

  const button = "w-full rounded-xl bg-accent px-4 py-3 font-semibold text-on-accent disabled:opacity-50";
  const ghost = "w-full rounded-xl border border-line bg-surface px-4 py-3 font-semibold text-fg disabled:opacity-50";
  // Addresses, proof results and SDK errors are long unbroken strings: wrap them in full
  // (never cut short — reviewers need the whole address) and let grid/flex items shrink.
  const longText = "min-w-0 break-all [overflow-wrap:anywhere]";
  return (
    <main className="mx-auto min-h-dvh w-full max-w-lg px-4 py-8 text-fg">
      <div className="flex items-center gap-3">
        <span className="relative block size-12 shrink-0 overflow-hidden rounded-full bg-black ring-1 ring-accent/35">
          <img src="/icons/icon-512.png" alt="" width={512} height={512} className="size-full scale-[1.3] object-cover" />
        </span>
        <div className="min-w-0">
          <h1 className="text-xl font-bold">Portal Coins — demo game</h1>
          <p className="text-sm text-muted">A TON Connect test for SolPortal. Not a real game, no prizes.</p>
        </div>
      </div>

      <section className="mt-6 rounded-2xl border border-line bg-surface p-4 text-sm leading-relaxed">
        <p>
          This page is a test app. It never asks for your recovery phrase, password or keys, it has no
          server and no tracking of its own, and the only transactions it can ask for are fixed tests to
          your <strong>own</strong> connected address. SolPortal is in open beta and not independently
          audited; its beta caps apply here too.
        </p>
        <button type="button" onClick={() => setCoins((c) => c + 1)} className="mt-4 w-full rounded-xl border border-line bg-surface-2 px-4 py-3 font-semibold">
          Tap the portal · {coins} coin{coins === 1 ? "" : "s"} (just for fun, worth nothing)
        </button>
      </section>

      <section className="mt-4 rounded-2xl border border-line bg-surface p-4">
        <h2 className="font-bold">1. Connect</h2>
        {wallet ? (
          <>
            <p className={`mt-2 text-sm ${longText}`}>Connected: {wallet.account.address}</p>
            <p className={`mt-1 text-sm text-muted ${longText}`}>{wallet.device.appName} · network {wallet.account.chain}</p>
            <p className={`mt-2 text-sm ${longText}`}><strong>ton_proof:</strong> {proof}</p>
            <div className="mt-3 grid gap-2">
              <button type="button" className={ghost} onClick={() => window.location.reload()}>Test restore — reload this page</button>
              <button type="button" className={ghost} onClick={() => void connectorRef.current?.disconnect().catch((e) => note(errText(e)))}>Disconnect</button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-2 text-sm text-muted">
              Opens SolPortal in Telegram with a fresh ton_proof challenge. To test declining, tap Decline
              in SolPortal and come back — this page should say so, and stay disconnected.
            </p>
            <button
              type="button"
              id={TON_DEMO_CONNECT_ID}
              data-state={ready ? "ready" : loadError ? "error" : "loading"}
              className={`${button} mt-3`}
              disabled={!ready}
              onClick={connect}
            >
              {ready ? "Connect SolPortal" : loadError ? "The TON Connect SDK couldn't start" : "Loading the TON Connect SDK…"}
            </button>
            {loadError ? (
              <>
                <p className={`mt-2 text-sm text-muted ${longText}`}>{loadError}</p>
                <button type="button" className={`${ghost} mt-2`} onClick={() => { setLoadError(null); setAttempt((a) => a + 1); }}>
                  Try again
                </button>
              </>
            ) : null}
            {/* Revealed only by the inline watchdog if hydration itself never runs. */}
            <div id={TON_DEMO_STUCK_ID} hidden className="mt-3 text-sm">
              <p className="text-muted">
                This page didn't finish loading — likely a stale copy from before an update, or a
                blocked download. Nothing was sent and no wallet was touched.
              </p>
              <a className={`${ghost} mt-2 block text-center`} href="/ton-connect-demo">Reload the demo</a>
            </div>
            {connectLink ? <a className={`${ghost} mt-2 block text-center`} href={connectLink}>Still here? Open SolPortal</a> : null}
          </>
        )}
      </section>

      {wallet ? (
        <section className="mt-4 rounded-2xl border border-line bg-surface p-4">
          <h2 className="font-bold">2. Wallet tests</h2>
          <p className="mt-1 text-sm text-muted">
            One at a time. After tapping a test, open SolPortal and unlock it; the request waits about
            5 minutes. The two money tests are real mainnet sends to yourself — only run them if you
            decide to, and each asks you to confirm here first.
          </p>
          <a className={`${ghost} mt-3 block text-center`} href={TON_DEMO_UNIVERSAL_LINK}>Open SolPortal</a>
          <div className="mt-3 grid gap-3">
            {TESTS.map((t) => (
              <div key={t.kind} className="rounded-xl border border-line p-3">
                <p className="font-semibold">{t.title}</p>
                <p className="mt-1 text-sm text-muted">{t.body}</p>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void send(t.kind)}
                  className={`${confirming === t.kind ? button : ghost} mt-2`}
                >
                  {busy === t.kind
                    ? "Waiting for SolPortal…"
                    : confirming === t.kind
                      ? "Yes — real 0.01 GRAM to my own address, ask SolPortal"
                      : t.money ? "Run this test (asks first)" : "Run this test"}
                </button>
                {confirming === t.kind ? (
                  <button type="button" className={`${ghost} mt-2`} onClick={() => setConfirming(null)}>Not now</button>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="mt-4 rounded-2xl border border-line bg-surface p-4">
        <h2 className="font-bold">What happened</h2>
        {log.length === 0 ? <p className="mt-2 text-sm text-muted">Nothing yet.</p> : (
          <ul className="mt-2 grid gap-1 text-sm">
            {log.map((line, i) => <li key={i} className={longText}>{line}</li>)}
          </ul>
        )}
      </section>
    </main>
  );
}
