// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Playground (Practice mode) version of "Swap to other chains". A simulation only:
 *
 * - The estimate is simulated locally (option A): no server quote, no too-small
 *   route error, no shared quote budget spent while recording a demo.
 * - It NEVER calls any quote or swap-creation endpoint, never creates an Instaswap order, and never signs or
 *   sends SOL (devnet or mainnet). On completion the caller mirrors the result in Practice balances only:
 *   practice SOL is debited once and the practice coin is credited on Practice Home (see
 *   applyPracticeXchainCredit). Nothing here can reach a Mainnet Wallet or a real balance.
 *
 * Keep this module free of the swap-creation and send paths; xchain-practice.test.ts checks for them.
 */
import { XCHAIN_STEPS } from "@/lib/vela/xchain";
import { chainForXchainId, isBigXchainId, type XchainChainId } from "@/lib/vela/xchain-targets";
import { otherChainRowVisible } from "@/lib/vela/other-chain-visibility";
import { isOtherEcosystemCoinId, isXchainBuyableRegistryCoinId, OTHER_ECOSYSTEM_COINS } from "@/lib/vela/other-ecosystem-registry";

/** Plain label shown on every practice screen. */
export const PRACTICE_LABEL = "Practice — no real coins move";
export const PRACTICE_DONE = "Practice swap complete — no real coins moved";

/** Simulated steps, the same four the real tracker shows. */
export const PRACTICE_STEPS = XCHAIN_STEPS;
/** Pause between simulated steps (ms). Short: it only illustrates the flow. */
export const PRACTICE_STEP_MS = 1_200;

export type PracticeCheck = { ok: true; amount: string } | { ok: false; reason: string };

/**
 * Practice-only amount parser: plain decimal, max 9 decimals, > 0, normalized
 * ("5.50" -> "5.5", ".5" -> "0.5"), else null. Deliberately NOT the shared
 * mainnet parser in xchain.ts — that one enforces the real 1 SOL beta cap for
 * quote/swap/send and must never be loosened for the demo. Practice has no
 * cap (Joe 2026-12-22); the practice balance is the only bound.
 */
function parsePracticeAmount(input: string): string | null {
  const s = input.trim();
  if (!/^\d{1,15}(\.\d{1,9})?$/.test(s) && !/^\.\d{1,9}$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  const [whole = "0", frac = ""] = s.split(".");
  const w = String(Number(whole || "0"));
  const f = frac.replace(/0+$/, "");
  return f ? `${w}.${f}` : w;
}

/**
 * Pure rule for the practice form: a readable amount and no more than the
 * Playground's simulated SOL. An unknown balance fails closed.
 */
export function checkPracticeAmount(input: string, simulatedSol: number | null): PracticeCheck {
  if (!input.trim()) return { ok: false, reason: "Enter an amount." };
  const amount = parsePracticeAmount(input);
  if (!amount) return { ok: false, reason: "Enter a valid amount." };
  if (simulatedSol === null || !Number.isFinite(simulatedSol) || Number(amount) > simulatedSol)
    return { ok: false, reason: "Not enough practice SOL in this Playground wallet." };
  return { ok: true, amount };
}

/**
 * Amount for a Practice percent chip (25/50/75/100), mirroring the mainnet
 * sheet's chips but bounded by the practice balance only — never a mainnet
 * balance, never the 1 SOL beta cap. Floored to 9 decimals so a chip can
 * never exceed the balance; unknown/empty balance fails closed (null).
 */
export function practicePercentAmount(simulatedSol: number | null, pct: number): string | null {
  if (simulatedSol === null || !Number.isFinite(simulatedSol) || simulatedSol <= 0 || simulatedSol > 1_000_000) return null; // absurd/tampered balance fails closed, never hangs the decrement loop
  if (![25, 50, 75, 100].includes(pct)) return null;
  let units = Math.floor(((simulatedSol * pct) / 100 + 1e-12) * 1e9);
  while (units > 0 && units / 1e9 > simulatedSol) units -= 1;
  if (units <= 0) return null;
  return parsePracticeAmount((units / 1e9).toFixed(9));
}

/**
 * Clearly fake practice recipient per chain kind, auto-filled so the demo
 * never asks for a real address. Deliberately not a usable address (the EVM
 * one is not hex, the others carry the word PRACTICE), so real funds can
 * never be sent to it by mistake. Never derived from any phrase: skip-phrase
 * sandbox wallets have none, and a shown real 0x would invite real funds.
 */
export function practiceAddress(chain: XchainChainId): string {
  if (chain === "ton") return "UQPRACTICE-practice-address-no-real-delivery";
  if (chain === "btc") return "bc1practicepracticepracticepracticepractice";
  return "0xPRACTICE00000000000000000000000000000000";
}

/** True only for the auto-filled practice address of this chain. */
export function isPracticeAddress(chain: XchainChainId, value: string): boolean {
  return value.trim() === practiceAddress(chain);
}

export type PracticeEstimate = {
  /** Simulated units out, null when the coin has no illustrative rate (never invented). */
  estimatedOut: number | null;
  estimatedOutUsd: number;
  feeUsd: number;
  simulated: true;
};

/**
 * Illustrative rates for the simulated estimate only. Round numbers on
 * purpose and labelled simulated on screen: this is a demo of the flow,
 * never a market quote. Unknown coins get a simulated USD value only.
 */
const ILLUSTRATIVE_USD: Record<string, number> = {
  SOL: 60,
  ETH: 3000,
  BTC: 90000,
  BNB: 600,
  GRAM: 1.5,
  TON: 1.5,
  USDC: 1,
  USDT: 1,
};

/** Simulated local estimate: 1% illustrative fee, no network, no minimum. */
export function simulatedPracticeEstimate(amountSol: string, symbol: string): PracticeEstimate | null {
  const amount = Number(amountSol);
  if (!(amount > 0) || !Number.isFinite(amount)) return null;
  const grossUsd = amount * ILLUSTRATIVE_USD.SOL!;
  const feeUsd = grossUsd * 0.01;
  const estimatedOutUsd = grossUsd - feeUsd;
  const rate = ILLUSTRATIVE_USD[symbol.toUpperCase()];
  return {
    estimatedOut: rate ? estimatedOutUsd / rate : null,
    estimatedOutUsd,
    feeUsd,
    simulated: true,
  };
}

export type PracticeResult = {
  /** Local id for the simulated run; never an Instaswap order id. */
  id: string;
  amountSol: string;
  to: string;
  estimatedOut: number | null;
  simulated: true;
};

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });

