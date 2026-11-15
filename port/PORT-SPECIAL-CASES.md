# Special cases: the engine knowing about particular cards

Almost everything a card does lives in its ability data (`port/cards.json`),
so porting the interpreter ports the card. These are the exceptions: places
where `engine/src` itself names a card, so the Rust engine has to do the same
by hand. Found with `npx tsx sim/cli/special-cases.ts` (string literals equal
to a card id or name, comments ignored) plus a search for name comparisons.
Audited 2026-10-30 against the engine at `oracle-v1`.

| Where | What | In Rust |
|---|---|---|
| `engine/src/deck.ts` `BANNED_CARDS` | The Standard ban list, by printed name (22 names: 15 cards, 7 battlefields; the 2026-11-23 update included). | Data: `cards.json` `banned`, `CardTable::is_banned`; `rb-engine`'s `deck::BANNED_CARDS` holds the same list. |
| `engine/src/abilities.ts` `goldBonus` | Chem-Baroness's bonus applies to a source that is a token named `"Gold"`. The bonus itself is data (`goldExtraEnergy` on the Legend). | Compare the source's `NameId` with `name_id("Gold")`. |
| `engine/src/abilities.ts` `replaceWithBrush` | A battlefield already named `"Brush"` is not replaced by another Brush. | Compare with `name_id("Brush")`. |
| `engine/src/enter.ts` `baronPitOnBoard` | R187.9: at most one Baron Pit; found by the name `"Baron Pit"`. | Compare with `name_id("Baron Pit")`. |
| `engine/src/concede.ts` `tokenBattlefield` | R652.2.a: "Abandoned Ground", the token battlefield left by a player who concedes in a game of three or more. Built in code, not exported (the function is private), so it is not in `cards.json`. | Write the card by hand (no abilities, `isToken`, the text in `concede.ts`). Duel games never reach it. |

Not special cases, though the audit shows them:

- `engine/src/abilities.ts` `op: "isolate"`: an effect op that happens to
  share its name with the card Isolate.
- Name comparisons against data (`effect.name`, `filter.named`,
  `scope.name`, the trash-count checks): the name comes from the card data,
  so the interpreter handles them generally (R711: printed names).
- The token, rune, Baron Pit and Brush definitions (`tokens.ts`,
  `builders.ts` `basicRune`): exported in `cards.json` as templates.

Re-run the audit after engine changes; anything new goes in this table.
