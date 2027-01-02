// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Lock, Plus } from "lucide-react";
import { MAX_MAINNET_WALLETS, type MainnetWallet } from "@/lib/vela/mainnet-wallets";
import { onSessionChange, readActiveWallet, readWallets, securityState, switchWallet, type SecurityState } from "@/lib/vela/mainnet";
import { shortAddr } from "@/lib/vela/format";
import { useVela } from "@/lib/vela/store";
import { useTelegramMode, walletSwitcherNavigation } from "@/lib/telegram/mode";
import { requestHomeAfterSwitch } from "@/lib/vela/mainnet-intent";
import { Overlay } from "@/components/vela/ui";

/**
 * The one Mainnet wallet switcher, shared by the Solana wallet page and Telegram TON Home.
 * TON Home opens it as a sheet in place (variant "menu"), so tapping the wallet name there
 * never detours through the Solana screen just to switch; the keyring logic is the same
 * switchWallet either way, and nothing here touches keys beyond that call.
 */
export function WalletSwitcher({
  wallets,
  active,
  sec,
  onAdd,
  variant = "card",
  fromTonHome = false,
  onDone,
}: {
  wallets: MainnetWallet[];
  active: MainnetWallet;
  sec: SecurityState;
  onAdd: () => void;
  /** "menu" is the open list alone, for TON Home's sheet: the tap that opened the sheet was the dropdown tap. */
  variant?: "card" | "pill" | "menu";
  /** Opened from TON Home: every pick stays on TON Home (mode.ts). */
  fromTonHome?: boolean;
  /** A wallet was picked (the active one included): the sheet closes where it opened. */
  onDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const telegram = useTelegramMode();
  // The open list must not strand itself over the screen: an outside tap or
  // Escape closes it (picking a wallet or Add already did).
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const full = wallets.length >= MAX_MAINNET_WALLETS;
  // Before the one-password setup has run, a new wallet would have nothing to be sealed under.
  const addBlocked = !sec.keyring;
  const menu = (
    <WalletMenu
      wallets={wallets}
      active={active}
      sec={sec}
      full={full}
      addBlocked={addBlocked}
      quiet={variant === "pill"}
      onPick={(id) => {
        setOpen(false);
        onDone?.();
        if (id === active.id) return;
        const target = wallets.find((w) => w.id === id);
        // Web Solana: a switch ends on the normal Home card, not this details subpage.
        // Remembered before switching, so it covers both opening straight away and
        // needing the password first; Telegram's TON Home rules below stay exact.
        if (!telegram) requestHomeAfterSwitch(id);
        void switchWallet(id).then(() => {
          // From TON Home every pick stays there; elsewhere Telegram + private key goes to
          // TON Home's unavailable state; the web's Home landing is the intent above, read on unlock.
          const nav = target ? walletSwitcherNavigation(telegram, target.kind, fromTonHome) : null;
          if (nav) useVela.setState(nav);
        });
      }}
      onAdd={() => {
        setOpen(false);
        onAdd();
      }}
    />
  );
  if (variant === "menu") {
    return (
      <div className="overflow-hidden rounded-card border border-[#e0b86a]/35 bg-surface" data-testid="wallet-switcher">
        {menu}
      </div>
    );
  }
  if (variant === "pill") {
    return (
      <div ref={rootRef} className="relative w-full min-w-0" data-testid="wallet-switcher">
        <button
          type="button"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-label={`Mainnet wallet: ${active.name}. Switch wallet`}
          onClick={() => setOpen((o) => !o)}
          className={`mx-auto flex h-11 max-w-full items-center gap-1.5 rounded-full px-3.5 text-left ${
            open ? "border border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "border border-transparent bg-[#18181B] text-fg"
          }`}
        >
          <span className="truncate text-[15px] font-semibold">{active.name}</span>
          <ChevronDown className={`size-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </button>
        {open ? (
          <div className="absolute top-[calc(100%+8px)] right-0 left-0 z-30 overflow-hidden rounded-2xl border border-white/10 bg-[#18181B] shadow-[0_16px_40px_rgb(0_0_0/0.5)]">
            {menu}
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <div ref={rootRef} className="relative" data-testid="wallet-switcher">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`Mainnet wallet: ${active.name}. Switch wallet`}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-3 rounded-card border border-[#e0b86a]/50 bg-[#e0b86a]/8 px-3 py-2.5 text-left active:bg-[#e0b86a]/15"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-full border border-[#e0b86a]/60 bg-[#15130f] font-mono text-xs font-semibold text-[#e0b86a]">
          {active.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate font-semibold">{active.name}</span>
            <span className="shrink-0 rounded-full border border-[#e0b86a]/60 px-1.5 py-px font-mono text-[9px] font-semibold tracking-widest text-[#e0b86a] uppercase">Mainnet</span>
          </span>
          <span className="block font-mono text-xs text-muted">{shortAddr(active.address)}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-xs text-[#e0b86a]">
          {wallets.length > 1 ? `${wallets.length} wallets` : "Wallets"}
          <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </span>
      </button>
      {open ? <div className="mt-2 overflow-hidden rounded-card border border-[#e0b86a]/35 bg-surface">{menu}</div> : null}
    </div>
  );
}

function WalletMenu({
  wallets,
  active,
  sec,
  full,
  addBlocked,
  quiet,
  onPick,
  onAdd,
}: {
  wallets: MainnetWallet[];
  active: MainnetWallet;
  sec: SecurityState;
  full: boolean;
  addBlocked: boolean;
  quiet: boolean;
  onPick: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <>
      <ul className={quiet ? "divide-y divide-white/10" : "divide-y divide-line"}>
        {wallets.map((w) => {
          const isActive = w.id === active.id;
          return (
            <li key={w.id}>
              <button
                type="button"
                aria-current={isActive}
                onClick={() => onPick(w.id)}
                className="flex min-h-11 w-full items-center gap-3 px-3 py-3 text-left active:bg-white/5"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{w.name}</span>
                  <span className="block font-mono text-xs text-muted">
                    {shortAddr(w.address)} · {w.kind === "mnemonic" ? "phrase" : "private key"}
                  </span>
                  {sec.keyring && sec.waiting.includes(w.address) ? (
                    <span className="mt-0.5 block text-[11px] font-medium text-[#e0b86a]">Needs its old password once</span>
                  ) : null}
                </span>
                {isActive ? (
                  <Check className="size-4 shrink-0 text-[#e0b86a]" aria-label="Active" />
                ) : sec.appUnlocked && !sec.waiting.includes(w.address) ? null : (
                  <Lock className="size-3.5 shrink-0 text-muted" aria-hidden />
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        disabled={full || addBlocked}
        onClick={onAdd}
        className={`flex min-h-11 w-full items-center gap-2 border-t px-3 py-3 text-sm font-semibold text-[#e0b86a] disabled:opacity-40 ${quiet ? "border-white/10" : "border-[#e0b86a]/30"}`}
      >
        <Plus className="size-4" aria-hidden /> Add mainnet wallet
      </button>
      <p className="px-3 pb-3 text-[11px] text-pretty text-muted">
        {full
          ? `Up to ${MAX_MAINNET_WALLETS} mainnet wallets per device. Remove one to add another.`
          : addBlocked
            ? "Unlock first to set your one SolPortal password, then add wallets without a new password."
            : sec.appUnlocked
              ? "One password unlocks all your wallets. Switching needs no password while SolPortal is unlocked."
              : "One password unlocks all your wallets."}
      </p>
    </>
  );
}

/**
 * TON Home's wallet switcher: the same list, in a sheet over TON Home. Closing it (Close,
 * backdrop, or picking the active wallet) navigates nowhere; picking another wallet stays
 * on TON Home either direction. Add is the caller's deliberate hand-off to the add flow.
 */
function useSwitcherState() {
  const [wallets, setWallets] = useState<MainnetWallet[]>([]);
  const [active, setActive] = useState<MainnetWallet | null>(null);
  const [sec, setSec] = useState<SecurityState>({ keyring: false, faceId: false, tgFaceId: false, unlockedByPassword: false, appUnlocked: false, waiting: [] });
  useEffect(() => {
    const sync = () => {
      setWallets(readWallets());
      setActive(readActiveWallet());
      setSec(securityState());
    };
    sync();
    return onSessionChange(sync);
  }, []);
  return { wallets, active, sec };
}

export function TonHomeWalletSwitcherSheet({ onClose, onAdd }: { onClose: () => void; onAdd: () => void }) {
  const { wallets, active, sec } = useSwitcherState();
  return (
    <Overlay label="Switch wallet" surface="plain" onClose={onClose}>
      <h2 className="text-xl font-semibold">Switch wallet</h2>
      <p className="mt-1 mb-4 text-sm text-muted">Your TON wallet stays on Home. Solana is under Assets in More.</p>
      {active ? <WalletSwitcher variant="menu" fromTonHome wallets={wallets} active={active} sec={sec} onAdd={onAdd} onDone={onClose} /> : null}
    </Overlay>
  );
}

/**
 * Web Home's wallet switcher (Joe 2027-01-02): the balance-card name chevron opens
 * this sheet in place, like TON Home — switching never detours through the wallet
 * detail screen. Same list and switchWallet call; closing navigates nowhere, and
 * Add alone hands off to the add flow, which returns Home.
 */
export function HomeWalletSwitcherSheet({ onClose, onAdd }: { onClose: () => void; onAdd: () => void }) {
  const { wallets, active, sec } = useSwitcherState();
  return (
    <Overlay label="Switch wallet" surface="plain" onClose={onClose}>
      <h2 className="text-xl font-semibold">Switch wallet</h2>
      <p className="mt-1 mb-4 text-sm text-muted">Pick a wallet. You stay on Home.</p>
      {active ? <WalletSwitcher variant="menu" wallets={wallets} active={active} sec={sec} onAdd={onAdd} onDone={onClose} /> : null}
    </Overlay>
  );
}
