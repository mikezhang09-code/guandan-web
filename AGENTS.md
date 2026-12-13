# Repository Guidelines

## Project Structure & Module Organization

This is a dependency-free static web app. `index.html` is the game selector; `guandan.html` and
`shengji.html` contain the complete Guandan and Shengji games, including inline CSS and JavaScript;
`help.html` contains illustrated rules. Shared presentation assets are in `theme.css` and `theme.js`.
Audio is stored under `voices/<seat>/`, with its generated manifest in `voices.js`. Tooling for
regenerating voice assets, the rule tests, and the AI simulations live in `tools/`. Keep the two game
files conceptually in sync when changing duplicated card, sound, or rendering behavior.
`design_handoff_card_games/` is a design reference and is not shipped.

## Build, Test, and Development Commands

There is no build step, package manager, or backend. Run a local server with:

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000` and test through `index.html`. Opening the HTML files directly also
works, but a local server better matches deployment on GitHub Pages.

Tests need Node 20+ (and git for the simulators):

```bash
node tools/test_rules.js            # rule unit cases
node tools/check_simulations.js 30  # same gate CI runs
node tools/compare_ai.js            # new AI vs HEAD's AI (strength, not legality)
node tools/tune_ai.js [shengji]     # auto-tune AI_PARAMS_G / AI_PARAMS_S (add --apply to write back)
```

## Coding Style & Naming Conventions

Use four-space indentation for JavaScript and consistent existing HTML/CSS formatting. Preserve the
self-contained structure and existing section banners in each game file. Use descriptive camelCase
for JavaScript functions and variables, PascalCase only for constructor-like values, and kebab-case
for CSS classes. Avoid adding dependencies or extracting shared code unless the change clearly
justifies the added complexity.

Do not hand-edit `voices.js`. Add new phrases at the end of `build_phrases()` in
`tools/gen_voices.py`, then regenerate audio with the required Baidu TTS credentials.

## Testing Guidelines

CI runs `tools/test_rules.js` and `tools/check_simulations.js` on every pull request and push to
`main`; both must pass. When you change or fix a rule, add a case to `tools/test_rules.js` that fails
before the fix and passes after. For AI changes, run `node tools/compare_ai.js` and include its output
in the PR; only ship changes it rates stronger (or neutral with a clear reason). After any
logic change, also play both games in a browser and exercise deal, declaring/tribute, legal-follow,
throws, scoring, and end-of-game flows. Do not commit throwaway scripts unless they become maintained
tests.

## Commit & Pull Request Guidelines

Use short, imperative commit subjects such as `Fix Shengji follow-suit validation` or `Add rules example`.
Pull requests should explain the behavior change, identify affected game pages, mention manual tests,
and include screenshots or a short recording for visible UI changes. Link the relevant issue when one
exists. Changes pushed to `main` deploy automatically through GitHub Pages, so verify locally first.
