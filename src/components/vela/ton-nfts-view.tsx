// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { privateImageSrc } from "@/lib/vela/private-image";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Images, ScanLine, TriangleAlert, X } from "lucide-react";
import type { GiftCheck } from "@/lib/vela/ton-gift-check";
import { giftArtKind, giftPriceRows, type TonNft, type TonNfts } from "@/lib/vela/ton-nfts";
import { engravedGoldButton } from "@/components/vela/ui";
import { PasteAddressButton, PublicAddress } from "@/components/vela/address-actions";

const card = "rounded-[1.375rem] border-2 border-[#e0b86a]/55 bg-[#120e08]/95 p-5 shadow-[0_0_0_1px_rgba(0,0,0,.8),inset_0_1px_0_rgba(246,222,162,.18)]";
const input = "mt-3 h-14 w-full rounded-xl border-2 border-[#e0b86a]/60 bg-black px-3 font-mono text-sm outline-none focus:border-[#e0b86a]";
const button = `mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl py-3 ${engravedGoldButton}`;

function Gram({ value }: { value: string | null }) {
  return <span className="inline-flex items-center gap-1 font-black tabular-nums">
    <img src="/tokens/gram-v2.svg" alt="GRAM" className="size-4 shrink-0" />{value ?? "—"}
  </span>;
}
function Art({ image, flagged, className }: { image: string | null; flagged?: boolean; className: string }) {
  const src = privateImageSrc(image);
  // Messier #5112 (Joe, 2026-12-14): the indexer gave art, the guarded proxy
  // load failed, and the card showed the browser's broken-image icon because
  // only a missing URL had a fallback. Track failure per exact source.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const kind = giftArtKind(flagged, src, failedSrc === src);
  if (kind === "image" && src) return <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedSrc(src)} className={className} />;
  return <div aria-hidden className={`flex items-center justify-center bg-[radial-gradient(120%_120%_at_50%_0%,#2a1f0d_0%,#171108_52%,#0a0703_100%)] shadow-[inset_0_1px_0_rgba(246,222,162,.22),inset_0_0_0_1px_rgba(224,184,106,.18)] ${className}`}>
    {kind === "flagged" ? <TriangleAlert className="size-8 text-red-300" /> : <img src="/solportal-mark.jpg" alt="" className="size-14 rounded-full border-2 border-[#e0b86a]/70 object-cover shadow-[0_0_0_3px_rgba(0,0,0,.65),0_6px_16px_rgba(0,0,0,.55)]" />}
  </div>;
}
function Prices({ listed, lastSold, small = false }: { listed: string | null; lastSold: string | null; small?: boolean }) {
  const rows = giftPriceRows(listed, lastSold);
  if (!rows.length) return null;
  return <div className={small ? "mt-1 space-y-0.5 text-[11px] leading-tight" : "mt-3 grid grid-cols-2 gap-2 text-sm"}>
    {rows.map((row) => <p key={row.label}><span className="block text-[10px] font-black tracking-wider text-muted uppercase">{row.label}</span><Gram value={row.value} /></p>)}
  </div>;
}

