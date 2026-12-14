// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { privateImageSrc } from "@/lib/vela/private-image";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Images, ScanLine, TriangleAlert } from "lucide-react";
import type { GiftCheck } from "@/lib/vela/ton-gift-check";
import type { TonNft, TonNfts } from "@/lib/vela/ton-nfts";

const card = "rounded-[1.375rem] border-2 border-[#e0b86a]/55 bg-[#120e08]/95 p-5 shadow-[0_0_0_1px_rgba(0,0,0,.8),inset_0_1px_0_rgba(246,222,162,.18)]";

export function TonNftsView() {
  const [address, setAddress] = useState(""); const [result, setResult] = useState<TonNfts | null>(null);
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const [open, setOpen] = useState<TonNft | null>(null);
  const [item, setItem] = useState(""); const [gift, setGift] = useState<GiftCheck | null>(null);
  const [giftError, setGiftError] = useState(""); const [giftBusy, setGiftBusy] = useState(false);
  const run = useCallback(async (value: string) => {
    const a = value.trim(); if (a.length !== 48) { setError("Paste a full TON wallet address."); return; }
    setBusy(true); setError(""); setResult(null); setOpen(null);
    try {
      const r = await fetch(`/api/ton-nfts?address=${encodeURIComponent(a)}`); const b = await r.json().catch(() => null);
      if (!r.ok) throw new Error(b?.error || "Collectibles are unavailable.");
      setResult(b as TonNfts); history.replaceState(null, "", `/ton-nfts?address=${encodeURIComponent(a)}`);
    } catch (e) { setError(e instanceof Error ? e.message : "Collectibles are unavailable."); } finally { setBusy(false); }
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
    const params = new URLSearchParams(location.search);
    const a = params.get("address");
    if (a) { setAddress(a); void run(a); }
  }, [run]);
  const groups = useMemo(() => {
    const m = new Map<string, TonNft[]>();
    for (const n of result?.items ?? []) { const k = n.collectionName ?? "No collection"; m.set(k, [...(m.get(k) ?? []), n]); }
    return [...m.entries()];
  }, [result]);
  return <main className="mx-auto min-h-screen w-full max-w-lg bg-black px-4 pt-5 pb-12 text-fg">
    <button type="button" onClick={() => history.length > 1 ? history.back() : location.assign("/")} className="flex min-h-11 items-center gap-2 font-bold text-accent"><ArrowLeft className="size-5" />Back</button>
    <div className="mt-3 text-center"><img src="/solportal-mark.jpg" alt="SolPortal" className="mx-auto size-24 rounded-3xl border-2 border-[#e0b86a] object-cover" />
      <h1 className="mt-4 text-4xl font-black tracking-tight">TON Collectibles</h1>
      <p className="mt-2 font-semibold text-muted">Your TON NFTs, read-only. Or paste one gift item address. Spam stays flagged, never promoted.</p></div>
    <form className={`${card} mt-6`} onSubmit={(e) => { e.preventDefault(); void run(address); }}>
      <label className="font-extrabold" htmlFor="owner">TON wallet address</label>
      <input id="owner" value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" spellCheck={false} placeholder="UQ… or EQ…" className="mt-3 h-14 w-full rounded-xl border-2 border-[#e0b86a]/60 bg-black px-3 font-mono text-sm outline-none focus:border-[#e0b86a]" />
      <button disabled={busy} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-[#e0b86a] py-3 font-black text-black disabled:opacity-60"><Images /> {busy ? "Loading…" : "Show collectibles"}</button>
      {error ? <p role="alert" className="mt-3 font-semibold text-red-300">{error}</p> : null}
    </form>
    <form className={`${card} mt-4`} onSubmit={(e) => { e.preventDefault(); void checkItem(item); }}>
      <label className="font-extrabold" htmlFor="gift-item">Gift Check</label>
      <p className="mt-1 text-sm font-semibold text-muted">Paste the NFT item address, not a link. Read-only. No buy, bid, or sell.</p>
      <input id="gift-item" value={item} onChange={(e) => setItem(e.target.value)} autoComplete="off" spellCheck={false} placeholder="EQ… item address" className="mt-3 h-14 w-full rounded-xl border-2 border-[#e0b86a]/60 bg-black px-3 font-mono text-sm outline-none focus:border-[#e0b86a]" />
      <button disabled={giftBusy} className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#e0b86a] py-3 font-black text-black disabled:opacity-60"><ScanLine /> {giftBusy ? "Checking…" : "Check this gift"}</button>
      {giftError ? <p role="alert" className="mt-3 font-semibold text-red-300">{giftError}</p> : null}
    </form>
    {gift ? <section className={`${card} mt-4`}>
      <p className="text-sm font-black tracking-[.18em] text-[#e0b86a] uppercase">{gift.provenNft ? "Collection points back" : "Not proven"}</p>
      <h2 className="mt-1 text-2xl font-black [overflow-wrap:anywhere]">{gift.content.name ?? gift.indexerName ?? "Unnamed item"}</h2>
      {gift.indexerCollectionName ? <p className="mt-1 font-bold text-muted">{gift.indexerCollectionName}</p> : null}
      {gift.provenNft ? <p className="mt-2 font-semibold text-amber-200">A scam collection can point back at its own item. This proves membership in that collection only.</p> : null}
      {privateImageSrc(gift.content.image ?? gift.indexerImage) ? <img src={privateImageSrc(gift.content.image ?? gift.indexerImage)!} alt="" loading="lazy" referrerPolicy="no-referrer" className="mt-4 aspect-square w-full rounded-2xl border-2 border-[#e0b86a]/45 object-cover" /> : <div className="mt-4 flex aspect-square w-full items-center justify-center rounded-2xl bg-[#1a1409]">{gift.indexerScam || gift.indexerNsfw ? <TriangleAlert className="size-10 text-red-300" /> : <img src="/solportal-mark.jpg" alt="" className="size-16 rounded-2xl object-cover opacity-70" />}</div>}
      {gift.content.image ? <p className="mt-2 text-xs text-muted">Picture: on-chain content, through the image proxy.</p> : gift.indexerImage ? <p className="mt-2 text-xs text-muted">Picture: indexer-supplied for this exact contract, not proven from the item cell.</p> : null}
      {gift.listing ? <div className="mt-4 rounded-2xl border-2 border-[#e0b86a]/60 bg-black/60 p-4 text-center">
        <p className="text-xs font-black tracking-[.18em] text-[#e0b86a] uppercase">Listed now</p>
        <p className="mt-1 text-3xl font-black">{gift.listing.priceGram} GRAM</p>
        <p className="mt-1 text-xs font-semibold text-muted">GetGems via Toncenter · seller asking price, not worth or a floor</p>
      </div> : <div className="mt-4 rounded-2xl border-2 border-[#e0b86a]/30 bg-black/60 p-4 text-center">
        <p className="text-xs font-black tracking-[.18em] text-[#e0b86a] uppercase">Price</p>
        <p className="mt-1 text-xl font-black">Price unknown</p>
        <p className="mt-1 text-xs font-semibold text-muted">No exact open GetGems listing proven. No value is guessed.</p>
      </div>}
      {gift.traits.length ? <div className="mt-4 grid grid-cols-2 gap-2">{gift.traits.map((t) => <div key={`${t.type}-${t.value}`} className="rounded-xl border border-[#e0b86a]/35 bg-black/50 p-3">
        <p className="text-[11px] font-black tracking-wider text-[#e0b86a] uppercase">{t.type}</p>
        <p className="mt-0.5 font-extrabold [overflow-wrap:anywhere]">{t.value}</p>
      </div>)}</div> : null}
      <div className="mt-4 space-y-3 text-[15px] leading-relaxed">{gift.lines.filter((line) => !line.startsWith("A scam collection can point back")).map((line, i) => <p key={i} className="[overflow-wrap:anywhere]">{line}</p>)}</div>
      <p className="mt-4 text-sm font-bold">Item</p><p className="font-mono text-xs break-all text-muted">{gift.item}</p>
      {gift.provenOwner ? <><p className="mt-3 text-sm font-bold">{gift.listing ? "Sale contract holding it now" : "Owner"}</p><p className="font-mono text-xs break-all text-muted">{gift.provenOwner}</p></> : null}
      {gift.provenCollection ? <><p className="mt-3 text-sm font-bold">Collection</p><p className="font-mono text-xs break-all text-muted">{gift.provenCollection}</p></> : null}
      {gift.claimedCollection ? <><p className="mt-3 text-sm font-bold">Claimed collection, not confirmed</p><p className="font-mono text-xs break-all text-muted">{gift.claimedCollection}</p></> : null}
      <p className="mt-4 text-xs leading-relaxed text-muted">Toncenter and the contract methods only. A listing ask is not worth. No floor, rarity, or profit. Not a buy button.</p>
    </section> : null}
    {result ? <div className="mt-6 space-y-5">
      <section className={`${card} text-center`}><p className="text-5xl font-black">{result.items.length}{result.truncated ? "+" : ""}</p>
        <p className="mt-1 font-bold text-muted">{result.items.length === 1 ? "collectible" : "collectibles"}{result.truncated ? " · first 100 shown" : ""}</p></section>
      {!result.items.length ? <section className={card}><p className="font-semibold">No TON NFTs in this wallet yet.</p></section> : null}
      {groups.map(([name, items]) => <section key={name} className={card}>
        <h2 className="text-xl font-extrabold tracking-tight">{name} <span className="text-muted">· {items.length}</span></h2>
        <div className="mt-4 grid grid-cols-2 gap-3">
          {items.map((n) => <button key={n.address} type="button" onClick={() => setOpen(open?.address === n.address ? null : n)} className="overflow-hidden rounded-2xl border-2 border-[#e0b86a]/45 bg-black text-left">
            {privateImageSrc(n.image) ? <img src={privateImageSrc(n.image)!} alt="" loading="lazy" referrerPolicy="no-referrer" className="aspect-square w-full object-cover" />
              : <div className="flex aspect-square w-full items-center justify-center bg-[#1a1409]">{n.scam || n.nsfw ? <TriangleAlert className="size-10 text-red-300" /> : <img src="/solportal-mark.jpg" alt="" className="size-16 rounded-2xl object-cover opacity-70" />}</div>}
            <div className="p-3"><p className="truncate font-extrabold">{n.name ?? "Unnamed NFT"}</p>
              {n.scam ? <p className="text-sm font-black text-red-300">Flagged spam / scam</p> : n.nsfw ? <p className="text-sm font-black text-amber-200">Flagged NSFW</p> : n.index ? <p className="text-sm text-muted">#{n.index}</p> : null}</div>
          </button>)}
        </div>
      </section>)}
      {open ? <section className={card}>
        <h2 className="text-xl font-extrabold">{open.name ?? "Unnamed NFT"}</h2>
        {open.description ? <p className="mt-2 leading-relaxed text-muted">{open.description}</p> : null}
        <p className="mt-3 text-sm font-bold">Contract</p><p className="font-mono text-xs break-all text-muted">{open.address}</p>
        {open.collectionAddress ? <><p className="mt-3 text-sm font-bold">Collection contract</p><p className="font-mono text-xs break-all text-muted">{open.collectionAddress}</p></> : null}
        {open.onSale ? <p className="mt-3 font-bold text-amber-200">Indexer says this item is on sale.</p> : null}
        <p className="mt-3 text-sm text-muted">Read-only here. No send, sell or sign action. Never follow links an NFT advertises.</p>
      </section> : null}
      <p className="text-center text-xs leading-relaxed text-muted">Data: Toncenter. Names and art come from the contracts and can be copied; the contract address is the identity. Scam flags are the indexer&apos;s, not a guarantee either way.</p>
    </div> : null}
  </main>;
}
