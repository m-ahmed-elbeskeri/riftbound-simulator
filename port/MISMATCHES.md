# Mismatches the TypeScript may be wrong about

Append-only. When the harness shows the Rust differing and you believe the
TypeScript (the oracle) is the one that is wrong, write it here and keep
porting the TypeScript behaviour. A person decides; a fix then goes into
both engines with a test (plan A6).

Each entry: date, who, the scenario or trace and step, what the TypeScript
does, what the rules say (with the rule number), and the proposed fix.

## 2026-10-30, layers port: stored controller read where the layered one is meant

Found reading the code while porting `layers.ts`, not from a harness
difference (the Rust ports the TypeScript behaviour as it is).

- **What the TypeScript does.** Four readers in `engine/src/layers.ts` ask
  `permanent.controller` (the stored field) instead of `controllerOf`
  (stored field plus `setController` modifiers): `holds` for
  `powerSpentAtLeast` (`state.players[subject.controller]`, Sivir,
  Mercenary, chaos-sfd.ts:278-279) while its neighbours
  `spellEnergySpentAtLeast`, `runesAtLeast`, `xpAtLeast` use `controllerOf`;
  `handGrantsFrom` and `offHandGrantsFrom` (`permanent.controller !==
  playerId`, Jax, Unmatched; Jarvan IV, Martial Paragon; Rek'Sai, Breacher);
  `equipmentGrantsFrom` (`state.permanents[gearId]?.controller`, Purifier).
  `computeCharacteristics` also passes `subject.controller` to
  `handGrantsFrom`.
- **What the rules say.** R477.1.a makes Controller a trait changed through
  the layers, and "you" on a permanent is its current controller (the
  TypeScript says so itself for [Level], R824.1.c.1). After Hostile
  Takeover (a `setController` modifier) a stolen Sivir would read her
  previous controller's Power spent, and a stolen Jax would keep granting
  [Quick-Draw] to his previous controller's hand.
- **Proposed fix.** Read `controllerOf(state, permanent.cardId)` in those
  four places (and for the subject in `computeCharacteristics`), with a
  test that steals each card.

## 2026-10-30, layers port: duplicate keywords on a card off the board

- **What the TypeScript does.** `computeCharacteristics`' printed path
  (layers.ts, `printed()`) builds `keywords` as `[...printedKeywords,
  ...fromHand.filter((k) => !printedKeywords.includes(k))]`: a keyword
  granted twice to a card in hand (two copies of Jax, Unmatched each
  granting [Quick-Draw] to an Equipment) appears twice in `keywords`, and
  `keywordCounts` counts 2.
- **What the rules say.** `Characteristics.keywords` is documented as
  "deduplicated" (R816.2, R819.2: most keywords are redundant in
  multiples); the on-board path dedupes `keywords` and keeps the count.
- **Proposed fix.** Dedupe `fromHand` before appending (keeping the count
  in `keywordCounts` if a multiple matters). Harmless today as far as seen:
  nothing found that reads a hand card's `keywords` by position or length.
