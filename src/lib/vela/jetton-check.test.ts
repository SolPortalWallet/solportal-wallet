// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe,it } from "node:test"; import assert from "node:assert/strict";
import { Address } from "@ton/core";
import { formatJettonSupply,JETTON_NO_FLAGS_SUBTITLE,JETTON_VERDICT_LABEL,jettonVerdict,parseJettonHolders,parseJettonMaster,parseJettonPools } from "./jetton-check.ts";
import { USDT_MASTER } from "./ton-jetton.ts"; import { tonAddressIdentity } from "./ton-parse.ts";
const addr=(n:number)=>new Address(0,Buffer.alloc(32,n)).toString(); const M=addr(7),id=tonAddressIdentity(M)!;
// One GeckoTerminal pool row with proven identity by default: this master as base,
// native TON placeholder (addr(0)) as quote, checksum-valid pool address.
const poolRow=(over:Record<string,unknown>={},rel?:unknown,master=M)=>({attributes:{address:addr(20),name:"X / TON",reserve_in_usd:"50000",volume_usd:{h24:"1000"},transactions:{h24:{buys:100,sells:90}},pool_created_at:"2025-01-01T00:00:00Z",...over},
 relationships:rel??{base_token:{data:{id:`ton_${master}`}},quote_token:{data:{id:`ton_${addr(0)}`}}}});
