// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { appGate } from "@/lib/vela/network";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const onboarding = read("./onboarding.tsx");
const app = read("./app.tsx");
const styles = read("../../styles.css");

describe("new-person first screen", () => {
  it("never traps a returning wallet, watcher, unlock or TON Connect launch", () => {
    for (const telegram of [false, true]) {
      for (const sandboxWallet of [false, true]) {
        for (const watching of [false, true]) {
          assert.equal(appGate({ telegram, sandboxWallet, watching, mainnetVault: true }), "app");
        }
      }
    }
    assert.equal(
      appGate({ telegram: false, sandboxWallet: true, watching: false, mainnetVault: false }),
      "app",
    );
    assert.equal(
      appGate({ telegram: false, sandboxWallet: false, watching: true, mainnetVault: false }),
      "app",
    );
    assert.equal(
      appGate({ telegram: false, sandboxWallet: false, watching: false, mainnetVault: false }),
      "onboarding",
    );
    assert.equal(
      appGate({ telegram: true, sandboxWallet: true, watching: true, mainnetVault: false }),
      "telegram-setup",
    );
    assert.match(app, /inApp \? \(\s*<WalletBody/);
    assert.match(app, /telegram && telegramSigning && inApp/);
    assert.match(app, /coinIntent && !coinConsumed/);
  });

  it("keeps public tool deep links outside onboarding", () => {
    for (const route of [
      "xray",
      "token-check",
      "jetton-check",
      "survival-radar",
      "wrapped",
      "claim",
    ]) {
      assert.doesNotMatch(read(`../../routes/${route}.tsx`), /Onboarding|PortalHero/, route);
    }
  });

  it("preserves every setup handler and test id exactly", () => {
    for (const id of ["choose-mainnet", "choose-playground", "choose-telegram-wallet"]) {
      assert.match(onboarding, new RegExp(`data-testid="${id}"`));
    }
    assert.equal(onboarding.match(/writePreference\("mainnet"\)/g)?.length, 2);
    assert.match(onboarding, /setStep\("mainnet"\)/);
    assert.match(onboarding, /setStep\("playground"\)/);
    assert.match(onboarding, /setStarted\(true\)/);
    assert.match(onboarding, /<MainnetPage onExit=/);
    assert.match(onboarding, /<MainnetPage tonFirst onExit=/);
    assert.match(onboarding, /href="\/xray"/);
  });

  it("leads with the right chain and only real, honest claims", () => {
    const web = onboarding.slice(
      onboarding.indexOf('chain="Solana"'),
      onboarding.indexOf('step === "playground"'),
    );
    const telegram = onboarding.slice(
      onboarding.indexOf("export function TelegramOnboarding"),
      onboarding.indexOf("function PortalHero"),
    );
    assert.match(web, /Wallet X-ray/);
    assert.match(web, /Token Check/);
    assert.match(web, /Incinerator/);
    assert.match(web, /not independently audited/);
    assert.match(telegram, /GRAM · TON/);
    assert.match(telegram, /Live Market/);
    assert.match(telegram, /Jetton Check/);
    assert.match(telegram, /75 GRAM and 50 USDT/);
    assert.match(telegram, /Solana is here too, under Assets\. GRAM leads in Telegram\./);
    assert.doesNotMatch(
      web + telegram,
      /audited wallet|risk-free|guaranteed|users trust|millions|#1|safe wallet/i,
    );
  });

  it("uses bundled still-logo art with reduced motion and no remote image", () => {
    assert.equal(
      existsSync(
        fileURLToPath(new URL("../../../public/skins/portal-dragon.webp", import.meta.url)),
      ),
      true,
    );
    assert.match(onboarding, /\/skins\/portal-dragon\.webp/);
    assert.doesNotMatch(onboarding, /https?:\/\/[^"']+\.(?:png|jpe?g|webp|svg)/);
    assert.match(styles, /\.first-screen-portal__art/);
    assert.match(
      styles,
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.first-screen-portal__art/,
    );
    assert.doesNotMatch(styles.slice(styles.indexOf(".first-screen-portal__art")), /rotate\(/);
  });
});
