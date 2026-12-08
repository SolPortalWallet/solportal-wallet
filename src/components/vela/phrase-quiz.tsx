// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useState } from "react";
import { quizPickCorrect, quizWrongMessage, type QuizQuestion } from "@/lib/vela/mainnet-core";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";

/** Asks for 3 random word positions. A wrong pick locks the check; Back shows the phrase and the next try uses new positions. */
export function PhraseQuiz({ quiz, onBack, onPassed, backLabel = "Back to phrase" }: { quiz: QuizQuestion[]; onBack: () => void; onPassed: () => void; backLabel?: string }) {
  const [picks, setPicks] = useState<Record<number, string>>({});
  const wrong = quiz.find((q) => picks[q.position] !== undefined && !quizPickCorrect(q, picks[q.position]));
  const allRight = quiz.every((q) => picks[q.position] !== undefined && quizPickCorrect(q, picks[q.position]));

  return (
    <>
      <h2 className="mt-3 text-2xl font-semibold">Check your recovery phrase</h2>
      <p className="mt-2 text-sm text-pretty text-muted">Tap the right word for each position, using what you wrote down.</p>
      <div className="mt-4 space-y-4">
        {quiz.map((q) => {
          const pick = picks[q.position];
          const done = pick !== undefined;
          return (
            <section key={q.position} data-quiz-position={q.position} className="rounded-card border border-[#e0b86a]/30 bg-surface p-3">
              <p className="font-mono text-xs tracking-[0.18em] text-[#e0b86a] uppercase">Word #{q.position}</p>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {q.options.map((opt) => {
                  const picked = pick === opt;
                  const right = picked && quizPickCorrect(q, opt);
                  return (
                    <button
                      key={opt}
                      type="button"
                      disabled={done || !!wrong}
                      onClick={() => setPicks((p) => ({ ...p, [q.position]: opt }))}
                      aria-pressed={picked}
                      className={`h-11 rounded-control border px-1 font-mono text-sm ${
                        right ? "border-emerald-400 bg-emerald-400/10 text-emerald-300" : picked ? "border-danger bg-danger/10 text-danger" : "border-line bg-bg text-fg"
                      } ${!picked && (done || wrong) ? "opacity-40" : ""}`}
                    >
                      {opt}
                    </button>
                  );
                })}
              </div>
              {done && !quizPickCorrect(q, pick) ? <p className="mt-2 text-sm text-danger" role="alert">{quizWrongMessage(q.position)}</p> : null}
            </section>
          );
        })}
      </div>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <GhostButton onClick={onBack}>{backLabel}</GhostButton>
        <PrimaryButton disabled={!allRight} onClick={onPassed}>
          Continue
        </PrimaryButton>
      </div>
    </>
  );
}
