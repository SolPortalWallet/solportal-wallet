// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useRef, useState, type FormEvent } from "react";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import {
  DropTestSeedPageView,
  type DropTestSeedPhase,
} from "@/components/vela/drop-test-seed-page";
import { copyTextNow } from "@/lib/vela/copy-text";
import { createDropTestSeeder, type DropTestSeedHarness } from "@/lib/vela/drop-test-seed-client";

/**
 * Operator-only seed page for the closed fake-counter run. The loader asks
 * the server only whether the existing dropTestConfig gate is present and
 * returns a boolean; no site key, secret key, or seed token ever serializes
 * to the client. Disabled, flag-off, and production documents are a real
 * 404 with no usable form.
 */
const getSeedPageEnabled = createServerFn({ method: "GET" }).handler(async (): Promise<boolean> => {
  const { dropTestConfig } = await import("@/lib/vela/drop-test.server");
  const { getRequest } = await import("@tanstack/react-start/server");
  let hostname: string | null = null;
  try {
    hostname = new URL(getRequest().url).hostname;
  } catch {
    hostname = null;
  }
  return dropTestConfig(process.env, hostname) !== null;
});

export const Route = createFileRoute("/drop-test-seed")({
  loader: async () => {
    const enabled = await getSeedPageEnabled();
    if (!enabled) throw notFound();
    return { enabled };
  },
  head: () => ({
    meta: [
      { title: "Seed fake counter — SolPortal test only" },
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: DropTestSeedRoute,
});

function DropTestSeedRoute() {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const winningEntryRef = useRef<HTMLInputElement | null>(null);
  const claimWindowRef = useRef<HTMLInputElement | null>(null);
  const seederRef = useRef<ReturnType<typeof createDropTestSeeder> | null>(null);
  if (!seederRef.current) seederRef.current = createDropTestSeeder();
  const [phase, setPhase] = useState<DropTestSeedPhase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [testUrl, setTestUrl] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  const onSeed = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input = inputRef.current;
    const token = input?.value ?? "";
    // Clear the DOM input before the request starts so the token does not
    // sit in the page while seeding; it is never kept in React state.
    if (input) input.value = "";
    // Optional harness fields: blank keeps endpoint defaults. Values are
    // not secret and stay visible for the next seed; the seeder mirrors
    // endpoint bounds and refuses out-of-bound input without fetching.
    const harness: DropTestSeedHarness = {};
    const winningRaw = winningEntryRef.current?.value.trim() ?? "";
    const claimRaw = claimWindowRef.current?.value.trim() ?? "";
    if (winningRaw) harness.winningEntry = Number(winningRaw);
    if (claimRaw) harness.claimWindowMs = Number(claimRaw);
    setPhase("seeding");
    setMessage(null);
    setCopied(false);
    void seederRef.current!(token, harness).then((result) => {
      if (result.ok) {
        setTestUrl(result.url);
        setExpiresAt(result.expiresAt);
        setPhase("seeded");
        setMessage(null);
      } else {
        setPhase("error");
        setMessage(result.message);
      }
    });
  };

  const onCopy = () => {
    if (!testUrl) return;
    void copyTextNow(testUrl).then((ok) => {
      setCopied(ok);
      if (!ok) setMessage("Copy failed. Long-press the link above to copy it.");
    });
  };

  const onReset = () => {
    setPhase("idle");
    setMessage(null);
    setTestUrl(null);
    setExpiresAt(null);
    setCopied(false);
  };

  return (
    <DropTestSeedPageView
      phase={phase}
      message={message}
      testUrl={testUrl}
      expiresAt={expiresAt}
      copied={copied}
      inputRef={inputRef}
      winningEntryRef={winningEntryRef}
      claimWindowRef={claimWindowRef}
      onSeed={onSeed}
      onCopy={onCopy}
      onReset={onReset}
    />
  );
}
