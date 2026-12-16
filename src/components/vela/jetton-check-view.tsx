// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { formatJettonSupply, JETTON_NO_FLAGS_SUBTITLE, JETTON_VERDICT_LABEL, type JettonCheck } from "@/lib/vela/jetton-check";
import { copyTextNow } from "@/lib/vela/copy-text";
import { CopyAddressButton, PasteAddressButton, PublicAddress } from "@/components/vela/address-actions";
import { engravedGoldButton } from "@/components/vela/ui";

const card="rounded-[1.375rem] border-2 border-[#e0b86a]/55 bg-[#120e08]/95 p-5 shadow-[0_0_0_1px_rgba(0,0,0,.8),inset_0_1px_0_rgba(246,222,162,.18)]";
const usd=(n:number|null|undefined)=>n===null||n===undefined?"Unknown":new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0}).format(n);
function Section({art,title,children}:{art:string;title:string;children:React.ReactNode}){
 return <section className={card}><div className="flex items-center gap-3"><img src={`/token-check-art/${art}.svg`} alt="" className="size-14 rounded-xl border-2 border-[#e0b86a]/60 object-cover"/><h2 className="text-xl font-extrabold tracking-tight">{title}</h2></div><div className="mt-4 space-y-2 text-[15px] leading-relaxed">{children}</div></section>}
const Row=({k,v}:{k:string;v:React.ReactNode})=><div className="flex justify-between gap-4 border-t border-[#e0b86a]/15 py-2"><span className="text-muted">{k}</span><strong className="min-w-0 text-right break-all">{v}</strong></div>;

