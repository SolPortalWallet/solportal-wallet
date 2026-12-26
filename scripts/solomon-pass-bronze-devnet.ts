// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solomon Pass Bronze — Token-2022 NonTransferable DEVNET proof, manual run.
 *
 *   SOLOMON_PASS_DEVNET_SPIKE=1 node --experimental-strip-types \
 *     --import ./scripts/ts-alias.mjs scripts/solomon-pass-bronze-devnet.ts
 *
 * Ephemeral devnet keys in memory only (never printed/written/committed).
 * Funds the payer (RPC airdrop first; the public devnet faucet is closed
 * with 410 since Dec 2026, so set SOLOMON_PASS_DEVNET_AGENT_FAUCET=1 to use
 * the agent faucet listed on solana.com's cookbook, 0tx.io/drip), funds the
 * HOLDER so the holder is a real funded fee payer + signer for the transfer
 * proof (the PR #483 flaw), mints one Bronze badge, reads it back, then
 * simulates AND actually sends a transfer — both must fail with Custom 37
 * "Transfer is disabled for this mint". Prints one JSON report.
 * Confirmation polls getSignatureStatuses (websocket subscriptions are not
 * required). Never fabricates a transaction: any failure exits 2 with stage.
 */
import {
  Connection,
  Keypair,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  DEVNET_RPC_URL,
  EXT_NON_TRANSFERABLE,
  NON_TRANSFERABLE_MINT_LEN,
  assertDevnetSpikeAllowed,
  badgeState,
  buildBronzeBadgeInstructions,
  buildBronzeTransferInstruction,
  parseToken2022Mint,
  transferProofValid,
} from "@/lib/vela/solomon-pass-bronze-mint";

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

async function confirmPoll(conn: Connection, signature: string) {
  for (let i = 0; i < 90; i++) {
    const st = (
      await conn.getSignatureStatuses([signature], { searchTransactionHistory: true })
    ).value[0];
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
      return st;
    }
    await sleep(2000);
  }
  throw new Error(`confirm timeout ${signature}`);
}

async function sendPoll(
  conn: Connection,
  instructions: TransactionInstruction[],
  signers: Keypair[],
): Promise<string> {
  const tx = new Transaction().add(...instructions);
  tx.feePayer = signers[0].publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  tx.sign(...signers);
  const signature = await conn.sendRawTransaction(tx.serialize(), {
    skipPreflight: false,
    preflightCommitment: "confirmed",
  });
  const st = await confirmPoll(conn, signature);
  if (st.err) throw new Error(`tx failed ${signature} ${JSON.stringify(st.err)}`);
  return signature;
}

async function main(): Promise<void> {
  assertDevnetSpikeAllowed({
    rpcUrl: DEVNET_RPC_URL,
    optIn: process.env.SOLOMON_PASS_DEVNET_SPIKE,
    nodeEnv: process.env.NODE_ENV,
  });
  const conn = new Connection(DEVNET_RPC_URL, "confirmed");
  const payer = Keypair.generate();
  const holder = Keypair.generate();
  const recipient = Keypair.generate();
  const mint = Keypair.generate();
  let stage = "faucet";
  try {
    let balance = await conn.getBalance(payer.publicKey, "confirmed");
    if (balance < 20_000_000) {
      try {
        const sig = await conn.requestAirdrop(payer.publicKey, 100_000_000);
        await confirmPoll(conn, sig);
      } catch (err) {
        if (process.env.SOLOMON_PASS_DEVNET_AGENT_FAUCET !== "1") throw err;
        const res = await fetch("https://0tx.io/drip/v1/sol", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ devnet_address: payer.publicKey.toBase58() }),
        });
        if (!res.ok) throw new Error(`agent faucet HTTP ${res.status}`);
      }
      for (let i = 0; i < 45 && balance < 20_000_000; i++) {
        await sleep(2000);
        balance = await conn.getBalance(payer.publicKey, "confirmed");
      }
    }
    if (balance < 20_000_000) throw new Error(`payer unfunded, balance=${balance}`);

    stage = "fund-holder";
    const fundHolderSignature = await sendPoll(
      conn,
      [
        SystemProgram.transfer({
          fromPubkey: payer.publicKey,
          toPubkey: holder.publicKey,
          lamports: 10_000_000,
        }),
      ],
      [payer],
    );
    const holderBalance = await conn.getBalance(holder.publicKey, "confirmed");

    stage = "mint";
    const mintRent = await conn.getMinimumBalanceForRentExemption(NON_TRANSFERABLE_MINT_LEN);
    const badge = buildBronzeBadgeInstructions({
      payer: payer.publicKey,
      mint: mint.publicKey,
      holder: holder.publicKey,
      recipient: recipient.publicKey,
      mintRentLamports: mintRent,
    });
    if (!badge.recipientAta) throw new Error("recipient ATA missing");
    const payerBefore = await conn.getBalance(payer.publicKey, "confirmed");
    const mintSignature = await sendPoll(conn, badge.instructions, [payer, mint]);
    const payerAfter = await conn.getBalance(payer.publicKey, "confirmed");

    stage = "badge-read";
    const mintInfo = await conn.getAccountInfo(mint.publicKey, "confirmed");
    const parsedMint = mintInfo ? parseToken2022Mint(mintInfo.data) : null;
    const holderBalanceTokens = await conn.getTokenAccountBalance(badge.holderAta, "confirmed");

    stage = "transfer-must-fail";
    const transferIx = buildBronzeTransferInstruction({
      holderAta: badge.holderAta,
      mint: mint.publicKey,
      recipientAta: badge.recipientAta,
      holder: holder.publicKey,
    });
    const simTx = new Transaction().add(transferIx);
    simTx.feePayer = holder.publicKey;
    simTx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
    simTx.sign(holder);
    const simRes = await fetch(DEVNET_RPC_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "simulateTransaction",
        params: [
          simTx.serialize().toString("base64"),
          { sigVerify: true, commitment: "confirmed", encoding: "base64" },
        ],
      }),
    });
    const simJson = (await simRes.json()) as {
      result?: { value: { err: unknown; logs: string[] | null } };
    };
    if (!simJson.result) throw new Error(`simulate RPC error ${JSON.stringify(simJson)}`);
    const sim = simJson.result.value;
    // Actually send it too: a landed failed tx on real devnet accounts.
    const sendTx = new Transaction().add(transferIx);
    sendTx.feePayer = holder.publicKey;
    sendTx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
    sendTx.sign(holder);
    const transferAttemptSignature = await conn.sendRawTransaction(sendTx.serialize(), {
      skipPreflight: true,
      preflightCommitment: "confirmed",
    });
    const attemptStatus = await confirmPoll(conn, transferAttemptSignature);
    const attemptTx = await conn.getTransaction(transferAttemptSignature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });

    const proof = {
      simulation: transferProofValid({
        holderBalanceLamports: holderBalance,
        error: sim.err,
        logs: sim.logs,
      }),
      onChain: transferProofValid({
        holderBalanceLamports: holderBalance,
        error: attemptStatus.err,
        logs: attemptTx?.meta?.logMessages ?? null,
      }),
    };
    const verdict = badgeState({
      ownerMatches: holderBalanceTokens.value.uiAmount === 1,
      anchorMatches:
        parsedMint !== null && parsedMint.supply === 1n && parsedMint.mintAuthority === null,
      soulboundProved:
        parsedMint !== null &&
        parsedMint.extensionTypes.includes(EXT_NON_TRANSFERABLE) &&
        proof.simulation &&
        proof.onChain,
    });
    console.log(
      JSON.stringify(
        {
          ok: verdict === "holder",
          cluster: "devnet",
          payer: payer.publicKey.toBase58(),
          holder: holder.publicKey.toBase58(),
          holderBalanceLamports: holderBalance,
          mint: mint.publicKey.toBase58(),
          fundHolderSignature,
          mintSignature,
          mintCostLamportsPayerDelta: payerBefore - payerAfter,
          parsedMint: parsedMint && { ...parsedMint, supply: parsedMint.supply.toString() },
          holderTokenBalance: holderBalanceTokens.value.uiAmount,
          transferSimulation: { err: sim.err, logs: sim.logs },
          transferAttemptSignature,
          transferAttemptErr: attemptStatus.err,
          badge: verdict,
        },
        null,
        2,
      ),
    );
    if (verdict !== "holder") process.exitCode = 3;
  } catch (err) {
    console.log(
      JSON.stringify({
        ok: false,
        cluster: "devnet",
        stage,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exitCode = 2;
  }
}

void main();
