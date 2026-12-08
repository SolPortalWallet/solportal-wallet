// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The vault's wrong-password error, on its own so UI code can recognise it (instanceof) without
 * loading the vault or any key-handling code. vault.ts throws and re-exports this same class.
 */
export class WrongPasswordError extends Error {
  constructor() {
    super("Wrong password");
    this.name = "WrongPasswordError";
  }
}
