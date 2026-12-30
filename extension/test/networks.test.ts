import { describe, it, test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";
import {
  BUY_SOL_URL,
  CLAIM_LINKS_URL,
  TOKEN_CHECK_URL,
  batchCap,
  betaCheck,
  capStatus,
  SIM_BLIND_MESSAGE,
  checkChain,
  devnetSignOnlyRefusal,
  DEFAULT_NETWORK,
  DEVNET_RPC,
  explorerTx,
  friendlyRpcError,
  MAINNET_BETA_CAP_SOL,
  MAINNET_DAPP_CAP_SOL,
  MAINNET_SEND_CAP_SOL,
  OVER_SEND_CAP_MESSAGE,
  MAINNET_RPC,
  NETWORKS,
  networkForChain,
  OVER_CAP_MESSAGE,
  parseNetwork,
  sendOverCap,
  SUPPORTED_CHAINS,
} from "../src/shared/networks.ts";
import { summarizeTx } from "../src/shared/summary.ts";

const BH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";

test("network constants: devnet default, public RPCs, both chains advertised", () => {
  assert.equal(DEFAULT_NETWORK, "devnet");
  assert.equal(parseNetwork(undefined), "devnet");
  assert.equal(parseNetwork("garbage"), "devnet");
  assert.equal(parseNetwork("mainnet"), "mainnet");
  assert.equal(MAINNET_RPC, "https://app.solportalwallet.com/api/rpc");
  assert.equal(DEVNET_RPC, "https://api.devnet.solana.com");
  assert.deepEqual([...SUPPORTED_CHAINS], ["solana:mainnet", "solana:devnet"]);
  assert.equal(NETWORKS.mainnet.faucet, false);
  assert.equal(NETWORKS.devnet.faucet, true);
  assert.equal(networkForChain("solana:mainnet"), "mainnet");
  assert.equal(networkForChain("solana:mainnet-beta"), null);
  assert.equal(MAINNET_BETA_CAP_SOL, 0.5);
  assert.equal(MAINNET_DAPP_CAP_SOL, 0.5);
  assert.equal(MAINNET_SEND_CAP_SOL, 1);
  assert.equal(OVER_CAP_MESSAGE, "Over the beta limit (0.5 SOL)");
  assert.equal(OVER_SEND_CAP_MESSAGE, "Over the beta send limit (1 SOL)");
  assert.equal(explorerTx("sig", "devnet"), "https://explorer.solana.com/tx/sig?cluster=devnet");
  assert.equal(explorerTx("sig", "mainnet"), "https://explorer.solana.com/tx/sig");
  // 0.3.0 Tools doors stay on the existing app host (no new host permission).
  assert.equal(CLAIM_LINKS_URL, "https://app.solportalwallet.com/claim-links?v=3");
  assert.equal(TOKEN_CHECK_URL, "https://app.solportalwallet.com/token-check?v=1");
  assert.equal(BUY_SOL_URL, "https://app.solportalwallet.com/");
});

test("chain must match the selected network", () => {
  assert.equal(checkChain("solana:devnet", "devnet"), null);
  assert.equal(checkChain("solana:mainnet", "mainnet"), null);
  assert.equal(checkChain(undefined, "mainnet"), null);
  assert.equal(checkChain(undefined, "devnet"), null);
  assert.deepEqual(checkChain("solana:mainnet", "devnet"), {
    code: 4901,
    message: "SolPortal is on Devnet, switch to Mainnet in the extension.",
  });
  assert.deepEqual(checkChain("solana:devnet", "mainnet"), {
    code: 4901,
    message: "SolPortal is on Mainnet, switch to Devnet in the extension.",
  });
  const unknown = checkChain("solana:testnet", "mainnet");
  assert.equal(unknown?.code, 4901);
  assert.match(unknown!.message, /mainnet and solana:devnet only/);
});

test("popup Send cap applies on mainnet only, strictly above 1 SOL", () => {
  assert.equal(sendOverCap(0.5, "mainnet"), false);
  assert.equal(sendOverCap(0.6, "mainnet"), false);
  assert.equal(sendOverCap(1, "mainnet"), false);
  assert.equal(sendOverCap(1.000000001, "mainnet"), true);
  assert.equal(sendOverCap(1.1, "mainnet"), true);
  assert.equal(sendOverCap(100, "devnet"), false);
  assert.equal(sendOverCap(Number.NaN, "mainnet"), false);
});

test("dApp signing cap stays 0.5 SOL even though popup Send allows 1 SOL", () => {
  const fee = 0.000005;
  // Audit H1: the fee the wallet pays counts toward the 0.5 SOL total.
  const at = capStatus({ signerIsFeePayer: true, decodedOutSol: 0, simulation: { ok: true, solDelta: -0.5, feeSol: fee } }, "mainnet");
  assert.equal(at.overCap, false);
  const just = capStatus({ signerIsFeePayer: true, decodedOutSol: 0, simulation: { ok: true, solDelta: -0.5000001, feeSol: fee } }, "mainnet");
  assert.equal(just.overCap, true);
  // 1 SOL is a valid popup Send but over the dApp cap.
  assert.equal(sendOverCap(1, "mainnet"), false);
  assert.equal(capStatus({ signerIsFeePayer: true, decodedOutSol: 1, simulation: { ok: false } }, "mainnet").overCap, true);
  assert.equal(capStatus({ signerIsFeePayer: true, decodedOutSol: 0, simulation: { ok: true, solDelta: -1 - fee, feeSol: fee } }, "mainnet").overCap, true);
});

test("dApp cap: simulated SOL change split into value out (outSol) and fee (feeSol); both count (audit H1)", () => {
  const fee = 0.000005;
  // 0.5 SOL - fee out + fee: exactly at the cap -> allowed
  const at = capStatus({ signerIsFeePayer: true, decodedOutSol: 0, simulation: { ok: true, solDelta: -0.5, feeSol: fee } }, "mainnet");
  assert.equal(at.overCap, false);
  assert.ok(Math.abs(at.outSol - (0.5 - fee)) < 1e-9);
  assert.ok(Math.abs(at.feeSol - fee) < 1e-12);
  // 0.5 SOL out + fee -> over (the fee used to be excluded)
  assert.equal(
    capStatus({ signerIsFeePayer: true, decodedOutSol: 0, simulation: { ok: true, solDelta: -0.5 - fee, feeSol: fee } }, "mainnet").overCap,
    true,
  );
  // fee paid by someone else: no fee counted for the wallet
  const other = capStatus({ signerIsFeePayer: false, decodedOutSol: 0, simulation: { ok: true, solDelta: -0.5, feeSol: fee } }, "mainnet");
  assert.equal(other.overCap, false);
  assert.equal(other.feeSol, 0);
  // incoming SOL is never capped
  const incoming = capStatus({ signerIsFeePayer: true, decodedOutSol: 0, simulation: { ok: true, solDelta: 3, feeSol: fee } }, "mainnet");
  assert.equal(incoming.overCap, false);
  assert.equal(incoming.outSol, 0);
  // devnet: no cap, no extra confirm
  const dev = capStatus({ signerIsFeePayer: true, decodedOutSol: 9, simulation: { ok: false } }, "devnet");
  assert.equal(dev.overCap, false);
  assert.equal(dev.needsSimAck, false);
});

test("failed simulation on mainnet needs an extra confirm; decoded transfers still enforce the cap", () => {
  const small = capStatus({ signerIsFeePayer: true, decodedOutSol: 0.1, simulation: { ok: false } }, "mainnet");
  assert.deepEqual(small, { outSol: 0.1, feeSol: 0.000005, overCap: false, needsSimAck: true });
  const big = capStatus({ signerIsFeePayer: true, decodedOutSol: 0.75, simulation: { ok: false } }, "mainnet");
  assert.equal(big.overCap, true);
  // decoded transfers above the cap win even if the simulation shows a smaller net change
  assert.equal(
    capStatus({ signerIsFeePayer: true, decodedOutSol: 0.8, simulation: { ok: true, solDelta: -0.1, feeSol: 0 } }, "mainnet").overCap,
    true,
  );
});

test("RPC errors become readable messages", () => {
  assert.match(friendlyRpcError(new Error("429 Too Many Requests: {...}"), "mainnet"), /Mainnet RPC is rate-limiting/);
  assert.match(friendlyRpcError(new Error("failed to get balance: 403 Forbidden"), "mainnet"), /refused the request \(HTTP 403\)/);
  assert.match(friendlyRpcError(new TypeError("Failed to fetch"), "devnet"), /Could not reach the Solana Devnet RPC/);
  assert.equal(friendlyRpcError(new Error("Transaction failed: x"), "mainnet"), "Transaction failed: x");
  assert.equal(
    friendlyRpcError(new Error("failed to get balance of account X: Error: 404 : <!DOCTYPE html>"), "mainnet"),
    "The Solana Mainnet RPC is unavailable right now (HTTP 404). Try again later.",
  );
  assert.match(friendlyRpcError(new Error('503 Service Unavailable: {"error":{"message":"RPC not configured"}}'), "mainnet"), /unavailable right now \(HTTP 503\)/);
});

test("summary with an unreachable RPC: decoded transfers, simulation unavailable, cap still enforced", async () => {
  const kp = Keypair.generate();
  const to = Keypair.generate().publicKey;
  const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BH })
    .add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: to, lamports: 600_000_000 }))
    .add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: kp.publicKey, lamports: 5_000_000_000 }));
  const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  const rateLimited = {
    getMultipleAccountsInfo: async () => {
      throw new Error("429 Too Many Requests");
    },
  } as unknown as Parameters<typeof summarizeTx>[0];
  const s = await summarizeTx(rateLimited, bytes, kp.publicKey, "mainnet");
  assert.equal(s.simulation.ok, false);
  assert.equal(s.simulation.ok === false && s.simulation.unavailable, true);
  assert.ok(Math.abs(s.decodedOutSol - 0.6) < 1e-9, "self-transfer is not counted as outgoing");
  assert.equal(s.solTransfers[0]!.from, kp.publicKey.toBase58());
  const st = capStatus(s, "mainnet");
  assert.equal(st.overCap, true);
  assert.equal(st.needsSimAck, true);
  void PublicKey;
});

