// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Read-only Jetton Check: Toncenter v3 master/holders + GeckoTerminal TON pools. Cached, rate-limited, no wallet data/tracking. */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps, upstreamBudgetOps } from "@/lib/upstream-budget.server";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import { jettonVerdict, parseJettonHolders, parseJettonMaster, parseJettonPools, type JettonCheck } from "@/lib/vela/jetton-check";
export type Deps={fetch?:typeof fetch;now?:number;env?:NodeJS.Dict<string>};
const cache=new Map<string,{at:number;body:JettonCheck}>();
async function getJson(deps:Deps,url:string,headers:Record<string,string>={}){try{const r=await (deps.fetch??fetch)(url,{headers:{accept:"application/json",...headers},signal:AbortSignal.timeout(7000)});return r.ok?await r.json().catch(()=>null):null}catch{return null}}
export async function fetchJettonCheck(master:string,deps:Deps={}):Promise<JettonCheck|null>{
 const at=deps.now??Date.now(),key=(deps.env??process.env).TONCENTER_API_KEY?.trim(),h:Record<string,string>=key?{"X-API-Key":key}:{};
 const m=encodeURIComponent(master);
 // Sequential Toncenter calls: anonymous tier is about 1 rps. 429 becomes unavailable, no retry loop.
 const masterJson=await getJson(deps,`https://toncenter.com/api/v3/jetton/masters?address=${m}&limit=1&offset=0`,h);
 const base=masterJson?parseJettonMaster(masterJson,master):null; if(!base)return null;
 const holdersJson=await getJson(deps,`https://toncenter.com/api/v3/jetton/wallets?jetton_address=${m}&exclude_zero_balance=true&limit=100&offset=0&sort=desc`,h);
 const poolsJson=await getJson(deps,`https://api.geckoterminal.com/api/v2/networks/ton/tokens/${m}/pools?include=dex,base_token,quote_token&page=1`);
 const parsedPools=poolsJson?parseJettonPools(poolsJson,master):null;
 const partial={master,...base,holders:holdersJson?parseJettonHolders(holdersJson,master,base.totalSupplyUnits):null,pools:parsedPools?.pools??null,excludedPools:parsedPools?.excluded??0,at};
 return {...partial,...jettonVerdict(partial)};
}
export async function handleJettonCheck(request:Request,deps:Deps={}){
 const json=(b:unknown,s=200)=>Response.json(b,{status:s,headers:{"cache-control":"no-store"}});
 if(!isFirstPartyBrowserRequest(request))return json({error:"This endpoint is only for the SolPortal app."},403);
 const check=validateTonAddress(new URL(request.url).searchParams.get("address"));
 if(!check.ok||check.address.length!==48)return json({error:"Paste a full TON jetton master address."},400);
 const now=deps.now??Date.now(),hit=cache.get(check.address);
 if(hit&&now-hit.at<120000)return json(hit.body);
 const ip=clientIp(request),rate=await getRateStore().consume(now,[{key:"jettoncheck:global",limit:120,windowMs:60000},{key:`jettoncheck:${ip}`,limit:10,windowMs:60000},...toncenterBudgetOps("read",TONCENTER_COST.jettonCheck,process.env,ip),...upstreamBudgetOps("geckoterminal",1)]);
 if(!rate.ok)return json({error:"Busy. Try again in a minute."},429);
 const body=await fetchJettonCheck(check.address,deps);
 if(!body)return json({error:"No jetton master was returned for that address, or Toncenter is unavailable."},404);
 cache.set(check.address,{at:now,body}); if(cache.size>1000)cache.delete(cache.keys().next().value!);
 return json(body);
}
