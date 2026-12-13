// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Connected TON apps, on TON Home. Sessions are sealed under the master key, so this only
 * ever renders for the unlocked wallet it was given. Disconnect tells the app over the
 * bridge (best effort) and erases the session either way.
 */
import { useEffect, useState } from "react";
import { SectionLabel } from "@/components/vela/ui";
import { useVela } from "@/lib/vela/store";
import { disconnectEvent, tonConnectIdentity, type TonConnectSession } from "@/lib/vela/ton-connect";
import { TON_CONNECT_SESSIONS_EVENT, loadTonConnectSessions, postSessionMessage, saveTonConnectSessions } from "@/lib/vela/ton-connect-client";

export function TonConnectApps({ solAddress, tonAddress }: { solAddress: string; tonAddress: string }) {
  const setToast = useVela((s) => s.setToast);
  const [sessions, setSessions] = useState<TonConnectSession[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = () => void loadTonConnectSessions().then((s) => live && setSessions(s));
    load();
    window.addEventListener(TON_CONNECT_SESSIONS_EVENT, load);
    return () => { live = false; window.removeEventListener(TON_CONNECT_SESSIONS_EVENT, load); };
  }, [solAddress, tonAddress]);

  const mine = sessions.filter((s) => s.solAddress === solAddress && s.tonAddress === tonAddress);
  if (!mine.length) return null;

  async function disconnect(session: TonConnectSession) {
    setBusy(session.walletClientId);
    try {
      await postSessionMessage(session, disconnectEvent(session.nextEventId)).catch(() => {});
      const all = await loadTonConnectSessions();
      setSessions(await saveTonConnectSessions(all.filter((s) => s.walletClientId !== session.walletClientId)));
      setToast(`${session.manifest.name} disconnected`);
    } finally { setBusy(null); }
  }

  return (
    <div className="mt-6" data-testid="ton-connect-apps">
      <SectionLabel>Connected TON apps</SectionLabel>
      <ul className="mt-3 divide-y divide-line rounded-card border border-line bg-surface">
        {mine.map((s) => (
          <li key={s.walletClientId} className="flex min-h-14 items-center gap-3 px-4 py-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{s.manifest.name}</span>
              <span className="block truncate text-xs text-muted">{(() => { const i = tonConnectIdentity(s.manifest, s.manifestFinalUrl); return i.signingDomain ?? `${i.manifestHost ?? s.manifestUrl} · unverified (claims ${i.claimedHost})`; })()}</span>
            </span>
            <button
              type="button"
              disabled={busy === s.walletClientId}
              onClick={() => void disconnect(s)}
              className="min-h-10 shrink-0 rounded-control border border-line px-3 text-sm font-medium disabled:opacity-40"
            >
              Disconnect
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-pretty text-muted">Apps can ask for transactions; each one still needs your approval. Beta caps: 75 GRAM and 50 USDT per transaction.</p>
    </div>
  );
}
