// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// spw provenance note: amber juniper willow 12d40757
/**
 * MV3 service worker. Every piece of state lives in chrome.storage (local = encrypted
 * vault + public address + connected sites; session = decrypted key, last activity,
 * pending approvals), so the worker can be killed and woken at any point. All
 * listeners are registered synchronously at top level so Chrome can wake us for them.
 */
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  AUTO_LOCK_MINUTES,
  ERR,
  forcedSendOptions,
  isDappParams,
  type DappParams,
  type DappResultMsg,
  type WalletError,
} from "../shared/protocol.ts";
import {
  decryptVault,
  encryptVault,
  fromB64,
  toB64,
  WrongPasswordError,
  type VaultBlob,
} from "../shared/vault.ts";
import { newPasswordProblem } from "../shared/password-strength.ts";
import { RESET_NOT_CONFIRMED_MESSAGE, resetConfirmed, sanitizeAddress, sanitizeConnected, vaultOverwriteRefusal, vaultSlotState } from "../shared/vault-guard.ts";
import { createPasswordAttemptQueue, parseUnlockGuard, unlockGuardAfterFail, unlockLockRemaining, unlockLockedMessage } from "../shared/password-guard.ts";
import {
  isValidMnemonic,
  keypairFromBase58,
  keypairFromMnemonic,
  keypairFromStored,
  normalizePhrase,
  type StoredSecret,
} from "../shared/keys.ts";
import { computeBudgetOf, decodeTx, summarizeTx, type TxSummary } from "../shared/summary.ts";
import { signMessage, signTx } from "../shared/sign.ts";
import { assertMessageBinding, checkMessageToSign } from "../shared/tx-risk.ts";
import { buildSignInMessage } from "../shared/sign-in.ts";
import { PRICES_ORIGIN, pricesFetcher, valueSummaries } from "../shared/token-value.ts";
import { blocklistDownloader, checkDomainRisk, domainBlockMessage, domainBlocksOnMainnet, localBlocklistRisk, pickBlocklist, type DomainRisk } from "../shared/domain-risk.ts";
import { BLOCKLIST_SNAPSHOT } from "../shared/blocklist-snapshot.ts";
import { isXCoinSender, lookupXCoin } from "../shared/x-coin-lookup.ts";
import { APPROVAL_ALREADY_DECIDED_MESSAGE, APPROVAL_EXPIRED_MESSAGE, APPROVAL_TOO_MANY_MESSAGE, ApprovalClaims, approvalExpired, clearRejections, cooldownMessage, cooldownRemainingMs, pendingAdmission, recordRejection, type RejectionRecord } from "../shared/approval-lifecycle.ts";
import {
  assertSitePriority,
  batchCap,
  betaCheck,
  type BetaCheck,
  checkChain,
  devnetSignOnlyRefusal,
  friendlyRpcError,
  NETWORKS,
  OVER_CAP_MESSAGE,
  OVER_SEND_CAP_MESSAGE,
  parseNetwork,
  sendOverCap,
  type Network,
  TERMS_VERSION,
  mainnetTermsRefusal,
} from "../shared/networks.ts";

// One connection per network. Rate-limit retries are off so a 429 from the public RPC
// surfaces at once as a readable error instead of a long silent backoff.
const connections: Partial<Record<Network, Connection>> = {};
function connectionFor(network: Network): Connection {
  return (connections[network] ??= new Connection(NETWORKS[network].rpc, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
  }));
}

type Pending = {
  id: string;
  requestId: string;
  tabId: number;
  frameId: number;
  origin: string;
  params: DappParams;
  /** Network selected when the request arrived; approving on another network is refused. */
  network: Network;
  /** Audit L2: wallet address shown when the request arrived; approving for another wallet is refused. */
  address?: string;
  /** Cached preview from approval:summary, reused for the mainnet beta checks on approve. */
  summaries?: TxSummary[];
  windowId?: number;
  createdAt: number;
  /** Audit M1: set (once) when a decision starts, before anything is signed. */
  claimed?: boolean;
};

/** Audit M1: one decision per request, ever (see approval-lifecycle.ts). */
const claims = new ApprovalClaims();
const EXPIRED: WalletError = { code: ERR.USER_REJECTED.code, message: APPROVAL_EXPIRED_MESSAGE };

type LocalState = {
  vault?: VaultBlob;
  address?: string;
  connected?: string[];
  network?: Network;
  /** Terms version the user agreed to (true = old risk-only ack, which no longer counts). */
  mainnetAck?: boolean | string;
  mainnetAckAt?: string;
};

// ---------- storage helpers ----------

async function local(): Promise<LocalState> {
  return (await chrome.storage.local.get([
    "vault",
    "address",
    "connected",
    "network",
    "mainnetAck",
    "mainnetAckAt",
  ])) as LocalState;
}

async function currentNetwork(): Promise<Network> {
  const { network } = (await chrome.storage.local.get("network")) as { network?: unknown };
  return parseNetwork(network);
}

async function sessionKeypair(): Promise<Keypair | null> {
  const { sk } = (await chrome.storage.session.get("sk")) as { sk?: string };
  return sk ? Keypair.fromSecretKey(fromB64(sk)) : null;
}

