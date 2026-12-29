# How much are relic levels worth? (28 Dec 2026)

**Question:** Sean's R9 Gungans get the same hold % as everyone else's. How much better does a high-relic squad really do?

**Data:** swgoh.gg GAC Insight, Kyber (all divisions), season 86, 5v5. The 22 most used matchups, each split by relic
level on both sides (`data-5v5-s86.json`: attack leader, defence leader, all battles [n, attacker wins], then attacker and
defender groups for R6 to R10: [exactly that level on every unit: n, wins; at least that level: n, wins]).

**Example:** Boss Nass's team holds 8.3% of 75,328 battles, and 18.8% of 675 when all five are R9+.

**Fit** (`python3 fit.py`, log-odds of the attacker winning, against the same matchup at all relics): 0.427 per relic level,
with the usual level for a squad = 5.55 + 3.32 x the share of its battles where every unit was R7+. Attack alone 0.34, defence
alone 0.50. Error on matchups left out of the fit: 0.367 with no relic effect, 0.241 with the old guess (0.16 a level) at its
best, 0.174 with this one.

**Used in Scout+:** 0.427 for hold %. For attack 0.28, because the win % correction (`calWin`) shrinks raw differences by 0.657.
No difference was measured between R6 and lower levels for the one squad checked (Boss Nass), so R0 to R5 count as R6.

**Limits:** players with R9 teams usually have better mods too, so part of this is mods. **3v3 isn't measured yet**, so it
uses the 5v5 figures: swgoh.gg's read limit stopped the study.

**Reading Insight:** `d_unit_relic_range=UNIT|9:12` (comma-separated units must all match; only the lower number works) and
`d_unit_relic_key=UNIT:9` (any one may match). swgoh.gg's codes are relic + 2. `a_` for the attacker. About 420 reads used up the
account's allowance on 28 Dec 2026, and it was still blocked more than 24 hours later: keep studies under 200 reads.