/**
 * Runs the simulated swap: walks the four steps with a short pause each and returns a result marked
 * `simulated`. Makes no network call of any kind.
 */
export async function runPracticeSwap(
  input: { amountSol: string; to: string; estimatedOut: number | null },
  opts: { onStep?: (index: number) => void; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; signal?: AbortSignal } = {},
): Promise<PracticeResult> {
  const sleep = opts.sleep ?? wait;
  for (let i = 0; i < PRACTICE_STEPS.length; i++) {
    // Checked here as well as in the default wait, so a cancelled run can
    // never resolve (and therefore never credit) even if a sleep ignores it.
    if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    opts.onStep?.(i);
    await sleep(PRACTICE_STEP_MS, opts.signal);
    if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  }
  return { id: `practice-${Date.now().toString(36)}`, amountSol: input.amountSol, to: input.to, estimatedOut: input.estimatedOut, simulated: true };
}

/* ---------------- Practice Home credit ---------------- */

/**
 * One credited practice coin on another chain, keyed by destination id
 * ("eth.eth", "btc.btc", "ton.gram"…). `usd` is the simulated value at
 * credit time (illustrative rates above), never a live price.
 */
export type PracticeChainHolding = {
  targetId: string;
  chain: XchainChainId;
  symbol: string;
  name: string;
  amount: number;
  usd: number;
};
export type PracticeChainHoldings = Record<string, PracticeChainHolding>;

/** Native practice coins always listed on Practice Home (Joe 2026-12-22: big four are fixtures, zero included). */
export const PRACTICE_CHAIN_ROWS: Array<{ targetId: string; chain: XchainChainId; symbol: string; name: string; icon: string }> = [
  { targetId: "eth.eth", chain: "eth", symbol: "ETH", name: "Ethereum", icon: "/tokens/eth.webp" },
  { targetId: "bsc.bnb", chain: "bsc", symbol: "BNB", name: "BNB Chain", icon: "/tokens/bnb-v2.svg" },
  { targetId: "btc.btc", chain: "btc", symbol: "BTC", name: "Bitcoin", icon: "/tokens/btc.webp" },
  { targetId: "ton.gram", chain: "ton", symbol: "GRAM", name: "Gram on TON", icon: "/tokens/gram-v2.svg" },
];

