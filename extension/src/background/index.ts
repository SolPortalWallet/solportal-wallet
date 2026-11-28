/**
 * MV3 service worker. Every piece of state lives in chrome.storage (local = encrypted
 * vault + public address + connected sites; session = decrypted key, last activity,
 * pending approvals), so the worker can be killed and woken at any point. All
 * listeners are registered synchronously at top level so Chrome can wake us for them.
 */
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  AUTO_LOCK_MINUTES,
  DEVNET_RPC,
  ERR,
  isChainAllowed,
  isDappParams,
  type DappParams,
  type DappResultMsg,
  type WalletError,
} from "../shared/protocol.ts";
import { decryptVault, encryptVault, fromB64, toB64, WrongPasswordError, type VaultBlob } from "../shared/vault.ts";
import {
  isValidMnemonic,
  keypairFromBase58,
  keypairFromMnemonic,
  keypairFromStored,
  normalizePhrase,
  type StoredSecret,
} from "../shared/keys.ts";
import { summarizeTx, type TxSummary } from "../shared/summary.ts";
import { signMessage, signTx } from "../shared/sign.ts";

const connection = new Connection(DEVNET_RPC, "confirmed");

type Pending = {
  id: string;
  requestId: string;
  tabId: number;
  frameId: number;
  origin: string;
  params: DappParams;
  windowId?: number;
  createdAt: number;
};

type LocalState = { vault?: VaultBlob; address?: string; connected?: string[] };

// ---------- storage helpers ----------

async function local(): Promise<LocalState> {
  return (await chrome.storage.local.get(["vault", "address", "connected"])) as LocalState;
}

async function sessionKeypair(): Promise<Keypair | null> {
  const { sk } = (await chrome.storage.session.get("sk")) as { sk?: string };
  return sk ? Keypair.fromSecretKey(fromB64(sk)) : null;
}

async function touch(): Promise<void> {
  await chrome.storage.session.set({ lastActive: Date.now() });
}

async function lock(): Promise<void> {
  // Wipe everything in session storage: key, activity stamp and pending approvals.
  const all = await chrome.storage.session.get(null);
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith("pending:")) await reject(value as Pending, ERR.USER_REJECTED);
  }
  await chrome.storage.session.clear();
}

async function unlock(password: string): Promise<{ address: string }> {
  const { vault } = await local();
  if (!vault) throw new Error("No wallet yet");
  const secret = JSON.parse(await decryptVault(vault, password)) as StoredSecret;
  const kp = keypairFromStored(secret);
  await chrome.storage.session.set({ sk: toB64(kp.secretKey), lastActive: Date.now() });
  return { address: kp.publicKey.toBase58() };
}