export function TonNftsView() {
  const [address, setAddress] = useState(""); const [wallet, setWallet] = useState("");
  const [items, setItems] = useState<TonNft[] | null>(null); const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [own, setOwn] = useState(false); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<TonNft | null>(null);
  const [item, setItem] = useState(""); const [gift, setGift] = useState<GiftCheck | null>(null);
  const [giftError, setGiftError] = useState(""); const [giftBusy, setGiftBusy] = useState(false); const [truncated, setTruncated] = useState(false); const requestRef = useRef(0);

  const run = useCallback(async (value: string, offset = 0, isOwn = false) => {
    const a = value.trim(); if (a.length !== 48) { setError("Paste a full TON wallet address."); return; }
    const mine = ++requestRef.current;
    setBusy(true); setError("");
    if (!offset) { setItems(null); setNextOffset(null); setOpen(null); setWallet(a); setOwn(isOwn); }
    try {
      const r = await fetch("/api/ton-nfts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ check: "wallet", address: a, offset }), signal: AbortSignal.timeout(20000) });
      const b = await r.json().catch(() => null);
      if (!r.ok) throw new Error(b?.error || "Gifts are unavailable.");
      if (mine !== requestRef.current) return;
      const page = b as TonNfts;
      setItems((old) => offset && old ? [...old, ...page.items.filter((n) => !old.some((x) => x.address === n.address))] : page.items);
      setNextOffset(page.nextOffset); setTruncated(page.truncated);
    } catch (e) { if (mine === requestRef.current) setError(e instanceof Error ? e.message : "Gifts are unavailable."); } finally { if (mine === requestRef.current) setBusy(false); }
  }, []);

  const checkItem = useCallback(async (value: string) => {
    const a = value.trim(); if (a.length !== 48) { setGiftError("Paste a full TON item address."); return; }
    setGiftBusy(true); setGiftError(""); setGift(null);
    try {
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 35000);
      let r: Response;
      try { r = await fetch("/api/ton-nfts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ check: "item", address: a }), signal: controller.signal }); } finally { clearTimeout(timer); }
      const b = await r.json().catch(() => null);
      if (!r.ok) throw new Error(b?.error || "Gift Check is unavailable.");
      setGift(b as GiftCheck);
    } catch (e) { setGiftError(e instanceof Error ? e.message : "Gift Check is unavailable."); } finally { setGiftBusy(false); }
  }, []);

  useEffect(() => {
    // More/X-ray hand over one public address here. Strip it from the URL at
    // once; every read below is POST JSON and pasted wallets never enter a URL.
    const params = new URLSearchParams(location.search); const a = params.get("address");
    if (a) { history.replaceState(null, "", "/ton-nfts"); setAddress(a); void run(a, 0, params.get("own") === "1"); }
  }, [run]);

  const clean = (items ?? []).filter((n) => !n.scam && !n.nsfw);
  const flagged = (items ?? []).filter((n) => n.scam || n.nsfw);
  const grid = (rows: TonNft[]) => <div className="grid grid-cols-3 gap-2">
    {rows.map((n) => <button key={n.address} type="button" onClick={() => setOpen(n)} className="overflow-hidden rounded-2xl border-2 border-[#e0b86a]/45 bg-black text-left">
      <Art image={n.image} flagged={n.scam || n.nsfw} className="aspect-square w-full object-cover" />
      <div className="p-2">
        <p className="truncate text-xs font-extrabold">{n.name ?? "Unnamed"}</p>
        {n.onSale && !n.listedGram && !n.scam && !n.nsfw ? <p className="text-[10px] font-black text-amber-200">On sale</p> : null}
        {n.scam ? <p className="text-[11px] font-black text-red-300">Spam</p> : n.nsfw ? <p className="text-[11px] font-black text-amber-200">NSFW</p> : <Prices listed={n.listedGram} lastSold={n.lastSoldGram} small />}
      </div>
    </button>)}
  </div>;
  const notAnItem = gift && !gift.upstreamIncomplete && !gift.provenNft && !gift.indexerOwner && gift.content.kind === "missing";

  return <main className="mx-auto min-h-screen w-full max-w-lg bg-black px-4 pt-5 pb-12 text-fg">
    <button type="button" onClick={() => history.length > 1 ? history.back() : location.assign("/")} className="flex min-h-11 items-center gap-2 font-bold text-accent"><ArrowLeft className="size-5" />Back</button>
    <div className="mt-3 text-center"><img src="/solportal-mark.jpg" alt="SolPortal" className="mx-auto size-20 rounded-3xl border-2 border-[#e0b86a] object-cover" />
      <h1 className="mt-4 text-4xl font-black tracking-tight">Gifts</h1>
      <p className="mt-2 font-semibold text-muted">Paste any TON wallet.</p></div>

    <form className={`${card} mt-6`} onSubmit={(e) => { e.preventDefault(); void run(address); }}>
      <div className="flex items-center justify-between gap-3"><label className="font-extrabold" htmlFor="owner">TON wallet</label><PasteAddressButton onPaste={(v) => { setAddress(v); setError(""); }} onError={setError} /></div>
      <input id="owner" value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" spellCheck={false} placeholder="UQ… or EQ…" className={input} />
      <button disabled={busy} className={button}><Images /> {busy && !items ? "Loading…" : "Show gifts"}</button>
      {error ? <p role="alert" className="mt-3 font-semibold text-red-300">{error}</p> : null}
    </form>

    {items ? <section className="mt-6">
      <h2 className="text-xl font-black">{own ? "Your gifts" : "Wallet gifts"} <span className="text-muted">· {items.length}{truncated ? "+" : ""}</span></h2>
      {!items.length && !nextOffset ? <p className={`${card} mt-3 font-semibold`}>No gifts here.</p> : null}
      {clean.length ? <div className="mt-3">{grid(clean)}</div> : null}
      {flagged.length ? <details className="mt-5"><summary className="min-h-11 cursor-pointer font-black text-red-300">Spam / flagged · {flagged.length}</summary><div className="mt-2">{grid(flagged)}</div></details> : null}
      {nextOffset ? <button type="button" disabled={busy} onClick={() => void run(wallet, nextOffset, own)} className={button}>{busy ? "Loading…" : "Load more"}</button> : null}
      <p className="mt-3 text-center text-xs text-muted">TON NFTs from Toncenter. Official Telegram gift status is not proven. A price shows only when an exact GetGems ask is found.</p>
    </section> : null}

    <details className={`${card} mt-6`}>
      <summary className="min-h-11 cursor-pointer font-black">Check one gift</summary>
      <form onSubmit={(e) => { e.preventDefault(); void checkItem(item); }}>
        <div className="mt-2 flex justify-end"><label className="sr-only" htmlFor="gift-item">Gift item address</label><PasteAddressButton onPaste={(v) => { setItem(v); setGiftError(""); }} onError={setGiftError} /></div>
        <input id="gift-item" value={item} onChange={(e) => setItem(e.target.value)} autoComplete="off" spellCheck={false} placeholder="EQ… item address" className={input} />
        <button disabled={giftBusy} className={button}><ScanLine /> {giftBusy ? "Checking…" : "Check"}</button>
        <p className="mt-2 text-xs text-muted">Read-only. No buy, bid, or sell.</p>
        {giftError ? <p role="alert" className="mt-3 font-semibold text-red-300">{giftError}</p> : null}
      </form>
      {notAnItem ? <div className="mt-4">
        <p className="font-semibold">That doesn&apos;t look like one gift.</p>
        <button type="button" disabled={busy} className={button} onClick={() => { setAddress(gift.item); setGift(null); void run(gift.item); }}>Show this wallet&apos;s gifts</button>
      </div> : gift ? <section className="mt-4">
        <div className="flex gap-4">
          <Art image={gift.content.image ?? gift.indexerImage} flagged={gift.indexerScam || gift.indexerNsfw} className="size-28 shrink-0 rounded-2xl border-2 border-[#e0b86a]/45 object-cover" />
          <div className="min-w-0">
            <h2 className="text-xl font-black [overflow-wrap:anywhere]">{gift.content.name ?? gift.indexerName ?? "Unnamed item"}</h2>
            {gift.indexerCollectionName ? <p className="text-sm font-bold text-muted">{gift.indexerCollectionName}</p> : null}
            <p className={`mt-1 text-xs font-black ${gift.indexerScam ? "text-red-300" : "text-amber-200"}`}>{gift.indexerScam ? "Flagged scam" : gift.indexerNsfw ? "Flagged NSFW" : gift.upstreamIncomplete ? "Read incomplete" : gift.provenNft ? "Collection points back · official gift not proven" : "Not proven"}</p>
            <p className="mt-2 text-[10px] font-black tracking-wider text-muted uppercase">{gift.listing ? "Listed now" : "Price unknown"}</p>
            <Gram value={gift.listing?.priceGram ?? null} />
            <p className="mt-1 text-[10px] font-black tracking-wider text-muted uppercase">Last sold</p>
            <Gram value={null} />
          </div>
        </div>
        {gift.traits.length ? <div className="mt-4 grid grid-cols-2 gap-2">{gift.traits.map((t) => <div key={`${t.type}-${t.value}`} className="rounded-xl border border-[#e0b86a]/35 bg-black/50 p-3">
          <p className="text-[11px] font-black tracking-wider text-[#e0b86a] uppercase">{t.type}</p>
          <p className="mt-0.5 font-extrabold [overflow-wrap:anywhere]">{t.value}</p>
        </div>)}</div> : null}
        <details className="mt-4">
          <summary className="min-h-11 cursor-pointer font-black text-[#e0b86a]">Details</summary>
          <div className="space-y-3 text-sm leading-relaxed">
            <p className="font-black">{gift.provenNft ? "Collection points back" : "Not proven"}</p>
            {gift.provenNft ? <p>A scam collection can point back at its own item. This proves membership in that collection only.</p> : null}
            {gift.content.image ? <p>Picture: on-chain content, through the image proxy.</p> : gift.indexerImage ? <p>Picture: indexer-supplied for this exact contract, not proven from the item cell.</p> : null}
            {gift.listing ? <p>GetGems via Toncenter · seller asking price, not worth or a floor.</p> : null}
            {gift.lines.filter((line) => !line.startsWith("A scam collection can point back")).map((line, i) => <p key={i} className="[overflow-wrap:anywhere]">{line}</p>)}
            <p><b>Item</b><br /><PublicAddress address={gift.item} label="gift item contract" /></p>
            {gift.provenOwner ? <p><b>{gift.listing ? "Sale contract holding it now" : "Owner"}</b><br /><PublicAddress address={gift.provenOwner} label="owner address" /></p> : null}
            {gift.provenCollection ? <p><b>Collection</b><br /><PublicAddress address={gift.provenCollection} label="collection contract" /></p> : null}
            {gift.claimedCollection ? <p><b>Claimed collection, not confirmed</b><br /><PublicAddress address={gift.claimedCollection} label="claimed collection contract" /></p> : null}
            <p className="text-xs text-muted">Toncenter and the contract methods only. No floor, rarity, or profit. Not a buy button.</p>
          </div>
        </details>
      </section> : null}
    </details>

    {open ? <div className="fixed inset-0 z-50 flex items-end bg-black/70" role="dialog" aria-modal="true" aria-label={open.name ?? "Gift"} onClick={() => setOpen(null)}>
      <section className="max-h-[88vh] w-full overflow-y-auto rounded-t-[1.75rem] border-2 border-[#e0b86a]/60 bg-[#120e08] p-5" onClick={(e) => e.stopPropagation()}>
        <button type="button" aria-label="Close" onClick={() => setOpen(null)} className="float-right flex size-11 items-center justify-center"><X /></button>
        <Art image={open.image} flagged={open.scam || open.nsfw} className="size-36 rounded-3xl border-2 border-[#e0b86a]/50 object-cover" />
        <h2 className="mt-4 text-2xl font-black [overflow-wrap:anywhere]">{open.name ?? "Unnamed"}</h2>
        {open.collectionName ? <p className="font-bold text-muted">{open.collectionName}</p> : null}
        {open.scam ? <p className="mt-2 font-black text-red-300">Flagged spam / scam.</p> : open.nsfw ? <p className="mt-2 font-black text-amber-200">Flagged NSFW.</p> : <Prices listed={open.listedGram} lastSold={open.lastSoldGram} />}
        {open.traits.length ? <div className="mt-4 grid grid-cols-2 gap-2">{open.traits.map((t) => <div key={`${t.type}-${t.value}`} className="rounded-xl border border-[#e0b86a]/35 bg-black/50 p-3">
          <p className="text-[11px] font-black tracking-wider text-[#e0b86a] uppercase">{t.type}</p><p className="font-extrabold [overflow-wrap:anywhere]">{t.value}</p>
        </div>)}</div> : null}
        <details className="mt-4">
          <summary className="min-h-11 cursor-pointer font-black text-[#e0b86a]">Details</summary>
          <div className="space-y-3 text-sm">
            {open.description ? <p className="text-muted">{open.description}</p> : null}
            <p><b>Contract</b><br /><PublicAddress address={open.address} label="gift contract" /></p>
            {open.collectionAddress ? <p><b>Collection</b><br /><PublicAddress address={open.collectionAddress} label="collection contract" /></p> : null}
            <p className="text-xs leading-relaxed text-muted">Toncenter indexer read. Names and art can be copied; this does not prove an official Telegram gift. Listed is the GetGems asking price Toncenter reports for this item, not worth. Last sold is not shown because Toncenter has no bounded batch exact-item completed-sale read. Read-only. No buy, sell, transfer, or signing.</p>
          </div>
        </details>
      </section>
    </div> : null}
  </main>;
}
