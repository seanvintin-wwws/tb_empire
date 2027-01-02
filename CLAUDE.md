# CLAUDE.md — read this first in every session on this repo

This repo is Sean's. It holds two tools for Star Wars: Galaxy of Heroes (SWGOH):
- **ROTE map**: interactive Rise of the Empire territory battle map with a roster check and phase planner. Live: https://seanvintin-wwws.github.io/tb_empire/
- **GAC Scout+**: a bookmarklet that scouts Grand Arena (GAC) opponents on swgoh.gg. Live install page: https://seanvintin-wwws.github.io/tb_empire/gac-scout.html

This repo is **public**. Don't put anything private in it.

Longer notes are in `docs/claude/`. Read the one that matches the job before starting:
- `docs/claude/gac-knowledge.md`: how Scout+ works, GAC advice rules, links, past rounds
- `docs/claude/gac-scout-release-log.md`: Scout+ releases (newer than gac-knowledge where they differ), open questions
- `docs/claude/rote-next-updates.md`: ROTE map to-do list
- `docs/claude/rote-discord-findings.md`, `docs/claude/rote-phase6-teams.md`: ROTE teams not yet in the map
- `docs/claude/rote-map-review-round2.md`: ROTE checker design, rejected ideas, live-test method
- `docs/claude/rote-panel-history.md`: the longer wording taken off the map's panels (results, dates, the manual Lothal Phoenix plan)
- `docs/claude/rote-score-log.md`: Sean's territory battle score over time

When something new is decided or learned, update the matching `docs/claude/` file (or this file) in the same pull request.

## Who Sean is
- In game: **FireFight**, ally code **456752632**, about 16M GP, Kyber league (3v3 and 5v5 GAC). His division changes, so look it up (see GAC advice below). Guild: **ANZGC**; he shares tools with guildmates on Discord.
- Not a web developer. Explain hosting, Git and deployment in plain words, no jargon.
- Direct and concise. Wants results, not a running commentary. Australian, timezone Australia/Sydney.

## How to work with Sean (he has had to repeat these, so follow them exactly)
1. **Do the whole release yourself**: branch, commit, push, open the pull request, merge it, wait for GitHub Pages, check the live site. Don't hand him manual steps. He said (20 Nov 2026) Claude may merge its own tested pull requests; that overrides any older note saying he merges.
2. If something blocks you (no push access, a blocked command), say exactly what is blocked in one or two sentences and what he must click to unblock it: the exact page, box and button and where it is on screen. Vague steps make him angry.
3. Test before saying something works: on the live site or a real swgoh.gg profile, in Chrome if available.
4. Keep answers short. One line per change is enough.
5. Ask him only when what he wants is genuinely unclear, two reasonable options give different results, access is missing on every route, or the action is outside this repo. If something fails, work out why and try a safe alternative first.
6. **"Tested" means**: build passes, tests pass, `git diff` checked, the changed behaviour tried (real swgoh.gg profile for Scout+, the planet page for the map), and no console errors. Don't call anything live until the live page is checked.
7. At the end, report in a few lines: what changed, pull request, deploy result, what was checked live, anything left.

**Never**: force-push or rewrite history, touch secrets or repo settings, act on any other repo (especially genskaar/tb_empire), push anything to his game account, press HotUtils "Apply".

