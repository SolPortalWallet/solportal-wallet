// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Pure Jetton Check parsers/verdict. Read-only; identity is the master address, never metadata. */
import { friendlyTonAddress, isValidTonAddress, tonAddressIdentity } from "./ton-parse.ts";
import { isReserveSupportedByTrading } from "./token-check.ts";
import { indexedToncenter, sanitizeJettonText } from "./ton-jettons.ts";
import { PINNED_JETTONS } from "./ton-jetton-registry.ts";

export type JettonPool = { address: string; name: string | null; dex: string | null; liquidityUsd: number; volume24hUsd: number | null; createdAt: number | null };
/** "token-pools" is GeckoTerminal's usable token-pool list (empty included);
 *  "pinned-pool-only" is the exact local Market pin standing in when that list
 *  was unusable — other pools and pool age stay unknown, so it can never
 *  reach the top indexer label. Null when no pool data survived at all. */
export type JettonPoolScope = "token-pools" | "pinned-pool-only" | null;
export type JettonCheck = {
  master: string; name: string | null; symbol: string | null; decimals: number | null;
  totalSupplyUnits: string | null; mintable: boolean | null; admin: string | null; adminKnown: boolean;
  indexerScam: boolean; officialPinned: boolean; copycatWarning: boolean;
  holders: { sampled: number; atLeast: boolean; top10Pct: number | null } | null;
  pools: JettonPool[] | null; excludedPools: number;
  poolScope: JettonPoolScope; poolDataAt: number | null; poolDataStale: boolean;
  verdict: "no-indexer-flags" | "risky" | "high-risk" | "unknown";
  /** Label and (for the top result) contract-unchecked subtitle travel in the
   *  API itself, so no rendered, share or aria consumer can revive a stronger claim. */
  verdictLabel: string; verdictSubtitle: string | null;
  reasons: string[]; unknowns: string[]; at: number;
};
export const JETTON_NO_FLAGS_SUBTITLE = "Pool and holder data only. SolPortal has not read this jetton's contract code.";
export const JETTON_VERDICT_LABEL: Record<JettonCheck["verdict"], string> = {
  "no-indexer-flags": "No indexer flags", risky: "Risky", "high-risk": "High risk", unknown: "Not enough data",
};
const rec=(v:unknown)=>v&&typeof v==="object"?v as Record<string,unknown>:null;
const num=(v:unknown)=>{const n=typeof v==="string"||typeof v==="number"?Number(v):NaN;return Number.isFinite(n)?n:null};
const digits=(v:unknown)=>typeof v==="string"&&/^\d{1,40}$/.test(v)?v:null;

export function parseJettonMaster(json:unknown,master:string){
  const j=rec(json), id=tonAddressIdentity(master); if(!j||!id||!Array.isArray(j.jetton_masters))return null;
  const row=j.jetton_masters.map(rec).find(r=>r&&typeof r.address==="string"&&tonAddressIdentity(r.address)===id);
  if(!row)return null;
  const content=rec(row.jetton_content)??{};
  const meta=rec(indexedToncenter(rec(j.metadata)??{},id)); const infos=Array.isArray(meta?.token_info)?meta.token_info:[];
  const info=infos.map(rec).find(x=>x?.type==="jetton_masters")??{};
  const extra=rec(info.extra)??{};
  const d=num(content.decimals??extra.decimals);
  const pinned=PINNED_JETTONS.find(p=>tonAddressIdentity(p.master)===id);
  const symbol=pinned?.symbol??sanitizeJettonText(content.symbol??info.symbol,16);
  const name=pinned?.name??sanitizeJettonText(content.name??info.name,48);
  const adminRaw=row.admin_address;
  return {
    name,symbol,decimals:pinned?.decimals??(d!==null&&Number.isInteger(d)&&d>=0&&d<=18?d:null),
    totalSupplyUnits:digits(row.total_supply),mintable:typeof row.mintable==="boolean"?row.mintable:null,
    admin:typeof adminRaw==="string"?friendlyTonAddress(adminRaw):null,
    adminKnown:adminRaw===null||(typeof adminRaw==="string"&&Boolean(tonAddressIdentity(adminRaw))),
    // The verdict exemption below is for pinned official USDT specifically,
    // not for any future registry entry.
    indexerScam:info.is_scam===true,officialPinned:pinned?.id==="usdt",
    copycatWarning:!pinned&&(/^(usdt|tether)/i.test(symbol??"")||/tether/i.test(name??"")),
  };
}

