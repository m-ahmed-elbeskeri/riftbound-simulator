# Mismatches the TypeScript may be wrong about

Append-only. When the harness shows the Rust differing and you believe the
TypeScript (the oracle) is the one that is wrong, write it here and keep
porting the TypeScript behaviour. A person decides; a fix then goes into
both engines with a test (plan A6).

Each entry: date, who, the scenario or trace and step, what the TypeScript
does, what the rules say (with the rule number), and the proposed fix.

(none yet)

## 2026-10-30, actions port: Deflect tax kept by a trigger that is then declined

Found while porting, not from a harness run (nothing in actions.rs is
reachable yet). `payTriggerCosts` (actions.ts:977) pays the Deflect tax first
(`payTriggerDeflect`). Then, if the trigger's own cost list cannot be paid,
it takes the ability off the chain in one of two ways. Before asking for cost
choices it uses `declined(untaxed)`: the tax is undone. After the choices are
in, when `payTriggerCostList(..., false)` fails, it uses `declined(state)` on
the taxed state: the runes recycled and the pool Power spent for Deflect stay
spent, for an ability that never finalized. R383.3.b.1: "The cost must be
paid in order to finalize the Triggered Ability to the Chain"; R809.1.c's tax
is part of that cost, so an ability that does not finalize should not have
paid it. Proposed fix: `return declined(untaxed)` at actions.ts:1066 too. The
Rust ports the TypeScript as written.

## 2026-10-30, actions port: `owedOn`'s "for each friendly unit" ignores control changes

Found while porting. `owedOn` (actions.ts:2948) counts `lessPerFriendly`
units with `permanent.controller === controller`, the raw field. A gain of
control (`gainControl`, abilities.ts:4437) never writes that field; it adds a
`setController` modifier, which `controllerOf` (layers.ts:1519) reads. So a
unit taken from its owner still counts toward the owner's discount (Bashful
Bloom: "costs [1] less for each friendly unit with [Temporary]") and not
toward its new controller's. Friendly means controlled by you, and R359.3.f.4
reads friendly and enemy status as of execution. Proposed fix: use
`controllerOf(state, permanent.cardId) === controller`. The Rust ports the
raw field read.

## 2026-10-30, actions port: `activateAbility` accepts surplus `costChoices` (low priority)

`playUnitFromHand` and `playSpell` refuse an action whose `costChoices` has
more entries than there are choosing costs (`wrongCostChoiceCount`,
actions.ts:1869 and 2350). `activateAbility` (actions.ts:3438-3455) checks
only the `exhaustLegend` half and silently ignores extra entries. Since
`legalActions` never builds such an action, only a hand-built action sees
the difference. Proposed fix, if wanted: the same `costChoices.length >
choiceIndex` check after the cost loop. The Rust ports the TypeScript as
written.
