// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * More > Claim links (beta): send SOL or USDC as a link, see "My claim links", take back unclaimed.
 * More > Invite friends: the wallet's referral link (InviteCard, also shown on this page). Only with
 * VITE_REFERRAL_LINKS=true; off by default, so no referral UI shows.
 *
 * DEVNET-ONLY FOR NOW. Mainnet is unreachable unless VITE_CLAIM_LINKS_MAINNET=true (off by default);
 * claim-link.ts also refuses mainnet in code. With the flag on, mainnet goes through the mainnet beta
 * path: unlocked SolPortal wallet, 0.5 SOL of value per link, simulation before signing, and the
 * funding guard in claim-link.ts re-checks the exact bytes before the key signs. The link secret stays in this tab's memory and,
 * sealed, in this device's storage. It is never sent to a server.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { TransactionMessage, VersionedTransaction, type Connection, type Keypair } from "@solana/web3.js";
import { Copy, Link2, MessageCircle, Share2, Undo2 } from "lucide-react";
import { PageBar } from "@/components/vela/more-ui";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";
import { MainnetBadge, MainnetUnlock } from "@/components/vela/mainnet-ui";
import { useVela } from "@/lib/vela/store";
import { useMarket } from "@/lib/vela/use-market";
import { useWalletNetwork } from "@/lib/vela/network";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import {
  CLAIM_DEVNET_ONLY_MESSAGE,
  assertClaimNetworkAllowed,
  buildClaimUrl,
  buildFundTx,
  checkClaimAmount,
  checkFundInstructions,
  claimKeypair,
  claimStatus,
  cleanHandle,
  encodeClaimFragment,
  decodeClaimFragment,
  formatRaw,
  fundPlan,
  newClaimSeed,
  parseAmountRaw,
  sendInXDmUrl,
  shareOnXUrl,
  tokenDecimals,
  type ClaimNetwork,
  type ClaimStatus,
  type ClaimToken,
  type FundPlan,
  type Priority,
} from "@/lib/vela/claim-link";
import { prepareSweep, readClaimHoldings } from "@/lib/vela/claim-client";
import { addClaimLink, markTakenBack, readClaimLinks, type ClaimLinkRecord, type StoredClaimSecret } from "@/lib/vela/claim-store";
import { readWalletRef, referralLink, referralShareOnX, walletRefCode } from "@/lib/vela/wallet-ref";
import { pickPriorityMicroLamports } from "@/lib/vela/priority-fee";
import { claimLinksMainnetEnabled, referralLinksEnabled } from "@/lib/vela/claim-flags";

type Mainnet = Awaited<ReturnType<typeof loadMainnet>>;

async function devnetLib() {
  return import("@/lib/vela/devnet");
}

async function connFor(network: ClaimNetwork): Promise<Connection> {
  assertClaimNetworkAllowed(network);
  return network === "mainnet" ? (await loadMainnet()).mainnetConnection() : (await devnetLib()).devnetConnection();
}

