# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Two Chinese card games (掼蛋 Guandan and 升级/拖拉机 Shengji), 1 human vs. 3 rule-based AI, played entirely
client-side. Zero dependencies, zero build step, zero backend — each game is a single self-contained HTML
file with inline `<style>` and `<script>`. There is no npm/package.json and no bundler; tests are plain
Node scripts in `tools/` that load the game's inline script into a `vm` sandbox with stubbed DOM/audio.

## Running / testing

```bash
python3 -m http.server 8000          # then open http://localhost:8000
node tools/test_rules.js             # hand-built rule cases (exit 1 on any failure)
node tools/test_replay.js            # deal records replay to the same ending
node tools/check_simulations.js 30   # CI gate: seeded AI-vs-AI deals for both games
node tools/simulate_guandan.js 300   # metrics, HEAD vs working tree side by side
node tools/simulate_shengji.js 300
```

- `tools/test_rules.js` sets up specific hands and checks specific rules (straight flush is a bomb,
  double-down tribute allocation, NT tractors, must-follow-with-tractor, ruffing a throw needs matching
  shape, failed throw forces out the beaten component). Simulations can't catch "legal but wrong rule"
  bugs, so **add a case here whenever you change or fix a rule**. Test bodies run in the same script as the
  game so they can read/write its top-level `let` globals.
- Simulations only prove the AI makes legal moves and deals finish; they say nothing about strength. To
  judge an AI change run `node tools/compare_ai.js [guandan|shengji] [--base REF|dir] [--deals N]`: the
  working-tree AI plays one team, the base version's AI the other, over the same seeded deals with seats
  swapped; it prints win rate / level swing with a 95% interval and a verdict. It pulls the base AI's entry
  functions (`aiMove`; `aiLead`/`aiFollow`/`buryPicks`) plus any reachable helper that differs, renames
  them `*Old`, and keeps rule functions (its `RULES` list) on the new version. Add new pure rule helpers
  to `RULES`. Self-vs-self gives exactly 50% / 0. Guandan's `aiMove` lives in `ai-engine.js` (and the rules in `rules.js`); `tools/rules_inline.js` inlines them, and each version must get its *own* copy (`inlineRules(html, read)`), otherwise the base version silently runs the working-tree AI and every comparison reads 50%. Several "obviously good" heuristics measured negative
  this way, so don't ship AI tweaks on intuition alone.
- Shengji's knobs are `const AI_PARAMS_S = {...};` (read via `aiParamsS`, which callers/tuner swap per seat);
  `node tools/tune_ai.js shengji` tunes them. Weight tuning alone found nothing beyond noise. What helped: trump
  pulling (`pullStrong`/`pullMin`/`pullRatio`/`pullStop` in `leadCandidateScore`) plus per-opponent card memory
  (`mem`: `oppMayBeat` uses `voidGroups`, which now also records trump voids) — ~+0.07 levels/deal over 3000 games.
  With `pullStrong=pullStop=mem=0` behaviour is identical to the previous AI.
- Guandan's AI knobs live on one line, `const AI_PARAMS_G = {...};` (single-line JSON, documented just above it);
  `aiMove(idx, P)` reads them. `node tools/tune_ai.js [--apply]` hill-climbs over its `SPACE` against the current
  defaults (screen → confirm on other deals → holdout on unseen deals; accepts only if the holdout 95% interval is
  above zero), disqualifies any parameter set that produces an illegal move, and with `--apply` rewrites only that
  line then runs the rule tests and the CI gate, restoring the file on failure. `--start/--round-offset/--no-holdout`
  let you run it one round at a time when memory is tight. New knobs: add to `AI_PARAMS_G` with a default that
  reproduces current behaviour, and to `SPACE`.
- Simulators read `HEAD` via `git show`, so they need git and a checkout.

Deployment is automatic: GitHub Pages serves the `main` branch root, so anything pushed to `main` goes
live at the URL in `README.md` within about a minute. CI (`.github/workflows/game-simulations.yml`) runs
the rule tests and the simulation gate on PRs and pushes to `main`, but there is no staging environment.

## File map

