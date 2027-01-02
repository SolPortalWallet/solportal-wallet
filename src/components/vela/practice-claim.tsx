// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Practice Claim Links: a simulated seal → copy → claim/take-back demo.
 * No signer, no server, no secret fragment — the copied link is a fixed
 * secret-free demo URL, and balances move only in practice holdings.
 * The mainnet claim page is untouched; this renders only in Practice.
 * Solomon art is the approved claim mail-carrier image, CSS-cropped only.
 */
import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { useVela } from "@/lib/vela/store";
import {
  PRACTICE_CLAIM_BNB,
  PRACTICE_CLAIM_BNB_HONESTY,
  PRACTICE_CLAIM_BONK,
  PRACTICE_CLAIM_BONK_HONESTY,
  PRACTICE_CLAIM_BTC,
  PRACTICE_CLAIM_BTC_HONESTY,
  PRACTICE_CLAIM_ETH,
  PRACTICE_CLAIM_ETH_HONESTY,
  PRACTICE_CLAIM_FEE_PCT,
  PRACTICE_CLAIM_HONESTY,
  PRACTICE_CLAIM_PUMP,
  PRACTICE_CLAIM_PUMP_HONESTY,
  PRACTICE_CLAIM_SOL,
  practiceClaimLink,
  practiceClaimNext,
  type PracticeClaimPhase,
} from "@/lib/vela/practice-pitch";
import { CLAIM_LINKS_SOLOMON_DATA_URL } from "@/lib/vela/claim-solomon-asset";
import { ClaimEnvelope } from "@/components/vela/claim-envelope";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";
import { PageBar } from "@/components/vela/more-ui";
import { copyTextNow } from "@/lib/vela/copy-text";
import { practiceReceiptText } from "@/lib/vela/request-reference";

const FEE_SOL = (PRACTICE_CLAIM_SOL * PRACTICE_CLAIM_FEE_PCT) / 100;
/** Real hash-pinned coin logo files (exact mints), same assets the mainnet stamp overlays. */
const COIN_LOGOS: Partial<Record<"SOL" | "BONK" | "PUMP", string>> = {
  BONK: "/tokens/market/DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263.svg",
  PUMP: "/tokens/market/pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn.svg",
};
const PRACTICE_AMOUNTS = { SOL: PRACTICE_CLAIM_SOL, BONK: PRACTICE_CLAIM_BONK, PUMP: PRACTICE_CLAIM_PUMP } as const;

/** Solomon claim banner: first slide of the Practice Home banners carousel (Joe 2026-12-22). Approved art, crop only, practice words. */
export function PracticeClaimBanner() {
  const setMore = useVela((state) => state.setMore);
  return (
    <button
      type="button"
      data-testid="practice-claim-banner"
      onClick={() => setMore("claim-links")}
      className="relative block aspect-[1000/558] min-h-[11.75rem] w-full overflow-hidden rounded-[1.5rem] bg-[#09090c] text-left ring-1 ring-[#e0b86a]/35 ring-inset focus-visible:ring-2 focus-visible:ring-[#f1d08e] focus-visible:outline-none"
      aria-label="Practice Claim Links. Seal practice SOL in a link. No real money."
    >
      <img
        src={CLAIM_LINKS_SOLOMON_DATA_URL}
        alt=""
        aria-hidden
        width={630}
        height={630}
        loading="lazy"
        draggable={false}
        className="pointer-events-none absolute inset-0 size-full object-cover object-right"
      />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(90deg, rgb(7 7 9 / 0.94) 0%, rgb(7 7 9 / 0.86) 34%, rgb(7 7 9 / 0.45) 52%, transparent 66%)",
        }}
      />
      <span className="relative z-10 flex h-full w-[62%] flex-col justify-center gap-1 py-4 pr-1 pl-5">
        <span className="font-mono text-[11px] leading-none font-bold tracking-[0.18em] text-[#e9c47c] uppercase">
          Practice · Claim Links
        </span>
        <span className="mt-1 block text-[22px] leading-[1.12] font-extrabold tracking-tight text-balance text-white [text-shadow:0_2px_10px_rgb(0_0_0/0.75)]">
          Send SOL by DM
        </span>
        <span className="block text-[16px] leading-snug font-medium text-pretty text-[#f6ead2] [text-shadow:0_1px_8px_rgb(0_0_0/0.7)]">
          Seal it in a link. No address needed. Practice funds only.
        </span>
      </span>
    </button>
  );
}