## Repo rules
- Commit as Sean: `git -c user.name="Sean" -c user.email="seanvintin-wwws@users.noreply.github.com" commit ...`
- Guildmates contribute through pull requests; only Sean (and Claude sessions he starts) push.
- This repo is a **fork of genskaar/tb_empire. Never open anything against genskaar's repo.** GitHub's `/pull/new/<branch>` link targets genskaar by default (it happened once: genskaar/tb_empire#48, closed).
  - Open pull requests with the REST API (GraphQL, and so `gh pr create`, is blocked in Claude sessions):
    `gh api repos/seanvintin-wwws/tb_empire/pulls -f title='...' -f head='<branch>' -f base=main -f body='...'`
  - In a browser, use only `https://github.com/seanvintin-wwws/tb_empire/compare/main...<branch>` and check the header says seanvintin-wwws / tb_empire.
- Claude sessions push branches, not main. Releases go through a pull request, which Claude merges once tested.
- After merging, GitHub Pages takes about 90 seconds. Check it with `gh api 'repos/seanvintin-wwws/tb_empire/actions/runs?per_page=1'`, then look at the live page.
- Don't push more commits to a pull request branch after it's merged; open a new one.
- After merging, delete the branch.

## ROTE map

### Files
- `index.html` (main map), `html/<planet>.html` (one page per planet), `js/<planet>.js` (planet data: missions, positions, old built-in teams).
- `js/guide_data.js`: recommended teams per mission. **Generated, don't edit by hand.**
- `js/rote-teams.js`: teams as unit IDs with mission rules, used by the roster check. **Generated, don't edit by hand.**
- `js/rote-units.js`: unit catalogue (ID|name|side|faction codes) from swgoh.gg.
- `js/roster-check.js`: roster check (green / amber / red per mission) and the phase planner.
- `tools/guide/guide_raw.json`: the swgohrote.com guide (Nov 2026).
- `tools/guide/build.js`: turns the guide into `js/guide_data.js`. **All guild changes go in here**:
  - `OVERRIDES`: replace a mission's whole team list.
  - `EDITS`: per mission: `drop` teams by leader, `top` (move a leader first), `fill` (replace a team's members), `note` (add a note to a team), `add` (insert a team at a position), `prio` (priority team: the planner puts it on this mission when no other mission is lost).
  - `NOTES`: yellow note above a mission's team list.
  - `WARN`: **big red box at the very top of the mission panel**, for things that cost a failed attempt.
  - `TITLE`: mission name at the top of the panel (e.g. `zeffo:c2` "Imperial AT-ST mission").
  - `SHORT`: shorter wording for the guide's own long notes.
  - `RESERVED`: units needed on another mission in the same phase; teams using them are dropped there.
- `tools/rote/build_teams.js`: turns `js/guide_data.js` + planet files + `js/rote-units.js` into `js/rote-teams.js`. Name lookups are in its `CH` (unit names and shorthand) and `CATWORD` (faction words like "Wookiees", "+2 Sith") tables.

### Rebuild after any change (three separate commands, in this order)
```
node tools/guide/dump_old.js
node tools/guide/build.js "Nov 2026"
node tools/rote/build_teams.js
```
- `dump_old.js` writes `tools/guide/old.json` (git-ignored). It stops with an error if a planet file can't be read.
- Always pass `"Nov 2026"` (the guide date shown on the map). Without it, build.js writes today's date instead.
- `build_teams.js` stops with an error, and leaves `js/rote-teams.js` as it was, if a planet file can't be read, a name isn't understood, a mission disappears or a team newly breaks a mission's rules. The one known bad team is in its `KNOWN_BAD` list. Removing a mission on purpose: add `--removed-ok`.
- `.github/workflows/generated-files.yml` rebuilds the ROTE files and Scout+ on every pull request that touches them, and fails if the committed copies differ.
- **New unit in the game**: add it to `js/rote-units.js` and bump its `?v=`. Until then the roster check won't use it to fill a slot that needs a side or faction.
- Check with `git diff` that only the missions you meant to change moved.

### Map rules (Sean's)
- **Keep panels short** (24 Dec 2026: "Some of the panels have so much wording I don't read them"). One or two short sentences per warning, note or team, only what changes what you do. No dates, points or history on screen (except the "swgohrote.com, Nov 2026" line, which shows how old the team list is): those go in `docs/claude/rote-panel-history.md`. No Requirements section (obvious in game). "Your own lineup" shows only when no recommended team is ready. Only the first 4 recommended teams show; the rest are behind "N more teams". When `roster-check.js`, `guide_data.js` or `rote-teams.js` changes, bump the `?v=` date on their script tags (always `guide_data.js` and `rote-teams.js` together: an old copy of one puts notes on the wrong teams) in `html/*.html` so browsers fetch the new copy.
- **Unit and ship names in full, as in game.** Never shorthand like FCI or Tie Dorito.
- **Points first.** Combat and fleet missions earn Territory Points; special missions only give tokens. The planner fills points missions first and specials with leftover units. Never prioritise specials.
- A unit fights once per phase across all planets. Units placed in operations (platoons) can't fight that phase.
- Ground missions need 5 units. Exceptions: Lord Vader solo, Darth Vader solo, Bracca Cere + Cal, Tatooine Mandalore unlock (3).
- Special missions: one attempt per TB per player, win or lose.
- Guild plan by day (planets, star targets, sandbags) is `GUILD_PLAN` in `js/roster-check.js`; the Day 1 to 6 buttons tick those planets. Source: HotUtils, My Territory Battles (Sean, 24 Dec 2026: Zeffo 3 stars on Day 3). Change only that list when the plan changes. Missions on sandbagged planets are still planned, just labelled.
- Mission keys are `planet:cN`, matching the mission names in `js/<planet>.js`. Phases: 1 Mustafar/Corellia/Coruscant; 2 Geonosis/Felucia/Bracca; 3 Dathomir/Tatooine/Kashyyyk/Zeffo (bonus); 4 Haven/Kessel/Lothal/Mandalore (bonus); 5 Malachor/Vandor/Ring of Kafrene; 6 Death Star/Hoth/Scarif.
- Colours: green = a recommended team is ready; amber = only "your own lineup" (a guide lead plus any units of the right faction) is ready; red = not ready.

### Guild-tested results already in the map (keep them)
- Hoth Aphra (`hoth:c4`): Doctor Aphra + IG-90, BT-1, 0-0-0, IG-88. Wins every time.
- Geonosis Acklay (`geonosis:c2`): **priority team** Great Mothers + Morgan Elsbeth, Night Trooper, Death Trooper (Peridea), Nightsister Zombie. Easy full auto.
- Geonosis Geonosians (`geonosis:c5`, 5x Geonosians R7+): red warning to remod first. Sean failed his first attempt unremodded. **Guild tested 2/2 (9 Dec 2026)**, remodded: Geonosian Brood Alpha, Geonosian Soldier, Geonosian Spy, Poggle the Lesser, Sun Fac, all Relic 7 (added as the mission's only team).
- Felucia Young Lando (`felucia:c2`): second team, guild tested win (9 Dec 2026): The Mandalorian and Grogu (R10) + Young Lando Calrissian, Zeb Orrelios (New Republic Pilot), Grogu & Anzellans, Cara Dune (R7). Use it when Lord Vader is busy elsewhere.
- Zeffo Clones (`zeffo:c3`, special, 5x Clone Troopers R7+): red warning to remod; Sean got wiped unremodded (10 Dec 2026) after an easy win in the Nov TB: Captain Rex died on the enemy's first move. Warning says remod Captain Rex first (speed, health, protection).
- Zeffo Imperial AT-ST (`zeffo:c2`, Unaligned Force Users): red warning recommends remodding and saving Commander Ahsoka Tano (Sean, 24 Dec 2026). **Guild tested 2/2 (24 Dec 2026)**: Ahsoka Tano + Cere Junda, Padawan Sabine Wren, Ahsoka Tano (Fulcrum), Commander Ahsoka Tano.
- Malachor Dark Side combat (`malachor:c6`, Dark Side or Neutral R9+): **priority team**, guild tested 2/2 full auto (12 Dec 2026): Sith Eternal Emperor + Darth Revan (R10), Darth Malak, Darth Malgus, Yoda (Dark Side Vision) with omicron (R9).
- Lothal Light Side combat (`lothal:c2`): **priority team**, guild tested (Sean, 26 Dec 2026: "works really well here"): Boss Nass + Jar Jar Binks, Captain Tarpals (omicron), Gungan Phalanx, Gungan Boomadier, all Relic 9. Ahsoka Tano + leftovers is now the second choice.
- Lothal Phoenix (`lothal:c3`): the red remod warning was **removed** at Sean's request (12 Dec 2026): easy 2/2 full auto with Captain Rex. That team (Hera Syndulla + Captain Rex, Ezra Bridger, Kanan Jarrus, Zeb) is now a guide team, so the mission shows green. Guild tested 2/2 (28 Nov 2026): Hera Syndulla, Captain Rex, Ezra Bridger, Kanan Jarrus, Garazeb "Zeb" Orrelios, all R8, remodded, platoons 6/6.
- Mandalore Bo-Katan (`mandalore:c3`): red warning to remod; Sean got 1/2 on full auto unremodded with Padawan Sabine Wren (27 Nov 2026). **Top team, guild tested 2/2 full auto (28 Nov 2026)**: Bo-Katan (Mand'alor) + The Mandalorian and Grogu, The Mandalorian, The Mandalorian (Beskar Armor), IG-12 & Grogu, remodded, platoons 4/6. `build_teams.js` maps "The Mandalorian and Grogu" to GLMANDOGROGU (it used to split on " and ").
- Mandalore Dark Trooper Moff Gideon (`mandalore:c6`): red warning suggests remodding (Sean, 26 Dec 2026: "always a close call"). It wins on full auto unremodded, but only just.
- Mandalore combat (`mandalore:c2`): red warning to wait for platoons to fill and remod before the Rotta the Hutt team; Rotta got 1/2 with Gamorrean Guard's omicron, unremodded, platoons 4/6 (28 Nov 2026).
  - **Priority team** (12 Dec 2026): Supreme Leader Kylo Ren (R10) + Rey (Dark Side Vision), Kylo Ren (Unmasked), General Hux, Sith Trooper (R8): works well on full auto. The "Pause & target in wave 2" lines for Pirate King Hondo Ohnaka, Lord Vader and Omega (Fugitive) were removed at Sean's request. `tools/guide/build.js` EDITS now support `how` (replace a team's how-to line by leader).
- Kashyyyk Tarfful (`kashyyyk:c6`, 5x Light Side Wookiees R7+): Tarfful + any 4 Relic 7 Light Side Wookiees wins, so it must show **green**. Sean had to say this more than once.
- Also in `tools/guide/build.js`: Zeffo, Kashyyyk Saw, Haven, Lothal, Vandor, Dathomir and Mustafar guild edits, with reasons in their notes.

### Live testing the map
- The live site only shows main. For a branch, test locally (serve the repo folder and open `html/<planet>.html`) or test right after merging on the live site.
- The map's browser storage is shared with Sean's real use: clear `rote:open` after testing, **never remove `rote:allyCode`**.

### To do next ROTE
See `docs/claude/rote-next-updates.md`.

## GAC Scout+

### Files, build, tests
- Edit the readable source `tools/gac-scout/scout_plus.js` (one big IIFE; `const VERSION` near the top; current main is 3.21.1). ANZGC only since 3.21.0: `GUILDS` / `ALLOW` near `run()`, checked against the signed-in swgoh.gg account. Bump VERSION for each release.
- Build: `node tools/gac-scout/build.js` writes `js/gac-scout-plus.js` and `gac-scout.html`.
- Tests: `node --test tools/gac-scout/test/scout.test.js`. `.github/workflows/gac-scout-tests.yml` runs them and the build on every pull request that touches `tools/gac-scout/`.
- `.github/workflows/hotutils.yml` runs daily (19:23 UTC) and commits `data/hotutils/*.js` ("HotUtils meta for GAC Scout+" commits). Leave those commits alone.

### Live testing a branch build
- jsdelivr refuses this repo. In a swgoh.gg tab, `fetch('https://raw.githubusercontent.com/seanvintin-wwws/tb_empire/<sha>/js/gac-scout-plus.js')`, put the text in a `<script>` element and append it.
- Scout+ draws inside a shadow root: `document.getElementById('gac-scout-plus').shadowRoot`.
- Before testing anything that changes Sean's saved defence (Fill, Clear, zones), back up `localStorage['gacScoutPlus:settings']`, restore it afterwards, and remove the overlay so the in-memory copy can't save over it.
- Testing on another profile overwrites the saved report (`localStorage['gacScoutPlus:report']`); re-run his current opponent afterwards.

### Getting his real defence into Scout+ (do this each round, before advice)
HotUtils shows his full defence only while a round is live (afterwards, only squads that were attacked). In Chrome: read
`hotutils.com/apps/gac?tab=overview` ("My defense"), then in a swgoh.gg tab set
`localStorage['gacScoutPlus:import'] = JSON.stringify({ me: '456752632', opp: '<their ally code>', fmt: '3v3', complete: true, squads: [{ units: ['Leader', 'Unit', 'Unit'], zone: 'Front Top' }, …] })`
and scout that opponent. List **every** ground squad he has placed, leader first, by in-game name or unit ID. `fmt` is the live
round's format: `'3v3'` with 3 units a squad, `'5v5'` with 5. Set `complete: true` only if the number of squads matches what
HotUtils shows in every ground zone; that gives the "matches the game" tick, anything else takes it off. The list waits until
`me`, `opp` and `fmt` match the scout. If a name isn't recognised the whole list is refused and Scout+ says so.

### Design rules (Sean's)
- The goal is **less time spent on the game**: cut manual input, make checking simpler, don't add things to read or do.
- No typing character names. Any input is checkbox-style.
- The tool uses data only, not Sean's match experience. His lessons go in `docs/claude/`, not into the tool.
- **Keep the auto-updating loader bookmark.** Non-negotiable.
- He won't scroll to the bottom of the Decision brief. Warnings live in the export and saved report, not on screen. Anything taken off the screen must stay in the export.
- **Screen vs export** (28 Dec 2026): he scouts, exports, and gives the export to Claude. On screen he uses the Decision brief, When they attack and Roster compare; the other tabs sit behind More. Simplify the screen freely, but never remove or shorten anything in the export.
- Zones are **North / South / Trap** (plus Fleet) everywhere, never Front top / Front bottom / Back.

## GAC advice (if Sean asks in this repo)
- **Defence**: pick from meta hold %, never gut feel or tiny samples. Check all three sources for the **exact squad in the exact lead order he runs**:
  1. swgoh.gg GAC Insight for his league and division: from his Scout+ report, or ask him to look it up. Claude never opens Insight itself. If there's no figure, say so.
  2. HotUtils squad meta for his league (his GAC overview at hotutils.com/apps/gac?tab=overview shows his actual in-game defence).
  3. https://swgoh.gg/gac/squads/?sort=percent
- **GAC Insight: Claude never touches it; Scout+ asks a little.** swgoh.gg shut off Sean's access on 28 Dec 2026 over heavy requests from Claude's studies and Scout+, then restored it. Their public reply asked to keep the tool off Insight; Sean says a later private message was "use it less" (30 Dec 2026). So Scout+ makes at most 100 Insight requests per opponent and 300 per event (Sean's number, 30 Dec 2026; swgoh.gg gave none), per person, only for people who ticked it on (on from the start for Sean; guildmates opt in because their own access is at stake), only when they press Scout, and stops for a day at the first refusal. Don't loosen those limits or remove their tests unless Sean asks. No Insight studies, scripts, scheduled checks or Claude browser sessions. If Claude must run Scout+ on swgoh.gg, set `window.__gacScoutNoInsight = true` first, and keep test scouts to one or two (he told Claude to stop spamming the site).
- Check he owns the datacron a hold % assumes (https://swgoh.gg/p/456752632/datacrons/).
- **Compare every strong team as defence and as attack** before giving it a job (Sean, 29 Dec 2026: The Mandalorian and Grogu, an 86% hold, had been kept for a 42% attack). His saved defence can predate new units: check for strong defences missing from it.
- Only suggest swapping a defence out if he won't need it for attack against this opponent. Confirm his actual in-game defence (his screenshots or HotUtils overview) first; Scout+'s saved list can lag.
- Before excluding a team or unit, check his real defence list. (Third Sister was wrongly excluded once and cost a 100% counter.)
- **Counters**: the default swgoh.gg counters page `https://swgoh.gg/gac/counters/<UNIT_ID>/`, not a season-filtered view. Check every visible opponent squad yourself. Say which source each number came from.
- **Kill orders**: only from internet guides (matchup guides, videos, Reddit). Never work them out from unit kits. If none found, say so.
- **Omicrons**: check the omicron's game mode matches (GAC / TB / TW / raid / conquest). Use swgoh.gg's ability report or grandmasterbot.com/omicrons. If unsure whether an opponent has a GAC omicron, assume they do.
- Flag any counter or hold rate based on fewer than about 20 battles.
- **HotBot compare**: keep using it each round (Sean, 28 Dec 2026). Run it for him when his Discord is open in Chrome (checked 28 Dec 2026): in the private chat with HotBot (`discord.com/channels/@me/961702273443061791`) type `/compare`, pick **/compare allycode**, enter the opponent's ally code (digits only) and press Enter; the image takes about a minute. Click it and zoom in to read it. **Only `/compare`**: never press Approve And Place, Place, Edit or Choose Datacrons there (they push to the game), never post in servers or message people. If Discord isn't open, give him `/compare allycode` and the ally code to run himself. Set it against swgoh.gg's player data for both accounts (https://swgoh.gg/api/player/<ally>/, `data.last_updated`; mod speed = secondary `stat_id` 5 / 10000). Use the newer one: a higher GP, relic or mod count means later data. Say which was used and how old swgoh.gg's copy is. The compare has no hold %: weigh Insight, HotUtils and swgoh.gg squads for that (battle count, division, season, datacrons, omicrons, relics), then give one realistic figure and say why.
- When he says Scout+ has run and is open in Chrome, read its output first (`JSON.parse(localStorage.getItem('gacScoutPlus:report')).md`) instead of redoing the analysis.
- "New opponent time" plus North/South screenshots = the **opponent's** visible defence, not his.
- Unclear portrait: check the meta and his Scout+ export first; only ask if still unclear. Shorthand he uses: HFM = Maul (Hate-Fueled), PKHO = Pirate King Hondo Ohnaka, CAT = Commander Ahsoka Tano.
- Against Darth Jar Jar / The Ronin / Yoda (Dark Side Vision), suggest Maz Kanata / Kix / Quiggold (easy win, 17 Nov 2026).
- **Never press HotUtils "Apply" or push anything to the game.**
- He's happy to be asked to run a question past other AI tools (Copilot unlimited; Perplexity has limited free credit).
