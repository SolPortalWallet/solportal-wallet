import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CLAIM_RECENT_HANDLES_KEY,
  addRecentHandle,
  parseRecentHandles,
  parseXHandle,
  recentHandleSuggestions,
  xProfileUrl,
} from "./claim-x-handle.ts";

test("parseXHandle accepts a handle, an @handle and a pasted profile URL", () => {
  assert.deepEqual(parseXHandle(""), { kind: "empty" });
  assert.deepEqual(parseXHandle("  "), { kind: "empty" });
  assert.deepEqual(parseXHandle(null), { kind: "empty" });
  assert.deepEqual(parseXHandle("friend_1"), { kind: "ok", handle: "@friend_1" });
  assert.deepEqual(parseXHandle(" @Friend_1 "), { kind: "ok", handle: "@Friend_1" });
  assert.deepEqual(parseXHandle("https://x.com/Friend_1"), { kind: "ok", handle: "@Friend_1" });
  assert.deepEqual(parseXHandle("http://www.x.com/friend_1/"), { kind: "ok", handle: "@friend_1" });
  assert.deepEqual(parseXHandle("x.com/friend_1"), { kind: "ok", handle: "@friend_1" });
  assert.deepEqual(parseXHandle("https://twitter.com/friend_1"), { kind: "ok", handle: "@friend_1" });
});

test("parseXHandle refuses injection, lookalike paths and non-handles", () => {
  for (const bad of [
    "not a handle!",
    "@@friend",
    "friend-name",
    "friend.name",
    "a".repeat(16),
    "https://x.com/friend/status/123",
    "https://x.com/friend?text=secret",
    "https://x.com/friend#secret",
    "https://x.com.evil.example/friend",
    "https://evil.example/x.com/friend",
    "javascript:alert(1)",
    "//x.com/friend",
    "x.com/@friend",
    "friend/extra",
    "@home",
    "https://x.com/messages",
    "https://x.com/i/flow/login",
    "fríend",
  ]) {
    assert.deepEqual(parseXHandle(bad), { kind: "invalid" }, bad);
  }
});

test("xProfileUrl rebuilds a fixed link from the validated handle only", () => {
  assert.equal(xProfileUrl("@Friend_1"), "https://x.com/Friend_1");
  assert.equal(xProfileUrl("https://x.com/friend_1"), "https://x.com/friend_1");
  for (const bad of [null, undefined, "", "friend?text=x", "friend#secret", "../friend", "@home"]) {
    assert.equal(xProfileUrl(bad), null, String(bad));
  }
  const url = new URL(xProfileUrl("@friend")!);
  assert.equal(url.origin, "https://x.com");
  assert.equal(url.search, "");
  assert.equal(url.hash, "");
});

test("recent handles: newest first, deduped, capped, corrupt entries dropped", () => {
  assert.deepEqual(parseRecentHandles(null), []);
  assert.deepEqual(parseRecentHandles("not json"), []);
  assert.deepEqual(parseRecentHandles('{"a":1}'), []);
  assert.deepEqual(parseRecentHandles('["@a", 3, "bad handle!", "@A", "@b"]'), ["@a", "@b"]);
  assert.deepEqual(addRecentHandle(["@a", "@b"], "@B"), ["@B", "@a"]);
  assert.deepEqual(addRecentHandle(["@a"], "bad handle!"), ["@a"]);
  assert.deepEqual(addRecentHandle(["@a"], ""), ["@a"]);
  let list: string[] = [];
  for (let i = 0; i < 12; i++) list = addRecentHandle(list, `@user${i}`);
  assert.equal(list.length, 8);
  assert.equal(list[0], "@user11");
  assert.deepEqual(recentHandleSuggestions(["@friend", "@fred", "@mom"], "fr"), ["@friend", "@fred"]);
  assert.deepEqual(recentHandleSuggestions(["@friend", "@fred"], "@friend"), []);
  assert.deepEqual(recentHandleSuggestions(["@friend"], ""), ["@friend"]);
});

test("page wiring: invalid blocks sealing, review names the handle, sealed opens X without the secret", () => {
  const page = readFileSync(new URL("../../components/vela/claim-links-page.tsx", import.meta.url), "utf8");
  assert.match(page, /parseXHandle\(handle\)/);
  assert.match(page, /handleParsed\.kind === "invalid"/);
  assert.match(page, /Use an X handle like @friend\./);
  assert.match(page, /check spelling\. ` : ""\}Anyone with the link can claim it\./);
  assert.match(page, /Copy DM message/);
  assert.match(page, /xProfileUrl\(made\.handle\)/);
  assert.match(page, /Open \{made\.handle\} on X/);
  assert.match(page, /CLAIM_RECENT_HANDLES_KEY/);
  assert.match(page, /Clear recent handles/);
  // The bearer URL never rides the X link: the href is the profile helper, nothing else.
  assert.doesNotMatch(page, /x\.com\/\$\{[^}]*made\.url/);
  assert.doesNotMatch(page, /href=\{[^}]*made\.url/);
});

test("recent-handles key is inventoried for domain migration", () => {
  const migration = readFileSync(new URL("./domain-migration.ts", import.meta.url), "utf8");
  assert.match(migration, new RegExp(`"${CLAIM_RECENT_HANDLES_KEY.replaceAll(".", "\\.")}"`));
});
