// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * TON Connect host, Telegram only (mounted by app.tsx only on a server-verified
 * Telegram launch, inside the app; the web and the extension never load it).
 * The one launch request comes from the signed start_param, never the URL;
 * bridge subscriptions for
 * the unlocked wallet's sessions, and one approval sheet at a time.
 *
 * Plain rules: locked means no sessions and no bridge (they are sealed under the master
 * key); a private-key wallet is refused cleanly; every transaction is decoded by the
 * keystore policy before it is shown and again by the signer; RPC ids are persisted when
 * accepted for processing, so a redelivered request is a replay, not a second approval.
 * `ret` return URLs are never opened in v1. Open beta, not independently audited.
 */
import { privateImageSrc } from "@/lib/vela/private-image";
import { useEffect, useRef, useState } from "react";
import { GhostButton, Overlay, PrimaryButton, SectionLabel } from "@/components/vela/ui";
import { Engraved, MainnetUnlock } from "@/components/vela/mainnet-ui";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { telegramLaunch } from "@/lib/telegram/mini-app";
import { useVela } from "@/lib/vela/store";
import { formatTon, tonAddressIdentity } from "@/lib/vela/ton-parse";
import { formatUsdt } from "@/lib/vela/ton-jetton";
import {
  TON_CONNECT_FIRST_EVENT_ID, TON_CONNECT_MAX_SESSIONS, TON_CONNECT_UNPROVEN_DOMAIN, TonConnectError, buildConnectEvent, connectErrorEvent,
  createKeyedSerialChain, parseSendTransaction, parseSignData, parseTonConnectRpc, rpcError, rpcResult, tonConnectIdentity,
  tonConnectRpcAcceptance,
  tonConnectLaunchFromSignedStartParam, tonConnectLaunchStep, tonConnectPlatform, usdtTonSheetLines,
  type TonConnectLaunch, type TonConnectManifest, type TonConnectRpc, type TonConnectSession,
  type TonConnectSignDataRequest, type TonConnectTxRequest,
} from "@/lib/vela/ton-connect";
import { b64Of, newTonConnectKeyPair, type TonConnectKeyPair } from "@/lib/vela/ton-connect-crypto";
import {
  TON_CONNECT_SESSIONS_EVENT, executeTonConnectTx, fetchManifest, loadTonConnectSessions, postSessionMessage,
  postTonConnectMessage, readUsdt, saveTonConnectSessions, subscribeTonConnectSession,
} from "@/lib/vela/ton-connect-client";
import type { DecodedTonConnectMessage } from "@/lib/vela/mainnet";

type Wallet = { kind: "loading" | "locked" | "no-phrase" } | { kind: "ok"; sol: string; ton: string };
type PendingConnect = { dAppId: string; proofPayload: string | null; unknownItems: string[]; manifestUrl: string; manifestFinalUrl: string; manifest: TonConnectManifest; keyPair: TonConnectKeyPair };
type PendingSign = {
  session: TonConnectSession;
  request: TonConnectSignDataRequest;
  domain: string;
  phase: "review" | "signing";
  decide: (approved: boolean) => void;
};
type PendingTx = {
  session: TonConnectSession;
  request: TonConnectTxRequest;
  decoded: DecodedTonConnectMessage[];
  phase: "review" | "sending" | "done";
  note: string | null;
  decide: (approved: boolean) => void;
  close: () => void;
};

/** One launch per page load, even if the host remounts. */
let launchConsumed = false;

const errCode = (e: unknown) => (e instanceof TonConnectError ? e.code : typeof (e as { code?: unknown })?.code === "number" ? (e as { code: number }).code : 0);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Nothing was sent.");
/** Bridge wording: the canonical protocol string when the error carries one. */
const errWire = (e: unknown) => (e instanceof TonConnectError ? e.wireMessage : errMsg(e));
const hostOf = (url: string) => { try { return new URL(url).hostname; } catch { return url; } };

