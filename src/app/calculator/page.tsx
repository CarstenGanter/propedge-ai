import { PageHeader } from "@/components/common";
import { PickemCalculator } from "@/components/PickemCalculator";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export default async function CalculatorPage() {
  const settings = await getSettings();
  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Pick'em math"
        title="EV & Power De-Vig Calculator"
        description="Test any Underdog, PrizePicks, or Sleeper leg against sharp sportsbook odds using PropEdge's exact power-method de-vig, +2% EV cushion, and Quarter-Kelly bankroll sizing."
      />
      <PickemCalculator defaultBankroll={settings.bankrollStartingAmount} />
    </div>
  );
}