async function touch(): Promise<void> {
  await chrome.storage.session.set({ lastActive: Date.now() });
}

/** Lock epoch: any lock invalidates keypairs captured by in-flight approvals/sends. */
let lockEpoch = 0;
async function assertStillUnlocked(epoch: number, kp: Keypair): Promise<void> {
  const current = await sessionKeypair();
  if (epoch !== lockEpoch || !current || current.publicKey.toBase58() !== kp.publicKey.toBase58())
    throw new Error("Wallet was locked. Nothing was signed.");
}

async function lock(): Promise<void> {
  lockEpoch += 1;
  // Wipe everything in session storage: key, activity stamp and pending approvals.
  const all = await chrome.storage.session.get(null);
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith("pending:")) await reject(value as Pending, ERR.USER_REJECTED);
  }
  await chrome.storage.session.clear();
}

/** Audit M21: 5 wrong passwords in a row pause unlock tries for a minute (persisted counts only). */
const queueUnlockAttempt = createPasswordAttemptQueue();

async function unlock(password: string): Promise<{ address: string }> {
  // Popup and approval windows share this worker: one check at a time, so attempts started
  // together cannot all read the same guard snapshot and slip past five tries.
  return queueUnlockAttempt(() => unlockInner(password));
}

async function unlockInner(password: string): Promise<{ address: string }> {
  const { vault } = await local();
  if (!vault) throw new Error("No wallet yet");
  const { unlockGuard } = (await chrome.storage.local.get("unlockGuard")) as { unlockGuard?: unknown };
  const guard = parseUnlockGuard(unlockGuard);
  const left = unlockLockRemaining(guard, Date.now());
  if (left > 0) throw new Error(unlockLockedMessage(left));
  let secret: StoredSecret;
  try {
    secret = JSON.parse(await decryptVault(vault, password)) as StoredSecret;
  } catch (error) {
    if (error instanceof WrongPasswordError) {
      // Re-read, never the snapshot from before the (slow) decrypt, and the transition is
      // monotonic: a running pause is kept, not erased by this failure.
      const { unlockGuard: current } = (await chrome.storage.local.get("unlockGuard")) as { unlockGuard?: unknown };
      const now = Date.now();
      const next = unlockGuardAfterFail(parseUnlockGuard(current), now);
      await chrome.storage.local.set({ unlockGuard: next });
      const remaining = unlockLockRemaining(next, now);
      if (remaining > 0) throw new Error(unlockLockedMessage(remaining));
    }
    throw error;
  }
  const { unlockGuard: after } = (await chrome.storage.local.get("unlockGuard")) as { unlockGuard?: unknown };
  if (unlockLockRemaining(parseUnlockGuard(after), Date.now()) === 0) await chrome.storage.local.remove("unlockGuard");
  const kp = keypairFromStored(secret);
  await chrome.storage.session.set({ sk: toB64(kp.secretKey), lastActive: Date.now() });
  return { address: kp.publicKey.toBase58() };
}

/**
 * One vault mutation at a time. Encrypting takes long enough (PBKDF2 600k) that two
 * create/import requests started together would both read an empty slot and the later
 * write would silently destroy the first wallet; a reset racing a create is the same
 * shape. The slot is re-read inside the queue, never before it.
 */
const queueVaultMutation = createPasswordAttemptQueue();

async function createVault(secret: StoredSecret, password: string): Promise<{ address: string }> {
  return queueVaultMutation(async () => {
    // Background refusal, not popup hiding: an existing or unreadable vault is never
    // overwritten by ui:create / ui:import (vault-guard.ts). Raw storage, so a damaged
    // blob cannot be typed away as absent.
    const stored = (await chrome.storage.local.get(["vault", "address"])) as { vault?: unknown; address?: unknown };
    const refusal = vaultOverwriteRefusal(stored);
    if (refusal) throw new Error(refusal);
    // New vaults only (audit M4). Unlocking an existing vault accepts its original password.
    const weak = newPasswordProblem(password);
    if (weak) throw new Error(weak);
    const kp = keypairFromStored(secret);
    const vault = await encryptVault(JSON.stringify(secret), password);
    await chrome.storage.session.clear();
    await chrome.storage.local.set({ vault, address: kp.publicKey.toBase58(), connected: [] });
    await chrome.storage.session.set({ sk: toB64(kp.secretKey), lastActive: Date.now() });
    return { address: kp.publicKey.toBase58() };
  });
}

// ---------- auto-lock ----------

chrome.alarms.create("autolock", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== "autolock") return;
  void (async () => {
    const { sk, lastActive } = (await chrome.storage.session.get(["sk", "lastActive"])) as {
      sk?: string;
      lastActive?: number;
    };
    if (sk && Date.now() - (lastActive ?? 0) > AUTO_LOCK_MINUTES * 60_000) await lock();
  })();
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
});
chrome.runtime.onStartup.addListener(() => {
  void chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
});

// ---------- dApp requests ----------

