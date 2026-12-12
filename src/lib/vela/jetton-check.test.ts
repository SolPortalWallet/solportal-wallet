// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe,it } from "node:test"; import assert from "node:assert/strict";
import { Address } from "@ton/core";
import { jettonVerdict,parseJettonHolders,parseJettonMaster,parseJettonPools } from "./jetton-check.ts";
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
});