export function parseJettonHolders(json:unknown,master:string,supply:string|null,limit=100){
  const j=rec(json),id=tonAddressIdentity(master); if(!j||!id||!Array.isArray(j.jetton_wallets))return null;
  const balances:bigint[]=[]; const seen=new Set<string>();
  for(const raw of j.jetton_wallets.slice(0,limit)){const r=rec(raw); if(!r||typeof r.jetton!=="string"||tonAddressIdentity(r.jetton)!==id)continue;
    const owner=typeof r.owner==="string"?tonAddressIdentity(r.owner):null; const b=digits(r.balance);
    if(!owner||seen.has(owner)||!b||BigInt(b)===0n)continue; seen.add(owner); balances.push(BigInt(b));}
  const descending=balances.every((b,i)=>i===0||balances[i-1]!>=b);
  let top10Pct:number|null=null;
  if(descending&&supply&&BigInt(supply)>0n){const top=balances.slice(0,10).reduce((a,b)=>a+b,0n);
    // Basis points with bigint; cap display if indexer rows exceed supply (stale/inconsistent).
    if(top<=BigInt(supply)) top10Pct=Number(top*10000n/BigInt(supply))/100;}
  return {sampled:balances.length,atLeast:j.jetton_wallets.length>=limit,top10Pct};
}

/**
 * GeckoTerminal token pools (audit 2026-12-12 M-A2). A row is retained only when
 * its identity is proven the way the master's is: both base and quote token ids
 * present, valid TON addresses, exactly one of them this master, and a
 * checksum-valid pool address (deduped by account identity, so EQ/UQ/raw copies
 * of one pool never add depth). Reserves then pass the same reserve-vs-24h-trading
 * floors as Token Check — a $900M reserve on $101 of volume, a missing volume, or
 * a non-positive reserve is excluded, never averaged in. Pinned official USDT
 * gets no exemption here: a fake pool identity is fake for USDT too.
 */
export function parseJettonPools(json:unknown,master:string){
  const j=rec(json),id=tonAddressIdentity(master); if(!j||!id||!Array.isArray(j.data))return null;
  const included=new Map<string,Record<string,unknown>>();
  for(const x of Array.isArray(j.included)?j.included:[]){const r=rec(x);if(r&&typeof r.id==="string")included.set(r.id,r)}
  const pools:JettonPool[]=[]; let excluded=0; const seen=new Set<string>();
  const tokenIdentity=(rel:Record<string,unknown>,key:string)=>{
    const raw=rec(rec(rel[key])?.data)?.id;
    if(typeof raw!=="string"||!raw.startsWith("ton_"))return null;
    const address=raw.slice(4);
    return isValidTonAddress(address)?tonAddressIdentity(address):null;
  };
  for(const raw of j.data.slice(0,20)){const r=rec(raw),a=rec(r?.attributes); if(!r||!a)continue;
    const rel=rec(r.relationships)??{};
    const base=tokenIdentity(rel,"base_token"),quote=tokenIdentity(rel,"quote_token");
    if(!base||!quote||base===quote||(base!==id&&quote!==id)){excluded++;continue}
    const address=typeof a.address==="string"?a.address.trim():null;
    const poolId=address&&isValidTonAddress(address)?tonAddressIdentity(address):null;
    if(!address||!poolId){excluded++;continue}
    if(seen.has(poolId))continue; seen.add(poolId);
    const liq=num(a.reserve_in_usd); const vol=num(rec(a.volume_usd)?.h24);
    const tx=rec(rec(a.transactions)?.h24);
    if(liq===null||liq>1_000_000_000||!isReserveSupportedByTrading({liquidityUsd:liq,volume24hUsd:vol,buys24h:num(tx?.buys),sells24h:num(tx?.sells)})||(vol!==null&&vol>liq*100+100000)){excluded++;continue}
    const dexId=rec(rec(rel.dex)?.data)?.id; const dex=typeof dexId==="string"?sanitizeJettonText(rec(included.get(dexId)?.attributes)?.name,32):null;
    const created=typeof a.pool_created_at==="string"?Date.parse(a.pool_created_at):NaN;
    pools.push({address,name:sanitizeJettonText(a.name,48),dex,liquidityUsd:liq,volume24hUsd:vol,createdAt:Number.isFinite(created)?created:null});}
  pools.sort((a,b)=>b.liquidityUsd-a.liquidityUsd);
  return {pools,excluded};
}

/** Smallest units -> grouped human supply using the jetton's decimals, exact bigint math. */
export function formatJettonSupply(units:string|null,decimals:number|null):string|null{
  if(!units||!/^\d{1,40}$/.test(units)||decimals===null||!Number.isInteger(decimals)||decimals<0||decimals>18)return null;
  const n=BigInt(units),base=10n**BigInt(decimals);
  const whole=(n/base).toString().replace(/\B(?=(\d{3})+(?!\d))/g,",");
  const frac=decimals?(n%base).toString().padStart(decimals,"0").replace(/0+$/,""):"";
  return frac?`${whole}.${frac}`:whole;
}

