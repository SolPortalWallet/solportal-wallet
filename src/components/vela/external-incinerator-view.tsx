// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Standalone Incinerator for outside wallets (/burn). Connect Phantom, Solflare, Backpack or any
 * Wallet Standard wallet, close empty token accounts (and burn picked dust), reclaim the rent.
 * Same transactions and same 2% fee as the Mainnet Incinerator; no SolPortal wallet needed.
 * Nothing is signed until the user approves in their own wallet. Currently in beta.
 */
import { privateImageSrc } from "@/lib/vela/private-image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ExternalLink,
  Flame,
  LogOut,
  RefreshCw,
  Smartphone,
  Wallet as WalletIcon,
  X,
} from "lucide-react";
import { feeWalletAddress } from "@/lib/vela/fee-wallet";
import { formatAmt, formatUsd, shortAddr } from "@/lib/vela/format";
import { incineratorFeeBps } from "@/lib/vela/incinerator";
import { mainnetFeesEnabled } from "@/lib/vela/mainnet-fees";
import { formatSol } from "@/lib/vela/mainnet-core";
import {
  burnSummary,
  classifyAccounts,
  defaultSelected,
  planIncineration,
  TOKEN_2022_PROGRAM,
  type BurnItem,
  type BurnKind,
  type ScannedAccount,
} from "@/lib/vela/mainnet-incinerator";
import type { PreparedIncineration } from "@/lib/vela/mainnet-incinerator-client";
import { isIosBrowser, isMobileBrowser, walletBrowseLinks } from "@/lib/vela/wallet-browse";
import {
  connectWallet,
  disconnectWallet,
  walletSigner,
  watchWallets,
  type ConnectedWallet,
  type DetectedWallet,
} from "@/lib/vela/external-wallets";
import { tokenMetaSettled, useTokenMeta } from "@/lib/vela/use-token-meta";
import { useMarket } from "@/lib/vela/use-market";
import { chunkErrorText, importFresh, runCritical } from "@/lib/vela/chunk-reload";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { GhostButton, PrimaryButton, TokenMark } from "@/components/vela/ui";
import { MainnetBanner } from "@/components/vela/mainnet-ui";
import { MainnetSuccessSheet } from "@/components/vela/mainnet-success";
import { ToolWalletBack } from "@/components/vela/tool-wallet-back";
import { ExternalTermsGate } from "@/components/vela/external-terms-gate";
import { useExternalTerms } from "@/lib/vela/use-external-terms";

const LOGO_SRC = "/icons/icon-512.png";
const GOLD = "#e0b86a";

const GROUPS: Array<{ kind: BurnKind; title: string; hint: string }> = [
  {
    kind: "empty",
    title: "Empty accounts",
    hint: "Selected. Nothing is burned, only rent is reclaimed",
  },
  {
    kind: "dust",
    title: "Small balances under $1",
    hint: "Not selected. Pick any you want to burn",
  },
  { kind: "unpriced", title: "No price found", hint: "Not selected. These may still have value" },
  { kind: "nft", title: "NFTs", hint: "Not selected. Burning removes the NFT" },
];

type Run =
  | { kind: "idle" }
  | { kind: "preparing" }
  | { kind: "confirm"; prepared: PreparedIncineration }
  | {
      kind: "sending";
      prepared: PreparedIncineration;
      progress: Array<{ sig?: string; done?: boolean; error?: string }>;
    }
  | { kind: "done"; prepared: PreparedIncineration; sigs: string[] };

function Logo({ className }: { className?: string }) {
  return (
    <span
      className={`relative block shrink-0 overflow-hidden rounded-full bg-black ring-1 ring-accent/35 ${className ?? ""}`}
    >
      <img
        src={LOGO_SRC}
        alt=""
        width={512}
        height={512}
        className="size-full scale-[1.3] object-cover"
      />
    </span>
  );
}

