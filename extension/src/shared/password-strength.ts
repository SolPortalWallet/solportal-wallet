// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Small, dependency-free password strength check (audit M4). Shared by the web app and the
 * extension. It is not zxcvbn: it scores length and character variety, then caps the score for
 * the patterns that make long passwords easy to guess (one repeated character, keyboard or
 * alphabet runs, a common password with a few characters added, or the app's own name).
 *
 * Scores: 0 too weak · 1 weak · 2 fair · 3 good · 4 strong. New passwords need
 * MIN_NEW_PASSWORD characters and a score of at least MIN_NEW_PASSWORD_SCORE.
 */

/** Minimum length for a new password (matches the vault rule from round 2). */
export const MIN_NEW_PASSWORD = 12;
/** Minimum score for a new password. */
export const MIN_NEW_PASSWORD_SCORE = 2;

export type PasswordScore = 0 | 1 | 2 | 3 | 4;

export type PasswordStrength = {
  score: PasswordScore;
  label: "Too weak" | "Weak" | "Fair" | "Good" | "Strong";
  /** One short, plain hint for the next improvement, or null when there is nothing to add. */
  hint: string | null;
};

const LABELS: PasswordStrength["label"][] = ["Too weak", "Weak", "Fair", "Good", "Strong"];

/** Lowercase fragments that add almost nothing when they make up most of a password. */
const COMMON = [
  "password",
  "passw0rd",
  "qwerty",
  "qwertyuiop",
  "asdfgh",
  "zxcvbn",
  "letmein",
  "welcome",
  "iloveyou",
  "admin",
  "monkey",
  "dragon",
  "football",
  "baseball",
  "sunshine",
  "princess",
  "trustno1",
  "master",
  "abc123",
  "123456",
  "1234567890",
  "111111",
  "000000",
  "solportal",
  "solana",
  "phantom",
  "wallet",
  "bitcoin",
  "crypto",
  "ethereum",
  "secret",
  "changeme",
];

const RUNS = ["abcdefghijklmnopqrstuvwxyz", "01234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm"];

/** Length of the characters covered by ascending or descending runs of 3+ from RUNS. */
function runCoverage(lower: string): number {
  const covered = new Array<boolean>(lower.length).fill(false);
  for (const run of RUNS) {
    const both = [run, [...run].reverse().join("")];
    for (const seq of both) {
      for (let i = 0; i + 3 <= lower.length; i += 1) {
        let len = 0;
        while (i + len < lower.length && seq.includes(lower.slice(i, i + len + 1))) len += 1;
        if (len >= 3) for (let k = i; k < i + len; k += 1) covered[k] = true;
      }
    }
  }
  return covered.filter(Boolean).length;
}

/** The password with every common fragment removed (leetspeak folded first). */
function withoutCommon(lower: string): string {
  let folded = lower
    .replace(/[@4]/g, "a")
    .replace(/3/g, "e")
    .replace(/[1!|]/g, "i")
    .replace(/0/g, "o")
    .replace(/[$5]/g, "s")
    .replace(/7/g, "t");
  for (const word of COMMON) folded = folded.split(word).join("");
  // Fold the original too, so "Password2024!" and "p@ssw0rd2024!" both lose the word.
  let plain = lower;
  for (const word of COMMON) plain = plain.split(word).join("");
  return folded.length < plain.length ? folded : plain;
}

function classes(pw: string): number {
  let n = 0;
  if (/[a-z]/.test(pw)) n += 1;
  if (/[A-Z]/.test(pw)) n += 1;
  if (/[0-9]/.test(pw)) n += 1;
  if (/[^A-Za-z0-9]/.test(pw)) n += 1;
  return n;
}

function poolSize(pw: string): number {
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^A-Za-z0-9]/.test(pw)) pool += 33;
  return Math.max(pool, 1);
}

/** Scores a password. `context` adds words that shouldn't count (a wallet name, an email). */
export function passwordStrength(password: string, context: string[] = []): PasswordStrength {
  const pw = password ?? "";
  const lower = pw.toLowerCase();
  const unique = new Set(pw).size;
  if (pw.length === 0)
    return { score: 0, label: LABELS[0]!, hint: `Use at least ${MIN_NEW_PASSWORD} characters.` };

  // Effective length: drop common words, context words and alphabet or keyboard runs.
  let rest = withoutCommon(lower);
  for (const word of context.map((w) => w.trim().toLowerCase()).filter((w) => w.length >= 3))
    rest = rest.split(word).join("");
  const runs = runCoverage(lower);
  // "hunter2hunter2": a repeated chunk is only as strong as the chunk.
  const unit = /^(.+?)\1+$/.exec(pw)?.[1];
  const effective = Math.max(
    0,
    Math.min(rest.length, pw.length - runs, unit ? unit.length : Infinity),
  );

  const bits = effective * Math.log2(poolSize(pw)) * Math.min(1, unique / 6);
  let score: PasswordScore = bits >= 80 ? 4 : bits >= 60 ? 3 : bits >= 45 ? 2 : bits >= 28 ? 1 : 0;

  // Caps for patterns that a guesser tries first.
  if (unique <= 3) score = 0;
  else if (unique <= 5 && score > 1) score = 1;
  if (pw.length < MIN_NEW_PASSWORD && score > 1) score = 1;

  let hint: string | null = null;
  if (pw.length < MIN_NEW_PASSWORD) hint = `Use at least ${MIN_NEW_PASSWORD} characters.`;
  else if (unique <= 5 || unit) hint = "Avoid repeating the same few characters.";
  else if (runs >= 4 && runs >= pw.length - rest.length)
    hint = 'Avoid runs like "abcd", "1234" or "qwerty".';
  else if (rest.length < pw.length - 3)
    hint = 'Avoid common words like "password" or the app\'s name.';
  else if (runs >= 4) hint = 'Avoid runs like "abcd", "1234" or "qwerty".';
  else if (score < 3 && classes(pw) < 3) hint = "Add more words, or mix in numbers and symbols.";
  else if (score < 4) hint = "Longer is stronger: a few unrelated words work well.";

  return { score, label: LABELS[score]!, hint };
}

/** Error text for a NEW password, or null when it meets the rule. */
export function newPasswordProblem(password: string, context: string[] = []): string | null {
  if (password.length < MIN_NEW_PASSWORD) return `Use at least ${MIN_NEW_PASSWORD} characters.`;
  const s = passwordStrength(password, context);
  if (s.score < MIN_NEW_PASSWORD_SCORE)
    return `That password is easy to guess. ${s.hint ?? "Try a longer one."}`;
  return null;
}

/** True when an existing password should be upgraded: under the length rule or too weak. */
export function passwordNeedsUpgrade(password: string): boolean {
  return newPasswordProblem(password) !== null;
}