| File | Role |
|---|---|
| `index.html` | Landing page, links to the two games |
| `guandan.html` | 掼蛋 (Guandan) — full game, self-contained |
| `shengji.html` | 升级/拖拉机 (Shengji/Tractor) — full game, self-contained |
| `help.html` | Illustrated rules for both games (tab-switched, `showTab('guandan'|'shengji')`) |
| `voices.js` | Generated manifest (`window.VOICE_PHRASES`, `window.VOICE_BASE`) — **do not hand-edit** |
| `gamelog.js` | `window.GameLog`: JSON download for the ⚑ report button + localStorage stats helpers. Games keep a per-deal in-memory log (`GLOG` / `SLOG`: dealt cards or deck order, declarations, bury, every move, the AI suggestion at each human move) and guard every GameLog call with `if(window.GameLog)` so the headless tests/sims, which load only the inline script, are unaffected |
| `replay.js` / `replay-view.js` / `replay.html` | Deal replay + download. `replay.js` is pure (tested by `tools/test_replay.js`): `Replay.build(record)` expands a finished-deal record into frames, plus `rounds`/`groups`/`summary`/`markdown` (the readable download). `replay-view.js` (`ReplayView.open` = sheet over a game page, `.mount` = `replay.html`) draws the frames as a table with real cards; styles are the `.rv-*` block in `theme.css`. Entry points: result overlay (`GameLog.dealActions` → `openLatest`), the single-player 📊 dialog (the header has no room for another icon on phones), the online header 🎞 |
| `sfx.js` | Shared SFX engine (`window.SFX`) used by both games' `Sound.play`/`dealSequence`. Card sounds are CC0 Kenney recordings inlined as base64 MP3 on the single `  var DATA = …;` line (regenerate with `tools/gen_sfx.py`, needs numpy + ffmpeg); the playback code below it is hand-written and safe to edit. Cues (win/lose/warn…) are synthesized marimba notes on a C-major pentatonic, through a compressor bus with a short reverb send |
| `voices/<seat>/<index>.mp3` | Pre-rendered TTS clips; `seat` 0-3 maps to a distinct voice, `index` is the phrase's position in `VOICE_PHRASES` |
| `tools/gen_voices.py` | Regenerates `voices/` + `voices.js` via Baidu TTS (needs `BAIDU_TTS_API_KEY`/`BAIDU_TTS_SECRET_KEY`) |
| `tools/test_rules.js` | Rule unit cases for both games |
| `tools/simulate_*.js`, `tools/check_simulations.js` | Seeded AI-vs-AI simulations and the CI threshold check |
| `design_handoff_card_games/` | Design mockups + an older standalone engine prototype. **Not shipped**, and recent rule fixes were not ported there — don't treat it as the source of truth |

`guandan.html` and `shengji.html` do not share code — each duplicates its own copy of `makeDeck`,
`shuffle`, `sortHand`, `Sound`, etc. When fixing a bug that's conceptually present in both (e.g. deck
construction, card rendering), check whether the twin file needs the same fix.

## Architecture inside each game file

Both `guandan.html` and `shengji.html` follow the same internal layering (see the `/* ==== */` banner
comments in each file for exact line ranges):

1. **Sound (`Sound` object)** — owns the AudioContext and mute state and forwards SFX to `sfx.js` (`SFX.play(type, seat, info)`; seat drives stereo pan), plus an
   `<audio>`-based voice-line player that looks up pre-recorded clips in `voices/` by phrase index from
   `voices.js`. Muted state persists in `localStorage` (`game_sound_muted`).
2. **Card/deck primitives** — `makeDeck` (2×54, two-deck 108-card game), `shuffle`, rank/value helpers.
   Guandan's "level card" (级牌) and Shengji's "trump" (主牌) shift the ranking depending on
   `level`/`trumpSuit`, so raw `rank` is never compared directly — always through `rvCard`/`tval`-style
   helpers that fold in the current level/trump.
3. **Combo detection & comparison** — pure functions that classify a card selection (single/pair/triple,
   straights, tractors, bombs, etc.) and compare two combos to decide who wins a trick/beats a play.
4. **AI move generation** — `genMoves`/`aiMove`/`aiLead`/`aiFollow`-style functions build candidate legal
   plays and use heuristics (avoid breaking bombs/pairs, cooperate with partner) to pick one. This is
   deterministic given hand state + `Math.random()` for tie-breaks — no external model/API calls.
5. **Game state & flow control** — module-level `let` globals (`players`, `phase`, `trick`, `level`/
   `trumpSuit`, etc.) plus a step function (`step()` in Guandan, phase-driven `startTrick`/`takeTurn`/
   `commit`/`resolveTrick` in Shengji) that advances turns, alternating between human input and `aiMove`.
6. **Human input handlers** — `onPlay`/`onPass`/`onHint`/`toggleCard`, wired to the DOM at the bottom of
   the file.
7. **Rendering** — `renderSeat`/`renderHand`/`renderAll`/`cardEl`, which re-render from the global state
   after every action rather than doing incremental DOM patches.

Game-specific mechanics worth knowing before touching logic:

- **Guandan**: `level` is a single shared number (2-14); the red-suit card matching the level is wild
  (`isWild`, 百搭/逢人配). Includes tribute/anti-tribute (进贡/还贡, `runTribute`/`processReturns`/
  `autoReturn`) after each deal, based on the previous deal's finishing order; on a double-down the larger
  tribute card goes to the first finisher. `evaluateSelection` returns every reading of a selection — a
  5-card same-suit run is returned **only** as `straightflush` (a bomb), never also as `straight`.
  Five-card runs (顺子/同花顺) span 2..A; three-pair and steel-plate runs span 3..A. Jokers never
  join runs; level cards join at their **natural rank** (playing 2, 23456 is a straight topped by 6; they are only
  elevated outside runs), and the hearts wild may stand in for any missing rank.
  `aiMove` only uses level cards in runs when that empties its hand: letting it do so freely measured ~0.08 levels/deal worse.
  `aiMove` scores candidates by `unitsAfter` (`handUnits`/`shapeUnits`: the fewest plays the remaining
  hand decomposes into, memoized on rank counts); this is the main source of its strength.
