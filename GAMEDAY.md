# NFL Gameday — the weekly routine

Everything needed to go from "there's a game tonight" to a slip, without asking anyone.
Read the [Decision rules](#decision-rules) at least once; the rest is mechanical.

---

## Quick checklist

1. `npm run dev` → open **localhost:3000/nfl**
2. **Load game context (free)**
3. **Fetch props** — confirm the credit estimate
4. **Re-rank picks (free)**
5. **Enter your pick'em lines and each pick's Payout** ← the step that matters most
6. Mark anything missing as **Not offered?**
7. Build a slip only from picks where **Books** is green — or pass
8. Tick **I actually placed this slip** before saving
9. Leave your Mac awake at kickoff — closing lines capture themselves

---

## Step by step

### 1. Start the app

```bash
npm run dev
```

Open **localhost:3000/nfl**. It resolves to the next slate on its own — you should not need to
pick a date. The header shows the week, the game count, and your remaining Odds API credits.

### 2. Load game context — free

Click **Load game context (free)**.

Pulls injury reports, the DraftKings spread/total, venue and weather from ESPN and Open-Meteo.
Costs **zero credits**, so there is never a reason to skip or delay it.

Weather is only fetched for outdoor stadiums. A dome showing no weather data is correct, not a bug.

### 3. Fetch props — costs credits

Click **Fetch props**. The estimate appears *before* you confirm:

> `N games × 4 markets = N×4 credits`

**Roughly 4 credits per game** with the four markets enabled in Settings (Rushing Yards, Receiving
Yards, Receptions, Rush+Rec Yards). A single Thursday or Monday game is ~4; a full Sunday slate
~50–60. You have 500 per month. The floor setting (25) stops a fetch that would leave you too low.

The fetch asks for eight sportsbooks **plus Underdog and PrizePicks** — same cost, because The
Odds API bills ten named books as one region. The sportsbooks make the market price; the two pick'em
sites' lines are compared against it, never averaged in.

**A slate is bought once.** A second Fetch for the same date is refused unless you tick **Fetch
again** — the app checks both the stored quotes and the credit ledger, so a fetch that paid but crashed
before saving still counts. Two fetches at once (a double click, or the app and the background job)
can't both pay: only one runs at a time. If you do fetch again, props update in place: lines and
payouts you typed, "not offered" marks, saved slips and closing lines all survive.

### 4. Re-rank — free

Click **Re-rank picks (free)**. Scores every stored prop and builds the board. No credits, so run it
again any time you change a line.

**What the board is** (v2.0.0, since 2026-11-20): only picks worth a look, in three tiers.
**Playable** — you've entered Underdog's payout, the books' price beats it by 2%, and that price is the
books' own at your exact line: **three independent book groups** posted it, agree within 10 points, and
quoted it within the last 6 hours (since 2026-12-01). **Candidate** — no payout yet, a line no tougher
than the books', a real price, and the books at or above the standard break-even (53.5%); or a price read
off the books' **curve between their posted lines**, labelled *Curve-interpolated price (not 3-book
exact line)* — a candidate at most, whatever the payout. Everything else is a **pass**, collapsed under
the table. Expect few or none;
passing is the default. The board keeps at most **Max daily picks** (10), so a whole game — usually
the night game — can miss it.

Don't re-rank to get a missed game back once games have started; open that game's card and use **All
props in this game (free)** instead. It scores the game's props (already fetched, no credits) and
**Add** puts any one of them on the board, leaving every other pick alone. A re-rank keeps closing
lines and any pick you took or put in a slip, but it still rebuilds the rest of the board.

### 5. Enter your pick'em lines ⚠️

Open **Enter your pick'em lines**. Most Underdog lines are **already filled in from the feed** —
marked *from feed* under the box. Check them against the app and fix any that differ; whatever you
type is yours, and the feed never overwrites it. The feed can't see Underdog's discounted picks
(mostly low-line receptions favourites), so those you still type yourself.

**This is the highest-value step in the whole routine.** Picks are scored against the *sportsbook*
line until you do it. If Underdog posts something different, the model is answering the wrong
question. This is how the James Cook edge was found — 100.5 on Underdog against 102 at the book —
and it hit.