const CHAIN_ICON: Record<XchainChainId, string> = {
  ton: "/tokens/gram-v2.svg",
  eth: "/tokens/eth.webp",
  bsc: "/tokens/bnb-v2.svg",
  btc: "/tokens/btc.webp",
};

/** Holdings key for a destination: the internal ton.ton id credits the one GRAM row, never a second TON row. */
export function practiceCreditTargetId(targetId: string): string {
  return targetId === "ton.ton" ? "ton.gram" : targetId;
}

export type PracticeChainHomeRow = PracticeChainHolding & { icon: string; native: boolean };

/**
 * Rows Practice Home lists: the big four always (Joe 2026-12-22), at zero on a
 * fresh/reset wallet and filled by a credit when one lands, then any other
 * credited big practice coin by simulated value. A malformed credited amount
 * reads as the zero fixture row, never as invented units.
 */
export function practiceChainHomeRows(holdings: PracticeChainHoldings): PracticeChainHomeRow[] {
  const nativeIds = new Set(PRACTICE_CHAIN_ROWS.map((row) => row.targetId));
  const rows: PracticeChainHomeRow[] = PRACTICE_CHAIN_ROWS.map((row) => {
    const held = holdings[row.targetId];
    const amount = held && Number.isFinite(held.amount) && held.amount > 0 ? held.amount : 0;
    return {
      targetId: row.targetId,
      chain: row.chain,
      symbol: row.symbol,
      name: row.name,
      amount,
      usd: amount > 0 && Number.isFinite(held?.usd) && held!.usd >= 0 ? held!.usd : 0,
      icon: row.icon,
      native: true,
    };
  });
  // Registry coins (USDC/USDT Ethereum) always list too, zero included — Home detection first.
  const registryRows: PracticeChainHomeRow[] = OTHER_ECOSYSTEM_COINS.filter((coin) => coin.id !== "eth.usdc" && (coin.chain !== "bsc" || (holdings[coin.id]?.amount ?? 0) > 0)).map((coin) => { // BSC stables: held-only Home truth, Send hidden for now
    const held = holdings[coin.id];
    const amount = held && Number.isFinite(held.amount) && held.amount > 0 ? held.amount : 0;
    return { targetId: coin.id, chain: coin.chain, symbol: coin.symbol, name: coin.name, amount, usd: amount > 0 && Number.isFinite(held?.usd) && held!.usd >= 0 ? held!.usd : 0, icon: coin.icon ?? CHAIN_ICON[coin.chain], native: false };
  });
  const extra = Object.values(holdings)
    .filter((held) => !nativeIds.has(held.targetId) && !isOtherEcosystemCoinId(held.targetId) && isBigXchainId(held.targetId) && otherChainRowVisible(held.amount, false)) // big coins only: an old credited CAP row no longer lists
    .sort((a, b) => b.usd - a.usd)
    .map((held) => ({ ...held, icon: CHAIN_ICON[held.chain], native: false }));
  return [...rows, ...registryRows, ...extra];
}

/**
 * USD value of every credited practice coin, for the Practice Home total. A live
 * price (keyed by target id) values the row at amount × price, like the Solana
 * practice rows; without one the simulated credit value stands. Non-big practice
 * holdings are not listed, so not counted.
 */
export function practiceChainUsd(
  holdings: PracticeChainHoldings,
  livePrices?: Record<string, number | null | undefined>,
): number {
  return Object.values(holdings).reduce((sum, held) => {
    if (held.targetId === "eth.usdc") return sum; // Home row removed (Joe 2026-12-30): invisible value never totals
    if (!isBigXchainId(held.targetId) && !isOtherEcosystemCoinId(held.targetId)) return sum;
    if (!Number.isFinite(held.amount) || held.amount <= 0) return sum; // malformed credit counts nothing, like its zero row
    const price = livePrices?.[practiceCreditTargetId(held.targetId)];
    const simulated = Number.isFinite(held.usd) && held.usd >= 0 ? held.usd : 0;
    return sum + (typeof price === "number" && Number.isFinite(price) && price > 0 ? held.amount * price : simulated);
  }, 0);
}

export type PracticeXchainCredit = {
  /** The simulated run's local id; applying the same id twice counts once. */
  id: string;
  amountSol: string;
  target: { id: string; chain: XchainChainId; symbol: string; name: string };
  estimatedOut: number | null;
  estimatedOutUsd: number;
  /** True only for the auto-filled practice address (this Playground wallet's own practice address). */
  toPracticeAddress: boolean;
};

export type PracticeXchainOutcome = "credited" | "debited" | "duplicate" | "refused";