function explorer(network: ClaimNetwork, sig: string): string {
  return network === "mainnet" ? `https://solscan.io/tx/${sig}` : `https://solscan.io/tx/${sig}?cluster=devnet`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Opens a stored link's fragment: sealed ones need the SolPortal password unlocked. */
async function openSecret(secret: StoredClaimSecret): Promise<string> {
  if (secret.kind === "plain") return secret.fragment;
  const m = await loadMainnet();
  if (!m.deviceSealReady()) throw new Error("Unlock SolPortal to open this link.");
  return m.openDeviceData(secret.blob);
}

async function sealSecret(network: ClaimNetwork, fragment: string): Promise<StoredClaimSecret> {
  const m = await loadMainnet();
  if (m.deviceSealReady()) return { kind: "sealed", blob: await m.sealDeviceData(fragment) };
  if (network === "mainnet") throw new Error("Unlock SolPortal to continue.");
  return { kind: "plain", fragment };
}

/* ---------------- Invite friends ---------------- */

export function InviteCard({ address }: { address: string | null }) {
  const setToast = useVela((state) => state.setToast);
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (!address) return setCode(null);
    void walletRefCode(address)
      .then((c) => live && setCode(c))
      .catch(() => live && setCode(null));
    return () => {
      live = false;
    };
  }, [address]);
  const link = code ? referralLink(code) : null;
  return (
    <section className="mt-4 rounded-card border border-line/70 bg-surface/90 p-4">
      <h2 className="text-base font-semibold">Invite friends</h2>
      <p className="mt-1 text-sm text-pretty text-muted">
        Share your link. Your code comes from your wallet's public address and is kept on your friend's device. No sign-up, nothing sent to SolPortal.
      </p>
      {link ? (
        <>
          <p className="mt-3 rounded-control border border-line bg-bg px-3 py-2 font-mono text-xs break-all">{link}</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <GhostButton type="button" onClick={() => void copyText(link).then((ok) => setToast(ok ? "Invite link copied" : "Couldn't copy"))}>
              <Copy className="mr-2 size-4" aria-hidden /> Copy
            </GhostButton>
            <GhostButton type="button" onClick={() => window.open(referralShareOnX(link), "_blank", "noopener,noreferrer")}>
              <Share2 className="mr-2 size-4" aria-hidden /> Share on X
            </GhostButton>
          </div>
        </>
      ) : (
        <p className="mt-3 text-sm text-muted">Make or open a wallet to get your invite link.</p>
      )}
    </section>
  );
}

export function InvitePage() {
  const address = useReferralAddress();
  if (!referralLinksEnabled()) {
    return (
      <div className="pb-10">
        <PageBar title="Invite friends" />
        <p className="mx-4 mt-4 rounded-card border border-line/70 bg-surface/90 p-4 text-sm text-muted">Referral links are not available yet.</p>
      </div>
    );
  }
  return (
    <div className="pb-10">
      <PageBar title="Invite friends" />
      <div className="px-4">
        <InviteCard address={address} />
      </div>
    </div>
  );
}

/** The address a wallet's invite link is derived from: the active Mainnet wallet, else the devnet / Playground wallet. */
function useReferralAddress(): string | null {
  const { vault } = useWalletNetwork();
  const playground = useVela((state) => state.wallet?.address ?? null);
  const [devnet, setDevnet] = useState<string | null>(null);
  useEffect(() => {
    void devnetLib().then((d) => setDevnet(d.loadKeypair()?.publicKey.toBase58() ?? null));
  }, []);
  return vault?.address ?? devnet ?? playground;
}

/* ---------------- Claim links ---------------- */

type Review = {
  plan: FundPlan;
  seed: Uint8Array;
  priority: Priority | null;
  feeLamports: number;
  sim: { ok: true } | { ok: false; error: string };
};

type Made = { url: string; handle: string | null; network: ClaimNetwork; signature: string };

