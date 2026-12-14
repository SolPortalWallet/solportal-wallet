// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Copy, Images, ScanLine } from "lucide-react";
import { balanceCardAmountClass } from "@/lib/vela/card-skins";
import { copyTextNow } from "@/lib/vela/copy-text";
import { formatTon, friendlyTonAddress, isValidTonAddress, parseClientTonTxs, type TonTx } from "@/lib/vela/ton-parse";
import { PasteAddressButton, PublicAddress } from "@/components/vela/address-actions";
import { engravedGoldButton } from "@/components/vela/ui";
import { formatXrayAmount, formatXrayExact, parseClientTonXray, type TonXrayReply } from "@/lib/vela/ton-xray";

const card = "rounded-[1.375rem] border-2 border-[#e0b86a]/55 bg-[#120e08]/95 p-5 shadow-[0_0_0_1px_rgba(0,0,0,.8),inset_0_1px_0_rgba(246,222,162,.18)]";
const stateLabel = { active: "Active", uninitialized: "Not deployed yet", frozen: "Frozen" } as const;

export function TonXrayView() {
  const [address, setAddress] = useState("");
  const [result, setResult] = useState<TonXrayReply | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [txs, setTxs] = useState<TonTx[] | null | undefined>(undefined);
  const [txBusy, setTxBusy] = useState(false);
  const [artOk, setArtOk] = useState(true);

  const run = useCallback(async (value: string) => {
    const a = value.trim();
    if (!isValidTonAddress(a)) { setError("Paste a full mainnet TON address (UQ…, EQ… or raw 0:…)."); return; }
    setBusy(true); setError(""); setResult(null); setTxs(undefined);
    try {
      const r = await fetch(`/api/ton-xray?address=${encodeURIComponent(a)}`);
      const b: unknown = await r.json().catch(() => null);
      if (!r.ok) throw new Error((b as { error?: string } | null)?.error || "TON X-ray is unavailable right now.");
      const parsed = parseClientTonXray(b);
      if (!parsed) throw new Error("TON X-ray is unavailable right now.");
      setResult(parsed);
      history.replaceState(null, "", `/ton-xray?address=${encodeURIComponent(parsed.address)}`);
    } catch (e) { setError(e instanceof Error ? e.message : "TON X-ray is unavailable right now."); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => { const a = new URLSearchParams(location.search).get("address"); if (a) { setAddress(a); void run(a); } }, [run]);

  const loadActivity = async () => {
    if (!result) return;
    setTxBusy(true);
    try {
      const r = await fetch(`/api/ton-xray?address=${encodeURIComponent(result.address)}&detail=activity`);
      setTxs(r.ok ? parseClientTonTxs(await r.json().catch(() => null)) : null);
    } catch { setTxs(null); } finally { setTxBusy(false); }
  };

  const gramExact = result?.account ? formatTon(result.account.balanceNano) : null;
  const gram = gramExact ? `${formatXrayAmount(gramExact)} GRAM` : "— GRAM";
  return <main className="mx-auto min-h-screen w-full max-w-lg bg-black px-4 pt-5 pb-12 text-fg">
    <button type="button" onClick={() => history.length > 1 ? history.back() : location.assign("/")} className="flex min-h-11 items-center gap-2 font-bold text-accent"><ArrowLeft className="size-5" />Back</button>
    <div className="mt-3 text-center"><img src="/solportal-mark.jpg" alt="SolPortal" className="mx-auto size-24 rounded-3xl border-2 border-[#e0b86a] object-cover" />
      <h1 className="mt-4 text-4xl font-black tracking-tight">TON X-ray</h1>
      <p className="mt-2 font-semibold text-muted">Any TON address, read-only. Nothing to connect.</p></div>
    <form className={`${card} mt-6`} onSubmit={(e) => { e.preventDefault(); void run(address); }}>
      <div className="flex items-center justify-between gap-3"><label className="font-extrabold" htmlFor="ton-xray-address">TON address</label><PasteAddressButton onPaste={(v) => { setAddress(v); setError(""); }} onError={setError} /></div>
      <input id="ton-xray-address" value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" spellCheck={false} placeholder="UQ… or EQ…" className="mt-3 h-14 w-full rounded-xl border-2 border-[#e0b86a]/60 bg-black px-3 font-mono text-sm outline-none focus:border-[#e0b86a]" />
      <button disabled={busy} className={`mt-3 flex w-full items-center justify-center gap-2 rounded-xl py-3 ${engravedGoldButton}`}><ScanLine /> {busy ? "Reading TON…" : "X-ray this address"}</button>
      {error ? <p role="alert" className="mt-3 font-semibold text-red-300">{error}</p> : null}
    </form>

    {result ? <div className="mt-6 space-y-5">
      <section className="relative overflow-hidden rounded-[1.375rem] border-2 border-[#e0b86a]/70 bg-[#120e08] p-5 shadow-[0_0_24px_rgba(224,184,106,.18),inset_0_1px_0_rgba(246,222,162,.25)]">
        {artOk ? <img src="/skins/portal-dragon.webp" alt="" onError={() => setArtOk(false)} className="absolute inset-0 h-full w-full object-cover opacity-55" /> : null}
        <div className="absolute inset-0 bg-gradient-to-t from-black via-black/70 to-black/25" />
        <div className="relative">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-black tracking-widest text-[#e0b86a]">TON X-RAY</p>
            <span className="rounded-full border border-[#e0b86a]/60 bg-black/70 px-3 py-1 text-xs font-black">{result.account ? stateLabel[result.account.state] : "Unknown"}</span>
          </div>
          <p className={`mt-8 text-4xl font-black tracking-tight break-all ${balanceCardAmountClass(gram)}`}>{gram}</p>
          <p className="mt-1 text-sm font-semibold text-muted break-all">{gramExact ? `Exact: ${formatXrayExact(gramExact)} GRAM · Toncenter` : "Balance Unknown right now — not zero"}</p>
          <p className="mt-5 font-mono text-xs break-all">{result.address}</p>
          <button type="button" onClick={() => void copyTextNow(result.address).then(setCopied)} className="mt-2 flex min-h-11 items-center gap-2 font-bold text-[#e0b86a]"><Copy className="size-4" />{copied ? "Copied" : "Copy address"}</button>
          <p className="text-xs font-semibold text-muted">Read-only · nothing to connect. This may be a contract, pool or exchange address, not a personal wallet.</p>
        </div>
      </section>

      {(!result.account || !result.jettons) ? <section className={card}>
        <p className="font-semibold">Part of this read is Unknown right now. Missing data is never shown as zero.</p>
        <button type="button" disabled={busy} onClick={() => void run(result.address)} className="mt-3 min-h-11 font-black text-[#e0b86a]">Try again</button>
      </section> : null}

      <section className={card}>
        <h2 className="text-xl font-extrabold">Known coins</h2>
        <p className="mt-1 text-sm text-muted">Matched by pinned contract, amounts from the Toncenter indexer.</p>
        {!result.jettons ? <p className="mt-3 font-semibold">Unknown right now.</p>
        : result.jettons.known.length ? <ul className="mt-3 divide-y divide-[#e0b86a]/20">
            {result.jettons.known.map((r) => <li key={r.id} className="py-3">
              <a className="block" href={`/jetton-check?address=${encodeURIComponent(r.master)}`}>
                <span className="flex flex-wrap items-baseline justify-between gap-x-3"><strong>{r.symbol}</strong><span className="font-black break-all">{formatXrayAmount(r.amount)}</span></span>
                <span className="text-sm text-muted">{r.name}</span>
                {formatXrayAmount(r.amount).startsWith("≈") ? <span className="block text-xs font-semibold text-muted break-all">Exact: {formatXrayExact(r.amount)}</span> : null}
                </a><PublicAddress address={r.master} label="token contract" className="mt-1" /></li>)}
          </ul>
        : <p className="mt-3 font-semibold">{result.jettons.truncated ? "None in the first 100 token wallets read — there may be more." : "No pinned coins in this read."}</p>}
      </section>

      <section className={card}>
        <h2 className="text-xl font-extrabold">Other tokens — unverified</h2>
        <p className="mt-1 text-sm text-muted">Anyone can create a token with any name, including a fake USDT. The contract is the only identity, and amounts are exact raw units, because a token can lie about its decimals.</p>
        {!result.jettons ? <p className="mt-3 font-semibold">Unknown right now.</p> : <>
          <p className="mt-3 font-bold">{result.jettons.otherTotal} found{result.jettons.scamFlagged ? ` · ${result.jettons.scamFlagged} flagged as scam by the indexer` : ""}{result.jettons.truncated ? " · first 100 token wallets only, list may be incomplete" : ""}{result.jettons.otherTotal > result.jettons.other.length ? ` · showing ${result.jettons.other.length}` : ""}</p>
          <ul className="mt-2 divide-y divide-[#e0b86a]/20">
            {result.jettons.other.map((r) => { const friendly = friendlyTonAddress(r.master); return <li key={r.master} className="py-3">
              <strong className="block break-words">{r.symbol ?? r.name ?? "Unnamed token"}</strong>
              {r.symbol && r.name && r.name !== r.symbol ? <span className="block text-sm text-muted break-words">{r.name}</span> : null}
              <span className="block font-bold break-all">{formatXrayExact(r.units)} <span className="text-xs font-semibold text-muted">raw units</span></span>
              {r.indexerScam ? <span className="block text-sm font-black text-red-300">Flagged as scam by the indexer</span> : null}
              <PublicAddress address={r.master} label="token contract" className="mt-1" />
              {friendly ? <a className="mt-1 inline-flex min-h-11 items-center font-bold text-[#e0b86a]" href={`/jetton-check?address=${encodeURIComponent(friendly)}`}>Jetton Check</a> : null}
            </li>; })}
          </ul></>}
      </section>

      <section className={card}>
        <h2 className="text-xl font-extrabold">Activity</h2>
        {txs === undefined ? <button type="button" disabled={txBusy} onClick={() => void loadActivity()} className="mt-3 min-h-11 font-black text-[#e0b86a] disabled:opacity-60">{txBusy ? "Loading…" : "Show latest 20"}</button>
        : txs === null ? <><p className="mt-3 font-semibold">Activity Unknown right now.</p><button type="button" onClick={() => void loadActivity()} className="min-h-11 font-black text-[#e0b86a]">Try again</button></>
        : txs.length ? <ul className="mt-3 divide-y divide-[#e0b86a]/20">{txs.map((t) => <li key={t.hash} className="py-3">
            <a href={`https://tonviewer.com/transaction/${t.hash}`} target="_blank" rel="noreferrer" className="block">
              <span className="flex flex-wrap justify-between gap-x-3"><strong>{t.direction === "in" ? "Received" : t.direction === "out" ? "Sent" : "Other"}</strong><span className="font-black break-all">{formatXrayAmount(formatTon(t.amountNano))} GRAM</span></span>
              <span className="text-sm text-muted">{new Date(t.utime * 1000).toLocaleString()}</span>
              </a>{t.counterparty ? <PublicAddress address={t.counterparty} label="counterparty address" className="mt-1" /> : null}</li>)}</ul>
        : <p className="mt-3 font-semibold">No transactions in this read.</p>}
      </section>

      <section className={card}>
        <h2 className="text-xl font-extrabold">Collectibles</h2>
        <a className="mt-2 flex min-h-11 items-center gap-2 font-black text-[#e0b86a]" href={`/ton-nfts?address=${encodeURIComponent(result.address)}`}><Images className="size-5" />Open TON Collectibles</a>
      </section>

      <section className={card}>
        <h2 className="text-xl font-extrabold">What we can&apos;t see</h2>
        <p className="mt-2 leading-relaxed text-muted">Contract code, admin powers, prices, .ton names, history beyond the latest 20, and token wallets past the first 100. The indexer can be stale or wrong; a pinned contract fixes identity, not the amount.</p>
      </section>
      <p className="text-center text-xs leading-relaxed text-muted">Data: Toncenter only. The address is in this page link and a short server memory cache; SolPortal does not log or track searches.</p>
    </div> : null}
  </main>;
}
