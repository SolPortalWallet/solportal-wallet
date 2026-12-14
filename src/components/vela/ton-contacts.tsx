// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { BookUser, Pencil, Trash2 } from "lucide-react";
import { checkTonRecipient } from "@/lib/vela/ton-send";
import {
  deleteTonContact, onTonContactsChange, readTonContacts, saveTonContact,
  tonContactFor, type TonContact,
} from "@/lib/vela/ton-contacts";
import { PageBar } from "@/components/vela/more-ui";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";
import { CopyAddressButton, PasteAddressButton, PublicAddress } from "@/components/vela/address-actions";

export function useTonContacts(): TonContact[] {
  const [book, setBook] = useState<TonContact[]>([]);
  useEffect(() => {
    const read = () => setBook(readTonContacts());
    read();
    return onTonContactsChange(read);
  }, []);
  return book;
}

const panel = "rounded-card border-2 border-[#e0b86a]/55 bg-[linear-gradient(135deg,#1d1a14_0%,#15130f_55%,#262014_100%)] p-4 shadow-[0_10px_30px_-18px_rgb(224_184_106/0.7)]";

/** Saved names never replace the address: every choice shows the full friendly form. */
export function TonContactPicker({ onPick }: { onPick: (address: string) => void }) {
  const book = useTonContacts();
  if (!book.length) return null;
  return (
    <details className="mt-3 rounded-card border-2 border-[#e0b86a]/45 bg-surface" data-testid="ton-contact-picker">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 text-sm font-bold">
        <BookUser className="size-4 text-[#e0b86a]" aria-hidden /> Saved contacts
      </summary>
      <ul className="divide-y divide-line border-t border-line">
        {book.map((c) => (
          <li key={c.address}>
            <div className="flex items-start gap-2 px-3 py-2">
              <button type="button" className="min-h-12 min-w-0 flex-1 text-left active:bg-white/5" onClick={() => onPick(c.address)}>
                <span className="block text-sm font-bold">{c.name}</span>
                <span className="block font-mono text-[10px] break-all text-muted">{c.address}</span>
              </button>
              <CopyAddressButton address={c.address} label="contact address" />
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function TonContactLabel({ address }: { address: string }) {
  const contact = tonContactFor(useTonContacts(), address);
  return contact ? <span className="mb-1 block text-sm font-bold text-[#e0b86a]">{contact.name} · saved contact</span> : null;
}

export default function TonContactsPage() {
  const book = useTonContacts();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function save() {
    const check = checkTonRecipient(address);
    if (!check.ok) return setError(check.error);
    if (!name.trim()) return setError("Give this contact a name.");
    if (!saveTonContact(check.address, name)) return setError("Couldn't save that contact.");
    setError(null); setNotice("Contact saved on this device."); setName(""); setAddress("");
  }

  return (
    <>
      <PageBar title="TON contacts" />
      <div className="px-4 pb-10" data-testid="ton-contacts-page">
        <div className={`${panel} mt-4 flex gap-3`}>
          <img src="/more-art/wallets.webp" alt="" aria-hidden className="size-16 shrink-0 rounded-2xl object-cover" />
          <div>
            <h2 className="text-lg font-extrabold">People you send GRAM to</h2>
            <p className="mt-1 text-sm text-pretty text-muted">Names and public addresses stay only on this device. No server copy, tracking, keys, comments or memos.</p>
          </div>
        </div>

        <div className={`${panel} mt-4`}>
          <label className="block text-xs font-bold text-muted" htmlFor="ton-contact-name">Name</label>
          <input id="ton-contact-name" autoComplete="off" maxLength={32} value={name} onChange={(e) => setName(e.target.value)} placeholder="Mom" className="mt-1 h-11 w-full rounded-control border border-line bg-bg px-3" />
          <div className="mt-3 flex items-center justify-between gap-3"><label className="text-xs font-bold text-muted" htmlFor="ton-contact-address">Full TON address</label><PasteAddressButton onPaste={(v) => { setAddress(v); setError(null); }} onError={setError} /></div>
          <input id="ton-contact-address" autoComplete="off" autoCapitalize="none" spellCheck={false} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="UQ… or EQ…" className="mt-1 h-11 w-full rounded-control border border-line bg-bg px-3 font-mono text-xs" />
          <p className="mt-2 text-xs text-pretty text-muted">A name can be wrong or copied. Always check the full address again on the send review.</p>
          {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
          {notice ? <p className="mt-3 text-sm text-[#e0b86a]">{notice}</p> : null}
          <PrimaryButton className="mt-4" onClick={save}>Save contact</PrimaryButton>
        </div>

        {book.length ? (
          <ul className="mt-4 space-y-3">
            {book.map((c) => (
              <li key={c.address} className={panel}>
                <p className="font-extrabold">{c.name}</p>
                <PublicAddress address={c.address} label="contact address" className="mt-1" />
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <GhostButton onClick={() => { setName(c.name); setAddress(c.address); setNotice(null); setError(null); }}>
                    <Pencil className="mr-1 size-4" aria-hidden /> Edit
                  </GhostButton>
                  <GhostButton onClick={() => { deleteTonContact(c.address); setNotice("Contact deleted."); }}>
                    <Trash2 className="mr-1 size-4" aria-hidden /> Delete
                  </GhostButton>
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="mt-5 text-sm text-muted">No TON contacts yet.</p>}
      </div>
    </>
  );
}
