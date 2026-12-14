// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TELEGRAM_LANGUAGE_CATALOG, telegramCopy } from "./language-catalog.ts";
import {
  TELEGRAM_LANGUAGE_STORAGE_KEY,
  TELEGRAM_RUSSIAN_ENABLED,
  clearTelegramLanguageOverride,
  currentTelegramLanguage,
  detectTelegramLanguage,
  normalizeTelegramLanguage,
  readTelegramLanguageOverride,
  resolveTelegramLanguage,
  saveTelegramLanguageOverride,
} from "./language.ts";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

const throwingStorage = {
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("denied");
  },
  removeItem: () => {
    throw new Error("denied");
  },
};

// Compile-time proof that a typo in any section is rejected, not a runtime blank.
function typoKeysDoNotCompile() {
  // @ts-expect-error home keys are derived from the catalog
  telegramCopy("home", "balence", "en");
  // @ts-expect-error market keys are derived from the catalog
  telegramCopy("market", "titel", "en");
  // @ts-expect-error more keys are derived from the catalog
  telegramCopy("more", "setingsSecurity", "en");
}
void typoKeysDoNotCompile;

describe("Telegram language catalog", () => {
  it("has non-empty English and Russian copy and matching placeholders for every key", () => {
    for (const [section, entries] of Object.entries(TELEGRAM_LANGUAGE_CATALOG)) {
      for (const [key, value] of Object.entries(entries)) {
        assert.ok(value.en.trim().length > 0, `${section}.${key} en`);
        assert.ok(value.ru.trim().length > 0, `${section}.${key} ru`);
        const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
        assert.deepEqual(
          placeholders(value.ru),
          placeholders(value.en),
          `${section}.${key} placeholders`,
        );
      }
    }
  });

  it("keeps the root actions Manus missed, with tickers and caps unchanged", () => {
    assert.equal(telegramCopy("home", "balance", "en"), "Balance");
    assert.equal(telegramCopy("home", "send", "en"), "Send");
    assert.equal(telegramCopy("home", "receive", "en"), "Receive");
    assert.equal(telegramCopy("home", "solToGram", "ru"), "SOL → GRAM");
    assert.equal(telegramCopy("home", "tradeGramUsdt", "en"), "Trade GRAM ↔ USDT");
    assert.match(telegramCopy("home", "connectedAppsNote", "ru"), /75 GRAM.*50 USDT/);
    assert.equal(telegramCopy("navigation", "home", "ru"), "Главная");
  });

  it("fails loudly for a runtime missing key", () => {
    assert.throws(
      () => telegramCopy("home", "notARealKey" as never, "en"),
      /Missing Telegram language key: home\.notARealKey/,
    );
    for (const key of ["__proto__", "constructor", "toString"]) {
      assert.throws(
        () => telegramCopy("home", key as never, "en"),
        /Missing Telegram language key/,
      );
    }
    assert.throws(() => telegramCopy("__proto__" as never, "balance" as never, "en"), /Missing/);
    assert.throws(() => telegramCopy("home", "balance", "__proto__" as never), /Missing/);
  });

  it("inventory names the surfaces Manus missed and keeps Gifts read-only", () => {
    const docs = readFileSync(
      new URL("../../../docs/telegram-language-inventory.md", import.meta.url),
      "utf8",
    );
    for (const name of [
      "address-actions.tsx",
      "ton-gram-staking.tsx",
      "ton-jettons-section.tsx",
      "ton-trade-panel.tsx",
      "xchain-panel-ui.tsx",
      "watch-address.tsx",
      "ton-nfts-view.tsx",
      "ton-connect-host.tsx",
    ]) {
      assert.ok(docs.includes(name), name);
    }
    assert.match(docs, /read-only wallet gift inventory/);
    assert.match(docs, /no buy, bid,\s+sell, transfer, send or receive/);
  });
});