- **Shengji**: `teamLevels` tracks each team's level independently. Trump is declared **during the deal**
  (`dealStep` → `aiMaybeDeclare`, human via the suit palette; `declareOptions`/`canDeclare`/
  `setDeclaration`, strength 1 single level card < 2 level pair < 3 small-joker pair < 4 big-joker pair),
  followed by a short counter-declare window. The first deal's declarer becomes dealer; later dealers
  follow results. Trump-ness is `isTrump` (joker, or rank===level, or suit===trumpSuit). Tractor adjacency
  uses `tractorVal`, which differs with/without a trump suit (in NT the jokers sit right above the level
  cards). Throws (甩牌) are validated by `throwBeatable` (returns the beaten component on failure) and
  ruffs of a throw must pass `coversThrowShape`. Dealer buries 8 kitty cards (`beginBury`/`confirmBury`/
  `aiBury`). Off-level cards (level rank, non-trump suit) tie as singles, but **pairs always need the
  same suit and rank, level cards included** (`comboKey`/`sameCard`; don't reintroduce cross-suit pairing); the
  trump-suited level card sits one step above them (`tval` 1004 vs 1003), and in NT all level cards tie. AI only uses public info: own hand, played cards, kitty if dealer, and
  `voidGroups` inferred from the table — never other players' hands.

Deliberate simplifications (documented in the README): following a longer tractor doesn't require a
"shorter tractor + pairs" combination; when no one declares, the deal plays no-trump (`NT`) directly. A failed throw applies no point penalty and forces the beaten component (e.g. pair `44` if throwing `A44` and `44` is beaten) (`throwBeatable` → `throwFailed`). Don't "fix" those without checking they're not deliberate scope decisions.

## Online multiplayer (`server/`, `online/`)

`node server/index.js --port 8080` serves the static files plus `/ws`. Clients only send intents; the server is
authoritative (`server/engine.js` for Guandan, `server/shengji-engine.js` runs `shengji.html`'s script in a VM) and
pushes a per-seat redacted view. Run all `server/test_*.js` after any change here (CI does too). Things that have bitten:

- **Every AI move must be its own push.** `Room.step()` performs exactly one automatic action and `schedule()` paces
  them (`DEFAULT_PACE`); with `pace` unset (tests) everything runs synchronously. A finished trick is held in
  `deal.trickDone` (`currentPlayer === -1`) until `finishTrick()`.
- VM strings in the Shengji engine (`__overlay` title/body) are written from seat 0's perspective and `endDeal` has
  already switched `declarerTeam` to the next dealer: clients must use the structured `result` fields.
- Timer callbacks must never throw (it kills every room); engine failures fall back to an always-legal play.
- Lobby errors go through the toast, which must stack above `.gd-screen` (it was once hidden behind it, so a failed join
  looked like nothing happened). A code for the other game's room gets `WRONG_GAME` + `game`/`room`, and `net.js` redirects
  to that game's page with `?code=…&join=1`, which joins once on connect.
- The lobby's open-room list is `online/rooms.js` polling `{type:'rooms'}` → `RoomManager.openRooms()`; it must use the same
  seat rule as `Room.join` (`freeSeats`). Rooms are listed by default; `hidden` rooms (checkbox at creation) are
  joinable by code only.
- Finished deals are recorded for replay (single-player: `GLOG`/`SLOG` → `GameLog.saveDeal`; online: engine `record()` →
  `Room.lastRecord`, fetched by the client with `{type:'record'}`). Human moves carry `human:true` and `ai` (what the AI would have
  played). Records hold all four hands, so `record()` must stay null until the deal is over. Changing the format means
  updating `replay.js` and keeping old files readable. Each room also keeps its last 20 finished records (`Room.records`, sent on
  `{type:'records'}`); the online page passes them to `ReplayView` as `remote` (`GameLog.remote`), merged with the browser's own by `id`.
- Seats: before the start players move with `{type:'sit'}`; joining a started room without a token gets `pickSeat` and then
  `join` with `seat`. A seat offline longer than `STALE_SEAT_MS` (60s) counts as free in both cases (`_stale`, shown via
  `occupancy()[i].stale`); its old token then gets `SESSION_EXPIRED`. `net.js` keeps the session per tab (sessionStorage,
  mirrored to localStorage) and a new tab resumes the saved seat only if no other open tab answers on its
  BroadcastChannel; otherwise two tabs of one browser would fight over one seat (`replaced`).
- `online/net.js` owns the socket: every message expects a reply within 8s or it reconnects, so every server command
  must answer with a push, a reply or an error.

## Voice phrase manifest

`voices.js` is generated output. If a new spoken phrase is needed, add it in
`tools/gen_voices.py`'s `build_phrases()` — **only append to the end of the phrase list**, since existing
`voices/<seat>/<index>.mp3` files are matched by index position; inserting/reordering silently breaks
already-generated audio. Then rerun the script with valid Baidu TTS credentials to regenerate `voices.js`
and the mp3s.
