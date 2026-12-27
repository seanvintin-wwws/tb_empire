# Do the win rates come true? (27 Dec 2026)

**Question:** when swgoh.gg's counters page says a team wins 97%, how often does one player win with it first try?

**Data:** 788 first attacks on ground defences (204 in 3v3, 584 in 5v5) from the cached GAC histories of FireFight and
one opponent, both sides of each battle, so many different players are in it. 233 are FireFight's own attacks. Rate used:
swgoh.gg's counters page for the exact defence and attack squad (20+ battles), else for the attack leader.

| Raw rate | Battles | Average raw | Corrected | Actually won | FireFight's own: won |
| --- | --- | --- | --- | --- | --- |
| under 70% | 188 | 52.8% | 54.6% | 56.4% | 50% of 24 |
| 70 to 80% | 94 | 74.9% | 69.5% | 68.1% | 75% of 20 |
| 80 to 88% | 104 | 84.3% | 76.0% | 74.0% | 71% of 35 |
| 88 to 94% | 141 | 91.5% | 83.4% | 83.7% | 88% of 56 |
| over 94% | 261 | 97.4% | 92.5% | 92.7% | 95% of 98 |

The corrected column is on the same battles it was fitted on. On rounds held out of the fit (10-fold), log loss went from
0.494 to about 0.474 overall and from 0.385 to about 0.376 on FireFight's attacks: a real but modest gain.

**Fit:** log-odds of winning = 0.205 + 0.658 × log-odds of the raw rate − 0.415 if under 100 battles − 0.422 if only the
leader's figure was available. A fit on FireFight's 233 attacks alone did no better than the pooled one, so it isn't
personal. The same correction is used on GAC Insight rates, which weren't tested separately. Fleets aren't corrected.

**Limits:** the counters pages are the current ones, not as of each battle, and mostly cover two players' rounds. Relic
gaps at the time of each battle aren't known. Re-run `study.js` when there's more history.