The **Edge** column updates as you type. Positive means Underdog is offering a softer number than
the books, which is the edge actually worth having. Under it, **soft line** (green) or **tough line**
(red) means the books give your side at least 1.5 points more — or less — at Underdog's line than at
their own. A soft line is the one edge that has actually held up — but on low lines (under ~20
yards) it's worth less than it looks: tested on 2022–25 games, a yard of line moved the hit rate only
about 70% as much as the model claimed, so the app now credits 0.7 of it. On 2026-10-04 that would
have turned Holani's "green" Higher 9.5 into break-even (it lost).

**Also enter each pick's Payout** — the multiplier Underdog shows for that pick (e.g. `1.71`). A
standard pick pays **1.87×**; Underdog pays less for a side it rates likely and more for one it rates
unlikely. Leave it blank for a standard pick.

**Needs** is then `1 ÷ payout` — the hit rate that pick must reach to be worth taking — green when
the model clears it, red when it doesn't. Real example from 2026-09-27: Kyren Williams Lower 2.5
receptions paid 1.55×, so it needed **64.5%**; the model gave it 55%. It *looked* like a solid pick
and was the worst leg on the slip. Picks priced too short for their probability drop out of the
suggested slips automatically.

**Then read the Books column — this is the one that decides.** It's the sportsbooks' own
probability for that side at your line, from a proper multi-book consensus (each book priced at its
own line, outliers dropped, weighted toward the books that set prop lines). It's **green** only when
books' probability × payout clears **1.02** — a 2% cushion, because the price is itself an estimate.
At a line the books posted, the price is those books' own; it counts only when **three independent
book groups** posted that exact line and agree within 10 points (since 2026-11-30 — one book alone at
your line never borrows the rest of the market's weight). Prices older than **6 hours** when you look
are dropped: a morning fetch can't decide an evening bet (re-fetching a single night game costs ~4).
**Amber** is break-even (1.00–1.02): not an edge. **Red** means you're paying too much. A **"~"** in
front means fewer than three independent books priced it; that's too thin to call an edge, so it's
never green. It also appears when your Underdog line sits more than a point beyond every line the books
posted — an **alternate line** like Tory Horton Lower 14.5 against books at 2.5–6.5 (2026-10-15). There
the number is the curve stretched, not a price: it showed 85%, which is simply the cap the app's
line-shift correction can reach, and on 2021–25 games that method overstated such Unders by 6–14 points.
Alternate-line Unders are **off the table** until a model passes the test in the 2026-10-17 review.
A price at a line no book posted, but between lines they did, is read off their curve: it's muted, not
green, tagged **curve, not 3-book line**, and never Playable. On 347 settled NFL props (80 games) that
read scored no better than a coin flip (−0.0014 skill, calibration slope 0.30), where three agreeing
groups at the exact line scored +0.0066 with a slope of 1.09 (diagnostic, 2026-11-30).

**The PrizePicks column** shows PrizePicks' line and the side the books favour there. PrizePicks
pays the same multiplier whichever side you pick, so a stale line pays in full — that's the classic
pick'em edge Underdog's per-pick pricing removed. Green means the books' probability clears its
5-pick Power Play bar (54.9% a leg) by the same 2% cushion. At its whole-number reception lines
(2, 3) a tie is refunded, and the app accounts for that.

Why the books and not the model: on the first 40 settled picks the model's own probabilities scored
**worse** than the market's, and every pick it rated 8+ points above the market came from
double-counted context (fixed in model v1.5.0). On 2026-09-27 not one pick on the board was green —
the best was Parkinson at exactly break-even — and both slips lost. **Most weeks few or none will be
green. That is the honest answer, not a bug.**

**Running back out.** When a back with recent carries is ruled out, a card above the games lists
his teammates' rushing lines — the books', Underdog's and PrizePicks' — and where the fitted
redistribution expects his carries to go. It's a prompt to check those lines on the venue, not a
pick: a venue still sitting on the old number after the books have moved is the timing edge.

### 6. Mark anything that isn't there

If a recommended prop doesn't exist on Underdog, click **Not offered?** on that row.

It greys out, drops from slip suggestions, and — after the same market comes up empty 8 times — the
app tells you to stop fetching that market and how many credits it's wasting. Props are pulled from
a sportsbook feed, which carries markets pick'em sites don't, so this will keep happening until the
data says which markets to drop.

Entering a line already records the prop as available. You only ever click for the missing ones.

### 7. Build the slip

The **Suggested slips** panel builds slips only from picks the **books** say beat their price (the
default, "The books"). If nothing qualifies it says so — **passing is the +EV play** that week. A
"The model" switch shows model-based slips for comparison, with a warning; don't mistake them for an
edge. Each slip shows a **stake: about X% of your bankroll**, a quarter of the Kelly amount —
full Kelly assumes the probabilities are exact, which they aren't — only when every leg is the books'
own price at a line they posted; otherwise "no stake". A leg whose model probability sits on the
0.33–0.70 clip, or whose books' number is extrapolated past the lines they posted, makes the slip
**not priceable**: no EV at all (the 2026-11-15 24.75× slip read +190% that way). If several suggested
slips share a player, the panel says so — entering more than one stacks the same outcome. Each slip's multiplier is the product of its picks' payouts. **Same-game slips pay a little under that product** (we've seen
1–7%), so type in the total Underdog shows before saving, and tick **"…× is the total Underdog shows for exactly
these picks"**: the slip is then saved as a *confirmed* quote. Changing any leg, line, side or the
total un-ticks it. See [Slip size](#slip-size).

Tick **I actually placed this slip on Underdog** if you really bet it — even when it isn't +EV; it's
saved as *tracked*, not *recommended*, and every real entry belongs in the record. A slip you don't
tick is *simulated*: it never marks picks as taken and never touches the bankroll or P/L. Each saved
leg keeps the line, side and payout you entered, so changing a line later can't change how it settles.
A slip with a curve-priced (or thin, or stale) leg still saves — as *tracked* if you placed it — but is
never *recommended*: the server checks every leg's price when you save, whatever the panel said.

For December's shadow run the app also records, with no extra clicks, how old the books' oldest quote
was each time you type an Underdog line or payout and each time you save a slip (the 6-hour rule is
being tested on those numbers). Older rows have none.

### 8. Closing lines and results — automatic now

**You don't need to do anything.** Closing lines are captured automatically 20–60 minutes before
each kickoff, once per game, by two schedulers that share a lock so they never pay twice:

| | Runs when | Days |
|---|---|---|
| Background job (launchd) | Mac is awake, even with the app closed | Sun, Mon, Tue, Thu, Fri |
| In-app scheduler | The app (`npm run dev`) is running | every day |

The same two schedulers also **settle finished picks** (free, ESPN box scores): a pick becomes
eligible 3½ hours after kickoff, is retried every 30 minutes until ESPN marks the game final, and any
slip it's in settles with it, under Underdog's rules (verified against its Help Center, 2026-11): a
tie counts as a void; fewer than two legs left, or the legs left all on one team, is a full refund;
otherwise a miss loses. When a leg is voided and every other leg hits, Underdog pays a reduced amount
the app doesn't guess — the slip shows **needs payout** on the Parlays page until you type in what
Underdog paid. Tue and Fri are on the schedule for the mornings after the Monday and
Thursday games. A pick ESPN still can't grade after 3 days (usually a name mismatch) is left for the
Results page, and the log says so.

Each check costs nothing unless a game with uncaptured picks is actually due. A capture buys only
the games your picks are in, only the markets they use, and **each game at most once** — typically
1–3 credits per game. (The first version re-bought games it had already done and wasted ~130 credits
on 2026-09-27; that is fixed and was verified live the same night: 3 picks, 1 game, 1 credit.)

**The one requirement: your Mac has to be awake at kickoff.** A sleeping Mac runs neither.

Check it worked: `logs/auto-capture.log` shows a line per run, and captured picks appear under
**Analytics → Model quality → Closing Line Value**. The manual button on the NFL page still works
as a backup.

Why it matters: it compares the market's implied probability when you took the pick against where
the market closed. That converges in *dozens* of bets; win rate takes **thousands**.

---

## Decision rules

### Slip size

**Underdog prices each pick and pays the product.** Confirmed from real entries: three standard picks
at 1.87× each showed as 6.5× (1.87³ = 6.54), and two standard picks are 3.5× (1.87²).

That means **every leg has to beat its own price, whatever the slip size** — `1 ÷ payout`:

| Payout | Needs |
|---|---|
| 1.55× (heavy favourite) | 64.5% |
| 1.71× | 58.5% |
| **1.87× (standard)** | **53.5%** |
| 2.00× | 50.0% |

So size is a question of **how many picks genuinely clear their Needs**, not a bar that changes with
size. Two good legs beat three where the third is marginal. More legs means more variance, not a
lower bar.

> The old "never play 4 legs" rule is **retired**. It came from a fixed 3× / 6× / 10× / 20× ladder,
> where the 4-leg rung was a bad deal. Underdog's per-pick pricing has no such hole.

### Stacking a QB with his own receiver

A quarterback's passing prop and one of his own receivers on the same side are correlated (measured
**+0.34**, n=3,620; the app uses 0.3, rounded down). That raises the chance both land — but Underdog
**re-prices correlated picks** (its Help Center: the multiplier moves down for positive correlation,
up for negative), so a stack is not free value. Since 2026-11-30 the builder no longer prefers a
stack over a stronger pick, and the uplift counts in a slip's EV only once you've confirmed the total
Underdog shows for that slip; before that it's shown as "a stack could add…" and not counted.

Legal on Underdog as long as some other leg comes from a different team, which the builder enforces.

Two things that are **not** correlated and need no thought: receivers who share a quarterback
(+0.003), and legs from two different games (−0.002).

### When to enter your picks

**Night games (Thu / Sun / Mon):** late afternoon, **3–5 hours before kickoff**.
**Sunday 1pm slate:** **Sunday morning, 10–11 AM ET**.
**Never before Friday** for a Sunday game.

Two Underdog rules set up the trade-off:

- Your pick **locks at the number you submitted**. Later line moves never touch you — which argues
  for entering early.
- A player who doesn't play **voids that leg** and the entry pays a reduced amount on the rest (a
  2-pick with a void is refunded) — which argues for entering late.