export default function ClaimLinksPage() {
  const mainnetOn = claimLinksMainnetEnabled();
  const referralsOn = referralLinksEnabled();
  const setToast = useVela((state) => state.setToast);
  const { vault, keypair, ready } = useWalletNetwork();
  const market = useMarket();
  const solPrice = market.tokens.SOL?.priceUsd ?? null;
  const referralAddress = useReferralAddress();
  const networks: ClaimNetwork[] = mainnetOn ? ["devnet", "mainnet"] : ["devnet"];

  const [network, setNetwork] = useState<ClaimNetwork>("devnet");
  const [token, setToken] = useState<ClaimToken>("SOL");
  const [amount, setAmount] = useState("");
  const [handle, setHandle] = useState("");
  const [note, setNote] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [devnetKp, setDevnetKp] = useState<Keypair | null>(null);
  const [links, setLinks] = useState<ClaimLinkRecord[]>([]);
  const [status, setStatus] = useState<Record<string, ClaimStatus | "error" | "blocked">>({});

  useEffect(() => {
    void devnetLib().then((d) => setDevnetKp(d.loadKeypair()));
    setLinks(readClaimLinks(localStorage));
  }, []);

  const refreshStatus = useCallback(async (list: ClaimLinkRecord[]) => {
    const next: Record<string, ClaimStatus | "error" | "blocked"> = {};
    await Promise.all(
      list.map(async (r) => {
        if (r.network === "mainnet" && !mainnetOn) return void (next[r.id] = "blocked");
        try {
          next[r.id] = claimStatus(await readClaimHoldings(await connFor(r.network), r.network, r.claimAddress));
        } catch {
          next[r.id] = "error";
        }
      }),
    );
    setStatus(next);
  }, [mainnetOn]);
  useEffect(() => {
    if (links.length) void refreshStatus(links);
  }, [links, refreshStatus]);

  const amountRaw = useMemo(() => parseAmountRaw(amount, tokenDecimals(token)), [amount, token]);
  const limit = checkClaimAmount({ network, token, amountRaw, solPriceUsd: solPrice, mainnetEnabled: mainnetOn });
  const sender = network === "mainnet" ? (keypair?.publicKey.toBase58() ?? null) : (devnetKp?.publicKey.toBase58() ?? null);

  function reset() {
    setReview(null);
    setError(null);
  }

  async function startReview() {
    if (!limit.ok || !amountRaw || !sender) return;
    setBusy("review");
    setError(null);
    try {
      assertClaimNetworkAllowed(network, mainnetOn);
      const seed = newClaimSeed();
      const claimAddress = claimKeypair(seed).publicKey.toBase58();
      const plan = fundPlan({ network, token, from: sender, claimAddress, amountRaw });
      const conn = await connFor(network);
      let priority: Priority | null = null;
      if (network === "mainnet") {
        const m = await loadMainnet();
        const units = token === "SOL" ? 5_000 : 60_000;
        priority = { units, microLamports: pickPriorityMicroLamports(await m.recentPriorityFees([sender, claimAddress]), units) };
      }
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const tx = buildFundTx(plan, priority, blockhash, lastValidBlockHeight);
      checkFundInstructions(tx.instructions, plan, solPrice);
      let sim: Review["sim"];
      try {
        const res = await conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false, commitment: "confirmed" });
        sim = res.value.err ? { ok: false, error: `Simulation failed: ${JSON.stringify(res.value.err).slice(0, 140)}` } : { ok: true };
      } catch (e) {
        sim = { ok: false, error: `Couldn't simulate: ${await mainnetErrText(e)}` };
      }
      let feeLamports = 5_000;
      try {
        const fee = await conn.getFeeForMessage(tx.compileMessage(), "confirmed");
        if (typeof fee.value === "number") feeLamports = fee.value;
      } catch {
        /* base fee shown */
      }
      setReview({ plan, seed, priority, feeLamports, sim });
    } catch (e) {
      setError(await mainnetErrText(e));
    } finally {
      setBusy(null);
    }
  }

  async function confirm() {
    if (!review || !review.sim.ok) return;
    setBusy("send");
    setError(null);
    const { plan, seed, priority } = review;
    try {
      assertClaimNetworkAllowed(plan.network, mainnetOn);
      const fragment = encodeClaimFragment({ network: plan.network, seed }, mainnetOn);
      // Claim links carry no referral code unless referral links are on.
      const ref = referralsOn ? (readWalletRef()?.code ?? null) : null;
      // Keep the link (sealed) BEFORE funding, so closing the tab mid-send can't lose the funds.
      const rec: ClaimLinkRecord = {
        v: 1,
        id: plan.claimAddress,
        network: plan.network,
        token: plan.token,
        amount: formatRaw(plan.amountRaw, tokenDecimals(plan.token)),
        handle: cleanHandle(handle),
        note: note.trim().slice(0, 80) || null,
        createdAt: Date.now(),
        claimAddress: plan.claimAddress,
        ref,
        takenBack: false,
        secret: await sealSecret(plan.network, fragment),
      };
      addClaimLink(localStorage, rec);
      setLinks(readClaimLinks(localStorage));

      const conn = await connFor(plan.network);
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const tx = buildFundTx(plan, priority, blockhash, lastValidBlockHeight);
      let signature: string;
      if (plan.network === "mainnet") {
        const m: Mainnet = await loadMainnet();
        const vtx = new VersionedTransaction(tx.compileMessage());
        signature = await m.signAndSendVersioned(vtx, lastValidBlockHeight, (v) => checkFundInstructions(TransactionMessage.decompile(v.message).instructions, plan, solPrice));
      } else {
        const d = await devnetLib();
        const kp = d.loadKeypair();
        if (!kp || kp.publicKey.toBase58() !== plan.from) throw new Error("Devnet wallet changed. Nothing was sent.");
        checkFundInstructions(tx.instructions, plan, solPrice);
        tx.sign(kp);
        signature = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
        await d.confirmDevnet(signature);
      }
      setMade({ url: buildClaimUrl(fragment, ref, undefined, referralsOn), handle: rec.handle, network: plan.network, signature });
      setReview(null);
      setAmount("");
      setHandle("");
      setNote("");
      void refreshStatus(readClaimLinks(localStorage));
    } catch (e) {
      setError(await mainnetErrText(e));
    } finally {
      setBusy(null);
    }
  }

  function claimNetworkAllowedHere(n: ClaimNetwork): boolean {
    return n === "devnet" || mainnetOn;
  }

  async function copyLink(r: ClaimLinkRecord) {
    if (!claimNetworkAllowedHere(r.network)) return setToast(CLAIM_DEVNET_ONLY_MESSAGE);
    try {
      const fragment = await openSecret(r.secret);
      const ok = await copyText(buildClaimUrl(fragment, r.ref, undefined, referralsOn));
      setToast(ok ? "Claim link copied" : "Couldn't copy");
    } catch (e) {
      setToast(e instanceof Error ? e.message : "Couldn't open this link");
    }
  }

  async function takeBack(r: ClaimLinkRecord) {
    if (!claimNetworkAllowedHere(r.network)) return setToast(CLAIM_DEVNET_ONLY_MESSAGE);
    const to = r.network === "mainnet" ? vault?.address : devnetKp?.publicKey.toBase58();
    if (!to) return setToast(r.network === "mainnet" ? "Open your Mainnet wallet to take this back" : "Make a devnet wallet to take this back");
    setBusy(`back:${r.id}`);
    try {
      const fragment = await openSecret(r.secret);
      const secret = decodeClaimFragment(fragment);
      if (!secret) throw new Error("This saved link is damaged.");
      const conn = await connFor(r.network);
      const prepared = await prepareSweep(conn, r.network, secret.seed, to);
      if (!prepared.sim.ok) throw new Error(prepared.sim.error);
      let sig: string;
      if (r.network === "mainnet") sig = await (await loadMainnet()).landSigned(prepared.raw, prepared.lastValidBlockHeight);
      else {
        sig = await conn.sendRawTransaction(prepared.raw, { skipPreflight: false, maxRetries: 3 });
        await (await devnetLib()).confirmDevnet(sig);
      }
      markTakenBack(localStorage, r.id);
      const list = readClaimLinks(localStorage);
      setLinks(list);
      setToast("Taken back to your wallet");
      void sig;
    } catch (e) {
      setToast(await mainnetErrText(e));
    } finally {
      setBusy(null);
    }
  }

  const needsUnlock = mainnetOn && network === "mainnet" && !keypair;
  const decimals = tokenDecimals(token);

  return (
    <div className="pb-10">
      <PageBar title="Claim links" right={<span className="font-mono text-[10px] tracking-widest text-muted uppercase">{mainnetOn ? "Beta" : "Devnet"}</span>} />
      <div className="px-4">
        <p className="mt-4 text-sm text-pretty text-muted">
          {mainnetOn
            ? "Send SOL or USDC to anyone with a link, even if they don't have a wallet yet. They open it, make or pick a wallet, and claim. Anyone who has the link can claim it, so share it with the person you mean. Cash out coming soon."
            : "Send test SOL or USDC to anyone with a link. They open it, make or pick a wallet, and claim. Anyone who has the link can claim it, so share it with the person you mean. Claim links are devnet-only for now: test tokens with no value."}
        </p>

        {mainnetOn ? (
        <div className="mt-4 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Network">
          {networks.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={network === n}
              disabled={n === "mainnet" && !vault}
              onClick={() => {
                setNetwork(n);
                reset();
              }}
              className={`h-11 rounded-control border text-sm font-medium disabled:opacity-40 ${network === n ? "border-accent bg-accent/10 text-fg" : "border-line text-muted"}`}
            >
              {n === "devnet" ? "Devnet (test SOL)" : "Mainnet · beta"}
            </button>
          ))}
        </div>
        ) : null}
        {mainnetOn && network === "mainnet" ? (
          <div className="mt-3">
            <MainnetBadge label="Mainnet · claim links beta" />
            <p className="mt-2 text-xs text-muted">Up to 0.5 SOL of value per link. Every link is simulated before you sign.</p>
          </div>
        ) : null}

        {made ? (
          <section className="mt-4 rounded-card border border-accent/50 bg-surface/90 p-4">
            <h2 className="text-base font-semibold">Your claim link is ready</h2>
            <p className="mt-1 text-sm text-muted">Anyone with this link can claim it. Send it in a private message to {made.handle ?? "the person you mean"}.</p>
            <p className="mt-3 rounded-control border border-line bg-bg px-3 py-2 font-mono text-xs break-all">{made.url}</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <GhostButton type="button" onClick={() => void copyText(made.url).then((ok) => setToast(ok ? "Claim link copied" : "Couldn't copy"))}>
                <Copy className="mr-2 size-4" aria-hidden /> Copy link
              </GhostButton>
              <GhostButton type="button" onClick={() => window.open(shareOnXUrl(made.url, made.handle), "_blank", "noopener,noreferrer")}>
                <Share2 className="mr-2 size-4" aria-hidden /> Share on X
              </GhostButton>
              <GhostButton type="button" className="col-span-2" onClick={() => window.open(sendInXDmUrl(made.url), "_blank", "noopener,noreferrer")}>
                <MessageCircle className="mr-2 size-4" aria-hidden /> Send in X DM
              </GhostButton>
            </div>
            <a href={explorer(made.network, made.signature)} target="_blank" rel="noreferrer" className="mt-3 block text-xs text-accent underline">
              View the funding transaction
            </a>
            <GhostButton type="button" plain className="mt-3" onClick={() => setMade(null)}>
              Make another
            </GhostButton>
          </section>
        ) : needsUnlock ? (
          <div className="mt-4">{ready ? <MainnetUnlock purpose="make a claim link" /> : null}</div>
        ) : network === "devnet" && !devnetKp ? (
          <p className="mt-4 rounded-card border border-line/70 bg-surface/90 p-4 text-sm text-muted">To make a devnet link, make a devnet wallet in More &gt; Devnet, then come back.</p>
        ) : review ? (
          <section className="mt-4 rounded-card border border-line/70 bg-surface/90 p-4">
            <h2 className="text-base font-semibold">Review</h2>
            <dl className="mt-2 space-y-1 text-sm">
              <div className="flex justify-between"><dt className="text-muted">Link holds</dt><dd>{formatRaw(review.plan.amountRaw, decimals)} {review.plan.token}</dd></div>
              <div className="flex justify-between">
                <dt className="text-muted">Plus SOL for the claim's fees{review.plan.token === "USDC" ? " and token accounts" : ""}</dt>
                <dd>{formatRaw(BigInt(review.plan.lamports - (review.plan.token === "SOL" ? Number(review.plan.amountRaw) : 0)), 9)} SOL</dd>
              </div>
              <div className="flex justify-between"><dt className="text-muted">Network fee</dt><dd>{formatRaw(BigInt(review.feeLamports), 9)} SOL</dd></div>
            </dl>
            <p className={`mt-3 text-xs ${review.sim.ok ? "text-muted" : "text-danger"}`}>{review.sim.ok ? "Simulation passed." : review.sim.error}</p>
            <PrimaryButton type="button" className="mt-3" disabled={!review.sim.ok || busy !== null} onClick={() => void confirm()}>
              {busy === "send" ? "Creating…" : "Create link"}
            </PrimaryButton>
            <GhostButton type="button" plain className="mt-2" onClick={reset} disabled={busy !== null}>
              Back
            </GhostButton>
          </section>
        ) : (
          <section className="mt-4 rounded-card border border-line/70 bg-surface/90 p-4">
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Token">
              {(["SOL", "USDC"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={token === t}
                  onClick={() => setToken(t)}
                  className={`h-10 rounded-control border text-sm font-medium ${token === t ? "border-accent bg-accent/10" : "border-line text-muted"}`}
                >
                  {t}
                </button>
              ))}
            </div>
            <label className="mt-3 block text-xs text-muted" htmlFor="claim-amount">Amount ({token})</label>
            <input
              id="claim-amount"
              inputMode="decimal"
              autoComplete="off"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(",", "."))}
              placeholder="0.00"
              className="mt-1 h-12 w-full rounded-control border border-line bg-bg px-3 text-lg tabular-nums"
            />
            <label className="mt-3 block text-xs text-muted" htmlFor="claim-handle">For (optional @handle)</label>
            <input id="claim-handle" autoComplete="off" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="@friend" className="mt-1 h-11 w-full rounded-control border border-line bg-bg px-3" />
            <label className="mt-3 block text-xs text-muted" htmlFor="claim-note">Note to yourself (optional, stays on this device)</label>
            <input id="claim-note" autoComplete="off" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} className="mt-1 h-11 w-full rounded-control border border-line bg-bg px-3" />
            {amount && !limit.ok ? <p className="mt-2 text-xs text-danger">{limit.reason}</p> : null}
            <PrimaryButton type="button" className="mt-4" disabled={!limit.ok || !sender || busy !== null} onClick={() => void startReview()}>
              {busy === "review" ? "Checking…" : "Review"}
            </PrimaryButton>
          </section>
        )}
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}

        <section className="mt-6">
          <h2 className="mb-2 px-1 font-mono text-[11px] tracking-[0.14em] text-muted uppercase">My claim links</h2>
          {links.length === 0 ? (
            <p className="rounded-card border border-line/70 bg-surface/90 p-4 text-sm text-muted">Links you make show up here, on this device.</p>
          ) : (
            <ul className="overflow-hidden rounded-card border border-line/70 bg-surface/90">
              {links.map((r) => {
                const s = status[r.id];
                const label = s === "blocked" ? "Devnet-only for now" : r.takenBack && s === "empty" ? "Taken back" : s === "empty" ? "Claimed" : s === "unclaimed" ? "Unclaimed" : s === "error" ? "Can't check" : "Checking…";
                return (
                  <li key={r.id} className="flex items-center gap-3 border-b border-line/70 px-3.5 py-3 last:border-b-0">
                    <Link2 className="size-5 shrink-0 text-muted" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-medium">
                        {r.amount} {r.token}
                        {r.network === "devnet" ? <span className="ml-2 text-xs text-muted">devnet</span> : <span className="ml-2 text-xs text-[#e0b86a]">mainnet beta</span>}
                      </span>
                      <span className="block truncate text-xs text-muted">
                        {label}
                        {r.handle ? ` · ${r.handle}` : ""}
                        {r.note ? ` · ${r.note}` : ""}
                      </span>
                    </span>
                    {s === "unclaimed" ? (
                      <>
                        <button type="button" aria-label="Copy link" className="grid size-10 place-items-center rounded-full active:bg-surface-2" onClick={() => void copyLink(r)}>
                          <Copy className="size-4" aria-hidden />
                        </button>
                        <button
                          type="button"
                          aria-label="Take back"
                          disabled={busy !== null}
                          className="flex h-9 items-center gap-1 rounded-full border border-line px-3 text-xs disabled:opacity-40"
                          onClick={() => void takeBack(r)}
                        >
                          <Undo2 className="size-3.5" aria-hidden /> {busy === `back:${r.id}` ? "…" : "Take back"}
                        </button>
                      </>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {referralsOn ? <InviteCard address={referralAddress} /> : null}
      </div>
    </div>
  );
}