export function JettonCheckView(){
 const [address,setAddress]=useState(""); const [result,setResult]=useState<JettonCheck|null>(null);
 const [error,setError]=useState(""); const [busy,setBusy]=useState(false); const [adminCopied,setAdminCopied]=useState(false);
 const run=useCallback(async(value:string)=>{
  const a=value.trim(); if(a.length!==48){setError("Paste a full TON jetton master address.");return}
  setBusy(true);setError("");setResult(null);setAdminCopied(false);
  try{const r=await fetch(`/api/jetton-check?address=${encodeURIComponent(a)}`);const b=await r.json().catch(()=>null);
   if(!r.ok)throw new Error(b?.error||"Jetton Check is unavailable."); setResult(b as JettonCheck);
   history.replaceState(null,"",`/jetton-check?address=${encodeURIComponent(a)}`);
  }catch(e){setError(e instanceof Error?e.message:"Jetton Check is unavailable.")}finally{setBusy(false)}
 },[]);
 useEffect(()=>{const a=new URLSearchParams(location.search).get("address");if(a){setAddress(a);void run(a)}},[run]);
 const liq=result?.pools?.reduce((s,p)=>s+p.liquidityUsd,0);
 const supply=result?formatJettonSupply(result.totalSupplyUnits,result.decimals):null;
 const poolDataDate=result?.poolDataAt!=null&&Number.isFinite(result.poolDataAt)?new Date(result.poolDataAt):null;
 const poolDataLabel=poolDataDate&&Number.isFinite(poolDataDate.getTime())?poolDataDate.toLocaleString():null;
 return <main className="mx-auto min-h-screen w-full max-w-lg bg-black px-4 pt-5 pb-12 text-fg">
  <button type="button" onClick={()=>history.length>1?history.back():location.assign("/")} className="flex min-h-11 items-center gap-2 font-bold text-accent"><ArrowLeft className="size-5"/>Back</button>
  <div className="mt-3 text-center"><img src="/solportal-mark.jpg" alt="SolPortal" className="mx-auto size-24 rounded-3xl border-2 border-[#e0b86a] object-cover"/>
  <h1 className="mt-4 text-4xl font-black tracking-tight">Jetton Check</h1><p className="mt-2 font-semibold text-muted">TON token traps, in plain English. Free and read-only. No wallet needed.</p></div>
  <form className={`${card} mt-6`} onSubmit={e=>{e.preventDefault();void run(address)}}>
   <div className="flex items-center justify-between gap-3"><label className="font-extrabold" htmlFor="jetton">Jetton master address</label><PasteAddressButton onPaste={v=>{setAddress(v);setError("")}} onError={setError}/></div>
   <input id="jetton" value={address} onChange={e=>setAddress(e.target.value)} autoComplete="off" spellCheck={false} placeholder="EQ… or UQ…" className="mt-3 h-14 w-full rounded-xl border-2 border-[#e0b86a]/60 bg-black px-3 font-mono text-sm outline-none focus:border-[#e0b86a]"/>
   <button disabled={busy} className={`mt-3 flex h-13 w-full items-center justify-center gap-2 rounded-xl py-3 ${engravedGoldButton}`}><ShieldCheck/> {busy?"Checking…":"Check jetton"}</button>
   {error?<p role="alert" className="mt-3 font-semibold text-red-300">{error}</p>:null}
  </form>
  {result?<div className="mt-6 space-y-5">
   <section className={`${card} text-center`} aria-label={`Jetton Check verdict: ${JETTON_VERDICT_LABEL[result.verdict]}${result.verdict==="no-indexer-flags"?`. ${JETTON_NO_FLAGS_SUBTITLE}`:""}`}><img src="/solportal-mark.jpg" alt="" className="mx-auto size-16 rounded-2xl border-2 border-[#e0b86a] object-cover"/>
    <p className="mt-3 text-sm font-black tracking-[.2em] text-accent uppercase">{result.symbol??"Unnamed jetton"}</p>
    <h2 className="mt-1 text-4xl font-black">{JETTON_VERDICT_LABEL[result.verdict]}</h2>
    <p className="mt-2 font-semibold text-muted">{result.name??"Name unknown"}</p><PublicAddress address={result.master} label="jetton contract" className="mt-2 text-left"/>
    <p className="mt-3 text-sm text-muted">No made-up safety score. This is not financial advice or a guarantee.</p>{result.verdict==="no-indexer-flags"?<p className="mt-2 text-sm font-semibold text-amber-200">{JETTON_NO_FLAGS_SUBTITLE}</p>:null}</section>
   <Section art="check-controls" title="Controls">
    <Row k="Official pinned USDT" v={result.officialPinned?"Yes":"No"}/><Row k="Mintable" v={result.mintable===null?"Unknown":result.mintable?"Yes":"No"}/>
    <Row k="Admin" v={!result.adminKnown?"Unknown":result.admin?<span className="inline-flex flex-wrap items-center justify-end gap-2"><span className="font-mono text-xs break-all">{result.admin}</span><button type="button" className="min-h-9 shrink-0 rounded-lg border border-[#e0b86a]/60 px-2.5 text-xs font-black text-accent" onClick={()=>{const a=result.admin!;void copyTextNow(a).then(setAdminCopied)}}>{adminCopied?"Copied":"Copy"}</button></span>:"None returned"}/><Row k="Decimals" v={result.decimals??"Unknown"}/>
    <Row k="Supply" v={supply?`${supply}${result.symbol?` ${result.symbol}`:""}`:"Unknown"}/></Section>
   <Section art="check-holders" title="Holders">
    {result.holders?<><Row k="Non-zero wallets returned" v={`${result.holders.sampled}${result.holders.atLeast?"+ (first page)":""}`}/><Row k="Top 10 share" v={result.holders.top10Pct===null?"Unknown":`${result.holders.top10Pct}%`}/><p className="text-muted">Pools, exchanges and issuers can be top wallets.</p></>:<p>Holder data unavailable.</p>}</Section>
   <Section art="pools" title="Pools and liquidity">
    {result.pools?<>{result.poolScope==="pinned-pool-only"?<p className="font-bold text-amber-200">Pinned pool only{poolDataLabel?` · Pool data ${poolDataLabel}`:""}{result.poolDataStale?" · Stale last-good data":""}. Other DEX pools were not checked.</p>:null}<Row k="Liquidity retained after filters" v={usd(liq)}/><Row k="Retained pools" v={result.pools.length}/>{result.pools.slice(0,5).map(p=><div key={p.address} className="border-t border-[#e0b86a]/15 py-3"><div className="flex items-start justify-between gap-2"><strong>{p.name??"Pool"}</strong><CopyAddressButton address={p.address} label="pool contract"/></div><p className="font-mono text-[10px] break-all text-muted">{p.address}</p><p className="text-muted">{p.dex??"DEX unknown"} · {usd(p.liquidityUsd)} liquidity · {usd(p.volume24hUsd)} 24h volume</p><p className="text-sm text-muted">{p.createdAt?`Created ${new Date(p.createdAt).toLocaleDateString()}`:"Age unknown"}</p></div>)}</>:<p>DEX pool data unavailable.</p>}</Section>
   <Section art="check-trading" title="Why">
    {result.reasons.length?result.reasons.map(x=><p key={x}>• {x}</p>):<p>No warning was triggered by the returned checks.</p>}
    {result.unknowns.length?<p className="font-bold text-amber-200">Unknown: {result.unknowns.join(", ")}. Missing data is never treated as safe.</p>:null}
   </Section>
   <p className="text-center text-xs leading-relaxed text-muted">Contract and holder data: Toncenter. Pool data: GeckoTerminal. Metadata can be copied; the master address is the identity. Read-only, no buy or swap action.</p>
  </div>:null}
 </main>
}
