// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet wallet (beta): pure logic shared by the page and the unit tests.
 *
 * Real money. Key material comes from the extension's audited code (BIP39 + SLIP-0010 on
 * m/44'/501'/0'/0', AES-GCM vault with PBKDF2-SHA256 600k). Never use the DEMO wordlist in
 * crypto.ts here. Only ciphertext is ever written to storage.
 *
 * STORAGE CONTRACT: the vault lives under MAINNET_VAULT_KEY forever. No code path or
 * migration may delete or rename it, except the user's explicit, typed-confirmation
 * "Remove wallet from this device". A future format change must read v1 and migrate it in
 * parseVaultRecord, writing the new format under the same key only after it decrypts.
 */
import { PublicKey } from "@solana/web3.js";
import { SYSTEM_ACCOUNT_RENT_LAMPORTS } from "@/lib/vela/rent";
import type { StoredSecret } from "../../../extension/src/shared/keys.ts";
import { normalizePhrase } from "../../../extension/src/shared/phrase.ts";
import { wordlist as BIP39_WORDS } from "@scure/bip39/wordlists/english.js";
import type { VaultBlob } from "../../../extension/src/shared/vault.ts";
import { WrongPasswordError } from "../../../extension/src/shared/vault-error.ts";
import { MAINNET_BETA_CAP_SOL, MAINNET_DAPP_CAP_SOL, MAINNET_SEND_CAP_SOL, OVER_CAP_MESSAGE, OVER_SEND_CAP_MESSAGE } from "../../../extension/src/shared/networks.ts";
import { newPasswordProblem } from "../../../extension/src/shared/password-strength.ts";
import type { JettonWalletLayout } from "./ton-usdt-wallet.ts";

// Key derivation, import parsing and vault records live in mainnet-vault.ts (keystore chunk).
// This module stays free of key-handling code so UI loaded at startup can use its constants.
export { MAINNET_BETA_CAP_SOL, MAINNET_DAPP_CAP_SOL, MAINNET_SEND_CAP_SOL, OVER_CAP_MESSAGE, OVER_SEND_CAP_MESSAGE, WrongPasswordError, type StoredSecret };

/** Never change this value. See the storage contract above. */
export const MAINNET_VAULT_KEY = "solportal.mainnet.vault.v1";
/** Old risk-only ack (no Terms). No longer counts: users agree to the Terms once more. */
export const MAINNET_ACK_KEY = "solportal.mainnet.ack.v1";
/** The Terms ack record lives in terms-ack.ts, shared with outside-wallet doors. */
export { MAINNET_TERMS_KEY } from "@/lib/vela/terms-ack";

/** Minimum for any NEW password (create, change). Audit M4: 12+ resists offline guessing of a stolen vault. */
export const MIN_PASSWORD = 12;
/** Passwords set before round 2 may be 8-11 characters; they keep working for unlock and migration. */
export const LEGACY_MIN_PASSWORD = 8;
export const LAMPORTS = 1_000_000_000;
/**
 * Idle auto-lock: an unlocked session locks after this long with no use. Single source of
 * truth — the session code (mainnet.ts) and every user-facing mention derive from these, so
 * copy can never promise a different timeout than the lock enforces. It lives in this light
 * module (not mainnet.ts) so startup UI can read it without pulling in the keystore chunk.
 */
export const IDLE_LOCK_MIN = 30;
export const IDLE_LOCK_MS = IDLE_LOCK_MIN * 60 * 1000;
/** Step-3 fallback for a 0-byte system account. Pages ask the RPC first where they can. */
export const RENT_EXEMPT_MIN_LAMPORTS = SYSTEM_ACCOUNT_RENT_LAMPORTS;
/** Base fee for one signature; the page asks getFeeForMessage and falls back to this. */
export const DEFAULT_FEE_LAMPORTS = 5_000;
/** General 0.5 SOL beta limit (staking, dApp signing). */
export const CAP_LAMPORTS = Math.round(MAINNET_BETA_CAP_SOL * LAMPORTS);
/** Plain SOL Send limit (1 SOL). */
export const SEND_CAP_LAMPORTS = Math.round(MAINNET_SEND_CAP_SOL * LAMPORTS);
/**
 * Mainnet beta cap for Jupiter SWAPS ONLY (per swap, in SOL of value). Sends use MAINNET_SEND_CAP_SOL (1);
 * staking and dApp / extension approvals keep MAINNET_BETA_CAP_SOL (0.5). Use this only on the in-app swap path
 * (mainnet-swap.ts, /api/swap-build, the Swap tab and its confirm screen).
 */
export const MAINNET_SWAP_CAP_SOL = 2;
export const SWAP_CAP_LAMPORTS = Math.round(MAINNET_SWAP_CAP_SOL * LAMPORTS);
/** The swap path's over-cap message. */
export const OVER_SWAP_CAP_MESSAGE = `Over the beta swap limit (${MAINNET_SWAP_CAP_SOL} SOL)`;

/**
 * Native TON send policy the keystore signer enforces (PR B). It lives here, with the SOL caps,
 * because this module is already shared by startup UI and key-handling code: a separate module
 * imported only by the lazy TON panel and the keystore was assigned to the lazy mainnet chunk,
 * making keystore -> mainnet -> keystore. 75 GRAM is the TRANSFER amount per send (roughly the
 * 1 SOL send cap); the network fee is paid separately, on top, so total debit can be slightly
 * above 75. There is no send-all / carry-remaining-balance mode.
 */
export const TON_SEND_CAP_TON = 75;
export const TON_SEND_CAP_NANO = 75_000_000_000n;
/** Comments are public and permanent. Bounded well under cell/snake limits. */
export const TON_COMMENT_MAX_BYTES = 256;

/** The cap check the signer runs on the exact nanotons it is about to sign. Throws, never clamps. */
export function assertTonSendCap(amountNano: bigint): void {
  if (amountNano <= 0n) throw new Error("Enter an amount above zero.");
  if (amountNano > TON_SEND_CAP_NANO) throw new Error(`Beta cap: up to ${TON_SEND_CAP_TON} GRAM per send.`);
}

/**
 * USDT jetton send policy the keystore signer enforces (jettons PR A). 50 USDT per send,
 * in 6-decimal micro-units, roughly the 1 SOL / 75 GRAM beta caps. The signer also fixes
 * the attached jetton gas at 0.1 GRAM (official TON transfer example; covers deploying the
 * recipient's jetton wallet, excess returned on the successful path) — callers cannot
 * raise either number.
 */
export const USDT_SEND_CAP = 50;
export const USDT_SEND_CAP_UNITS = 50_000_000n;
export const USDT_GAS_NANO = 100_000_000n; // 0.1 GRAM attached to the jetton wallet message

/** The cap check the signer runs on the exact USDT micro-units it is about to sign. Throws, never clamps. */
export function assertUsdtSendCap(amountUnits: bigint): void {
  if (amountUnits <= 0n) throw new Error("Enter an amount above zero.");
  if (amountUnits > USDT_SEND_CAP_UNITS) throw new Error(`Beta cap: up to ${USDT_SEND_CAP} USDT per send.`);
}

/** Optional comment: trimmed, or null when empty. Refuses over-long and control-character text. */
export function checkTonComment(input: unknown): { ok: true; comment: string | null } | { ok: false; error: string } {
  if (input === undefined || input === null || input === "") return { ok: true, comment: null };
  if (typeof input !== "string") return { ok: false, error: "That comment can't be sent." };
  const comment = input.trim();
  if (!comment) return { ok: true, comment: null };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(comment)) return { ok: false, error: "That comment has characters TON can't carry." };
  if (new TextEncoder().encode(comment).length > TON_COMMENT_MAX_BYTES)
    return { ok: false, error: `Keep the comment under ${TON_COMMENT_MAX_BYTES} bytes.` };
  return { ok: true, comment };
}

export type VaultRecord = {
  v: 1;
  address: string;
  kind: StoredSecret["kind"];
  createdAt: number;
  blob: VaultBlob;
};

/* ---------------- amounts ---------------- */

/** "0.0025" -> 2_500_000 lamports without float drift. Returns null for anything that isn't a plain positive decimal. */
export function parseSolToLamports(input: string): number | null {
  const s = input.trim();
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return null;
  const [whole = "0", frac = ""] = s.split(".");
  if (frac.length > 9) return null;
  const lamports = Number(whole || "0") * LAMPORTS + Number((frac + "000000000").slice(0, 9));
  return Number.isSafeInteger(lamports) ? lamports : null;
}

