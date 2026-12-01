# Model roadmap

From the research doc *PropEdge AI — NFL Prop Modeling & Market Edge Deep Dive* (2026-10-19).
The order is measurement first, then edges that have already held up, then structure. Each task
ships with tests and its own commit. A change to how probabilities are computed ships only if
task 1's metric — log-loss skill against the de-vigged consensus, walk-forward, on every settled
prop with a market — shows it helping on held-out weeks.

Guardrails kept throughout: the 0.33–0.70 probability clip, the 62% per-leg ceiling, context
adjustments applied only to the model's share (never on top of the market price), and "pass" as
the default when nothing clears the books' price.

## Status

| # | Task | Status |
| --- | --- | --- |
| 1 | Market-relative scoring: log-loss skill vs consensus, game-bootstrap intervals, edge buckets, attribution | Done (`c8392f7`) |
| 2 | Timestamped odds store; consensus as of any time; same-line CLV | Done (`93bc954`) |
| 3 | Venue-gap and dispersion features in σ units, staleness flags | Done |
| 3b | Consensus σ for reading the books at another line (inserted after 3) | **In production for receiving yards**: passes on prices; outcome gate underpowered (+0.0002, CI −0.0014 to +0.0020, n=361) |
| 4 | Vacated-volume redistribution on injury-report changes | Fitted and validated (below); news-latency test built, waiting on data |
| 5 | Team volume model | Open |
| 6 | Opportunity shares (EB-shrunk EWMA) | **Deferred** |
| 7 | Opponent effect on per-opportunity efficiency | **Deferred** |
| 8 | Game simulator | Kept, **scoped to leg correlation for slips** |
| 9 | Learned market weight per prop type | Open |
| 10 | Alt-ladder audit | Partly built for 3b: ladders stored and fitted |
| 11 | Correlated staking | Open |
| 12 | News-latency loop | Open |

## Why tasks 6 and 7 are deferred (2026-10-20)

Both improve the player layer — the model's own projection from the player's history. On the
primary sample (1,238 consensus-priced props, 33 games, each prop seeing only earlier weeks) that
layer carries no information the books don't already price:

- scored alone (market weight 0) against the market: skill **−12.4%** (95% game-bootstrap −19.3% to −6.7%);
- stacked, `outcome ~ logit(p_market) + logit(p_model)`: market coefficient **0.95** (0.27 to 1.70),
  model coefficient **−0.03** (−0.21 to +0.15).

Refining a layer that gets zero weight beside the market cannot move results, so the effort goes
to edges that don't depend on out-projecting the books: news timing (task 4), venue lines
(tasks 3 and 3b) and slip correlation (task 8). Revisit 6 and 7 if task 9's learned weight on the
model ever moves off zero.

## Task 8's scope

Only what slips need: joint outcomes of legs in the same game, replacing the pairwise
QB-to-own-receiver adjustment for three or more legs. Not a replacement for the per-prop
probability, which stays market-anchored.

## Task 3b: the consensus σ (2026-10-20)

Reading the books at an Underdog or PrizePicks line needs the consensus spread. Today it is the
CV prior × the line, damped by a 0.7 trust factor — narrow at low lines, which produced the 85%
alternate-line reading.

- **Fit** (`npm run research:sigma-fit`): the books' own alternate ladders, each book's one-sided
  prices de-vigged with its main-line power exponent. Receiving yards, 132 ladders, 6,286 rungs,
  13 games: σ = 13.5 + 0.27 × line. Error against the ladders falls from 9.51 to 3.30 probability
  points (11.64 → 3.02 more than 20 yards from the main line). Prices only, no outcomes.
- **Gate** (`npm run research:sigma-validate`), stated before running: lower log-loss on graded
  outcomes at venue lines in held-out weeks, interval below zero, calibration no worse. Held-out
  (before 2026-10-15): 361 venue lines, 21 games; log-loss difference +0.0002 (−0.0014 to
  +0.0020); calibration error 4.39 → 3.62 pts. No measurable difference on outcomes either way.