function BetaPill() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e0b86a]/70 bg-[#e0b86a]/15 px-3 py-1 text-xs font-bold tracking-wide text-[#f3d48f]">
      <span className="size-1.5 rounded-full bg-[#e0b86a]" aria-hidden /> Currently in beta
    </span>
  );
}

export function ExternalIncineratorView() {
  const [wallets, setWallets] = useState<DetectedWallet[] | null>(null);
  const [searching, setSearching] = useState(true);
  const [connected, setConnected] = useState<ConnectedWallet | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const terms = useExternalTerms();

  useEffect(() => {
    const off = watchWallets(setWallets);
    // Wallets inject themselves shortly after load; give them a moment before saying none were found.
    const t = window.setTimeout(() => setSearching(false), 1200);
    return () => {
      off();
      window.clearTimeout(t);
    };
  }, []);

  // Follow account switches inside the wallet (Wallet Standard "change" event).
  useEffect(() => {
    if (!connected) return;
    const events = (
      connected.wallet.features as Record<
        string,
        {
          on?: (
            e: "change",
            fn: (p: { accounts?: readonly { address: string }[] }) => void,
          ) => () => void;
        }
      >
    )["standard:events"];
    return events?.on?.("change", (props) => {
      const next = props.accounts?.[0];
      if (!props.accounts) return;
      if (!next) setConnected(null);
      else if (next.address !== connected.address)
        setConnected({
          ...connected,
          address: next.address,
          account: next as ConnectedWallet["account"],
        });
    });
  }, [connected]);

  // /burn?connect=phantom|solflare (from X-ray): connect that wallet as soon as it shows up, once.
  // Terms first: while the ack is unread or not current this effect does nothing and does
  // not spend the one try, so Agree resumes the same auto-connect exactly once.
  const autoTried = useRef(false);
  useEffect(() => {
    if (terms.acked !== true || autoTried.current || connected || !wallets?.length) return;
    const want = new URLSearchParams(window.location.search).get("connect")?.toLowerCase();
    if (!want) return;
    const match = wallets.find((w) => w.name.toLowerCase().includes(want));
    if (!match) return;
    autoTried.current = true;
    void connect(match);
  }, [wallets, connected, terms.acked]);

  async function connect(w: DetectedWallet) {
    setConnectError(null);
    setConnecting(w.name);
    try {
      setConnected(await connectWallet(w));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setConnectError(
        /reject|denied|declin|cancel/i.test(msg)
          ? `${w.name} connection was declined.`
          : `Couldn't connect ${w.name}: ${msg}`,
      );
    } finally {
      setConnecting(null);
    }
  }

  return (
    <div className="app-frame min-h-dvh overflow-x-hidden text-fg">
      <div className="app-atmosphere" aria-hidden="true">
        <div className="app-atmosphere__orb app-atmosphere__orb--gold" />
        <div className="app-atmosphere__orb app-atmosphere__orb--amber" />
        <div className="app-atmosphere__grain" />
      </div>
      <header className="safe-header sticky top-0 z-30 border-b border-white/[0.06] bg-[#070605]/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-3xl items-center justify-between gap-3 px-5">
          <a
            href="/burn"
            className="flex min-w-0 items-center gap-2.5"
            aria-label="SolPortal Incinerator"
          >
            <Logo className="size-9" />
            <span className="text-[17px] font-bold tracking-tight">SolPortal</span>
            <span className="hidden h-4 w-px bg-white/20 min-[380px]:block" aria-hidden />
            <span className="hidden text-[15px] font-semibold text-fg/90 min-[380px]:block">
              Incinerator
            </span>
          </a>
          <ToolWalletBack />
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-xl px-5 pb-16">
        <section className="pt-8 text-center sm:pt-12">
          <BetaPill />
          <h1 className="mt-4 text-[32px] leading-[1.1] font-bold tracking-[-0.02em] text-balance sm:text-5xl">
            Reclaim your <span className="xray-gold-text">SOL rent</span>
          </h1>
          <p className="mx-auto mt-3 max-w-md text-base font-medium text-pretty text-fg/90">
            Connect Phantom, Solflare or Backpack. We find your empty token accounts, close them,
            and send the rent back to your wallet. No SolPortal wallet needed.
          </p>
        </section>

        {connected ? (
          <ConnectedPanel
            key={connected.address}
            wallet={connected}
            onDisconnect={() => {
              void disconnectWallet(connected);
              setConnected(null);
            }}
          />
        ) : (
          <section
            className="mt-7 rounded-card border border-[#e0b86a]/35 bg-surface/90 p-4 backdrop-blur sm:p-5"
            aria-labelledby="burn-connect"
          >
            <h2 id="burn-connect" className="text-lg font-bold">
              Connect your wallet
            </h2>
            <p className="mt-1 text-sm font-medium text-fg/85">
              SolPortal only sees your public address. Your wallet asks you to approve every
              transaction.
            </p>
            <a href="/xray" className="mt-4 flex min-h-11 w-full flex-col items-center justify-center rounded-control border border-[#e0b86a]/35 px-3 py-2 text-center">
              <span className="font-semibold text-[#e0b86a]">Check rent first, read-only</span>
              <span className="text-xs text-muted">Paste a public address in Wallet X-ray. No wallet connect.</span>
            </a>
            {terms.acked === null ? (
              <p className="mt-4 text-base font-semibold text-fg/90">Looking for wallets…</p>
            ) : terms.acked === false ? (
              <ExternalTermsGate onAccept={terms.accept} />
            ) : wallets && wallets.length ? (
              <ul className="mt-4 space-y-2">
                {wallets.map((w) => (
                  <li key={w.name}>
                    <button
                      type="button"
                      disabled={!!connecting}
                      onClick={() => void connect(w)}
                      className="flex h-14 w-full items-center gap-3 rounded-control border border-white/15 bg-black/40 px-4 text-left text-base font-bold transition hover:border-[#e0b86a] disabled:opacity-50"
                    >
                      {privateImageSrc(w.icon) ? (
                        <img src={privateImageSrc(w.icon)!} referrerPolicy="no-referrer" alt="" className="size-8 rounded-lg" />
                      ) : (
                        <WalletIcon className="size-7 text-[#e0b86a]" aria-hidden />
                      )}
                      <span className="flex-1">{w.name}</span>
                      <span className="text-sm font-semibold text-[#f3d48f]">
                        {connecting === w.name ? "Connecting…" : "Connect"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : searching ? (
              <p className="mt-4 text-base font-semibold text-fg/90">Looking for wallets…</p>
            ) : (
              <NoWalletHelp />
            )}
            {connectError ? (
              <p
                role="alert"
                className="mt-3 rounded-control border border-danger px-3 py-2 text-sm font-semibold text-danger"
              >
                {connectError}
              </p>
            ) : null}
          </section>
        )}

        <section className="mt-8 space-y-2 text-sm font-medium text-fg/85">
          <p>
            <span className="font-bold text-fg">How it works.</span> A new standard token account
            holds about 0.00075 SOL of rent; older or larger accounts can hold more. The scan shows
            each account&apos;s actual SOL, and closing it returns that SOL to you.{" "}
            {mainnetFeesEnabled() && incineratorFeeBps() > 0
              ? `SolPortal keeps ${incineratorFeeBps() / 100}% of the SOL reclaimed, taken in the same transaction.`
              : "No SolPortal fee right now."}
          </p>
          <p>
            <span className="font-bold text-fg">Beta.</span> Solana mainnet, real SOL. Closing
            accounts is final, and burned tokens can't be recovered. Tokens worth $1 or more are
            never listed.
          </p>
        </section>
      </main>
    </div>
  );
}

function NoWalletHelp() {
  const [env, setEnv] = useState<{
    ios: boolean;
    mobile: boolean;
    links: { phantom: string; solflare: string };
  } | null>(null);
  useEffect(() => {
    const ua = navigator.userAgent;
    const touch = navigator.maxTouchPoints ?? 0;
    setEnv({
      ios: isIosBrowser(ua, touch),
      mobile: isMobileBrowser(ua, touch),
      links: walletBrowseLinks(window.location.href, window.location.origin),
    });
  }, []);
  if (!env) return null;
  if (env.mobile) {
    return (
      <div className="mt-4 rounded-control border border-[#e0b86a]/60 bg-[#e0b86a]/10 p-4">
        <p className="flex items-center gap-2 text-base font-bold text-[#f3d48f]">
          <Smartphone className="size-5" aria-hidden /> No wallet found in this browser
        </p>
        <p className="mt-2 text-base font-semibold text-fg">
          {env.ios
            ? "On iPhone, Safari can't talk to wallet apps."
            : "This browser can't talk to wallet apps."}{" "}
          Open this page inside the Phantom or Solflare app's built-in browser, then tap Connect.
        </p>
        <div className="mt-3 grid gap-2">
          <a
            href={env.links.phantom}
            className="flex h-12 items-center justify-center rounded-control bg-accent text-base font-bold text-on-accent"
          >
            Open in Phantom
          </a>
          <a
            href={env.links.solflare}
            className="flex h-12 items-center justify-center rounded-control border border-[#e0b86a]/70 text-base font-bold text-[#f3d48f]"
          >
            Open in Solflare
          </a>
        </div>
        <p className="mt-2 text-sm font-medium text-fg/85">
          Or open the wallet app yourself, tap its browser icon, and go to this page.
        </p>
      </div>
    );
  }
  return (
    <div className="mt-4 rounded-control border border-[#e0b86a]/60 bg-[#e0b86a]/10 p-4">
      <p className="text-base font-bold text-[#f3d48f]">No Solana wallet found</p>
      <p className="mt-2 text-base font-semibold text-fg">
        Install the Phantom, Solflare or Backpack browser extension, then reload this page.
      </p>
    </div>
  );
}

function ConnectedPanel({
  wallet,
  onDisconnect,
}: {
  wallet: ConnectedWallet;
  onDisconnect: () => void;
}) {
  const address = wallet.address;
  const [accounts, setAccounts] = useState<ScannedAccount[] | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [run, setRun] = useState<Run>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const feeBps = mainnetFeesEnabled() ? incineratorFeeBps() : 0;
  const feeWallet = feeWalletAddress();

  const scan = useCallback(async () => {
    setScanError(null);
    setAccounts(null);
    try {
      const m = await loadMainnet();
      setAccounts(await m.getTokenAccounts(address));
      setSelected(null);
    } catch (e) {
      setScanError(await mainnetErrText(e));
    }
  }, [address]);
  useEffect(() => {
    void scan();
  }, [scan]);

  const meta = useTokenMeta((accounts ?? []).filter((a) => a.amountRaw !== "0").map((a) => a.mint));
  const metaReady = (accounts ?? []).every((a) => a.amountRaw === "0" || tokenMetaSettled(a.mint));
  const items = useMemo(() => classifyAccounts(accounts ?? [], meta), [accounts, meta]);
  const picks = useMemo(() => selected ?? defaultSelected(items), [selected, items]);
  const chosen = items.filter((i) => picks.has(i.account));
  const plan = planIncineration(chosen, feeBps);
  const burning = burnSummary(chosen);
  const signer = useMemo(() => walletSigner(wallet), [wallet]);
  const canSign = !!(signer.signTransaction || signer.signAndSend);

  function toggle(account: string) {
    const next = new Set(picks);
    if (next.has(account)) next.delete(account);
    else next.add(account);
    setSelected(next);
  }

  async function review() {
    if (!chosen.length) return;
    setError(null);
    setRun({ kind: "preparing" });
    try {
      const { prepareIncineration } = await importFresh(
        () => import("@/lib/vela/mainnet-incinerator-client"),
      );
      setRun({
        kind: "confirm",
        prepared: await prepareIncineration(address, chosen, feeBps, feeWallet),
      });
    } catch (e) {
      setError(chunkErrorText(e) ?? (e instanceof Error ? e.message : "Couldn't simulate."));
      setRun({ kind: "idle" });
    }
  }

  async function send(prepared: PreparedIncineration) {
    setRun({ kind: "sending", prepared, progress: prepared.batches.map(() => ({})) });
    try {
      const sigs = await runCritical(async () => {
        const { sendIncinerationExternal } = await importFresh(
          () => import("@/lib/vela/external-incinerator-client"),
        );
        return sendIncinerationExternal(address, prepared, feeWallet, signer, (i, state) =>
          setRun((r) =>
            r.kind === "sending"
              ? { ...r, progress: r.progress.map((p, j) => (j === i ? { ...p, ...state } : p)) }
              : r,
          ),
        );
      });
      setRun({ kind: "done", prepared, sigs });
    } catch (e) {
      const friendly = chunkErrorText(e);
      if (friendly) {
        setError(friendly);
        setRun({ kind: "idle" });
      }
    }
  }

  return (
    <section
      className="mt-7 rounded-card border border-[#e0b86a]/35 bg-surface/90 p-4 backdrop-blur sm:p-5"
      aria-label="Incinerator"
    >
      <div className="flex items-center gap-3">
        {privateImageSrc(wallet.icon) ? (
          <img src={privateImageSrc(wallet.icon)!} referrerPolicy="no-referrer" alt="" className="size-9 rounded-lg" />
        ) : (
          <WalletIcon className="size-8 text-[#e0b86a]" aria-hidden />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-base font-bold">{wallet.name} connected</p>
          <p className="font-mono text-sm font-semibold text-fg/90">{shortAddr(address)}</p>
        </div>
        <button
          type="button"
          onClick={onDisconnect}
          disabled={run.kind === "sending"}
          className="flex h-10 items-center gap-1.5 rounded-full border border-white/20 px-3 text-sm font-semibold disabled:opacity-40"
        >
          <LogOut className="size-4" aria-hidden /> Disconnect
        </button>
      </div>
      {!canSign ? (
        <p className="mt-3 text-sm font-semibold text-danger">
          This wallet can't sign Solana transactions here. Try Phantom, Solflare or Backpack.
        </p>
      ) : null}

      <div className="mt-4 border-t border-white/10 pt-4">
        {scanError ? (
          <p className="text-base font-semibold text-danger">
            {scanError}{" "}
            <button
              type="button"
              onClick={() => void scan()}
              className="font-bold text-[#f3d48f] underline"
            >
              Try again
            </button>
          </p>
        ) : null}
        {accounts === null && !scanError ? (
          <p className="text-base font-semibold text-fg/90">Scanning your token accounts…</p>
        ) : null}
        {accounts !== null && !metaReady ? (
          <p className="text-base font-semibold text-fg/90">Pricing tokens…</p>
        ) : null}
        {accounts !== null && metaReady && items.length === 0 ? (
          <p className="text-base font-semibold text-fg">
            Nothing to clean up. No empty accounts or balances under $1.
          </p>
        ) : null}

        {metaReady
          ? GROUPS.map((g) => {
              const rows = items.filter((i) => i.kind === g.kind);
              if (!rows.length) return null;
              return (
                <div key={g.kind} className="mt-4 first:mt-0">
                  <p className="text-sm font-bold text-[#f3d48f]">{g.title}</p>
                  <p className="text-sm font-medium text-fg/80">{g.hint}</p>
                  <ul className="mt-1 divide-y divide-white/10">
                    {rows.map((item) => (
                      <BurnRow
                        key={item.account}
                        item={item}
                        on={picks.has(item.account)}
                        onToggle={() => toggle(item.account)}
                        disabled={run.kind !== "idle"}
                      />
                    ))}
                  </ul>
                </div>
              );
            })
          : null}
      </div>

      {chosen.length ? (
        <dl className="mt-4 space-y-2 rounded-control border border-[#e0b86a]/30 bg-black/40 px-3 py-3 text-base">
          <SumRow k="Accounts to close" v={`${chosen.length}`} />
          <SumRow k="SOL reclaimed" v={`${formatSol(plan.reclaimLamports)} SOL`} />
          {burning.burns ? (
            <SumRow
              k="Tokens burned"
              v={`${burning.burns}${burning.valueUsd > 0 ? ` (≈ ${formatUsd(burning.valueUsd)})` : ""}${burning.unpriced + burning.nfts ? ` · ${burning.unpriced + burning.nfts} unpriced` : ""}`}
            />
          ) : null}
          {feeBps > 0 ? (
            <SumRow
              k={`SolPortal fee (${feeBps / 100}%)`}
              v={`${formatSol(plan.feeLamports)} SOL`}
            />
          ) : (
            <SumRow k="SolPortal fee" v="None" />
          )}
          <SumRow k="You get back" v={`${formatSol(plan.netLamports)} SOL`} gold />
          <p className="text-sm font-medium text-fg/80">
            Before network fees (shown on the next screen).
          </p>
        </dl>
      ) : null}

      {error ? (
        <p className="mt-3 rounded-control border border-danger px-3 py-2 text-sm font-semibold text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-4">
        <PrimaryButton
          disabled={!canSign || !chosen.length || run.kind !== "idle"}
          onClick={() => void review()}
          className="font-bold"
        >
          <Flame className="mr-1.5 size-5" aria-hidden />
          {run.kind === "preparing"
            ? "Checking…"
            : chosen.length
              ? `Review ${chosen.length} account${chosen.length === 1 ? "" : "s"}`
              : "Select accounts"}
        </PrimaryButton>
      </div>

      {run.kind === "confirm" || run.kind === "sending" || run.kind === "done" ? (
        <div className="fixed inset-0 z-50">
          <ReviewSheet
            run={run}
            feeBps={feeBps}
            walletName={wallet.name}
            onClose={() => setRun({ kind: "idle" })}
            onSend={(p) => void send(p)}
            onFinished={() => {
              setRun({ kind: "idle" });
              void scan();
            }}
          />
        </div>
      ) : null}
    </section>
  );
}

function BurnRow({
  item,
  on,
  onToggle,
  disabled,
}: {
  item: BurnItem;
  on: boolean;
  onToggle: () => void;
  disabled: boolean;
}) {
  return (
    <li>
      <button
        type="button"
        role="checkbox"
        aria-checked={on}
        disabled={disabled}
        onClick={onToggle}
        className="flex w-full items-center gap-3 py-2.5 text-left"
      >
        <span
          className={`flex size-6 shrink-0 items-center justify-center rounded border-2 ${on ? "border-[#e0b86a] bg-[#e0b86a] text-[#15130f]" : "border-white/40"}`}
        >
          {on ? <Check className="size-4" strokeWidth={3} /> : null}
        </span>
        <TokenMark small symbol={item.symbol} src={item.icon} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-bold">
            {item.symbol}
            {item.programId === TOKEN_2022_PROGRAM ? (
              <span className="ml-1.5 rounded bg-white/15 px-1 py-0.5 text-[11px] font-semibold">
                Token-2022
              </span>
            ) : null}
          </span>
          <span className="text-sm font-medium text-fg/85">
            {item.kind === "empty"
              ? "Empty account"
              : item.kind === "nft"
                ? "NFT · no floor price"
                : `${formatAmt(item.uiAmount, item.uiAmount >= 1000 ? 0 : 4)} ${item.valueUsd !== null ? `· ${formatUsd(item.valueUsd)}` : "· no price"}`}
          </span>
        </span>
        <span className="text-sm font-semibold tabular-nums">{formatSol(item.lamports)} SOL</span>
      </button>
    </li>
  );
}

function SumRow({ k, v, gold }: { k: string; v: string; gold?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className={`shrink-0 ${gold ? "font-bold text-[#f3d48f]" : "font-semibold text-fg/90"}`}>
        {k}
      </dt>
      <dd className={`text-right font-bold tabular-nums ${gold ? "text-[#f3d48f]" : "text-fg"}`}>
        {v}
      </dd>
    </div>
  );
}

function ReviewSheet({
  run,
  feeBps,
  walletName,
  onClose,
  onSend,
  onFinished,
}: {
  run: Extract<Run, { kind: "confirm" | "sending" | "done" }>;
  feeBps: number;
  walletName: string;
  onClose: () => void;
  onSend: (p: PreparedIncineration) => void;
  onFinished: () => void;
}) {
  const p = run.prepared;
  const fired = useRef(false);
  const market = useMarket();
  const solPrice = market.tokens.SOL?.priceUsd ?? null;
  const all = p.batches.flatMap((b) => b.plan.items);
  const burns = all.filter((i) => i.amountRaw !== "0");
  const nfts = all.filter((i) => i.kind === "nft").length;
  const failedAt = run.kind === "sending" ? run.progress.findIndex((x) => x.error) : -1;
  const netAfterFee = p.reclaimLamports - p.feeLamports;

  if (run.kind === "done") {
    const back = p.simulatedNetLamports;
    return (
      <MainnetSuccessSheet
        amount={`${back < 0 ? "-" : "+"}${formatSol(Math.abs(back))} SOL`}
        usd={solPrice && solPrice > 0 ? `≈ ${formatUsd((Math.abs(back) / 1e9) * solPrice)}` : null}
        subline={`Reclaimed ${formatSol(p.reclaimLamports)} SOL · ${all.length} account${all.length === 1 ? "" : "s"} closed`}
        signatures={run.sigs}
        showChannel
        dragonFire
        onClose={onFinished}
      />
    );
  }
  return (
    <div
      className="absolute inset-0 flex flex-col justify-end bg-black/75"
      role="dialog"
      aria-modal="true"
      aria-label="Review incinerate"
    >
      <div className="mx-auto max-h-[92%] w-full max-w-xl overflow-y-auto rounded-t-[28px] border-t-2 border-[#e0b86a]/50 bg-bg px-5 pt-4 pb-8">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold">Review before you sign</h2>
          {run.kind !== "sending" || failedAt >= 0 ? (
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="grid size-11 place-items-center text-fg"
            >
              <X className="size-6" />
            </button>
          ) : null}
        </div>
        <div className="mt-2">
          <MainnetBanner
            detail={
              burns.length
                ? "Burned tokens can't be recovered"
                : "Closing accounts is final once sent"
            }
          />
        </div>

        <div className="mt-3 rounded-control border border-white/10 bg-surface px-3 py-3">
          <p className="text-sm font-bold text-[#f3d48f]">Accounts to close</p>
          <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto text-base">
            {all.map((i) => (
              <li key={i.account} className="flex justify-between gap-3">
                <span className="truncate font-semibold">{i.symbol}</span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {i.amountRaw === "0"
                    ? "close"
                    : `burn ${formatAmt(i.uiAmount, i.uiAmount >= 1000 ? 0 : 6)} + close`}
                </span>
              </li>
            ))}
          </ul>
        </div>
        {p.excluded.length ? (
          <div className="mt-2 rounded-control border border-amber-400/60 px-3 py-2 text-sm font-semibold text-amber-200">
            Left out (simulation said they can't close):
            {p.excluded.map((x) => (
              <p key={x.item.account}>
                • {x.item.symbol}: {x.reason}
              </p>
            ))}
          </div>
        ) : null}

        <dl className="mt-3 space-y-2.5 rounded-control border border-[#e0b86a]/30 bg-surface px-3 py-3 text-base">
          <SumRow
            k="Accounts closed"
            v={`${all.length}${burns.length ? ` (${burns.length} with a burn)` : ""}`}
          />
          <SumRow k="SOL reclaimed" v={`${formatSol(p.reclaimLamports)} SOL`} />
          {feeBps > 0 ? (
            <SumRow k={`SolPortal fee (${feeBps / 100}%)`} v={`${formatSol(p.feeLamports)} SOL`} />
          ) : (
            <SumRow k="SolPortal fee" v="None" />
          )}
          <SumRow k="Net to you" v={`${formatSol(netAfterFee)} SOL`} gold />
          <SumRow k="Network fees (max)" v={`${formatSol(p.networkFeeLamports)} SOL`} />
          <SumRow
            k="SOL back after all fees"
            v={`${p.simulatedNetLamports < 0 ? "-" : "+"}${formatSol(Math.abs(p.simulatedNetLamports))} SOL`}
          />
          <SumRow k="Transactions to approve" v={String(p.batches.length)} />
          <div className="flex items-start justify-between gap-4">
            <dt className="font-semibold text-fg/90">Simulation</dt>
            <dd className={`font-bold ${p.ok ? "text-emerald-300" : "text-danger"}`}>
              {p.ok ? "Will succeed" : "Would fail"}
            </dd>
          </div>
        </dl>
        {nfts ? (
          <p className="mt-2 text-sm font-bold text-danger">
            Includes {nfts} NFT{nfts === 1 ? "" : "s"}. Burning removes {nfts === 1 ? "it" : "them"}{" "}
            from your wallet permanently.
          </p>
        ) : null}

        {run.kind === "confirm" ? (
          <div className="mt-4">
            <PrimaryButton
              disabled={!p.ok || fired.current}
              className="font-bold"
              onClick={() => {
                fired.current = true;
                onSend(p);
              }}
            >
              <Flame className="mr-1.5 size-5" aria-hidden />
              Approve in {walletName}
            </PrimaryButton>
            <p className="mt-2 text-center text-sm font-medium text-fg/85">
              {walletName} will ask you to approve{" "}
              {p.batches.length === 1
                ? "one transaction"
                : `${p.batches.length} transactions, one at a time`}
              .
            </p>
            <div className="mt-2">
              <GhostButton onClick={onClose} className="h-11 text-base font-semibold">
                Back
              </GhostButton>
            </div>
          </div>
        ) : null}

        {run.kind === "sending" ? (
          <ul className="mt-4 space-y-1.5 text-base">
            {p.batches.map((b, i) => {
              const st = run.progress[i]!;
              const waiting =
                !st.sig && !st.done && !st.error && (i === 0 || run.progress[i - 1]?.done);
              return (
                <li
                  key={i}
                  className="flex items-center justify-between gap-2 rounded-control border border-white/15 px-3 py-2.5"
                >
                  <span className="flex items-center gap-2 font-semibold">
                    {st.done ? (
                      <Check className="size-5 text-[#e0b86a]" />
                    ) : st.error ? (
                      <X className="size-5 text-danger" />
                    ) : (
                      <RefreshCw className="size-5 animate-spin text-[#e0b86a]" />
                    )}
                    Transaction {i + 1} · {b.plan.items.length} account
                    {b.plan.items.length === 1 ? "" : "s"}
                    {waiting ? (
                      <span className="text-sm font-medium text-fg/85">
                        · approve in {walletName}
                      </span>
                    ) : null}
                  </span>
                  {st.sig ? (
                    <a
                      href={`https://solscan.io/tx/${st.sig}`}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1 text-sm font-semibold"
                      style={{ color: GOLD }}
                    >
                      Solscan <ExternalLink className="size-3.5" />
                    </a>
                  ) : null}
                </li>
              );
            })}
            {failedAt >= 0 ? (
              <li className="text-sm font-semibold text-danger">
                {run.progress[failedAt]!.error}. Later transactions were not sent.
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
