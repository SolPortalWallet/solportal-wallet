// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState, type InputHTMLAttributes } from "react";

/**
 * The extension twin of src/components/vela/password-field.tsx (separate bundle, same rules):
 * passwords only, hidden by default, per-field state, type=button eye that can never submit,
 * re-hide on container leave, form submit, background (visibilitychange), 10 seconds,
 * disabled and unmount. No logging, analytics, clipboard, storage, title or aria value.
 */
export const PASSWORD_REVEAL_MS = 10_000;

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type">;

export function PasswordField({ style, disabled, ...props }: Props) {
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
      className="password-field"
      style={style}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setVisible(false);
      }}
    >
      <input {...props} disabled={disabled} autoCapitalize="none" autoCorrect="off" spellCheck={false} type={visible ? "text" : "password"} />
      <button
        type="button"
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        disabled={disabled}
        onPointerDown={(e) => {
          e.preventDefault();
          toggle();
        }}
        onClick={(e) => {
          if (e.detail === 0) toggle();
        }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
          <circle cx="12" cy="12" r="3" />
          {visible ? <path d="m2 2 20 20" /> : null}
        </svg>
      </button>
    </span>
  );
}