- **Why it can't tell yet:** almost every venue line sits on or within a point of the books' line,
  where σ barely matters; only 5 held-out props lie beyond the books' range. The ladder fit is a
  strong price result; outcomes don't have the power to confirm it.
- **Decision (2026-10-20): adopted for receiving yards** — "passes on prices; outcome gate
  underpowered (+0.0002, CI −0.0014 to +0.0020, n=361)". The "~" guard stays. Horton's alternate
  Under 14.5 off a 3.5 line now reads 73.2% (it read 84.9%).
- **Revert rule (decided 2026-10-20):** one pooled sample — the original held-out weeks (before
  2026-10-15) plus every week after the fit week (2026-10-20 on), never the fit week itself, whose
  prices the fit used. Revert only if that pooled log-loss interval (fitted − current, 95%
  game-bootstrap) sits clearly above zero, i.e. its lower bound is above zero. The held-out,
  fit-week and after-fit samples are still shown separately, for information; they trigger
  nothing. `npm run research:sigma-validate` prints the pooled sample last; `npm run
  research:weekly` prints the keep/REVERT verdict from it.
- **Held-out price test (decided 2026-10-21):** the shipped `FITTED_SPREAD_PARAMS` against the
  current spread on ladders fetched after the fit's own day (2026-10-17), main lines as of each
  ladder's fetch. Squared error per rung in probability points, fitted − current, 95% bootstrap
  clustered by game. **Keep only if that interval sits below zero; otherwise revert** (remove the
  receiving-yards entry, back to the CV prior). The outcome rule above is unchanged.
  `research:sigma-validate` and `research:weekly` print it. **Pending, not revert, with ladders
  from fewer than 2 games** (decided 2026-10-26): the interval resamples whole games, so one game
  has none. On 2026-10-22 one Thursday game (15 ladders; RMSE 8.85 → 3.13 pts, fitted better on
  15 of 15) read REVERT only for lack of an interval.
- **Price test result (2026-10-26): KEEP.** Ladders from 2026-10-22 and 10-25: 153 ladders, 7,789
  rungs, 12 games. RMSE current 9.25 pts, fitted 3.16 pts; difference −75.64 pts², 95%
  game-bootstrap −82.78 to −70.12. The outcome rule's pooled sample (371 venue lines, 23 games):
  −0.00002 (−0.0017 to +0.0019), not above zero, so no revert there either. The fitted spread stays.
- **Next look:** the price test keeps running on each week's ladders (receiving yards, ~13
  credits a week, approved); the outcome gate is re-run as graded off-line props accumulate. Other prop types need their own ladders, at ~13 credits a week each:
  none this month; revisit at the credit reset, rushing yards first.

An observation, not a finding: at venue lines the Over finished 2–8 points below the books'
probability in both periods; no interval excludes zero.

### Over vs books: the standing metric and its rule (decided 2026-10-21)

At each venue's line, how often the Over landed minus the books' P(over), in points, with a 95%
game-bootstrap interval; Underdog and PrizePicks graded history, and live forecasts, each on its
own row, never pooled. Shown on the analytics page and in `npm run research:weekly`.

- **Flag:** the first NFL week (Wednesday to Tuesday) through which the cumulative interval
  excludes zero raises the flag — as on the analytics page. A flag is not a finding.
- **Confirmed:** only on data the crossing never saw. Using only the weeks after the crossing week,
  once there are at least 4 of them, the interval must still exclude zero on the same side. Until
  then, or if it doesn't, the row stays flagged. `research:weekly` prints each row's status (no
  flag / flagged with weeks so far / confirmed).

## Task 4: vacated volume and the news edge (2026-10-20)

**Redistribution** (`npm run research:redistribution`). nflverse 2022–25, regular season. "Out" =
listed inactive or on reserve and played in the team's previous game (the first game missed);
vacated share = his mean share over the team's previous four games he played (the production usage
window). Non-negative least squares per destination group, fitted on 2022–24, scored untouched on
2025 against the team's actual volume (MAE per teammate, game-bootstrap 95%):

