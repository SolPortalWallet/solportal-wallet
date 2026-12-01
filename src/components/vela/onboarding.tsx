import { Suspense, useMemo, useState, type ReactNode } from "react";
import { ArrowLeftRight, ChevronRight, Flame, FlaskConical, LineChart, Fingerprint, KeyRound, ShieldAlert, Vault } from "lucide-react";
import { lazyWithReload } from "@/lib/vela/chunk-reload";
import { writePreference } from "@/lib/vela/network";
import { useDeveloperMode } from "@/lib/vela/developer";
import { WORDLIST, generatePhrase, parseSandboxPhrase } from "@/lib/vela/crypto";
import { useVela, type WalletMode } from "@/lib/vela/store";
import { GhostButton, Mark, PrimaryButton, SectionLabel } from "@/components/vela/ui";
import { BackupPrompt } from "@/components/vela/backup";
import { WatchAddressForm } from "@/components/vela/watch-address";
import { MainnetBadge } from "@/components/vela/mainnet-ui";
import { PageBar } from "@/components/vela/more-ui";

// The real Mainnet Wallet set up (warning, create / import, password). Same component More → Mainnet
// uses, so keys and vault logic live in one place; loaded only when the user picks Mainnet.
const MainnetPage = lazyWithReload(() => import("@/components/vela/mainnet-page"));

type Step = "intro" | "mainnet" | "playground" | "safe" | "phrase" | "verify" | "import" | "passkey" | "watch";

export function Onboarding() {
  const createWallet = useVela((state) => state.createWallet);
  const { enabled: developerMode } = useDeveloperMode();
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
      setError("Could not create the sandbox wallet.");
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
          <p className="font-mono text-xs text-muted">Non-custodial · {step === "intro" ? "Solana" : "sandbox"}</p>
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
            {developerMode ? (
              <ChoiceCard
                testId="choose-playground"
                gold
                icon={<FlaskConical className="size-5" aria-hidden />}
                title="Try it free"
                badge={
                  <span className="rounded-full bg-[#e0b86a] px-2 py-0.5 font-mono text-[10px] font-bold tracking-widest text-[#1a1408] uppercase">
                    New here
                  </span>
                }
                detail="Play with practice SOL in the Playground. Nothing real is spent, so you can tap anything."
                onClick={() => setStep("playground")}
              />
            ) : null}
            <ChoiceCard
              testId="choose-mainnet"
              gold={!developerMode}
              icon={<Vault className="size-5" aria-hidden />}
              title="Use real SOL"
              badge={<MainnetBadge label="Mainnet" />}
              detail="Create a new wallet or bring your own recovery phrase. Real sends and swaps are final."
              onClick={() => {
                writePreference("mainnet");
                setStep("mainnet");
              }}
            />
          </div>
          <a href="/xray" className="mt-4 text-center text-sm font-medium text-[#e0b86a]">
            Just curious? X-ray any wallet (beta) →
          </a>
          {developerMode ? (
            <p className="mt-auto pt-8 text-center text-xs text-pretty text-muted">
              You can add the other one later and switch any time.
            </p>
          ) : (
            <p className="mt-auto pt-8 text-center text-xs text-pretty text-muted">
              Self-custody on Solana mainnet. Keys stay on this device.
            </p>
          )}
        </>
      ) : null}

      {step === "playground" ? (
        <>
          <SectionLabel>Playground</SectionLabel>
          <h1 className="mt-2 max-w-xs text-4xl font-semibold tracking-tight text-balance">
            Keys stay on this device.
          </h1>
          <p className="mt-4 max-w-sm text-base leading-relaxed text-pretty text-muted">
            A Solana wallet with Jupiter swaps, liquid staking, and an Explore browser that simulates every signature before you approve it.
          </p>
          <div className="mt-8 rounded-card border border-line bg-surface p-4">
            <div className="flex gap-3">
              <ShieldAlert className="size-5 shrink-0 text-danger" />
              <p className="text-sm leading-relaxed text-pretty text-fg">
                This preview does not broadcast transactions or create a real key. Do not send funds to any address it shows.
              </p>
            </div>
          </div>
          <div className="mt-auto flex flex-col gap-3 pt-8">
            <PrimaryButton onClick={startCreate}>
              <KeyRound className="mr-2 size-4" />
              Create with a seed phrase
            </PrimaryButton>
            <GhostButton onClick={() => setStep("passkey")}>
              <Fingerprint className="mr-2 size-4" />
              Use a passkey wallet
            </GhostButton>
            <button className="h-11 text-sm text-muted" onClick={() => setStep("import")}>
              Import a sandbox phrase
            </button>
            <button className="h-11 text-sm text-muted" onClick={() => setStep("watch")}>
              Watch a public address
            </button>
            <button className="h-11 text-sm text-muted" onClick={() => setStep("intro")}>
              Back to wallet choice
            </button>
          </div>
        </>
      ) : null}

      {step === "safe" ? (
        <BackupPrompt busy={busy} onBackup={() => setStep("phrase")} onSkip={() => void finish("seed", phrase, false)} />
      ) : null}

      {step === "phrase" ? (
        <>
          <SectionLabel>Write it down</SectionLabel>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-balance">12 sandbox words</h1>
          <p className="mt-3 text-sm leading-relaxed text-pretty text-muted">
            Not a valid BIP39 phrase and not a Solana derivation. It only unlocks this demo on this device.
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
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-balance">Sandbox phrase only</h1>
          <p className="mt-3 text-sm leading-relaxed text-pretty text-danger">
            Do not paste a real recovery phrase. Words are stored in this browser so the demo can reopen. They are not encrypted and they do not control funds.
          </p>
          <textarea
            value={importText}
            onChange={(event) => setImportText(event.target.value)}
            placeholder="twelve sandbox words"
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
              Import sandbox wallet
            </PrimaryButton>
            <GhostButton onClick={() => setStep("playground")}>Back</GhostButton>
          </div>
        </>
      ) : null}

      {step === "passkey" ? (
        <>
          <SectionLabel>Embedded wallet</SectionLabel>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-balance">Passkey, no phrase</h1>
          <p className="mt-3 text-sm leading-relaxed text-pretty text-muted">
            Production wraps the key with a WebAuthn PRF secret so a server can store ciphertext and still never see the key. This sandbox only mints a device-bound label.
          </p>
          <ul className="mt-5 space-y-3 text-sm">
            <li className="rounded-control border border-line bg-surface px-3 py-3">Add a second device later by unwrapping with the same passkey.</li>
            <li className="rounded-control border border-line bg-surface px-3 py-3">There is no seed to screenshot, and no seed to phish.</li>
          </ul>
          {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
          <div className="mt-6 flex flex-col gap-3">
            <PrimaryButton disabled={busy} onClick={() => void finish("passkey", null)}>
              Create passkey wallet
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
