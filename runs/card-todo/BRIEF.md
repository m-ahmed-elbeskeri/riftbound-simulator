# Brief: implement one group of collection cards

You are one of about 18 agents, each adding one group of Riftbound cards to the
engine at the same time. Your group name `<group>` (for example `fury-ogn`) is
in your prompt. Repo root: `C:\Users\A\Downloads\riftbound-simulator`.

## Your files (already created, already registered)

- `runs/card-todo/<group>.json`: every card you must implement (name, set,
  type, domain, cost, might, tags, current text). This text is the source of
  truth for wording; it is the current Riot data, errata included.
- `engine/src/decks/<group>.ts`: put every card here as an exported
  `CardInstance`. The file is already imported by `collection.ts`, so anything
  you export is in the playable pool and checked by `coverage.test.ts`.
- `engine/tests/<group>.test.ts`: create it. Every triggered or activated
  ability needs a test that actually fires it.
- `engine/tests/ledger/<group>.ts`: list each ability your tests fire, as
  `"Card Name#abilityIndex"`. Your test file must end with the same ledger
  check the other collection tests use, against `COLLECTION_TARGETED["<group>"]`.

**Do not edit** `collection.ts`, `tests/collection-abilities.ts`, or another
group's files.

## Read first

1. `CLAUDE.md` and `engine/CLAUDE.md` (cite rules, abilities are data, write
   deviations down, the engine core stays Node-free, `legalActions` is the
   legality authority).
2. A finished example: `engine/src/decks/chaos-ogn.ts` and
   `engine/tests/chaos-ogn.test.ts` (copy its test helpers, roughly the first
   110 lines, and its final ledger test). Other finished files:
   `calm-*.ts`, `chaos-*.ts`, `legends.ts`, `champions.ts`, `masteryi.ts`,
   `irelia.ts` and the other legend deck files.
3. `engine/src/builders.ts` (effect and passive builders), `engine/src/state.ts`
   (`Keyword`, `CardInstance`, ability shapes), `engine/src/decisions.ts`
   (targeting filters), `engine/src/layers.ts` (passives).
4. `engine/reference/riftbound-core-rules.md` for any rule you implement.

## How to build each card

- Card id: kebab-case of the name (`"Blazing Scorcher"` to
  `"blazing-scorcher"`). Grep `id: "<id>"` across `engine/src/decks/` first; if
  the id is taken (a token or another card), add a suffix and say so.
- Copy cost, might, tags, supertypes (champion, signature, token) and
  keywords the way existing files do. Keep `text` as the printed text in the
  existing bracket style (`[M]`, `[1]`, `[Action]`).
- Reuse existing effects, filters, keywords and triggers wherever they fit.
  Search before you build: most mechanics already exist somewhere in the
  30 finished deck files.
- Tokens a card creates (Recruit, Sprite, Gold, and so on) may already exist;
  grep before defining one.

## When the engine lacks a mechanic

Build it properly in the engine (this is "implement fully"), following
`engine/CLAUDE.md`. Other agents edit the same engine files at the same time:

- **Claim it first.** Read `runs/card-todo/ENGINE-LOG.md`. If another agent
  has claimed the mechanic, use theirs (wait, re-read their code later) rather
  than building a second one. Otherwise append a line
  `- <group>: <mechanic> in <file>` before you start.
- Keep engine edits small and additive: add new union members, new filter
  fields, new effect ops. Don't rename, reformat or refactor shared code, and
  never revert someone else's change.
- If an Edit fails because the file changed, re-read it and redo your edit.
- Add a focused engine test for each new mechanic in your own test file.

Only if a mechanic is truly impractical (for example it needs hidden
information the engine doesn't model), build the closest faithful version and
append the deviation to the end of `engine/reference/mechanic-survey.md`, with
the rule number and why (re-read before appending).

## Checks

- `cd engine && npm run typecheck`. Errors in `scripts/smoke.ts`,
  `src/server/index.ts` and `src/ui/` (missing `ws`/`react` types) are
  pre-existing; ignore them. Errors in another group's in-progress files are
  theirs; fix only yours (wait a minute and re-run if a shared file is
  mid-edit).
- `cd engine && npx vitest run tests/<group>.test.ts` must pass.
- At the end run the whole engine suite (`npx vitest run` in `engine/`) and
  `npx vitest run tests/coverage.test.ts`. Report failures that are yours and
  fix them; list any others you saw.
- No em dashes or arrows in any UI-facing text you add.

## Report when done

1. Cards implemented (count) and any you could not finish, with why.
2. Engine mechanics you added (file and one line each).
3. Deviations written to `mechanic-survey.md`.
4. Final test results (your file, coverage, full suite).