| | Team-games fitted | vs pro-rata | vs no redistribution |
| --- | --- | --- | --- |
| Carries | 444 | −0.155 (−0.230 to −0.081) | **−0.098 (−0.153 to −0.049)** |
| Targets | 692 | −0.058 (−0.080 to −0.038) | +0.001 (−0.016 to +0.018) |

Carries redistribute predictably (an RB out sends 82% of his share to the other RBs); targets don't
beat leaving shares alone, and pro-rata — the usual assumption — is worse than doing nothing for
both. Tables: `REDISTRIBUTION` in `src/lib/nfl/vacatedVolume.ts`. Not yet wired into scoring: that
would change probabilities and needs task 1's gate (and only carries qualify).

**The news-latency test** (`npm run research:latency`). Every injury-report status change is now
logged with the time first seen (`InjuryStatusChange`, ESPN, free, every 15 minutes with the
schedulers). From a change to Out, the test times when each venue — Underdog, PrizePicks, each
sportsbook group — first moves a teammate's line in the odds store, censoring venues that hadn't
moved by our last look. **No measurements yet:** it needs a change to Out between two stored fetches
of that game, and today the store holds only the gameday fetch and the closing capture of games
with picks. A news-triggered fetch would make it measurable: ~13 games a week have a newly-out
pass-catcher; one fetch of the affected markets after Sunday inactives is ~20–60 credits a week.
Not enabled — the cost needs approval.

### The news-fetch trial (approved 2026-10-20, through 2026-10-27, 30 credits)

When a running back with carries in his last four games is newly ruled Out — on Friday's final
injury report (Friday, Eastern time) or at game-day inactives (within two hours of kickoff) — the
affected game's rushing markets (rush yards, rush attempts, rush+rec) are bought twice, ~10 and ~40
minutes after the change is first seen (`NewsFetch`, `newsFetchTrial.ts`). Up to 3 credits a fetch;
both fetches are reserved together and an event is skipped if it would breach the 30-credit cap or
the credit floor. The app checks the queue every 5 minutes (launchd every 15, so with the app closed
the fetches land nearer +15 and +45). `npm run research:latency` reports the two windows apart:
venue moves since the last pre-news quote, venues still moving between the two fetches, and each
venue's gap to the books' line at each. The injury watch now looks 96 hours ahead so Friday reaches
Monday night.

**Measurement (decided 2026-10-21; primary changed 2026-10-27).**
- **Main output (from 2026-10-27):** each book's change from the last stored quote before the news
  to the trial's +40 minute fetch, the out RB's teammates split into backup RBs, WR/TE and QB,
  beside the other team's props as a comparison group; per-book cells under 5 props are warned.
  The +10 → +40 change and the time to first move are secondary and exploratory; move times are
  bounded by our fetch schedule, not book reaction times. (Before 2026-10-27 the +10 → +40 change
  was the main output.)
- **A move** is a line change, or a price change of at least 3 points on a book's no-vig Over
  (`PRICE_MOVE_PTS`; a one-tick re-price is ~1.1 points, three ticks ~3.2). Set by judgment, not
  fitted — there was no quote-to-quote history to fit it on; revisit once the trial's fetch pairs
  give a distribution. Venue prices are placeholders, so only venue lines count.
- **News time is our poll time:** when the injury watch first saw the change (~15-minute
  resolution), not the report's own timestamp. A first sighting and "cleared → out" (a flapping
  report) never count as news.