function originOf(sender: chrome.runtime.MessageSender): string | null {
  const raw = sender.origin ?? sender.url;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function deliver(
  p: Pick<Pending, "tabId" | "frameId" | "requestId">,
  msg: Omit<DappResultMsg, "type" | "id">,
) {
  const out: DappResultMsg = { type: "dapp:result", id: p.requestId, ...msg };
  try {
    await chrome.tabs.sendMessage(p.tabId, out, { frameId: p.frameId });
  } catch {
    /* tab gone */
  }
}

/** Audit L1: rejection/expiry cooldowns per origin, session-only (cleared on lock). */
async function rejectionRecords(): Promise<RejectionRecord[]> {
  const { rejectionCooldowns } = (await chrome.storage.session.get("rejectionCooldowns")) as { rejectionCooldowns?: unknown };
  if (!Array.isArray(rejectionCooldowns)) return [];
  return rejectionCooldowns.filter(
    (r): r is RejectionRecord =>
      !!r && typeof r === "object" && typeof (r as RejectionRecord).origin === "string" &&
      typeof (r as RejectionRecord).count === "number" && typeof (r as RejectionRecord).lastAt === "number",
  );
}

async function noteRejection(origin: string): Promise<void> {
  await chrome.storage.session.set({ rejectionCooldowns: recordRejection(await rejectionRecords(), origin) });
}

async function reject(p: Pending, error: WalletError, cooldown = false): Promise<void> {
  if (cooldown) await noteRejection(p.origin);
  await chrome.storage.session.remove(`pending:${p.id}`);
  await deliver(p, { ok: false, error: { ...error } });
}

async function openApproval(p: Pending): Promise<void> {
  await chrome.storage.session.set({ [`pending:${p.id}`]: p });
  const win = await chrome.windows.create({
    url: chrome.runtime.getURL(`approve.html?id=${encodeURIComponent(p.id)}`),
    type: "popup",
    width: 400,
    height: 680,
    focused: true,
  });
  if (win?.id !== undefined) {
    await chrome.storage.session.set({ [`pending:${p.id}`]: { ...p, windowId: win.id } });
  }
}

/** One admission at a time (same queue shape as unlock/vault mutations). */
const queueApprovalAdmission = createPasswordAttemptQueue();
let approvalAdmissionDepth = 0;

async function handleDappRequest(
  requestId: string,
  params: DappParams,
  sender: chrome.runtime.MessageSender,
): Promise<{ done: true; ok: boolean; result?: unknown; error?: WalletError } | { done: false }> {
  const origin = originOf(sender);
  if (!origin || sender.tab?.id === undefined) return { done: true, ok: false, error: ERR.INVALID };
  const state = await local();
  const network = parseNetwork(state.network);
  // The chain must match the selected network: never sign for the other one.
  const chainErr = "chain" in params ? checkChain(params.chain, network) : null;
  if (chainErr) return { done: true, ok: false, error: chainErr };
  const devnetRefusal = devnetSignOnlyRefusal(params.method, network);
  if (devnetRefusal) return { done: true, ok: false, error: { code: ERR.UNAUTHORIZED.code, message: devnetRefusal } };
  const connected = state.connected ?? [];

  if (params.method === "standard:disconnect") {
    await chrome.storage.local.set({ connected: connected.filter((o) => o !== origin) });
    return { done: true, ok: true, result: null };
  }
  if (params.method === "standard:connect") {
    if (state.address && connected.includes(origin)) {
      const refusal = mainnetTermsRefusal(network, state.mainnetAck);
      if (refusal) return { done: true, ok: false, error: { code: ERR.UNAUTHORIZED.code, message: refusal } };
      return { done: true, ok: true, result: { address: state.address } };
    }
    if (params.silent) return { done: true, ok: true, result: { address: null } };
  } else if (params.method === "solana:signIn") {
    // Sign-in doubles as connect: the approval window shows the exact message,
    // and approving connects the site. Spoofed/expired fields are refused here,
    // before any window opens, when the wallet address is known.
    if (state.address) {
      try {
        buildSignInMessage(params.input, { origin, address: state.address, network });
      } catch (err) {
        return { done: true, ok: false, error: { code: ERR.INVALID.code, message: err instanceof Error ? err.message : String(err) } };
      }
    }
  } else if (!connected.includes(origin) || !state.address) {
    return { done: true, ok: false, error: ERR.UNAUTHORIZED };
  }

  // Audit L1: an origin whose last request was rejected/expired waits out its cooldown
  // instead of reopening approval windows in a loop. Silent/already-connected paths above
  // never reach here, so a connected site is not punished for a rejected signature.
  const cooldownLeft = cooldownRemainingMs(await rejectionRecords(), origin);
  if (cooldownLeft > 0)
    return { done: true, ok: false, error: { code: ERR.USER_REJECTED.code, message: cooldownMessage(cooldownLeft) } };

  // Approval-spam admission, serialized: list -> sweep -> admit -> open is one
  // queue slot, so concurrent requests cannot both pass the caps. Refused
  // requests answer at once; the site never hangs.
  if (approvalAdmissionDepth >= 10)
    return { done: true as const, ok: false, error: { code: ERR.USER_REJECTED.code, message: APPROVAL_TOO_MANY_MESSAGE } };
  approvalAdmissionDepth += 1;
  return queueApprovalAdmission(async () => {
    const all = await chrome.storage.session.get(null);
    // Shape-valid pendings only: one malformed entry (shape drift across an
    // extension update) must not throw every admission shut.
    const pendings = Object.entries(all)
      .filter(([key]) => key.startsWith("pending:"))
      .map(([, value]) => value as Pending)
      .filter(
        (q) =>
          q && typeof q.id === "string" && typeof q.origin === "string" && typeof q.tabId === "number" &&
          q.params && typeof q.params.method === "string",
      );
    const fingerprint = (q: DappParams) => JSON.stringify(q);
    const verdict = pendingAdmission(
      pendings.map((q) => ({ id: q.id, origin: q.origin, tabId: q.tabId, fingerprint: fingerprint(q.params), createdAt: q.createdAt, claimed: q.claimed })),
      { origin, tabId: sender.tab!.id!, fingerprint: fingerprint(params) },
    );
    for (const id of verdict.sweepIds) {
      // Re-read before rejecting: a decision claimed in the meantime wins.
      const stale = await getPending(id);
      if (!stale || stale.claimed) continue;
      await reject(stale, EXPIRED, true);
      if (stale.windowId !== undefined) void chrome.windows.remove(stale.windowId).catch(() => {});
    }
    if (!verdict.admit)
      return { done: true as const, ok: false, error: { code: ERR.USER_REJECTED.code, message: APPROVAL_TOO_MANY_MESSAGE } };
    await openApproval({
      id: crypto.randomUUID(),
      requestId,
      tabId: sender.tab!.id!,
      frameId: sender.frameId ?? 0,
      origin,
      params,
      network,
      address: state.address,
      createdAt: Date.now(),
    });
    return { done: false as const };
  }).finally(() => {
    approvalAdmissionDepth -= 1;
  });
}

async function getPending(id: string): Promise<Pending | null> {
  const key = `pending:${id}`;
  const got = (await chrome.storage.session.get(key)) as Record<string, Pending | undefined>;
  return got[key] ?? null;
}

/**
 * Audit M1: a pending request that is past its 60 s lifetime is rejected to the site and dropped.
 * A request already being decided (claimed) is left to that decision.
 */
async function livePending(id: string): Promise<Pending | null> {
  const p = await getPending(id);
  if (p && !p.claimed && approvalExpired(p.createdAt)) {
    await reject(p, EXPIRED, true);
    return null;
  }
  return p;
}

/** Simulates every transaction of a request against the current chain state (no caching). */
async function simulate(p: Pending): Promise<TxSummary[] | null> {
  const { address } = await local();
  if (!address) return null;
  const owner = new PublicKey(address);
  const params = p.params;
  const txs =
    params.method === "solana:signAndSendTransaction"
      ? [params.transaction]
      : params.method === "solana:signTransaction" || params.method === "solana:signAllTransactions"
        ? params.transactions
        : null;
  if (!txs) return null;
  const connection = connectionFor(p.network);
  const signOnly = params.method === "solana:signTransaction" || params.method === "solana:signAllTransactions";
  return Promise.all(txs.map((t) => summarizeTx(connection, fromB64(t), owner, p.network, { exactBlockhash: signOnly })));
}

/** Preview for the approval window. Kept on the request for display only; signing re-simulates. */
async function summarize(p: Pending): Promise<TxSummary[] | null> {
  const summaries = await simulate(p);
  // Merge into the request as it is now (never overwrite a claim made meanwhile).
  const current = await getPending(p.id);
  if (current) await chrome.storage.session.set({ [`pending:${p.id}`]: { ...current, summaries } });
  return summaries;
}

/** Beta checks per transaction: SOL + token value vs the cap, and blocking instruction risks (H1). */
async function betaChecks(p: Pending, summaries: TxSummary[]): Promise<BetaCheck[]> {
  const tokens = p.network === "mainnet" ? await valueSummaries(summaries, pricesFetcher(PRICES_ORIGIN)) : [];
  const signOnly = p.params.method === "solana:signTransaction" || p.params.method === "solana:signAllTransactions";
  return summaries.map((s, i) => betaCheck({ ...s, batchSize: summaries.length, signOnly }, p.network, tokens[i]));
}

const BLOCKLIST_TTL_MS = 6 * 60 * 60_000;
const downloadBlocklist = blocklistDownloader(PRICES_ORIGIN);

/**
 * The public phishing blocklist, kept in extension storage and refreshed at most every 6 hours.
 * The download is the same for every user and carries no site data. It is always combined with the
 * snapshot shipped in the extension, so a server outage never turns the check off (fails closed to
 * the snapshot plus the last stored copy).
 */
async function phishingBlocklist(): Promise<string[]> {
  const { blocklist, blocklistAt } = (await chrome.storage.local.get(["blocklist", "blocklistAt"])) as {
    blocklist?: unknown;
    blocklistAt?: unknown;
  };
  const cached = Array.isArray(blocklist) ? (blocklist as string[]) : null;
  if (cached && typeof blocklistAt === "number" && Date.now() - blocklistAt < BLOCKLIST_TTL_MS)
    return pickBlocklist(null, cached, BLOCKLIST_SNAPSHOT);
  const fresh = await downloadBlocklist().catch(() => null);
  if (fresh && fresh.length) await chrome.storage.local.set({ blocklist: fresh, blocklistAt: Date.now() });
  return pickBlocklist(fresh, cached, BLOCKLIST_SNAPSHOT);
}

/**
 * Phishing / lookalike check for the requesting site (H5): local rules plus the downloaded
 * blocklist, both evaluated here on the device. The site's address is never sent anywhere.
 */
function domainRiskOf(p: Pending): Promise<DomainRisk> {
  return checkDomainRisk(p.origin, localBlocklistRisk(phishingBlocklist));
}

/** Mainnet beta checks, enforced here as well as in the approval window. */
async function enforceMainnetLimits(p: Pending, ackSimFailure: boolean, ackUnknownPrograms = false): Promise<void> {
  if (p.network !== "mainnet") return;
  const m = p.params.method;
  if (
    m !== "solana:signTransaction" &&
    m !== "solana:signAllTransactions" &&
    m !== "solana:signAndSendTransaction"
  )
    return;
  // Audit H1: the site priority-fee cap, read straight from the exact bytes about to be signed
  // (independent of any cached preview).
  const sp = p.params;
  const raw =
    sp.method === "solana:signAndSendTransaction"
      ? [sp.transaction]
      : sp.method === "solana:signTransaction" || sp.method === "solana:signAllTransactions"
        ? sp.transactions
        : [];
  for (const t of raw) assertSitePriority(computeBudgetOf(decodeTx(fromB64(t))), p.network);
  // Audit M1: never reuse the preview the window showed (it may be minutes old); simulate the
  // exact bytes again now, against the current chain state, and check those results.
  let summaries: TxSummary[];
  try {
    summaries = (await simulate(p)) ?? [];
  } catch (err) {
    throw new Error(
      `Could not check the beta limit for this transaction: ${friendlyRpcError(err, p.network)}`,
    );
  }
  if (!summaries.length) throw new Error("Could not check this transaction. Nothing was signed.");
  const checks = await betaChecks(p, summaries);
  const batch = batchCap(checks, p.network);
  if (batch.blocked || batch.overCap) throw new Error(batch.reason ?? OVER_CAP_MESSAGE);
  for (const st of checks) {
    if (st.blocked.length) throw new Error(st.reason ?? "Blocked for your safety.");
    if (st.overCap) throw new Error(st.reason ?? OVER_CAP_MESSAGE);
    if (st.needsSimAck && !ackSimFailure)
      throw new Error("This transaction couldn't be fully checked: tick the confirm box to approve anyway.");
    if (st.needsProgramAck && !ackUnknownPrograms)
      throw new Error("This transaction calls a program SolPortal doesn't know: tick the confirm box to approve anyway.");
  }
}

async function approve(p: Pending, ackSimFailure = false, ackUnknownPrograms = false): Promise<unknown> {
  const epoch = lockEpoch;
  const kp = await sessionKeypair();
  if (!kp) throw new Error("Wallet is locked");
  const now = await currentNetwork();
  if (now !== p.network) {
    throw new Error(
      `SolPortal is now on ${NETWORKS[now].label}, but this request was for ${NETWORKS[p.network].label}. Ask the site to send it again.`,
    );
  }
  // Terms bump: every approve() method (connect, message, sign, sign-all, sign-and-send)
  // refuses in the background, even if the popup was never opened or the wallet is unlocked.
  const termsRefusal = mainnetTermsRefusal(p.network, (await local()).mainnetAck);
  if (termsRefusal) throw new Error(termsRefusal);
  // Audit L2: the approval was shown for one wallet address; never connect or sign for another.
  if (p.address && p.address !== kp.publicKey.toBase58())
    throw new Error("The wallet changed since this request. Nothing was signed.");
  // Audit M1: the site may have been disconnected (or the wallet removed) while the window was open.
  if (p.params.method !== "standard:connect" && p.params.method !== "solana:signIn") {
    const { connected = [], address } = await local();
    if (!address || !connected.includes(p.origin))
      throw new Error(`${p.origin} is no longer connected, so nothing was signed.`);
    if (address !== kp.publicKey.toBase58()) throw new Error("The wallet changed since this request. Nothing was signed.");
  }
  if (p.network === "mainnet") {
    const risk = await domainRiskOf(p);
    // Same decision, same place (before limits and signing); only the wording is shared now,
    // so an http or unchecked site is not called phishing and a connect is not "signed".
    if (domainBlocksOnMainnet(risk))
      throw new Error(domainBlockMessage(risk, p.params.method === "standard:connect" ? "connect" : "sign"));
  }
  const devnetRefusal = devnetSignOnlyRefusal(p.params.method, p.network);
  if (devnetRefusal) throw new Error(devnetRefusal);
  await enforceMainnetLimits(p, ackSimFailure, ackUnknownPrograms);
  await assertStillUnlocked(epoch, kp);
  const connection = connectionFor(p.network);
  const params = p.params;
  switch (params.method) {
    case "standard:connect": {
      const { connected = [], address } = await local();
      if (address && address !== kp.publicKey.toBase58())
        throw new Error("The wallet changed since this request. Nothing was connected.");
      if (!connected.includes(p.origin))
        await chrome.storage.local.set({ connected: [...connected, p.origin] });
      return { address: kp.publicKey.toBase58() };
    }
    case "solana:signIn": {
      // Rebuild at signing time: domain forced to this origin, address bound to
      // this wallet, Chain ID forced to the selected network, expiry rechecked.
      const built = buildSignInMessage(params.input, {
        origin: p.origin,
        address: kp.publicKey.toBase58(),
        network: p.network,
      });
      const message = new TextEncoder().encode(built.text);
      assertMessageBinding(message, { origin: p.origin, address: kp.publicKey.toBase58(), network: p.network });
      const { connected = [], address } = await local();
      if (address && address !== kp.publicKey.toBase58())
        throw new Error("The wallet changed since this request. Nothing was signed.");
      const signature = signMessage(message, kp);
      // Approving a sign-in also connects the site (like standard:connect).
      if (!connected.includes(p.origin))
        await chrome.storage.local.set({ connected: [...connected, p.origin] });
      return { address: kp.publicKey.toBase58(), signedMessage: toB64(message), signature: toB64(signature) };
    }
    case "solana:signMessage": {
      const message = fromB64(params.message);
      // Audit M2: a sign-in (SIWS) message must name this origin, this wallet, this network.
      assertMessageBinding(message, { origin: p.origin, address: kp.publicKey.toBase58(), network: p.network });
      // Refuses transaction-shaped bytes (C1): a signature over a message is a valid tx signature.
      const signature = signMessage(message, kp);
      return { signedMessage: params.message, signature: toB64(signature) };
    }
    case "solana:signTransaction":
    case "solana:signAllTransactions":
      return { signedTransactions: params.transactions.map((t) => toB64(signTx(fromB64(t), kp))) };
    case "solana:signAndSendTransaction": {
      const signed = signTx(fromB64(params.transaction), kp);
      await assertStillUnlocked(epoch, kp);
      const sig = await connection.sendRawTransaction(signed, forcedSendOptions(params.options));
      return { signature: sig };
    }
    default:
      throw new Error("Unsupported method");
  }
}

// ---------- popup / approval page API ----------

type UiMsg =
  | { type: "ui:state" }
  | { type: "ui:create"; phrase: string; password: string }
  | { type: "ui:import"; phrase?: string; privateKey?: string; password: string }
  | { type: "ui:unlock"; password: string }
  | { type: "ui:lock" }
  | { type: "ui:balance" }
  | { type: "ui:setNetwork"; network: Network; acceptMainnetRisk?: boolean }
  | { type: "ui:send"; to: string; sol: number; confirmed?: boolean }
  | { type: "ui:revoke"; origin: string }
  | { type: "ui:reset"; confirmation?: string }
  | { type: "approval:get"; id: string }
  | { type: "approval:summary"; id: string }
  | { type: "approval:decide"; id: string; approve: boolean; ackSimFailure?: boolean; ackUnknownPrograms?: boolean };

/** Exact sign-in text the approval window shows, or the refusal that blocks Approve. */
function signInPreview(
  p: Pending,
  storedAddress: string | undefined,
): { ok: true; text: string; domain: string; chainId: string } | { ok: false; error: string } | null {
  if (p.params.method !== "solana:signIn") return null;
  const address = p.address ?? storedAddress;
  if (!address) return { ok: false, error: "Create or unlock a wallet in SolPortal first. Nothing was signed." };
  try {
    const built = buildSignInMessage(p.params.input, { origin: p.origin, address, network: p.network });
    return { ok: true, text: built.text, domain: built.domain, chainId: built.chainId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function handleUi(msg: UiMsg): Promise<unknown> {
  switch (msg.type) {
    case "ui:state": {
      const s = await local();
      const kp = await sessionKeypair();
      if (kp) await touch();
      return {
        // Unreadable/partial storage counts as a wallet here too, so the popup offers the
        // typed reset instead of an onboarding screen the background would refuse. The slot
        // is read raw; what the popup gets is sanitized, so a corrupt address ({}) or a
        // non-array connected cannot crash the reset dialog it is meant to reach.
        hasVault: vaultSlotState(s) !== "none",
        unlocked: !!kp,
        address: sanitizeAddress(s.address),
        connected: sanitizeConnected(s.connected),
        network: parseNetwork(s.network),
        mainnetAck: s.mainnetAck === TERMS_VERSION,
      };
    }
    case "ui:setNetwork": {
      // Audit L8: local wallet controls need an unlocked session in the background,
      // not only a popup that happens to hide them while locked.
      if (!(await sessionKeypair())) throw new Error("Wallet is locked. Unlock first.");
      const network = parseNetwork(msg.network);
      if (network === "mainnet") {
        const { mainnetAck } = await local();
        const agreed = mainnetAck === TERMS_VERSION;
        if (!agreed && !msg.acceptMainnetRisk)
          throw new Error("Agree to the Terms of Service first");
        if (!agreed) await chrome.storage.local.set({ mainnetAck: TERMS_VERSION, mainnetAckAt: new Date().toISOString() });
      }
      await chrome.storage.local.set({ network });
      return { network };
    }
    case "ui:create":
      if (!isValidMnemonic(msg.phrase)) throw new Error("Invalid recovery phrase");
      return createVault({ kind: "mnemonic", phrase: normalizePhrase(msg.phrase) }, msg.password);
    case "ui:import":
      if (msg.phrase) {
        keypairFromMnemonic(msg.phrase); // validates
        return createVault({ kind: "mnemonic", phrase: normalizePhrase(msg.phrase) }, msg.password);
      }
      if (msg.privateKey) {
        keypairFromBase58(msg.privateKey); // validates
        return createVault({ kind: "secretKey", secretKey: msg.privateKey.trim() }, msg.password);
      }
      throw new Error("Enter a recovery phrase or a private key");
    case "ui:unlock":
      return unlock(msg.password);
    case "ui:lock":
      await lock();
      return { locked: true };
    case "ui:balance": {
      const { address } = await local();
      const network = await currentNetwork();
      if (!address) return { sol: null, network };
      try {
        const lamports = await connectionFor(network).getBalance(
          new PublicKey(address),
          "confirmed",
        );
        return { sol: lamports / LAMPORTS_PER_SOL, network };
      } catch (err) {
        throw new Error(friendlyRpcError(err, network));
      }
    }
    case "ui:send": {
      const epoch = lockEpoch;
      const kp = await sessionKeypair();
      if (!kp) throw new Error("Wallet is locked");
      // Audit L8: Send needs the popup's explicit confirmation step (full recipient,
      // amount and network shown) before anything is signed or broadcast.
      if (msg.confirmed !== true) throw new Error("Confirm the recipient and amount first. Nothing was sent.");
      await touch();
      const network = await currentNetwork();
      const termsRefusal = mainnetTermsRefusal(network, (await local()).mainnetAck);
      if (termsRefusal) throw new Error(termsRefusal);
      const connection = connectionFor(network);
      let to: PublicKey;
      try {
        to = new PublicKey(msg.to.trim());
      } catch {
        throw new Error("Invalid recipient address");
      }
      const lamports = Math.round(msg.sol * LAMPORTS_PER_SOL);
      if (!Number.isFinite(lamports) || lamports <= 0) throw new Error("Enter an amount above 0");
      if (sendOverCap(msg.sol, network)) throw new Error(OVER_SEND_CAP_MESSAGE);
      try {
        const { blockhash, lastValidBlockHeight } =
          await connection.getLatestBlockhash("confirmed");
        const tx = new Transaction({ feePayer: kp.publicKey, blockhash, lastValidBlockHeight }).add(
          SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: to, lamports }),
        );
        await assertStillUnlocked(epoch, kp);
        tx.sign(kp);
        await assertStillUnlocked(epoch, kp);
        const signature = await connection.sendRawTransaction(tx.serialize());
        // Poll instead of a websocket subscription: works the same in a sleeping/waking worker.
        for (let i = 0; i < 30; i++) {
          const { value } = await connection.getSignatureStatuses([signature]);
          const st = value[0];
          if (st?.err) throw new Error(`Transaction failed: ${JSON.stringify(st.err)}`);
          if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized")
            return { signature };
          if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight)
            throw new Error("Transaction expired");
          await new Promise((r) => setTimeout(r, 1000));
        }
        return { signature, unconfirmed: true };
      } catch (err) {
        throw new Error(friendlyRpcError(err, network));
      }
    }
    case "ui:revoke": {
      if (!(await sessionKeypair())) throw new Error("Wallet is locked. Unlock first.");
      const { connected = [] } = await local();
      await chrome.storage.local.set({ connected: connected.filter((o) => o !== msg.origin) });
      return { ok: true };
    }
    case "ui:reset":
      // Password-free (forgot-password recovery), but the exact typed confirmation is
      // checked here too, not only by a disabled popup button. Wrong/missing: no change.
      if (!resetConfirmed(msg.confirmation)) throw new Error(RESET_NOT_CONFIRMED_MESSAGE);
      return queueVaultMutation(async () => {
        await lock();
        await chrome.storage.local.clear();
        return { ok: true };
      });
    case "approval:get": {
      const p = await livePending(msg.id);
      if (!p) return { missing: true };
      const s = await local();
      const { summaries: _cached, ...pending } = p;
      void _cached;
      return {
        pending,
        unlocked: !!(await sessionKeypair()),
        address: s.address ?? null,
        currentNetwork: parseNetwork(s.network),
        mainnetAck: s.mainnetAck === TERMS_VERSION,
        domainRisk: await domainRiskOf(p),
        message:
          p.params.method === "solana:signMessage"
            ? checkMessageToSign(fromB64(p.params.message), { origin: p.origin, address: p.address ?? s.address ?? undefined, network: p.network })
            : null,
        signIn: signInPreview(p, s.address ?? undefined),
      };
    }
    case "approval:summary": {
      const p = await livePending(msg.id);
      if (!p) return { missing: true };
      const summaries = await summarize(p);
      return { summaries, checks: summaries ? await betaChecks(p, summaries) : null };
    }
    case "approval:decide": {
      // Audit M1: claim synchronously (before any await) so two racing decisions can't both sign.
      if (!claims.tryClaim(msg.id)) throw new Error(APPROVAL_ALREADY_DECIDED_MESSAGE);
      const p = await getPending(msg.id);
      if (!p) return { missing: true };
      if (p.claimed) throw new Error(APPROVAL_ALREADY_DECIDED_MESSAGE);
      if (approvalExpired(p.createdAt)) {
        await reject(p, EXPIRED, true);
        if (p.windowId !== undefined) void chrome.windows.remove(p.windowId).catch(() => {});
        if (msg.approve) throw new Error(APPROVAL_EXPIRED_MESSAGE);
        return { ok: true };
      }
      await chrome.storage.session.set({ [`pending:${p.id}`]: { ...p, claimed: true } });
      if (!msg.approve) {
        await reject(p, ERR.USER_REJECTED, true);
      } else {
        await touch();
        try {
          const result = await approve(p, !!msg.ackSimFailure, !!msg.ackUnknownPrograms);
          await chrome.storage.session.set({ rejectionCooldowns: clearRejections(await rejectionRecords(), p.origin) });
          await chrome.storage.session.remove(`pending:${p.id}`);
          await deliver(p, { ok: true, result });
        } catch (err) {
          await chrome.storage.session.remove(`pending:${p.id}`);
          await deliver(p, {
            ok: false,
            error: {
              code: ERR.INTERNAL.code,
              message: err instanceof Error ? err.message : String(err),
            },
          });
          if (p.windowId !== undefined) void chrome.windows.remove(p.windowId).catch(() => {});
          throw err;
        }
      }
      if (p.windowId !== undefined) void chrome.windows.remove(p.windowId).catch(() => {});
      return { ok: true };
    }
  }
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const msg = raw as { type?: string };
  // Extension pages (popup, approval window) have our chrome-extension:// URL; content
  // scripts report the web page's URL. (Approval windows are tabs too, so sender.tab is no signal.)
  const fromExtensionPage = (sender.url ?? "").startsWith(chrome.runtime.getURL(""));

  if (msg?.type === "xcoin:lookup") {
    // X coin hover card: read-only public lookup, only from x.com/twitter.com tabs.
    if (!sender.tab || fromExtensionPage || !isXCoinSender(sender.url)) return false;
    const m = raw as { ticker?: unknown; mint?: unknown };
    lookupXCoin(m).then(sendResponse, () => sendResponse({ state: "unknown", label: "" }));
    return true;
  }

  if (msg?.type === "dapp:request") {
    // Only content scripts (which run in a tab) may send dApp requests.
    if (!sender.tab || fromExtensionPage) return false;
    const m = raw as { id?: unknown; params?: unknown };
    if (typeof m.id !== "string" || !isDappParams(m.params)) {
      sendResponse({ done: true, ok: false, error: ERR.INVALID });
      return false;
    }
    handleDappRequest(m.id, m.params, sender).then(sendResponse, (err) =>
      sendResponse({
        done: true,
        ok: false,
        error: { code: ERR.INTERNAL.code, message: String(err?.message ?? err) },
      }),
    );
    return true;
  }

  if (
    typeof msg?.type === "string" &&
    (msg.type.startsWith("ui:") || msg.type.startsWith("approval:"))
  ) {
    // Wallet management is only reachable from the extension's own pages, never a tab.
    if (!fromExtensionPage) return false;
    handleUi(msg as UiMsg).then(
      (result) => sendResponse({ ok: true, result }),
      (err) =>
        sendResponse({
          ok: false,
          error: err instanceof WrongPasswordError ? "Wrong password" : String(err?.message ?? err),
        }),
    );
    return true;
  }
  return false;
});

// A closed approval window is a rejection, so the dApp never hangs.
chrome.windows.onRemoved.addListener((windowId) => {
  void (async () => {
    const all = await chrome.storage.session.get(null);
    for (const [key, value] of Object.entries(all)) {
      // A request already being decided (claimed) delivers its own result.
      if (key.startsWith("pending:") && (value as Pending).windowId === windowId && !(value as Pending).claimed) {
        await reject(value as Pending, ERR.USER_REJECTED, true);
      }
    }
  })();
});

// The requesting tab went away: drop its approvals and close their windows.
chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    const all = await chrome.storage.session.get(null);
    for (const [key, value] of Object.entries(all)) {
      const p = value as Pending;
      if (key.startsWith("pending:") && p.tabId === tabId) {
        await chrome.storage.session.remove(key);
        if (p.windowId !== undefined) void chrome.windows.remove(p.windowId).catch(() => {});
      }
    }
  })();
});
