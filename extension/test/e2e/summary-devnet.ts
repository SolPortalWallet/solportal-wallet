// Read-only devnet check of the transaction preview (simulation only; nothing signed or sent).
// Run: node --experimental-strip-types --import ./scripts/ts-alias.mjs extension/test/e2e/summary-devnet.ts
import { Connection, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, Transaction } from "@solana/web3.js";
import { summarizeTx } from "../../src/shared/summary.ts";

const conn = new Connection("https://api.devnet.solana.com", "confirmed");
// A funded devnet account to simulate from: a validator identity (validators hold SOL for vote fees).
const votes = await conn.getVoteAccounts();
let payer: PublicKey | null = null;
for (const v of votes.current.slice(0, 10)) {
  const k = new PublicKey(v.nodePubkey);
  if ((await conn.getBalance(k)) > 0.05e9) { payer = k; break; }
}
if (!payer) throw new Error("no funded devnet account found");
const dest = new PublicKey("11111111111111111111111111111112");
const { blockhash } = await conn.getLatestBlockhash();
const legacy = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: dest, lamports: 2_000_000 }));
const v0 = new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: [SystemProgram.transfer({ fromPubkey: payer, toPubkey: dest, lamports: 3_000_000 })] }).compileToV0Message());
for (const [name, bytes] of [["legacy", legacy.serialize({ requireAllSignatures: false, verifySignatures: false })], ["v0", v0.serialize()]] as const) {
  const s = await summarizeTx(conn, bytes, payer);
  console.log(name, JSON.stringify({ version: s.version, transfers: s.solTransfers, sim: s.simulation.ok ? { solDelta: s.simulation.solDelta, feeSol: s.simulation.feeSol } : s.simulation, warnings: s.warnings }));
}
