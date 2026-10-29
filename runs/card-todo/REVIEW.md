# Brief: review one finished group of collection cards

Your group `<group>` (in your prompt) was implemented by an agent that was
stopped before it finished its own review. All its cards are written and its
tests pass. Your job is to make sure each card is implemented **fully and
faithfully**, and to fix what isn't. Repo root:
`C:\Users\A\Downloads\riftbound-simulator`.

Read `runs/card-todo/BRIEF.md` first for the conventions, the shared-file
rules and the checks. Then:

1. For every card in `runs/card-todo/<group>.json`, read its entry in
   `engine/src/decks/<group>.ts` next to the JSON text, clause by clause:
   - every sentence of the text has a matching keyword, ability or cost;
   - timing ([Action], [Reaction], "this turn", "the first time each turn");
   - who is affected (friendly, enemy, any; here, at a battlefield, at base);
   - "may" (optional) against mandatory; "up to"; costs and additional costs;
   - numbers (damage, Might, cards drawn, cost reductions);
   - tags, supertypes (champion, signature) and domain.
2. For anything missing, wrong or silently simplified: fix it properly
   (engine mechanic included), with a test that would have caught it. Only if
   that is truly impractical, append the deviation to
   `engine/reference/mechanic-survey.md` with the rule and the reason. A code
   comment that says "approximate" or "not built" with no survey entry is a
   finding: fix it or record it.
3. Check each ability's test really fires the ability and asserts its effect,
   not just that the card exists. Add or strengthen tests where it doesn't.
4. Don't rewrite what is already right, and don't touch other groups' files.
   Other review agents are editing shared engine files at the same time: keep
   engine edits small and additive, re-read before editing, never revert
   someone else's change. Claim new mechanics in
   `runs/card-todo/ENGINE-LOG.md` first.

Finish with typecheck, `npx vitest run tests/<group>.test.ts`,
`tests/coverage.test.ts` and the full engine suite (in `engine/`). Failures
in another group's files are theirs; list them.

## Report

1. Cards reviewed (count) and how many needed a fix.
2. Each fix: the card, what was wrong, what you changed (engine file if any).
3. Deviations you recorded.
4. Final test results.