**Result and next step (2026-10-27).** The trial ended as approved: 8 fetches, 24 of 30 credits.
Only 2 events reached the primary comparison (Friday news usually lands before any stored quote of
Sunday's game), and the WR/TE column is empty because the trial bought rushing markets only.
Adding receiving markets (Receiving Yards, Receptions) for the teammates would cost 5 credits a
fetch instead of 3: **10 credits an event instead of 6**. At last week's rate (4 trial events)
that is ~40 credits a week, ~170 in November, which the November plan (402 of 500) has no room
for. **On hold (decided 2026-10-27):** no trial fetches in November until a budget line is
approved.

### Carries alert

A running back newly out (with recent carries) raises an alert on the gameday page and in the
scheduler log: teammates' rushing lines, each venue's gap to the books, and the carry share the
fitted redistribution expects each to inherit. An alert only — no probability changes.

## Removing the teammate-out +6% from receiving props (2026-10-20)

Decision: the flat +6% projection boost when a WR/TE teammate is out no longer applies to Receiving
Yards and Receptions (task 4 found redistributed targets no better than leaving shares alone).
Rushing and Rush+Rec keep it. Task 1's gate, run anyway (`gateTeammateBoost.ts`): ESPN's report was
never stored for old props, so "teammate out" is reconstructed from nflverse weekly rosters, picking
the definition whose firing rate is closest to production's (40 of 73 stored receiving picks, 55%):

| Reconstruction | Fires on | Skill vs market with → without | Log-loss without − with, affected props |
| --- | --- | --- | --- |
| **inactive only (used)** | 70% | 0.033% → 0.033% | 0.00000 (−0.00046 to +0.00045), n=568 |
| inactive or reserve, played in last 4 | 79% | 0.032% → 0.033% | −0.00001 (−0.00045 to +0.00048), n=640 |
| inactive or reserve | 100% | 0.023% → 0.033% | −0.00006 (−0.00045 to +0.00031), n=808 |

**No change** on 808 primary-sample receiving props (33 games) — expected, since the boost moves only
the model's small share of a market-dominated blend. Removed on the evidence from task 4, not this gate.

## November 2026 credit budget (decided 2026-10-26)

Free plan: 500 credits a month, reset at 00:00 UTC on the 1st (7 pm Central Oct 31; 6 pm Central
Nov 30, so Monday Nov 30's closing lines count against December). At October's setup November
would cost ~586 (69 fetchable games: 6 markets + 1 ladder a game, plus closing lines).

- **Markets (from 2026-10-26): Rushing Yards, Receiving Yards, Receptions, Rush+Rec Yards.**
  Passing Yards and Pass TDs dropped (−2 a game, ~138 a month): ~2 props a game per credit
  against ~8 for receiving; 21 of 183 picks to date and 3 of 31 taken came from them, and the feed
  carried an Underdog line on 8 of 93 Pass TDs props. QB rushing stays (Rushing Yards).
- **Receiving-yards ladders stop** (−69): the σ price test passed with 12 games (see task 3b).
- **Rushing-yards ladders on two Sundays, Nov 1 and Nov 22** (~23): the next prop type for the
  spread fit. The Nov 22 one runs only if month-to-date spend through Nov 15 is no more than 20
  over the plan through Nov 15.
- **Closing lines unchanged** (CLV is the standing metric). No team picks (+1 a slate if made).
- **One fetch per slate:** a second fetch of a date is refused without an explicit override.
- 8:30 am international games (Nov 8, Nov 15) are skipped by a ~10:30 fetch at no cost.

| Slate | Games | Plan |
|---|---|---|
| Sun Nov 1 (+ rushing ladders) | 12 | 70 |
| Sun Nov 8 | 12 | 58 |
| Sun Nov 15 | 11 | 54 |
| Sun Nov 22 (+ rushing ladders) | 11 | 65 |
| Sun Nov 29 | 10 | 50 |
| 9 single-game nights (Mon 2, Thu 5, Mon 9, Thu 12, Mon 16, Thu 19, Mon 23, Wed 25, Fri 27) | 9 | 9 each |
| Mon Nov 30 (fetch only; closing → December) | 1 | 4 |
| Thanksgiving Nov 26 | 3 | 20 |
| **Total** | **69** | **402** |

Each daily report (`npm run research:clv`) shows month-to-date spend against this plan.

## v2.0.0: market-first, strict +EV board (decided 2026-11-20)

**σ reverted (2026-11-20).** The outcome rule's pooled interval rose above zero (log-loss +0.0016,
95% +0.0001 to +0.0034, n = 1,064), so production is back on the CV-prior spread with LINE_SHIFT_TRUST
damping for every prop type, though the ladder fit matched the books' alternate prices far better.
The fit is kept as LADDER_FIT_PARAMS and research:sigma-validate still compares it, for information.

Live v1.7.0 scored −0.16% log-loss skill vs the market on 1,327 props: blending game logs and context
on top of the consensus added noise. From v2.0.0:
- **Probability:** with a reliable consensus (3+ independent book groups, the played line within what
  they posted) the probability is the books' price at the played line (k = 1). Game logs, matchup and
  context are evidence only, and set the estimate only without a reliable consensus. The 0.33–0.70
  clip stays. A v2.0.0 pick's skill vs market is ~0 by construction; it is measured by CLV and the
  venue line's gap to the books. *Amended 2026-11-30:* "reliable" is now the played line's own
  evidence (readAtLine) — at a posted line, 3+ groups that posted that exact line and agree — never
  the whole market's label; and quotes older than 6 hours at decision time are dropped.
- **Board (`boardTier`, pickemMath.ts):** *playable* = an entered Underdog payout the books' price
  beats by 2% — the price decides, even on a line tougher than the books' (amended 2026-11-20: a
  boosted payout can pay for it); *candidate* = no payout yet, a line no tougher than the books', a
  real price, and books ≥ the standard break-even (53.5%); everything else is a *pass* (tougher line
  before a payout is entered, thin price, no Underdog line, below break-even, no edge at the payout). Only playable and candidate picks make the board,
  ranked by EV at the payout, then the books' edge over break-even; the slip builder takes playable
  legs only. Payouts are absolute per pick and must be above 1.0.
