import { ParlayBuilder } from "@/components/ParlayBuilder";
import { ParlaysList } from "@/components/ParlaysList";
import { TeamParlayBuilder } from "@/components/TeamParlayBuilder";
import { TeamParlaysList } from "@/components/TeamParlaysList";
import { CrossSportFlexBuilderCard } from "@/components/CrossSportFlexBuilderCard";
import { PageHeader, SectionHeading } from "@/components/common";
import {
  getBankrollRecords,
  getParlays,
  getPicksForParlayBuilder,
  getTeamParlays,
  getTeamPicksForParlayBuilder,
} from "@/lib/queries";
import { getTodayCrossSportFlexPool } from "@/lib/prizePicksToday";
import { summarizeBankroll } from "@/lib/analytics";
import { canonicalLedger } from "@/lib/ledger";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export default async function ParlaysPage({
  searchParams,
}: {
  searchParams: Promise<{ legs?: string; mult?: string; date?: string }>;
}) {
  const params = await searchParams;
  const initialSelected = (params.legs ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const initialMultiplier = params.mult != null && Number.isFinite(Number(params.mult)) ? Number(params.mult) : undefined;
  const slateDate = params.date && DATE_RE.test(params.date) ? params.date : undefined;

  const [picks, parlays, teamPicks, teamParlays, settings, bankroll, flexPool] = await Promise.all([
    getPicksForParlayBuilder({ includeDate: slateDate }),
    getParlays(),
    getTeamPicksForParlayBuilder(),
    getTeamParlays(),
    getSettings(),
    getBankrollRecords(),
    getTodayCrossSportFlexPool(),
  ]);
  const bankrollSummary = summarizeBankroll(canonicalLedger(bankroll, "All").entries, settings.bankrollStartingAmount);

  return (
    <div className="space-y-10">
      <PageHeader
        kicker="Slips & parlays"
        title="Parlay Builder"
        description={
          <>
            Combine picks into a parlay. Player-prop parlays use a manual payout multiplier; team
            (moneyline) parlays compute the payout from each team&apos;s price. Correlation warnings help
            you avoid over-concentrated risk. Parlays are high variance.
          </>
        }
      />

      <CrossSportFlexBuilderCard
        today={flexPool.today}
        candidates={flexPool.selection.candidates}
        initialSelectedIds={flexPool.selection.selected.map((e) => e.propId)}
        totalScannedProps={flexPool.totalScannedProps}
        scannedPropsBySport={flexPool.scannedPropsBySport}
        currentBankroll={bankrollSummary.currentBankroll}
        defaultStake={settings.defaultStake}
      />

      <section className="space-y-4">
        <SectionHeading
          title="Player prop parlays"
          description="Combine Over/Under props. Enter the payout multiplier manually."
        />
        <ParlayBuilder
          picks={picks}
          defaultStake={settings.defaultStake}
          initialSelected={initialSelected}
          initialMultiplier={initialMultiplier}
          date={slateDate}
        />
        <div className="space-y-3">
          <SectionHeading title="Your prop parlays" description="Settled automatically as their legs settle." />
          <ParlaysList parlays={parlays} />
        </div>
      </section>

      <CrossSportFlexBuilderCard
        today={flexPool.today}
        candidates={flexPool.selection.candidates}
        initialSelectedIds={flexPool.selection.selected.map((e) => e.propId)}
        totalScannedProps={flexPool.totalScannedProps}
        scannedPropsBySport={flexPool.scannedPropsBySport}
        currentBankroll={bankrollSummary.currentBankroll}
        defaultStake={settings.defaultStake}
      />

      <section className="space-y-4">
        <SectionHeading
          title="Team parlays (game winners)"
          description="Pick multiple teams to win — the combined moneyline odds and payout are computed from each team's price."
        />
        <TeamParlayBuilder picks={teamPicks} defaultStake={settings.defaultStake} />
        <div className="space-y-3">
          <SectionHeading title="Your team parlays" description="Settled automatically as each game finishes." />
          <TeamParlaysList parlays={teamParlays} />
        </div>
      </section>
    </div>
  );
}
