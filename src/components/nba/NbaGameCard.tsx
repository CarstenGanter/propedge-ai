"use client";

import * as React from "react";
import { ChevronDown, Clock, ExternalLink, MapPin } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PickCard } from "@/components/PickCard";
import { MoreGameProps } from "@/components/nfl/MoreGameProps";
import { formatGameDateTime } from "@/lib/utils/dates";
import { cn } from "@/lib/utils/cn";
import type { NbaGamedayGame } from "@/lib/nba/gameday";
import type { PlayerInjuryEntry } from "@/lib/providers/live/espnInjuries";
import type { ScoringProfile } from "@/types";

function injuryVariant(status: PlayerInjuryEntry["status"]): "danger" | "warning" | "muted" {
  if (status === "out") return "danger";
  if (status === "doubtful") return "warning";
  return "muted";
}

export function NbaGameCard({
  entry,
  profile,
  date,
}: {
  entry: NbaGamedayGame;
  profile: ScoringProfile;
  date: string;
}) {
  const { game, started, picks, injuries } = entry;
  const [showInjuries, setShowInjuries] = React.useState(false);
  const totalInj = injuries.away.length + injuries.home.length;

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-col gap-2.5 border-b border-border/60 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-base font-semibold text-foreground">
              {game.away.name} <span className="text-muted-foreground">@</span> {game.home.name}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" /> {formatGameDateTime(game.tipoffISO)}
                {game.completed && game.home.score != null && game.away.score != null && (
                  <span className="ml-1 font-mono text-foreground/85">
                    · Final {game.away.score}–{game.home.score}
                  </span>
                )}
              </span>
              {game.venue && (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3 w-3" /> {game.venue}
                </span>
              )}
              <a
                href={`https://www.espn.com/nba/game/_/gameId/${game.eventId}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                ESPN <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(game.spreadText || game.overUnder != null) && (
              <Badge variant="outline" className="font-mono text-[11px]">
                {game.spreadText ?? "Line TBD"}
                {game.overUnder != null ? ` · O/U ${game.overUnder}` : ""}
              </Badge>
            )}
            {injuries.outCount > 0 && (
              <Badge variant="danger" className="font-mono text-[11px]">
                {injuries.outCount} OUT
              </Badge>
            )}
            {injuries.gtdCount > 0 && (
              <Badge variant="warning" className="font-mono text-[11px]">
                {injuries.gtdCount} GTD
              </Badge>
            )}
            {picks.length > 0 && (
              <Badge variant="success" className="font-mono text-[11px]">
                {picks.length} pick{picks.length === 1 ? "" : "s"}
              </Badge>
            )}
          </div>
        </div>

        {totalInj > 0 && (
          <div className="pt-0.5">
            <button
              type="button"
              onClick={() => setShowInjuries((v) => !v)}
              className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <span>
                ESPN injury report ({injuries.outCount} Out/Doubtful, {injuries.gtdCount} Questionable)
              </span>
              <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showInjuries && "rotate-180")} />
            </button>
            {showInjuries && (
              <div className="mt-2.5 grid gap-3 rounded-lg border border-border bg-background/70 p-3 text-xs sm:grid-cols-2">
                {[
                  { team: game.away.name, list: injuries.away },
                  { team: game.home.name, list: injuries.home },
                ].map(({ team, list }) => (
                  <div key={team}>
                    <p className="font-semibold text-foreground">{team}</p>
                    {list.length === 0 ? (
                      <p className="mt-1 text-muted-foreground">No listed injuries</p>
                    ) : (
                      <ul className="mt-1.5 space-y-1">
                        {list.map((it) => (
                          <li key={`${team}-${it.playerName}`} className="flex items-start gap-1.5 text-muted-foreground">
                            <Badge variant={injuryVariant(it.status)} className="shrink-0 font-mono text-[10px] uppercase">
                              {it.status === "questionable" ? "GTD" : it.status}
                            </Badge>
                            <span className="leading-snug text-body">{it.detail}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="space-y-3 p-4">
        {picks.length > 0 ? (
          picks.map((p) => <PickCard key={p.id} pick={p} profile={profile} />)
        ) : (
          <p className="text-xs text-muted-foreground">
            No NBA picks on the board for this game yet. Fetch this slate or inspect stored props below.
          </p>
        )}
        <MoreGameProps date={date} gameId={game.eventId} started={started} />
      </div>
    </Card>
  );
}
