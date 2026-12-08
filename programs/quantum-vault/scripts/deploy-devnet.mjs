// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Devnet-only deploy via BPF Upgradeable Loader. Never prints secret keys.
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction, ComputeBudgetProgram, SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
const URL = "https://api.devnet.solana.com", GEN = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const kp = p => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p))));
const deployer = kp(process.env.DEPLOYER), program = kp(process.env.PROGRAM_KP);
const so = readFileSync(process.env.QV_SO);
const conn = new Connection(URL, "confirmed");
if ((await conn.getGenesisHash()) !== GEN) throw new Error("not devnet");
if (process.argv[2] === "cost") {
  const buf = await conn.getMinimumBalanceForRentExemption(37 + so.length);
  const pd = await conn.getMinimumBalanceForRentExemption(45 + so.length * 2);
  const pa = await conn.getMinimumBalanceForRentExemption(36);
  console.log(JSON.stringify({ soBytes: so.length, bufferSOL: buf/1e9, programDataSOL: pd/1e9, programSOL: pa/1e9, deployerSOL: (await conn.getBalance(deployer.publicKey))/1e9 }));
  process.exit(0);
}
if (process.env.CONFIRM_DEVNET_DEPLOY !== "yes") throw new Error("refusing");
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const buffer = Keypair.generate();
const bufLen = 37 + so.length;
// 1 create buffer + InitializeBuffer
await sendAndConfirmTransaction(conn, new Transaction().add(
  SystemProgram.createAccount({ fromPubkey: deployer.publicKey, newAccountPubkey: buffer.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(bufLen), space: bufLen, programId: LOADER }),
  new TransactionInstruction({ programId: LOADER, keys: [{ pubkey: buffer.publicKey, isSigner: false, isWritable: true }, { pubkey: deployer.publicKey, isSigner: false, isWritable: false }], data: u32(0) })
), [deployer, buffer]);
console.log("buffer", buffer.publicKey.toBase58());
// 2 write chunks
const CH = 900; const sends = [];
for (let off = 0; off < so.length; off += CH) {
  const chunk = so.subarray(off, off + CH);
  const data = Buffer.concat([u32(1), u32(off), u64(chunk.length), chunk]);
  const tx = new Transaction().add(new TransactionInstruction({ programId: LOADER, keys: [{ pubkey: buffer.publicKey, isSigner: false, isWritable: true }, { pubkey: deployer.publicKey, isSigner: true, isWritable: false }], data }));
  sends.push(sendAndConfirmTransaction(conn, tx, [deployer]).catch(async _e => { await new Promise(r=>setTimeout(r,2000)); return sendAndConfirmTransaction(conn, tx, [deployer]); }));
  if (sends.length >= 20) { await Promise.all(sends.splice(0)); process.stdout.write("."); }
}
await Promise.all(sends);
console.log("\nwritten");
// verify buffer contents
const acct = await conn.getAccountInfo(buffer.publicKey);
if (!acct || !Buffer.from(acct.data.subarray(37)).equals(so)) throw new Error("buffer mismatch");
// 3 create program account + DeployWithMaxDataLen
const [pda] = PublicKey.findProgramAddressSync([program.publicKey.toBuffer()], LOADER);
const maxLen = so.length * 2;
const tx = new Transaction().add(
  ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
  SystemProgram.createAccount({ fromPubkey: deployer.publicKey, newAccountPubkey: program.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(36), space: 36, programId: LOADER }),
  new TransactionInstruction({ programId: LOADER, data: Buffer.concat([u32(2), u64(maxLen)]), keys: [
    { pubkey: deployer.publicKey, isSigner: true, isWritable: true },
    { pubkey: pda, isSigner: false, isWritable: true },
    { pubkey: program.publicKey, isSigner: false, isWritable: true },
    { pubkey: buffer.publicKey, isSigner: false, isWritable: true },
    { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: deployer.publicKey, isSigner: true, isWritable: false },
  ] }));
const sig = await sendAndConfirmTransaction(conn, tx, [deployer, program]);
console.log("deployed", program.publicKey.toBase58(), sig);
