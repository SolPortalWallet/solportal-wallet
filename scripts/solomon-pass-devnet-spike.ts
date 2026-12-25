// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solomon Pass Tier 1 soulbound mint spike — DEVNET ONLY, manual run.
 *
 *   SOLOMON_PASS_DEVNET_SPIKE=1 node --experimental-strip-types \
 *     --import ./scripts/ts-alias.mjs scripts/solomon-pass-devnet-spike.ts
 *
 * Generates ephemeral devnet keypairs in memory (secrets are never printed,
 * written, or committed), airdrops devnet SOL, mints one Token-2022
 * NonTransferable badge and one Metaplex Core PermanentFreezeDelegate
 * (authority None) badge, measures payer cost per mint, reads both badges
 * back, and simulates a transfer of each (both must fail).
 * Prints one JSON report: public keys, signatures, lamport costs, verdicts.
 * If the faucet/RPC is unavailable it prints { ok:false, stage } and exits 2
 * — it never fabricates a transaction.
 */
import {
  Connection,
  Keypair,
  Transaction,
  sendAndConfirmTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  DEVNET_RPC_URL,
  EXT_NON_TRANSFERABLE,
  NON_TRANSFERABLE_MINT_LEN,
  assertDevnetSpikeAllowed,
  badgeState,
  buildCoreBadgeInstruction,
  buildCoreCollectionInstruction,
  buildCoreTransferInstruction,
  buildToken2022BadgeInstructions,
  measuredCostLamports,
  parseCoreAsset,
  parseToken2022Mint,
} from "@/lib/vela/solomon-pass-devnet-spike";
import { TOKEN_2022_PROGRAM_ID, createTransferCheckedInstruction } from "@/lib/vela/spl-lite";

const NAME = "Solomon Pass Tier 1 (devnet spike)";
const URI = "https://app.solportalwallet.com/solomon-pass";

async function send(
  conn: Connection,
  payer: Keypair,
  instructions: TransactionInstruction[],
  extraSigners: Keypair[],
): Promise<{ signature: string; costLamports: number }> {
  const before = await conn.getBalance(payer.publicKey, "confirmed");
  const tx = new Transaction().add(...instructions);
  const signature = await sendAndConfirmTransaction(conn, tx, [payer, ...extraSigners], {
    commitment: "confirmed",
  });
  const after = await conn.getBalance(payer.publicKey, "confirmed");
  return { signature, costLamports: measuredCostLamports(before, after) };
}

async function transferMustFail(
  conn: Connection,
  payer: Keypair,
  instructions: TransactionInstruction[],
): Promise<{ failed: boolean; error: string | null }> {
  const tx = new Transaction().add(...instructions);
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  const sim = await conn.simulateTransaction(tx);
  return {
    failed: sim.value.err !== null,
    error: sim.value.err ? JSON.stringify(sim.value.err) : null,
  };
}