- Applied to 2026-11-15 it would have left one candidate (Tommy Tremble, which hit) and kept the
  Herbert/Moreau 2-pick off the board.

**Books that disagree (2026-11-30).** On 2026-11-29 the only "playable" pick, Xavier Restrepo
Under 4.5 (read 69.7%), was 52.2% by the book that posted 4.5; Tory Horton's Over 4.5 read 7% where
it posted at ~45%. Low-volume props get book lines 2-4 apart, each a coin flip at its own line, and
one curve through them invents a lean. Now: at a line a sportsbook posted, the books' probability is
those books' own de-vigged price; and when the curve misses some book's own price by more than 10
points (`BOOK_DISAGREEMENT_LIMIT`; 99th percentile of 2,990 props is 6.8, 9 props exceed 10) the
price is thin, so the pick can't be green.

## December 2026 credit budget (decided 2026-11-30)

Same shape as November — four markets a game, closing lines — with no alternate ladders and no
news trial (on hold). Priced with November's per-slate figures; v2.0.0's smaller boards have spent
less on closing lines (7 on Nov 29, 1 on Nov 23).

| Slate | Games | Plan |
|---|---|---|
| Mon Nov 30 closing lines (bought after the reset) | 1 | 5 |
| Sun Dec 6 / 13 / 20 / 27 | 12 / 13 / 12 / 11 | 58 / 62 / 58 / 54 |
| 8 single-game nights (Thu 3, Mon 7, Thu 10, Mon 14, Thu 17, Mon 21, Thu 24, Mon 28) | 8 | 9 each |
| Sat Dec 19 | 2 | 15 |
| Christmas Dec 25 | 3 | 20 |
| Thu Dec 31 (fetch only; closing → January) | 1 | 4 |
| **Total** | **59** | **348 of 500 (cushion 152)** |

## Audit remediation (2026-11-30)

An external quantitative and systems audit (leads F-01…F-12) was verified against code and data, then
fixed in two phases, one task per commit, tests on an isolated SQLite database. Decisions made:

**Accounting (Phase 1).** One real-money ledger (`src/lib/ledger.ts`): placed, non-demo, not
legacy, in the sport viewed; the old headline (−$25.67) mixed in a simulated slip and every sport.
NFL real-money P/L is −$13.67 on $68 (−20.1%); all sports −$22.67 on $77. Unverifiable rows are
`legacy_unresolved` — kept, excluded, never auto-settled: the 2026-07-05/10/18 MLB slips (pending
with settled legs), three slips with no legs, six 2026-09-10 singles with no pick. A pick is "taken"
only when a real slip or real single holds it.