describe("Telegram language resolution", () => {
  it("reads Telegram language_code only and normalizes regional codes", () => {
    assert.equal(
      detectTelegramLanguage({ initDataUnsafe: { user: { language_code: "ru-RU" } } }),
      "ru",
    );
    assert.equal(
      detectTelegramLanguage({ initDataUnsafe: { user: { language_code: "en-US" } } }),
      "en",
    );
    assert.equal(
      detectTelegramLanguage({ initDataUnsafe: { user: { language_code: "de" } } }),
      null,
    );
    assert.equal(detectTelegramLanguage(null), null);
    assert.equal(detectTelegramLanguage({ initDataUnsafe: { user: null } }), null);
  });

  it("missing, malformed and unsupported values are fallback, never Telegram English", () => {
    for (const value of [
      null,
      undefined,
      42,
      {},
      [],
      "",
      " ",
      "not-a-language",
      "zh-CN",
      "r",
      "ru!",
      "en-",
    ]) {
      assert.equal(normalizeTelegramLanguage(value), null, String(value));
      assert.deepEqual(resolveTelegramLanguage({ detected: value }), {
        language: "en",
        source: "fallback",
      });
    }
    assert.equal(normalizeTelegramLanguage(" RU_ru "), "ru");
    assert.deepEqual(resolveTelegramLanguage({ detected: "en" }), {
      language: "en",
      source: "telegram",
    });
  });

  it("manual choice wins when Russian is enabled for a future rollout", () => {
    assert.deepEqual(
      resolveTelegramLanguage({ override: "ru", detected: "en", russianEnabled: true }),
      {
        language: "ru",
        source: "manual",
      },
    );
    assert.deepEqual(
      resolveTelegramLanguage({ override: "en", detected: "ru", russianEnabled: true }),
      {
        language: "en",
        source: "manual",
      },
    );
    assert.deepEqual(
      resolveTelegramLanguage({ override: "bogus", detected: "ru", russianEnabled: true }),
      {
        language: "ru",
        source: "telegram",
      },
    );
  });

  it("keeps Russian disabled even when Telegram or storage says Russian", () => {
    assert.equal(TELEGRAM_RUSSIAN_ENABLED, false);
    assert.deepEqual(resolveTelegramLanguage({ detected: "ru" }), {
      language: "en",
      source: "fallback",
    });
    assert.deepEqual(resolveTelegramLanguage({ override: "ru" }), {
      language: "en",
      source: "fallback",
    });
    assert.deepEqual(resolveTelegramLanguage({ override: "ru", detected: "en" }), {
      language: "en",
      source: "fallback",
    });
  });

  it("persists, reads and clears locally; missing or denied storage never claims success", () => {
    const storage = memoryStorage();
    assert.equal(saveTelegramLanguageOverride(storage, "en"), true);
    assert.equal(storage.getItem(TELEGRAM_LANGUAGE_STORAGE_KEY), "en");
    assert.equal(readTelegramLanguageOverride(storage), "en");
    assert.equal(clearTelegramLanguageOverride(storage), true);
    assert.equal(readTelegramLanguageOverride(storage), null);

    assert.equal(saveTelegramLanguageOverride(null, "en"), false);
    assert.equal(saveTelegramLanguageOverride(undefined, "ru"), false);
    assert.equal(clearTelegramLanguageOverride(null), false);
    assert.equal(readTelegramLanguageOverride(null), null);
    assert.equal(saveTelegramLanguageOverride(throwingStorage, "en"), false);
    assert.equal(clearTelegramLanguageOverride(throwingStorage), false);
    assert.equal(readTelegramLanguageOverride(throwingStorage), null);
    assert.equal(saveTelegramLanguageOverride(storage, "de" as never), false);
    storage.setItem(TELEGRAM_LANGUAGE_STORAGE_KEY, "de");
    assert.equal(readTelegramLanguageOverride(storage), null);
  });

  it("combined resolver keeps production Russian disabled", () => {
    const storage = memoryStorage();
    saveTelegramLanguageOverride(storage, "ru");
    assert.deepEqual(
      currentTelegramLanguage({ initDataUnsafe: { user: { language_code: "ru" } } }, storage),
      {
        language: "en",
        source: "fallback",
      },
    );
    saveTelegramLanguageOverride(storage, "en");
    assert.deepEqual(
      currentTelegramLanguage({ initDataUnsafe: { user: { language_code: "ru" } } }, storage),
      {
        language: "en",
        source: "manual",
      },
    );
  });
});
