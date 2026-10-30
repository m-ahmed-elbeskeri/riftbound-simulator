# Cards as data (milestone A2)

The Rust port never re-types a card. Card abilities are already plain data in
the TypeScript engine (engine/CLAUDE.md: "abilities are data, never
functions"), so the cards are exported as JSON, and the Rust types that hold
them are generated from the engine's own TypeScript types.

## The pieces

| File | What |
|---|---|
| `port/cards.json` | every card a deck can hold (1,085), the 6 basic rune templates, the 10 token kinds, the Baron Pit and the Brush, and the Standard ban list. Written by `sim/referee/cards-export.ts`. |
| `riftbound-rs/crates/rb-data/src/generated.rs` | the Rust types, from `CardInstance` down: 119 types, 812 tagged variants (`Ability`, `Effect`, `Condition`, `Modification`, `TriggerCondition`, ...). Written by `sim/referee/rust-types.ts`. Never edit it by hand. |
| `riftbound-rs/crates/rb-data/src/lib.rs` | `CardsFile` (the JSON file) and `CardTable` (the cards compiled for the engine: integer `CardIdx`, interned `NameId`, rune and token templates, the ban list). |
| `riftbound-rs/crates/rb-data/tests/roundtrip.rs` | every card loads and serializes back identical; Record key order is kept; unknown fields are refused; the table compiles. |
| `sim/port-data.test.ts` | fails when `cards.json` or `generated.rs` is out of date with the engine. |
| `port/PORT-SPECIAL-CASES.md` | the few things the engine knows about particular cards outside the card data. |

## Commands

From the repository root, after adding or changing a card or a card type:

```
npx tsx sim/cli/export-cards.ts       # port/cards.json
npx tsx sim/cli/gen-rust-types.ts     # riftbound-rs/crates/rb-data/src/generated.rs
cd riftbound-rs && cargo test         # every card loads in Rust
npx tsx sim/cli/special-cases.ts      # engine code that names a card
```

## How TypeScript shapes become Rust

The full mapping is at the top of `sim/referee/rust-types.ts`. In short:
a union of objects with a string-literal tag (`op`, `kind`, `when`, ...)
becomes an internally tagged serde enum; a union of string literals becomes a
plain enum; other unions become untagged enums; `Record` and
`Partial<Record>` become `IndexMap` (key order kept: the engine reads a Power
cost's domains in key order, port/DETERMINISM.md); optional properties are
`Option`, skipped when absent; `number` is `i64`; recursive types are boxed.
Every struct and variant denies unknown fields, so a field the generator got
wrong fails the round-trip test instead of being dropped. Doc comments and
their rule citations come across, so a porting agent reading `Effect::DealDamage`
sees the same notes as the TypeScript.

## Things to know

- **Card order is sorted by id.** The simulator's `CARD_POOL` is built by
  iterating module namespaces, and its order is not the same everywhere:
  Node (and `tsx`) lists a namespace's exports alphabetically, as the ES spec
  says, while vitest's module loader keeps declaration order. The export
  sorts by id so it is the same from either. Anything that draws from the
  pool in order, such as `randomDeck`, gives different decks under vitest
  than under Node for the same seed; a Rust port of the deck search (plan C1)
  must match the Node order, which is per module, alphabetical by export
  name, modules in `sim/cards.ts`'s order, then `COLLECTION`.
- **Numbers are integers.** The export refuses a fraction; `rb-data` reads
  every number as `i64`.
- **`Effect` declares `moveChosenTo` twice** (`engine/src/abilities.ts`, the
  same fields in a different order). The generator merges identical members;
  harmless, but the second declaration could be deleted from the engine.
- **The types cover the whole vocabulary**, not just what today's cards use:
  they are generated from the types, so an effect no card uses yet is still
  there for the engine port and for future cards.
- **Not yet compiled further.** `CardTable` indexes cards and interns names.
  Pre-resolving filters, conditions and effects into a faster internal form
  belongs with the engine crates (A3 onwards), once it is clear what their hot
  paths need.