**Receipts.** 2026-11-15 Moreau/Herbert: 24.75× (`receipt_verified`; the stored 29.5 kept in the
slip's audit trail); its typed leg payouts 7.85/2.98 are `user_entered_unverified`. 2026-10-25
Hill/Dillon: 3.5×, $3 refunded; Dillon's void reason `unknown` (receipt shows only the orange-minus
icon; the "DNP" note is kept as written). 2026-11-29 Restrepo/Montgomery: 3.08×.

**Settlement.** Slip legs freeze their contract at submission and settle on it. Underdog's rules,
verified by the user against its Help Center (articles 10982402, 8974260, 11010091, 2026-11): a tie
is a void; under 2 legs left, or all on one team, refunds; a miss loses; a reduced win waits for the
payout entered (*needs payout*) — the geometric-mean shortcut is gone. Saved slips record quote
status (estimated / platform-confirmed) and intent (recommended / tracked / simulated).

**Market and EV (Phase 2).**
- Exact-line isolation: an exact-line read stands on its own groups. Measured on 3,044 stored NFL
  props: 542 lose reliability at the played line (43 of 151 picked), none gain.
- Decision-time staleness: quotes older than `MAX_QUOTE_AGE_MS` (6 h, the existing
  STALE_QUOTE_MS reused — not fitted) or newer than the decision are dropped. A morning Sunday
  fetch no longer prices the night game; re-fetching that one game costs ~4 credits a week, not in
  the December plan and not done automatically.
- Monotone reads: posted prices pooled where inverted (median 0.07 pp change at the played line,
  max 2.51 on 961 affected props).
- Production and research share one exact-line function.
- F-10: a leg on the 0.33–0.70 clip or extrapolated past the books' lines makes a slip unpriceable.
  The clip stays.
- Whole-number lines: win, tie, loss kept apart; slip EV over all three.
- F-09: per-leg probability source replaces `pIsCalibrated`; stake only on all-exact-line slips.
- F-11: Underdog re-prices correlation, so a stack's uplift counts only against its confirmed total
  and the builder no longer seeks stacks.
- Credits: one slate fetch at a time (lock), and the credit ledger counts as a previous fetch.

**Open for Phase 3.**
1. *Exact-line asymmetry.* One book at the played line is thin; since 2026-12-01 a curve read between
   posted lines is capped at candidate too. Is a 1–2 group exact line better treated as thin (now), or
   as a candidate like the curve?
2. *The 6-hour cap* is a reused number. What decision-time staleness actually hurts CLV? Since
   2026-12-01 `quoteAgeAtDecisionMs` on picks and slip legs records it at each real decision.
3. *Reduced-tier payouts.* Collecting the payouts entered for *needs payout* slips would show whether
   Underdog's reduced tier is the product of the remaining legs' tags.
4. *Calibration.* None of the three probability sources has been shown calibrated on outcomes; at
   −0.25% live skill (v2.0.0) and n≈400, a calibration study needs prospective shadow tracking.
5. *Correlation.* Compare confirmed same-game multipliers against the product of tags to measure
   Underdog's correlation haircut, against QB_STACK_RHO 0.3.

## December shadow run: two last tweaks, then frozen (2026-12-01)

Two changes from the 2026-11-30 read-only diagnostics, then production behaviour is frozen while
December's slates collect prospective data.

- **Playable needs a three-group exact-line price.** On 347 settled NFL props (80 games) a curve read
  between posted lines scored −0.0014 skill against a coin flip with a calibration slope of 0.30; three
  agreeing groups at the exact line scored +0.0066 with a slope of 1.09. `boardTier` now takes the
  read's source: a curve read is at most a *candidate* ("Curve-interpolated price (not 3-book exact
  line)"), no current read (every quote past the 6 h cap) is a pass, and 1–2 group exact lines stay a
  pass as before. The extrapolation guard is unchanged. Saving a slip re-checks every leg: RECOMMENDED
  is kept only when all legs are current three-group exact lines, otherwise the slip is TRACKED (real)
  or SIMULATED. Answers Phase 3 question 1 for curve reads; 1–2 group exact lines are still open.
  *Not changed:* `boardVerdict`'s research "green" (Analytics, research:weekly) does not see the
  source, so historical green counts are unchanged and can still include curve reads.