export function jettonVerdict(x:Omit<JettonCheck,"verdict"|"verdictLabel"|"verdictSubtitle"|"reasons"|"unknowns">){
  const reasons:string[]=[],unknowns:string[]=[]; let level=0;
  const risk=(n:number,s:string)=>{level=Math.max(level,n);reasons.push(s)};
  if(x.indexerScam)risk(2,"Toncenter's indexer flags this master as scam.");
  if(x.copycatWarning)risk(2,"It uses a USDT/Tether name but is not SolPortal's pinned official USDT master.");
  if(x.officialPinned)reasons.push("This is the pinned official USDT master. Issuer mint/admin controls are expected for USDT.");
  // Zero-address admin is not addr_none and not "no admin": the flag stays
  // mintable and the code is unchecked, so it still scores — honestly worded.
  else if(x.mintable&&x.admin&&tonAddressIdentity(x.admin)===`0:${"0".repeat(64)}`)risk(1,"The contract says mintable=true with the zero address as admin (not addr_none). Jetton Check does not read the contract code, so what that allows is unproven here.");
  else if(x.mintable&&x.admin)risk(1,"An admin can mint more supply.");
  else if(x.mintable)risk(1,"The contract says it is mintable.");
  // Admin present but not mintable still scores (M-A2): with no contract-code
  // check, an admin may hold upgrade, blacklist or custom powers the indexer
  // rows do not show.
  else if(x.admin)risk(1,"Know this: an admin address is still present. Jetton Check does not read the contract code, so upgrade, blacklist or custom admin powers would not show here.");
  if(!x.adminKnown)unknowns.push("Admin control");
  if(x.mintable===null)unknowns.push("Mintable status");
  if(x.decimals===null)unknowns.push("Decimals");
  if(!x.totalSupplyUnits)unknowns.push("Total supply");
  if(!x.holders||x.holders.top10Pct===null)unknowns.push("Top-holder share");
  // Pinned official USDT only: issuer/exchange/pool concentration is expected,
  // so it is context, never a risk level by itself. Scam flag, missing core
  // data and pool/liquidity/volume/age checks below still gate the top indexer label.
  else if(x.officialPinned&&x.holders.top10Pct>=50)reasons.push(`Top 10 wallets hold ${x.holders.top10Pct}% of supply. For pinned official USDT that is shown as context, not scored by itself: pools, exchanges and the issuer can be among them.`);
  else if(x.holders.top10Pct>=80)risk(2,`Top 10 wallets hold ${x.holders.top10Pct}% of supply. Pools and exchanges can be among them.`);
  else if(x.holders.top10Pct>=50)risk(1,`Top 10 wallets hold ${x.holders.top10Pct}% of supply. Pools and exchanges can be among them.`);
  if(x.pools===null)unknowns.push("DEX pools");
  else if(!x.pools.length)risk(2,"No DEX pool retained after the identity and reserve filters was returned.");
  else {const liq=x.pools.reduce((s,p)=>s+p.liquidityUsd,0),vol=x.pools.reduce((s,p)=>s+(p.volume24hUsd??0),0);
    const pinnedOnly=x.poolScope==="pinned-pool-only";
    if(liq<1000)risk(2,pinnedOnly?"Thin pool: liquidity retained after the reserve filter is under $1,000.":"Pool liquidity retained after the reserve filter is under $1,000.");
    else if(liq<10000)risk(1,pinnedOnly?"Thin pool: liquidity retained after the reserve filter is under $10,000.":"Pool liquidity retained after the reserve filter is under $10,000.");
    if(vol<100)risk(1,"Reported 24-hour pool volume is under $100.");
    if(pinnedOnly){
      // One exact pin is not the token's pool list: what was not checked is
      // said as unknown (never scored as absent or old), and the pin itself
      // is an identity, not an endorsement.
      unknowns.push("Other DEX pools","Pool age");
      reasons.push("GeckoTerminal did not return a usable token-pool list, so only SolPortal's exact pinned pool for this master was checked. A pin is an identity, not safe or audited.");
      if(x.poolDataStale){const when=x.poolDataAt!==null&&Number.isFinite(x.poolDataAt)&&Math.abs(x.poolDataAt)<=8_640_000_000_000_000?new Date(x.poolDataAt).toISOString():null;
        reasons.push(`The pinned pool figures are stale last-good data${when?` from ${when}`:""}, not a live reading.`);}
    } else {const oldest=Math.min(...x.pools.map(p=>p.createdAt??Infinity));
      if(!Number.isFinite(oldest))unknowns.push("Pool age"); else if(x.at-oldest<7*86400000)risk(1,"The oldest pool retained after the reserve filter is under 7 days old.");}}
  if(x.excludedPools)reasons.push(`${x.excludedPools} pool row(s) were excluded by the identity or reserve filter.`);
  // Wherever the verdict travels, its limit travels with it (M-A2).
  reasons.push("Indexer data only: Toncenter and GeckoTerminal rows, with the contract code unchecked (no code hash, upgrade, blacklist or custom-logic check). SolPortal has not read this jetton's contract code, so no result here says the contract behaves like a standard jetton.");
  const verdict=(level===2?"high-risk":level===1?"risky":unknowns.length?"unknown":"no-indexer-flags") as JettonCheck["verdict"];
  return {verdict,verdictLabel:JETTON_VERDICT_LABEL[verdict],verdictSubtitle:verdict==="no-indexer-flags"?JETTON_NO_FLAGS_SUBTITLE:null,reasons,unknowns};
}
