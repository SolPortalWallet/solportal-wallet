// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { forwardRef, useEffect, useRef, useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";

/**
 * The one web password input (item 23), with a reveal eye. Passwords only — recovery phrases
 * and private keys keep their own screens and rules, and must never use this.
 *
 * Hidden by default, state is per field (revealing Confirm never reveals Password), and the
 * value goes nowhere new: no logging, analytics, clipboard, storage, title or aria text.
 * It re-hides on leaving the field container, on the enclosing form's submit, when the app
 * goes to the background (visibilitychange), after 10 seconds, when disabled, and on
 * unmount (the state is gone with the component). The eye is type=button, so it can never
 * submit. Everything else — value, onChange, autoComplete, aria-label, guards — is the
 * caller's, unchanged. The extension has its own twin (extension/src/ui/password-field.tsx);
 * they are separate bundles, so keep the rules in step.
 */
export const PASSWORD_REVEAL_MS = 10_000;

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type">;

/**
 * The username half of every SolPortal password form. There is no account username —
 * the wallet is local — but iOS Keychain needs a username+password pair to recognise
 * a sign-in form. Without it, a lone current-password field reads as sign-up and iOS
 * offers "Use Strong Password?" instead of filling the saved password (Joe, 2026-12-18).
 * Fixed non-secret value, visually hidden, never editable or submitted anywhere.
 */
export function PasswordUsername() {
  return (
    <input
      type="text"
      name="username"
      autoComplete="username"
      value="solportal-wallet"
      readOnly
      tabIndex={-1}
      aria-hidden="true"
      className="sr-only"
    />
  );
}

export const PasswordField = forwardRef<HTMLInputElement, Props>(function PasswordField({ className, disabled, ...props }, ref) {
  const [visible, setVisible] = useState(false);
  const boxRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!visible) return;
    const hide = () => setVisible(false);
    const timer = setTimeout(hide, PASSWORD_REVEAL_MS);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hide();
    };
    document.addEventListener("visibilitychange", onVisibility);
    // Fields outside a <form> are covered by container-leave: tapping Save leaves the field.
    const form = boxRef.current?.closest("form");
    form?.addEventListener("submit", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      form?.removeEventListener("submit", hide);
    };
  }, [visible]);

  useEffect(() => {
    if (disabled) setVisible(false);
  }, [disabled]);

  const toggle = () => setVisible((v) => !v);
  return (
    <span
      ref={boxRef}
      className="relative block"
      onBlur={(e) => {
        // Container leave, not input blur: moving between the input and its eye keeps state.
        if (!e.currentTarget.contains(e.relatedTarget)) setVisible(false);
      }}
    >
      <input {...props} ref={ref} disabled={disabled} autoCapitalize="none" autoCorrect="off" spellCheck={false} type={visible ? "text" : "password"} className={`${className ?? ""} pr-12`} />
      <button
        type="button"
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        disabled={disabled}
        // Pointer toggles on pointerdown and keeps focus in the input: on iOS a button tap
        // blurs the input with no relatedTarget, which would re-hide first and then toggle
        // back. Keyboard activation arrives as a click with detail 0.
        onPointerDown={(e) => {
          e.preventDefault();
          toggle();
        }}
        onClick={(e) => {
          if (e.detail === 0) toggle();
        }}
        className="absolute top-1/2 right-1 grid size-10 -translate-y-1/2 place-items-center text-muted disabled:opacity-40"
      >
        {visible ? <EyeOff className="size-5" aria-hidden /> : <Eye className="size-5" aria-hidden />}
      </button>
    </span>
  );
});