export function lamportsToSol(lamports: number): number {
  return lamports / LAMPORTS;
}

/** Plain decimal string for an input field, no exponent, trailing zeros trimmed. */
export function lamportsToInput(lamports: number): string {
  if (lamports <= 0) return "0";
  const whole = Math.floor(lamports / LAMPORTS);
  const frac = String(lamports % LAMPORTS).padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

/* ---------------- addresses ---------------- */

export type RecipientCheck = { ok: true; address: string } | { ok: false; error: string };

export function validateRecipient(value: string, self?: string): RecipientCheck {
  const v = value.trim();
  if (!v) return { ok: false, error: "Enter a Solana address." };
  if (v.length < 32 || v.length > 44 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(v)) {
    return { ok: false, error: "That isn't a valid Solana address." };
  }
  let key: PublicKey;
  try {
    key = new PublicKey(v);
  } catch {
    return { ok: false, error: "That isn't a valid Solana address." };
  }
  if (key.toBase58() !== v) return { ok: false, error: "That isn't a valid Solana address." };
  if (self && v === self) return { ok: false, error: "That's this wallet's own address." };
  return { ok: true, address: v };
}

/* ---------------- send checks ---------------- */

export type SendInput = {
  amountLamports: number | null;
  balanceLamports: number | null;
  feeLamports: number;
  /** null while the recipient lookup is pending or failed */
  recipientExists: boolean | null;
  rentMinLamports: number;
};

export type SendCheck = { ok: true } | { ok: false; reason: string; blocking: boolean };

/** Plain Send: over the 1 SOL beta send limit? */
export function overCap(lamports: number): boolean {
  return lamports > SEND_CAP_LAMPORTS;
}

/**
 * Everything that must hold before Review is enabled. Order matters: the first failing rule's
 * message is the one shown.
 */
export function checkSend(s: SendInput): SendCheck {
  const amt = s.amountLamports;
  if (amt === null || amt <= 0) return { ok: false, reason: "Enter an amount.", blocking: true };
  if (overCap(amt)) return { ok: false, reason: OVER_SEND_CAP_MESSAGE, blocking: true };
  if (s.balanceLamports === null) return { ok: false, reason: "Balance not loaded yet. Tap refresh.", blocking: true };
  if (amt + s.feeLamports > s.balanceLamports) {
    return { ok: false, reason: "Not enough SOL to cover the amount and the network fee.", blocking: true };
  }
  const left = s.balanceLamports - amt - s.feeLamports;
  // Exactly 0 left is fine: Solana closes a system account that ends at 0 lamports (Send all).
  // Only a nonzero remainder below the rent minimum is invalid.
  if (leavesDust(left, s.rentMinLamports)) {
    return {
      ok: false,
      reason: `This would leave ${formatSol(left)} SOL, below the ${formatSol(s.rentMinLamports)} SOL Solana requires to keep an account open. Send less, or use Send all to empty the wallet.`,
      blocking: true,
    };
  }
  if (s.recipientExists === false && amt < s.rentMinLamports) {
    return {
      ok: false,
      reason: `This address has never held SOL. Solana needs at least ${formatSol(s.rentMinLamports)} SOL to open it, so a smaller send would fail. Send ${formatSol(s.rentMinLamports)} SOL or more.`,
      blocking: true,
    };
  }
  return { ok: true };
}

/** A partial send must leave 0 (account closes) or at least the rent minimum. */
export function leavesDust(remainingLamports: number, rentMinLamports: number): boolean {
  return remainingLamports > 0 && remainingLamports < rentMinLamports;
}

/** What stays in this wallet after the send and its fee (never negative). */
export function remainingAfterSend(balanceLamports: number, amountLamports: number, feeLamports: number): number {
  return Math.max(0, balanceLamports - amountLamports - feeLamports);
}

/**
 * Send all: balance minus the fee, so the wallet ends at exactly 0 lamports (Solana closes a
 * system account at 0, so no rent reserve is kept). Capped at the beta limit; above the cap
 * the remainder stays and checkSend applies the usual rent rule to it.
 */
export function sendAllLamports(balanceLamports: number, feeLamports: number): number {
  return Math.max(0, Math.min(SEND_CAP_LAMPORTS, balanceLamports - feeLamports));
}

/**
 * Amount for a 25/50/75/100% chip. 100% is Send all. A partial share is clamped so the wallet keeps
 * the fee plus the rent minimum (a partial send may not leave dust below rent), and to the beta cap.
 */
export function percentSendLamports(balanceLamports: number, feeLamports: number, rentMinLamports: number, pct: number): number {
  if (pct >= 100) return sendAllLamports(balanceLamports, feeLamports);
  const share = Math.floor((balanceLamports * pct) / 100);
  const maxPartial = balanceLamports - feeLamports - rentMinLamports;
  return Math.max(0, Math.min(SEND_CAP_LAMPORTS, share, maxPartial));
}

export function formatSol(lamports: number): string {
  const sol = lamports / LAMPORTS;
  if (sol === 0) return "0";
  return sol.toFixed(9).replace(/0+$/, "").replace(/\.$/, "");
}

/* ---------------- swipe to send ---------------- */

/** The thumb must reach this share of its travel before a release counts as a confirm. */
export const SWIPE_CONFIRM_AT = 0.9;

/** 0..1 progress of a thumb dragged `dx` px along a track; travel is track width minus thumb width. */
export function swipeProgress(dx: number, trackWidth: number, thumbWidth: number): number {
  const travel = trackWidth - thumbWidth;
  if (!(travel > 0) || !Number.isFinite(dx)) return 0;
  return Math.min(1, Math.max(0, dx / travel));
}

export function swipeConfirms(progress: number): boolean {
  return progress >= SWIPE_CONFIRM_AT;
}


/** Rule for any NEW password: 12+ characters and not easy to guess (audit M4), then the confirm match. */
export function checkPassword(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  const weak = newPasswordProblem(password);
  if (weak) return weak;
  if (password !== confirm) return "Passwords don't match.";
  return null;
}


/** Reads what's stored under MAINNET_VAULT_KEY. Unknown formats return null but are NEVER deleted. */
export function parseVaultRecord(raw: string | null): VaultRecord | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as Partial<VaultRecord>;
    if (r && r.v === 1 && typeof r.address === "string" && r.blob && typeof r.blob.ct === "string") return r as VaultRecord;
    // Future versions: migrate here (read the old shape, return the new one). Never drop the data.
    return null;
  } catch {
    return null;
  }
}

/** Typed confirmation for "Remove wallet from this device". */
export const REMOVE_CONFIRM_WORD = "REMOVE";
export function removeConfirmed(typed: string): boolean {
  return typed.trim() === REMOVE_CONFIRM_WORD;
}

/* ---------------- recovery-phrase check (new wallets only) ---------------- */

/** Uniform integer in [0, n). Uses crypto.getRandomValues with rejection sampling (no modulo bias). */
export function secureRandomInt(n: number): number {
  if (!Number.isInteger(n) || n <= 0) throw new Error("n must be a positive integer");
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % n;
  }
}

export type RandomInt = (n: number) => number;

export type QuizQuestion = {
  /** 1-based word position ("Word #4") */
  position: number;
  answer: string;
  /** answer plus decoys, shuffled, all distinct */
  options: string[];
};

export const QUIZ_QUESTIONS = 3;
export const QUIZ_OPTIONS = 6;
/** At most this many decoys come from other words in the same phrase, so the check tests position, not just recognition. */
const QUIZ_PHRASE_DECOYS = 2;

