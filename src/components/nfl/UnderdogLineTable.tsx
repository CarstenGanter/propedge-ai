"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, ClipboardList, Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { setUnderdogAvailability, setUnderdogLines, type UnderdogLineEntry } from "@/server/actions/picks";
import { cn } from "@/lib/utils/cn";
import type { SerializedPick } from "@/lib/dto";
import {
  boardTier,
  boardVerdict,
  CURVE_PRICE_LABEL,
  isEnteredPayout,
  pickBreakEven,
  PRIZEPICKS_FIVE_FLEX_BAR,
  PRIZEPICKS_LEG_BAR,
  STANDARD_PICK_PAYOUT,
  valueVerdict,
  VALUE_MARGIN,
  type BoardTier,
} from "@/lib/analysis/pickemMath";

const TIER_ORDER: Record<BoardTier["tier"], number> = { playable: 0, candidate: 1, pass: 2 };
const TIER_TITLE: Record<BoardTier["tier"], string> = {
  playable: "Playable — +EV at the payout entered",
  candidate: "Candidates — enter Underdog's payout to judge them (curve-priced picks stop here)",
  pass: "Pass / no edge",
};

/** The board's tier for a pick, from its saved line and payout (boardTier). */
function tierOf(p: SerializedPick): BoardTier {
  return boardTier({
    books: p.marketProb,
    payout: p.prop.underdogPickMultiplier,
    reliable: p.prop.marketReliable,
    priced: p.prop.underdogRead?.priced,
    source: p.prop.marketSource,
    direction: p.prop.direction,
    underdogLine: p.prop.underdogLine,
    booksLine: p.prop.marketLine ?? p.prop.line,
  });
}

/**
 * Enter the whole slate's pick'em lines at once. Scoring a pick against the
 * sportsbook consensus instead of the number Underdog/PrizePicks actually posts
 * is the difference between a real edge and a guess, and entering them one pick
 * at a time was slow enough that it never happened.
 */
