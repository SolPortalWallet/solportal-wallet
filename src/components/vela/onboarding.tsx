// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowLeftRight, ChevronRight, Eye, Flame, FlaskConical, LineChart, ScanSearch, Send, ShieldAlert, Vault } from "lucide-react";
import { lazyWithReload } from "@/lib/vela/chunk-reload";
import { writePreference } from "@/lib/vela/network";
import { WORDLIST, generatePhrase, parseSandboxPhrase } from "@/lib/vela/crypto";
import { useVela, type WalletMode } from "@/lib/vela/store";
import { engravedGoldButton, engravedGoldCard, engravedGhostButton, engravedKicker, GhostButton, Mark, PrimaryButton, SectionLabel } from "@/components/vela/ui";
import { BackupPrompt } from "@/components/vela/backup";
import { WatchAddressForm } from "@/components/vela/watch-address";
import { PageBar } from "@/components/vela/more-ui";

// The real Mainnet Wallet set up (warning, create / import, password). Same component More → Mainnet
// uses, so keys and vault logic live in one place; loaded only when the user picks Mainnet.
const MainnetPage = lazyWithReload(() => import("@/components/vela/mainnet-page"));

type Step = "intro" | "mainnet" | "playground" | "safe" | "phrase" | "verify" | "import" | "watch";

