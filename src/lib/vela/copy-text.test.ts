// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { canShare, copyTextLater, copyTextNow, execCommandCopy, shareText, type CopyEnv } from "./copy-text.ts";

const claimPage = readFileSync(fileURLToPath(new URL("../../components/vela/claim-links-page.tsx", import.meta.url)), "utf8");

function fakeEnv(opts: { writeText?: "ok" | "reject" | "throw" | "none"; exec?: boolean | "none"; write?: "ok" | "reject" | "none" } = {}) {
  const log: string[] = [];
  const clipboard: NonNullable<CopyEnv["clipboard"]> = {};
  if ((opts.writeText ?? "ok") !== "none") {
    clipboard.writeText = (text: string) => {
      log.push(`writeText:${text}`);
      if (opts.writeText === "throw") throw new Error("sync refuse");
      return opts.writeText === "reject" ? Promise.reject(new Error("NotAllowedError")) : Promise.resolve();
    };
  }
  let itemText: Promise<Blob> | null = null;
  if ((opts.write ?? "none") !== "none") {
    clipboard.write = (items: unknown[]) => {
      log.push(`write:${items.length}`);
      itemText = (items[0] as { data: Record<string, Promise<Blob>> }).data["text/plain"];
      return opts.write === "reject" ? Promise.reject(new Error("NotAllowedError")) : itemText.then(() => undefined);
    };
  }
  const env: CopyEnv = {
    clipboard,
    execCopy:
      opts.exec === "none"
        ? null
        : (text: string) => {
            log.push(`exec:${text}`);
            return opts.exec !== false;
          },
    makeItem: (data) => ({ data }),
    makeBlob: (text) => new Blob([text], { type: "text/plain" }),
  };
  return { env, log, itemText: () => itemText };
}

test("copyTextNow starts the clipboard write synchronously (inside the tap)", async () => {
  const { env, log } = fakeEnv();
  const p = copyTextNow("abc", env);
  assert.deepEqual(log, ["writeText:abc"], "writeText was called before copyTextNow returned");
  assert.equal(await p, true);
});

test("copyTextNow falls back to the textarea copy when writeText rejects", async () => {
  const { env, log } = fakeEnv({ writeText: "reject", exec: true });
  assert.equal(await copyTextNow("abc", env), true);
  assert.deepEqual(log, ["writeText:abc", "exec:abc"]);
});

test("copyTextNow falls back when writeText throws synchronously, or is missing", async () => {
  const a = fakeEnv({ writeText: "throw", exec: true });
  assert.equal(await copyTextNow("x", a.env), true);
  assert.deepEqual(a.log, ["writeText:x", "exec:x"]);
  const b = fakeEnv({ writeText: "none", exec: true });
  const p = copyTextNow("y", b.env);
  assert.deepEqual(b.log, ["exec:y"], "textarea copy also runs synchronously");
  assert.equal(await p, true);
});

test("copyTextNow reports failure when every method fails (caller shows the manual box)", async () => {
  assert.equal(await copyTextNow("x", fakeEnv({ writeText: "reject", exec: false }).env), false);
  assert.equal(await copyTextNow("x", fakeEnv({ writeText: "none", exec: "none" }).env), false);
  assert.equal(await copyTextNow("x", { clipboard: null, execCopy: () => { throw new Error("boom"); } }), false);
});

test("copyTextLater hands the clipboard a pending ClipboardItem synchronously (Safari)", async () => {
  const { env, log, itemText } = fakeEnv({ write: "ok" });
  let resolve!: (s: string) => void;
  const p = copyTextLater(() => new Promise<string>((r) => (resolve = r)), env);
  assert.deepEqual(log, ["write:1"], "clipboard.write called before the text is ready");
  resolve("https://solportalwallet.com/claim#abc");
  assert.deepEqual(await p, { ok: true, text: "https://solportalwallet.com/claim#abc" });
  assert.equal(await (await itemText()!).text(), "https://solportalwallet.com/claim#abc");
});

test("copyTextLater: write refused → tries writeText/textarea with the resolved text, and returns it for a second tap", async () => {
  const a = fakeEnv({ write: "reject", writeText: "reject", exec: true });
  assert.deepEqual(await copyTextLater(async () => "L", a.env), { ok: true, text: "L" });
  const b = fakeEnv({ write: "reject", writeText: "reject", exec: false });
  assert.deepEqual(await copyTextLater(async () => "L", b.env), { ok: false, text: "L" });
});

test("copyTextLater without ClipboardItem awaits the text then copies", async () => {
  const { env, log } = fakeEnv({ write: "none" });
  env.makeItem = null;
  assert.deepEqual(await copyTextLater(async () => "T", env), { ok: true, text: "T" });
  assert.deepEqual(log, ["writeText:T"]);
});