- **Quote age at decision time is logged.** Every December forecast was scored straight after its
  fetch, so the 1–3 h, 3–6 h and >6 h buckets were empty. `Pick` (on typing Underdog's line or
  payout) and `ParlayLeg` (on saving) now store `decisionAt` and `quoteAgeAtDecisionMs`: the decision
  time minus the oldest quote the 6 h cap checks (each book's main-line `lastUpdate`, else the fetch
  time), measured before the cap drops anything, so ages past 6 h are recorded. Earlier rows are null;
  nothing is backfilled. This is the data for Phase 3 question 2.

## Results so far

- **Baseline-v0** (model run walk-forward from nflverse game logs, no context): skill vs market
  −0.01% (−0.23% to +0.19%) on 1,238 props. The baseline *is* the market.
- **CLV**, once entry and close are read at the same line: +0.07 pts over 91 picks (it read +0.45
  while Underdog line changes were being counted as market movement).
- **Books at the Underdog line**: calibration error 1.2 pts within a point of the books' lines;
  beyond them only 17 props so far — too few to judge.

Reproduce with `npm run research:skill`.

## Review findings and backlog (2026-10-21)

Review pass on 2026-10-20 (ECC silent-failure-hunter, mle-reviewer, typescript-reviewer,
/code-review, and the prisma-patterns checklist). Severity tags are the reviewers'.

**Fixed 2026-10-21** (one commit each, with tests): re-fetch deleting props and forecasts
(`7250ae4`), division rematches graded from the wrong week (`3e835ee`), demo mode settling real
picks (`846d0d4`), injury-report flaps (`b5e1d7c`), "active" from a stale report (`58ac86d`),
Clear-all wiping the research record (`b9f2bfe`), negative yards / placeholders / renamed keys read
as 0 (`6f80143`), credit-log write inside the abort window (`51c05ad`), timed-out calls unlogged
(`e778a3a`), one failing scheduler step or pick stopping the rest (`5873cf5`), auto-settle
overwriting notes (`7d66390`), manual capture outside the window (`8afef47`), three settlement paths
(`f0b7b84`), Jr./Sr. name collisions in capture (`d57730e`), hidden partial-fetch errors (`0c30f49`),
"absent" meaning five things (`7c7a28b`), Underdog line entry time and source (`da37486`). Decisions
applied: backfill quote time unknown, no clamp (`70c2687`); news-trial measurement (`5a5787b`); σ
held-out price test and revert rule (`d4b174e`); secondary intervals marked "exploratory, not
corrected". Database: backup before every migration and Clear-all, off-machine copy that refuses
credentials (`edc51eb`, `2354e19`).

**Backlog — not fixed yet.** (a) bet decisions / settlement, (b) research numbers, (c) credits.