const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9);
const hasControlChar = (value: string) => [...value].some((ch) => ch.charCodeAt(0) < 32);
const round9 = (n: number) => Math.round(n * 1e9) / 1e9;

/**
 * Pure rule for mirroring a finished practice swap in Practice balances.
 * Debit and credit are one step: either both happen or neither does.
 *
 * - Replay/double-tap: an id already applied is a duplicate, balances untouched.
 * - The credit must match the simulated estimate for the amount and coin
 *   exactly, so a tampered or stale result cannot invent units or value.
 * - A coin with no illustrative rate (estimatedOut null) is refused whole:
 *   no units are invented and no practice SOL is debited for it.
 * - An edited (non-practice) recipient debits practice SOL with no Home
 *   credit, like sending to someone else; only the practice address credits.
 * - Insufficient practice SOL at completion refuses whole, never partial.
 */
export function applyPracticeXchainCredit(
  state: { sol: number | null; chainHoldings: PracticeChainHoldings; appliedIds: readonly string[] },
  credit: PracticeXchainCredit,
): { outcome: PracticeXchainOutcome; sol: number | null; chainHoldings: PracticeChainHoldings; appliedIds: string[] } {
  const unchanged = (outcome: PracticeXchainOutcome) => ({
    outcome,
    sol: state.sol,
    chainHoldings: state.chainHoldings,
    appliedIds: [...state.appliedIds],
  });
  if (!/^practice-[a-z0-9-]{1,64}$/.test(credit.id)) return unchanged("refused");
  if (state.appliedIds.includes(credit.id)) return unchanged("duplicate");
  const check = checkPracticeAmount(credit.amountSol, state.sol);
  if (!check.ok || check.amount !== credit.amountSol) return unchanged("refused");
  const targetId = practiceCreditTargetId(credit.target.id);
  if (!isBigXchainId(targetId) && !isXchainBuyableRegistryCoinId(targetId)) return unchanged("refused"); // big + buyable registry coins only; PR5 BSC stables send-only here not just in the panel
  if (chainForXchainId(targetId) !== credit.target.chain) return unchanged("refused");
  if (!/^[A-Za-z0-9]{1,16}$/.test(credit.target.symbol)) return unchanged("refused");
  if (!credit.target.name || credit.target.name.length > 64 || hasControlChar(credit.target.name)) return unchanged("refused");
  const estimate = simulatedPracticeEstimate(credit.amountSol, credit.target.symbol);
  if (!estimate || estimate.estimatedOut === null || credit.estimatedOut === null) return unchanged("refused");
  if (!close(credit.estimatedOut, estimate.estimatedOut) || !close(credit.estimatedOutUsd, estimate.estimatedOutUsd))
    return unchanged("refused");

  const sol = round9((state.sol ?? 0) - Number(credit.amountSol));
  const appliedIds = [...state.appliedIds, credit.id].slice(-100);
  if (!credit.toPracticeAddress) return { outcome: "debited", sol, chainHoldings: state.chainHoldings, appliedIds };
  const prev = state.chainHoldings[targetId];
  const held: PracticeChainHolding = {
    targetId,
    chain: credit.target.chain,
    symbol: credit.target.symbol.toUpperCase(),
    name: credit.target.name,
    amount: (prev?.amount ?? 0) + estimate.estimatedOut,
    usd: Math.round(((prev?.usd ?? 0) + estimate.estimatedOutUsd) * 1e6) / 1e6,
  };
  return { outcome: "credited", sol, chainHoldings: { ...state.chainHoldings, [targetId]: held }, appliedIds };
}

/** Persisted practice chain holdings, re-validated on load: anything malformed is dropped, never shown. */
export function sanitizePracticeChainHoldings(value: unknown): PracticeChainHoldings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: PracticeChainHoldings = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const held = raw as Partial<PracticeChainHolding>;
    const targetId = practiceCreditTargetId(key);
    if (held.targetId !== key && held.targetId !== targetId) continue;
    if (typeof held.chain !== "string" || chainForXchainId(targetId) !== held.chain) continue;
    if (typeof held.symbol !== "string" || !/^[A-Za-z0-9]{1,16}$/.test(held.symbol)) continue;
    if (typeof held.name !== "string" || !held.name || held.name.length > 64 || hasControlChar(held.name)) continue;
    if (typeof held.amount !== "number" || !Number.isFinite(held.amount) || held.amount <= 0 || held.amount > 1e15) continue;
    if (typeof held.usd !== "number" || !Number.isFinite(held.usd) || held.usd < 0 || held.usd > 1e12) continue;
    const prev = out[targetId];
    out[targetId] = {
      targetId,
      chain: held.chain,
      symbol: held.symbol.toUpperCase(),
      name: held.name,
      amount: (prev?.amount ?? 0) + held.amount,
      usd: (prev?.usd ?? 0) + held.usd,
    };
  }
  return out;
}