describe("failed simulation on mainnet (audit M2: no blind 'Sign anyway')", () => {
  const rateLimited = {
    getMultipleAccountsInfo: async () => {
      throw new Error("429 Too Many Requests");
    },
  } as unknown as Parameters<typeof summarizeTx>[0];

  it("plain System transfers stay signable with the extra confirm", async () => {
    const kp = Keypair.generate();
    const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BH }).add(
      SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 100_000_000 }),
    );
    const s = await summarizeTx(rateLimited, tx.serialize({ requireAllSignatures: false, verifySignatures: false }), kp.publicKey, "mainnet");
    assert.equal(s.onlyDecodedTransfers, true);
    const b = betaCheck(s, "mainnet");
    assert.equal(b.blocked.length, 0);
    assert.equal(b.needsSimAck, true);
  });

  it("a transaction calling any other program is blocked, not offered 'Sign anyway'", async () => {
    const kp = Keypair.generate();
    const program = Keypair.generate().publicKey;
    const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BH })
      .add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }))
      .add(new TransactionInstruction({ programId: program, keys: [{ pubkey: kp.publicKey, isSigner: true, isWritable: true }], data: Buffer.from([1]) }));
    const s = await summarizeTx(rateLimited, tx.serialize({ requireAllSignatures: false, verifySignatures: false }), kp.publicKey, "mainnet");
    assert.equal(s.onlyDecodedTransfers, false);
    const b = betaCheck(s, "mainnet");
    assert.equal(b.blocked[0]?.kind, "unverifiable");
    assert.equal(b.reason, `Blocked for your safety: ${SIM_BLIND_MESSAGE}`);
    // devnet only warns
    assert.equal(betaCheck(s, "devnet").blocked.length, 0);
  });

  it("System instructions other than Transfer (CreateAccount) count as unreadable", async () => {
    const kp = Keypair.generate();
    const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BH }).add(
      SystemProgram.createAccount({ fromPubkey: kp.publicKey, newAccountPubkey: Keypair.generate().publicKey, lamports: 5_000_000_000, space: 0, programId: SystemProgram.programId }),
    );
    const s = await summarizeTx(rateLimited, tx.serialize({ requireAllSignatures: false, verifySignatures: false }), kp.publicKey, "mainnet");
    assert.equal(s.onlyDecodedTransfers, false);
    assert.equal(betaCheck(s, "mainnet").blocked.length, 1);
  });

  it("an older summary without the flag is treated as unreadable", () => {
    const b = betaCheck({ signerIsFeePayer: true, decodedOutSol: 0, simulation: { ok: false } }, "mainnet");
    assert.equal(b.blocked.length, 1);
  });
});

