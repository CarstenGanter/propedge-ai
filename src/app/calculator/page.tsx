import { PageHeader } from "@/components/common";
import { PickemCalculator } from "@/components/PickemCalculator";
import { PromoOptimizerCard } from "@/components/PromoOptimizerCard";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getSettings } from "@/lib/settings";
import { getBankrollRecords } from "@/lib/queries";
import { canonicalLedger } from "@/lib/ledger";
import { summarizeBankroll } from "@/lib/analytics";
import { getTodayCrossSportFlexPool } from "@/lib/prizePicksToday";
import { getTacoProps } from "@/lib/tacoProps";
import { isPlayableLeg } from "@/lib/autoScoutPlan";

export const dynamic = "force-dynamic";

export default async function CalculatorPage() {
  const [settings, bankroll, flexPool, tacoProps] = await Promise.all([
    getSettings(),
    getBankrollRecords(),
    getTodayCrossSportFlexPool().catch(() => null),
    getTacoProps().catch(() => []),
  ]);
  const summary = summarizeBankroll(canonicalLedger(bankroll, "All").entries, settings.bankrollStartingAmount);
  const currentBankroll = summary.currentBankroll > 0 ? summary.currentBankroll : settings.bankrollStartingAmount;
  const todaySharpProbs =
    flexPool?.selection.candidates.filter(isPlayableLeg).slice(0, 5).map((e) => ({
      label: `${e.playerName} ${e.propType}`,
      prob: e.prob,
    })) ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        kicker="Pick'em math & promos"
        title="EV, Worst-Case De-Vig & Promo Optimizer"
        description="Check any PrizePicks, Underdog, or Sleeper leg with Worst-Case De-Vig, exact 5/6-Flex concave Kelly sizing, and Taco Tuesday / Flex Friday Protected Play EV optimization."
      />

      <Tabs defaultValue="ev">
        <TabsList>
          <TabsTrigger value="ev">EV &amp; Flex De-Vig</TabsTrigger>
          <TabsTrigger value="promos">Promo &amp; Taco Optimizer</TabsTrigger>
        </TabsList>

        <TabsContent value="ev" className="mt-4">
          <PickemCalculator defaultBankroll={Math.round(currentBankroll * 100) / 100} />
        </TabsContent>

        <TabsContent value="promos" className="mt-4">
          <PromoOptimizerCard todaySharpProbs={todaySharpProbs} tacoProps={tacoProps} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
