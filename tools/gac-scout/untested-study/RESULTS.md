# Can a 5v5 hold rate stand in for a missing 3v3 one? (30 Dec 2026)

**Question:** a new leader (Embo & Keibu) has no 3v3 record. Is its 5v5 hold rate any use?

**Data:** HotUtils' daily copies in `data/hotutils` (3v3 season 85, 5v5 season 86): 3v3 squads with 500+ battles whose three
units were also set together, same leader, in 5v5 squads with 1,000+ battles.

**Result** (`fit.py`; each leader left out in turn; hold rates as shares, so 0.054 = 5.4 points):

```
KYBER: 154 squads, 55 leaders, a -0.559 b 0.676, off by 0.054 (average: 0.072), 80% range -0.89 to 0.54
AURODIUM: 178 squads, 52 leaders, a -0.534 b 0.650, off by 0.049 (average: 0.075), 80% range -0.75 to 0.52
CHROMIUM: 141 squads, 49 leaders, a -0.357 b 0.716, off by 0.057 (average: 0.094), 80% range -0.74 to 0.52
BRONZIUM: 152 squads, 42 leaders, a -0.172 b 0.844, off by 0.054 (average: 0.134), 80% range -0.63 to 0.46
CARBONITE: 125 squads, 37 leaders, a 0.010 b 0.963, off by 0.061 (average: 0.174), 80% range -0.65 to 0.36
```

It beats guessing the average in every league, but not by a lot in Kyber. Embo & Keibu: 28% in 5v5 gives about 23% in 3v3,
80% range 11 to 34%.

**Used in Scout+ 3.20.0:** shown as "Worth a test" with the range. Never in scores, swaps or the attack plan.

**Limits:** the two seasons had different datacrons, and leaders in both lists are established ones, so a brand new team may
behave differently. The two partners are picked by datacron, omicron and relic, not by results. Leaders with some 3v3 record
but a new line-up (Captain Carson Teva with Adelphi Ranger) aren't covered. The fit isn't refitted automatically.