describe("batchCap (audit M1: the cap covers one approval, not each transaction)", () => {
  it("blocks 50 transactions of 0.49 SOL each on mainnet", () => {
    const checks = Array.from({ length: 50 }, () => ({ totalOutSol: 0.49 }));
    const b = batchCap(checks, "mainnet");
    assert.equal(b.overCap, true);
    assert.ok(Math.abs(b.totalOutSol - 24.5) < 1e-9);
    assert.match(b.reason ?? "", /50 transactions together/);
  });
  it("allows a batch whose total stays within the cap", () => {
    assert.equal(batchCap([{ totalOutSol: 0.2 }, { totalOutSol: 0.3 }], "mainnet").overCap, false);
    assert.equal(batchCap([{ totalOutSol: 0.3 }, { totalOutSol: 0.2000001 }], "mainnet").overCap, true);
  });
  it("leaves single transactions to the per-transaction check, and devnet uncapped", () => {
    assert.equal(batchCap([{ totalOutSol: 5 }], "mainnet").overCap, false);
    assert.equal(batchCap([{ totalOutSol: 5 }, { totalOutSol: 5 }], "devnet").overCap, false);
  });
  it("ignores bad values instead of letting them cancel out a real outflow", () => {
    assert.equal(batchCap([{ totalOutSol: 0.4 }, { totalOutSol: -10 }, { totalOutSol: 0.4 }], "mainnet").overCap, true);
    assert.equal(batchCap([{ totalOutSol: 0.4 }, { totalOutSol: Number.NaN }, { totalOutSol: 0.2 }], "mainnet").overCap, true);
  });
});

