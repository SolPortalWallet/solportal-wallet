import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MIN_NEW_PASSWORD,
  MIN_NEW_PASSWORD_SCORE,
  newPasswordProblem,
  passwordNeedsUpgrade,
  passwordStrength,
} from "../src/shared/password-strength.ts";

test("audit M4: the new-password rule is 12+ characters and a fair score", () => {
  assert.equal(MIN_NEW_PASSWORD, 12);
  assert.equal(MIN_NEW_PASSWORD_SCORE, 2);
});

test("short passwords are refused and never score above weak", () => {
  for (const pw of ["", "short", "elevenchars", "Xk9#mQ2!vL7"]) {
    assert.match(newPasswordProblem(pw) ?? "", /at least 12/, pw);
    assert.ok(passwordStrength(pw).score <= 1, pw);
  }
});

test("long but guessable passwords are refused", () => {
  for (const pw of [
    "aaaaaaaaaaaa", // one character
    "abababababab", // two characters
    "abcdefghijkl", // alphabet run
    "123456789012", // digit run
    "qwertyuiop12", // keyboard row
    "password1234", // common word + run
    "Password2024!", // common word dressed up
    "p@ssw0rd2024!", // leetspeak
    "solportal123", // the app's name
    "hunter2hunter2", // repeated chunk
  ]) {
    assert.ok(newPasswordProblem(pw), `${pw} should be refused`);
    assert.ok(passwordStrength(pw).score < MIN_NEW_PASSWORD_SCORE, pw);
    assert.ok(passwordStrength(pw).hint, `${pw} gets a hint`);
  }
});

test("reasonable passwords pass, longer passphrases score strong", () => {
  for (const pw of [
    "twelve-chars",
    "long-enough-1",
    "test-password-123",
    "x7#Kq9!mZ2@w",
    "CorrectHorse9",
  ]) {
    assert.equal(newPasswordProblem(pw), null, pw);
  }
  assert.equal(passwordStrength("correct horse battery staple").score, 4);
  assert.equal(passwordStrength("summer-river-lamp-42").score, 4);
  assert.equal(passwordStrength("summer-river-lamp-42").hint, null);
});

test("context words (like a wallet name) don't count toward strength", () => {
  assert.equal(newPasswordProblem("joeferrytown7"), null);
  assert.ok(newPasswordProblem("joeferrytown7", ["joeferrytown"]));
});

test("labels follow the score", () => {
  assert.equal(passwordStrength("aaaaaaaaaaaa").label, "Too weak");
  assert.equal(passwordStrength("summer-river-lamp-42").label, "Strong");
});

test("passwordNeedsUpgrade flags legacy 8-11 character and weak passwords only", () => {
  assert.equal(passwordNeedsUpgrade("first-pass"), true, "10 characters (pre-round-2 rule)");
  assert.equal(passwordNeedsUpgrade("password1234"), true);
  assert.equal(passwordNeedsUpgrade("summer-river-lamp-42"), false);
});