Roughly, a void removes that leg's payout from the product (Underdog's exact reduced payout is what
you enter when the slip shows *needs payout*):

| Standard picks at 56% each | EV |
|---|---|
| 3-leg | **+14.8%** |
| 2-leg (what a void leaves) | **+9.7%** |

**One voided leg costs about 5 points of EV.** (An earlier version of this page said 11, which was
true under the old fixed 6× → 3× ladder, not under per-pick pricing.) Hunting early lines gains about
**0.27 points** — across 42 entered lines Underdog was softer only twice and *tougher* four times —
so void risk above roughly 5% erases it. Healthy starters sit near that line; anyone with a
questionable tag is well past it. Late is still the default, by a smaller margin than it used to be.

Entering late also makes the picks themselves better: ESPN game injury reports fill in Wednesday
through Sunday, so a Wednesday pick is scored on less information.

Don't cut it too fine either. Entering 20 minutes before kickoff leaves no line movement to measure,
so closing-line value reads zero and you learn nothing that week.

**The one exception is opportunistic.** Browsing Underdog is free. If you happen to see an obviously
stale number, take it — that's a divergence event. Just don't go hunting on a schedule for something
that appears 5% of the time.

> Caveat: every line ever entered here was entered close to game time, so there are **no observations
> of Underdog's early-week numbers**. "Early lines aren't softer" is an inference, not a measurement.

