# Golden scenarios from the engine tests

Plan A1, item 4. The engine's tests build states and act on them; the
export writes what they did, and what the engine answered, as scenarios a
port can run without the tests. Hashes and the state summary are those of
`port/REFEREE.md`.

## Making and checking them

```
cd engine
RB_GOLDEN=../port/golden npx vitest run          # export (the normal suite, recorded)
cd ..
npx tsx sim/cli/golden-verify.ts port/golden --report port/golden/verify-report.json
```

(In PowerShell: `$env:RB_GOLDEN = "../port/golden"; npx vitest run`, then
`Remove-Item Env:RB_GOLDEN`.) The export takes a few minutes longer than a
normal run: every recorded action is hashed twice.

With `RB_GOLDEN` unset, `engine/vitest.config.ts` is exactly the normal
config and nothing below is loaded. With it set, a Vite transform
(`engine/tests/golden/plugin.ts`) appends a few lines to `src/actions.ts`
and `src/legal.ts` as the test run loads them (the files are not changed):
`applyAction` and `legalActions` are rebound to wrappers that call the
original exactly once with the test's arguments and return its result (or
rethrow its error) untouched, telling the recorder
(`engine/tests/golden/recorder.ts`) what went in and what came out. Calls
`legalActions` makes to `applyAction` while testing candidates are not
recorded. Every other exported function of a rules module (not `ui/`,
`demo/`, `server/`) gets the same kind of pass-through, which only counts
the calls the test makes itself. The suite still passes in full while
recording (the timeout is raised from 60 s to 10 minutes in this mode only,
because hashing every state slows the whole-game soaks several times), and
the export is deterministic: two exports of the same tests are
byte-identical.

`golden-verify.ts` replays every scenario on the TypeScript engine from its
state as parsed JSON, which is what a Rust harness will do: the export is
proven on the engine it came from.

## Format

One file per test file, `port/golden/<test file>.jsonl`, one JSON object
per line:

- `{"type":"state","h":<hash>,"state":<GameState>}`: a starting state,
  once per distinct state in the file, before the first test that uses it.
  The state is raw `JSON.stringify` output, so key order is the engine's.
- `{"type":"test","file","name","applyCalls","legalCalls","calls","scenarios":[...]}`:
  one per test that ran, in run order. `name` is the describe path and test
  name joined by ` > `. `applyCalls` / `legalCalls` count the test's own
  calls; `calls` counts every other engine function the test called
  itself (`"layers.mightOf": 3`), which is how the report says what a test
  without scenarios exercises instead.

A scenario:

| Field | What |
|---|---|
| `initial` | hash of the starting state (a `state` line of the same file) |
| `steps` | in order, each one of: `{action, ok: true, h, ev}` (accepted: state hash after, hash of the canonical events list), `{action, ok: false, reason}` (refused, state unchanged), `{action, throws}` (the engine threw this message, state unchanged), `{legal: <player>, n, h, o}` (the test asked `legalActions`; summary as in `port/REFEREE.md` section 3) |
| `finalHash`, `final` | hash and full summary of the state the scenario ends on |
| `tags` | `actions`, `events`, `prompts` (pending decision kinds seen), `ops` (effect and modification ops seen on the chain, in tasks, decisions and delayed effects, and in the abilities of every card played, activated or triggered), `modifiers` (modification ops on the state), `modules` (below) |
| `recorderError` | only if the recorder itself failed on this scenario (the test was unaffected) |

**How calls become scenarios.** An action applied to the state the
scenario's last action produced continues it. An action applied to any
other state starts a new scenario from that state: a fresh board, an
earlier state the test branched from, or a state the test changed by hand
between calls (detected by its hash). A refused action leaves the scenario
where it was. A `legalActions` question joins the scenario standing on that
state, or starts one.

**`modules`** are the steps of the port order in `plan/PLAN.md` A4 that a
scenario touches, inferred from what it shows: 1 core (tokens), 2 turn flow
(turns, draws, channeling, scoring, mulligan, concede), 3 costs (resources
added and paid), 4 playing and the chain (plays, priority, decisions), 5
combat, showdowns, movement, Mighty, 6 effects (any effect op or event not
listed elsewhere), 7 triggers and delayed effects, 8 layers (modifiers on
the state, Might and keyword changes, control), 9 replacements, 10 hidden
and Show Off, 11 legal actions (the test asked `legalActions`). It is a
guide for ordering the port ("run everything whose highest module is 5"),
not a proof: a scenario can need a module whose events it never shows.

**What a port checks**, per scenario: load the state, check its hash; for
each step, apply the action and compare the verdict (and `h`, `ev` when
accepted), or ask legal actions and compare `n`, `h`, `o`; at the end,
compare `finalHash`, and diff against `final` to explain a difference.
`ev` asks for the engine's event objects exactly as TypeScript makes them
(events drive triggers, so their order and content are part of the
behaviour); a port that models events differently can skip that one check
at first.

## Results

See `plan/STATUS.md` (A1) for the counts from the latest export and why the
tests that export nothing don't.
