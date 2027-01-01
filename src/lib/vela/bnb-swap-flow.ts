// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BNB PancakeSwap swap drive/resume flow (review M1-M3 fixes):
 * approve -> simulate -> swap -> fee broadcast sequence from the
 * persisted public signed legs, with injected RPC/receipt/lock deps
 * so the sequence is unit-testable without a browser (ETH lane
 * precedent, eth-swap-flow.ts). No key material ever enters this
 * module; signed PUBLIC bytes only.
 *
 * M1: a sell whose allowance was short at review never simulated
 * before the approval; the exact signed multicall is simulated on
 * both endpoints AFTER the approval receipt lands and BEFORE the
 * swap broadcasts, exactly as the review ledger promises. A refused
 * simulation clears the record/lock only on chain proof the swap
 * was never broadcast (swap receipt absent on both endpoints and
 * the latest nonce on both still equals the swap nonce); the
 * exact-amount approval stays on the router either way and the
 * error copy says so.
 *
 * M3: resume never broadcasts an approval for an expired record —
 * deadline + nonce proof runs before the approve broadcast, so an
 * expired resume spends no gas and grants no standing allowance.
 * The fee stage wires the real both-endpoint fee-nonce-consumed
 * check (latest nonce past the fee nonce + fee receipt absent on
 * both) into the manual state instead of looping resume forever;
 * manual/corrupt records clear only through the named recovery
 * path in mainnet.ts (recoverBnbSwapLock), never checkboxes alone
 * for a valid record.
 */
import {
  BNB_SWAP_DEADLINE_MIN_BUFFER_MS, BNB_SWAP_FEE_WALLET, PANCAKE_SMART_ROUTER,
  bnbSwapFeeResumeDecision, parseBnbSwapRawTx,
  type BnbSwapLockRecord,
} from "@/lib/vela/bnb-swap";
import { bep20SendAsset, bytesHex, decodeType2, hexBytes } from "@/lib/vela/eth-send";

export type BnbSwapRpcFn = (
  source: "primary" | "secondary", method: string, params: unknown[],
) => Promise<unknown>;

export type BnbSwapReceiptState = "success" | "failed" | "absent" | "unknown";

export type BnbSwapFlowDeps = {
  rpc: BnbSwapRpcFn;
  /** Two-endpoint receipt state bound to hash/from/to. */
  readReceipt: (hash: string, from: string, to: string) => Promise<BnbSwapReceiptState>;
  /** Clear this record + the send lock (own intent only; terminal
   *  proven outcomes only — never on unknown). */
  clearRecordAndLock: (record: BnbSwapLockRecord) => void;
  nowMs: () => number;
  pollAttempts: number;
  pollDelayMs: number;
  sleep?: (ms: number) => Promise<void>;
};

const errText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Latest (mined) nonce proven on BOTH endpoints, or null when the
 * endpoints disagree or either read fails. Nonce proofs that clear
 * a record/lock require this — one endpoint never clears anything.
 */
export async function readBnbLatestNonceBoth(
  rpc: BnbSwapRpcFn, from: string,
): Promise<bigint | null> {
  const read = async (source: "primary" | "secondary"): Promise<bigint | null> => {
    try {
      const v = await rpc(source, "eth_getTransactionCount", [from, "latest"]);
      return typeof v === "string" && /^0x[0-9a-fA-F]+$/.test(v) ? BigInt(v) : null;
    } catch { return null; }
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  return a !== null && a === b ? a : null;
}

/**
 * Simulate the EXACT signed swap multicall from the persisted
 * record on both endpoints (M1). The call is rebuilt from the
 * signed bytes themselves — same calldata, same value, same
 * sender — after re-validating the pinned shape at record creation
 * time, so what simulates is byte-identical to what broadcasts.
 */
export async function simulateBnbSwapRecord(
  rpc: BnbSwapRpcFn, record: BnbSwapLockRecord,
): Promise<boolean> {
  const parsed = parseBnbSwapRawTx(record.swapRawTx, record.createdAtMs);
  if (!parsed || parsed.assetId !== record.assetId || parsed.direction !== record.direction ||
      parsed.recipient.toLowerCase() !== record.from.toLowerCase())
    return false;
  let data: string;
  let value: string;
  try {
    const d = decodeType2(hexBytes(record.swapRawTx));
    if (d.to !== PANCAKE_SMART_ROUTER.toLowerCase()) return false;
    data = bytesHex(d.data);
    value = `0x${d.value.toString(16)}`;
  } catch { return false; }
  const sim = async (source: "primary" | "secondary"): Promise<boolean> => {
    try {
      const r = await rpc(source, "eth_call",
        [{ from: record.from, to: PANCAKE_SMART_ROUTER, data, value }, "latest"]);
      return typeof r === "string" && /^0x[0-9a-fA-F]*$/.test(r);
    } catch { return false; }
  };
  const [a, b] = await Promise.all([sim("primary"), sim("secondary")]);
  return a && b;
}

async function broadcastLeg(
  deps: BnbSwapFlowDeps, rawTx: string, hash: string,
): Promise<void> {
  try {
    const result = await deps.rpc("primary", "eth_sendRawTransaction", [rawTx]);
    if (typeof result !== "string" || result.toLowerCase() !== hash.toLowerCase())
      throw new Error("BNB Chain broadcast answer didn't match the signed swap. Check activity before sending again.");
  } catch (error) {
    if (/already known/i.test(errText(error))) return;
    throw error;
  }
}

async function pollLeg(
  deps: BnbSwapFlowDeps, hash: string, from: string, to: string,
): Promise<BnbSwapReceiptState> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let state: BnbSwapReceiptState = "unknown";
  for (let attempt = 0; attempt < deps.pollAttempts; attempt++) {
    await sleep(deps.pollDelayMs);
    state = await deps.readReceipt(hash, from, to);
    if (state === "success" || state === "failed") return state;
  }
  return state;
}