### When to skip

**Skip whenever the board is thin.** A one-game slate often can't produce three picks worth
defending. Reaching for a third leg you don't believe in is exactly how the multiplier wins.

No bet is a free option. There is always next week.

### Which app (Wisconsin, as of Sep 2026)

- **Underdog** — prices each pick: ~6.5% house edge on a coin flip, ~10% on a heavy favourite. Your
  edge there is a **soft line**, not a stale favourite.
- **PrizePicks** — fixed multipliers, so a line the books have moved past still pays the favoured side
  in full. That's the classic pick'em edge; the PrizePicks column flags it. Needs 5-pick entries at
  ~54.9% a leg, and winning accounts report $5 entry caps (anecdotal). Available in Wisconsin.
- **Kalshi / Novig / ProphetX** — the cheapest place to bet a single prop (~3–4.5% per bet, less as
  a maker, no reported limits), but legally contested in Wisconsin right now. Not wired into the app.
- **Sportsbooks** — no mobile app is live in Wisconsin yet (law signed Apr 2026, launch targeted
  2027, under legal challenge).

### Weather

Only matters for **outdoor** stadiums with **wind ≥ 15 mph**. At that threshold unders on game
totals historically hit ~57%, but forecasts verify only about 21% of the time at one day out, so most
of that edge is gone by the time you can act on it.

