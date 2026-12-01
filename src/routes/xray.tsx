import { createFileRoute } from "@tanstack/react-router";
import { XrayView } from "@/components/vela/xray-view";

export const Route = createFileRoute("/xray")({
  validateSearch: (search: Record<string, unknown>): { address?: string } =>
    typeof search.address === "string" && search.address.trim() ? { address: search.address.trim() } : {},
  head: () => ({
    meta: [
      { title: "Wallet X-ray · SolPortal" },
      { name: "description", content: "Paste any Solana address and get a read-only safety report card: delegates, spam tokens, empty accounts, and fees." },
    ],
  }),
  component: XrayPage,
});

function XrayPage() {
  const { address } = Route.useSearch();
  return <XrayView initialAddress={address} />;
}