// The ordinary scope: a usable GeckoTerminal token-pool list, read at check time.
const tokenPools={poolScope:"token-pools" as const,poolDataAt:Date.parse("2026-12-11"),poolDataStale:false};
describe("Jetton Check",()=>{
 it("master identity, controls and copycat",()=>{
  const x=parseJettonMaster({jetton_masters:[{address:id,total_supply:"1000",mintable:true,admin_address:addr(8),jetton_content:{name:"Tether USD",symbol:"USDT",decimals:"6"}}],metadata:{[id]:{token_info:[{type:"jetton_masters",is_scam:false}]}}},M)!;
  assert.equal(x.copycatWarning,true);assert.equal(x.decimals,6);assert.equal(x.mintable,true);
  const u=parseJettonMaster({jetton_masters:[{address:USDT_MASTER,total_supply:"1000",mintable:true,admin_address:addr(8),jetton_content:{symbol:"FAKE",decimals:"9"}}]},USDT_MASTER)!;
  assert.equal(u.officialPinned,true);assert.equal(u.symbol,"USDT");assert.equal(u.decimals,6);
  // Live Toncenter v3 keys metadata with uppercase hex; domain-form copycats still warn.
  const ab=new Address(0,Buffer.from("ab".repeat(32),"hex")).toString(),abId=tonAddressIdentity(ab)!;
  const c=parseJettonMaster({jetton_masters:[{address:abId.toUpperCase(),total_supply:"1000",mintable:false,admin_address:null,jetton_content:{name:"Tether.click",symbol:"USDT.io",decimals:"6"}}],metadata:{[abId.toUpperCase()]:{token_info:[{type:"jetton_masters",is_scam:true}]}}},ab)!;
  assert.equal(c.indexerScam,true);assert.equal(c.copycatWarning,true);});
 it("holders require descending sorted rows",()=>{
  const rows=[600,100].map((b,i)=>({jetton:id,owner:addr(i+1),balance:String(b)}));
  assert.equal(parseJettonHolders({jetton_wallets:rows},M,"1000")?.top10Pct,70);
  assert.equal(parseJettonHolders({jetton_wallets:[...rows].reverse()},M,"1000")?.top10Pct,null);});
 it("fake pools excluded and missing data never reaches the top label",()=>{
  const p=parseJettonPools({data:[poolRow(),poolRow({address:addr(21),reserve_in_usd:"5000000000",volume_usd:{h24:"1"}})]},M)!;
  assert.equal(p.pools.length,1);assert.equal(p.excluded,1);
  const v=jettonVerdict({master:M,name:"X",symbol:"X",decimals:9,totalSupplyUnits:"1000",mintable:false,admin:null,adminKnown:true,indexerScam:false,officialPinned:false,copycatWarning:false,holders:null,pools:p.pools,excludedPools:1,...tokenPools,at:Date.parse("2026-12-11")});
  assert.equal(v.verdict,"unknown");});
 it("pinned official USDT: issuer controls and concentration are context, other checks still gate",()=>{
  const pool={address:"p",name:"USDT / TON",dex:"Ston.fi",liquidityUsd:11995255,volume24hUsd:1269561,createdAt:Date.parse("2024-04-19")};
  const usdt={master:USDT_MASTER,name:"Tether USD",symbol:"USDT",decimals:6,totalSupplyUnits:"14299760025100000",mintable:true,admin:addr(8),adminKnown:true,indexerScam:false,officialPinned:true,copycatWarning:false,holders:{sampled:100,atLeast:true,top10Pct:81.42},pools:[pool],excludedPools:0,...tokenPools,at:Date.parse("2026-12-11")};
  const ok=jettonVerdict(usdt);
  assert.equal(ok.verdict,"no-indexer-flags");
  assert.ok(ok.reasons.some(r=>r.includes("81.42%")&&r.includes("context, not scored by itself")));
  assert.equal(jettonVerdict({...usdt,indexerScam:true}).verdict,"high-risk");
  assert.equal(jettonVerdict({...usdt,holders:null}).verdict,"unknown");
  assert.equal(jettonVerdict({...usdt,totalSupplyUnits:null}).verdict,"unknown");
  assert.equal(jettonVerdict({...usdt,pools:null}).verdict,"unknown");
  assert.equal(jettonVerdict({...usdt,pools:[]}).verdict,"high-risk");
  assert.equal(jettonVerdict({...usdt,pools:[{...pool,liquidityUsd:500}]}).verdict,"high-risk");
  assert.equal(jettonVerdict({...usdt,pools:[{...pool,volume24hUsd:0}]}).verdict,"risky");
  // Same concentration on any other jetton stays strict.
  const other={...usdt,master:M,name:"X",symbol:"X",mintable:false,admin:null,officialPinned:false};
  assert.equal(jettonVerdict(other).verdict,"high-risk");
  assert.equal(jettonVerdict({...other,holders:{sampled:100,atLeast:true,top10Pct:50}}).verdict,"risky");});
 it("human supply and friendly admin",()=>{
  assert.equal(formatJettonSupply("14299760025100000",6),"14,299,760,025.1");
  assert.equal(formatJettonSupply("1000000",6),"1");
  assert.equal(formatJettonSupply("1",6),"0.000001");
  assert.equal(formatJettonSupply("1234567",0),"1,234,567");
  assert.equal(formatJettonSupply("1000",null),null);
  assert.equal(formatJettonSupply(null,6),null);
  const raw="0:6440fe3c69410383963945173c4b11479bf0b9b4d7090e58777bda581c2f9998";
  const u=parseJettonMaster({jetton_masters:[{address:USDT_MASTER,total_supply:"1000",mintable:true,admin_address:raw,jetton_content:{}}]},USDT_MASTER)!;
  assert.equal(u.admin,Address.parseRaw(raw).toString({bounceable:false,testOnly:false}));
  assert.equal(tonAddressIdentity(u.admin!),raw);});
 it("pool identity is required: both tokens, this master, checksum-valid pool (M-A2)",()=>{
  const rel=(b?:string,q?:string)=>({...(b?{base_token:{data:{id:`ton_${b}`}}}:{}),...(q?{quote_token:{data:{id:`ton_${q}`}}}:{})});
  const badChecksum=addr(20).slice(0,47)+(addr(20).endsWith("A")?"B":"A");
  const cases=[
   poolRow({},{}), // no relationships at all
   poolRow({},rel(M)), // quote missing
   poolRow({},rel(undefined,M)), // base missing
   poolRow({},rel(addr(9),addr(0))), // neither side is this master
   poolRow({},rel(M,M)), // both sides the same token
   poolRow({},rel("not-an-address",addr(0))),
   poolRow({address:"a"}), // pool address is any string
   poolRow({address:badChecksum}),
  ];
  for(const row of cases){const p=parseJettonPools({data:[row]},M)!;assert.equal(p.pools.length,0,JSON.stringify(row));assert.equal(p.excluded,1);}
  // Master as the quote side, and EQ/UQ/raw copies of one pool, still work once.
  const quoted=parseJettonPools({data:[poolRow({},rel(addr(0),M))]},M)!;
  assert.equal(quoted.pools.length,1);
  const dup=parseJettonPools({data:[poolRow(),poolRow({address:new Address(0,Buffer.alloc(32,20)).toString({bounceable:false})}),poolRow({address:tonAddressIdentity(addr(20))})]},M)!;
  assert.equal(dup.pools.length,1,"one pool in three encodings is one pool");});
 it("reserve-vs-volume floors: $900M on $101 and missing volume never retained (M-A2)",()=>{
  assert.equal(parseJettonPools({data:[poolRow({reserve_in_usd:"900000000",volume_usd:{h24:"101"}})]},M)!.pools.length,0);
  assert.equal(parseJettonPools({data:[poolRow({reserve_in_usd:"500000",volume_usd:{}})]},M)!.pools.length,0);
  assert.equal(parseJettonPools({data:[poolRow({reserve_in_usd:"500000",volume_usd:{h24:"50"},transactions:{h24:{buys:1,sells:0}}})]},M)!.pools.length,0);
  assert.equal(parseJettonPools({data:[poolRow({reserve_in_usd:"0"})]},M)!.pools.length,0);
  assert.equal(parseJettonPools({data:[poolRow({reserve_in_usd:"12000000",volume_usd:{h24:"1200000"}})]},M)!.pools.length,1,"deep active pool stays");});
 it("admin present scores, and No indexer flags always carries the indexer-only label (M-A2)",()=>{
  const pools=parseJettonPools({data:[poolRow({reserve_in_usd:"500000",volume_usd:{h24:"50000"}})]},M)!.pools;
  const base={master:M,name:"X",symbol:"X",decimals:9,totalSupplyUnits:"1000",mintable:false,admin:null,adminKnown:true,indexerScam:false,officialPinned:false,copycatWarning:false,holders:{sampled:100,atLeast:true,top10Pct:20},pools,excludedPools:0,...tokenPools,at:Date.parse("2026-12-11")};
  const ok=jettonVerdict(base);
  assert.equal(ok.verdict,"no-indexer-flags");
  assert.ok(ok.reasons.some(r=>r.includes("Indexer data only")&&r.includes("contract code unchecked")));
  const admin=jettonVerdict({...base,admin:addr(8)});
  assert.equal(admin.verdict,"risky","admin + non-mintable is not nothing");
  assert.ok(admin.reasons.some(r=>r.startsWith("Know this: an admin address is still present")));
  // mintable=true + zero-address admin (the 2026-12-13 pins): still risky,
  // never "no admin" and never a live admin who can mint.
  const zero=jettonVerdict({...base,mintable:true,admin:"EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c"});
  assert.equal(zero.verdict,"risky");
  assert.ok(zero.reasons.some(r=>r.includes("zero address as admin (not addr_none)")));
  assert.ok(!zero.reasons.some(r=>r.includes("An admin can mint")));});
 it("official USDT phone case still No indexer flags through the real pool parser, fake identity does not",()=>{
  const row=poolRow({name:"USDT / TON",reserve_in_usd:"11995255",volume_usd:{h24:"1269561"},pool_created_at:"2024-04-19T00:00:00Z"},undefined,USDT_MASTER);
  const parsed=parseJettonPools({data:[row]},USDT_MASTER)!;
  assert.equal(parsed.pools.length,1);
  const usdt={master:USDT_MASTER,name:"Tether USD",symbol:"USDT",decimals:6,totalSupplyUnits:"14299760025100000",mintable:true,admin:addr(8),adminKnown:true,indexerScam:false,officialPinned:true,copycatWarning:false,holders:{sampled:100,atLeast:true,top10Pct:81.42},pools:parsed.pools,excludedPools:parsed.excluded,...tokenPools,at:Date.parse("2026-12-11")};
  const ok=jettonVerdict(usdt);
  assert.equal(ok.verdict,"no-indexer-flags");
  assert.ok(ok.reasons.some(r=>r.includes("Indexer data only")));
  // No USDT exemption for pool identity or reserve floors.
  assert.equal(parseJettonPools({data:[poolRow({}, {}, USDT_MASTER)]},USDT_MASTER)!.pools.length,0);
  assert.equal(parseJettonPools({data:[poolRow({reserve_in_usd:"900000000",volume_usd:{h24:"101"}},undefined,USDT_MASTER)]},USDT_MASTER)!.pools.length,0);});
 it("pinned-pool-only: other pools and age unknown, never No indexer flags, thin and stale said plainly",()=>{
  const pool={address:addr(20),name:"X / GRAM",dex:"STON.fi",liquidityUsd:500000,volume24hUsd:50000,createdAt:null};
  const base={master:M,name:"X",symbol:"X",decimals:9,totalSupplyUnits:"1000",mintable:false,admin:null,adminKnown:true,indexerScam:false,officialPinned:false,copycatWarning:false,holders:{sampled:100,atLeast:true,top10Pct:20},pools:[pool],excludedPools:0,poolScope:"pinned-pool-only" as const,poolDataAt:Date.parse("2026-12-11T12:00:00Z"),poolDataStale:false,at:Date.parse("2026-12-11T13:00:00Z")};
  // Deep and active, but one pin is not the pool list.
  const deep=jettonVerdict(base);
  assert.equal(deep.verdict,"unknown");
  assert.deepEqual(deep.unknowns,["Other DEX pools","Pool age"]);
  assert.ok(deep.reasons.some(r=>r.includes("only SolPortal's exact pinned pool for this master was checked")&&r.includes("not safe or audited")));
  const thin=jettonVerdict({...base,pools:[{...pool,liquidityUsd:3816,volume24hUsd:1310}]});
  assert.equal(thin.verdict,"risky");
  assert.ok(thin.reasons.includes("Thin pool: liquidity retained after the reserve filter is under $10,000."));
  assert.equal(jettonVerdict({...base,pools:[{...pool,liquidityUsd:500,volume24hUsd:1310}]}).verdict,"high-risk");
  const stale=jettonVerdict({...base,poolDataStale:true});
  assert.ok(stale.reasons.some(r=>r.includes("stale last-good data from 2026-12-11T12:00:00.000Z")&&r.includes("not a live reading")));
  // The same deep pool through the token-pool list, age known, can reach the top label.
  assert.equal(jettonVerdict({...base,...tokenPools,pools:[{...pool,createdAt:Date.parse("2025-01-01")}]}).verdict,"no-indexer-flags");});
 it("audit fixture is at most No indexer flags, with the contract-unchecked subtitle everywhere in the result",()=>{
  const at=Date.parse("2026-12-11T12:00:00Z");
  const v=jettonVerdict({master:M,name:"X",symbol:"X",decimals:9,totalSupplyUnits:"1000",mintable:false,admin:null,adminKnown:true,indexerScam:false,officialPinned:false,copycatWarning:false,
   holders:{sampled:100,atLeast:true,top10Pct:49},pools:[{address:addr(20),name:"X / TON",dex:null,liquidityUsd:10000,volume24hUsd:100,createdAt:at-7*86400000}],excludedPools:0,...tokenPools,at});
  assert.equal(v.verdict,"no-indexer-flags");
  assert.equal(v.verdictLabel,"No indexer flags");
  assert.equal(v.verdictSubtitle,JETTON_NO_FLAGS_SUBTITLE);
  assert.equal(JETTON_NO_FLAGS_SUBTITLE,"Pool and holder data only. SolPortal has not read this jetton's contract code.");
  assert.ok(!JSON.stringify(v).includes("Looks OK")&&!Object.values(JETTON_VERDICT_LABEL).includes("Looks OK"));
  assert.ok(v.reasons.some(r=>r.includes("has not read this jetton's contract code")));
  // Copycat / mintable keep their honest states and carry no top subtitle.
  const base={master:M,name:"X",symbol:"X",decimals:9,totalSupplyUnits:"1000",mintable:false,admin:null,adminKnown:true,indexerScam:false,officialPinned:false,copycatWarning:false,holders:{sampled:100,atLeast:true,top10Pct:20},pools:[{address:addr(20),name:"X",dex:null,liquidityUsd:500000,volume24hUsd:50000,createdAt:Date.parse("2025-01-01")}],excludedPools:0,...tokenPools,at};
  assert.deepEqual([jettonVerdict({...base,copycatWarning:true}).verdict,jettonVerdict({...base,copycatWarning:true}).verdictSubtitle],["high-risk",null]);
  assert.equal(jettonVerdict({...base,mintable:true,admin:addr(8)}).verdict,"risky");});
});