/**
 * Drives approve -> simulate -> swap -> fee from persisted signed
 * legs. Used by both the live send and resume after a closed tab:
 * rebroadcasting the same bytes is idempotent (same nonce lands at
 * most once). Clears record + lock only on proven completion or
 * proven non-broadcast/terminal failure; unknown outcomes and the
 * manual fee state keep both for resume/recovery.
 */
export async function driveBnbSwapRecordFlow(
  deps: BnbSwapFlowDeps,
  record: BnbSwapLockRecord,
  onHash?: (hash: string) => void,
): Promise<string> {
  const asset = bep20SendAsset(record.assetId)!;
  const clear = () => deps.clearRecordAndLock(record);
  const swapNonce = BigInt(record.swapNonce);
  const feeNonce = BigInt(record.feeNonce);
  const deadlineInsideBuffer = () =>
    record.deadlineSec * 1000 <= deps.nowMs() + BNB_SWAP_DEADLINE_MIN_BUFFER_MS;
  /** Chain proof the swap bytes were never broadcast and cannot
   *  land at their nonce: receipt absent on both endpoints and the
   *  latest nonce on both has not passed the swap nonce. */
  const swapNotBroadcastProof = async (): Promise<"not-sent" | "nonce-consumed" | "unproven"> => {
    const [status, latest] = await Promise.all([
      deps.readReceipt(record.swapHash, record.from, PANCAKE_SMART_ROUTER),
      readBnbLatestNonceBoth(deps.rpc, record.from),
    ]);
    if (status !== "absent" || latest === null) return "unproven";
    if (latest === swapNonce) return "not-sent";
    if (latest > swapNonce) return "nonce-consumed";
    return "unproven";
  };

  if (record.approveRawTx && record.approveHash) {
    const approveNonce = swapNonce - 1n;
    let status = await deps.readReceipt(record.approveHash, record.from, asset.contract);
    if (status === "failed") {
      clear();
      throw new Error("The approval failed on-chain, so the swap never ran. Nothing was swapped.");
    }
    if (status !== "success") {
      // M3: deadline + nonce proof BEFORE any approve broadcast. An
      // expired record must not spend gas or grant a standing
      // exact-amount allowance for a swap that can only expire.
      if (deadlineInsideBuffer()) {
        const [swapStatus, latest] = await Promise.all([
          deps.readReceipt(record.swapHash, record.from, PANCAKE_SMART_ROUTER),
          readBnbLatestNonceBoth(deps.rpc, record.from),
        ]);
        if (swapStatus === "absent" && latest !== null && latest === approveNonce) {
          clear();
          throw new Error("This swap expired before the approval was sent, so nothing was swapped, no allowance was granted and no fee was taken. Review again to retry.");
        }
        if (swapStatus !== "success" && swapStatus !== "failed")
          throw new Error("The swap is still unconfirmed past its deadline. Check activity before sending again — the swap lock stays on.");
        // Swap already terminal despite the lagging approve read:
        // fall through to the swap stage without broadcasting.
        status = "success";
      } else {
        await broadcastLeg(deps, record.approveRawTx, record.approveHash);
        status = await pollLeg(deps, record.approveHash, record.from, asset.contract);
        if (status === "failed") {
          clear();
          throw new Error("The approval failed on-chain, so the swap never ran. Nothing was swapped.");
        }
        if (status !== "success")
          throw new Error("Approval is still unconfirmed. Check activity before sending again — the swap lock stays on.");
      }
    }
    if (status === "success") {
      // Approval landed (or the swap is already terminal). Before
      // the swap can broadcast: deadline headroom, then the exact
      // simulation the review ledger promised (M1).
      const swapStatus = await deps.readReceipt(record.swapHash, record.from, PANCAKE_SMART_ROUTER);
      if (swapStatus !== "success" && swapStatus !== "failed") {
        if (deadlineInsideBuffer()) {
          const proof = await swapNotBroadcastProof();
          if (proof === "not-sent" || proof === "nonce-consumed") {
            clear();
            throw new Error("This swap review expired after the approval landed, so the swap was not sent and no fee was taken. The exact-amount approval stays on the PancakeSwap router for your next signed swap; review again for a fresh quote.");
          }
          throw new Error("The swap is still unconfirmed past its deadline. Check activity before sending again — the swap lock stays on.");
        }
        const simulated = await simulateBnbSwapRecord(deps.rpc, record);
        if (!simulated) {
          const proof = await swapNotBroadcastProof();
          if (proof === "not-sent" || proof === "nonce-consumed") {
            clear();
            throw new Error("This swap would fail on PancakeSwap right now (simulation after the approval refused it), so the swap was not sent and no fee was taken. The exact-amount approval stays on the PancakeSwap router for your next signed swap; review again for a fresh quote.");
          }
          throw new Error("Simulation after the approval refused this swap, but the swap outcome couldn't be proven either way. Check activity before sending again — the swap lock stays on.");
        }
      }
    }
  }

  let swapStatus = await deps.readReceipt(record.swapHash, record.from, PANCAKE_SMART_ROUTER);
  if (swapStatus === "failed") {
    clear();
    throw new Error("The swap failed on-chain. The network fee may still have been charged, and no SolPortal fee was taken. Nothing was sent again.");
  }
  if (swapStatus !== "success") {
    if (deadlineInsideBuffer()) {
      const proof = await swapNotBroadcastProof();
      if (proof === "not-sent") {
        clear();
        throw new Error("This swap review expired before the swap broadcast, so nothing was swapped and no fee was taken. Review again to retry.");
      }
      if (proof === "nonce-consumed") {
        clear();
        throw new Error("This swap can no longer land (its nonce was used by another transaction), so nothing was swapped by it and no fee was taken. Review again to retry.");
      }
      throw new Error("The swap is still unconfirmed past its deadline. Check activity before sending again — the swap lock stays on.");
    }
    // Nonce-consumed proof before broadcast: if another transaction
    // already used the swap nonce and the swap receipt is absent on
    // both endpoints, these bytes can never land — clear on proof
    // instead of broadcasting into a nonce-too-low loop.
    if (swapStatus === "absent") {
      const latest = await readBnbLatestNonceBoth(deps.rpc, record.from);
      if (latest !== null && latest > swapNonce) {
        clear();
        throw new Error("This swap can no longer land (its nonce was used by another transaction), so nothing was swapped by it and no fee was taken. Review again to retry.");
      }
    }
    await broadcastLeg(deps, record.swapRawTx, record.swapHash);
    onHash?.(record.swapHash);
    swapStatus = await pollLeg(deps, record.swapHash, record.from, PANCAKE_SMART_ROUTER);
    if (swapStatus === "failed") {
      clear();
      throw new Error("The swap failed on-chain. The network fee may still have been charged, and no SolPortal fee was taken. Nothing was sent again.");
    }
    if (swapStatus !== "success")
      throw new Error("Swap is still unconfirmed. Check activity before sending again — the swap lock stays on.");
  } else {
    onHash?.(record.swapHash);
  }

  // Swap proven success on both endpoints: now, and only now, the
  // fee leg. M3: fee-nonce-consumed is a real both-endpoint check
  // (latest nonce past the fee nonce + fee receipt absent on both),
  // wired to the manual state — resume must not loop forever
  // rebroadcasting bytes whose nonce another transaction consumed.
  const feeTo = record.direction === "bnb-to-coin" ? BNB_SWAP_FEE_WALLET : asset.contract;
  const feeStatus = await deps.readReceipt(record.feeHash, record.from, feeTo);
  let feeNonceConsumed = false;
  if (feeStatus === "absent") {
    const latest = await readBnbLatestNonceBoth(deps.rpc, record.from);
    feeNonceConsumed = latest !== null && latest > feeNonce;
  }
  const decision = bnbSwapFeeResumeDecision({
    swapStatus: "success",
    feeStatus,
    feeNonceConsumed,
  });
  if (decision === "done") { clear(); return record.swapHash; }
  if (decision === "manual")
    throw new Error(feeStatus === "failed"
      ? "The swap landed but the 0.85% fee leg failed on-chain and cannot be resent as signed. Check activity, then use the unlock recovery in this panel — the swap lock stays on until then."
      : "The swap landed but the 0.85% fee leg can no longer land as signed (its nonce was used by another transaction). Check activity, then use the unlock recovery in this panel — the swap lock stays on until then.");
  if (decision !== "broadcast-fee")
    throw new Error("The swap landed but the 0.85% fee leg is still unconfirmed. Check activity before sending again — the swap lock stays on.");
  await broadcastLeg(deps, record.feeRawTx, record.feeHash);
  const feeLanded = await pollLeg(deps, record.feeHash, record.from, feeTo);
  if (feeLanded === "failed")
    throw new Error("The swap landed but the 0.85% fee leg failed on-chain and cannot be resent as signed. Check activity, then use the unlock recovery in this panel — the swap lock stays on until then.");
  if (feeLanded !== "success")
    throw new Error("Fee leg is still unconfirmed. Check activity before sending again — the swap lock stays on.");
  clear();
  return record.swapHash;
}
