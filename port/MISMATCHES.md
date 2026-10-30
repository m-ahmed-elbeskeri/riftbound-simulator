# Mismatches the TypeScript may be wrong about

Append-only. When the harness shows the Rust differing and you believe the
TypeScript (the oracle) is the one that is wrong, write it here and keep
porting the TypeScript behaviour. A person decides; a fix then goes into
both engines with a test (plan A6).

Each entry: date, who, the scenario or trace and step, what the TypeScript
does, what the rules say (with the rule number), and the proposed fix.

(none yet)

### 2026-10-30, costs: `payNow` never combines the rune pool with runes

- **Where.** `engine/src/pay-now.ts:23-59`. This was found while porting;
  no golden scenario shows it.
- **What TypeScript does.** If the pool cannot cover the whole cost alone,
  `payNow` pays it entirely from runes: it exhausts ready runes for the
  Energy and recycles runes for the Power. The pool is left untouched. Two
  results follow:
  - A player with [1] in the pool and one ready rune is refused a [2]
    payment.
  - A player with part of the cost floating in the pool pays all of it
    from runes, and the floating resources stay where they are.
- **What the rules say.** R357.1 says to "pay the combined Energy cost …
  and Power cost". R357.1.a lets resources be added while paying (R165
  Rune Pools), so the pool and newly added resources pay together.
- **Proposed fix.** Spend what the pool can cover, then pay the remainder
  from runes. Do this only if a person agrees: Unlicensed Armory's death
  replacement is the only caller today. Ported as written.

### 2026-10-30, costs: a second waiting "next spell / next card" grant goes to the following play

- **Where.** These were found while porting; no golden scenario shows them.
  - `costing.ts:163` (`nextSpellBonusSpent`) moves only the first
    `nextSpellBonusDamage` grant onto a played spell.
  - `costing.ts:126` (`consumeDiscount`) and `costing.ts:1191`
    (`totalCostOf`) take only the first `pendingDiscounts` entry that
    reaches the card.
- **What TypeScript does.** With two Ravenborn Tome grants, or two
  "discountNextCard" discounts, waiting for one player, the next play gets
  one and the play after it gets the other.
- **What the rules say.** Each grant reads "the next spell you play this
  turn", and both name the same spell. R356.4.d / R356.4.d.1 apply every
  discount on the total, in any order. That suggests both should apply to
  the same next play.
- **Proposed fix.** Apply and consume every reaching grant at once. This is
  a rules reading for a person to confirm. Ported as written.