test("copyTextLater reports a failed get() (e.g. locked) as an error, not a copy failure", async () => {
  const locked = new Error("Unlock SolPortal to open this link.");
  for (const write of ["ok", "reject", "none"] as const) {
    const { env } = fakeEnv({ write });
    const r = await copyTextLater(() => Promise.reject(locked), env);
    assert.equal(r.ok, false);
    assert.equal(r.text, null);
    assert.equal((r as { error?: unknown }).error, locked);
  }
  const r = await copyTextLater(() => {
    throw locked;
  }, fakeEnv().env);
  assert.deepEqual(r, { ok: false, text: null, error: locked });
});

test("execCommandCopy selects a hidden textarea with a range (iOS) and cleans up", () => {
  const calls: string[] = [];
  const appended: unknown[] = [];
  const ta = {
    value: "",
    style: {} as Record<string, string>,
    contentEditable: "",
    setAttribute: (k: string) => calls.push(`attr:${k}`),
    focus: () => calls.push("focus"),
    select: () => calls.push("select"),
    setSelectionRange: (a: number, b: number) => calls.push(`range:${a}-${b}`),
    remove: () => calls.push("remove"),
  };
  const sel = {
    rangeCount: 0,
    getRangeAt: () => null,
    removeAllRanges: () => calls.push("removeAllRanges"),
    addRange: () => calls.push("addRange"),
  };
  const doc = {
    body: { appendChild: (n: unknown) => appended.push(n) },
    createElement: () => ta,
    getSelection: () => sel,
    createRange: () => ({ selectNodeContents: () => calls.push("selectNodeContents") }),
    execCommand: (cmd: string) => {
      calls.push(`exec:${cmd}`);
      return true;
    },
  } as unknown as Document;
  assert.equal(execCommandCopy("hello", doc), true);
  assert.equal(ta.value, "hello");
  assert.equal(ta.style.fontSize, "16px", "no iOS zoom");
  assert.equal(appended.length, 1);
  assert.ok(calls.indexOf("selectNodeContents") < calls.indexOf("exec:copy"));
  assert.ok(calls.includes("range:0-5"));
  assert.ok(calls.includes("remove"));
  // Throwing execCommand → false, still cleaned up.
  const calls2 = calls.length;
  (doc as unknown as { execCommand: () => boolean }).execCommand = () => {
    throw new Error("nope");
  };
  assert.equal(execCommandCopy("x", doc), false);
  assert.ok(calls.slice(calls2).includes("remove"));
  assert.equal(execCommandCopy("x", { body: null } as unknown as Document), false);
});

test("shareText uses the native share sheet when there is one", async () => {
  const shared: unknown[] = [];
  const nav = { share: async (d: unknown) => void shared.push(d) } as Pick<Navigator, "share">;
  assert.equal(canShare(nav), true);
  assert.equal(await shareText("L", "Your claim link", nav), true);
  assert.deepEqual(shared, [{ title: "Your claim link", text: "L" }]);
  assert.equal(canShare({} as Pick<Navigator, "share">), false);
  assert.equal(await shareText("L", undefined, {} as Pick<Navigator, "share">), false);
  assert.equal(await shareText("L", undefined, { share: async () => Promise.reject(new Error("AbortError")) } as Pick<Navigator, "share">), false);
});

test("Claim links page: no await before a clipboard write or window.open in tap handlers", () => {
  assert.ok(!/copyText\(/.test(claimPage), "old await-then-copy helper is gone");
  assert.ok(!/navigator\.clipboard/.test(claimPage), "all copies go through the iOS-safe helper");
  const getTestSol = claimPage.slice(claimPage.indexOf("function getTestSol()"), claimPage.indexOf("async function airdropTo"));
  assert.ok(getTestSol.length > 0);
  assert.ok(!/\bawait\b/.test(getTestSol), "getTestSol copies and opens the faucet with no await first");
  assert.ok(!/^\s*async function getTestSol/m.test(claimPage));
  assert.ok(getTestSol.indexOf("copy(address") < getTestSol.indexOf("window.open(PUBLIC_FAUCET"));
  const copyLink = claimPage.slice(claimPage.indexOf("function copyLink("), claimPage.indexOf("async function takeBack"));
  assert.ok(!/^\s*async function copyLink/m.test(claimPage));
  assert.match(copyLink, /copyLater\(/, "sealed links copy via a pending ClipboardItem");
  assert.match(claimPage, /AddressCopyRow/, "the devnet address is shown with its own Copy button");
});