export function UnderdogLineTable({ picks }: { picks: SerializedPick[] }) {
  const router = useRouter();
  // Default open: entering / checking pick'em lines and PrizePicks edges is the highest-EV step on gameday.
  const [open, setOpen] = React.useState(true);
  const [pending, startTransition] = React.useTransition();
  const [msg, setMsg] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState<Record<string, string>>(() =>
    Object.fromEntries(picks.map((p) => [p.id, p.prop.underdogLine?.toString() ?? ""])),
  );
  const [tagDraft, setTagDraft] = React.useState<Record<string, string>>(() =>
    Object.fromEntries(picks.map((p) => [p.id, p.prop.underdogPickMultiplier?.toString() ?? ""])),
  );
  // Which rows the user has typed into since the last save. useState's lazy
  // initializer above only runs on mount, so without this, a line the feed
  // fills in after a later Fetch (or that another tab saved) would silently
  // stay blank on screen — the input never resyncs with fresh server data on
  // its own. Untouched rows resync every time `picks` changes; a row the user
  // is mid-edit on is left alone so a refresh can't eat an unsaved keystroke.
  const touchedLine = React.useRef<Set<string>>(new Set());
  const touchedTag = React.useRef<Set<string>>(new Set());
  React.useEffect(() => {
    setDraft((prev) => {
      const next = { ...prev };
      for (const p of picks) if (!touchedLine.current.has(p.id)) next[p.id] = p.prop.underdogLine?.toString() ?? "";
      return next;
    });
    setTagDraft((prev) => {
      const next = { ...prev };
      for (const p of picks) if (!touchedTag.current.has(p.id)) next[p.id] = p.prop.underdogPickMultiplier?.toString() ?? "";
      return next;
    });
  }, [picks]);

  const entered = picks.filter((p) => p.prop.underdogLine != null).length;
  // Grouped by the saved line and payout, so a row doesn't jump while you type.
  const tiered = picks.map((p) => ({ p, t: tierOf(p) })).sort((a, b) => TIER_ORDER[a.t.tier] - TIER_ORDER[b.t.tier]);
  const tierCount = (tier: BoardTier["tier"]) => tiered.filter((x) => x.t.tier === tier).length;
  const [showPass, setShowPass] = React.useState(false);
  const [ppMode, setPpMode] = React.useState<"flex5" | "power5">("flex5");
  const absent = picks.filter((p) => p.prop.underdogAvailable === false).length;
  const ppBar = ppMode === "flex5" ? PRIZEPICKS_FIVE_FLEX_BAR : PRIZEPICKS_LEG_BAR;
  const ppVal = (pp: NonNullable<SerializedPick["prop"]["prizePicks"]>) => (ppMode === "flex5" ? pp.flexValue : pp.value);
  // Surface reliable PrizePicks fixed-multiplier +EV lines directly so they never hide under Underdog's Pass tier.
  const prizePicksEdges = picks.filter((p) => {
    const pp = p.prop.prizePicks;
    return pp != null && p.prop.marketReliable !== false && pp.priced && valueVerdict(ppVal(pp)) === "edge";
  });

  function markAvailability(pickId: string, available: boolean | null) {
    setMsg(null);
    startTransition(async () => {
      await setUnderdogAvailability([pickId], available);
      router.refresh();
    });
  }

  function save() {
    const entries: UnderdogLineEntry[] = [];
    for (const p of picks) {
      const entry: UnderdogLineEntry = { pickId: p.id };
      const raw = (draft[p.id] ?? "").trim();
      const line = raw === "" ? null : Number(raw);
      if ((raw === "" || Number.isFinite(line)) && line !== (p.prop.underdogLine ?? null)) entry.line = line;
      const rawTag = (tagDraft[p.id] ?? "").trim();
      const tag = rawTag === "" ? null : Number(rawTag);
      // Absolute per-pick payouts only: 1.0x or less can't win money (isEnteredPayout).
      const tagValid = rawTag === "" || isEnteredPayout(tag);
      if (tagValid && tag !== (p.prop.underdogPickMultiplier ?? null)) entry.pickMultiplier = tag;
      if (entry.line !== undefined || entry.pickMultiplier !== undefined) entries.push(entry);
    }
    if (entries.length === 0) {
      setMsg("No changes to save.");
      return;
    }
    setMsg(null);
    startTransition(async () => {
      const r = await setUnderdogLines(entries);
      // Saved rows are server-confirmed now, so let the next refresh resync
      // them like any other row instead of treating them as still mid-edit.
      for (const e of entries) {
        if (e.line !== undefined) touchedLine.current.delete(e.pickId);
        if (e.pickMultiplier !== undefined) touchedTag.current.delete(e.pickId);
      }
      setMsg(
        `Saved ${r.updated} pick${r.updated === 1 ? "" : "s"}.` +
          (r.failed ? ` ${r.failed} failed.` : ""),
      );
      router.refresh();
    });
  }

  if (picks.length === 0) return null;

  return (
    <Card>
      <CardHeader>
        <button onClick={() => setOpen((v) => !v)} className="flex w-full items-start justify-between gap-3 text-left">
          <div>
            <CardTitle className="flex flex-wrap items-center gap-2">
              <ClipboardList className="h-4 w-4 text-success" />
              <span>Pick&apos;em Line &amp; Payout Pricing Board</span>
              {tierCount("playable") > 0 && (
                <span className="rounded-full border border-success/30 bg-success/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-success">
                  {tierCount("playable")} Underdog +EV
                </span>
              )}
              {prizePicksEdges.length > 0 && (
                <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                  {prizePicksEdges.length} PrizePicks +EV
                </span>
              )}
            </CardTitle>
            <CardDescription className="mt-1">
              {entered} of {picks.length} picks have Underdog lines loaded. Enter Underdog payouts to test exact-line edge; PrizePicks fixed-payout edges highlight automatically.
              {absent > 0 && (
                <>
                  {" "}
                  <span className="text-warning">
                    {absent} marked not on Underdog
                  </span>{" "}
                  and excluded from slips.
                </>
              )}
            </CardDescription>
          </div>
          <ChevronDown className={cn("mt-1 h-4 w-4 shrink-0 transition-transform", open && "rotate-180")} />
        </button>
      </CardHeader>
      {open && (
        <CardContent className="space-y-4">
          {prizePicksEdges.length > 0 && (
            <div className="rounded-xl border border-success/30 bg-success/[0.07] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-success">
                  PrizePicks {ppMode === "flex5" ? "5-Flex" : "5-Power"} +EV Spotlight (clears {(ppBar * 100).toFixed(2)}% bar by +2%+)
                </p>
                <div className="flex items-center gap-1 text-[11px]">
                  {(["flex5", "power5"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setPpMode(m)}
                      className={cn(
                        "rounded border px-2 py-0.5 font-mono transition-colors",
                        ppMode === m
                          ? "border-success/50 bg-success/20 text-foreground"
                          : "border-border text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {m === "flex5" ? "5-Flex (54.3%)" : "5-Power (54.9%)"}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                {prizePicksEdges.map((p) => {
                  const pp = p.prop.prizePicks!;
                  const evPct = (ppVal(pp) - 1) * 100;
                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-success/20 bg-background/80 px-3 py-2 text-xs tabular-nums"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-foreground">{p.prop.playerName}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {pp.direction === "OVER" ? "More" : "Less"} {pp.line} {p.prop.propType} ·{" "}
                          <span className={pp.source === "EXACT_LINE" ? "text-success" : "text-warning"}>
                            {pp.source === "EXACT_LINE" ? "3-Book Exact" : "Curve"}
                          </span>
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono">
                        <div className="font-semibold text-success">{(pp.prob * 100).toFixed(1)}%</div>
                        <div className="text-[10px] text-emerald-300">+{evPct.toFixed(1)}% EV</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border/60 text-left text-xs text-muted-foreground">
                  <th className="pb-2 pr-3 font-medium">Player</th>
                  <th className="pb-2 pr-3 font-medium">Pick</th>
                  <th className="pb-2 pr-3 text-right font-medium">Book line</th>
                  <th className="pb-2 pr-3 text-right font-medium">Your line</th>
                  <th className="pb-2 pr-3 text-right font-medium">Edge</th>
                  <th className="pb-2 pr-3 text-right font-medium" title={`What Underdog pays for the side shown under Pick — Higher and Lower pay differently, so enter the one for that side (e.g. 1.71). Blank = unpriced: never green until it is entered. Entering it fixes the pick to that side.`}>Payout</th>
                  <th className="pb-2 pr-3 text-right font-medium" title="Hit rate this pick needs to be worth its payout: 1 ÷ payout.">Needs</th>
                  <th className="pb-2 pr-3 text-right font-medium" title="The sportsbooks' own no-vig probability for this side at your line. Green when it beats Needs.">Books</th>
                  <th
                    className="pb-2 pr-3 text-right font-medium"
                    title={`PrizePicks' line from the feed, and the books' probability for the side they favour there. Click to toggle 5-Flex (${(PRIZEPICKS_FIVE_FLEX_BAR * 100).toFixed(2)}% bar) vs 5-Power (${(PRIZEPICKS_LEG_BAR * 100).toFixed(2)}% bar).`}
                  >
                    <button
                      type="button"
                      onClick={() => setPpMode((m) => (m === "flex5" ? "power5" : "flex5"))}
                      className="cursor-pointer underline decoration-dotted underline-offset-4 hover:text-foreground"
                    >
                      PP ({ppMode === "flex5" ? "5-Flex" : "5-Pwr"})
                    </button>
                  </th>
                  <th className="pb-2 text-right font-medium">On Underdog?</th>
                </tr>
              </thead>
              <tbody>
                {tiered.map(({ p, t }, i) => {
                  const header =
                    i === 0 || tiered[i - 1].t.tier !== t.tier ? (
                      <tr className="border-b border-border/60">
                        <td colSpan={10} className="pb-1 pt-3 text-xs font-medium text-foreground/80">
                          {TIER_TITLE[t.tier]} ({tierCount(t.tier)})
                          {t.tier === "pass" && (
                            <button type="button" onClick={() => setShowPass((v) => !v)} className="ml-2 cursor-pointer text-muted-foreground underline underline-offset-2 hover:text-foreground">
                              {showPass ? "hide" : "show"}
                            </button>
                          )}
                        </td>
                      </tr>
                    ) : null;
                  if (t.tier === "pass" && !showPass) return <React.Fragment key={p.id}>{header}</React.Fragment>;
                  const raw = (draft[p.id] ?? "").trim();
                  const typed = raw === "" ? null : Number(raw);
                  const reference = p.prop.marketLine ?? p.prop.line;
                  const liveEdge =
                    typed != null && Number.isFinite(typed)
                      ? Math.round((p.prop.direction === "OVER" ? 1 : -1) * (reference - typed) * 10) / 10
                      : null;
                  const missing = p.prop.underdogAvailable === false;
                  return (
                    <React.Fragment key={p.id}>
                    {header}
                    <tr
                      title={t.reason}
                      className={cn("border-b border-border/40 last:border-0", missing && "opacity-45")}
                    >
                      <td className="py-2 pr-3 font-medium">
                        <span className={cn(missing && "line-through")}>{p.prop.playerName}</span>
                      </td>
                      <td className="py-2 pr-3 text-muted-foreground">
                        {p.prop.direction === "OVER" ? "Higher" : "Lower"} {p.prop.propType}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums text-muted-foreground">
                        {p.prop.marketLine ?? p.prop.line}
                      </td>
                      <td className="py-2 pr-3 text-right">
                        <input
                          type="number"
                          step="0.5"
                          inputMode="decimal"
                          value={draft[p.id] ?? ""}
                          onChange={(e) => { touchedLine.current.add(p.id); setDraft((d) => ({ ...d, [p.id]: e.target.value })); }}
                          placeholder="—"
                          className="h-8 w-20 rounded-md border border-elevated-border bg-input shadow-sm px-2 text-right text-sm tabular-nums"
                        />
                        {p.prop.underdogLineSource === "feed" && typed === p.prop.underdogLine && (
                          <div
                            className="mt-0.5 text-2xs uppercase tracking-wide text-muted-foreground"
                            title="Filled from Underdog via The Odds API — indicative. Edit it and save to mark it as yours; the feed never overwrites a line you typed."
                          >
                            from feed
                          </div>
                        )}
                      </td>
                      <td
                        className={cn(
                          "py-2 pr-3 text-right tabular-nums",
                          liveEdge == null
                            ? "text-muted-foreground"
                            : liveEdge >= 0.4
                              ? "text-success"
                              : liveEdge <= -0.4
                                ? "text-danger"
                                : "text-muted-foreground",
                        )}
                      >
                        {liveEdge == null ? "—" : `${liveEdge > 0 ? "+" : ""}${liveEdge}`}
                        {p.prop.underdogRead && typed === p.prop.underdogLine && p.prop.underdogRead.flag !== "none" && (
                          <div
                            className={cn(
                              "mt-0.5 text-2xs font-medium uppercase tracking-wide",
                              p.prop.underdogRead.flag === "soft" ? "text-success" : "text-danger",
                            )}
                            title={`At Underdog's line the books give this side ${(p.prop.underdogRead.probAtLine * 100).toFixed(1)}% — ${p.prop.underdogRead.flag === "soft" ? "kinder" : "harsher"} than at their own line. A soft line is the one edge that has held up.`}
                          >
                            {p.prop.underdogRead.flag} line
                          </div>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-right">
                        <input
                          type="number"
                          step="0.05"
                          min="1.01"
                          inputMode="decimal"
                          value={tagDraft[p.id] ?? ""}
                          onChange={(e) => { touchedTag.current.add(p.id); setTagDraft((d) => ({ ...d, [p.id]: e.target.value })); }}
                          placeholder="—"
                          aria-label={`Payout multiplier for ${p.prop.playerName}`}
                          className="h-8 w-16 rounded-md border border-elevated-border bg-input shadow-sm px-2 text-right text-sm tabular-nums"
                        />
                      </td>
                      <NeedsCell pick={p} tagRaw={tagDraft[p.id] ?? ""} />
                      <PrizePicksCell pick={p} mode={ppMode} />
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          onClick={() => markAvailability(p.id, missing ? null : false)}
                          disabled={pending}
                          className={cn(
                            "rounded-md border px-2 py-1 text-xs transition-colors disabled:opacity-50",
                            missing
                              ? "border-warning/40 bg-warning/10 text-warning"
                              : "border-border text-muted-foreground hover:border-warning/40 hover:text-warning",
                          )}
                          title={
                            missing
                              ? "Marked absent from Underdog. Click to undo."
                              : "Mark this prop as not offered on Underdog — it will be excluded from slips."
                          }
                        >
                          {missing ? "Not offered ✕" : "Not offered?"}
                        </button>
                      </td>
                    </tr>
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            <strong className="font-medium text-foreground/80">Payout</strong> is what Underdog pays for
            each pick — {STANDARD_PICK_PAYOUT}× for a standard one, less for a side it rates likely, more for
            one it rates unlikely. A slip pays the product. <strong className="font-medium text-foreground/80">Needs</strong>{" "}
            is 1 ÷ payout: the hit rate that pick must reach to be worth taking, whatever the slip size.
            <strong className="font-medium text-foreground/80"> Books</strong> is what the sportsbooks say it
            will do at your line — <span className="text-success">green</span> when it already beats Needs.
            A pick with no payout entered is <em>unpriced</em>: it is never green, because Underdog often pays
            less than the standard {STANDARD_PICK_PAYOUT}× on exactly the sides the books like.
            Green picks are Underdog mispricing a prop against the sharp books; that edge doesn&apos;t depend
            on the model. Most weeks few or none will be green, and that&apos;s the honest answer.
          </p>
          <p className="text-xs text-muted-foreground">
            Edge is your line versus the market&apos;s fair value. Positive means Underdog is offering a
            softer number than the books, which is the edge worth taking. Leave a row blank to score it
            against the book line.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={save} disabled={pending}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {pending ? "Saving & re-scoring…" : "Save lines & re-score"}
            </Button>
            {msg && <span className="text-xs text-muted-foreground">{msg}</span>}
          </div>
        </CardContent>
      )}
    </Card>
  );
}

/**
 * What this pick has to hit to be worth its price — one over its payout — and
 * what the sportsbooks say it will. The books are the judge here, not the
 * model: the model's own probabilities have scored worse than the market's, so
 * a pick is shown green only when the books' number already clears the price.
 * That is Underdog mispricing a pick relative to sharp books — the one edge that
 * does not depend on the model being right. The model's number is in the tooltip.
 */
/** One line on where the venue sits against the market and how fresh the market is. */
function marketNote(f: SerializedPick["prop"]["marketFeatures"]): string {
  if (!f) return "";
  const parts: string[] = [];
  if (f.venueGapSigma != null && f.venueGapUnits != null) {
    parts.push(`Underdog's line is ${f.venueGapUnits >= 0 ? "+" : ""}${f.venueGapUnits.toFixed(1)} (${f.venueGapSigma >= 0 ? "+" : ""}${f.venueGapSigma.toFixed(2)}σ) from the books' line for this side`);
  }
  if (f.groupDispersion != null) parts.push(`book groups spread ${f.groupDispersion.toFixed(2)}σ`);
  if (f.oldestQuoteMinutes != null) parts.push(`oldest quote ${Math.round(f.oldestQuoteMinutes)} min`);
  if (f.staleGroups.length) parts.push(`stale: ${f.staleGroups.join(", ")}`);
  return parts.length ? ` ${parts.join("; ")}.` : "";
}

function NeedsCell({ pick, tagRaw }: { pick: SerializedPick; tagRaw: string }) {
  const typed = tagRaw.trim() === "" ? null : Number(tagRaw);
  const payout = isEnteredPayout(typed) ? typed : null;
  const need = payout == null ? null : pickBreakEven(payout);
  const books = pick.marketProb;
  const fewBooks = pick.prop.marketReliable === false;
  const beyondBooks = pick.prop.underdogRead?.priced === false;
  // A curve read between posted lines is never Playable (boardTier), so it is never shown green either.
  const curve = !fewBooks && !beyondBooks && pick.prop.marketSource === "CURVE";
  const thin = fewBooks || beyondBooks || curve;
  const model = pick.scoringProfile === "distribution" ? pick.confidenceScore / 100 : null;
  const board = boardVerdict({ books, payout, reliable: pick.prop.marketReliable, priced: pick.prop.underdogRead?.priced });
  const verdict = board === "unpriced" || board === "thin" ? null : board;
  const tip =
    (payout == null ? "Unpriced: enter Underdog's payout for this side to judge it — a blank is never green." : `Needs ${(need! * 100).toFixed(1)}%.`) +
    (books != null ? ` Books: ${(books * 100).toFixed(1)}%${need != null ? ` (value ${(books / need).toFixed(3)})` : ""}.` : " No books' price for this line.") +
    (fewBooks ? " Fewer than three independent books priced it — too thin to call an edge." : "") +
    (beyondBooks ? " Underdog's line is beyond any line the books posted, so this is the curve extrapolated, not a price — never an edge." : "") +
    (curve ? ` ${CURVE_PRICE_LABEL}: read off the curve between the lines the books posted, which has scored no better than a coin flip — never Playable.` : "") +
    (model != null ? ` Model: ${(model * 100).toFixed(0)}%.` : "") +
    marketNote(pick.prop.marketFeatures) +
    ` Green needs value ≥ ${VALUE_MARGIN.toFixed(2)}; amber is break-even.`;
  return (
    <>
      <td className="py-2 pr-3 text-right tabular-nums text-muted-foreground" title={tip}>
        {need == null ? "—" : `${(need * 100).toFixed(1)}%`}
      </td>
      <td
        className={cn(
          "py-2 pr-3 text-right tabular-nums",
          verdict == null || thin
            ? "text-muted-foreground"
            : verdict === "edge"
              ? "font-medium text-success"
              : verdict === "break-even"
                ? "text-warning"
                : "text-danger",
        )}
        title={tip}
      >
        {books == null ? "—" : `${thin ? "~" : ""}${(books * 100).toFixed(1)}%`}
        {board === "unpriced" && <span className="ml-1 text-2xs uppercase tracking-wide">unpriced</span>}
        {/* A thin price read beside a short Needs looks like an edge (Herbert O44.5, 2026-11-15: Needs 12.7%, books ~16.4% — extrapolated 27 yards past the books). Say what it is. */}
        {books != null && beyondBooks && <span className="ml-1 text-2xs uppercase tracking-wide text-warning">beyond books — no price</span>}
        {books != null && !beyondBooks && fewBooks && <span className="ml-1 text-2xs uppercase tracking-wide text-warning">too few books</span>}
        {books != null && curve && <span className="ml-1 text-2xs uppercase tracking-wide text-warning">curve, not 3-book line</span>}
      </td>
    </>
  );
}

/**
 * PrizePicks' line from the feed and the side the books favour at it. Its
 * multiplier is the same whichever side you pick, so the value is simply the
 * books' probability over its per-leg bar.
 */
function PrizePicksCell({ pick, mode }: { pick: SerializedPick; mode: "flex5" | "power5" }) {
  const pp = pick.prop.prizePicks;
  if (!pp) return <td className="py-2 pr-3 text-right text-muted-foreground">—</td>;
  const val = mode === "flex5" ? pp.flexValue : pp.value;
  const bar = mode === "flex5" ? PRIZEPICKS_FIVE_FLEX_BAR : PRIZEPICKS_LEG_BAR;
  const verdict = pick.prop.marketReliable === false || !pp.priced ? null : valueVerdict(val);
  return (
    <td
      className={cn(
        "py-2 pr-3 text-right tabular-nums",
        verdict === "edge" ? "font-medium text-success" : verdict === "break-even" ? "text-warning" : "text-muted-foreground",
      )}
      title={`PrizePicks line ${pp.line}. Books give ${pp.direction === "OVER" ? "More" : "Less"} ${(pp.prob * 100).toFixed(1)}% there (${pp.source === "EXACT_LINE" ? "3-book exact line" : "curve-interpolated"}, ties refunded); ${mode === "flex5" ? "5-Pick Flex" : "5-Pick Power"} needs ${(bar * 100).toFixed(2)}% a leg. Value ${val.toFixed(3)}.${pp.gapSigma != null ? ` ${pp.gapSigma >= 0 ? "+" : ""}${pp.gapSigma.toFixed(2)}σ from the books' line for that side.` : ""}${pp.priced ? "" : " Beyond any line the books posted — extrapolated, not a price."}`}
    >
      {pp.direction === "OVER" ? "More" : "Less"} {pp.line} · {pp.priced ? "" : "~"}{(pp.prob * 100).toFixed(0)}%
    </td>
  );
}
