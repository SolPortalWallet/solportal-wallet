// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { hasCurrentTermsAck, saveCurrentTermsAck } from "@/lib/vela/terms-ack";

/**
 * Ack state for an outside-wallet connect surface: null until the device record has
 * been read (nothing may auto-connect on null), then true or false. `accept` saves
 * and verifies the same ack internal mainnet reads.
 */
export function useExternalTerms(): { acked: boolean | null; accept: () => boolean } {
  const [acked, setAcked] = useState<boolean | null>(null);
  useEffect(() => {
    setAcked(hasCurrentTermsAck());
  }, []);
  return {
    acked,
    accept: () => {
      if (!saveCurrentTermsAck()) return false;
      setAcked(true);
      return true;
    },
  };
}
