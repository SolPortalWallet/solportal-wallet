// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe,it } from "node:test"; import assert from "node:assert/strict";
import { Address } from "@ton/core";
import { formatJettonSupply,jettonVerdict,parseJettonHolders,parseJettonMaster,parseJettonPools } from "./jetton-check.ts";
import { USDT_MASTER } from "./ton-jetton.ts"; import { tonAddressIdentity } from "./ton-parse.ts";
const addr=(n:number)=>new Address(0,Buffer.alloc(32,n)).toString(); const M=addr(7),id=tonAddressIdentity(M)!;
describe("Jetton Check",()=>{
 it("master identity, controls and copycat",()=>{
  const x=parseJettonMaster({jetton_masters:[{address:id,total_supply:"1000",mintable:true,admin_address:addr(8),jetton_content:{name:"Tether USD",symbol:"USDT",decimals:"6"}}],metadata:{[id]:{token_info:[{type:"jetton_masters",is_scam:false}]}}},M)!;
  assert.equal(x.copycatWarning,true);assert.equal(x.decimals,6);assert.equal(x.mintable,true);
  const u=parseJettonMaster({jetton_masters:[{address:USDT_MASTER,total_supply:"1000",mintable:true,admin_address:addr(8),jetton_content:{symbol:"FAKE",decimals:"9"}}]},USDT_MASTER)!;
  assert.equal(u.officialPinned,true);assert.equal(u.symbol,"USDT");assert.equal(u.decimals,6);});
 it("holders require descending sorted rows",()=>{
  const rows=[600,100].map((b,i)=>({jetton:id,owner:addr(i+1),balance:String(b)}));
  assert.equal(parseJettonHolders({jetton_wallets:rows},M,"1000")?.top10Pct,70);
  assert.equal(parseJettonHolders({jetton_wallets:[...rows].reverse()},M,"1000")?.top10Pct,null);});
 it("fake pools excluded and missing data never looks ok",()=>{
  const p=parseJettonPools({data:[
   {attributes:{address:"a",name:"X / TON",reserve_in_usd:"50000",volume_usd:{h24:"1000"},pool_created_at:"2025-01-01T00:00:00Z"},relationships:{base_token:{data:{id:`ton_${M}`}}}},
   {attributes:{address:"b",reserve_in_usd:"5000000000",volume_usd:{h24:"1"}}}]},M)!;
  assert.equal(p.pools.length,1);assert.equal(p.excluded,1);
  const v=jettonVerdict({master:M,name:"X",symbol:"X",decimals:9,totalSupplyUnits:"1000",mintable:false,admin:null,adminKnown:true,indexerScam:false,officialPinned:false,copycatWarning:false,holders:null,pools:p.pools,excludedPools:1,at:Date.parse("2026-12-11")});
  assert.equal(v.verdict,"unknown");});
 it("pinned official USDT: issuer controls and concentration are context, other checks still gate",()=>{
  const pool={address:"p",name:"USDT / TON",dex:"Ston.fi",liquidityUsd:11995255,volume24hUsd:1269561,createdAt:Date.parse("2024-04-19")};
  const usdt={master:USDT_MASTER,name:"Tether USD",symbol:"USDT",decimals:6,totalSupplyUnits:"14299760025100000",mintable:true,admin:addr(8),adminKnown:true,indexerScam:false,officialPinned:true,copycatWarning:false,holders:{sampled:100,atLeast:true,top10Pct:81.42},pools:[pool],excludedPools:0,at:Date.parse("2026-12-11")};
  const ok=jettonVerdict(usdt);
  assert.equal(ok.verdict,"looks-ok");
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
});