async function createVault(secret: StoredSecret, password: string): Promise<{ address: string }> {
  if (password.length < 8) throw new Error("Use a password of at least 8 characters");
  const kp = keypairFromStored(secret);
  const vault = await encryptVault(JSON.stringify(secret), password);
  await chrome.storage.session.clear();
  await chrome.storage.local.set({ vault, address: kp.publicKey.toBase58(), connected: [] });
  await chrome.storage.session.set({ sk: toB64(kp.secretKey), lastActive: Date.now() });
  return { address: kp.publicKey.toBase58() };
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

async function deliver(p: Pick<Pending, "tabId" | "frameId" | "requestId">, msg: Omit<DappResultMsg, "type" | "id">) {
  const out: DappResultMsg = { type: "dapp:result", id: p.requestId, ...msg };
  try {
    await chrome.tabs.sendMessage(p.tabId, out, { frameId: p.frameId });
  } catch {
    /* tab gone */
  }
}

async function reject(p: Pending, error: WalletError): Promise<void> {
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

async function handleDappRequest(
  requestId: string,
  params: DappParams,
  sender: chrome.runtime.MessageSender,
): Promise<{ done: true; ok: boolean; result?: unknown; error?: WalletError } | { done: false }> {
  const origin = originOf(sender);
  if (!origin || sender.tab?.id === undefined) return { done: true, ok: false, error: ERR.INVALID };
  if ("chain" in params && !isChainAllowed(params.chain)) return { done: true, ok: false, error: ERR.UNSUPPORTED_CHAIN };
  const state = await local();
  const connected = state.connected ?? [];

  if (params.method === "standard:disconnect") {
    await chrome.storage.local.set({ connected: connected.filter((o) => o !== origin) });
    return { done: true, ok: true, result: null };
  }
  if (params.method === "standard:connect") {
    if (state.address && connected.includes(origin)) return { done: true, ok: true, result: { address: state.address } };
    if (params.silent) return { done: true, ok: true, result: { address: null } };
  } else if (!connected.includes(origin) || !state.address) {
    return { done: true, ok: false, error: ERR.UNAUTHORIZED };
  }

  await openApproval({
    id: crypto.randomUUID(),
    requestId,
    tabId: sender.tab.id,
    frameId: sender.frameId ?? 0,
    origin,
    params,
    createdAt: Date.now(),
  });
  return { done: false };
}

async function getPending(id: string): Promise<Pending | null> {
  const key = `pending:${id}`;
  const got = (await chrome.storage.session.get(key)) as Record<string, Pending | undefined>;
  return got[key] ?? null;
}

async function summarize(p: Pending): Promise<TxSummary[] | null> {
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
  return Promise.all(txs.map((t) => summarizeTx(connection, fromB64(t), owner)));
}

async function approve(p: Pending): Promise<unknown> {
  const kp = await sessionKeypair();
  if (!kp) throw new Error("Wallet is locked");
  const params = p.params;
  switch (params.method) {
    case "standard:connect": {
      const { connected = [] } = await local();
      if (!connected.includes(p.origin)) await chrome.storage.local.set({ connected: [...connected, p.origin] });
      return { address: kp.publicKey.toBase58() };
    }
    case "solana:signMessage": {
      const message = fromB64(params.message);
      const signature = signMessage(message, kp);
      return { signedMessage: params.message, signature: toB64(signature) };
    }
    case "solana:signTransaction":
    case "solana:signAllTransactions":
      return { signedTransactions: params.transactions.map((t) => toB64(signTx(fromB64(t), kp))) };
    case "solana:signAndSendTransaction": {
      const signed = signTx(fromB64(params.transaction), kp);
      const sig = await connection.sendRawTransaction(signed, {
        skipPreflight: params.options?.skipPreflight,
        maxRetries: params.options?.maxRetries,
        preflightCommitment: (params.options?.preflightCommitment as "confirmed" | undefined) ?? "confirmed",
        minContextSlot: params.options?.minContextSlot,
      });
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
  | { type: "ui:send"; to: string; sol: number }
  | { type: "ui:revoke"; origin: string }
  | { type: "ui:reset" }
  | { type: "approval:get"; id: string }
  | { type: "approval:summary"; id: string }
  | { type: "approval:decide"; id: string; approve: boolean };

async function handleUi(msg: UiMsg): Promise<unknown> {
  switch (msg.type) {
    case "ui:state": {
      const s = await local();
      const kp = await sessionKeypair();
      if (kp) await touch();
      return { hasVault: !!s.vault, unlocked: !!kp, address: s.address ?? null, connected: s.connected ?? [] };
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
      if (!address) return { sol: null };
      const lamports = await connection.getBalance(new PublicKey(address), "confirmed");
      return { sol: lamports / LAMPORTS_PER_SOL };
    }
    case "ui:send": {
      const kp = await sessionKeypair();
      if (!kp) throw new Error("Wallet is locked");
      await touch();
      const to = new PublicKey(msg.to.trim());
      const lamports = Math.round(msg.sol * LAMPORTS_PER_SOL);
      if (!Number.isFinite(lamports) || lamports <= 0) throw new Error("Enter an amount above 0");
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      const tx = new Transaction({ feePayer: kp.publicKey, blockhash, lastValidBlockHeight }).add(
        SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: to, lamports }),
      );
      tx.sign(kp);
      const signature = await connection.sendRawTransaction(tx.serialize());
      // Poll instead of a websocket subscription: works the same in a sleeping/waking worker.
      for (let i = 0; i < 30; i++) {
        const { value } = await connection.getSignatureStatuses([signature]);
        const st = value[0];
        if (st?.err) throw new Error(`Transaction failed: ${JSON.stringify(st.err)}`);
        if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return { signature };
        if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) throw new Error("Transaction expired");
        await new Promise((r) => setTimeout(r, 1000));
      }
      return { signature, unconfirmed: true };
    }
    case "ui:revoke": {
      const { connected = [] } = await local();
      await chrome.storage.local.set({ connected: connected.filter((o) => o !== msg.origin) });
      return { ok: true };
    }
    case "ui:reset":
      await lock();
      await chrome.storage.local.clear();
      return { ok: true };
    case "approval:get": {
      const p = await getPending(msg.id);
      if (!p) return { missing: true };
      const s = await local();
      return { pending: p, unlocked: !!(await sessionKeypair()), address: s.address ?? null };
    }
    case "approval:summary": {
      const p = await getPending(msg.id);
      if (!p) return { missing: true };
      return { summaries: await summarize(p) };
    }
    case "approval:decide": {
      const p = await getPending(msg.id);
      if (!p) return { missing: true };
      if (!msg.approve) {
        await reject(p, ERR.USER_REJECTED);
      } else {
        await touch();
        try {
          const result = await approve(p);
          await chrome.storage.session.remove(`pending:${p.id}`);
          await deliver(p, { ok: true, result });
        } catch (err) {
          await chrome.storage.session.remove(`pending:${p.id}`);
          await deliver(p, {
            ok: false,
            error: { code: ERR.INTERNAL.code, message: err instanceof Error ? err.message : String(err) },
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

  if (msg?.type === "dapp:request") {
    // Only content scripts (which run in a tab) may send dApp requests.
    if (!sender.tab || fromExtensionPage) return false;
    const m = raw as { id?: unknown; params?: unknown };
    if (typeof m.id !== "string" || !isDappParams(m.params)) {
      sendResponse({ done: true, ok: false, error: ERR.INVALID });
      return false;
    }
    handleDappRequest(m.id, m.params, sender).then(sendResponse, (err) =>
      sendResponse({ done: true, ok: false, error: { code: ERR.INTERNAL.code, message: String(err?.message ?? err) } }),
    );
    return true;
  }

  if (typeof msg?.type === "string" && (msg.type.startsWith("ui:") || msg.type.startsWith("approval:"))) {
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
      if (key.startsWith("pending:") && (value as Pending).windowId === windowId) {
        await reject(value as Pending, ERR.USER_REJECTED);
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