async function main(): Promise<void> {
  assertDevnetSpikeAllowed({
    rpcUrl: DEVNET_RPC_URL,
    optIn: process.env.SOLOMON_PASS_DEVNET_SPIKE,
    nodeEnv: process.env.NODE_ENV,
  });
  const conn = new Connection(DEVNET_RPC_URL, "confirmed");
  // Ephemeral devnet-only keys. Secrets stay in this process memory only.
  const payer = Keypair.generate();
  const holder = Keypair.generate();
  const recipient = Keypair.generate();

  let stage = "rent-quote";
  let rentQuote: Record<string, number> | null = null;
  try {
    // Live rent quotes are measured even when the faucet is closed, so the
    // cost model never rests on a guess. A mint receipt still beats a quote.
    rentQuote = {
      token2022Mint170Bytes:
        await conn.getMinimumBalanceForRentExemption(NON_TRANSFERABLE_MINT_LEN),
      tokenAccount170Bytes: await conn.getMinimumBalanceForRentExemption(170),
    };
    stage = "faucet";
    const airdropSig = await conn.requestAirdrop(payer.publicKey, 1_000_000_000);
    const bh = await conn.getLatestBlockhash("confirmed");
    await conn.confirmTransaction({ signature: airdropSig, ...bh }, "confirmed");
    const balance = await conn.getBalance(payer.publicKey, "confirmed");
    if (balance < 100_000_000) throw new Error(`airdrop landed but balance too low: ${balance}`);

    stage = "token-2022-mint";
    const mint = Keypair.generate();
    const mintRent = await conn.getMinimumBalanceForRentExemption(NON_TRANSFERABLE_MINT_LEN);
    const t22 = buildToken2022BadgeInstructions({
      payer: payer.publicKey,
      mint: mint.publicKey,
      holder: holder.publicKey,
      recipient: recipient.publicKey,
      mintRentLamports: mintRent,
    });
    const t22Mint = await send(conn, payer, t22.instructions, [mint]);
    const mintInfo = await conn.getAccountInfo(mint.publicKey, "confirmed");
    const parsedMint = mintInfo ? parseToken2022Mint(mintInfo.data) : null;
    const holderAtaBalance = await conn.getTokenAccountBalance(t22.holderAta, "confirmed");
    const t22Transfer = await transferMustFail(conn, holder, [
      createTransferCheckedInstruction(
        t22.holderAta,
        mint.publicKey,
        t22.recipientAta,
        holder.publicKey,
        1n,
        0,
        [],
        TOKEN_2022_PROGRAM_ID,
      ),
    ]);
    const t22Badge = badgeState({
      ownerMatches: holderAtaBalance.value.uiAmount === 1,
      anchorMatches:
        parsedMint !== null && parsedMint.supply === 1n && parsedMint.mintAuthority === null,
      soulboundProved:
        parsedMint !== null &&
        parsedMint.extensionTypes.includes(EXT_NON_TRANSFERABLE) &&
        t22Transfer.failed,
    });

    stage = "core-collection";
    const collection = Keypair.generate();
    const coreCollection = await send(
      conn,
      payer,
      [
        buildCoreCollectionInstruction({
          payer: payer.publicKey,
          collection: collection.publicKey,
          name: "Solomon Pass (devnet spike)",
          uri: URI,
        }),
      ],
      [collection],
    );

    stage = "core-mint";
    const asset = Keypair.generate();
    const coreMint = await send(
      conn,
      payer,
      [
        buildCoreBadgeInstruction({
          payer: payer.publicKey,
          collection: collection.publicKey,
          asset: asset.publicKey,
          holder: holder.publicKey,
          name: NAME,
          uri: URI,
        }),
      ],
      [asset],
    );
    const assetInfo = await conn.getAccountInfo(asset.publicKey, "confirmed");
    const parsedAsset = assetInfo ? parseCoreAsset(assetInfo.data) : null;
    const coreTransfer = await transferMustFail(conn, holder, [
      buildCoreTransferInstruction({
        asset: asset.publicKey,
        collection: collection.publicKey,
        payer: holder.publicKey,
        authority: holder.publicKey,
        newOwner: recipient.publicKey,
      }),
    ]);
    const coreBadge = badgeState({
      ownerMatches: parsedAsset ? parsedAsset.owner === holder.publicKey.toBase58() : null,
      anchorMatches: parsedAsset
        ? parsedAsset.updateAuthorityKind === "collection" &&
          parsedAsset.updateAuthority === collection.publicKey.toBase58()
        : null,
      soulboundProved: coreTransfer.failed,
    });

    console.log(
      JSON.stringify(
        {
          ok: true,
          cluster: "devnet",
          rentQuote,
          payer: payer.publicKey.toBase58(),
          holder: holder.publicKey.toBase58(),
          token2022: {
            mint: mint.publicKey.toBase58(),
            signature: t22Mint.signature,
            costLamports: t22Mint.costLamports,
            parsedMint: parsedMint && { ...parsedMint, supply: parsedMint.supply.toString() },
            holderBalance: holderAtaBalance.value.uiAmount,
            transferSim: t22Transfer,
            badge: t22Badge,
          },
          core: {
            collection: collection.publicKey.toBase58(),
            collectionSignature: coreCollection.signature,
            collectionCostLamports: coreCollection.costLamports,
            asset: asset.publicKey.toBase58(),
            signature: coreMint.signature,
            costLamports: coreMint.costLamports,
            parsedAsset,
            transferSim: coreTransfer,
            badge: coreBadge,
          },
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.log(
      JSON.stringify({
        ok: false,
        cluster: "devnet",
        stage,
        rentQuote,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exitCode = 2;
  }
}

void main();
