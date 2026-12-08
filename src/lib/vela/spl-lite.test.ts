// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "buffer";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import * as spl from "@/lib/vela/spl-lite";

// Golden output of @solana/spl-token 0.4.x for the same inputs, captured before it was removed.
const GOLDEN: Record<string, string> = {
  "ata": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL|GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c:11,Lhic8yQu7SedMUuETqFzYfm7b2J4jsXkkEyTYgDyNB7:01,GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c:00,Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh:00,11111111111111111111111111111111:00,TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA:00|01",
  "ata22": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL|GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c:11,Lhic8yQu7SedMUuETqFzYfm7b2J4jsXkkEyTYgDyNB7:01,GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c:00,Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh:00,11111111111111111111111111111111:00,TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb:00|01",
  "init": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA|Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh:01|1406e1f7e8a289d965729165c74521e607028be58eab6fa2f75c0bfca66cc38ff68100",
  "initFreeze": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb|Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh:01|1400e1f7e8a289d965729165c74521e607028be58eab6fa2f75c0bfca66cc38ff681010910171e252c333a41484f565d646b727980878e959ca3aab1b8bfc6cdd4dbe2",
  "mintTo": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA|Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh:01,Lhic8yQu7SedMUuETqFzYfm7b2J4jsXkkEyTYgDyNB7:01,GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c:10|0715cd5b0700000000",
  "transfer": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA|Lhic8yQu7SedMUuETqFzYfm7b2J4jsXkkEyTYgDyNB7:01,Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh:00,cNuBLqTGJdZBiUvyf8wA3kp6Ds6kzcozNubh4rcxhTw:01,GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c:10|0c010000000000000000",
  "burn": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb|Lhic8yQu7SedMUuETqFzYfm7b2J4jsXkkEyTYgDyNB7:01,Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh:01,GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c:10|0fffffffffffffffff09",
  "close": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA|Lhic8yQu7SedMUuETqFzYfm7b2J4jsXkkEyTYgDyNB7:01,GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c:01,GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c:10|09",
  "setAuth": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA|Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh:01,GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c:10|060000",
  "setAuthNew": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA|Lhic8yQu7SedMUuETqFzYfm7b2J4jsXkkEyTYgDyNB7:01,GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c:10|0602010910171e252c333a41484f565d646b727980878e959ca3aab1b8bfc6cdd4dbe2",
  "ataAddr": "7ax5HZDLd5rjEdo2QciVEbqm7tonauuGbNVhnHYCVAN8",
  "ataAddr22": "7AqQoE1717cBN1E1wu8jkWugoAFcMmWQQanfDFwoApYm"
};

const P = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) % 251));
const owner = new PublicKey("GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c");
const mint = P(3), acct = P(5), dest = P(9);
const enc = (ix: TransactionInstruction) => ix.programId.toBase58() + "|" + ix.keys.map((m) => `${m.pubkey.toBase58()}:${+m.isSigner}${+m.isWritable}`).join(",") + "|" + Buffer.from(ix.data).toString("hex");

test("M7: spl-lite builds byte-identical instructions to @solana/spl-token", () => {
  const ixs: Record<string, TransactionInstruction> = {
    ata: spl.createAssociatedTokenAccountIdempotentInstruction(owner, acct, owner, mint),
    ata22: spl.createAssociatedTokenAccountIdempotentInstruction(owner, acct, owner, mint, spl.TOKEN_2022_PROGRAM_ID),
    init: spl.createInitializeMint2Instruction(mint, 6, owner, null),
    initFreeze: spl.createInitializeMint2Instruction(mint, 0, owner, dest, spl.TOKEN_2022_PROGRAM_ID),
    mintTo: spl.createMintToInstruction(mint, acct, owner, 123456789n),
    transfer: spl.createTransferCheckedInstruction(acct, mint, dest, owner, 1, 0),
    burn: spl.createBurnCheckedInstruction(acct, mint, owner, 18446744073709551615n, 9, [], spl.TOKEN_2022_PROGRAM_ID),
    close: spl.createCloseAccountInstruction(acct, owner, owner),
    setAuth: spl.createSetAuthorityInstruction(mint, owner, spl.AuthorityType.MintTokens, null),
    setAuthNew: spl.createSetAuthorityInstruction(acct, owner, spl.AuthorityType.AccountOwner, dest),
  };
  for (const [k, ix] of Object.entries(ixs)) assert.equal(enc(ix), GOLDEN[k], k);
  assert.equal(spl.getAssociatedTokenAddressSync(mint, owner).toBase58(), GOLDEN.ataAddr);
  assert.equal(spl.getAssociatedTokenAddressSync(mint, owner, false, spl.TOKEN_2022_PROGRAM_ID).toBase58(), GOLDEN.ataAddr22);
});

test("M7: spl-lite refuses out-of-range amounts and off-curve owners unless allowed", () => {
  assert.throws(() => spl.createBurnCheckedInstruction(acct, mint, owner, -1n, 0));
  assert.throws(() => spl.createMintToInstruction(mint, acct, owner, 2n ** 64n));
  const pda = spl.getAssociatedTokenAddressSync(mint, owner);
  assert.throws(() => spl.getAssociatedTokenAddressSync(mint, pda));
  assert.ok(spl.getAssociatedTokenAddressSync(mint, pda, true));
});
