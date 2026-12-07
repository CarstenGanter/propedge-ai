import { NbaGamedayView } from "@/components/nba/NbaGamedayView";
import { getNbaGamedayData } from "@/lib/nba/gameday";
import { resolveNbaSlateDate } from "@/lib/nba/schedule";
import { todayNbaSlate } from "@/lib/nba/slate";

export const dynamic = "force-dynamic";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export default async function NbaGamedayPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  const params = await searchParams;
  const today = todayNbaSlate();
  let date = params.date && DATE_RE.test(params.date) ? params.date : null;
  if (!date) {
    const resolved = await resolveNbaSlateDate(today);
    date = resolved?.date ?? today;
  }
  const data = await getNbaGamedayData(date, today);
  return <NbaGamedayView data={data} />;
}
