// Builds GAC Scout+ for the site:
//   js/gac-scout-plus.js  minified script that the loader bookmark pulls in (always the latest version)
//   gac-scout.html        install page with the loader bookmark and the How it works notes (linked from the tool)
// Usage: node tools/gac-scout/build.js   (needs terser: npx terser is used)
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..', '..');
const src = path.join(__dirname, 'scout_plus.js');
// ascii_only: every non-ASCII character becomes a \u escape, so the bookmark survives any copy/paste or URL handling
const min = execFileSync('npx', ['--yes', 'terser', src, '--compress', '--mangle', '--ecma', '2020', '--format', 'ascii_only=true'], { encoding: 'utf8' }).trim();
if (/[^\x00-\x7f]/.test(min)) throw new Error('non-ASCII left in the minified script');
const version = (fs.readFileSync(src, 'utf8').match(/const VERSION = '([^']+)'/) || [])[1];
fs.writeFileSync(path.join(root, 'js', 'gac-scout-plus.js'), min + '\n');

const URL_ = 'https://seanvintin-wwws.github.io/tb_empire/js/gac-scout-plus.js';
const loaderSrc = `(()=>{if(!/(^|\\.)swgoh\\.gg$/.test(location.hostname)){alert('GAC Scout+ runs on swgoh.gg. Open swgoh.gg in this tab, then click the bookmark again.');return}var s=document.createElement('script');s.src='${URL_}?v='+Date.now();s.onerror=function(){alert('GAC Scout+ could not load from ${URL_.split('/')[2]}. Check your connection or ad blocker, then click the bookmark again.')};document.body.appendChild(s)})()`;
// The bookmark is fully percent-encoded, so no browser has anything left to rewrite when it saves it.
// (There used to be a second, full-code bookmark as a fallback. It never updated itself and hit Firefox's bookmark
// size limit, so it was dropped in v3.7: the loader above is the only bookmark.)
const loader = 'javascript:' + encodeURIComponent(loaderSrc);
for (const [name, url, want] of [['loader', loader, loaderSrc]]) {
  if (decodeURIComponent(url.slice('javascript:'.length)) !== want) throw new Error(name + ' bookmark does not decode back to its source');
  new Function(want); // must parse
}
const attr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const txt = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>GAC Scout+: scout your GAC opponent</title>
<meta name="description" content="Scout your SWGOH Grand Arena opponent: counter odds, a no-reuse battle plan, a defence planner, round-by-round history and a roster comparison.">
<meta property="og:title" content="GAC Scout+ for SWGOH">
<meta property="og:description" content="One-click scouting of your Grand Arena opponent on swgoh.gg: counter odds, battle plan, defence planner, zones and round-by-round history.">
<meta property="og:type" content="website">
<meta property="og:url" content="https://seanvintin-wwws.github.io/tb_empire/gac-scout.html">
<meta name="theme-color" content="#1f6feb">
<style>
body{background:#0b0f1a;color:#dde3f0;font:16px/1.6 system-ui,-apple-system,Segoe UI,sans-serif;max-width:820px;margin:40px auto;padding:0 18px 60px}
h1{font-size:34px;margin:0 0 4px;color:#8cc8ff}h1 span{color:#ffd166}h2{font-size:20px;margin:34px 0 10px;color:#8cc8ff}
.lead{color:#9aa6c0;margin:0 0 22px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px}
.f{background:#111829;border:1px solid #263050;border-radius:12px;padding:14px}.f b{display:block;margin-bottom:4px}.f p{margin:0;color:#9aa6c0;font-size:14px}
.btn{display:inline-block;background:#1f6feb;color:#fff;padding:14px 26px;border-radius:10px;font-weight:700;text-decoration:none;cursor:grab;font-size:18px}
.btn2{background:#263050;font-size:15px;padding:10px 18px}
textarea{width:100%;height:80px;font:11px/1.3 ui-monospace,monospace;background:#111829;color:#dde3f0;border:1px solid #263050;border-radius:8px;padding:8px}
.copy{margin-top:6px;background:#111829;color:#dde3f0;border:1px solid #263050;border-radius:8px;padding:8px 14px;font:inherit;cursor:pointer}
.note{color:#9aa6c0;font-size:14px}li{margin:6px 0}code{background:#111829;border:1px solid #263050;border-radius:5px;padding:1px 5px}
details{margin-top:14px}summary{cursor:pointer;color:#8cc8ff}
</style></head><body>
<h1>GAC Scout<span>+</span></h1>
<p class="lead">Scout your Grand Arena opponent in one click on swgoh.gg. Version ${version}. For ANZGC members only.</p>
<div class="grid">
<div class="f"><b>Counter odds</b><p>Your two GAC histories blended with swgoh.gg's counters page, matched to their exact defence squad when there's enough data, and adjusted for your relic levels.</p></div>
<div class="f"><b>Battle plan</b><p>The best combination of your counters against the defences they usually set, never reusing a unit or anything on your defence.</p></div>
<div class="f"><b>Decision brief</b><p>Keep, remove or add for each of your defence squads, on all three hold-% sources, then the line-up, datacrons and a short attack plan. The short view (the default) gives one line per squad; switch to Full for everything.</p></div>
<div class="f"><b>Your defence</b><p>One click fills it from the defence you set in your last round; tap ✕ on anything you've changed. The plan stops using those units. Saved for rounds 2 and 3.</p></div>
<div class="f"><b>Their actual defence</b><p>Once their defence is up, tick the teams you can see in game and the attack plan uses exactly those instead of guessing from their history.</p></div>
<div class="f"><b>Defence planner</b><p>Squads you own that hold best against the attack teams your opponent uses. Keeps GLs for attack unless you say otherwise.</p></div>
<div class="f"><b>Zones and banners</b><p>Where they usually put each team (North, South, Trap, Fleet), and counters ranked by expected banners.</p></div>
<div class="f"><b>HotUtils meta</b><p>HotUtils' defence hold % for your own league (live datacrons only) loads automatically from a daily copy. It sits beside swgoh.gg's all-league figure.</p></div>
<div class="f"><b>Speed check</b><p>A ⚡ warning when the team you're attacking is clearly faster than your counter (30+ speed on the fastest unit).</p></div>
<div class="f"><b>Datacrons</b><p>Your datacrons and theirs are in the odds: each counter and defence is rated from battles with the datacron strength each side can actually bring, and the plan never uses one datacron twice.</p></div>
<div class="f"><b>Export for AI</b><p>Every tab in one file, plus their round-by-round history (scores, first attack times, what held and what they dropped), ready to upload to an AI assistant.</p></div>
<div class="f"><b>Their attacks</b><p>What they win with and which defences stopped them.</p></div>
<div class="f"><b>When they attack</b><p>Their usual attack hours in your time zone, and average delay.</p></div>
<div class="f"><b>Roster compare</b><p>GP, GLs, relic counts, zetas, omicrons, ships, and every unit side by side, A to Z, characters and ships separately.</p></div>
</div>

<h2>1. Install (once)</h2>
<p><b>Computer:</b> show your bookmarks bar (Ctrl+Shift+B, or Cmd+Shift+B on Mac), then <b>drag this button onto it</b>:</p>
<p><a class="btn" href="${attr(loader)}" onclick="alert('Drag this button to your bookmarks bar instead of clicking it.');return false;">GAC Scout+</a></p>
<p class="note">This bookmark is tiny: it loads the latest GAC Scout+ from this site each time, so you get updates without reinstalling.</p>
<p class="note">Can't drag it, or on a phone? Copy the code below, bookmark any page, then edit that bookmark: name it <b>GAC Scout+</b> and replace its URL with the code. If you opened this page from Discord on a phone, open it in Chrome or Safari first (Discord's built-in browser can't save bookmarks).</p>
<textarea id="code" readonly>${txt(loader)}</textarea>
<button class="copy" data-for="code">Copy code</button>

<h2>2. Use it</h2>
<ol>
<li>Sign in to swgoh.gg with your own account, with your ally code linked. Scout+ checks that you're in ANZGC each time you press Scout.</li>
<li>Open any page on <a href="https://swgoh.gg" style="color:#8cc8ff">swgoh.gg</a>. If you open your opponent's profile, their ally code fills in and it starts straight away.</li>
<li>Click the <b>GAC Scout+</b> bookmark. On Android Chrome, type <code>GAC Scout+</code> in the address bar and tap the bookmark.</li>
<li>The first time, enter <b>your own</b> ally code too. It's remembered in your browser, and you can change it in the header.</li>
<li>Press <b>Scout</b>. The first run takes about a minute, or 2 to 4 minutes with GAC Insight ticked on. Later runs are much faster because finished rounds and swgoh.gg counters pages are cached.</li>
<li>HotUtils' hold rates for your league load by themselves. Only if the summary says they couldn't be loaded: open the HotUtils link there, copy that page (Ctrl+A, Ctrl+C) and paste it into the box.</li>
<li><b>Format</b> on Auto follows the GAC event running now (3v3 or 5v5). Between events it uses their latest finished event. Your saved defence is kept separately for 3v3 and 5v5.</li>
<li>Under <b>Your defence</b> (More ▸ Battle plan), press <b>Fill from my last round</b>, then tap ✕ on anything you've changed. The battle plan won't use those units. Do this when a new GAC event starts; the list carries over to rounds 2 and 3.</li>
<li>Once your opponent's defence is up, open <b>Their actual defence</b> above the attack plan and tick the teams you can see in game.</li>
</ol>

<h2>If it doesn't work</h2>
<ul class="note">
<li><b>Nothing happens, or it says it only runs on swgoh.gg:</b> the bookmark has to be clicked while a swgoh.gg page is open in that tab.</li>
<li><b>"swgoh.gg wouldn't give me...":</b> reload the swgoh.gg page, pass its "checking your browser" step, sign in to swgoh.gg if it asks, and click the bookmark again.</li>
<li><b>"GAC Scout+ is for ANZGC members":</b> sign in to swgoh.gg and check your own ally code is linked. If you've just joined the guild, update your profile on swgoh.gg first.</li>
<li><b>"Couldn't find a player":</b> check the ally code. Both players need a profile on swgoh.gg.</li>
<li><b>Some pages didn't load:</b> swgoh.gg was busy. Press Scout again after a minute; pages already read are remembered.</li>
<li><b>No history for a new opponent:</b> swgoh.gg may not have their GAC rounds, or they haven't played this format recently. Try the other format.</li>
</ul>

<h2 id="how">How it works</h2>
<ul class="note">
<li><b>Battles</b>: both players' GAC histories on swgoh.gg (up to 8 seasons, same format), plus swgoh.gg's counters page for each defence, and a page of its own for up to 20 of their likeliest squads (a leader's page lists only its 50 most seen matchups). Exact-squad data is used where it has 20+ battles, otherwise any team with that leader. Format: Auto uses the GAC event running now, or their latest finished event between events.</li>
<li><b>Est. for you</b>: swgoh.gg win rate, lowered to what players really win first try (checked on 924 battles; lower again for thin data), worth up to 30 battles, plus your two histories and up to 3 relic levels' difference. Up to three of the riskiest battles name a team to hold back. Data labels: solid 20+, some 6–19, thin 5 or fewer battles.</li>
<li><b>Battle plan</b>: up to 18 of their likely defences (or exactly the ones you ticked under Their actual defence); every combination of your top 4 counters for the 9 most likely, then the best free counter for the rest. No unit reused; nothing on Your defence used. Most banners = win chance × banners per win.</li>
<li><b>Decision brief</b>: keep/remove/add (a swap needs +3 points, an equal or better meta hold % and 20+ battles behind its score), line-up by zone, datacrons (#N) and a short attack plan. <b>Defence as a package</b> sends each of their attack teams at the squad it beats most easily (Hungarian method, one attack per squad). The short view gives one line per squad: the hold % that decides it and whether the three sources agree (within 5 points). Known gaps are worked out too, but only kept in the export.</li>
<li><b>Fill from my last round</b>: the squads, zones and fleet from your latest round on swgoh.gg. swgoh.gg lists a round once its event is over and only records defences that were attacked, so add anything missing.</li>
<li><b>Suggested defence</b>: meta squads you own at R5+ plus squads from the histories, scored half on meta hold %, half against the attack teams they use. A ranking guide, not a calibrated chance. GLs left out while the switch is on.</li>
<li><b>Two hold-% sources</b>, always exact squad, leader first: HotUtils (whole league, live datacrons; a daily copy kept on this site, or pasted) and the swgoh.gg squads page (all leagues). ⚠ marks a better lead order. Counters never come from HotUtils. swgoh.gg GAC Insight (your own division) is added if you tick it on. It uses your swgoh.gg login and stops at 100 requests per opponent, because swgoh.gg cuts off heavy use.</li>
<li><b>Datacrons</b>: a datacron counts for a squad by alignment (tier 3), faction (6) or a named character (9). Each of your defence squads gets one (character matches first), never shared and kept out of attacks; the rest go to attacks, then the suggested defence. Theirs go to their likely defences, then attack teams. Expired sets are left out.</li>
<li><b>Omicrons</b>: GAC ones only. Their defences are assumed to have all they can take; yours use only the ones you have, and battles with ones you lack are removed where there are enough.</li>
<li><b>Speed</b>: the fastest unit on each side, from swgoh.gg (mods included). Flagged at 30+ speed, or when their team averages 20+ more speed from mods per unit; neither changes the win %.</li>
<li><b>Export</b> saves every tab plus JSON, with instructions for an AI; the short version suits free tiers. Upload the file rather than pasting.</li>
<li><b>Can't see</b>: mods beyond speed, turn meter luck, defences nobody attacked, and the event in progress. Everything runs in your browser.</li>
</ul>

<h2>Where the numbers come from</h2>
<ul class="note">
<li>Battles from your GAC history and your opponent's (up to 8 seasons in the same format), plus swgoh.gg's GAC counters page for each of their defences.</li>
<li><b>Est. for you</b> starts from the swgoh.gg win rate, adds the battles in your two histories, and is nudged for the relic gap (about 4 points a level around 50%, less near the top) between your counter and their defence. Each figure is labelled solid, some or thin data.</li>
<li>It runs on swgoh.gg itself and reads the same public pages you can open, from your own browser. Nothing is sent anywhere else. HotUtils' public league meta is copied to this site once a day so the tool can read it.</li>
<li>The bookmark loads the tool's code from this site (GitHub Pages) each time you click it. The source is in the <a href="https://github.com/seanvintin-wwws/tb_empire/tree/main/tools/gac-scout" style="color:#8cc8ff">tools/gac-scout</a> folder of the repository.</li>
<li>Datacrons aren't in the win %: check the Datacron edge table in the export. Your opponent's defences are assumed to have every GAC omicron (worst case). Mods aren't in the odds either (only a speed warning), so treat them as a guide. For what to build on your own account, see <a href="https://ahnaldt101.com/swgoh/datacrons" style="color:#8cc8ff">AhnaldT101's datacron guide</a>.</li>
<li>Made for ANZGC by FireFight.</li>
</ul>
<script>
document.querySelectorAll('.copy').forEach(function(b){b.onclick=function(){var t=document.getElementById(b.dataset.for);t.select();var old=function(){var ok=false;t.focus();t.select();try{ok=document.execCommand('copy');}catch(e){}b.textContent=ok?'Copied':'Not copied: select the text in the box and copy it';};try{navigator.clipboard.writeText(t.value).then(function(){b.textContent='Copied';},old);}catch(e){old();}};});
</script>
</body></html>
`;
fs.writeFileSync(path.join(root, 'gac-scout.html'), html);
console.log('built', version, 'min', min.length, 'bytes; loader bookmark', loader.length, 'chars');