/** Persisted applied run ids, re-validated on load (bounded, practice-shaped only). */
export function sanitizePracticeAppliedIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string" && /^practice-[a-z0-9-]{1,64}$/.test(id)))].slice(-100);
}

/* ---------------- Practice reverse (ETH/BNB/BTC -> SOL) ---------------- */
export function simulatedPracticeReverseEstimate(amountCoin:string,symbol:string):PracticeEstimate|null{
 const amount=Number(amountCoin); const rate=ILLUSTRATIVE_USD[symbol.toUpperCase()];
 if(!(amount>0)||!Number.isFinite(amount)||!rate) return null;
 const grossUsd=amount*rate; const feeUsd=grossUsd*0.01; const estimatedOutUsd=grossUsd-feeUsd;
 return {estimatedOut:estimatedOutUsd/ILLUSTRATIVE_USD.SOL!,estimatedOutUsd,feeUsd,simulated:true};
}
export function checkPracticeReverseAmount(input:string,held:number|null):PracticeCheck{
 if(!input.trim()) return {ok:false,reason:"Enter an amount."};
 const amount=parsePracticeAmount(input); if(!amount) return {ok:false,reason:"Enter a valid amount."};
 if(held===null||!Number.isFinite(held)||Number(amount)>held) return {ok:false,reason:"Not enough practice coin in this Playground wallet. Swap SOL to it first."};
 return {ok:true,amount};
}
export type PracticeReverseCredit={id:string;amountCoin:string;source:{id:string;chain:XchainChainId;symbol:string;name:string};estimatedOutSol:number|null;estimatedOutUsd:number};
export function applyPracticeReverseXchainCredit(state:{sol:number|null;chainHoldings:PracticeChainHoldings;appliedIds:readonly string[]},credit:PracticeReverseCredit):{outcome:PracticeXchainOutcome;sol:number|null;chainHoldings:PracticeChainHoldings;appliedIds:string[]}{
 const unchanged=(outcome:PracticeXchainOutcome)=>({outcome,sol:state.sol,chainHoldings:state.chainHoldings,appliedIds:[...state.appliedIds]});
 if(!/^practice-[a-z0-9-]{1,64}$/.test(credit.id)) return unchanged("refused");
 if(state.appliedIds.includes(credit.id)) return unchanged("duplicate");
 const targetId=practiceCreditTargetId(credit.source.id);
 if(!["eth.eth","bsc.bnb","btc.btc"].includes(targetId)) return unchanged("refused");
 if(chainForXchainId(targetId)!==credit.source.chain) return unchanged("refused");
 if(credit.source.symbol.toUpperCase()!==({ "eth.eth":"ETH","bsc.bnb":"BNB","btc.btc":"BTC" } as Record<string,string>)[targetId]) return unchanged("refused");
 const prev=state.chainHoldings[targetId];
 const check=checkPracticeReverseAmount(credit.amountCoin,prev?.amount??0);
 if(!check.ok||check.amount!==credit.amountCoin||state.sol===null||!Number.isFinite(state.sol)) return unchanged("refused");
 const estimate=simulatedPracticeReverseEstimate(credit.amountCoin,credit.source.symbol);
 if(!estimate||estimate.estimatedOut===null||credit.estimatedOutSol===null) return unchanged("refused");
 if(!close(credit.estimatedOutSol,estimate.estimatedOut)||!close(credit.estimatedOutUsd,estimate.estimatedOutUsd)) return unchanged("refused");
 const remaining=round9((prev?.amount??0)-Number(credit.amountCoin));
 const chainHoldings={...state.chainHoldings};
 if(remaining>0&&prev) chainHoldings[targetId]={...prev,amount:remaining,usd:Math.max(0,Math.round(((prev.usd)-estimate.estimatedOutUsd-estimate.feeUsd)*1e6)/1e6)};
 else delete chainHoldings[targetId];
 return {outcome:"credited",sol:round9(state.sol+estimate.estimatedOut),chainHoldings,appliedIds:[...state.appliedIds,credit.id].slice(-100)};
}