export function PracticeClaimPage() {
  const phase = useVela((state) => state.practiceClaimPhase);
  const setPhase = useVela((state) => state.setPracticeClaimPhase);
  const applyPracticeClaim = useVela((state) => state.applyPracticeClaim);
  const sol = useVela((state) => state.holdings.SOL ?? 0);
  const bonk = useVela((state) => state.holdings.BONK ?? 0);
  const watching = useVela((state) => Boolean(state.watchAddress));
  const claimLinkToken = useVela((state) => state.claimLinkToken);
  const clearClaimLinkToken = useVela((state) => state.clearClaimLinkToken);
  // Coin-detail Send by link preselects its exact token (BONK/PUMP door
  // must not default to SOL); consumed once below.
  const [solToken, setSolToken] = useState<"SOL" | "BONK" | "PUMP">(() => claimLinkToken === "BONK" ? "BONK" : claimLinkToken === "PUMP" ? "PUMP" : "SOL");
  const [sealedToken, setSealedToken] = useState<"SOL" | "BONK" | "PUMP">("SOL");
  useEffect(() => { if (claimLinkToken) clearClaimLinkToken(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [network, setNetwork] = useState<"solana" | "ethereum" | "bnb" | "btc">(() => claimLinkToken === "ETH" ? "ethereum" : claimLinkToken === "BNB" ? "bnb" : claimLinkToken === "BTC" ? "btc" : "solana");
  const [ethPhase, setEthPhase] = useState<PracticeClaimPhase>("ready");
  const [ethReqPhase, setEthReqPhase] = useState<"none" | "asked" | "paid">("none");
  const [bnbPhase, setBnbPhase] = useState<PracticeClaimPhase>("ready");
  const [bnbReqPhase, setBnbReqPhase] = useState<"none" | "asked" | "paid">("none");
  const [btcPhase, setBtcPhase] = useState<PracticeClaimPhase>("ready");
  const [btcReqPhase, setBtcReqPhase] = useState<"none" | "asked" | "paid">("none");
  const isBnb = network === "bnb";
  const isBtc = network === "btc";
  const evmPhase = isBtc ? btcPhase : isBnb ? bnbPhase : ethPhase;
  const setEvmPhase = isBtc ? setBtcPhase : isBnb ? setBnbPhase : setEthPhase;
  const evmReqPhase = isBtc ? btcReqPhase : isBnb ? bnbReqPhase : ethReqPhase;
  const setEvmReqPhase = isBtc ? setBtcReqPhase : isBnb ? setBnbReqPhase : setEthReqPhase;
  const evmTicker = isBtc ? "BTC" : isBnb ? "BNB" : "ETH";
  const evmAmount = isBtc ? PRACTICE_CLAIM_BTC : isBnb ? PRACTICE_CLAIM_BNB : PRACTICE_CLAIM_ETH;
  const [copied, setCopied] = useState(false);
  const [solReqPhase, setSolReqPhase] = useState<"none" | "asked" | "paid">("none");
  const [solPracticeReceipt, setSolPracticeReceipt] = useState<string | null>(null);
  const [ethPracticeReceipt, setEthPracticeReceipt] = useState<string | null>(null);
  const [bnbPracticeReceipt, setBnbPracticeReceipt] = useState<string | null>(null);
  const [btcPracticeReceipt, setBtcPracticeReceipt] = useState<string | null>(null);
  const [receiptCopied, setReceiptCopied] = useState(false);
  const link = practiceClaimLink(typeof window === "undefined" ? "" : window.location.origin);

  function act(action: "seal" | "claim" | "take-back" | "again") {
    const next: PracticeClaimPhase = practiceClaimNext(phase, action);
    if (next === phase && action !== "again") return;
    if (action === "seal") { setSealedToken(solToken); applyPracticeClaim("seal", solToken); }
    if (action === "claim") applyPracticeClaim("claim", sealedToken);
    if (action === "take-back") applyPracticeClaim("take-back", sealedToken);
    setCopied(false);
    setPhase(next);
  }

  async function copy() {
    const ok = await copyTextNow(link);
    setCopied(ok);
  }

  return (
    <div>
      <PageBar title="Claim Links — practice" />
      <div className="px-5 pt-4 pb-8">
        <div className="mx-auto grid max-w-80 grid-cols-4 rounded-full border border-[#e0b86a]/40 p-1" role="tablist" aria-label="Practice claim network">
          {([["solana", "Solana"], ["ethereum", "Ethereum"], ["bnb", "BNB"], ["btc", "BTC"]] as const).map(([n, label]) => (
            <button key={n} type="button" role="tab" aria-selected={network === n} onClick={() => setNetwork(n)}
              className={`h-10 rounded-full text-sm ${network === n ? "bg-[#e0b86a] font-semibold text-black" : "text-muted"}`}>{label}</button>
          ))}
        </div>
        {network !== "solana" ? (
          <div className="pt-4">
            <p className="font-mono text-[11px] font-bold tracking-[0.18em] text-[#e9c47c] uppercase">Demo · practice funds · no real money</p>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight text-balance">
              {evmPhase === "ready" ? `Seal practice ${evmTicker} in a link` : evmPhase === "sealed" ? "Sealed. Send it by private DM." : evmPhase === "claimed" ? "Claimed into your practice wallet" : "Taken back to your practice wallet"}
            </h2>
            <div className="mt-4 rounded-card border border-[#e0b86a]/35 bg-[#09090c] p-4">
              <ClaimEnvelope state={evmPhase === "sealed" ? "sealed" : evmPhase === "claimed" ? "opened" : evmPhase === "taken-back" ? "recalled" : "open"} className="w-40 max-w-full" />
              <p className="mt-2 text-sm font-semibold tabular-nums">{evmAmount} practice {evmTicker}
                <span className="block text-xs font-medium text-muted">{isBtc ? `no SolPortal fee · receiver gets the full ${evmAmount} plus unused miner-fee reserve, after confirmation` : `+ 0.5% fee on top, simulated · receiver gets the full ${evmAmount} plus unused gas reserve`}</span>
              </p>
            </div>
            <p className="mt-4 text-sm leading-relaxed text-pretty text-muted">{isBtc ? PRACTICE_CLAIM_BTC_HONESTY : isBnb ? PRACTICE_CLAIM_BNB_HONESTY : PRACTICE_CLAIM_ETH_HONESTY}</p>
            {evmPhase === "sealed" ? (
              <div className="mt-4 rounded-card border border-line bg-surface p-4">
                <p className="text-xs font-semibold tracking-wide text-muted uppercase">Practice link — no secret in it</p>
                <p className="mt-1 font-mono text-sm break-all">{link}</p>
                <div className="mt-3"><PrimaryButton onClick={() => void copy()}>{copied ? "PRACTICE link copied" : "Copy PRACTICE link"}</PrimaryButton></div>
              </div>
            ) : null}
            <div className="mt-4 flex flex-col gap-2">
              {evmPhase === "ready" ? <PrimaryButton onClick={() => setEvmPhase("sealed")}>Seal {evmAmount} practice {evmTicker}</PrimaryButton>
                : evmPhase === "sealed" ? (<>
                    <PrimaryButton onClick={() => setEvmPhase("claimed")}>Claim into practice wallet</PrimaryButton>
                    <GhostButton onClick={() => setEvmPhase("taken-back")}>Take it back</GhostButton>
                  </>)
                : <PrimaryButton onClick={() => setEvmPhase("ready")}>Seal another practice {evmTicker} link</PrimaryButton>}
            </div>
            <div className="mt-5 rounded-card border border-[#e0b86a]/35 bg-[#09090c] p-4" data-testid={network === "ethereum" ? "practice-eth-request-receipt" : network === "bnb" ? "practice-bnb-request-receipt" : network === "btc" ? "practice-btc-request-receipt" : undefined}>
              <p className="text-sm font-semibold">Request practice {evmTicker}</p>
              <p className="mt-1 text-sm text-pretty text-muted">
                {evmReqPhase === "none" ? isBtc ? "Ask for BTC by link. On mainnet the first share tap adds a reference inside the link, and the payer gets a receipt that matches it. They seal it and DM it back, or pay your Bitcoin address directly. Mainnet caps: 0.00005–0.002 BTC; seal 0.5 SOL of value, direct 1 SOL of value, no SolPortal fee." : isBnb ? "Ask for BNB by link. On mainnet the first share tap adds a reference inside the link, and the payer gets a receipt that matches it. They seal it and DM it back, or pay your BNB Chain address directly. Mainnet caps: 0.001–0.2 BNB; seal 0.5 SOL of value, direct 1 SOL of value." : "Ask for ETH by link. On mainnet the first share tap adds a reference inside the link, and the payer gets a receipt that matches it. They seal it and DM it back, or pay your address directly. Mainnet caps: 0.001–0.04 ETH; seal 0.5 SOL of value, direct 1 SOL of value."
                : evmReqPhase === "asked" ? network === "ethereum" || network === "bnb" || network === "btc" ? "PRACTICE request made with a simulated reference — no secret in it, safe to post. Simulated payer next." : "Practice request made — no secret in it, safe to post. Simulated payer next."
                : network === "ethereum" || network === "bnb" || network === "btc" ? "PRACTICE request paid, simulated. Nothing broadcast. The receipt below is watermarked and can never pass as a real one." : "Practice request paid, simulated. Nothing broadcast."}
              </p>
              {evmReqPhase === "paid" && (network === "ethereum" ? ethPracticeReceipt : network === "bnb" ? bnbPracticeReceipt : network === "btc" ? btcPracticeReceipt : null) ? (
                <>
                  <pre className="mt-3 overflow-x-auto rounded-control border border-line bg-surface p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">{network === "ethereum" ? ethPracticeReceipt : network === "bnb" ? bnbPracticeReceipt : btcPracticeReceipt}</pre>
                  <div className="mt-3">
                    <PrimaryButton onClick={() => void copyTextNow((network === "ethereum" ? ethPracticeReceipt : network === "bnb" ? bnbPracticeReceipt : btcPracticeReceipt)!).then(setReceiptCopied)}>
                      {receiptCopied ? "PRACTICE receipt copied" : "Copy PRACTICE receipt"}
                    </PrimaryButton>
                  </div>
                </>
              ) : null}
              <div className="mt-3 flex flex-col gap-2">
                {evmReqPhase === "none" ? <PrimaryButton onClick={() => setEvmReqPhase("asked")}>Request {evmAmount} practice {evmTicker}</PrimaryButton>
                : evmReqPhase === "asked" ? <PrimaryButton onClick={() => { if (network === "ethereum") { setEthPracticeReceipt(practiceReceiptText(String(PRACTICE_CLAIM_ETH), "ETH", Date.now())); setReceiptCopied(false); } if (network === "bnb") { setBnbPracticeReceipt(practiceReceiptText(String(PRACTICE_CLAIM_BNB), "BNB", Date.now())); setReceiptCopied(false); } if (network === "btc") { setBtcPracticeReceipt(practiceReceiptText(String(PRACTICE_CLAIM_BTC), "BTC", Date.now())); setReceiptCopied(false); } setEvmReqPhase("paid"); }}>Simulate payer sealing it back</PrimaryButton>
                : <GhostButton onClick={() => { setEvmReqPhase("none"); if (network === "ethereum") setEthPracticeReceipt(null); if (network === "bnb") setBnbPracticeReceipt(null); if (network === "btc") setBtcPracticeReceipt(null); }}>Request again</GhostButton>}
              </div>
            </div>
            <p className="mt-3 text-xs text-pretty text-muted">Simulated on this device: no signer, no server, nothing broadcasts. The real {evmTicker} Claim Links page is on mainnet.</p>
          </div>
        ) : (<>
        <p className="font-mono text-[11px] font-bold tracking-[0.18em] text-[#e9c47c] uppercase">
          Demo · practice funds · no real money
        </p>
        <div className="mt-3 flex items-center gap-2 text-sm" role="radiogroup" aria-label="Practice token">
          {(["SOL", "BONK", "PUMP"] as const).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={solToken === t} disabled={phase !== "ready"}
              onClick={() => setSolToken(t)}
              className={solToken === t ? "font-semibold text-[#f3e3bd] underline decoration-[#e0b86a] underline-offset-4 disabled:opacity-60" : "text-muted disabled:opacity-60"}>
              {COIN_LOGOS[t] ? <img src={COIN_LOGOS[t]} alt="" aria-hidden className="mr-1 inline size-4 rounded-full align-[-2px]" /> : null}{t}
            </button>
          ))}
        </div>
        <h2 className="mt-2 text-2xl font-semibold tracking-tight text-balance">
          {phase === "ready"
            ? `Seal practice ${solToken} in a link`
            : phase === "sealed"
              ? "Sealed. Send it by private DM."
              : phase === "claimed"
                ? "Claimed into your practice wallet"
                : "Taken back to your practice wallet"}
        </h2>

        <div className="relative mt-4 overflow-hidden rounded-card border border-[#e0b86a]/35 bg-[#09090c]">
          <img
            src={CLAIM_LINKS_SOLOMON_DATA_URL}
            alt=""
            aria-hidden
            width={630}
            height={630}
            draggable={false}
            className="pointer-events-none absolute inset-y-0 right-0 h-full w-1/2 object-cover object-right opacity-90"
          />
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0"
            style={{ background: "linear-gradient(90deg, rgb(7 7 9 / 0.96) 0%, rgb(7 7 9 / 0.82) 46%, transparent 78%)" }}
          />
          <div className="relative w-[68%] p-4">
            <ClaimEnvelope
              state={phase === "sealed" ? "sealed" : phase === "claimed" ? "opened" : phase === "taken-back" ? "recalled" : "open"}
              className="w-40 max-w-full"
            />
            <p className="mt-2 text-sm font-semibold tabular-nums">
              {`${PRACTICE_AMOUNTS[solToken].toLocaleString("en-US")} practice ${solToken}`}
              <span className="block text-xs font-medium text-muted">
                {solToken === "SOL"
                  ? `+ ${FEE_SOL.toFixed(4)} SOL fee on top, simulated · receiver gets the full ${PRACTICE_CLAIM_SOL}`
                  : `+ ${(PRACTICE_AMOUNTS[solToken] * PRACTICE_CLAIM_FEE_PCT / 100).toLocaleString("en-US")} ${solToken} fee on top, simulated · receiver gets the full ${PRACTICE_AMOUNTS[solToken].toLocaleString("en-US")} and needs no SOL`}
              </span>
            </p>
            <p className="mt-1 text-xs text-muted tabular-nums">Practice balance: {solToken === "BONK" ? `${bonk.toLocaleString("en-US")} BONK` : solToken === "PUMP" ? "simulated PUMP, no balance needed" : `${sol.toFixed(4)} SOL`}</p>
          </div>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-pretty text-muted">{solToken === "BONK" ? PRACTICE_CLAIM_BONK_HONESTY : solToken === "PUMP" ? PRACTICE_CLAIM_PUMP_HONESTY : PRACTICE_CLAIM_HONESTY}</p>

        {phase === "sealed" ? (
          <div className="mt-4 rounded-card border border-line bg-surface p-4">
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Practice link — no secret in it</p>
            <p className="mt-1 font-mono text-sm break-all">{link}</p>
            <div className="mt-3">
              <PrimaryButton onClick={() => void copy()}>
                {copied ? <Check className="mr-1.5 size-4" aria-hidden /> : <Copy className="mr-1.5 size-4" aria-hidden />}
                {copied ? "PRACTICE link copied" : "Copy PRACTICE link"}
              </PrimaryButton>
            </div>
            <p className="mt-2 text-xs text-muted" role="status" aria-live="polite">
              {copied ? "Copied. This demo link holds no money and no secret." : "Anyone with a real claim link can claim it — private DM only."}
            </p>
          </div>
        ) : null}

        <div className="mt-4 flex flex-col gap-2">
          {phase === "ready" ? (
            <PrimaryButton disabled={watching || (solToken === "BONK" ? bonk < PRACTICE_CLAIM_BONK * 1.005 : solToken === "PUMP" ? false : sol < PRACTICE_CLAIM_SOL + FEE_SOL)} onClick={() => act("seal")}>
              Seal {PRACTICE_AMOUNTS[solToken].toLocaleString("en-US")} practice {solToken}
            </PrimaryButton>
          ) : phase === "sealed" ? (
            <>
              <PrimaryButton onClick={() => act("claim")}>Claim into practice wallet</PrimaryButton>
              <GhostButton onClick={() => act("take-back")}>Take it back</GhostButton>
            </>
          ) : (
            <PrimaryButton onClick={() => act("again")}>Seal another practice link</PrimaryButton>
          )}
        </div>
        <div className="mt-5 rounded-card border border-[#e0b86a]/35 bg-[#09090c] p-4" data-testid="practice-request-receipt">
          <p className="text-sm font-semibold">Request practice {solToken}</p>
          <p className="mt-1 text-sm text-pretty text-muted">
            {solReqPhase === "none"
              ? `Ask for ${solToken} by link. On mainnet the first share tap adds a reference inside the link, and the payer gets a receipt that matches it.`
              : solReqPhase === "asked"
                ? "PRACTICE request made with a simulated reference — no secret in it, safe to post. Simulated payer next."
                : "PRACTICE request paid, simulated. Nothing broadcast. The receipt below is watermarked and can never pass as a real one."}
          </p>
          {solReqPhase === "paid" && solPracticeReceipt ? (
            <>
              <pre className="mt-3 overflow-x-auto rounded-control border border-line bg-surface p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">{solPracticeReceipt}</pre>
              <div className="mt-3">
                <PrimaryButton onClick={() => void copyTextNow(solPracticeReceipt).then(setReceiptCopied)}>
                  {receiptCopied ? "PRACTICE receipt copied" : "Copy PRACTICE receipt"}
                </PrimaryButton>
              </div>
            </>
          ) : null}
          <div className="mt-3 flex flex-col gap-2">
            {solReqPhase === "none" ? <PrimaryButton onClick={() => setSolReqPhase("asked")}>Request {PRACTICE_AMOUNTS[solToken].toLocaleString("en-US")} practice {solToken}</PrimaryButton>
            : solReqPhase === "asked" ? <PrimaryButton onClick={() => { setSolPracticeReceipt(practiceReceiptText(String(PRACTICE_AMOUNTS[solToken]), solToken, Date.now())); setReceiptCopied(false); setSolReqPhase("paid"); }}>Simulate payer sealing it back</PrimaryButton>
            : <GhostButton onClick={() => { setSolReqPhase("none"); setSolPracticeReceipt(null); }}>Request again</GhostButton>}
          </div>
        </div>
        {watching ? <p className="mt-3 text-sm text-muted">View only — switch to your practice wallet to seal a demo link.</p> : null}
        {!watching && phase === "ready" && sol < PRACTICE_CLAIM_SOL + FEE_SOL ? (
          <p className="mt-3 text-sm text-muted">Not enough practice SOL. Reset the demo in More to restore practice funds.</p>
        ) : null}
        <p className="mt-3 text-xs text-pretty text-muted">
          Simulated on this device: no signer, no server, nothing broadcasts. The real Claim Links page is on mainnet.
        </p>
        </>)}
      </div>
    </div>
  );
}