describe("unpriced token outflows (mainnet)", () => {
  const ok = { simulation: { ok: true }, solChange: 0, onlyDecodedTransfers: false } as unknown as Parameters<typeof betaCheck>[0];
  it("blocks on mainnet instead of asking for a checkbox", () => {
    const b = betaCheck(ok, "mainnet", { outSol: 0, unpriced: ["Mint111"] });
    assert.ok(b.blocked.some((r) => r.kind === "unpriced"));
    assert.equal(b.needsSimAck, false);
  });
  it("only warns on devnet", () => {
    const b = betaCheck(ok, "devnet", { outSol: 0, unpriced: ["Mint111"] });
    assert.equal(b.blocked.length, 0);
  });
});

test("devnet sign-only refused (replay High); sign-and-send and mainnet untouched", () => {
  assert.match(devnetSignOnlyRefusal("solana:signTransaction", "devnet") ?? "", /replayed on Mainnet/);
  assert.match(devnetSignOnlyRefusal("solana:signAllTransactions", "devnet") ?? "", /Nothing was signed/);
  assert.equal(devnetSignOnlyRefusal("solana:signAndSendTransaction", "devnet"), null);
  assert.equal(devnetSignOnlyRefusal("solana:signMessage", "devnet"), null);
  assert.equal(devnetSignOnlyRefusal("solana:signTransaction", "mainnet"), null);
  assert.equal(devnetSignOnlyRefusal("standard:connect", "devnet"), null);
});