Temperature is **dead** — no usable pattern, including in freezing games. Don't fade a cold game.

Domes: weather never applies. SoFi and Lambeau both look "outdoor" in some feeds; the app's own
stadium table is the authority.

---

## Reading the numbers honestly

**Break-even is exact.** It comes from the multiplier alone. Trust it.

**Expected value is not.** On the default "The books" setting it uses the books' probabilities, which
are good but still estimates; on "The model" it uses the model's, which have scored worse. None of
them has been shown calibrated against results — the app records where each leg's number came from
(the books' own price at a posted line, the books' curve at another line, or the model), not a
calibration claim. Use EV to rank slips against each other, never as a promised return. When a slip
claims more than 62% per leg the app greys it out — unless every leg is the books' own price at a
line they posted. A whole-number line can tie (a void); EV then counts the tie, not just wins.

**P/L is real money only.** Analytics and the dashboard count settled entries you marked as placed,
in the sport you're viewing; simulated slips, and old entries that couldn't be verified (the stale July
MLB slips, slips with no legs, the 2026-09-10 singles with no pick), are listed as excluded, not hidden.

**Yardage is right-skewed** (since model v1.7.0). A receiver's yards pile up just under his average
and occasionally spike far above it, so a player averaging exactly the line is only ~45% to go over.
The app used a symmetric shape before, and tested against three seasons that shape had only ~39–41%
of games landing above its middle — it was quietly overrating Overs near the line. Passing yards
isn't skewed and keeps the old shape.

**Your record proves nothing yet.** The NFL board is 22-15 (59.5%), and the 95% range runs 43.5% to
73.7% — which contains both a real edge and a coin flip. At a genuine 56% per-leg rate it takes on the
order of a *thousand* 3-leg slips to tell skill from luck. This is why closing-line value matters.

**Confidence score is unproven.** On NFL picks there's no detectable relationship between the score
and outcomes in either direction. It isn't noise-free ranking — treat it as a suggestion.

---

## Credits

- **~4 per game** per prop fetch (4 markets × 1 game)
- Closing lines: 1–3 per game with picks, captured automatically
- Full Sunday ≈ 50–60; Thursday or Monday ≈ 4
- **500/month.** Non-game days cost nothing — the daily job skips them.
- Check remaining in the `/nfl` header. Floor is 25.

Free forever: ESPN schedule, box scores, injuries, gamelogs; Open-Meteo weather; nflverse stats;
loading game context; re-ranking.

---

## Troubleshooting

**Project location**

The project lives in `~/Code/propedge-ai`. The old Documents path still works (it's a link), but
open the new one in VS Code. Background jobs can't run from Documents, Desktop or Downloads.

**Closing lines didn't capture**

Check `logs/auto-capture.log`. If the background job stopped after a node upgrade, re-run:
```bash
zsh scripts/install-auto-capture.sh
```
Late-season Saturday games are covered by the in-app scheduler only (app must be running), unless
you add Saturday (`6`) to `DAYS` in that script.

**Site won't load / connection refused**
```bash
npm run dev
```

**Every page 500s, usually right after I changed the schema**

A migration stales the running dev server's Prisma client. Restart it:
```bash
pkill -f "next dev" && npm run dev
```

**`/nfl` shows no games**

Use **Next slate**. The schedule comes from ESPN and costs nothing. If a real game is missing, the
date is probably being read in the wrong timezone — slates are keyed to **Eastern**, so a Sunday night
game stays on Sunday.

**Fetch button is disabled**

Either no `ODDS_API_KEY` in `.env`, or the estimate would take you below the credit floor.

**Picks look wrong / stale after changing a line**

Click **Re-rank picks (free)**. Costs nothing.

---

## Health check

```bash
npm test          # should be all green
npx tsc --noEmit  # should print nothing
```

Settings that should stay as they are: scoring profile **distribution**, sports **NFL only**, demo
mode **off**, web research **on**.