function shuffle<T>(items: T[], rand: RandomInt): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Picks `count` distinct random positions (sorted) and, for each, `optionCount` distinct word
 * buttons: the right word, up to two other words from the phrase, and the rest from the BIP39
 * list (never a word that's in the phrase). Pure apart from `rand`, so tests can seed it.
 */
export function buildPhraseQuiz(phrase: string, rand: RandomInt = secureRandomInt, count = QUIZ_QUESTIONS, optionCount = QUIZ_OPTIONS): QuizQuestion[] {
  const words = normalizePhrase(phrase).split(" ");
  if (words.length < count) throw new Error("Phrase is too short for the check.");
  if (optionCount < 2) throw new Error("Need at least 2 options.");
  const positions = shuffle(
    words.map((_, i) => i),
    rand,
  )
    .slice(0, count)
    .sort((a, b) => a - b);
  const inPhrase = new Set(words);
  return positions.map((idx) => {
    const answer = words[idx];
    const chosen = new Set<string>([answer]);
    const phraseDecoys = shuffle(
      [...inPhrase].filter((w) => w !== answer),
      rand,
    ).slice(0, Math.min(QUIZ_PHRASE_DECOYS, optionCount - 1));
    for (const w of phraseDecoys) chosen.add(w);
    while (chosen.size < optionCount) {
      const w = BIP39_WORDS[rand(BIP39_WORDS.length)];
      if (!inPhrase.has(w)) chosen.add(w);
    }
    return { position: idx + 1, answer, options: shuffle([...chosen], rand) };
  });
}

export function quizPickCorrect(q: QuizQuestion, pick: string): boolean {
  return pick === q.answer;
}

export function quizWrongMessage(position: number): string {
  return `That's not word #${position}. Check your paper.`;
}

/**
 * Pinned DeDust TON <-> jetton identity and signer policy (Telegram-only
 * trading). It lives here, with the other beta caps, because a separate module
 * imported only by the lazy TON panel and the keystore was assigned to the lazy
 * mainnet chunk, making keystore -> mainnet -> keystore (keystore-chunk test).
 *
 * ONE id-keyed table is the only door: callers (panel, Market intent, quote
 * request, signer) may name a local id and nothing else — never a master,
 * pool, vault, recipient, gas amount or payload. The quote server re-derives
 * pool and vaults through the pinned factory every cache cycle AND refuses
 * any answer that is not these pins, and the signer signs only to these pins.
 *
 * Provenance. USDT (re-verified 2026-12-12, read-only, no funds): the factory
 * is DeDust's official docs address; pool and both vaults were re-derived
 * through that factory on-chain (volatile pool, assets exactly native + the
 * pinned Tether master in ton-usdt-wallet.ts, pool and vaults active, jetton
 * vault is_ready, 0.10% pool fee). NOT and DOGS (2026-12-13 UTC, read-only,
 * paced Toncenter, no funds; docs/ton-jetton-registry.md): masters are the
 * TonAPI-whitelisted contracts whose on-chain content points at the projects'
 * own domains; pool and jetton vault were factory-derived on-chain twice
 * (volatile, assets exactly native + master, vault is_ready, 0.25% fee);
 * 9 decimals; the jetton-wallet code cell below came from each master's own
 * get_jetton_data (one shared library-reference cell) and the initial-data
 * layout status:uint4=0, balance:Coins=0, owner, master matched each
 * master's get_wallet_address for four owners each (pool, vault, two
 * synthetic/undeployed — vectors in ton-liquid-jettons.test.ts). Honest gaps, said
 * in the UI and docs: both pools are THIN (about 8,802 / 10,228 GRAM on the
 * TON side at review), the library wallet code's behaviour was not audited,
 * get_jetton_data reads mintable=true with NO admin address (not described
 * as unmintable), and no project page naming the contract was found, so
 * identity is triangulated. FISH, UTYA, DUREV, Mittens and Yoda
 * (2026-12-13 UTC, same read-only method; docs/ton-jetton-registry.md):
 * tonkeeper/ton-assets commit d630895c30a2d2adcfcc389bc6945b72ccac9c15,
 * factory-derived volatile pools (assets exactly native + master, vault
 * is_ready, 0.25% fee), 9 decimals, thin pools. Every one FAILED the
 * status4 layout on all four wallet vectors and matched the explicit
 * standard-code-ref variant (balance:Coins=0, owner, master,
 * ^wallet_code) on all four, so the layout is a pinned per-entry field
 * and an unknown one throws — never a silent fallback. All five read
 * mintable=true with the ZERO address as admin (not addr_none, and not
 * described as "no admin" or unmintable); wallet-code behaviour was not
 * audited; identity gaps (Mittens TonAPI whitelist unproven after a 429,
 * no independently extracted contract page for every coin, Yoda
 * franchise-name IP caution) are recorded in the registry doc, not
 * backfilled. Nothing here is safe or audited; a pin is an identity, not
 * an endorsement. SCALE-DUST / LABR and the rest of the rejected list stay
 * untradable. MAJOR/STORM/PX (2026-12-13, deliberate venue change, not a
 * DeDust reversal): their DeDust pools were dust/dormant, but pinned STON.fi
 * v2.2 plain constant-product GRAM pools were verified on-chain the same day
 * (get_pool_type=constant_product, unlocked, exact router, token0=router coin
 * wallet, token1=router pTON wallet, fees MAJOR/PX lp70+protocol30, STORM
 * 20+10; 9 decimals, mintable=true, admin addr_none — not bytecode proof of
 * no tax/freeze/upgrade/alternate mint). Their wallet code is byte-identical
 * to the NOT/DOGS library cell (same hash) and status4 matched each master's
 * get_wallet_address for the router and two synthetic undeployed owners
 * (stonfi.test.ts). A pin is identity, not safe or audited.
 */
export const DEDUST_FACTORY = "EQBfBWT7X2BHg9tXAxzhz2aKiNTU1tpt5NsiK0uSDW_YAJ67";
export const DEDUST_NATIVE_VAULT = "EQDa4VOnTYlLvDJ0gZjNYm5PXfSmmtL6Vs6A_CZEtXCNICq_";
/**
 * Deployed contract code hashes (audit B-M1, narrowed not closed): 35 new
 * pins captured read-only 2026-12-16 — every DeDust pool, jetton vault,
 * the native vault and every coin master, plus the STON.fi v2.2 routers,
 * pools and masters and VOLYA's master — each hashed LOCALLY from the code
 * cell two independent transports returned (Toncenter v2
 * getAddressInformation and TonAPI raw account state, 49/49 active and
 * agreeing including VOLYA's older router/pool pins and one deployed
 * jetton wallet per coin; no indexer hash string was copied). First-use
 * trust, named as such: this is the code seen on 2026-12-16, never proved
 * official, safe or audited, and no source/verifier corroboration was
 * done. A pin proves only that the deployed code cell did not change
 * since capture; data inside the same code (admins, mintable flags, fees,
 * locked/halted, reserves) still moves, masters' data is not read, and
 * pTON, router/vault jetton wallets, the STON.fi referral Vault and the
 * DeDust factory stay unhashed (factory deliberately: derivation must
 * already equal these pins, so a changed factory can only deny quotes,
 * not redirect them). Library-reference cells are pinned as the exotic
 * cell Toncenter actually returns, exactly as VOLYA's pool already was.
 * DOGS' DeDust pool code differs from the other seven pools, so pools are
 * pinned per coin and never collapsed to one constant. Quote servers
 * re-check these fresh on every quote (no cache) and fail closed; a
 * legitimate upgrade takes that coin down until a reviewed PR re-pins.
 */
export const DEDUST_NATIVE_VAULT_CODE_HASH = "875fac5e08e5062f0f7c5c9f4c989607108e35a9ad88dc563e3e4fc7a3d3e75c";

export type DedustDirection = "TON_TO_JETTON" | "JETTON_TO_TON";
export type TradableJettonId = "usdt" | "not" | "dogs" | "fish" | "utya" | "durev" | "mittens" | "yoda" | "major" | "storm" | "px" | "volya";

type TradableJettonBase = {
  id: TradableJettonId;
  symbol: string;
  name: string;
  master: string;
  decimals: number;
  pool: string;
  /** Fixed elementary-unit sell cap. Never derived from a price at runtime. */
  jettonCapUnits: bigint;
  /** The same cap in whole tokens, for copy only. */
  jettonCapText: string;
  /** ISO date the unit cap was priced; it drifts in value after this. */
  capReviewDate: string;
  walletCodeHex: string;
  walletCodeHash: string;
  /** Deployed jetton-master code cell hash; first-use trust, see above. */
  masterCodeHash: string;
  /** ISO date this entry's code hashes were captured/rechecked. */
  codeHashReviewDate: string;
  /** Proven initial-data layout, from this table only (ton-usdt-wallet.ts). */
  walletLayout: JettonWalletLayout;
  /** Thin/volatile non-stable pool: the panel warns before any buy. */
  thin: boolean;
};
/** Venue is part of the pin: a STON.fi entry has no jettonVault to fake, and
 *  a DeDust entry has no router. Doors below narrow; cross-venue ids refuse. */
export type DedustJetton = TradableJettonBase & {
  venue: "dedust";
  jettonVault: string;
  /** Deployed pool / jetton-vault code cell hashes, per coin (DOGS differs). */
  poolCodeHash: string;
  jettonVaultCodeHash: string;
};
/** Both versions carry deployed router + pool code hashes: a hash check is
 *  not a v2.1-only extra. VOLYA's predate 2026-12-16 and matched on it. */
export type StonfiRouterPin =
  | { version: "2.2"; major: 2; minor: 2; routerCodeHash: string; poolCodeHash: string }
  | { version: "2.1-noprovision"; major: 2; minor: 1; routerCodeHash: string; poolCodeHash: string };
export type StonfiJetton = TradableJettonBase & {
  venue: "stonfi";
  stonfiRouter: StonfiRouterPin;
  router: string;
  /** Router's pTON wallet (GRAM side) and coin wallet, from get_pool_data. */
  routerPtonWallet: string;
  routerJettonWallet: string;
  /** Exact expected pool fees (bps); a changed fee refuses the quote. */
  lpFeeBps: number;
  protocolFeeBps: number;
};
export type TradableJetton = DedustJetton | StonfiJetton;

/**
 * Sell caps are fixed units, dated, each worth at most about the 25 GRAM buy
 * cap at its review price, and the quote's 1%-of-reserve guard binds on top
 * (for NOT/DOGS that guard is far above the cap today, so the unit cap is
 * the real bound; if a pool shrinks, the guard takes over). NOT: reserves
 * 8,802.2757 GRAM / 28,971,861.0545 NOT on 2026-12-13 = 3,291.4 NOT per TON,
 * so 25 GRAM was about 82,285 NOT and the cap is 80,000 (about 24.3 GRAM at
 * spot). DOGS: 10,228.2487 GRAM / 383,818,861.4273 DOGS = 37,525.4 per TON,
 * 25 GRAM about 938,134, cap 900,000 (about 24.0 GRAM). Price falls and a
 * full buy may need two sells; price rises and the cap exceeds its review
 * value — per-trade caps bound one mistake, not total exposure, and there
 * is no price oracle in the signer, ever. The 2026-12-13 five, same rule
 * at their exact review reserves (docs/ton-jetton-registry.md): FISH
 * 8,000,000,000 (about 22.72 GRAM at spot; the cap is 8e18 units, below
 * 2^64, while the pool's jetton reserve itself exceeds 2^64 — all
 * reserve/quote math stays BigInt), UTYA 1,000 (22.80), DUREV 7,000
 * (24.29), Mittens 200,000 (22.90), Yoda 45,000 (23.78). Mittens'
 * 8,037 GRAM review reserve is slightly below NOT's 8,802, said plainly
 * in the doc; its 24h pool volume was above DOGS' in the same snapshot.
 * USDT is byte-for-byte the #215
 * entry (25 units, Tether code cell; tests cross-check it against
 * ton-usdt-wallet.ts so the two spellings can never drift).
 */
/**
 * Shared jetton-wallet code cells, one constant each so entries sharing a
 * cell can never drift apart. NOT/DOGS: one library-reference cell.
 * FISH/UTYA/Mittens: the beb068 cell (819-byte BoC); DUREV/Yoda: the
 * different a760 cell (836 bytes) — identical initial data does not prove
 * identical transfer behaviour, and neither was audited. Each came from
 * its masters' own get_jetton_data; derivation hash-checks before use.
 */
const NOT_DOGS_WALLET_CODE = { hex: "b5ee9c7241010101002300084202ba2918c8947e9b25af9ac1b883357754173e5812f807a3d6e642a14709595395237ae3c3", hash: "8d28ea421b77e805fea52acf335296499f03aec8e9fd21ddb5f2564aa65c48de" } as const;
const BEB068_WALLET_CODE = {
  hex: "b5ee9c7241021101000323000114ff00f4a413f4bcf2c80b0102016202100202cc03060201d4040500c30831c02497c138007434c0c05c6c2544d7c0fc03383e903e900c7e800c5c75c87e800c7e800c1cea6d0000b4c7e08403e29fa954882ea54c4d167c0278208405e3514654882ea58c511100fc02b80d60841657c1ef2ea4d67c02f817c12103fcbc2000113e910c1c2ebcb85360020120070f020120080a01f1503d33ffa00fa4021f001ed44d0fa00fa40fa40d4305136a1522ac705f2e2c128c2fff2e2c254344270542013541403c85004fa0258cf1601cf16ccc922c8cb0112f400f400cb00c920f9007074c8cb02ca07cbffc9d004fa40f40431fa0020d749c200f2e2c4778018c8cb055008cf1670fa0217cb6b13cc809009e8210178d4519c8cb1f19cb3f5007fa0222cf165006cf1625fa025003cf16c95005cc2391729171e25008a813a08209c9c380a014bcf2e2c504c98040fb001023c85004fa0258cf1601cf16ccc9ed540201200b0e02f73b51343e803e903e90350c0234cffe80145468017e903e9014d6f1c1551cdb5c150804d50500f214013e809633c58073c5b33248b232c044bd003d0032c0327e401c1d3232c0b281f2fff274140371c1472c7cb8b0c2be80146a2860822625a019ad822860822625a028062849e5c412440e0dd7c138c34975c2c0600c0d00705279a018a182107362d09cc8cb1f5230cb3f58fa025007cf165007cf16c9718010c8cb0524cf165006fa0215cb6a14ccc971fb0010241023007cc30023c200b08e218210d53276db708010c8cb055008cf165004fa0216cb6a12cb1f12cb3fc972fb0093356c21e203c85004fa0258cf1601cf16ccc9ed5400d73b51343e803e903e90350c01f4cffe803e900c145468549271c17cb8b049f0bffcb8b08160824c4b402805af3cb8b0e0841ef765f7b232c7c572cfd400fe8088b3c58073c5b25c60063232c14933c59c3e80b2dab33260103ec01004f214013e809633c58073c5b3327b55200083d40106b90f6a2687d007d207d206a1802698fc1080bc6a28ca9105d41083deecbef09dd0958f97162e99f98fd001809d02811e428027d012c678b00e78b6664f6aa4001ba0f605da89a1f401f481f481a861bb5c4775",
  hash: "beb0683ebeb8927fe9fc8ec0a18bc7dd17899689825a121eab46c5a3a860d0ce",
} as const;
const A760_WALLET_CODE = {
  hex: "b5ee9c7241021201000334000114ff00f4a413f4bcf2c80b0102016202110202cc03060201d4040500c30831c02497c138007434c0c05c6c2544d7c0fc02f83e903e900c7e800c5c75c87e800c7e800c1cea6d0000b4c7e08403e29fa954882ea54c4d167c0238208405e3514654882ea58c511100fc02780d60841657c1ef2ea4d67c02b817c12103fcbc2000113e910c1c2ebcb85360020148070e020120080a01f100f4cffe803e90087c007b51343e803e903e90350c144da8548ab1c17cb8b04a30bffcb8b0950d109c150804d50500f214013e809633c58073c5b33248b232c044bd003d0032c032483e401c1d3232c0b281f2fff274013e903d010c7e800835d270803cb8b11de0063232c1540233c59c3e8085f2dac4f3200900ae8210178d4519c8cb1f19cb3f5007fa0222cf165006cf1625fa025003cf16c95005cc2391729171e25008a813a08208e4e1c0aa008208989680a0a014bcf2e2c504c98040fb001023c85004fa0258cf1601cf16ccc9ed5403f73b51343e803e903e90350c0234cffe80145468017e903e9014d6f1c1551cdb5c150804d50500f214013e809633c58073c5b33248b232c044bd003d0032c0327e401c1d3232c0b281f2fff274140371c1472c7cb8b0c2be80146a2860822625a020822625a004ad8228608239387028062849f8c3c975c2c070c008e00b0c0d00705279a018a182107362d09cc8cb1f5230cb3f58fa025007cf165007cf16c9718010c8cb0524cf165006fa0215cb6a14ccc971fb0010241023000e10491038375f040076c200b08e218210d53276db708010c8cb055008cf165004fa0216cb6a12cb1f12cb3fc972fb0093356c21e203c85004fa0258cf1601cf16ccc9ed540201200f1000db3b51343e803e903e90350c01f4cffe803e900c145468549271c17cb8b049f0bffcb8b0a0823938702a8005a805af3cb8b0e0841ef765f7b232c7c572cfd400fe8088b3c58073c5b25c60063232c14933c59c3e80b2dab33260103ec01004f214013e809633c58073c5b3327b55200083200835c87b51343e803e903e90350c0134c7e08405e3514654882ea0841ef765f784ee84ac7cb8b174cfcc7e800c04e81408f214013e809633c58073c5b3327b5520001ba0f605da89a1f401f481f481a861f0a7d84b",
  hash: "a760d629d5343e76d045017d9dc216fc8a307a8377815feb2b0a5c490e733486",
} as const;

const VOLYA_WALLET_CODE = {
  hex: "b5ee9c7241021b010004d1000114ff00f4a413f4bcf2c80b0102016202180202ca0307020120040601f3d0831c02497c138007434c0c05c6c2544d7c0fc09b83e903e900c7e800c5c75c87e800c7e800c1cea6d0000b4c7c8608403e29fa96ea54c4d167c083808608405e351466ea58c511100fc08780d4820841657c1ef2ea50c167c08b80820841d0acdb62ea50c167c08f80820843c3f542eeea50c167c09381b0ca0500208210b964422dba92f025e030840ff2f00013a37d2218385d7970a6c0020162081302012009100201200a0c01f700f4cffe803e90087c05bb51343e803e903e9034c00c083cb8b2948ab1c17cb8b05449684830bffcb8b0be0a95094c1c15140851503214013e809633c58073c5b2c03248b232c044bd003d0032c032483e401c1d3232c0b281f2fff274013e903d010c7e800835d270803cb8b11de0063232c1540233c59c3e8085e00b00b8cb6b13cc8210178d4519c8cb1f19cb3f5007fa0222cf165006cf1625fa025003cf16c95005cc2391729171e25008a813a08208e4e1c0aa008208989680a0a014bcf2e2c504c98040fb004303c85004fa0258cf1601cf16cb00c9ed5403f73b51343e803e903e9034c00c0234cffe80145468017e903e9014d6f1c17e0a9519201c15140851503214013e809633c58073c5b2c03248b232c044bd003d0032c0327e401c1d3232c0b281f2fff274140371c154b02c7cb8b0fe80146e6860822625a020822625a004ad822860823938702806684a38c3c935c2c0600d0e0f0070528aa019a182107362d09cc8cb1f5240cb3f5003fa0221cf165009cf16c9718010c8cb0526cf165008fa0217cb6a16ccc971fb001046104500083a373730009ec30027c200b08e228210d53276db708010c8cb055007cf165008fa0215cb6a16cb1f13cb3fc972fb001393303334e2049766c705927134de93317134e25502c85004fa0258cf1601cf16cb00c9ed54020120111200ef3b51343e803e903e9034c00c01f4cffe803e903d010c1458a84abcb8b29496b1c17cb8b04a30bffcb8b0a0823938702a8005e805ef3cb8b0e0841ef765f7b232c7f2cfd4017e808873c59400f3c5bd00325c60063232c14933c59c3e80b2dab33260103ec01004f214013e809633c58073c5b2c0327b552000e73b51343e803e903e9034c00c01f4cffe803e803d010c1458a85496b1c17cb8b04a30bffcb8b0a0823938702a8005e805ef3cb8b0e0842df9daff7232c7f2cfd4017e809400fe8088b3c5bd00325c60063232c14933c59c3e80b2dab33260103ec01004f214013e809633c58073c5b2c0327b55200201201417020120151600a13b51343e803e903e9034c00c0cc1b4cfcc1485b1c17cb8b060823938702a8004e804ef3cb8b0c07cb4b2e08401ab85cfb232c7c4b2cfc073c5b25c60063232c15400f3c59c3e8084b2dab33260103ec020004d3b51343e803e903e9034c00c0c148131c17cb8b0d61c7214013e809633c58073c5b2c0327b552000e548020d721ed44d0fa00fa40fa40d3003004d31fd33f228210178d4519ba2382107bdd97debab1038210b7e76bfdba13b18e1a01fa003014a054122105c85004fa0258cf1601cf16cb00c9ed549410356c41e28210d53276db708010c8cb055004cf1623fa0213cb6a12cb1fcb3fc98040fb008020148191a0021b9a5aed44d0fa00fa40fa40d300306c3180023bbb02ed44d0fa00fa40fa40d3003030f82a8acc9b69b",
  hash: "a46ef8746f4ea669c2ce9455be129b693cd1c638cb021faaac58c7df01e0a163",
} as const;

export const TRADABLE_JETTONS: readonly TradableJetton[] = [
  {
    id: "usdt", symbol: "USDT", name: "Tether USD",
    master: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", decimals: 6,
    pool: "EQA-X_yo3fzzbDbJ_0bzFWKqtRuZFIRa1sJsveZJ1YpViO3r",
    venue: "dedust",
    jettonVault: "EQAYqo4u7VF0fa4DPAebk4g9lBytj2VFny7pzXR0trjtXQaO",
    jettonCapUnits: 25_000_000n, jettonCapText: "25", capReviewDate: "2026-12-12",
    walletCodeHex: "b5ee9c72010101010023000842028f452d7a4dfd74066b682365177259ed05734435be76b5fd4bd5d8af2b7c3d68",
    walletCodeHash: "89468f02c78e570802e39979c8516fc38df07ea76a48357e0536f2ba7b3ee37b",
    masterCodeHash: "18d5b6e780ff0bb451254c2c760d09d6e485638cd1407abb97078752c3c1c9ee", codeHashReviewDate: "2026-12-16",
    poolCodeHash: "1275095b6da3911292406f4f4386f9e780099b854c6dee9ee2895ddce70927c1", jettonVaultCodeHash: "a30f0486b813dfe55f549fa986272349a96335e1e44e7276d4878c870083306f",
    walletLayout: "status4", thin: false,
  },
  {
    id: "not", symbol: "NOT", name: "Notcoin",
    master: "EQAvlWFDxGF2lXm67y4yzC17wYKD9A0guwPkMs1gOsM__NOT", decimals: 9,
    pool: "EQCUhnOllvxtLDEj3_9k0yMeTQ4Wv6rFBtXr2wnzKzucZeER",
    venue: "dedust",
    jettonVault: "EQAJxbmwhwJw-FomFlt1RYukdeTltiCmWlsurQsQMRJhZfdB",
    jettonCapUnits: 80_000_000_000_000n, jettonCapText: "80,000", capReviewDate: "2026-12-13",
    walletCodeHex: NOT_DOGS_WALLET_CODE.hex, walletCodeHash: NOT_DOGS_WALLET_CODE.hash,
    masterCodeHash: "f83d05490af7c9cc58019488c7b253c9492d49c25d12d09383e52e81537e343a", codeHashReviewDate: "2026-12-16",
    poolCodeHash: "1275095b6da3911292406f4f4386f9e780099b854c6dee9ee2895ddce70927c1", jettonVaultCodeHash: "a30f0486b813dfe55f549fa986272349a96335e1e44e7276d4878c870083306f",
    walletLayout: "status4", thin: true,
  },
  {
    id: "dogs", symbol: "DOGS", name: "Dogs",
    master: "EQCvxJy4eG8hyHBFsZ7eePxrRsUQSFE_jpptRAYBmcG_DOGS", decimals: 9,
    pool: "EQBjB_2TLdpOhhj25F_gYmM6fMb8hbI3rx-EA4g_ALr9O0RJ",
    venue: "dedust",
    jettonVault: "EQDK7GXQoAL5so_kUhe-pjl7GqXM2S_-rJcnEOPXIvjRu5Ii",
    jettonCapUnits: 900_000_000_000_000n, jettonCapText: "900,000", capReviewDate: "2026-12-13",
    walletCodeHex: NOT_DOGS_WALLET_CODE.hex, walletCodeHash: NOT_DOGS_WALLET_CODE.hash,
    masterCodeHash: "def1128ca896a0fe3aaa0c4900ae2dcf364b39c198574d91607210591ecbb7f3", codeHashReviewDate: "2026-12-16",
    poolCodeHash: "c0f9d14fbc8e14f0d72cba2214165eee35836ab174130912baf9dbfa43ead562", jettonVaultCodeHash: "a30f0486b813dfe55f549fa986272349a96335e1e44e7276d4878c870083306f",
    walletLayout: "status4", thin: true,
  },
  {
    id: "fish", symbol: "FISH", name: "TON FISH MEMECOIN",
    master: "EQATcUc69sGSCCMSadsVUKdGwM1BMKS-HKCWGPk60xZGgwsK", decimals: 9,
    pool: "EQBhi3261F0w9I3wqLv3AMuGGB6U-G7666rPMnDALHfUb767",
    venue: "dedust",
    jettonVault: "EQA7_udkPzrx4FwrrEwlZ9jk5OrQBMJZO1MOGxHJxJGsIaLZ",
    jettonCapUnits: 8000000000000000000n, jettonCapText: "8,000,000,000", capReviewDate: "2026-12-13",
    walletCodeHex: BEB068_WALLET_CODE.hex, walletCodeHash: BEB068_WALLET_CODE.hash,
    masterCodeHash: "9a0f98dd6fbf225eef8165e4e64417ee931f7eea000653439e7b5dcdc0644cd6", codeHashReviewDate: "2026-12-16",
    poolCodeHash: "1275095b6da3911292406f4f4386f9e780099b854c6dee9ee2895ddce70927c1", jettonVaultCodeHash: "a30f0486b813dfe55f549fa986272349a96335e1e44e7276d4878c870083306f",
    walletLayout: "standard-code-ref", thin: true,
  },
  {
    id: "utya", symbol: "UTYA", name: "Utya",
    master: "EQBaCgUwOoc6gHCNln_oJzb0mVs79YG7wYoavh-o1ItaneLA", decimals: 9,
    pool: "EQAfBh_H7aVslVbzQNrx6js37dQZz10uAp8uikQwFbd3aUvM",
    venue: "dedust",
    jettonVault: "EQCnCOnsb2G_I_2Wsmsi1XnGDVH7Y12XjpIdCnT7WSlqNj3u",
    jettonCapUnits: 1000000000000n, jettonCapText: "1,000", capReviewDate: "2026-12-13",
    walletCodeHex: BEB068_WALLET_CODE.hex, walletCodeHash: BEB068_WALLET_CODE.hash,
    masterCodeHash: "9a0f98dd6fbf225eef8165e4e64417ee931f7eea000653439e7b5dcdc0644cd6", codeHashReviewDate: "2026-12-16",
    poolCodeHash: "1275095b6da3911292406f4f4386f9e780099b854c6dee9ee2895ddce70927c1", jettonVaultCodeHash: "a30f0486b813dfe55f549fa986272349a96335e1e44e7276d4878c870083306f",
    walletLayout: "standard-code-ref", thin: true,
  },
  {
    id: "durev", symbol: "DUREV", name: "povel durev",
    master: "EQB02DJ0cdUD4iQDRbBv4aYG3htePHBRK1tGeRtCnatescK0", decimals: 9,
    pool: "EQCCsJOGdUdSGq0ambJFgSptdHfDPkaQlKlLIKTqtazhhcps",
    venue: "dedust",
    jettonVault: "EQB_0ZmfV8bFhm_J_2tcNvdTuOCGT2i_t4FrTArZhXyxizoW",
    jettonCapUnits: 7000000000000n, jettonCapText: "7,000", capReviewDate: "2026-12-13",
    walletCodeHex: A760_WALLET_CODE.hex, walletCodeHash: A760_WALLET_CODE.hash,
    masterCodeHash: "0571976c63ec1b7550230a2609dbedb36e1b64ef8d022a16b34ea57063185b2f", codeHashReviewDate: "2026-12-16",
    poolCodeHash: "1275095b6da3911292406f4f4386f9e780099b854c6dee9ee2895ddce70927c1", jettonVaultCodeHash: "a30f0486b813dfe55f549fa986272349a96335e1e44e7276d4878c870083306f",
    walletLayout: "standard-code-ref", thin: true,
  },
  {
    id: "mittens", symbol: "Mittens", name: "Telegram's Cat",
    master: "EQBwy-wJ-wCqh0mfJHoWjmulJ0oIRKEJJt75ULyrJNPcnn5z", decimals: 9,
    pool: "EQACB70wbAjxLIersc1YwNMsoB4Conx2Yb50bC4LXuWqrHt3",
    venue: "dedust",
    jettonVault: "EQBUeOcBJgpm4sbtvaVt6-030UlgloHRuM27Qnbrn6dVpzgg",
    jettonCapUnits: 200000000000000n, jettonCapText: "200,000", capReviewDate: "2026-12-13",
    walletCodeHex: BEB068_WALLET_CODE.hex, walletCodeHash: BEB068_WALLET_CODE.hash,
    masterCodeHash: "9a0f98dd6fbf225eef8165e4e64417ee931f7eea000653439e7b5dcdc0644cd6", codeHashReviewDate: "2026-12-16",
    poolCodeHash: "1275095b6da3911292406f4f4386f9e780099b854c6dee9ee2895ddce70927c1", jettonVaultCodeHash: "a30f0486b813dfe55f549fa986272349a96335e1e44e7276d4878c870083306f",
    walletLayout: "standard-code-ref", thin: true,
  },
  {
    id: "yoda", symbol: "Yoda", name: "Baby Yoda",
    master: "EQC7vuKEYLdC72YhUWt3AUVA-Oi66Q1DxTHXH7r6pXaV50j7", decimals: 9,
    pool: "EQBjBklMBO8hh8cFSeyVNB0GEimYOO9IZ6WDLXjuL45Dsbxu",
    venue: "dedust",
    jettonVault: "EQCTRA6xPsdt447xfLgJEs12SQ7KOlb9oZ4R1pH0R-4qx6SN",
    jettonCapUnits: 45000000000000n, jettonCapText: "45,000", capReviewDate: "2026-12-13",
    walletCodeHex: A760_WALLET_CODE.hex, walletCodeHash: A760_WALLET_CODE.hash,
    masterCodeHash: "0571976c63ec1b7550230a2609dbedb36e1b64ef8d022a16b34ea57063185b2f", codeHashReviewDate: "2026-12-16",
    poolCodeHash: "1275095b6da3911292406f4f4386f9e780099b854c6dee9ee2895ddce70927c1", jettonVaultCodeHash: "a30f0486b813dfe55f549fa986272349a96335e1e44e7276d4878c870083306f",
    walletLayout: "standard-code-ref", thin: true,
  },
  {
    id: "major", symbol: "MAJOR", name: "Major",
    master: "EQCuPm01HldiduQ55xaBF_1kaW_WAUy5DHey8suqzU_MAJOR", decimals: 9,
    pool: "EQCItmol3T2MxI476jbvQa01EDqmBRIZ3xP_FtGdQewuWVUk",
    venue: "stonfi", stonfiRouter: { version: "2.2", major: 2, minor: 2, routerCodeHash: "a7e2f92c4bccbdbaaa0c083aa1da9762b52023134234adeb3b7bc8e72dbd1182", poolCodeHash: "ec614ea4aaea3f7768606f1c1632b3374d3de096a1e7c4ba43c8009c487fee9d" }, router: "EQCDT9dCT52pdfsLNW0e6qP5T3cgq7M4Ug72zkGYgP17tsWD",
    routerPtonWallet: "EQCCgTcJEugMCmQjJDJLTFlu56od9fJDfkTSNv4QEGpHihJx",
    routerJettonWallet: "EQCd3HcOX3HiBEAyn71uylPYoRLX-qRF5AQD6Pk8jIYDcGG8",
    lpFeeBps: 70, protocolFeeBps: 30,
    jettonCapUnits: 1100000000000n, jettonCapText: "1,100", capReviewDate: "2026-12-13",
    walletCodeHex: NOT_DOGS_WALLET_CODE.hex, walletCodeHash: NOT_DOGS_WALLET_CODE.hash,
    masterCodeHash: "f83d05490af7c9cc58019488c7b253c9492d49c25d12d09383e52e81537e343a", codeHashReviewDate: "2026-12-16",
    walletLayout: "status4", thin: true,
  },
  {
    id: "storm", symbol: "STORM", name: "STORM",
    master: "EQBsosmcZrD6FHijA7qWGLw5wo_aH8UN435hi935jJ_STORM", decimals: 9,
    pool: "EQB95X5u5B7pfri4rtiB4yDkiMh2fssW_2iEOEFKfLmAeqVo",
    venue: "stonfi", stonfiRouter: { version: "2.2", major: 2, minor: 2, routerCodeHash: "a7e2f92c4bccbdbaaa0c083aa1da9762b52023134234adeb3b7bc8e72dbd1182", poolCodeHash: "ec614ea4aaea3f7768606f1c1632b3374d3de096a1e7c4ba43c8009c487fee9d" }, router: "EQByADL5Ra2dldrMSBctgfSm2X2W1P61NVW2RYDb8eJNJGx6",
    routerPtonWallet: "EQBzIe_KYGrezmSS3ua9buM0P8vzEnMFDrsv1prFnwP43hFk",
    routerJettonWallet: "EQBhsmeKXUwtseJDgth1QpZiVg0p0ZiOoxFHzN2g-ywlO0u1",
    lpFeeBps: 20, protocolFeeBps: 10,
    jettonCapUnits: 9700000000000n, jettonCapText: "9,700", capReviewDate: "2026-12-13",
    walletCodeHex: NOT_DOGS_WALLET_CODE.hex, walletCodeHash: NOT_DOGS_WALLET_CODE.hash,
    masterCodeHash: "def1128ca896a0fe3aaa0c4900ae2dcf364b39c198574d91607210591ecbb7f3", codeHashReviewDate: "2026-12-16",
    walletLayout: "status4", thin: true,
  },
  {
    id: "px", symbol: "PX", name: "Not Pixel",
    master: "EQB420yQsZobGcy0VYDfSKHpG2QQlw-j1f_tPu1J488I__PX", decimals: 9,
    pool: "EQAOkcLROvIMcaXNnp4mE7x9u1eEOJoTrebPBK-UHPTlZbCe",
    venue: "stonfi", stonfiRouter: { version: "2.2", major: 2, minor: 2, routerCodeHash: "a7e2f92c4bccbdbaaa0c083aa1da9762b52023134234adeb3b7bc8e72dbd1182", poolCodeHash: "ec614ea4aaea3f7768606f1c1632b3374d3de096a1e7c4ba43c8009c487fee9d" }, router: "EQADEFMTMnC-gu5v2U0ZY8AYaGhAOk9TcECg1TOquAW3r-IE",
    routerPtonWallet: "EQACuz151snlY46PKdUOkyiCf0zzcxMsN6XmKQkSKZjkvyFH",
    routerJettonWallet: "EQCD9h3nwvP4vZYL0nx2bhlEnRaxRCjaOwKMiDwymBpZWSKi",
    lpFeeBps: 70, protocolFeeBps: 30,
    jettonCapUnits: 3300000000000n, jettonCapText: "3,300", capReviewDate: "2026-12-13",
    walletCodeHex: NOT_DOGS_WALLET_CODE.hex, walletCodeHash: NOT_DOGS_WALLET_CODE.hash,
    masterCodeHash: "f83d05490af7c9cc58019488c7b253c9492d49c25d12d09383e52e81537e343a", codeHashReviewDate: "2026-12-16",
    walletLayout: "status4", thin: true,
  },
  {
    id: "volya", symbol: "VOLYA", name: "VOLYA",
    master: "EQDz7AtdWnyX2hi9FO3svybgVji2IYp-OQYeVlBPRpA1s2Dz", decimals: 9,
    pool: "EQA6iSEwPMemyd2I3QNnLU2dHUNdW_7Y3wrQ3YKVUEIwscrP",
    venue: "stonfi", stonfiRouter: { version: "2.1-noprovision", major: 2, minor: 1, routerCodeHash: "9d9e2cab335405d29758ba0145e3fc0b80ef24fa4f54f3ee4e88e6e5ba99062a", poolCodeHash: "cf5d0b99fa704e7cf2c9d50a8ff8b8bc7ce0b8a74e414b9c279ac544e7aade05" },
    router: "EQDTb1w1TCohFqnNcyPrrbbBJQdAwwPn8DbCoaSUd0S5T4fB",
    routerPtonWallet: "EQDTN22aBi-Pa_GyDWi8wBuVUxLhOwfAklgN5-bbTk87-uBh",
    routerJettonWallet: "EQC6zKZEwHrI6Jq1gHX9BRlERCxkMZI6DZEJiuKpOW02ifbB",
    lpFeeBps: 20, protocolFeeBps: 10,
    jettonCapUnits: 1200000000000000n, jettonCapText: "1,200,000", capReviewDate: "2026-12-15",
    walletCodeHex: VOLYA_WALLET_CODE.hex, walletCodeHash: VOLYA_WALLET_CODE.hash,
    masterCodeHash: "03ddca0fffb09c2933451cb62dc612f8cfe5ff3e6e3d578ae98be838b4207b31", codeHashReviewDate: "2026-12-16",
    walletLayout: "coins-owner-master-bit0", thin: true,
  },
];

/** VOLYA (2026-12-15): official volya.world contract, exact STON.fi CP pool.
 * SDK swap cells are inherited v2.1 and live buy/sell/referral vectors filled,
 * but router is unpublished 2.1 noprovision, LP/pool creation disabled, and
 * official SDK recommends v2.1 only for withdrawals. Exact code hashes and
 * version are rechecked fresh per quote; custom wallet unaudited; no SolPortal
 * fill yet. Thin meme, not safe or audited. */
export type MarketJetton = TradableJetton;
export type MarketJettonId = MarketJetton["id"];
export const MARKET_JETTONS: readonly MarketJetton[] = TRADABLE_JETTONS;
export function marketJetton(id: unknown): MarketJetton | null {
  return typeof id === "string" ? MARKET_JETTONS.find((e) => e.id === id) ?? null : null;
}

/** The only door: an exact local id, or null. Addresses, symbols and junk are null. */
export function tradableJetton(id: unknown): TradableJetton | null {
  return typeof id === "string" ? TRADABLE_JETTONS.find((e) => e.id === id) ?? null : null;
}
/** Venue doors: DeDust code can never resolve a STON.fi id, or vice versa. */
export function dedustJetton(id: unknown): DedustJetton | null {
  const e = tradableJetton(id);
  return e?.venue === "dedust" ? e : null;
}
export function stonfiJetton(id: unknown): StonfiJetton | null {
  const e = tradableJetton(id);
  return e?.venue === "stonfi" ? e : null;
}

/**
 * PR2 plain jetton send caps (Joe-approved every-ecosystem plan). Every pinned
 * registry jetton is plain-sendable in Telegram with TWO signer-enforced caps,
 * lower wins: a hard per-jetton unit ceiling (this table; USDT keeps its live
 * 50, the others start at their dated Market sell unit caps, re-dated as send
 * caps 2026-12-31) AND a 25 GRAM-equivalent value cap checked against two
 * fresh price sources at sign time (ton-jetton-send.ts). Market trade caps
 * above are separate and unchanged. Unpinned/copycat jettons have no cap row
 * and therefore no send path.
 */
export const JETTON_SEND_VALUE_CAP_GRAM = 25;
export const JETTON_SEND_CAP_REVIEW_DATE = "2026-12-31";
export function jettonSendCapUnits(id: unknown): bigint | null {
  const e = tradableJetton(id);
  if (!e) return null;
  return e.id === "usdt" ? USDT_SEND_CAP_UNITS : e.jettonCapUnits;
}
/** Unit-ceiling check the signer runs on exact units. Throws, never clamps. */
export function assertJettonSendCap(id: unknown, amountUnits: bigint): TradableJetton {
  const e = tradableJetton(id);
  const cap = jettonSendCapUnits(id);
  if (!e || cap === null) throw new Error("This jetton isn't in the pinned send registry, so sending is paused for it. Nothing was sent.");
  if (amountUnits <= 0n) throw new Error("Enter an amount above zero.");
  if (amountUnits > cap) throw new Error(`Beta cap: up to ${e.id === "usdt" ? USDT_SEND_CAP : e.jettonCapText} ${e.symbol} per send.`);
  return e;
}

/**
 * SolPortal's STON.fi referral fee, pinned here and nowhere caller-chosen:
 * 50 bps (0.5%) of the OUTPUT (contract: ceil(base_out*50/10000), min_out
 * checked after it), to this public workchain-0 fee address. It accrues in
 * STON.fi Vault accounting for later withdrawal — never instant, and the UI
 * must not say received. CPI gas (official SDK): buy attaches offer+0.3+0.01
 * to the router pTON wallet; sell attaches 0.3, forwards 0.24.
 */
export const STONFI_FEE_ADDRESS = "UQDB0QRydaKliXRALz8h1kKA3Ghu0RVfp--ExBpPq0HWyM4s";
export const STONFI_REF_FEE_BPS = 50;
export const STONFI_PTON_MASTER = "EQBnGWMCf3-FZZq1W4IWcWiGAc3PHuZ0_H-7sad2oY00o83S";
export const STONFI_NATIVE_SENTINEL = "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c";
export const STONFI_BUY_GAS_NANO = 310_000_000n; // 0.3 forward + 0.01
export const STONFI_JETTON_ATTACH_NANO = 300_000_000n;
export const STONFI_JETTON_FORWARD_NANO = 240_000_000n;

/** #215 spellings, derived from the table so they cannot drift from it. */
export const DEDUST_POOL = TRADABLE_JETTONS[0]!.pool;
export const DEDUST_USDT_VAULT = (TRADABLE_JETTONS[0] as DedustJetton).jettonVault;
export const DEDUST_TRADE_CAP_USDT = 25;
export const DEDUST_TRADE_CAP_USDT_UNITS = TRADABLE_JETTONS[0]!.jettonCapUnits;

/**
 * Beta buy cap, deliberately below the 75 GRAM send cap: a trade is a
 * contract call, not a plain send, and trade + attached gas stays well
 * inside the signer send caps (25.25 GRAM native, 0.3 GRAM jetton attach).
 * Quotes use the same caps, so a quote can never advertise an untradeable size.
 */
export const DEDUST_TRADE_CAP_TON = 25;
export const DEDUST_TRADE_CAP_NANO = 25_000_000_000n;

export const DEDUST_SLIPPAGE_DEFAULT_BPS = 50; // 0.5%
export const DEDUST_SLIPPAGE_MAX_BPS = 100; // 1%

/**
 * Attached gas from DeDust's official swap guide, fixed in the signer:
 * native trade sends amount + 0.25 GRAM to the native vault; jetton trade
 * attaches 0.3 GRAM to the user's own jetton wallet with 0.25 GRAM forwarded.
 * What comes back unused is NOT promised anywhere: the exact refund net is
 * unproven until a fork/tiny mainnet test measures it, and a first buy that
 * must deploy the user's jetton wallet is likewise unproven per asset —
 * insufficient gas reads as reject/unknown, never a clean fill.
 */
export const DEDUST_NATIVE_GAS_NANO = 250_000_000n;
export const DEDUST_JETTON_ATTACH_NANO = 300_000_000n;
export const DEDUST_JETTON_FORWARD_NANO = 250_000_000n;

/** The cap check the signer runs on the exact units it is about to sign. Throws, never clamps. */
export function assertDedustTradeCap(entry: TradableJetton, direction: DedustDirection, amountIn: bigint): void {
  if (amountIn <= 0n) throw new Error("Enter an amount above zero.");
  if (direction === "TON_TO_JETTON" && amountIn > DEDUST_TRADE_CAP_NANO)
    throw new Error(`Beta cap: up to ${DEDUST_TRADE_CAP_TON} GRAM per trade.`);
  if (direction === "JETTON_TO_TON" && amountIn > entry.jettonCapUnits)
    throw new Error(`Beta cap: up to ${entry.jettonCapText} ${entry.symbol} per trade.`);
}

/** Estimated-receive sell cap (audit B-M2): every Market sell, quote AND
 * signer. Not a hard value wall — DEX params carry a minimum, no maximum,
 * so price can rise before settlement; fixed unit caps stay backstop. */
export function marketSellOverCap(direction: DedustDirection, estimatedOut: bigint): boolean {
  return direction === "JETTON_TO_TON" && estimatedOut > DEDUST_TRADE_CAP_NANO;
}
export function assertMarketSellCap(entry: TradableJetton, direction: DedustDirection, estimatedOut: bigint, minimumOut: bigint): void {
  if (marketSellOverCap(direction, estimatedOut) || marketSellOverCap(direction, minimumOut))
    throw new Error(`Beta cap: up to ${DEDUST_TRADE_CAP_TON} GRAM estimated receive per ${entry.symbol} sell. Try a smaller amount. Nothing was sent.`);
}

/**
 * The on-chain minimum-output limit: floor(estimated * (10000-bps)/10000).
 * The signer recomputes this from the estimate and slippage it was given —
 * a caller-supplied minimum is never accepted. Null on any bad input.
 */
export function dedustMinimumOut(estimatedOut: bigint, slippageBps: number): bigint | null {
  if (estimatedOut <= 0n || !Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > DEDUST_SLIPPAGE_MAX_BPS) return null;
  const limit = (estimatedOut * BigInt(10_000 - slippageBps)) / 10_000n;
  return limit > 0n ? limit : null;
}

/* ---------------- GRAM liquid staking (Tonstakers tsTON, Telegram v1) ---------------- */

/**
 * Pins the keystore signer enforces, from mainnet vectors captured 2026-12-13
 * (pool/master raw addresses and deployed code hashes; see gram-staking.ts).
 * Third-party Tonstakers protocol, not SolPortal custody. SolPortal revenue is
 * $0: the pool contract has no partner-code field, and no fee transfer is ever
 * bolted on. Caps live here with the other signer caps so the keystore never
 * imports a lazy panel module.
 */
export const TONSTAKERS_POOL = "EQCkWxfyhAkim3g2DjKQQg8T5P4g-Q1-K_jErGcDJZ4i-vqR";
export const TONSTAKERS_POOL_RAW = "0:a45b17f28409229b78360e3290420f13e4fe20f90d7e2bf8c4ac6703259e22fa";
export const TONSTAKERS_POOL_CODE_HASH = "192535677eed65c20ac387efe4dd7415ad9ebb9349103e87c60e592538c9dcf3";
// Also pinned in ton-usdt-wallet.ts (import-free keystore helper; a core
// import of it cycled the keystore chunk). Tests cross-check the spellings.
export const TSTON_MASTER = "EQC98_qAmNEptUtPc7W6xdHh_ZHrBUFpw5Ft_IzNU20QAJav";
export const TSTON_MASTER_RAW = "0:bdf3fa8098d129b54b4f73b5bac5d1e1fd91eb054169c3916dfc8ccd536d1000";
export const TSTON_MASTER_CODE_HASH = "93b438a335eebb4f152bedc0cf5b0650612b8219b53f23560c47c09f37bccaba";
export const GRAM_STAKE_MIN_NANO = 1_000_000_000n; // 1 GRAM product minimum
export const GRAM_STAKE_CAP_NANO = 25_000_000_000n; // 25 GRAM per stake, as per trade
export const GRAM_STAKE_RESERVE_NANO = 1_000_000_000n; // contract carves exactly 1 GRAM; most returns
export const GRAM_UNSTAKE_ATTACH_NANO = 1_050_000_000n; // 1.05 GRAM, vector-proven
export const GRAM_UNSTAKE_CAP_NANO = 25_000_000_000n; // 25 GRAM of live current-rate value
export const GRAM_UNSTAKE_MIN_UNITS = 10_000_000n; // 0.01 tsTON: zero/dust refused client-side
/**
 * Signer backstop, stated plainly: the 25 GRAM value cap is judged on the
 * pool rate the server read just returned, and the keystore cannot read the
 * chain itself — a lying server faking a low rate could get more than 25
 * GRAM of real value signed, but never more than 25 tsTON units (about 29.7
 * GRAM at the 2026-12-13 rate of 1.189; the GRAM bound drifts as the rate
 * moves). No static units bound is tighter without breaking the legitimate
 * 25 GRAM cap if the rate ever falls, so this residual rate trust remains,
 * bounded to the user's own tsTON, the locally derived tsTON wallet, the
 * fixed 1.05 GRAM attach, and a best-rate burn that pays the user back.
 */
export const GRAM_UNSTAKE_MAX_UNITS = 25_000_000_000n;

export function assertGramStakeCap(amountNano: bigint): void {
  if (amountNano < GRAM_STAKE_MIN_NANO) throw new Error("Stake at least 1 GRAM. Nothing was sent.");
  if (amountNano > GRAM_STAKE_CAP_NANO) throw new Error("Beta cap: up to 25 GRAM per stake. Nothing was sent.");
}

/** Unstake cap on exact units at the live current rate the caller just re-read. Throws, never clamps. */
export function assertGramUnstakeCap(units: bigint, totalBalanceNano: bigint, supplyUnits: bigint): bigint {
  if (units < GRAM_UNSTAKE_MIN_UNITS) throw new Error("Unstake at least 0.01 tsTON. Nothing was sent.");
  if (units > GRAM_UNSTAKE_MAX_UNITS) throw new Error("Beta cap: up to 25 GRAM of value per unstake. Nothing was sent.");
  if (totalBalanceNano <= 0n || supplyUnits <= 0n) throw new Error("Couldn't read the staking rate. Nothing was sent.");
  const value = (units * totalBalanceNano) / supplyUnits; // floor, as the pool aggregates
  if (value <= 0n || value > GRAM_UNSTAKE_CAP_NANO) throw new Error("Beta cap: up to 25 GRAM of value per unstake. Nothing was sent.");
  return value;
}
