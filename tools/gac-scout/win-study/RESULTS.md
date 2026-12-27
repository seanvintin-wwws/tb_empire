# Do the win rates come true? (27 Dec 2026)

**Question:** when swgoh.gg's counters page says a team wins 97%, how often does one player win with it first try?

**Data:** 924 first attacks on ground defences from the cached GAC histories of FireFight and
one opponent, both sides of each battle, so many different players are in it. Rate used:
swgoh.gg's counters page for the exact defence and attack squad, same leader (20+ battles), else for the attack leader.

| Raw rate | Battles | Average raw | Corrected | Actually won |
| --- | --- | --- | --- | --- |
| under 70% | 233 | 54.2% | 54.8% | 57.9% |
| 70 to 80% | 98 | 75.3% | 69.3% | 66.3% |
| 80 to 88% | 142 | 84.5% | 76.3% | 73.2% |
| 88 to 94% | 156 | 91.7% | 83.3% | 82.7% |
| over 94% | 295 | 97.4% | 92.3% | 92.9% |

The corrected column is on the same battles it was fitted on. On rounds held out of the fit (10-fold), log loss went from
0.499 to 0.476: a real but modest gain.

**Fit:** log-odds of winning = 0.177 + 0.657 × log-odds of the raw rate − 0.23 if under 100 battles − 0.482 if only the
leader's figure was available. In a first run (788 battles) a fit on FireFight's own 233 attacks did no better than the
pooled one, so the correction isn't personal. It is also used on GAC Insight rates, which weren't tested separately.
Fleets aren't corrected.

**Limits:** the counters pages are the current ones, not as of each battle, and mostly cover two players' rounds. Relic
gaps at the time of each battle aren't known. Re-run `study.js` when there's more history.
