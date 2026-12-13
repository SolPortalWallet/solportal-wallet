// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { Suspense, useMemo, useState, type ReactNode } from "react";
import { ArrowLeftRight, ChevronRight, Eye, Flame, FlaskConical, LineChart, ShieldAlert, Vault } from "lucide-react";
import { lazyWithReload } from "@/lib/vela/chunk-reload";
import { writePreference } from "@/lib/vela/network";
import { WORDLIST, generatePhrase, parseSandboxPhrase } from "@/lib/vela/crypto";
import { useVela, type WalletMode } from "@/lib/vela/store";
import { GhostButton, Mark, PrimaryButton, SectionLabel } from "@/components/vela/ui";
import { BackupPrompt } from "@/components/vela/backup";
import { WatchAddressForm } from "@/components/vela/watch-address";
import { PageBar } from "@/components/vela/more-ui";

// The real Mainnet Wallet set up (warning, create / import, password). Same component More → Mainnet
// uses, so keys and vault logic live in one place; loaded only when the user picks Mainnet.
const MainnetPage = lazyWithReload(() => import("@/components/vela/mainnet-page"));

type Step = "intro" | "mainnet" | "playground" | "safe" | "phrase" | "verify" | "import" | "watch";

export function Onboarding() {
  const createWallet = useVela((state) => state.createWallet);
  const [step, setStep] = useState<Step>("intro");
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
    <div className="flex h-full flex-col overflow-y-auto px-5 pt-8 pb-8">
      <div className="mb-8 flex items-center gap-3">
        <Mark className="size-11" />
        <div>
          <p className="text-sm font-semibold tracking-widest">SOLPORTAL</p>
          <p className="font-mono text-xs text-muted">Non-custodial · {step === "intro" ? "Solana" : "demo"}</p>
        </div>
      </div>

      {step === "intro" ? (
        <>
          <p className="text-sm font-medium text-[#e0b86a]">Welcome 👋</p>
          <h1 className="mt-2 max-w-xs text-4xl font-semibold tracking-tight text-balance">
            Your friendly Solana wallet.
          </h1>
          <p className="mt-4 max-w-sm text-base leading-relaxed text-pretty text-muted">
            Swap coins, follow the market, and turn dead tokens back into SOL. No sign-up, no email, and your keys never leave this phone.
          </p>
          <ul className="mt-5 flex flex-wrap gap-2" aria-label="What you can do">
            {[
              { icon: <ArrowLeftRight className="size-3.5" aria-hidden />, label: "Swap on Jupiter" },
              { icon: <LineChart className="size-3.5" aria-hidden />, label: "Live market" },
              { icon: <Flame className="size-3.5" aria-hidden />, label: "Burn junk for SOL" },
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
          <p className="mt-8 text-sm font-semibold">How do you want to start?</p>
          <div className="mt-3 flex flex-col gap-3">
            <ChoiceCard
              testId="choose-mainnet"
              gold
              icon={<Vault className="size-5" aria-hidden />}
              title="Create my wallet"
              badge={
                <span className="rounded-full bg-[#e0b86a] px-2 py-0.5 font-mono text-[10px] font-bold tracking-widest text-[#1a1408] uppercase">
                  Recommended
                </span>
              }
              detail="A real Solana wallet in under a minute. Create a new one or bring your own recovery phrase."
              onClick={() => {
                writePreference("mainnet");
                setStep("mainnet");
              }}
            />
            <ChoiceCard
              testId="choose-playground"
              icon={<FlaskConical className="size-5" aria-hidden />}
              title="Practice mode"
              badge={null}
              detail="Look around with pretend SOL. Nothing real is sent."
              onClick={() => setStep("playground")}
            />
          </div>
          <a href="/xray" className="mt-4 text-center text-sm font-medium text-[#e0b86a]">
            Just curious? X-ray any wallet (beta) →
          </a>
          <p className="mt-auto pt-8 text-center text-xs text-pretty text-muted">
            You can add the other one later and switch any time.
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
              { icon: <ArrowLeftRight className="size-3.5" aria-hidden />, label: "Practice swaps" },
              { icon: <LineChart className="size-3.5" aria-hidden />, label: "Real market prices" },
              { icon: <Flame className="size-3.5" aria-hidden />, label: "Try the Incinerator" },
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
              detail="Make a practice wallet with test balances in a few seconds."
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
    <div className="flex h-full flex-col overflow-y-auto px-5 pt-8 pb-8">
      <div className="mb-8 flex items-center gap-3">
        <Mark className="size-11" />
        <div>
          <p className="text-sm font-semibold tracking-widest">SOLPORTAL</p>
          <p className="font-mono text-xs text-muted">Non-custodial · TON</p>
        </div>
      </div>

      <p className="text-sm font-medium text-[#e0b86a]">Welcome 👋</p>
      <h1 className="mt-2 max-w-xs text-4xl font-semibold tracking-tight text-balance">Your TON wallet in Telegram.</h1>
      <p className="mt-4 max-w-sm text-base leading-relaxed text-pretty text-muted">
        A non-custodial TON wallet: send and receive GRAM and USDT, and see your balance and activity. No sign-up, no email, and your keys stay on this phone.
      </p>
      <div className="mt-6 flex gap-3 rounded-card border border-line bg-surface p-4">
        <ShieldAlert className="size-5 shrink-0 text-[#e0b86a]" aria-hidden />
        <p className="text-sm leading-relaxed text-pretty text-fg">
          SolPortal is in beta and not independently audited yet, so start small. GRAM sends are capped at 75 GRAM and USDT sends at 50 USDT during beta.
        </p>
      </div>
      <div className="mt-6 flex flex-col gap-3">
        <ChoiceCard
          testId="choose-telegram-wallet"
          gold
          icon={<Vault className="size-5" aria-hidden />}
          title="Create or import my wallet"
          badge={null}
          detail="Make a new wallet in under a minute, or bring your own recovery phrase."
          onClick={() => {
            writePreference("mainnet");
            setStarted(true);
          }}
        />
      </div>
      <p className="mt-auto pt-8 text-center text-xs text-pretty text-muted">
        The same recovery phrase also opens your Solana wallet, under Assets.
      </p>
    </div>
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
