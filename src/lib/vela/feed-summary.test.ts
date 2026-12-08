// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { feedSummary } from "@/lib/vela/social.server";

test("feedSummary: strips CDATA and HTML, collapses whitespace", () => {
  assert.equal(
    feedSummary("<![CDATA[<p>Solana   <b>hits</b> a new record for daily transactions today.</p>]]>"),
    "Solana hits a new record for daily transactions today.",
  );
});

test("feedSummary: decodes entity-escaped HTML and drops the tags", () => {
  assert.equal(feedSummary("&lt;p&gt;Jupiter ships a new swap router for Solana users.&lt;/p&gt;"), "Jupiter ships a new swap router for Solana users.");
});

test("feedSummary: empty or tiny text gives null", () => {
  assert.equal(feedSummary(null), null);
  assert.equal(feedSummary("<p>Hi</p>"), null);
});

test("feedSummary: long text is cut on a word with an ellipsis", () => {
  const out = feedSummary("word ".repeat(200), 50)!;
  assert.ok(out.endsWith("…"));
  assert.ok(out.length <= 51);
  assert.ok(!out.includes("wor…"));
});