export function TonConnectHost() {
  const setToast = useVela((s) => s.setToast);
  const [launch, setLaunch] = useState<TonConnectLaunch | null>(null);
  // Defence in depth: app.tsx mounts this only on a verified launch, and the
  // request is still taken only from that launch's signed start_param (the
  // shared, already-resolved telegramLaunch()), never from the URL.
  useEffect(() => {
    if (launchConsumed) return;
    launchConsumed = true;
    void telegramLaunch().then((r) => {
      if (r.state === "verified") setLaunch(tonConnectLaunchFromSignedStartParam(r.startParam));
    });
  }, []);
  const [wallet, setWallet] = useState<Wallet>({ kind: "loading" });
  const [sessions, setSessions] = useState<TonConnectSession[]>([]);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [pendingConnect, setPendingConnect] = useState<PendingConnect | null>(null);
  const [pendingTx, setPendingTx] = useState<PendingTx | null>(null);
  const [pendingSign, setPendingSign] = useState<PendingSign | null>(null);
  const [busy, setBusy] = useState(false);
  // A failed connect stays on screen until dismissed: a 2-second toast read as "nothing happened".
  const [connectError, setConnectError] = useState<string | null>(null);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const queue = useRef<{ walletClientId: string; rpc: TonConnectRpc }[]>([]);
  const pumping = useRef(false);
  const activeApproval = useRef(0);
  const reservedApprovals = useRef(0);
  // Whole-list persist is serialized globally with the snapshot read inside
  // the chain: two sessions accepting at once must not last-writer-wins
  // each other's lastRpcId advance (or resurrect a disconnected session).
  const persistSerial = useRef(createKeyedSerialChain());
  const stateVersion = useRef(0);
  // Acceptance (freshness check -> persist -> queue/refuse) is serialized
  // per session: a duplicate delivery re-reads lastRpcId after the first
  // persist lands and drops, instead of queueing a second approval.
  const acceptSerial = useRef(createKeyedSerialChain());
  const handled = useRef(false);

  /* Wallet state, from the one session every screen reads. */
  useEffect(() => {
    let live = true;
    let off: (() => void) | undefined;
    let seq = 0;
    void loadMainnet().then((m) => {
      const sync = () => {
        const mine = ++seq;
        void m.getMultichainAddresses().then((r) => {
          if (!live || mine !== seq) return;
          const active = m.readActiveWallet();
          if (r.kind === "ok" && active) setWallet({ kind: "ok", sol: active.address, ton: r.addresses.ton });
          else setWallet({ kind: r.kind === "no-phrase" ? "no-phrase" : "locked" });
        }, () => live && mine === seq && setWallet({ kind: "locked" }));
      };
      sync();
      off = m.onSessionChange(sync);
    });
    return () => { live = false; off?.(); };
  }, []);

  /* Sealed sessions, only while unlocked. The apps list can disconnect one under us. */
  useEffect(() => {
    if (wallet.kind !== "ok") { setSessions([]); setLoadedFor(null); return; }
    let live = true;
    const load = () => {
      const version = stateVersion.current;
      void loadTonConnectSessions().then((s) => {
        // A persist that landed while this decrypt was in flight is fresher.
        if (live && stateVersion.current === version) { setSessions(s); setLoadedFor(wallet.sol); }
      });
    };
    load();
    window.addEventListener(TON_CONNECT_SESSIONS_EVENT, load);
    return () => { live = false; window.removeEventListener(TON_CONNECT_SESSIONS_EVENT, load); };
  }, [wallet]);

  function persist(update: (current: TonConnectSession[]) => TonConnectSession[]) {
    return persistSerial.current("sessions", async () => {
      stateVersion.current++;
      const kept = await saveTonConnectSessions(update(sessionsRef.current));
      sessionsRef.current = kept;
      setSessions(kept);
      stateVersion.current++;
      return kept;
    });
  }
  const currentSessions = () => {
    const w = walletRef.current;
    return w.kind === "ok" ? sessionsRef.current.filter((s) => s.solAddress === w.sol && s.tonAddress === w.ton) : [];
  };

  /* ---- RPC queue: one approval at a time ---- */
  async function handleRpc(walletClientId: string, rpc: TonConnectRpc) {
    const session = currentSessions().find((s) => s.walletClientId === walletClientId);
    if (!session) return;
    const reply = (value: unknown) => postSessionMessage(session, value).catch(() => {});
    if (rpc.method === "disconnect") {
      queue.current = queue.current.filter((q) => q.walletClientId !== walletClientId);
      await persist((cur) => cur.filter((s) => s.walletClientId !== walletClientId));
      await reply(rpcResult(rpc.id, {}));
      setToast(`${session.manifest.name} disconnected`);
      return;
    }
    if (rpc.method === "signData") {
      let request: TonConnectSignDataRequest;
      let domain: string;
      try {
        request = parseSignData(rpc.params, session.tonAddress);
        // The domain bound into the signature must be PROVEN: the host that served the
        // session manifest, exactly the domain it claims. A cross-host or pre-check
        // session gets no text signature at all (reconnecting a same-host app fixes it).
        const proven = tonConnectIdentity(session.manifest, session.manifestFinalUrl).signingDomain;
        if (!proven) throw new TonConnectError(400, TON_CONNECT_UNPROVEN_DOMAIN);
        domain = proven;
      } catch (e) {
        await reply(rpcError(rpc.id, errCode(e) || 1, errMsg(e)));
        setToast(errMsg(e));
        return;
      }
      const approved = await new Promise<boolean>((decide) => {
        setPendingSign({ session, request, domain, phase: "review", decide });
      });
      if (!approved) {
        setPendingSign(null);
        await reply(rpcError(rpc.id, 300, "Declined in SolPortal."));
        return;
      }
      setPendingSign((p) => (p ? { ...p, phase: "signing" } : p));
      try {
        // The session may have been disconnected (or the wallet switched) under the sheet.
        if (!currentSessions().some((x) => x.walletClientId === walletClientId))
          throw new TonConnectError(100, "That app is no longer connected to this wallet. Nothing was signed.");
        const signed = await (await loadMainnet()).signTonConnectText({
          domain, text: request.text, timestamp: Math.floor(Date.now() / 1000), expectedAddress: session.tonAddress,
        });
        await reply(rpcResult(rpc.id, { ...signed, payload: request.payload }));
        setToast("Text signed. No funds moved.");
      } catch (e) {
        await reply(rpcError(rpc.id, errCode(e), errMsg(e)));
        setToast(errMsg(e));
      } finally { setPendingSign(null); }
      return;
    }
    if (rpc.method !== "sendTransaction") {
      await reply(rpcError(rpc.id, 400, "SolPortal beta doesn't do that yet. Plain GRAM, comments, USDT transfers and plain-text signing only."));
      return;
    }
    let request: TonConnectTxRequest;
    let decoded: DecodedTonConnectMessage[];
    try {
      request = parseSendTransaction(rpc.params, session.tonAddress);
      const usdt = request.messages.some((m) => m.payload) ? await readUsdt(session.tonAddress) : null;
      decoded = await (await loadMainnet()).decodeTonConnectMessages(request.messages, {
        ownAddress: session.tonAddress,
        usdtJettonWallet: usdt?.jettonWallet ?? null,
      });
    } catch (e) {
      await reply(rpcError(rpc.id, errCode(e) || 1, errMsg(e)));
      setToast(errMsg(e));
      return;
    }
    const approved = await new Promise<boolean>((decide) => {
      setPendingTx({ session, request, decoded, phase: "review", note: null, decide, close: () => {} });
    });
    if (!approved) {
      setPendingTx(null);
      await reply(rpcError(rpc.id, 300, "Declined in SolPortal."));
      return;
    }
    setPendingTx((p) => (p ? { ...p, phase: "sending" } : p));
    let note: string;
    try {
      // Disconnect now bypasses the queue, so it can land under this sheet:
      // a disconnected session must not sign (same recheck as signData).
      if (!currentSessions().some((x) => x.walletClientId === walletClientId))
        throw new TonConnectError(100, "That app is no longer connected to this wallet. Nothing was sent.");
      const { boc, outcome } = await executeTonConnectTx({ tonAddress: session.tonAddress, request, decoded });
      await reply(rpcResult(rpc.id, boc));
      note = outcome === "accepted"
        ? "Sent. The app has the transaction; check Recent activity for it landing."
        : "The network didn't answer clearly. This may have gone through — check Recent activity before asking the app to try again. SolPortal will not resend it.";
    } catch (e) {
      await reply(rpcError(rpc.id, errCode(e), errMsg(e)));
      note = errMsg(e);
    }
    await new Promise<void>((close) => setPendingTx((p) => (p ? { ...p, phase: "done", note, close } : p)));
    setPendingTx(null);
  }

  function pump() {
    if (pumping.current) return;
    pumping.current = true;
    void (async () => {
      try {
        for (;;) {
          const item = queue.current.shift();
          if (!item) break;
          activeApproval.current++;
          try { await handleRpc(item.walletClientId, item.rpc); } catch { /* sheet errors reply inside */ }
          activeApproval.current--;
        }
      } finally { pumping.current = false; }
    })();
  }

  /* Bridge subscriptions for the unlocked wallet's sessions (capped by the session cap). */
  const subKey = wallet.kind === "ok" && loadedFor === wallet.sol
    ? sessions.filter((s) => s.solAddress === wallet.sol && s.tonAddress === wallet.ton).map((s) => s.walletClientId).join(",")
    : "";
  useEffect(() => {
    if (!subKey) return;
    const closes = subKey.split(",").flatMap((id) => {
      const session = sessionsRef.current.find((s) => s.walletClientId === id);
      if (!session) return [];
      return [subscribeTonConnectSession(session, (value, lastEventId) => {
        const rpc = parseTonConnectRpc(value);
        if (!rpc) return;
        void acceptSerial.current(id, async () => {
          const live = sessionsRef.current.find((s) => s.walletClientId === id);
          if (!live) return;
          const decision = tonConnectRpcAcceptance({
            lastRpcId: live.lastRpcId, rpc,
            pendingApprovals: queue.current.length + activeApproval.current + reservedApprovals.current,
          });
          if (decision === "drop") return; // replay or stale: never a second approval
          // Reserve the cap slot synchronously, before the persist await, so
          // concurrent sessions cannot all read the same pending count.
          if (decision === "queue") reservedApprovals.current++;
          // Persist the id when accepted for processing, before any sheet: a redelivery
          // after a crash or reconnect must never become a second approval. Refusals
          // persist too (retry means a new id); a persist failure queues nothing and
          // does not advance the id in memory, so redelivery may retry once.
          try {
            await persist((cur) => cur.map((s) => s.walletClientId === id
              ? { ...s, lastRpcId: rpc.id, lastEventId: lastEventId ?? s.lastEventId, lastUsedAt: Date.now() } : s));
          } catch (e) {
            if (decision === "queue") reservedApprovals.current--;
            throw e;
          }
          const reply = (v: unknown) => postSessionMessage(live, v).catch(() => {});
          if (decision === "disconnect") {
            // Never capped, never queued behind approval sheets. Removal
            // lands before the reply, and its queued approvals are purged
            // so they stop holding cap slots.
            queue.current = queue.current.filter((q) => q.walletClientId !== id);
            await persist((cur) => cur.filter((s) => s.walletClientId !== id));
            await reply(rpcResult(rpc.id, {}));
            setToast(`${live.manifest.name} disconnected`);
          } else if (decision === "refuse-busy") {
            await reply(rpcError(rpc.id, 0, "Too many requests. Nothing was sent."));
          } else if (decision === "refuse-unsupported") {
            await reply(rpcError(rpc.id, 400, "SolPortal beta doesn't do that yet. Plain GRAM, comments, USDT transfers and plain-text signing only."));
          } else {
            queue.current.push({ walletClientId: id, rpc });
            reservedApprovals.current--;
            pump();
          }
        }).catch(() => {});
      })];
    });
    return () => closes.forEach((c) => c());
    // pump/persist read refs; resubscribing on every render would churn the bridge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subKey]);

  /* ---- the launch ---- */
  useEffect(() => {
    if (!launch || handled.current) return;
    const step = tonConnectLaunchStep(launch, wallet.kind, wallet.kind === "ok" && loadedFor === wallet.sol);
    if (step === "wait") return; // locked or loading: keep the request, unlock sheet below, then resume
    if (launch.kind === "error") {
      handled.current = true;
      if (launch.dAppId) {
        const kp = newTonConnectKeyPair();
        void postTonConnectMessage({ walletClientId: kp.clientId, secretKey: kp.secretKey, dAppId: launch.dAppId, value: connectErrorEvent(TON_CONNECT_FIRST_EVENT_ID, launch.code, launch.message) }).catch(() => {});
      }
      setConnectError(launch.message);
      setLaunch(null);
      return;
    }
    if (step === "no-phrase") {
      handled.current = true;
      const kp = newTonConnectKeyPair();
      const message = "TON needs a recovery-phrase wallet. This private-key wallet has no TON key.";
      if (launch.kind === "connect")
        void postTonConnectMessage({ walletClientId: kp.clientId, secretKey: kp.secretKey, dAppId: launch.dAppId, value: connectErrorEvent(TON_CONNECT_FIRST_EVENT_ID, 400, message) }).catch(() => {});
      setConnectError(message);
      setLaunch(null);
      return;
    }
    if (wallet.kind !== "ok") return;
    handled.current = true;
    if (launch.kind === "open") {
      if (!currentSessions().some((s) => s.dAppId === launch.dAppId))
        setToast("That app isn't connected to this wallet. Connect it from the app first.");
      setLaunch(null); // connected: the bridge subscription delivers anything queued
      return;
    }
    const keyPair = newTonConnectKeyPair();
    void fetchManifest(launch.request.manifestUrl).then(
      ({ manifest, finalUrl }) => setPendingConnect({ dAppId: launch.dAppId, proofPayload: launch.request.proofPayload, unknownItems: launch.request.unknownItems, manifestUrl: launch.request.manifestUrl, manifestFinalUrl: finalUrl, manifest, keyPair }),
      (e: unknown) => {
        void postTonConnectMessage({ walletClientId: keyPair.clientId, secretKey: keyPair.secretKey, dAppId: launch.dAppId, value: connectErrorEvent(TON_CONNECT_FIRST_EVENT_ID, errCode(e) || 2, errWire(e)) }).catch(() => {});
        setConnectError(errMsg(e));
      },
    ).finally(() => setLaunch(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launch, wallet, loadedFor]);

  async function approveConnect() {
    const p = pendingConnect;
    if (!p || busy || wallet.kind !== "ok") return;
    setBusy(true);
    try {
      const m = await loadMainnet();
      const account = await m.tonConnectAccount();
      if (account.friendly !== wallet.ton || account.solAddress !== wallet.sol) throw new Error("The wallet changed. Nothing was connected.");
      // A login proof is signed ONLY for a proven domain (final manifest host = claimed
      // host). An unproven manifest can still connect; its ton_proof item is a 400 error.
      const signingDomain = tonConnectIdentity(p.manifest, p.manifestFinalUrl).signingDomain;
      const proof = p.proofPayload !== null && signingDomain
        ? await m.signTonProof({ domain: signingDomain, payload: p.proofPayload, timestamp: Math.floor(Date.now() / 1000) })
        : null;
      const proofError = p.proofPayload !== null && !signingDomain ? TON_CONNECT_UNPROVEN_DOMAIN : null;
      const othersOf = (cur: TonConnectSession[]) => cur.filter((s) => s.dAppId !== p.dAppId && !(s.solAddress === wallet.sol && s.tonAddress === wallet.ton && s.manifestUrl === p.manifestUrl));
      if (othersOf(sessionsRef.current).length >= TON_CONNECT_MAX_SESSIONS) throw new TonConnectError(0, `SolPortal beta keeps at most ${TON_CONNECT_MAX_SESSIONS} connected apps. Disconnect one first.`);
      const session: TonConnectSession = {
        v: 1, walletClientId: p.keyPair.clientId, sessionSecretB64: b64Of(p.keyPair.secretKey), dAppId: p.dAppId,
        manifestUrl: p.manifestUrl, manifestFinalUrl: p.manifestFinalUrl, manifest: p.manifest, solAddress: wallet.sol, tonAddress: wallet.ton,
        lastRpcId: null, nextEventId: TON_CONNECT_FIRST_EVENT_ID + 1, lastEventId: null, createdAt: Date.now(), lastUsedAt: Date.now(),
      };
      await persist((cur) => [...othersOf(cur), session]);
      const platform = tonConnectPlatform(new URLSearchParams(window.location.hash.replace(/^#/, "")).get("tgWebAppPlatform"));
      try {
        await postSessionMessage(session, buildConnectEvent({ id: TON_CONNECT_FIRST_EVENT_ID, account, proof, proofError, unknownItems: p.unknownItems, platform }));
      } catch (e) {
        await persist((cur) => cur.filter((s) => s.walletClientId !== session.walletClientId));
        throw e;
      }
      setPendingConnect(null);
      setToast(`${p.manifest.name} connected`);
    } catch (e) {
      setToast(errMsg(e));
    } finally { setBusy(false); }
  }

  function declineConnect() {
    if (busy) return; // Connecting: a backdrop/Close must not decline a connect already persisting/posting.
    const p = pendingConnect;
    setPendingConnect(null);
    if (p) void postTonConnectMessage({ walletClientId: p.keyPair.clientId, secretKey: p.keyPair.secretKey, dAppId: p.dAppId, value: connectErrorEvent(TON_CONNECT_FIRST_EVENT_ID, 300, "Declined in SolPortal.") }).catch(() => {});
  }

  if (connectError) {
    return (
      <Overlay label="TON Connect failed" surface="plain" onClose={() => setConnectError(null)}>
        <SectionLabel>TON Connect</SectionLabel>
        <p className="mt-2 text-sm text-pretty text-fg">{connectError}</p>
        <p className="mt-2 text-xs text-pretty text-muted">No wallet details were shared. Go back to the app and tap Connect again.</p>
        <PrimaryButton className="mt-4" onClick={() => setConnectError(null)}>Done</PrimaryButton>
      </Overlay>
    );
  }
  if (launch && launch.kind !== "error" && wallet.kind === "locked") {
    return (
      <Overlay label="Unlock for TON Connect" surface="plain" onClose={() => { handled.current = true; setLaunch(null); }}>
        <SectionLabel>TON Connect</SectionLabel>
        <p className="mt-2 text-sm text-pretty text-fg">An app is asking for this wallet. Unlock to see exactly what it wants — nothing is shared or sent until you approve it.</p>
        <MainnetUnlock variant="page" purpose="see the TON Connect request" />
      </Overlay>
    );
  }
  if (pendingConnect) {
    const p = pendingConnect;
    const identity = tonConnectIdentity(p.manifest, p.manifestFinalUrl);
    return (
      <Overlay label={`Connect ${p.manifest.name}`} surface="plain" onClose={() => { if (!busy) declineConnect(); }}>
        <SectionLabel>TON Connect</SectionLabel>
        <AppIdentity manifest={p.manifest} manifestUrl={p.manifestUrl} manifestFinalUrl={p.manifestFinalUrl} />
        <Engraved className="mt-4">
          <p className="text-sm text-pretty">This app will see your TON address and public key{p.proofPayload !== null && identity.signingDomain ? `, plus a signed login proof for ${identity.signingDomain}` : ""}. Never your recovery phrase, password or keys. It can ask for transactions{identity.signingDomain ? " or a plain-text signature" : ""} later; each one needs your approval here.</p>
          {p.proofPayload !== null && !identity.signingDomain ? <p className="mt-2 text-sm text-pretty text-[#e0b86a]">It asked for a signed login proof. SolPortal will NOT sign one: its domain isn't proven.</p> : null}
          <p className="mt-2 font-mono text-xs break-all text-muted">{wallet.kind === "ok" ? wallet.ton : ""}</p>
        </Engraved>
        <p className="mt-3 text-xs text-pretty text-muted">Check that host is the app you meant, and that you started this request in that app. A link someone sent you can point at a real app's manifest.</p>
        <p className="mt-2 text-xs text-pretty text-muted">Open beta, not independently audited. Beta caps: at most 4 messages, 75 GRAM and 50 USDT per transaction, plain GRAM, comments, address-checked contract setup and USDT transfers only — no contract calls.</p>
        <PrimaryButton className="mt-4" disabled={busy} onClick={() => void approveConnect()}>{busy ? "Connecting…" : "Connect"}</PrimaryButton>
        <GhostButton className="mt-2" disabled={busy} onClick={declineConnect}>Decline</GhostButton>
      </Overlay>
    );
  }
  if (pendingTx) {
    const p = pendingTx;
    const total = p.decoded.reduce((n, m) => n + m.amountNano, 0n);
    return (
      <Overlay
        label={`Transaction from ${p.session.manifest.name}`}
        surface="plain"
        onClose={() => { if (p.phase === "review") p.decide(false); else if (p.phase === "done") p.close(); }}
      >
        <SectionLabel>TON Connect · mainnet</SectionLabel>
        <AppIdentity manifest={p.session.manifest} manifestUrl={p.session.manifestUrl} manifestFinalUrl={p.session.manifestFinalUrl} />
        <ul className="mt-4 space-y-3">
          {p.decoded.map((m, i) => (
            <li key={i} className="rounded-card border border-line bg-surface px-4 py-3">
              <p className="text-base font-semibold tabular-nums">
                {m.usdt ? `${formatUsdt(m.usdt.units.toString())} USDT` : `${formatTon(m.amountNano.toString())} GRAM`}
              </p>
              <p className="mt-1 text-xs text-muted">To{!m.usdt && tonAddressIdentity(m.address) === tonAddressIdentity(p.session.tonAddress) ? " — your own wallet (the GRAM comes back here; you pay the network fee)" : ""}</p>
              <p className="font-mono text-xs break-all">{m.usdt ? m.usdt.recipient : m.address}</p>
              {m.usdt ? (
                <div className="mt-2 space-y-1">
                  {usdtTonSheetLines({ attachedNano: m.amountNano, forwardNano: m.usdt.forwardNano, response: m.usdt.response }).map((line) => (
                    <p key={line} className="text-xs text-pretty break-all text-muted">{line}</p>
                  ))}
                  <p className="font-mono text-[11px] break-all text-muted">via your USDT wallet {m.address}</p>
                </div>
              ) : null}
              {m.comment ? <p className="mt-2 text-sm text-pretty">Comment (public): “{m.comment}”</p> : null}
              {m.deploysContract ? <p className="mt-2 text-sm text-pretty text-[#e0b86a]">This also sets up a contract at the address above. SolPortal checked it belongs to that address, but can’t verify what the contract does.</p> : null}
              {!m.bounce ? <p className="mt-1 text-xs text-[#e0b86a]">Non-bounceable address: if this account can't take it, the GRAM is not returned.</p> : null}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm">Total <span className="font-semibold tabular-nums">{formatTon(total.toString())} GRAM</span> plus the network fee (refused if the estimate is unusually high).</p>
        <p className="mt-1 text-xs text-pretty text-muted">
          {p.request.validUntil ? `The app's request expires ${new Date(p.request.validUntil * 1000).toLocaleTimeString()}. ` : ""}
          SolPortal signs for at most 15 minutes. Sends are final. Open beta caps apply: 75 GRAM and 50 USDT per transaction.
        </p>
        {p.phase === "done" ? (
          <>
            <p className="mt-3 text-sm text-pretty text-fg">{p.note}</p>
            <PrimaryButton className="mt-4" onClick={p.close}>Done</PrimaryButton>
          </>
        ) : (
          <>
            <PrimaryButton className="mt-4" disabled={p.phase === "sending"} onClick={() => p.decide(true)}>{p.phase === "sending" ? "Sending…" : "Approve and send"}</PrimaryButton>
            <GhostButton className="mt-2" disabled={p.phase === "sending"} onClick={() => p.decide(false)}>Decline</GhostButton>
          </>
        )}
      </Overlay>
    );
  }
  if (pendingSign) {
    const p = pendingSign;
    return (
      <Overlay
        label={`Sign text for ${p.session.manifest.name}`}
        surface="plain"
        onClose={() => { if (p.phase === "review") p.decide(false); }}
      >
        <SectionLabel>TON Connect · sign text · mainnet</SectionLabel>
        <AppIdentity manifest={p.session.manifest} manifestUrl={p.session.manifestUrl} manifestFinalUrl={p.session.manifestFinalUrl} />
        <p className="mt-4 text-sm text-pretty">This app asks you to sign exactly this text — all of it, nothing trimmed:</p>
        <pre className="mt-2 rounded-card border border-line bg-surface px-4 py-3 font-mono text-sm break-all whitespace-pre-wrap">{p.request.text}</pre>
        <p className="mt-3 font-mono text-xs break-all text-muted">Wallet {p.session.tonAddress}</p>
        <p className="mt-2 text-xs text-pretty text-muted">
          A signature only: no funds move and no transaction is sent. But a signature can prove
          you agreed to something off-chain — a login, a confirmation, a change to an account —
          so only sign text you understand, for {p.domain}. The signature is bound to this
          wallet, that domain and the time you approve it.
        </p>
        <PrimaryButton className="mt-4" disabled={p.phase === "signing"} onClick={() => p.decide(true)}>{p.phase === "signing" ? "Signing…" : "Sign this text"}</PrimaryButton>
        <GhostButton className="mt-2" disabled={p.phase === "signing"} onClick={() => p.decide(false)}>Decline</GhostButton>
      </Overlay>
    );
  }
  return null;
}

/**
 * Name and icon are manifest claims; the host that served the manifest is the identity.
 * It is shown big on every sheet, and an unproven claim says so in gold, not a footnote.
 */
function AppIdentity({ manifest, manifestUrl, manifestFinalUrl }: { manifest: TonConnectManifest; manifestUrl: string; manifestFinalUrl?: string }) {
  const identity = tonConnectIdentity(manifest, manifestFinalUrl);
  const realHost = identity.manifestHost ?? hostOf(manifestUrl);
  return (
    <>
      <div className="mt-3 flex items-center gap-3">
        <AppIcon src={manifest.iconUrl} name={manifest.name} />
        <span className="min-w-0">
          <span className="block truncate text-lg font-semibold">{manifest.name}</span>
          <span className="block text-base font-semibold break-all">{realHost}</span>
        </span>
      </div>
      {identity.signingDomain ? (
        <p className="mt-2 text-xs text-pretty text-muted">Domain proven: {identity.signingDomain} served this app's manifest itself.</p>
      ) : (
        <p className="mt-2 rounded-card border border-[#e0b86a]/50 px-3 py-2 text-sm text-pretty text-[#e0b86a]">
          Unverified app. {identity.manifestHost ? `Its manifest was served by ${identity.manifestHost}` : "This session connected before domain checks"}, but it claims to be {identity.claimedHost}. The name and icon are not proven — anyone can copy those. Login proofs and text signing are refused; only continue if you expected this from {realHost}.
        </p>
      )}
    </>
  );
}

function AppIcon({ src: rawSrc, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const src = privateImageSrc(rawSrc);
  if (failed || !src)
    return <span className="grid size-11 shrink-0 place-items-center rounded-full border border-[#e0b86a]/40 font-mono text-accent">{name.slice(0, 1)}</span>;
  return <img src={src} referrerPolicy="no-referrer" alt="" className="size-11 shrink-0 rounded-full border border-line object-cover" onError={() => setFailed(true)} />;
}

export default TonConnectHost;