| Sev | Area | Where | What goes wrong | Proposed fix |
| --- | --- | --- | --- | --- |
| Medium | (c) | `captureLines.ts`, `oddsIngest.ts`, `nfl/ingest.ts` | A storage error after a paid fetch: nothing written, game not marked attempted, so the next pass buys it again; the alt-ladder fetch's own error is never surfaced | Save raw quotes first and mark attempted before the pick writes; surface the alt error |
| Medium | (c, b) | `nfl/newsFetch.ts` | A news fetch that made no request still charges 3 credits to the trial budget; a failure mid-row leaves it queued, so it re-runs | Take spend from CreditSpend rows; mark the row done/failed in a finally |
| Medium | (a, b) | `nfl/nflverseSeasons.ts`, `nfl/gradeProps.ts` | No download timeout (a stall can outlast the 10-minute settle lock); synchronous unzip in the web server; files re-downloaded every pass; missing columns read as 0; snap rows without an ID link grade "did not play" (void) instead of 0 | AbortSignal timeout, async unzip, per-pass cache, header check, roster/name fallback for unlinked rows |
| Medium | (a) | `runAutoSettle.ts` | The settle line still calls every unresolved pick "not final yet"; manual and ungradable picks stay hidden until the 3-day cutoff | Log each unresolved pick's reason |
| Medium | (b) | `predictionLog.ts`, `scoreVsMarket.ts` | Pushes: backfill venue rows use P(over \| no push), live rows unconditional P(over) — the live and backfill Over-vs-books rows aren't comparable on whole-number lines | One convention, conditional |
| Medium | (b) | `marketSnapshot.ts`, `scoreVsMarket.ts`, `weekly.ts` | Not reproducible: past history recomputed with the current method; nflverse inputs live and unversioned; backfill delete-then-insert not atomic; "too few games" / "no market" drops not in the weekly summary | Save a manifest (code SHA, file hashes, seed) per run; transaction; print drop counts |
| Medium | (b) | `fitConsensusSigma.ts` | The fit's own 2026-10-17 ladders take main lines from prop snapshots (fetch time not aligned); new ladders now use the slate fetch as of the ladder (`d4b174e`) | Refit only if the price test says so; align then |
| Medium | (b) — needs gate | `validateYardageDist.ts` | Shape test contaminated (CV prior includes 2024, a test year), synthetic lines, shipped before the task-1 metric existed | Re-measure the prior on 2022–23 and rerun against stored real lines; any change goes through the gate |
| Medium | (b) — your decision, flagged | `gateTeammateBoost.ts` | The removal's gate showed no effect (0.00000 ± 0.00046), not that removal helps; reconstruction fires on 70% vs production's 55% | Leave as decided; note it isn't a gate pass |
| Medium | (b) | `weekly.ts` | Chunk decoding can mangle characters; stderr can split a summary line; a spawn failure isn't caught | setEncoding, separate streams, error handler |
| Medium | (b, latent) | `analysis/quoteHistory.ts` | `quotesAsOf` ignores fetch kind, so a later alt fetch would win "latest quote"; nothing uses it yet | Filter on slate/closing/news |
| Medium | (b) (review, not in the numbered list) | `nfl/injuryWatch.ts` | An exception in the RB-out alert aborts the remaining games of that pass, and the change is already logged, so the trial fetch is never queued; a failed summary fetch is skipped silently | Per-game try/catch; queue in the same step as logging |
| Medium | (b) (review, not in the numbered list) | `nfl/runAutoCapture.ts` | Closing-line coverage isn't reported (picks without kickoff skipped silently, a missed window leaves no trace), so CLV is on survivors | Report coverage per slate |
| Low | (c) | `theOddsApiTeams.ts` | Missing balance header recorded as 0 | Parse like theOddsApi.ts |
| Low | (b) | `marketSkill.ts`, `weekly.ts`, `nflverseSeasons.ts` | Over-status bootstrap cost grows weekly; duplicate helpers (players.csv map in two jobs, two week-boundary rules) | Precompute week keys; reuse helpers |
| Low | (b) | tests | Over-status tests use zero-width intervals | Add a noisy case |
| Low | (b) | `marketSkill.ts` | Percentile intervals with 21–33 games undercover; σ revert rule re-checked weekly with no adjustment | Labelled exploratory; no method change (decided) |
| Low | (a) | `weeklySummary.ts`, `settlement.ts`, `providerCache.ts` | `sigmaVerdict` says keep with no interval; `easternMidnight` wrong on DST days (only Wednesdays passed today); missing moneyline price defaults to +100; two processes can make the displayed credit balance go backwards | Fail closed; probe offset at midnight; unknown price = no settle; compare-and-set on the balance |
| Low | (a) (review, not in the numbered list) | `settle.ts`, `marketSnapshot.ts`, `settlement.ts` | A status-only settle with no result writes a null result beside a derived status; CLV entry vs close use different methods for pre-2026-10-20 rows; a PrizePicks-played pick would grade at the Underdog line (uncertain) | Fix as found |
| Low | (b) | `fitRedistribution.ts` | No 2025 leak, but grid/δ choices landed in one commit (can't show they weren't tuned on 2025); team-games treated as independent | Note only |
| Low | — | `package.json`, migrations | `package.json#prisma` is deprecated in Prisma 7; the 2026-10-20 migration dropped `LineSnapshot` (confirm it was empty) | Move to prisma.config.ts at the Prisma 7 upgrade |