export function Onboarding({ demo = false }: { demo?: boolean }) {
  const createWallet = useVela((state) => state.createWallet);
  const [step, setStep] = useState<Step>("intro");
  // Demo link (/?demo=1): a stranger lands straight on the Practice step.
  // Only from intro, so a tap already made is never overridden; "Back to
  // wallet choice" still returns to the real-wallet choice.
  useEffect(() => {
    if (demo && step === "intro") setStep("playground");
  }, [demo, step]);
  const [phrase, setPhrase] = useState<string[]>(() => generatePhrase());
  const [checks, setChecks] = useState<number[]>([]);
  const [round, setRound] = useState(0);
  const [importText, setImportText] = useState("");
  const [ack, setAck] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Bumped after a wrong pick so that round gets fresh decoys in a new order.
  const [attempt, setAttempt] = useState(0);
  const [wrong, setWrong] = useState<string | null>(null);

  const quiz = useMemo(() => {
    return checks.map((index) => {
      const answer = phrase[index] ?? "keel";
      const pool = WORDLIST.filter((word) => word !== answer && !phrase.includes(word));
      const decoys = shuffle(pool).slice(0, 3);
      return { index, answer, options: shuffle([answer, ...decoys]) };
    });
    // attempt is a deliberate dependency: a wrong pick reshuffles the options.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checks, phrase, attempt]);

  async function finish(mode: WalletMode, words: string[] | null, backedUp?: boolean) {
    setBusy(true);
    setError("");
    try {
      await createWallet(mode, words, undefined, backedUp);
    } catch {
      setError("Could not create the practice wallet.");
      setBusy(false);
    }
  }

  function startCreate() {
    const next = generatePhrase();
    const positions = [2, 6, 10];
    setPhrase(next);
    setChecks(positions);
    setRound(0);
    setAck(false);
    setStep("safe");
  }

  function pick(option: string) {
    const current = quiz[round];
    if (!current) return;
    if (wrong) return;
    if (option !== current.answer) {
      setError(`Word ${current.index + 1} does not match. Try again, or go back to check your phrase.`);
      setWrong(option);
      window.setTimeout(() => {
        setWrong(null);
        setAttempt((value) => value + 1);
      }, 700);
      return;
    }
    setError("");
    if (round + 1 >= quiz.length) {
      void finish("seed", phrase);
      return;
    }
    setRound(round + 1);
  }

  function submitImport() {
    const result = parseSandboxPhrase(importText, ack);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    void finish("imported", result.words);
  }

  if (step === "mainnet") {
    // Once the wallet is saved, the app gate sees the vault and opens the tabs on Mainnet.
    return (
      <Suspense fallback={<PageBar title="Mainnet Wallet" onBack={() => setStep("intro")} />}>
        <MainnetPage onExit={() => setStep("intro")} />
      </Suspense>
    );
  }

  return (
    <div className={`flex h-full flex-col overflow-y-auto px-5 pb-6 ${step === "intro" ? "pt-4" : "pt-8"}`}>
      {step === "intro" ? null : (
        <div className="mb-8 flex items-center gap-3">
          <Mark className="size-11" />
          <div>
            <p className="text-sm font-semibold tracking-widest">SOLPORTAL</p>
            <p className="font-mono text-xs text-muted">Non-custodial · demo</p>
          </div>
        </div>
      )}

      {step === "intro" ? (
        <>
          <PortalHero
            chain="Solana"
            kicker="The wallet with the tools built in"
            title="Open the portal."
            body="Swap, check a coin before you touch it, and turn dead tokens back into SOL. No sign-up. Your keys stay on this device."
            features={[
              { icon: <ScanSearch className="size-4" aria-hidden />, label: "Wallet X-ray" },
              { icon: <ShieldAlert className="size-4" aria-hidden />, label: "Token Check" },
              { icon: <Flame className="size-4" aria-hidden />, label: "Incinerator" },
            ]}
          />
          <button
            type="button"
            data-testid="choose-mainnet"
            className={`mt-4 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl px-5 text-base ${engravedGoldButton}`}
            onClick={() => {
              writePreference("mainnet");
              setStep("mainnet");
            }}
          >
            <Vault className="size-5" aria-hidden /> Create my wallet <ChevronRight className="size-5" aria-hidden />
          </button>
          <p className="mt-2 text-center text-xs text-muted">New wallet or your own recovery phrase · under a minute</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              data-testid="choose-playground"
              className={`flex min-h-12 items-center justify-center gap-2 rounded-2xl px-3 text-sm ${engravedGhostButton}`}
              onClick={() => setStep("playground")}
            >
              <FlaskConical className="size-4" aria-hidden /> Practice first
            </button>
            <a href="/xray" className={`flex min-h-12 items-center justify-center gap-2 rounded-2xl px-3 text-center text-sm ${engravedGhostButton}`}>
              <ScanSearch className="size-4" aria-hidden /> X-ray a wallet
            </a>
          </div>
          <p className="mt-auto pt-4 text-center text-[11px] leading-relaxed text-pretty text-muted">
            Open beta · not independently audited · start small
          </p>
        </>
      ) : null}

      {step === "playground" ? (
        <>
          <span
            data-testid="demo-badge"
            className="inline-flex w-fit items-center gap-1.5 rounded-full border border-[#5fd4c4]/60 bg-[#5fd4c4]/10 px-2.5 py-1 font-mono text-[10px] font-semibold tracking-widest text-[#5fd4c4] uppercase"
          >
            <span className="size-1.5 rounded-full bg-[#5fd4c4]" aria-hidden /> Demo · practice funds
          </span>
          <h1 className="mt-3 max-w-xs text-4xl font-semibold tracking-tight text-balance">Try SolPortal with practice funds.</h1>
          <p className="mt-4 max-w-sm text-base leading-relaxed text-pretty text-muted">
            The same Home, Market, Swap and Explore tabs as the real wallet, loaded with pretend balances. Nothing is broadcast and no real key is made.
          </p>
          <ul className="mt-5 flex flex-wrap gap-2" aria-label="What you can practice">
            {[
              { icon: <Send className="size-3.5" aria-hidden />, label: "Claim Links" },
              { icon: <ShieldAlert className="size-3.5" aria-hidden />, label: "Token Check + charts" },
              { icon: <Flame className="size-3.5" aria-hidden />, label: "Incinerator" },
              { icon: <ArrowLeftRight className="size-3.5" aria-hidden />, label: "Swap quote" },
            ].map((item) => (
              <li
                key={item.label}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#e0b86a]/30 bg-[#e0b86a]/8 px-3 py-1 text-xs font-medium text-fg"
              >
                <span className="text-[#e0b86a]">{item.icon}</span>
                {item.label}
              </li>
            ))}
          </ul>
          <div className="mt-6 flex gap-3 rounded-card border border-line bg-surface p-4">
            <ShieldAlert className="size-5 shrink-0 text-[#e0b86a]" aria-hidden />
            <p className="text-sm leading-relaxed text-pretty text-fg">
              Practice funds have no value. Never send real SOL to a demo address.
            </p>
          </div>
          <div className="mt-6 flex flex-col gap-3">
            <ChoiceCard
              testId="demo-start"
              gold
              icon={<FlaskConical className="size-5" aria-hidden />}
              title="Start the demo"
              badge={null}
              detail="Make a practice wallet with practice balances in a few seconds. No phrase shown unless you choose backup."
              onClick={startCreate}
            />
            <ChoiceCard
              testId="demo-watch"
              icon={<Eye className="size-5" aria-hidden />}
              title="Watch a public address"
              badge={null}
              detail="See any Solana wallet's holdings. No keys, nothing signed."
              onClick={() => setStep("watch")}
            />
          </div>
          <button className="mt-4 h-11 text-sm text-muted" onClick={() => setStep("import")}>
            Import practice words
          </button>
          <button className="h-11 text-sm text-muted" onClick={() => setStep("intro")}>
            Back to wallet choice
          </button>
        </>
      ) : null}

      {step === "safe" ? (
        <BackupPrompt busy={busy} onBackup={() => setStep("phrase")} onSkip={() => void finish("seed", phrase, false)} />
      ) : null}

      {step === "phrase" ? (
        <>
          <SectionLabel>Write it down</SectionLabel>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-balance">12 practice words</h1>
          <p className="mt-3 text-sm leading-relaxed text-pretty text-muted">
            Not a real recovery phrase. These words open this demo on this device and hold no funds.
          </p>
          <ol className="mt-5 grid grid-cols-2 gap-2">
            {phrase.map((word, index) => (
              <li key={`${word}-${index}`} className="flex items-baseline gap-2 rounded-control border border-line bg-surface px-3 py-2">
                <span className="font-mono text-xs text-muted">{index + 1}</span>
                <span className="font-medium">{word}</span>
              </li>
            ))}
          </ol>
          <div className="mt-6 flex flex-col gap-3">
            <PrimaryButton
              onClick={() => {
                setRound(0);
                setError("");
                setStep("verify");
              }}
            >
              I wrote it down
            </PrimaryButton>
            <GhostButton onClick={() => setStep("playground")}>Back</GhostButton>
          </div>
        </>
      ) : null}

      {step === "verify" && quiz[round] ? (
        <>
          <SectionLabel>Confirm</SectionLabel>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-balance">
            Select word {quiz[round].index + 1}
          </h1>
          <p className="mt-3 text-sm text-muted">
            Check {round + 1} of {quiz.length}
          </p>
          <div className="mt-5 grid grid-cols-2 gap-2">
            {quiz[round].options.map((option) => (
              <button
                key={`${attempt}-${option}`}
                className={`h-12 rounded-control border font-medium transition-colors ${
                  wrong === option ? "animate-pulse border-danger bg-danger/15 text-danger" : "border-line bg-surface"
                }`}
                onClick={() => pick(option)}
                disabled={busy || Boolean(wrong)}
              >
                {option}
              </button>
            ))}
          </div>
          {error ? <p className="mt-4 text-sm text-danger">{error}</p> : null}
          <button
            type="button"
            className="mt-4 text-sm text-accent"
            onClick={() => {
              setError("");
              setRound(0);
              setAttempt((value) => value + 1);
              setStep("phrase");
            }}
          >
            Show my phrase again
          </button>
        </>
      ) : null}

      {step === "import" ? (
        <>
          <SectionLabel>Import</SectionLabel>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-balance">Import practice words</h1>
          <p className="mt-3 text-sm leading-relaxed text-pretty text-danger">
            Do not paste a real recovery phrase. Words are stored in this browser so the demo can reopen. They are not encrypted and they do not control funds.
          </p>
          <textarea
            value={importText}
            onChange={(event) => setImportText(event.target.value)}
            placeholder="twelve practice words"
            className="mt-4 h-28 w-full resize-none rounded-card border border-line bg-bg px-3 py-3 text-sm text-fg outline-none"
          />
          <label className="mt-4 flex items-start gap-3 text-sm leading-relaxed">
            <input
              type="checkbox"
              checked={ack}
              onChange={(event) => setAck(event.target.checked)}
              className="mt-1 size-4 accent-accent"
            />
            I am not entering a real seed phrase.
          </label>
          {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
          <div className="mt-6 flex flex-col gap-3">
            <PrimaryButton disabled={busy} onClick={submitImport}>
              Import practice wallet
            </PrimaryButton>
            <GhostButton onClick={() => setStep("playground")}>Back</GhostButton>
          </div>
        </>
      ) : null}

      {step === "watch" ? (
        <>
          <SectionLabel>Read only</SectionLabel>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-balance">Watch a public address</h1>
          <p className="mt-3 text-sm leading-relaxed text-pretty text-muted">
            See live holdings, logos, and NFT images for any Solana address. No keys are created or used, and nothing is signed or broadcast.
          </p>
          <WatchAddressForm />
          <div className="mt-6">
            <GhostButton onClick={() => setStep("playground")}>Back</GhostButton>
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * Set up inside Telegram: TON-first, and only a real wallet. No Practice mode, no Watch, no X-ray
 * link, because the Mini App opens the app for a Mainnet Wallet alone (see appGate). Creating or
 * importing is the same lazy MainnetPage the web uses, in its TON-first wording, so keys and vault
 * logic still live in one place; once the wallet is saved the gate sees the vault and opens Home.
 */
export function TelegramOnboarding() {
  const [started, setStarted] = useState(false);

  if (started) {
    return (
      <Suspense fallback={<PageBar title="Set up your TON wallet" onBack={() => setStarted(false)} />}>
        <MainnetPage tonFirst onExit={() => setStarted(false)} />
      </Suspense>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto px-5 pt-4 pb-6">
      <PortalHero
        chain="GRAM · TON"
        kicker="Your wallet, already in Telegram"
        title="Open the portal."
        body="Send GRAM and USDT, watch the live Market, and check a jetton before you touch it. No sign-up. Your keys stay on this phone."
        features={[
          { icon: <LineChart className="size-4" aria-hidden />, label: "Live Market" },
          { icon: <ShieldAlert className="size-4" aria-hidden />, label: "Jetton Check" },
          { icon: <ArrowLeftRight className="size-4" aria-hidden />, label: "GRAM + USDT" },
        ]}
      />
      <button
        type="button"
        data-testid="choose-telegram-wallet"
        className={`mt-4 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl px-5 text-base ${engravedGoldButton}`}
        onClick={() => {
          writePreference("mainnet");
          setStarted(true);
        }}
      >
        <Vault className="size-5" aria-hidden /> Create or import my wallet <ChevronRight className="size-5" aria-hidden />
      </button>
      <p className="mt-2 text-center text-xs text-muted">New wallet or your own recovery phrase · under a minute</p>
      <div className="mt-4 flex gap-2.5 rounded-2xl border border-[#e0b86a]/25 bg-black/45 p-3.5">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-[#e0b86a]" aria-hidden />
        <p className="text-xs leading-relaxed text-pretty text-muted">
          Open beta and not independently audited yet, so start small. Beta caps: 75 GRAM and 50 USDT per send.
        </p>
      </div>
      <p className="mt-auto pt-4 text-center text-[11px] leading-relaxed text-pretty text-muted">
        Solana is here too, under Assets. GRAM leads in Telegram.
      </p>
    </div>
  );
}

/**
 * The new-person front door, shared by web and Telegram. This component is
 * presentation only: appGate decides who ever sees onboarding, so returning
 * wallets, unlock, TON Connect and tool deep links never pass through it.
 * Bundled original portal art, still logo, no prices or product statistics.
 */
function PortalHero({
  chain,
  kicker,
  title,
  body,
  features,
}: {
  chain: string;
  kicker: string;
  title: string;
  body: string;
  features: Array<{ icon: ReactNode; label: string }>;
}) {
  return (
    <section className={`first-screen-portal relative shrink-0 ${engravedGoldCard}`}>
      <div className="relative h-[clamp(13rem,32dvh,18rem)] overflow-hidden">
        <img
          src="/skins/portal-dragon.webp"
          alt=""
          aria-hidden
          draggable={false}
          className="first-screen-portal__art absolute inset-0 size-full object-cover object-[82%_48%]"
        />
        <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(5,5,6,.88)_0%,rgba(5,5,6,.55)_48%,transparent_78%),linear-gradient(180deg,rgba(5,5,6,.25),transparent_42%,#100e0a_100%)]" aria-hidden />
        <div className="first-screen-portal__sheen" aria-hidden />
        <div className="absolute inset-x-4 top-4 flex items-center gap-2.5">
          <Mark className="size-10 ring-1 ring-[#e0b86a]/70" />
          <div className="leading-tight">
            <p className="text-sm font-black tracking-[0.18em] text-[#f7ecd2] [text-shadow:0_1px_8px_#000]">SOLPORTAL</p>
            <p className="font-mono text-[10px] tracking-widest text-[#e0b86a] uppercase [text-shadow:0_1px_8px_#000]">Non-custodial · {chain}</p>
          </div>
        </div>
        <p className={`absolute bottom-3 left-4 ${engravedKicker} [text-shadow:0_1px_8px_#000]`}>{kicker}</p>
      </div>
      <div className="relative px-4 pt-1 pb-4">
        <h1 className="text-[40px] leading-[0.98] font-black tracking-tight text-balance text-[#f7ecd2]">{title}</h1>
        <p className="mt-2.5 text-[15px] leading-relaxed text-pretty text-[#cbc1ad]">{body}</p>
        <ul className="mt-4 grid grid-cols-3 gap-2" aria-label="Built in">
          {features.map((item) => (
            <li
              key={item.label}
              className="flex min-h-16 flex-col items-center justify-center gap-1.5 rounded-2xl border border-[#e0b86a]/25 bg-black/45 px-1.5 py-2 text-center shadow-[inset_0_1px_0_rgba(240,205,132,.14),inset_0_-8px_16px_rgba(0,0,0,.4)]"
            >
              <span className="text-[#e0b86a]">{item.icon}</span>
              <span className="text-[11px] leading-tight font-bold text-[#f3e3bd]">{item.label}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function ChoiceCard({
  icon,
  title,
  badge,
  detail,
  gold,
  testId,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  badge: ReactNode;
  detail: string;
  gold?: boolean;
  testId: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={`flex w-full items-center gap-3 rounded-card border p-4 text-left transition-transform active:scale-[0.99] ${
        gold ? "border-[#e0b86a]/50 bg-[#e0b86a]/8" : "border-line bg-surface"
      }`}
    >
      <span
        className={`grid size-11 shrink-0 place-items-center rounded-full border ${
          gold ? "border-[#e0b86a]/60 bg-[#15130f] text-[#e0b86a]" : "border-line bg-surface-2 text-accent"
        }`}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-lg font-semibold">{title}</span>
          {badge}
        </span>
        <span className="mt-1 block text-sm leading-snug text-pretty text-muted">{detail}</span>
      </span>
      <ChevronRight className={`size-5 shrink-0 ${gold ? "text-[#e0b86a]" : "text-muted"}`} aria-hidden />
    </button>
  );
}

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
