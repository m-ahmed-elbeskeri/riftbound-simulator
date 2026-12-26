# Riftbound simulator

A rules-enforced engine for the Riftbound TCG (`engine/`) and a simulator
that trains and runs a game-playing bot on it (`sim/`).

## Where to read first

| Path | What |
|---|---|
| `plan/handoff/HANDOFF.md` | **on a new PC, read this first:** setup, where every branch and file lives, where the work stands, next steps, lessons; installs the Claude memory |
| `plan/PLAN.md`, `plan/STATUS.md` | the v2 plan (Rust engine, PPO play AI, deck AI) and where each milestone stands |
| `engine/CLAUDE.md` | engine conventions: never use Riot's API, cite rules, abilities are data, write deviations down |
| `engine/reference/mechanic-survey.md` | every card or rule the engine reads approximately |
| `sim/playtest/PLAYTEST.md` | playing full games against the bot, and the **mirror-match test** |

## Common tasks

- **Tests:** `npm run typecheck`, then `npx vitest run` in `engine/` (engine)
  and at the root (sim). Both should be clean before you finish.
- **Soak the card pool:** `npx tsx sim/cli/soak-collection.ts [gamesPerLegend] [seed]`
  plays random legal decks for every Legend and reports crashes or games
  that never end. Run it after adding or changing cards.
- **Training the bot:** `train.cmd` trains locally (`sim/cli/exit.ts`). On
  GitHub Actions, `.github/workflows/train.yml` runs one generation per run,
  split into parallel jobs; its steps are `npm run ci -- <init|selfplay|train|arena|gate|status>`
  (`sim/cli/ci.ts`) and the training line lives in `models/ci`. Both use one
  promotion gate (`sim/gate.ts`): every deck matchup at or above the
  champion's own rate, one of them better by the margin. Self-play can use
  random decks (`--decks random`); the gate then needs fixed decks, the exam
  in `decks/exam` (`npm run exam-decks`).
- **Build a deck:** the viewer's `/builder` page (`sim/viewer/builder.html`, plan
  C10). Legality comes from the server (`sim/viewer/builder-rules.ts`), never the
  page. Its jobs (`sim/viewer/jobs.ts`) write to `runs/builder-*/` and
  `decks/built/`. `sim/builder/` holds the searches `npm run evolve` and
  `npm run coach` run too.
- **Find the best decks for every Legend, and new ones:** `python -m rift.deck_finder` (in `python/`, its
  section in `python/rift/README.md`): islands of decks evolving with the bot piloting, epochs between turns of
  training the bot on what they find (`python/rift/cloud/finder-job.sh` on a rented machine), and a check under
  several pilots.
- **Improve a deck against the field:** `python -m rift.deck_search` (in `python/`; its section in
  `python/rift/README.md`): starts from a real list, races one-card changes on paired games against the
  tournament field with a network piloting, keeps only what it confirms on fresh games.
- **Play against the bot / mirror matches:** follow `sim/playtest/PLAYTEST.md`.
  Start the server with `PORT=5288 npm run viewer:fast`, use the client
  `node sim/playtest/rb.mjs`, and use only the proper decks: `yi`, `vex`,
  `kennen` and `irelia` (`decks/proper/`). The other built-in lists are
  starter decks, and `decks/evolved/` was grown from them.
- **Training decks:** `decks/tournament/` holds real Radiance tournament lists and is now the
  training pool (`VecEnv(decks="pool")`); its README says how to add an event.

## Matches between AI players, and the playbook

Best-of-three matches between two AI players (LLM against LLM) follow
`sim/playtest/MATCH-BRIEF.md`; give each player that brief plus its deck,
side, match id, port and slot.

The players learn from one match to the next through the **playbook**:

- `sim/playtest/PLAYBOOK.md`: general lessons, the mistakes that lose games.
- `sim/playtest/playbook/<legend id>.md`: how to play that Legend's deck, and
  how to play against it.
- `sim/playtest/playbook/inbox/<slot>.md`: what each player wrote when its
  match ended. Players never edit the shared files, because matches run in
  parallel.

**After every round of matches, merge the inbox:** read each inbox file, fold
new or corrected lessons into `PLAYBOOK.md` (general) and the Legend files
(deck-specific), drop duplicates, fix or remove advice a player showed was
wrong, keep each file short enough to read in full, then delete the merged
inbox files. A lesson that is really an engine or client bug gets fixed, not
written into the playbook.

## Card collection

New cards go in the collection files under `engine/src/decks/` (`calm-*.ts`,
`legends.ts`, `champions.ts`), registered in `collection.ts`. Every triggered
or activated ability needs a test that fires it, recorded in
`engine/tests/collection-abilities.ts`; `coverage.test.ts` enforces it.
Card text comes from `engine/reference/riftbound-cards-full.json`; the official
errata in `engine/reference/errata.md` override printed wording.

The Rust port loads the cards as data (`port/CARDS.md`). After adding or
changing a card or a card type, run `npx tsx sim/cli/export-cards.ts` and
`npx tsx sim/cli/gen-rust-types.ts`, then `cargo test` in `riftbound-rs/`;
`sim/port-data.test.ts` fails until the first two are current.

Radiance (RAD, the sixth set) lives in the `*-rad.ts` files. Its rules
(Deploy, Disarm, Show Off, the Bomb token) are in
`engine/reference/riftbound-core-rules-2026-10-09.md`, cited as
"R830.1 (2026-10-09)"; the older rules file stays because the update renumbers
part of section 4. Official rulings for the set are in
`engine/reference/radiance-rules-update.md`, and how its card data was
sourced and corrected is in `engine/reference/CARD-DATA-SOURCE.md`.
