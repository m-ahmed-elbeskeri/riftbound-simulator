# Riftbound Mechanic Survey

Purpose: catalogue the distinct kinds of effects and abilities in Riftbound
before designing the engine's effect system. Grounded in two sources:

- `riftbound-core-rules.md` — the official Core Rules (rule numbers cited
  as `RXXX`), which give the game's own vocabulary for these categories.
- `riftbound-cards-full.json` — 1180 cards across 5 sets (Origins,
  Unleashed, Spiritforged, Vendetta, Proving Grounds), covering all card
  types: unit, spell, gear, battlefield, legend, rune.

Card text below is quoted directly from card rules text (short, functional
game text, not narrative prose) for engineering reference.

**Coverage methodology (§6 revised after a first pass got this wrong):**
§1–5 come from pattern searches (regex over trigger words, bracket
keywords, replacement-effect language, etc.) run across all 1180 cards, so
those sections reflect the whole pool. §6 originally did not — it picked
from the 20 longest ability texts, which is a bad proxy for difficulty: it
mostly surfaces keyword-heavy vanilla units where parenthetical reminder
text ("(+2 Might while I'm an attacker)") inflates length without adding
real complexity, and it can miss short cards that are genuinely gnarly.
§6 below instead uses two independent, full-pool methods and reports where
they agree: (1) cross-referencing every card name the Core Rules themselves
cite in a worked example — i.e. the cases Riftbound's own rules authors
found necessary to explain — against the live card data; (2) a second regex
pass over all 1180 cards, stripped of reminder text, flagging structural
red flags (copy effects, control-change, chained "if you do", double
"instead," etc.) independent of length. Both methods converge on the same
two hardest *categories* — copy effects and control-change effects — which
is real signal, not coincidence from one shaky heuristic. This is still
pattern-matching across ~1180 cards, not a human reading of every one, so
treat §6 as "the hardest found by two independent systematic passes," not
"the provably hardest cards in the game."

A recurring theme worth flagging up front: Riftbound's rules already name
almost every category the task asked me to look for as a first-class rules
concept — Passive Abilities, Replacement Effects, Triggered Abilities, and
a **Layers** system (R473–479) for ordering continuous effects, similar in
spirit to Magic: the Gathering's layer system but with only 3 layers. This
is good news for engine design: the rules text is already telling us how
to structure the effect system, rather than us having to invent taxonomy
from scratch.

---

## 1. Triggered abilities

**Rules grounding:** R382–383 (Triggered Abilities), R808 (Deathknell),
R816 (Temporary), R817 (Vision), R823 (Hunt).

A triggered ability has a **Condition** (the "when/at/the Nth time" clause)
and an **Effect** (everything after). When the condition is met, it's
placed on the Chain like an activated ability (R383.3) — it does not
resolve immediately. Key nuances:

- **"You may" placement matters.** If "you may" is the *first* clause of
  the effect, the choice of whether to perform the ability at all is made
  at finalization (R383.3.a). If "you may" appears later, the ability
  always finalizes, and the choice is made on resolution (R383.3.a.3).
  This is a real branch point for a chain-item data model — it changes
  *when* the optionality is resolved, not just *whether* it's optional.
- **Costs can be embedded in the condition.** E.g. Ekko, Recurrent:
  `[Deathknell] Recycle me to ready your runes.` — "recycle me" is a cost
  paid at finalization, not part of the effect (R383.3.b).
  Insightful Investigator's `you may pay 2 XP to choose a card` is *not*
  a base cost because it's not the first clause — it's paid on resolution.
- **"Once each turn" / "the Nth time" triggers** need per-turn state
  tracked per source, and for simultaneous qualifying events the
  *controller* chooses which instance counts (R383.1.b).
- **Zone-timing edge case:** a triggered ability only fires if its source
  is still (or newly) in the zone where the ability is active *at the
  moment the condition is checked* (R383.2.c) — e.g. Viktor's death
  trigger doesn't fire if Viktor and the watched unit die simultaneously.

### Trigger event taxonomy (by frequency across the card pool)

| Event family | Example trigger phrasing | Notes |
|---|---|---|
| **Play** (145 occurrences) | "When you play me" | The single most common trigger. Codified as "Play Effects" (R383.4.a) — technically a triggered ability whose condition is the source being played. |
| **Territory control**: attack/conquer/hold (~140 combined) | "When I attack", "When you conquer", "When you hold here" | Riftbound-specific: Conquer/Hold are outcomes of contesting a Battlefield. `Hunt` (R823) is literally "When I Conquer or Hold, gain X XP" as a keyword shorthand. |
| **Death** (~40) | "When I die", `[Deathknell]` | Deathknell (R808) is the keyword shorthand; the trigger is specifically "sent to the Trash" — a replaced death (see §3) removes the trigger entirely. |
| **Movement** (~30) | "When I move", "when I move to a battlefield" | |
| **Combat outcome** (~9) | "When I win a combat" | |
| **Casting/playing other cards** (~15) | "When you play a spell/unit" | Triggers off events elsewhere, not the source itself. |
| **Attach/Equip** (~5) | "When you attach an Equipment to me" | |
| **Empower** (~6) | "When I become Empowered", "when you empower something else" | |
| **Phase-based ("At the start/end of...")** | "At the start of your Beginning Phase, before scoring" | This exact phrase (13 hits) is the `[Temporary]` keyword's functional text (R816) — a delayed self-destruct. Other phase anchors seen: Main Phase, Channel Phase, end of turn. |

Card examples:
- **Deathknell** — Black Rose Dignitary: `[Deathknell] Channel 1 rune exhausted.`
- **Vision** — a permanent-entry trigger that's literally "When this is
  played, predict" (R817) — a keyword wrapping a play-trigger + a named
  sub-action (Predict).
- **Multi-trigger stacking** — Baccai Witherclaw:
  `[Empowered][>][>>][Deathknell][>] Channel 2 runes exhausted.` — a
  triggered ability (Deathknell) nested inside a conditional/dependent
  keyword (Empowered). See §5 and the hard-cases list.

---

## 2. Continuous / static modifiers

**Rules grounding:** R363–366 (Passive Abilities), **R473–479 (Layers)**.

This is the part of the survey I'd flag as most architecturally important.
Riftbound has an explicit, official **3-layer system** for continuous
effects, re-evaluated to fixpoint:

1. **Layer 1 — Trait-Altering Effects** (R477.1): name, type, tags,
   controller, cost, domain, and **Might assignment** ("becomes 4").
   Also where Copy effects apply.
2. **Layer 2 — Ability-Altering Effects** (R477.2): granting/removing
   keywords, passive abilities, appended/removed rules text (e.g. from
   Attached cards).
3. **Layer 3 — Arithmetic** (R477.3): +/- adjustments to Might, Energy
   cost, Power cost. Increases apply before decreases (R477.3.e), and
   there's a **"snapshotting"** rule: a non-passive-ability arithmetic
   effect with a limiter (e.g. "-4 Might, to a minimum of 1") calculates
   and locks in its value once, at the moment it's applied — whereas an
   *always-on* passive ability (e.g. "units here have Might increased to
   5") recalculates continuously and never snapshots (R477.3.b, worked
   example at R477.3.c).

**Dependency resolution** (R478–479): if two same-layer effects each
would change based on the other's presence, the engine must determine if
one "depends on" the other (i.e., its output differs depending on
application order) and, if so, apply the depended-upon effect first. If
*both* effects are order-dependent on each other, no dependency can be
established and order is arbitrary (R479.1) — this is a real edge case
a general "compute a stable dependency order" algorithm has to handle
(the rules effectively concede it's sometimes unresolvable and don't
break the tie).

This whole system re-runs to a fixpoint (R476.2) any time a change is
processed — e.g. a Might buff can push a unit's Might past a threshold
that grants it keywords via a *different* passive ability, layer order
means Layer 2 gets re-checked after Layer 3 changes Might, which is
exactly the worked example at R478.1 (Fiora, Victorious).

### Card examples

- **Self-referential threshold**: Fiora, Victorious — `While I'm Mighty
  (Might 5+), I have Deflect, Ganking, and Shield.` A buff pushes her Might
  from 4→5, which *then* grants 3 keywords in the next layer pass.
- **Location/aura-style**: Black Flame Altar (battlefield) — `Units here
  with [Temporary] have [Shield].` — grants a keyword to units matching a
  characteristic, scoped to a location, not to "friendly" units.
- **Conditional passive, non-Might**: Esteemed Hierophant — `While you
  control 7+ runes, prevent all damage that enemy spells/abilities would
  deal to me.` (this example straddles static + replacement — see §3).
- **Empowered as a static-effect gate**: dozens of cards use
  `[Empowered][>] I have ...` — Empowered is a boolean status; the bracket
  syntax is functionally "while I have the Empowered status, I gain the
  following text" (R828), i.e. a conditional passive ability, not a
  standalone keyword grant.

---

## 3. Replacement effects

**Rules grounding:** R367–375.

Identified by "as," "would," or "instead" (R369.1). A replacement effect
intercepts an event *before* it happens and substitutes a different
event/instruction — it never "undoes" something that already occurred.
Rules of note for implementation:

- **One-shot application per event** (R370.2): a replacement effect, once
  applied to an event (or to whatever replaced that event), cannot apply
  again — even to a chain of cascading replacements. The worked example
  (two Zhonya's Hourglasses) shows this is intentionally designed to
  prevent infinite replacement loops, and it does so via a rule, not
  through an engine-level cycle-guard — the engine needs an explicit
  "already-replaced" marker per event application, not just per source.
- **Ordering when multiple replacements qualify** (R372–373): the
  *controller of the affected object* (or, for uncontrolled battlefields,
  the turn player) chooses the order. This is a player-facing decision
  point, not engine-arbitrary.
- **Zone-timing requirement** (R370.3): a replacement effect is only live
  if its source is in a zone where the effect applies *before* the event
  it would replace occurs — simultaneous entry doesn't count if the
  event and the entry are the same game action's outputs but the
  replacement-granting object enters as a *result* of that same action
  (worked example: a unit and a token dying simultaneously — the
  replacement-granting card doesn't get to intercept its own entry-causing
  event).
- **Inherited modifications** (R375): if a replaced event carries
  modifications from the effect that generated it (e.g. "play a token
  exhausted"), and a *different* replacement effect substitutes what gets
  played, the new output inherits compatible modifications ("exhausted")
  but not incompatible ones (can't inherit "gear" modifications onto a
  drawn card).

### Card examples

- **Classic save-effect ("Zhonya's Hourglass" pattern)**: `The next time
  a friendly unit would die, kill this instead. Heal that unit, exhaust
  it, and recall it.` — replacing "unit dies" with "different object dies
  + heal/exhaust/recall the original." This is the rules' own canonical
  example (R369.1) and recurs across many cards (Altar of Blood, Soraka,
  Guardian Angel–style gear).
- **Damage prevention**: Counter Strike — `The next time that unit would
  be dealt damage this turn, prevent it.` Esteemed Hierophant — an
  always-on conditional version, `prevent all damage enemy spells/
  abilities would deal to me`.
- **Redirect-on-reveal**: Undertitan — `As I'm revealed from your deck,
  [Add] 2.` — the replacement adds a side effect *to* an event rather than
  swapping it out entirely (R370.1.b.1).
- **Zone-redirect**: Endless Riches — `If a card would go to your trash
  from anywhere other than your Main Deck, banish it instead.`
- **Counter-a-spell text ("Return to hand instead of trash")**: Abandon —
  countering is itself a replacement-flavored effect: normally a
  countered spell finishes into the trash; Abandon replaces that
  destination.

---

## 4. Effects that modify resolution/timing of other effects (the Chain)

**Rules grounding:** R327–347 (Chains & Showdowns), especially the
**HOT FEPR** process (R334: Handle Outstanding Tasks, then Finalize,
Execute, Pass, Resolve — a fairly standard LIFO stack, structurally close
to MTG's stack, but with an explicit named state machine).

Key structural facts for the engine:

- The Chain is a **single, global, LIFO** non-board zone (R330.1: "only
  one Chain can exist at a time"). Items are Pending until they clear
  "Check Legality," then Finalized; the *newest* Finalized item resolves
  first (R340.1).
- **Reaction vs. Action are timing-permission keywords, not effects**
  (R806, R813) — they widen *when* a card/ability can be added to the
  chain (Closed States, Showdowns, opponent's turn) but "do not alter the
  function of any instruction" (R806.3). This is a clean separation: a
  timing/legality gate, orthogonal to the effect payload.
- **Conditional permission-granting** (R806.4/813.4): some passive
  abilities grant Action/Reaction only under conditions that might only
  become true *while the item is already on the chain* — if by "Check
  Legality" the condition isn't met, the whole play is undone and the
  card returns to its origin zone. This means legality can be
  provisionally assumed and rolled back — not just checked once upfront.
- **Repeat** (R820) is the clearest "modifies resolution of its own
  effect" keyword: paying it causes the chain item's instructions to
  execute a second time *on resolution*, with fresh choices allowed the
  second time (R820.2.a) — this is a resolution-time loop, not a second
  chain item.

### Cards that directly manipulate the Chain / other chain items

- **Countering**: Abandon, Crumbling Sands, Defy, Flurry of Feathers, Hard
  Bargain, Lilting Lullaby, Wind Wall — `Counter a spell` (removes a
  chain item from the chain, typically redirecting its destination).
- **Ownership hijack mid-chain**: Mystic Reversal — `Gain control of a
  spell. You may make new choices for it.` Rebuttal — same, conditionally,
  else counters. This requires the chain-item's "controller" to be
  mutable independently of card ownership, *and* for a not-yet-resolved
  item to re-enter a choice-making step it already passed.
- **Cost-conditional counter**: Hard Bargain — `Counter a spell unless its
  controller pays 2.` — the counter's success depends on a decision made
  by the *other* player, during the resolution of this spell.

This category is a small, clean set in Riftbound compared to games like
MTG with heavy stack manipulation — most of the complexity is countering
and the (rare) control-hijack pattern, not generic chain reordering.

---

## 5. Costs, keywords, and recurring templating patterns

**Rules grounding:** R203–204 (Cost types), R800–829 (Keyword Glossary,
25 keywords), R400s (Game Actions — the un-badged verbs used inside
keyword/ability text).

### Two tiers of shorthand vocabulary

Riftbound's templating has two distinct tiers that a card-text parser
needs to tell apart:

1. **Keywords (R800–829)** — 25 named, badge-highlighted terms, each
   defined as shorthand for specific rules text (R801.1). Frequency
   across the card pool (bracket-token count):

   | Keyword | Count | Keyword | Count |
   |---|---|---|---|
   | Reaction | 130 | Repeat | 24 |
   | Action | 98 | Ambush | 23 |
   | Deflect | 72 | Weaponmaster | 20 |
   | Empowered | 68 | Flow | 18 |
   | Hidden | 61 | Hunt | 15 |
   | Assault | 57 | Legion | 15 |
   | Equip | 55 | Vision | 15 |
   | Ganking | 52 | Quick-Draw | 6 |
   | Empower | 51 | Backline | 6 |
   | Accelerate | 41 | Unique | 3 |
   | Temporary | 35 | | |
   | Shield | 35 | | |
   | Tank | 31 | | |
   | Level | 29 | | |
   | Deathknell | 27 | | |

2. **Game Actions / status terms (R400s)** — also appear in brackets on
   card text (`[Stun]`, `[Predict]`, `[Burn 3]`, `[Add]`, `[Buff]`,
   `Mighty`) but are *not* in the Keyword Glossary — they're primitive
   verbs/states the rules define once and every keyword/ability text
   reuses. E.g. `[Burn 3]` = "put the top 3 cards of your deck in your
   trash" (R440), `Mighty` = a computed descriptor ("Might ≥ 5", R706-707),
   `[Predict]` = "look at the top card, may recycle it" (R436).
   This split matters for engine design: Keywords are best modeled as
   *macros that expand to a fixed ability shape* (trigger/passive/
   activated + specific text), while Game Actions are the actual
   **primitive instruction set** the effect interpreter needs to execute.
   Building the Game Action primitives first, then keywords as
   compositions of them, mirrors how the rules themselves are laid out.

### Keyword sub-patterns worth calling out specifically

- **Value-parameterized keywords**: `Assault X`, `Shield X`, `Deflect X`,
  `Hunt X` — X defaults to 1 if omitted (R807.1.b.3 etc.), and **multiple
  grants of the same keyword sum their values** rather than overwriting
  (R807.2, R809.2, R823.2) — this is a specific, consistent stacking rule
  across the whole value-keyword family, good to implement once and reuse.
- **"Dependent Keywords"**: `Legion`, `Level N`, `Empowered` — formatted
  as `[Keyword][>] [Text]`, meaning "while `<condition>`, this card also
  has `<Text>`" (R812, R824, R828). These are conditional-passive-ability
  wrappers, and they **nest**: Baccai Witherclaw's
  `[Empowered][>][>>][Deathknell][>] ...` is a Deathknell triggered
  ability that only exists while Empowered is active — a dependent
  keyword gating a triggered-ability keyword. The `[>>]` marker appears to
  denote this second level of nesting explicitly in card templating.
- **Redundancy rules differ by keyword** — this is easy to get wrong if
  hardcoded per-card rather than per-keyword-type: Accelerate, Ganking,
  Hidden, Tank, Backline, Ambush, Quick-Draw, Unique are *redundant*
  (multiple copies = no extra effect); Assault/Shield/Deflect/Hunt *sum*;
  Weaponmaster and Deathknell *trigger separately* per instance.
- **Additional costs**: `as an additional cost` appears 69 times, split
  into Mandatory (R356.2.a.1, no "may") and Optional (R356.2.b.1, with
  "may") additional costs — both paid during a distinct "make choices"
  step of playing a card, before legality is checked.
- **Cost-reduction stacking with Level**: Master Yi, Unstoppable —
  `[Level 3] I cost 2C less. [Level 6] I cost 4CC less instead. [Level 11]
  I cost 6CCC less instead.` — note "instead," not additive: higher
  Level tiers *replace* lower ones rather than stacking, which is a
  templating convention (not a general rule) worth encoding per-card
  or recognizing as a pattern during data ingestion.
- **Alternate-zone play**: `Flow [cost]` (play from trash, then banish,
  R829) and the Legion self-mill pattern (`play me from your trash for
  [cost]`) both effectively add a second "legal source zone + cost" pair
  to a card, layered on top of the normal hand-play path.
- **Rune-based activation costs**: 695 occurrences of the exhaust-symbol
  cost pattern (`:rb_exhaust:`) — tapping/exhausting as a cost is by far
  the most common activation-cost primitive, mostly on gear and
  battlefields.

---

## 6. The 5 hardest-to-model cards found

Both independent full-pool passes (rules-cited worked examples; structural
red-flag regex over all 1180 cards) landed on the same two dominant hard
*categories* — **copy effects** and **control-change effects** — before I
picked individual cards. I've noted which method(s) confirm each entry.

1. **Shady Spectacles** (gear) — `As this is attached to a unit, choose
   another friendly unit. The equipped unit becomes a copy of that unit.`
   *(found by: structural scan — "copy effect")*. This is a live trigger
   for the Layer-1 Copy mechanism (R477.1.b), but the copy is driven by an
   attachment relationship rather than a one-shot spell — if the
   Equipment is re-attached, or the chosen "friendly unit" it's copying
   changes state, the copy has to be re-derived, not computed once. The
   rules' own Copy worked example (R477.1.b.1) uses a similar chain —
   LeBlanc's `Deceiver` legend ability makes a "Reflection" token copy a
   unit, and *that* token can itself be re-copied by Mirror Image — so
   copies-of-copies with token identity need to resolve to the right
   "current" copyable-trait set at each layer pass, not the original.

2. **Svellsongur** (gear) — `As this is attached to a unit, copy that
   unit's text to this Equipment's effect text for as long as this is
   attached to it.` *(found by: structural scan — "copy effect"; also the
   length-sort from the first pass — this one held up)*. Unlike Shady
   Spectacles, this does **not** fit R477.1.b's definition of a Copy
   effect ("one Game Object becomes a copy of another") — Svellsongur
   doesn't become the equipped unit, it mirrors that unit's rules text
   onto *itself*, permanently, while attached. I couldn't find a rule
   that names this exact pattern. That's worth flagging as a genuine open
   question for engine design, not just a hard case: is this a variant of
   the Copy layer, or a distinct "live text-linking" primitive the rules
   don't fully spell out? Either way it needs the same "recomputed every
   layer pass, not baked in once" treatment as #1, plus dynamically
   registering/unregistering whatever triggered or passive abilities are
   embedded in the mirrored text.

3. **Mystic Reversal / Rebuttal** (spells) — `Gain control of a spell.
   You may make new choices for it.` *(found by: structural scan —
   "control-change"; also rules-adjacent — R809's Deflect example
   explicitly discusses a spell's "controller" as something that can
   change mid-resolution)*. A chain item that's already been through
   target/choice selection needs its **controller reassigned mid-chain**
   and then re-enter a "make new choices" step it already passed. This
   breaks a simple "chain item is an immutable record once finalized"
   model — the engine needs finalized chain items to stay partially
   mutable (controller, chosen targets), which has knock-on effects
   anywhere else that reads "controller of a spell on the chain" (e.g.
   Deflect's cost surcharge, R809, cares who's doing the targeting).
   Conscription and Possession are simpler variants of the same
   control-change cluster (target-pool-only or permanent-only), worth
   building the general mechanism against all three rather than just
   this one.

4. **Soraka, Wanderer** (unit) — `If another unit you control here would
   die, if it has less Might than me, instead heal it, exhaust it, and
   recall it.` *(found by: rules-cited — this is the Core Rules' own
   canonical hard case, R373.2)*. The rules use Soraka by name to walk
   through what happens when she dies **simultaneously** with several
   units her own replacement effect could have saved, while she's *also*
   the target of an attached "save me instead" effect (their example uses
   a Guardian-Angel-style gear). Depending on the order the controller
   chooses to apply the two replacement effects, different units end up
   saved — and each replacement effect can only be "spent" once per
   simultaneous batch of events (R370.2, R373.2). This is the strongest
   real-world stress test for the replacement-effect-ordering rules in
   §3: it needs simultaneous-event batching, per-controller ordering
   choice, and one-application-per-source bookkeeping, all interacting
   at once — the rules needed a full paragraph and a multi-branch worked
   example to pin it down, which is a good signal it's genuinely hard.

5. **Atakhan** (unit) — `You may kill a friendly unit as an additional
   cost to play me. If you do, I cost 1 less for each Energy it costs and
   1 less for each Power it costs.` *(found by: length-sort in the first
   pass, but it survives independent scrutiny)*. Atakhan's own cost
   depends on the cost of a *different card* that will no longer exist
   (having just been killed) by the time Atakhan's own cost is finalized.
   This forces a specific **snapshot ordering**: read the killed unit's
   cost, kill it, then apply the discount — all within the "pay
   additional costs" step, before "determine final cost" normally
   happens. It's a cost calculation that depends on a costed side-effect
   of paying an earlier part of the same cost.

**Also flagged, not in the top 5 but worth designing against early:**
Renekton, Brute (`When my Might becomes 10 or more, empower me` — a state
trigger on a continuously-recomputed value, not an event trigger);
Zilean, Time Mage (the rules' own example at R371.2.b for "may"
replacement effects that duplicate a to-be-played object); Baron Nashor
(a replacement effect that conditionally creates a new board object as
part of resolving where its own source enters); Baccai Witherclaw
(three-deep keyword nesting: Empowered gating Deathknell gating a
triggered ability). None of these were dropped for being easy — they lost
out to the top 5 only because each duplicates a lesson the top 5 already
covers (state-triggers, delayed replacements, control-hijack, deep
nesting) rather than teaching something new.

**One data-quality note surfaced by this exercise:** the Core Rules'
worked example for Zhonya's Hourglass quotes it as `heal that unit,
exhaust it, and recall it` — the current live card text (in
`riftbound-cards-full.json`) reads `Recall that unit exhausted` instead.
The rules document and the current card database don't always agree,
because rules examples don't get retroactively updated when a card is
errata'd. Any ingestion pipeline that trusts rules-PDF card excerpts as
ground truth for current card behavior will drift from the real game
state — the card JSON should be the source of truth for card text, the
rules PDF only for the mechanics vocabulary.

Honorable mention (not a card): the **Layers dependency algorithm itself**
(R478–479) — the worked examples (Fiora, Victorious; the "no dependency
can be established" case at R479.1) describe a general fixpoint +
dependency-ordering problem that's genuinely nontrivial to implement
correctly and will need its own dedicated design discussion, independent
of any single card.

---

## What I'd want to design next

This survey deliberately stops short of any effect-system design. The
things I think most shape that design, in rough priority order:
1. The Layers system (§2) — it's the backbone for continuous effects and
   several "hard" cards depend on getting it right.
2. The Keyword-as-macro / Game-Action-as-primitive split (§5) — decides
   how much of the 25-keyword glossary is data-driven vs. hardcoded.
   Trigger-vs-Effect within Triggered Abilities (§1), and how "you may"
   placement changes when optionality resolves.
3. How much of the Chain (§4) needs to be a generic event-sourced /
   replayable structure vs. a simpler stack, given how small the
   control-hijack card set (§4, §6 — Mystic Reversal/Rebuttal/
   Conscription/Possession) actually is.
4. Whether Copy effects (§6, #1–2) are one mechanism or two — Shady
   Spectacles fits the rules' own Copy layer; Svellsongur arguably
   doesn't. Worth resolving before either gets built.

---

## Known engine deviations (running list)

Recorded as they're found, so they don't get lost between slices.

- **Death-trigger attributes (R323.4) — closed.** Location *and* Might are
  now noted before the kill and carried to the trigger, so Kog'Maw's "here"
  and Unsung Hero's "if I was [Mighty]" both resolve against what was true
  on the board. Granted *keywords* are still not noted; no card reads them
  at death yet.
- **Trigger queued after the trash move (R808.1.d.2).** The rule adds the
  trigger to the chain *before* the card moves to the trash; the engine
  kills first and derives the trigger from the resulting event. Nothing
  happens in between — no player gets priority mid-cleanup (R320.1/R321) —
  so it is unobservable, and keeping `collectTriggers` the single place
  that reads the event stream is worth more than matching the step order.
  It becomes observable once replacement effects exist, because
  R808.1.d.1 removes an already-queued trigger when a death is replaced
  (Draven + Zhonya's Hourglass).
- **Simultaneous-death conditions.** Lonely / Loyal Poro ask whether they
  "died alone", which R323.4 evaluates at 3a — before *any* unit dies, so
  two friendly units dying together did not die alone. The engine's
  kill-then-read order would answer the opposite. Also needs conditional
  effects, which the `Effect` vocabulary doesn't have.
- **Death cause not tagged.** Draven, Audacious triggers on dying *in
  combat*; `unitKilled` doesn't record what killed the unit.
- **Owner vs controller (R56).** A killed card goes to its *owner's*
  trash. The engine uses controller, which only differs once
  control-stealing effects exist.
- **General dependency detection (R478.1.a/b).** Ordering within the
  arithmetic layer follows R479's example — fixed amounts before
  `increaseMightTo`, which is the case the rules work through. Effects that
  alter *whether another effect exists* or *how many objects it reaches*
  are not detected; nothing in the vocabulary can do that yet.
- **Copy and Might — resolved against a ruling, not the text.**
  R477.1.b.1.a's written list of copyable traits omits Might, which read
  literally would leave a Reflection at its printed 0. That is wrong.
  RiftJudge's ruling on LeBlanc's Reflection is explicit: *"the Reflection
  copies only the unit's copyable traits (printed Might and Rules Text)"* —
  and equally explicit that gear, buffs and Might bonuses do **not** come
  across, because a copy "enters as a clean copy". The engine copies
  printed-or-copied Might and leaves modifiers behind. Worth remembering as
  a case where the Core Rules text alone gave the wrong answer.
- ~~**Playing a token (R185.2.a).**~~ Built (2026-10-06): a token an effect
  plays emits `unitPlayed` (flagged `token`) after its `tokenCreated`, so
  its own Play Effects and other cards' "when you play a unit" see it. The
  Reflection's "I don't get that card's play effects" is now enforced
  (`noPlayEffects` on its event) rather than falling out. See "Tokens are
  played" at the end of this file for the reading and what is left.
- ~~**Tags.**~~ Built. R133.8's tags are a string list on the card, copyable
  through the layer pipeline (R477.1.b.1.a), narrowing both target filters
  and passive scopes. R187's token tags are transcribed. R133.7's supertypes
  came with them, so R103.2.a.2 is enforced in full — both the champion tag
  and the Champion supertype — along with all of R103.2.d's Signature
  limits. Two of R187's keywords were transcribed as unmodelled at the same
  time and are modelled now: the Sprite's [Temporary] (R187.2) and the
  Bird's [Deflect] (R187.7).
- **Temporary runs off the chain (R816.1).** The rules make Temporary a
  *triggered* ability, which would put it on the chain and let a [Reaction]
  answer it. The engine kills directly in the Beginning Step instead,
  because R816.1.b's "before scoring" ordering is what decides whether a
  Temporary unit Holds a battlefield for a point — and getting that wrong
  changes who wins, while losing the response window rarely matters.
  Doing both needs the turn's phases on the task queue so the chain can
  resolve mid-phase.
- ~~**The Gold token's ability (R187.5).**~~ Closed. It was modelled as a
  recycle for want of a kill-self cost, and that was worse than approximate:
  a token has no domain (R185.3.b), so "add one Power of my own domain" added
  nothing at all, and with no [E] in the cost a Gold played exhausted could
  pay at once. It is now `exhaustSelf` + `killSelf` for Universal Power.
- **Control from a passive.** `controllerOf` reads stored trait-layer
  effects only, never passives. It has to: the layer pipeline asks who
  controls a source in order to decide whether its anthem is friendly, so
  a passive granting control would recur into itself. Every
  control-changing card in the pool works through a resolved effect, so
  nothing needs it yet.
- **Other delayed timings.** Only `endOfTurn` (R317.1.a) exists. The pool
  also has "the next time…" (7 cards) and "the first time… each turn"
  (9 cards), which are delayed *replacement* effects and one-shot
  conditional triggers respectively — different mechanisms again.
- **Excess damage placement (R465.2.c.4).** Once every unit has lethal
  assigned, leftover damage piles onto the last unit assigned rather than
  being offered as a choice. Unobservable until something triggers on
  damage amounts.
- ~~**Hidden targeting restrictions (R811.1.d.2).**~~ Built:
  `narrowToHiddenBattlefield` holds a hidden spell's targets to the battlefield
  it was played from and a hidden permanent's play effect to the one it was
  played to (R811.1.d.2 and R811.1.d.3, 2026-10-09), each target on its own
  (R811.1.d.4). Its approximation is written up below.
- **Facedown occupancy is fixed at one (R107.3.b.1).** The maximum "can
  increase or decrease", and R107.3.b.2 says a decrease trashes the
  excess. No card in the pool changes it, so the zone holds exactly one.
- **Gear cannot be hidden.** R811.1.a puts [Hidden] on spells, units and
  gear, and R811.1.d.1.a specifically overrides gear's base-only
  restriction. There is no play path for gear at all yet, so this waits
  on that rather than on [Hidden].
- **`[C]` on a multi-domain card (R135.2.e.6.c).** "Any power of that card's
  Domains" needs a cost component meaning "one of these", which `spend`
  cannot express. A single-domain card resolves it exactly; a multi-domain
  one falls back to `[A]`, which is strictly more permissive. Only reachable
  through [Accelerate] so far.
- **"An open battlefield" is undefined by the rules.** Sneaky Deckhand says
  it and nothing in the Core Rules defines "open". Read here as
  *uncontrolled*, which is the reading that makes the card do anything —
  a battlefield its controller holds is already valid under R355.2.a.
- ~~**Resolution-time choices arrive through the task queue.**~~ Closed.
  `execute` now returns what is *left* of a paused effect, and `seq` carries
  its remaining steps into it, so a step after a choice waits for the answer.
- **"Plays it to any battlefield" is chosen at finalization (R355.2).**
  Thrill of the Hunt's destination is taken as a second target rather than
  as a choice made during the sub-play. Observationally the same unless the
  board changes between the two moments.
- **Attached cards follow their host in the cleanup, not instantly.**
  R718.5.c says an Attached card "cannot be moved separately from the
  Top-Most Card"; the engine re-seats it during the next cleanup rather
  than deriving its location. Only visible to something reading a gear's
  location mid-resolution.
- **R323.7's gear recall is not modelled.** "Recall all Unattached non-Unit
  Gear and non-Unit Runes at Battlefields" — gear can only reach a
  battlefield by being attached, so nothing exercises it yet.
- ~~**Positional target filters are independent (R355.5).**~~ Closed.
  `legalTargets` takes what has already been chosen, and a filter may be
  relative to an earlier choice: Switcheroo's `sameLocationAs`, Ride the
  Wind's `notLocationOf`.

---

## Replacement effects (R369–375) — deliberately staged

The largest unbuilt mechanism, and the one neither target deck forced. It
is split here because the three parts are very different sizes, and the
last one is explicitly **deferred, not dropped**.

R369.1 identifies them by "as", "would", or "instead". The distinction
from a triggered ability is that a replacement intercedes *before* the
event, so the original never happened — R370.1.a.1: a death replaced "is
the same as the kill action that caused that death not occurring", which
means no Deathknell fires.

**Two are already in the engine, hardcoded.** R369.2 names both: "Burning
Out is a replacement effect. Preventing Damage is a replacement effect."
Burn Out lives inside `drawCards` (`src/draw.ts`); [Accelerate]'s "I enter
ready" is a boolean inside `playUnitFromHand`. Neither is *wrong* — R431 is
a rule, not a card, so it belongs in engine code — but neither passes
through a chokepoint, so a card that replaced a draw or a damage could
never see them or order against them (R372).

| Tier | Covers | Cards in pool | Retires |
|---|---|---|---|
| ~~**A**~~ | R369.3 — how a unit enters: "I enter ready" and its conditional forms | 66 | Done — [Accelerate]'s hardcode is gone |
| **B** | The general mechanism: deaths, damage, draws, token creation | ~12 | Burn Out's and prevention's |
| **C** | R373.2 — sequences across simultaneous events | 0 today | — |

**"I enter there"** (Baron Nashor) is built: `enterAt: "baronPit"` adds
R187.9's battlefield token as he enters, and `enterBoard` is the one place a
permanent enters from either kind of play. **"As you play me, <choose a
tag>"** was waiting on the tag system, which now exists — it needs an
entry replacement that takes a choice, not a new vocabulary. The
additional-cost half of the "as you play me" family is already built
separately (R356.2).

**Tier B is the structural one.** Events are currently *reports* — a
`GameEvent[]` recording what happened. A replacement needs them to be
*proposals*, intercepted before they apply. Two rules make it more than
plumbing: R372 gives the controller of the object being acted on a choice
of ordering, which is a player decision mid-resolution, and R370.2 limits
each replacement to one application per event, which needs bookkeeping.

**Tier C is deferred by decision.** R373.2's worked example — Soraka,
Wanderer plus a Guardian Angel with four Recruits dying simultaneously,
where the order the replacements are applied in changes who survives — is
genuinely intricate: each replacement may be applied in only one
uninterrupted sequence, to any number of qualifying simultaneous events.
No card in either target deck reaches it. It is on the list, and it gets
built when a card asks for it.
- **Chained replacements (R370.2, R373.2).** A replacement applying to what
  another replacement produced — the rules' worked example is two copies of
  Zhonya's Hourglass, where the first kills itself and that death is a new
  event the second can apply to. The engine applies exactly one replacement
  per event and stops. R372's *ordering* choice is built; R373.2's
  *sequences* are Tier C and stay deferred.
- **Combat deaths ask about ordering before the Combat Cleanup.** R372's
  question is raised by the `combatResolution` task before
  `resolveCombatAftermath` runs, rather than at the moment inside it where
  the kill happens. Same answer, asked slightly early; only observable if
  something changed the board between the two points, which nothing can,
  since the task holds priority throughout.
- ~~**R372's ordering is not asked for damage.**~~ Closed by the resumable
  `execute`. Effect damage pauses and asks; combat damage is asked by the
  `combatDamage` task before anything lands. One narrowing remains: the
  choice is offered per *source card*, so two damage replacements from the
  same source apply in creation order relative to each other. No printed
  card does that.
- ~~**A passive cannot reach a card off the board.**~~ Closed, in two halves
  and by the same trick: the board is swept when the question is *asked*, so
  R711 is never contradicted — the card is not modified at all. `costAura`
  answers R356.3's increases and Marai Spire's reductions; `keywordAura`
  answers Syndra, Transcendent's "your spells have [Repeat] [2][Chaos]".
  ROADMAP §3b's cost modification was the original statement of this gap.
- **A keyword aura only grants the cost-valued keywords.** [Repeat], [Flow]
  and [Empower] are what the printed cards grant to a card in a hand. A plain
  keyword granted the same way has no card asking for it, so `keywordAura`
  does not carry one.
- **"Your *next* spell this turn" has nowhere to live.** Temporal Portal and
  The Academy both grant [Repeat] to a spell that has not been chosen yet.
  `pendingDiscounts` is exactly this shape for cost reductions (Astral Heron)
  and a `pendingGrants` beside it would serve all three. (Since built, as a
  turn-long modifier on the player that their next spell consumes: Temporal
  Portal's `nextSpellRepeat`, The Academy's `nextSpellRepeatBaseCost`.)
- **Nothing reduces a Repeat or Flow cost specifically.** `costAura` reduces
  what a *card* costs; Marai Spire ("friendly [Repeat] costs cost [1] less")
  and Stargazer ("spells with [Flow] you play from your trash cost [2] less")
  name a *keyword's* cost, which is a different subject.
- **The layer pipeline reads a source's rules text one level deep.**
  Deciding whether a source's passive applies means reading that source's
  rules text through the layers, because a source that has become a copy
  grants what it copied (R477.1.b). Letting *that* read recurse into every
  other permanent made the pipeline exponential in board size: memoising
  bounds recomputing the same (card, `seen`) pair, but the number of distinct
  pairs is the number of reachable subsets of the board. Six Reflection tokens
  copying one card took a single turn from milliseconds to ninety seconds.

  The read is now stopped one level down — the source resolves through the
  layers, and the sources *it* would read resolve on printed values, which is
  what R711 gives anything the pipeline declines to enter. A copy of a copy
  still resolves (since 2026-10-09 by recording the end of the copy chain as
  the copy is made, `copyRootOf`, rather than by reading through the middle
  of it; see "Match fixes" at the end of this file). What does not is a passive granted to a card by another
  card's passive, where that grant then changes a third card. No card in the
  pool does that; if one appears, the answer is to resolve the copy chain
  directly rather than to widen the recursion again.
- ~~**R421.4's reveal is not performed.**~~ Built. "If a facedown card would
  change zones or if the game ends, its owner reveals it to all players" now
  fires at all three moments — played out of a Facedown Zone (R811.1.b),
  swept to the trash on losing the battlefield (R323.7), and at game end.

  **The Revealed state's lifetime here is a choice the rules do not make.**
  R424.1.a.3 gives a duration only for a reveal "caused by a Reveal action as
  instructed by a spell or ability", and R421.4's is caused by the rules. It
  is treated as lasting to the end of the current resolution, like every other
  reveal, on the grounds that the card is leaving for a public zone and the
  state has nothing left to describe once it arrives.

  **Noxus Saboteur forbids the play, not just the disclosure.** "Your
  opponents' [Hidden] cards can't be revealed here." R421.4 is a prerequisite
  of the move rather than a remark about it — "if a facedown card *would*
  change zones … its owner reveals it" — and the reveal is the flip. An action
  whose required consequence is forbidden cannot be taken, so a card that
  cannot be revealed here cannot be played from here. That is the whole of
  what the card does: it shuts off the ambush, which is what the Hidden
  pattern is for.

  The alternative reading, that it forbids only the disclosure, was written
  down here first and was wrong. It forbids *nothing*: R108.1.b makes the
  Chain Public Information, so a played hidden card is known on arrival
  whether or not it was revealed. A restriction that restricts nothing is not
  a reading of the card.

  **R323.7's sweep is the exception, and that half is a judgement call.**
  Losing the battlefield sends a facedown card to the trash, which is a zone
  change and so would need the reveal. The removal proceeds and the reveal is
  skipped, because the sweep is the game removing the card rather than a
  player taking an action — there is no action for "can't" to forbid — and
  leaving a card facedown at a battlefield its controller does not control
  would contradict R107.3.c. The rules do not say which of "can't be revealed"
  and "must be removed" gives way.
- **Perched Grimwyrm and Ol' Poro are not restrictions.** "Play me only to a
  battlefield you conquered this turn" is an *exclusive* permission — it
  replaces R355.2.a's default rather than narrowing it, which `PlayPermission`
  cannot say — and "I can't be played on your first, second, or third turns"
  is a timing gate on a card in hand. Both were counted with the "can't"
  family and neither belongs to it; they wait for a permission that can
  exclude and a play-timing condition respectively.
- **A seat view still computes the *acting* player's moves.** `viewOf` and
  `eventsFor` close R107 on both the state and the log, so a p2 client is not
  sent p1's hand. It is still offered p1's moves, over the stand-ins — "play
  to base" against a card called *hidden card*. Harmless while the UI is one
  screen with a seat selector; it is the thing the two-windows front-end has
  to fix, by asking `legalActions` for the *seat* rather than for whoever
  holds the turn.
- **`eventsFor` over-redacts one case.** Sabotage recycles a card chosen out
  of the opponent's *revealed* hand — the chooser saw it, and still gets the
  event redacted, because the redaction reads the event alone rather than
  R424's Revealed state at the time it was logged. Erring towards withholding
  is the right failure mode for a privacy filter, and un-erring it means
  giving `eventsFor` the state each event was emitted against.
- **R372's ordering is not asked for a kill paid as a cost.** A cost that
  kills something you choose ("kill a friendly unit as an additional cost") is
  a real kill, so death replacements apply — but R372's "the controller of the
  object being acted on determines the order the Replacement Effects will
  apply" cannot be *asked* there. A cost is paid partway through R354, where
  there is nowhere to stop. Two replacements racing for one death therefore
  resolve in printed order. It takes one unit carrying two of them, which no
  pair of cards in the pool does yet.
- ~~**A triggered ability cannot carry a choosing cost.**~~ Closed
  (2026-10-06): see "A triggered ability's choosing cost is asked for" at the
  end of this list. Before: R383.3.b's costs are
  paid as the ability finalizes, which the engine does on its own rather than
  in response to an action — so there is no action to carry the choice in. "No
  card in the pool prints one on a triggered ability" was false: Deceiver
  (LeBlanc) did, and was declined every time it triggered.
- ~~**R443's Skip is not built, and the one card printing it needs three other
  things.**~~ Closed (fury-ven, 2026-10-05): Endless Riches is built, see its
  entry near the end of this list. Before: Endless Riches is the only card in the pool that skips anything
  ("skip your Draw Phase"), and it also wants playing cards from a trash
  generally and a replacement redirecting everything bound for the trash. The
  mechanism alone would make nothing authorable, so it waits for the card.
- **"Your Sand Soldiers" is read as the Shurima tag.** Emperor of the Sands
  says "your Sand Soldiers have [Weaponmaster]", and R187.3 gives the Sand
  Soldier token the Shurima tag — but a *card* with the Shurima tag is not a
  Sand Soldier. Scoping by name rather than tag is the honest reading for that
  one card; Forecaster's "your Mechs" genuinely is the tag (R187.4). Neither
  card is authored, so nothing depends on the choice yet.
- ~~**A non-resource Equip cost cannot be paid by [Weaponmaster].**~~ Closed
  (2026-10-09). R821.1.c.2 has the Equip cost "determined as though that
  Equip ability was being activated choosing the unit with the Weaponmaster
  ability", so `equipChosen` now pays all of it: "Spend 1 XP" (Shepherd's
  Heirloom), "Kill a friendly unit" (Blade of the Ruined King) and "Recycle 2
  cards from your trash" (Last Rites) included. See "[Weaponmaster] pays the
  Equip cost as it resolves" near the end of this file.
- ~~**"Each player" cannot contain a question.**~~ Closed. `forEachPlayer`
  folds the players it has not reached yet into the pause's resume, so a step
  that asks something carries the rest of the table with it instead of
  stranding them. R303.2.a's turn order is what fixes the sequence, and four
  cards print it as "Starting with the next player" — King's Edict, Party
  Favors, Promising Future, Whirlwind.
- **Superseded, kept for the reasoning:** "Each player" cannot contain a
  question. `forEachPlayer` runs its inner
  effect once per player, and a step that stopped to ask would strand the
  players after it — the resumable `execute` returns one pause, not a queue of
  them. Nothing printed needs it: every "each player" effect in the pool is a
  draw, a reveal, a burn or a discard, and only the discard asks, which is
  R422.1.a's choice by the discarding player rather than a shared prompt.
- **Dependent-keyword conditions are duplicated in two places.**
  `PassiveCondition` (layers.ts) gained `xpAtLeast` for [Level] even though
  `Condition` (conditions.ts) already has `hasXP` saying the same thing.
  conditions.ts imports layers.ts, so layers.ts cannot import it back at value
  level, and the layer pipeline is where a dependent keyword has to be
  evaluated. Merging the two condition types would fix it and is worth doing
  once a third caller wants it.
- **An [Empower] cost is resources only, and nothing alters it.** R827.1.c.2
  allows non-resource Empower costs; R827.1.c.3 and R827.1.c.4 allow printed
  text that alters an Empower ability's cost or timing. None is built — the
  same two gaps [Repeat] and [Flow] have, and one fix covers all three.
- **"Choose one you haven't already chosen" is enforced per *play*, not per
  turn.** Curtain Call's is genuinely per play — its arms are distinguished
  across the executions one [Repeat] buys — and that is what `distinctModes`
  does. Aphelios, Exalted ("that hasn't been chosen this turn") and Udyr,
  Wildman ("you've not chosen this turn") mean something wider: a tally across
  separate activations, which nothing records. Neither card is authored.
- **`legalActions` stops enumerating a repeat's choices past 64 combinations.**
  R820.2.a lets every execution choose freely, so k executions over n target
  tuples is n^k answers. Past the bound each execution is offered the same
  choice as the first, which keeps the play discoverable where the full space
  is not. `applyAction` still accepts any legal combination the UI builds. Same
  reasoning, and the same limitation, as the ordering bound below.
- **`legalActions` enumerates orderings only up to four cards.** A prompt
  answered with a whole order — R372's damage ordering, R436.1.a's "put the
  rest back in any order" — has n! answers. Past four the only candidate
  offered is the order the prompt already lists. The UI is unaffected: it
  stages clicks and sends the order the player built. This bounds what the CLI
  and `legalActions`-driven tests can *discover*, not what the engine accepts.
- **Burn Out still does not route through a chokepoint.** R369.2 names it a
  replacement effect, and it remains inside `drawCards`. A draw chokepoint
  would let a card order against it (R372), but no card in the pool
  replaces a draw, so building one now would be a mechanism with nothing
  to serve.

- **R431.2's Burn Out sequence runs out of order with three or more seats.**
  R431.2 is: perform as much of the action as possible, recycle the trash,
  *then* choose an opponent to gain the point (R431.2.c), *then* complete the
  remainder (R431.2.d). With one opponent there is no choice to make and the
  order is unobservable. With two or three there is, and the question is asked
  through the queue — which means the rest of the draw finishes before it is
  answered, because a draw is a loop inside `drawCards` and not a task that
  can suspend. What this can change: R431.3.c has a repeated Burn Out win the
  game *immediately*, so the point that ends a game could land a draw later
  than the rules place it. Closing it means routing draws through a
  chokepoint, which is the deviation directly above; the two want the same
  fix.
- ~~**An unattached gear left at a battlefield stayed there.**~~ Closed.
  R149.3/R457.1 recall it to its controller's Base as a corrective action in
  the cleanup, and nothing did. Every [Hidden] gear in the pool produces one:
  R811.1.d.1 puts it back at the battlefield it was hidden at, and it then sat
  there for the rest of the game. Found by a soak over every deck combination,
  not by reading — the fixed deck pairs in the playthroughs never reached it.
- **A dropped connection is held for a minute before it concedes.** R650–652
  have no notion of a lost connection: a player is in the game or has
  conceded, so the literal reading makes a dropped socket an instant
  concession. Over a tunnel that ends someone's game for a two-second wifi
  hiccup, so the seat is held for `GRACE_MS` and reclaimed with a token the
  client keeps. Nothing about R652 changes; it happens a minute later. The
  sweep runs on the server's 30-second heartbeat, so the real wait is 60–90
  seconds.
- **A player removed under R652 is removed, not replaced.** R652.5's handoffs
  are built — turn, Focus and Priority all pass to the next player in order —
  but `Room` will not seat a newcomer in the vacated chair, and a player whose
  grace period has run out cannot rejoin. The rules describe no way back into
  a game in progress, and past that minute neither does this.
- **Teams are not built at all (R489).** 2v2 Magma Chamber is fully specified
  by R489.8.a–i and none of it exists: shared points, the invite that lets a
  teammate act on your turn (R489.8.a/R316.5.b.1), "friendly" widening to a
  teammate's objects (R489.8.e), the scoring disqualification (R489.8.b), the
  adjusted Final Point (R489.8.g.1). Deferred by decision rather than by
  difficulty. ROADMAP §6e has the list.

- **Mulligans are *asked* all at once, and still performed in turn order.**
  R117 is "In turn order, players perform their Mulligan", and the engine does
  exactly that: one task per seat, one at a time, and the log reads p1 then p2
  then p3. What changed is only the waiting. Nothing about one player's
  mulligan is visible to another — each sets aside from their own hand, draws
  from their own deck and recycles to their own deck — so the order is
  unobservable, and making three people watch each other take turns before the
  game has started buys nothing. The server holds an answer that arrives early
  (`Room.earlyMulligans`) and applies it the moment R117's order reaches that
  seat. The engine is untouched: `pending` is still a single decision, which is
  why this lives in the room rather than in `GameState`.

- **The Teemo list's approximations (deck 6, `decks/teemo.ts`).**
  - *Teemo, Strategist* — "deal 1 to an enemy unit here for each card with
    [Hidden]" sends every hit to one unit, chosen as the trigger finalizes
    (R355.5). The count is not known until the reveal resolves, so a choice
    per hit would need a pause per card. With one enemy unit there, which is
    the usual board, the two readings agree.
  - *Swift Scout* — "a Teemo unit you **own**" is read as one you control. The
    two differ only under a control change, and nothing in the pool takes one.
  - *Guerilla Warfare* — "up to two" always returns as many as it can, and its
    Mind/Chaos hybrid Power pip is costed as [A]. `Cost` has no hybrid; inside
    a Mind/Chaos identity the two are the same payment.
  - *Spiderling* — "your deck can have any number of cards named Spiderling"
    was not known to the list validator; built 2026-10-06 (`anyNumberInDeck`).
  - *Temporal Breach* reuses Thrill of the Hunt's banish-and-play.
    ~~It keeps the unit's durational modifiers across the banish rather than
    making it a new object.~~ Closed 2026-10-09: the unit leaves the board
    and is played back through `enterBoard` as a new object (R124), see
    "Match fixes" at the end of this file. It is played from Banishment, so
    a unit played from [Hidden] is not "played from [Hidden]" when it comes
    back.
  - Not authored: Smoke and Mirrors, Tornado Warrior, Pack of Wonders and Ava
    Achiever — see the note at the top of `decks/teemo.ts`.

- **The Master Yi list's approximations (deck 7, `decks/masteryi.ts`).**
  - *Alpha Strike* — R355.14.a/b make every unit the damage is split among a
    *target*, chosen as the spell finalizes. Here only the friendly unit is
    chosen then; the recipients are picked on resolution, one point at a time
    (which is R355.14.e's split, done early enough to also be the choice). So
    the recipients pay no Deflect tax (R809), are not "being chosen" for
    anything reading the chain (Not So Fast, Decree of Focus), and R355.14.h's
    "cease being targets" never arises. A fixed-length `Targeting` has no way
    to ask for "up to N units" at play time. The lethally damaged recipients
    are killed during the resolution rather than in R428.1.a.2's cleanup, so
    "each unit this kills" can be counted; a death with two replacements to
    order (R372) is left to that cleanup and earns no XP. Its Calm/Body
    hybrid Power pip is costed as [A], as Guerilla Warfare's is.
  - *Not So Fast* — an ability on the chain is named by its source's id, the
    only name a chain item has. With two abilities from one source on the chain
    at once (two triggers, a trigger and an activation, or a [Reaction] ability
    readied and used again), the newer is the one countered, and the caster
    cannot pick the older. Activated abilities have been on the chain since
    2026-11-02 (R377.3), so it counters those too. See the end of this file.
  - *Lonely Poro* — "if I died alone" is asked when the trigger is gated,
    after every simultaneous death: a friendly unit that died in the same
    combat is not company.
  - *Charm* — "move an enemy unit" has its destination chosen through two
    arms (to its base; to a chosen battlefield), which between them are
    exactly R446.1's moves. Choosing the battlefield a unit already stands on
    is offered and does nothing useful.
  - *Decree of Focus* — "an enemy Fury unit / spell" reads printed domains;
    nothing in the pool changes a card's domain.
  - *Wuju Bladesman* is printed "Wuju Bladesman - Starter" in the card data;
    the suffix names the product, and the engine drops it.

- **R811.1.d.2 and R811.1.d.3's "unless it explicitly restricts targeting in
  a way that makes this impossible" is approximated** (`narrowToHiddenBattlefield`
  in `hidden.ts`; numbered for the 2026-10-09 rules, which split the old
  R811.1.d.2). A hidden spell's targets are narrowed to the battlefield it was
  played from (R811.1.d.2), and those of a hidden permanent's play effect (a
  `unitPlayed`/`cardPlayed` trigger on itself) to the battlefield it was
  played to (R811.1.d.3), filter by filter (R811.1.d.4), to objects at that
  battlefield — a permanent standing there, or the battlefield itself. The
  exception is read off the board rather than the wording: a filter with no
  legal choice there keeps its full list. That covers every wording that
  rules the battlefield out (Evelynn's "at a different location", a player,
  a spell on the chain), but also lets a filter whose wording merely happens
  to find nothing there right now reach elsewhere. Which choices the exception
  freed is noted on the chain item (`hiddenFree`), so the check on resolution
  (R359.3.e.2.a) holds only the others there. A play effect whose source has
  left the board before its targets are chosen has no legal choice for a
  filter the exception does not free (R811.1.d.3.a).
- ~~**R811.1.d.3 is not enforced.**~~ Closed; it is R811.1.d.5 in the
  2026-10-09 rules: "If a hidden spell or a play effect of a hidden permanent
  causes you to play a unit, you must choose to play that unit at that
  battlefield." The spell's chain item has carried `hiddenAt` since the
  follow-up pass of 2026-10-05, so Sprite Call and Guards! played from facedown
  put their tokens there (`tests/token-placement.test.ts`); Here to Help offered
  every battlefield its player controls until 2026-11-06. *Temporal Breach*
  replays "to the same location", which its narrowing makes that battlefield,
  and R359.3.e.2.a now makes it mistarget if the unit has moved. The one
  hidden play effect in the pool that plays units (Keeper of Masks' Reflections
  "here") names the battlefield itself.

- **Designations used to wait for the showdown to close — closed.** R464.1/
  R464.2 open a staged combat *with* its Combat Showdown, and R464.2.c.3 hands
  out Attacker and Defender at the start of it; only the damage waits for the
  close (R465.2). The engine assigned them when the showdown closed, so for the
  whole showdown nothing was attacking: an [Action] that chooses "an attacking
  unit" (Existential Dread, Thwonk!) had no window to be cast in, "when I
  attack" resolved after the last chance to answer it, and Assault was absent
  from the Might on show. `openShowdown` now opens the combat, and the cleanup
  keeps the designations current during it (R323.2): a unit arriving gains
  one, a unit that leaves — Flashed home — loses it.
- **R359.3.e — spell targets are judged again on resolution, with one gap.**
  `stillLegalTargets` asks each target its filter again as the spell begins
  to resolve and drops the ones that fail (Gust's unit grown past 3 [M], a
  unit no longer attacking), which R359.3.e.5 leaves otherwise resolving. Not
  caught: R359.3.e.4's object that left for a hidden zone and came back (card
  ids persist across zones). ~~R811.1.d.2's "at that battlefield"~~ is caught
  since 2026-11-06 (R359.3.e.2.a, 2026-10-09; "Hidden in the 2026-10-09 rules"
  at the end of this file), and triggered abilities' targets laid out one per
  filter are re-judged too (`stillLegalAbilityTargets`).
- ~~**R419.4.a — "when you play a card" triggers as the card is played.**~~
  Closed (2026-10-31): see "Errata and FAQ audit" at the end of this file. Before: the rule has play triggers wait for "the resolution of
  the card", and R419.4.a.1 says a countered spell never triggers them. The
  engine collects them from `spellPlayed`, before anything can respond.
  Moving them to `spellResolved` was tried and backed out: a spell whose
  effect stops to ask (Lightning Rush, Stacked Deck) reports its resolution
  while the rest of it is still parked, and a trigger harvested then sits in
  front of the parked question. Observable only when a spell is countered
  (Heart of the Tempest is still empowered by a countered [Flow] spell;
  Ravenbloom Student still grows) and in the order the trigger and the spell
  resolve.

- **The Kennen list's approximations (deck 8, `decks/kennen.ts`).**
  - *Kennen, Storm of Shuriken* and *Shadows of the Past* choose their cards
    in a trash on resolution (R355.17's resolution-time choice) rather than
    as targets while being played: nothing in `TargetFilter` searches a
    trash. The difference is only a response window for the opponent to
    empty the trash first. *The Harrowing*, *Tail-Cloaked Matriarch* and
    *Last Rites* choose on resolution by the rules (R419.3).
  - *Ezreal, Prodigy* — "cost [1] **or** [A] less" is the player's choice
    (R355.1.a) since 2026-11-17: a play whose optional cost has both Energy
    and Power ([Accelerate]'s [1][C], Bellows Breath's [Repeat] [1][Mind]) is
    offered a second time with `discountPower`, which takes the [A]. Still
    approximate: the choice is made once for the play, so two optional costs
    on one play, or two copies of Ezreal, all take the same one. Irelia,
    Graceful and Risen Altar, whose wording is the same on other costs, still
    take the Energy whenever there is any.
  - *Tornado Warrior* — "empower **something** here" is offered the units and
    gear at that battlefield, either side's, itself included. The
    battlefield itself is a Game Object too; empowering it would do nothing
    for any card in the pool, so it is not offered.
  - ~~*Ravenbloom Prefect* does not see a Gold token.~~ It does now: a Gold
    gear token an opponent plays is a gear played (R185.2.a; "Tokens are
    played" at the end of this file).
  - *The Harrowing*, *Tail-Cloaked Matriarch*, *Last Rites* — a unit played
    out of the trash is never offered an optional additional cost
    ([Accelerate]) on the way in. None of the units the list can reach has
    one.
  - *The Harrowing* / *Last Rites* offer every eligible unit, affordable or
    not; choosing one whose cost cannot be paid does nothing (R444.2.a). The
    question is asked with R444.2.c's permission to add resources, which the
    simulator's agents use (`sim/moves.ts`); the UI does not yet offer rune
    taps while the question is open.
  - *Fizz, Trickster* — still the granted-permission reading written up
    under the Diana list (the spell is played later in the turn rather than
    as the trigger resolves), but the permission is now spent by the one
    spell it plays, and `legalActions` offers it (it only ever offered
    [Flow] spells from a trash before). The permission is also `immediate`
    now: it lapses as soon as its holder takes any other action with the
    chain empty, so it must be used next, the nearest the grant can come to
    "as the trigger resolves". It used to last the whole turn, and a player
    held the free Switcheroo through a later move into a combat.
  - *Minefield* — "put the top 2 cards of your Main Deck into your trash" is
    R440.1's definition of Burning word for word, so it is `burn(2)`,
    including R440.4's Burn Out on a short deck.
  - *Heart of the Tempest*'s [Action] ability goes on the chain as every
    activated ability that does not Add does (R377.3), and can be answered and
    countered there. Its timing is enforced as R806.1.c.2 says — its
    controller's turn, or a showdown on anyone's, and never with the chain up —
    but, as for [Action] spells, Focus (R347) is not asked for. In a showdown its
    chain passes Focus once it closes (R346, R347.1.b).
  - *Ride the Wind* used to move its unit to base only; it now chooses a
    destination with the unit (a battlefield, or its own base named by its
    controller), which is R446.1's "any space to any other".
  - *Heart of the Tempest* prints Yordle beside Kennen. R133.8.b makes only
    the tags that link a Legend to its champions and Signature cards
    Champion Tags, and R103.2.a.2 / R103.2.d.2 link by those, so the card
    carries `championTags: ["Kennen"]`: under the old reading any Yordle
    champion (Fizz, Teemo, Vex) could have been its Chosen Champion.
- ~~**A token returned to hand or banished became a card.**~~ Closed. R186.1
  has a token put into any non-board zone cease to exist; `returnToHand`
  (Gust, Rebuke, Star-Crossed, a "return a friendly unit" cost) and `banish`
  put its id in the hand or Banishment instead, and a bounced Recruit could
  then be played from hand. Found by the Kennen list's greedy soak.

- **The Calm collection's approximations (`decks/calm-*.ts`).**
  - *Two-domain Power.* The card data gives a card's Power as a count, not
    its pips. A two-domain card with one Power pip is costed as [A], as
    Guerilla Warfare's hybrid is; with two pips it is read as one of each of
    its domains (Last Breath: [3] + [Calm][Chaos]). Wrong only if a printing
    puts both pips in one domain.
  - *Caitlyn, Patrolling* — "I must be assigned combat damage last" is
    [Backline]'s rule (R810), so she has the keyword.
  - *Radiant Dawn* — "when you stun **one or more** enemy units" triggers once
    per stun. The same whenever one unit is stunned at a time, which is every
    stun in the pool so far; a single effect stunning several would trigger
    it once each.
  - *Solari Shrine* — "when **you** kill a stunned enemy unit" is read as any
    stunned enemy unit dying. Who killed a unit (combat damage, a spell) is
    not recorded on the death, and the Shrine's controller is nearly always
    the one doing it.
  - *Adaptatron* — "If you do, buff me" buffs only for a gear that was
    actually killed (`ifYouDo`, 2026-10-05; see the follow-up pass at the end).
  - *Lee Sin, Ascetic* — "I can have any number of buffs" overrides R426.1.b
    for him only: buffs past the first are `extraBuffs`, each worth what the
    first is, and spending a buff spends an extra one first.
  - *Stand United* — "Buffs give an additional +1 [M] to friendly units this
    turn" is a modifier on the player, so it also covers buffs given later
    that turn.
  - *Mageseeker Warden* — "spells and abilities can't ready enemy units **and
    gear**" restricts units only. No effect in the pool readies an enemy gear.

- **The Legend collection's approximations (`decks/legends.ts`).**
  - *Deck building.* The simulator offers a Legend only once a Champion with
    its tag is in the pool (R103.2.a.2). All 49 of the game's Legends are now
    buildable (it was 16 before the champions were authored).
  - *Virtuoso* — "if you spent [4] or more" is the Energy actually paid to
    play that spell (2026-10-09; it used to read the printed cost): R356's
    total, paid in R357.1, with [Repeat] and other additional costs counted
    (R356.2) and discounts taken off (R356.4). A [2] spell repeated for [2]
    counts; a printed [4] played from Hidden for nothing (R356.1.b) or
    discounted to [3] does not. The trigger reads `spentEnergy` on the
    `spellPlayed` event (`minEnergySpent`), as Forgotten Library and Jhin,
    Meticulous Killer do (Dancing Grenade's paid replay now notes what it
    paid too). "You may banish
    it" banishes the spell once it has resolved, in place of the trash (a
    countered spell is trashed as usual), and the four-spell payoff is
    checked then.
  - *Void Burrower* — "banish one, then play it" grants a permission to play
    that one card from Banishment, used through the ordinary play action
    (R419.3.b: every step of play as normal, costs included) and lapsing once
    its holder does anything else, like Fizz's grant. A card whose permission
    lapses stays in Banishment for good. R419.3 makes the play part of the
    resolution, so the rules never offer that other action at all: gate
    round 2 (2026-10-10) lost a Divining Shells this way, by playing the copy
    in hand before the banished one (`tests/gate-round2-bugs.test.ts`).
  - *The Boss* — "you may pay [A] and exhaust me … instead" is applied
    whenever it is affordable, without asking. Replacements are not offered
    as choices (R372 orders them, it does not make them optional). Its heal
    is the 2025-10-21 errata's.
  - *Becoming Mighty* (Grand Duelist) — R709 is found by looking at the
    derived number, whatever moved it (`src/mighty.ts`, 2026-10-09; see
    "Becoming Mighty is observed, not reported" near the end of this file).
    A unit whose printed Might is 5 or more does not become Mighty by
    arriving (R711).
  - *Blade Dancer* — "When you choose a friendly unit" watches the targets a
    spell or activated ability is played with. A triggered ability's choices
    are not watched.
  - *Prodigal Explorer* — "chosen enemy units and/or gear twice this turn"
    counts plays (a spell, or a unit's activated ability) with at least one
    enemy unit or gear among their targets, not targets.
  - *Battle Mistress* — "When one or more enemy units die, ready me" triggers
    per death. Readying a ready Legend does nothing, so the result is the same.
  - *Piltover Enforcer* — excess damage is what each side assigned to a unit
    past its lethal amount (R142.4.b), measured before damage lands.
  - *Emperor of the Sands* — "your Sand Soldiers" is matched by the token's
    name. R187.3 gives the token the Shurima tag, which Azir's other units
    share.
  - *Green Father / Brush* (R187.8, R438) — the battlefield keeps its id and
    only the card behind it changes, so units and hidden cards there stay put
    (R438.1.a). A Brush is never replaced by another Brush.
  - *Chem-Baroness* — "you or an ally" is just you in a Duel.

- **The Calm collection, Unleashed and Origins starter cards (`decks/calm-unl.ts`, `decks/calm-ogn.ts`).**
  - ~~*Lillia, Protector of Dreams* watches token creation.~~ "When you play
    a token unit" now watches the token being played, like every other
    "when you play a unit" ("Tokens are played" at the end of this file).
  - *Nami, Headstrong* — "the next time you play a unit this turn, ready it
    and [Buff] it" is applied as the unit enters, not as a triggered ability
    on the chain. Nothing can respond between the two, which a trigger would
    have allowed.
  - *Iascylla* — "move an enemy unit to **this** battlefield" is read as
    wherever she stands when the delayed effect fires. If she has left every
    battlefield by then, it does nothing.
  - *Forgotten Signpost* — "Exhaust a unit you control" is a cost, but the
    unit is chosen as a target (it must be ready) and exhausted as the ability
    resolves, so the location it names can be read off it.
  - *Highlander* — written to the 2025-10-21 errata: heal, exhaust, recall.
  - *Tricksy Tentacles* — "with the same controller" is settled by the first
    unit chosen; any chosen unit on another side is left where it is.
  - *Skyward Strike* and *Ivern, Nurturer* — a choice the text makes later
    ("[Stun] an enemy unit", "[Buff] a friendly unit") is taken with the rest
    as the spell or trigger is played (R355.5), and is optional where the
    effect may not happen.
  - *Master Yi, Unstoppable* — each [Level] discount replaces the one before
    ("instead"), so they are written as XP bands rather than stacking.

- **The Calm collection, Spiritforged (`decks/calm-sfd.ts`).**
  - *Bonus Damage* (R712–715, Rabadon's Deathcrown) is added to the deal
    actions written as "Deal N" (`dealDamage`). Two units dealing damage to
    each other (`mutualDamage`) is not given it.
  - *Svellsongur* — the unit's own printed text is appended a second time,
    so its triggers fire twice and its passives about itself apply twice. Text
    the unit has only been *granted* is not copied.
  - *Jax, Unmatched* — erratad to "Your Equipment everywhere": granted on the
    board and in hand (not the trash, where it does nothing). An Equipment
    played from hand keeps the keyword for the turn, so its attach-on-play
    (R819.1.b) is there when the play triggers.
  - *Tianna Crownguard* — erratad to "can't **gain** points": scoring and
    every effect that gives a point are both blocked.
  - *Aphelios, Exalted* — once all three arms have been chosen in a turn, a
    fourth attach offers them all again rather than none.
  - *Royal Entourage* — "ready or exhaust a legend" is four modes: yours or
    theirs, ready or exhaust.
  - *Arise!* — "ready two of them" readies the first two made.
  - *Azir, Ascendant* — the Equipment to take is chosen as the ability
    resolves, from what is attached to the unit then.
  - *Brutalizer* — "attached to me this turn" is a flag on the Equipment,
    set by every attach ([Weaponmaster]'s included, since 2026-10-09) and
    cleared in the Expiration Step. Checked against a match where an Azir
    deck regained the +2 turn after turn: that is the card. Its unit dying
    detaches it (R719.5) and it is recalled to base (R457.1), where it can be
    Equipped again; while attached its [Equip] is Inactive (R718.2).

- **The Calm collection, Vengeance (`decks/calm-ven.ts`).**
  - *Siphoning Strike* — "When it dies this turn, channel 1 rune exhausted"
    is a triggered ability granted to the unit for the turn, with the channel
    fixed on the caster. The trigger is controlled by the unit's controller,
    which only matters to who orders it on the chain.
  - *Esteemed Hierophant* — "prevent all damage that enemy spells and
    abilities would deal to me" is written as a restriction on being dealt
    that damage (R437.2.a makes the two come to the same thing). A
    replacement that counts prevented damage would not see it.
  - *Irelia, Fervent* — "When you … ready me" also fires on your Awaken
    readying her (R315.1: the turn player readies everything they control).
  - *Resonating Strike* — [Reaction]; the errata corrected the reminder text
    the card data still prints.
  - *Sanction* — "Disempower a unit that's [Empowered]" is checked as it
    resolves; an unempowered target does nothing.
  - *Ol' Poro* — "your first, second, or third turns" counts your own turns
    from the turn order, so on the opponent's turns it can be played (as a
    [Reaction] card could be) whenever it otherwise could.

- **Champions for every Legend (`decks/champions.ts`).** One champion per
  Legend that had none in the pool, so all 49 can head a legal deck. The
  simplest printing of each was chosen; the others are not in yet.
  - *Rek'Sai, Swarm Queen* (erratad: "banish one, then play it. If it is a
    unit, you may play it here") — a unit is banished and played as the
    trigger resolves, paying its cost, to her battlefield or anywhere a unit
    may go (asked when there is more than one); anything else is banished with
    a one-card permission to play it at any timing (she attacks mid-showdown),
    used with the next action. A played spell then goes to the trash as usual.
    Not played (unpaid, or the permission lapsed), the card stays banished.
    (2026-10-15: a unit used to be played straight out of the Main Deck, and
    recycled when unpaid.)
  - *Sivir, Ambitious* — "after an attack" is read off the excess-damage
    record, which only a combat writes.
  - *Mel, Newly Awakened* — the additional -1 [M] applies to every negative
    Might change her controller's effects make to a chosen unit.
  - *Jayce, Hammer in Hand* — "When I become ready" includes his Awaken.
- ~~**A choice of more than one card could not be answered.**~~ Closed.
  `legalActions` offered single cards for `chooseFromRevealed`, so "discard
  2" from a larger hand had no legal answer and the game stalled. It now
  offers every set of the right size. Found by Jinx, Demolitionist's test.
- **Errata applied to the original decks (2025-10-21 and later).** Teemo,
  Strategist no longer triggers when played from [Hidden]; Tideturner's unit
  must be at another location; Astral Heron's discount lasts only the turn
  (unspent discounts now clear when a turn begins). Dragon's Rage chooses its
  second unit after the move. Rengar, Fizz, Zhonya's Hourglass, Falling Star,
  Salvage, Edge of Night, The Syren and Targon's Peak already played as
  erratad; only their text changed.
- ~~**A resumed effect's damage could sit lethal.**~~ Closed. When a resolving
  effect paused for a choice, the cleanup its action queued ran first, so
  damage dealt after the answer (Dragon's Rage's trade) was not checked
  until some later action. A finished `resumeEffect` now queues its own
  cleanup (R428).
- ~~**Focus never passed after a chain in a showdown, and plays did not
  reset the passes.**~~ Closed. R346: when a chain a play opened finishes
  during a showdown, Focus passes to the next player; R347.2.a needs every
  player to pass *in sequence*, which a play interrupts. Before, one player's
  earlier pass still counted after spells were played, so a single pass by
  the other closed the showdown and the first player never got their empty-
  chain window. Found in a Yi mirror game (the bot held Punch First and never
  got to cast it). Triggers and Add abilities do not pass Focus (R346.1).
- **Fixed after the proper-deck mirror matches (2026-10-03).**
  - ~~*Existential Dread's [Repeat] asked the first unit whether it was
    stunned.*~~ A condition naming its target only by default now follows the
    repeat's own target (R820.2.a), so two attackers are both stunned.
  - ~~*Fizz's permission lapsed when a rune was used to pay for it.*~~ Adding
    resources is part of the play, so it no longer counts as "another action";
    spells with a Power cost are playable through Fizz again.
  - ~~*The Harrowing asked where Baron Nashor goes.*~~ His entry replacement
    decides that. The simulator also stopped recycling runes a payment did not
    need (it tried them in board order).
  - ~~*A "when you choose" trigger ignored triggered abilities' choices.*~~
    Irelia, Fervent and Blade Dancer now see a trigger choosing the unit too.
  - ~~*Zhonya's Hourglass picked which of two dying units it saved.*~~ When
    one replacement could save either of two simultaneous deaths, the
    controller is asked, with "none" for the unit it should not save (R372).
  - ~~*The burn-out and ability score lines showed the points gained as the
    total.*~~ `pointGained` always carries the new total now.
  - The simulator offers every group of two or more units moving together
    (up to four; more than that, pairs and "all but one"), not only all.
- **The Standard ban list (2026-10-03; updated 2026-11-15).** `validateDeck` reports
  `bannedCard` for any card, battlefield included, named in `BANNED_CARDS`
  (`src/deck.ts`): the 31 Mar, 24 Jul and 18 Sep 2026 lists, and Radiance's
  update effective 23 Nov 2026 (Riot, "Radiance Ban List Updates (Effective
  November 23, 2026)", playriftbound.com, announced 2026-11-13: Riven, Broken
  Blade; Zhonya's Hourglass; Stellacorn Herder; Nocturne, Horrifying; Rhasa
  the Sunderer; Brynhir Thundersong; Dazzling Aurora; Baited Hook; Emperor's
  Dais; Star Spring). **Deviation in time:** that update is in force here from
  2026-11-15, eight days before Riot's date, so the simulator trains and plays
  on the format about to be in force; there is no dated ban list, and a game
  "before 2026-11-23" cannot be asked for. Master Yi, Wuju Bladesman is banned
  in 2v2 only and is not listed. `GameSetup.allowBanned` turns the check off,
  and only replays of games recorded before a ban set it. The stock lists
  dropped their banned cards: Vex's three Stacked Deck became a third Gust,
  Rebuke and Switcheroo; Diana's and Teemo's Stacked Deck became Dredge Up;
  Teemo's Fight or Flight became a third Switcheroo and Gust. For the November
  update, by `python/rift/bans.py`'s repair rule (the deck's own sideboard
  first, then the Legend's most-played legal card in the tournament lists; a
  battlefield, the Legend's most-played legal one): Akali's three Zhonya's
  Hourglass and three Stellacorn Herder became three Blitzcrank, Impassive, two
  Kai'Sa, Survivor and a third Falling Star, her Star Spring Sigil of the
  Storm; Master Yi's two Zhonya's Hourglass became a Disarming Rake and a
  second Sabotage (from `decks/proper/yi-bo3.json`, the same list with its
  sideboard), his Emperor's Dais and Star Spring Seat of Power and Abandoned
  Hall; Kennen's three Rhasa the Sunderer became a second and third Gust and a
  third Star-Crossed; Rengar's Emperor's Dais and Star Spring became Sandswept
  Tomb and Abandoned Hall; Diana's Star Spring became Targon's Peak; Irelia's
  (`decks/proper/irelia.json`) three Stellacorn Herder and two Zhonya's
  Hourglass became an Adaptatron, a Ravenbloom Prefect, a Switcheroo, a second
  Not So Fast and a second Vex, Apathetic, all from its sideboard. Six
  `decks/evolved` lists and the three `decks/exam` decks were repaired by the
  same rule (`plan/STATUS.md`). The deck search never offers a banned card.
- **Chaos, Origins (`src/decks/chaos-ogn.ts`).**
  - ~~*Super Mega Death Rocket!* — a triggered ability cannot carry a chosen
    cost, so "discard 1 to return this" discards as part of the effect, and
    is only offered with a card in hand.~~ Closed (2026-10-06): "discard 1"
    is paid as a real cost, the controller choosing the card.
  - *Kayn, Unleashed / Yasuo, Windrider* count moves per unit per turn as
    the events are scanned, so a move inside a resolving effect counts too.
    "I don't take damage" is damage that cannot be dealt (R437.2.a).
  - *Stealthy Pursuer* — "moved with it" is read as following it to where it
    went, just after it.
  - *Twisted Fate, Gambler* — the enemy unit is chosen as the trigger goes
    on the chain, before the rune is revealed, and is used only for Fury and
    Order. "Recycle it" puts the rune on the bottom of the rune deck.
  - *Bullet Time* — the amount is chosen on resolution and paid from Power
    already in the pool, then by recycling runes, exhausted ones first.
  - ~~*Pack of Wonders* does not offer facedown cards~~ Closed (2026-10-31). (erratad wording
    "facedown card", was "[Hidden] card"): a facedown card is not a permanent
    and nothing in targeting can name one.
  - ~~*Treasure Trove* — "leaves the board" is read as dying.~~ Closed (2026-11-17): it
    watches `leftBoard`, as Runeblade Anvil, so Pack of Wonders returning it to hand
    draws and channels (the Ezreal list of Runes & Rift Open 26 runs both).
  - *Nocturne, Horrifying* watches from the Main Deck for being looked at or
    revealed from the top by his controller. Erratad (2026-10-15): he is
    banished, then may be played for [A] through a one-card permission; see
    the older-set errata entry at the end.
  - *Mindsplitter* — with more than one opponent, the first in turn order.
  - *Mindsplitter*, *Insightful Investigator*, *Bone Skewer* — with more than
    one opponent, the first in turn order.
- **Chaos, Unleashed (`src/decks/chaos-unl.ts`).**
  - *Conscription* — any enemy unit at a battlefield may be named; without
    the 5 XP, one over 3 Might is left alone on resolution.
  - *Crescent Guardian* — its additional cost is offered only once you have
    played a spell this turn (`AdditionalCostAbility.when`).
  - *Death from Below* — "for [A]" is the Energy waived, leaving its [A]; the
    Might is read before the kill. The replay needs a fresh target.
  - *Scryer's Bloom* — "Kill this" is paid as the effect's first step.
  - *The List* — the tag is named as it enters, from the tags of cards in the
    game, rather than as it is played.
  - *Cursed Sarcophagus* — remembers what it banished on the permanent; the
    exhaust grants a play from banishment that pays the unit's cost.
  - *Walking Roost* — the Bird is made by the opponent (`asOpponent`).
  - Move events note who moved the unit (`by`), for Blast Cone.
- **Chaos, Spiritforged (`src/decks/chaos-sfd.ts`).**
  - *Irelia, Graceful* — "[1] or [A] less" takes [1] off the Energy whenever
    the spell has any, and one Power otherwise (`CostAuraAbility.either`), as
    Ezreal, Prodigy's same wording is read. The player is not asked which.
  - *Overzealous Fan* — "kill me" is paid as the effect's first step.
  - *Ancient Warmonger* — its [Assault] count is added as Might while it
    attacks, which is what each [Assault] instance does (R813).
  - *Sivir, Mercenary* — Power paid toward any cost is counted per player per
    turn (`powerSpentThisTurn`), from `costPaid` events.
  - *Draven, Audacious* — "dies in combat" is a unit dying while it carries an
    Attacker or Defender designation.
  - *Spinning Axe* — [Temporary] on a gear uses the engine's existing
    [Temporary] (it does not check whether the gear is attached).
- **Chaos, Vendetta (`src/decks/chaos-ven.ts`).**
  - *Rebuttal* — "you may pay [A]" is offered as the spell is played, as an
    optional additional cost, rather than on resolution.
  - *Kharox* — the unit from their trash is played to your base, under your
    control.
  - *Forgotten Relic* — the friendly unit is chosen as the trigger goes on
    the chain, before the burned card is known.
  - *Illaoi* — "when I score" is a conquer or a hold where she stands.
- ~~**Unmarked activated abilities were usable in showdowns.**~~ Closed
  (2026-10-03). R308.1.a: only [Action] and [Reaction] cards and abilities
  may be played or activated in a Showdown State. The engine checked R381's
  turn and Open State only, so Equip and Unforgiven's move were allowed
  mid-showdown. Found in LLM vs LLM games (Boots of Swiftness equipped during
  a fight).
- ~~**Unforgiven offered battlefield-to-battlefield moves.**~~ Closed. Its
  destination is now restricted by the unit's location (`toOrFromBaseOf`):
  a unit at a battlefield may only go to its base, one at base only to a
  battlefield. Before, the other choice was offered and did nothing.
- ~~**Abilities did not recheck their targets on resolution.**~~ Closed
  (2026-10-03). R359.3.e's recheck ran for spells only, so a triggered or
  activated ability acted on a target that no longer met its filter
  (Windsinger returned a unit pumped past 3 Might in response). Abilities are
  now rechecked the same way. Not rechecked: an ability whose first target is
  the triggering event's subject, one with modes, and one whose source has
  left the board (a Deathknell keeps its choices).
- ~~**Triggered abilities didn't pay [Deflect].**~~ Closed (2026-10-04).
  R809.1.c taxes "spells and abilities an opponent controls". A trigger is
  finalized by the engine, so its tax is paid there (`payTriggerDeflect`):
  Power in the pool first, then by recycling the controller's runes,
  exhausted ones first (R357.1.a lets resources be added while paying). The
  player does not pick which runes. A target whose tax can't be paid is
  dropped (`NO_TARGET`) and the rest of the ability goes on, since it is a
  Mandatory Additional Cost the ability could not have paid. Found in LLM vs
  LLM games: Yasuo, Remorseful's trigger chose a Deflecting Irelia for free.
- ~~**Zhonya's Hourglass was offered twice for two simultaneous deaths.**~~
  Closed. Once a one-use replacement is given to one death in a batch, it is
  no longer offered for the others; before, the second answer could
  override the first.
- ~~**A triggered ability's resource cost could only come from the pool.**~~
  Closed (2026-10-04). Its cost comes due as the engine finalizes it, with no
  step for the player to tap runes (R357.1.a). When two triggers waited on
  answers at once, a "yes" to the first (Blade Dancer's [A]) was funded by
  nobody and the trigger was declined. Now, when the pool can't cover it, the
  runes pay directly (`payFromRunes`): ready runes exhausted for the Energy,
  then runes recycled for the Power, exhausted ones first. The player does
  not pick which runes.
- **Bandle Tree's extra hide is not built** (2026-10-04). "You may hide an
  additional card here" needs more than one face-down card per battlefield;
  `state.facedown` holds one per battlefield id, and several places read it
  that way. Added as a battlefield with no ability, alongside Startipped
  Peak, Hall of Legends, Amateur Recital and Forbidding Waste
  (`src/decks/battlefields-extra.ts`), for published Yasuo lists.
- **Endless Riches' banish-instead is silent, and covers the main routes
  only** (fury-ven, 2026-10-04). "If a card would go to your trash from
  anywhere other than your Main Deck, banish it instead" is a replacement
  (R367) applied by `intoTrash` (`src/trash.ts`) where a discard, a death
  (`killUnits`), a spell leaving the chain and a facedown card's removal put
  a card into a trash. The card lands in Banishment without a `banished`
  event, so "when you banish a card" (Master of Shadows) does not see it.
  Virtuoso's four spells, put in their trash from Banishment, are routed
  through it too and stay banished (review, 2026-10-05). Its "You may play cards from your trash" pays costs as normal
  and is read off the board while it is in play; its "Skip your Draw Phase"
  replaces the whole phase (R443.1.a), so nothing watching the Draw Phase
  begin fires.
- **mind-ven: costs inside a trigger's "you may … to …" are chosen as targets** (2026-10-04).
  Half closed (2026-10-06): Bottled Constellation's three are now a real
  cost, chosen by `chooseCost` and killed as the trigger finalizes; R357.2.a
  makes a replaced death a cost still paid, so the "all or nothing" reading
  below no longer applies to it. Jayce, Man of Progress keeps his gear as a
  target, and that is the rules' reading rather than a workaround: "you may
  kill a friendly gear. If you do, …" is not R355.10.c.1's "[do X] to [do
  Y]", so the gear is chosen at finalization (R355.5, R355.12) and killed on
  resolution. Before:
  R383.3.b makes "you may kill 3 other friendly units and/or gear to score 1
  point" (Bottled Constellation) and "you may kill a friendly gear. If you
  do, …" (Jayce, Man of Progress) a base cost, paid as the trigger finalizes.
  A triggered ability has no action to carry a choosing cost (see
  `payTriggerCosts`), so the units and gear are chosen as its targets at
  finalization (three distinct ones for the Constellation, `distinct`) and
  killed as it resolves, before the point or the permission. Since
  2026-10-05 the reward is gated (`ifYouDo`): if one of them is no longer a
  legal choice, or its death is replaced, the price is unpaid and nothing
  follows (see the follow-up pass at the end).
- **mind-ven: "ready something" reaches runes and Legends too** (2026-10-04, fixed in review 2026-10-05).
  Jayce, Brilliant Inventor's "something besides me that's exhausted" is a
  unit, a gear, a rune or a Legend, either player's (TargetFilter `orRune`,
  `orLegend`; the `ready` op readies each where its status is kept). One
  exhausted rune is offered per player and Domain, since a player's exhausted
  runes of one Domain are interchangeable. Miss Fortune, Captain uses the same
  filter since 2026-10-05.
- **mind-ven: Otterpus reads printed text on the board** (2026-10-04). R470's
  point becoming a draw is a replacement `score` sweeps off the board's
  printed passives, as Sandstone Chimera's Channel Phase limit is, so a copy
  or a granted copy of the text is not seen. The battlefield is still scored
  (its triggers fire), only the point is replaced.
- **Shady Spectacles chooses its copy as Equip is activated, and a copy
  carries no printed keywords** (order-ven, 2026-10-04). "As this is attached
  to a unit, choose another friendly unit" is a choice made as it attaches
  (R477.1.b's copy, lasting while attached). The engine asks it beside the
  Equip ability's own target (R818.1.b), so it is a chosen target of that
  ability rather than a choice on attaching (so a unit that "can't be
  chosen" can't be copied), and attaching by any other route (Weaponmaster, Quick-Draw,
  Grandmaster at Arms) makes no choice and so no copy. The copy itself uses
  the existing `copyOf` layer, which copies name, type, cost, domain, tags,
  rules text and printed Might but not printed keywords ([Tank], [Shield]);
  that gap is the copy layer's, shared with every Reflection.
- **Fallen Feline names from the spells in the game** (order-ven,
  2026-10-04). "Name a spell" offers every spell name any card in this game
  carries, as The List does for tags: a name no card has could never be
  played, so naming it would restrict nothing.
- **Kayle, Justified counts Empowers** (order-ven, 2026-10-04). "I can be
  [Empowered] up to three times" overrides R441.1.a's binary status for her
  alone: `empowerCount` on the permanent, her [Empower] playable while it is
  below three (in place of R827.1.c.1's "only if not Empowered"), and R442's
  Disempower clears the whole count.
- **Hungry Wolf's "if you've chosen an enemy unit this turn"** (order-ven,
  2026-10-04) counts R355.5 choices made as a spell is played, an ability is
  activated, or a triggered ability finalizes its targets. A choice made on
  resolution (a "choose" inside an effect, R355.17) is not counted.
- **Zilean, Time Mage asks once per token effect** (mind-unl, 2026-10-04,
  revised 2026-10-05). "You may play that token and an additional copy of it
  instead" is a R369 replacement on token creation, and `createToken` stops to
  ask its controller (R371.2.b: declining leaves the once-each-turn allowance
  for a later token). Two small departures remain. An effect that plays
  several tokens at once ("play two Sprites") is one question and one extra
  copy, where R373 would treat each token as its own event; the result is the
  same, since one allowance covers one token. And a player with two Zileans at
  battlefields answers for both together, rather than once for each. Token
  creation still stands in for "play" (R185.2.a, as above).
- **Jhin, Meticulous Killer reads "spent [4] or more to play a spell"** as
  Energy paid toward one spell's cost this turn (mind-unl, 2026-10-04): the
  highest Energy any single `costPaid` for a spell carried. Power paid is not
  counted, and two cheaper spells do not add up.
- **Elder Dragon chooses on resolution** (body-unl, 2026-10-04). "Choose up
  to one enemy unit at each location. Deal 1 to them." The number of choices
  depends on how many locations hold enemy units, so the play effect asks one
  location at a time as it resolves (R355.17's form) rather than at R355.5's
  finalization; [Deflect] therefore taxes nothing here. The units are then
  dealt their damage together.
- **Elder Dragon's Lethal Damage** (body-unl, 2026-10-04). R142.4.c is read
  through `damagedBy`, the players whose damage is marked on a unit: a spell
  or ability's is its controller's, Rampage-style mutual damage is the other
  unit's controller's, and combat damage is the opposing side's. For combat
  damage *assignment* (R465.2.c.3's "exactly lethal"), any opponent of the
  unit controlling an Elder Dragon makes one point lethal, since R462 makes
  that opponent the assigner in every combat it is in.
- **Disposal Order picks on resolution** (body-unl, 2026-10-04). "Choose up
  to 3 cards from opponents' trashes" is asked one card at a time as the mode
  resolves; R355.6 gives no way to choose cards in a trash at finalization.
- **Repulse names the spell it counters** (body-unl, 2026-10-04). "Counter an
  enemy spell or ability that chooses it and no other friendly unit" is a
  second choice made with the unit, narrowed by `choosesOnlyFriendlyAt`, as
  Not So Fast names its spell. A trigger is named by its source.
- **Gemhand Hunter has no [Ambush]** (body-unl, 2026-10-04). Its card data
  ends with a stray "ambush" after the reminder text, which no other card
  shows; it is read as a data artifact and not given the keyword.
- ~~**Wildclaw Shaman's buff is chosen as a target**~~ (body-ogn, 2026-10-04).
  Closed (2026-10-06): the buff is a real cost, spent as the trigger
  finalizes; R355.10.c.1's own example says the buff is not targeted. Before:
  "You may spend a buff to buff me and ready me" is R383.3.b's base cost of
  the triggered ability, but a trigger is finalized by the engine and has no
  action to carry a cost choice in. The buffed friendly unit is chosen as the
  trigger's target instead and its buff spent as it resolves, so the spend
  happens on resolution rather than at finalization. If that buff is gone by
  then, the cost is unpaid and she is neither buffed nor readied (Condition
  `targetBuffed`); she does not get to pick a different buff.
- **Gentlemen's Duel chooses both units as it is played** (body-ogn,
  2026-10-04). "Give a friendly unit +3 [M] this turn. Then choose an enemy
  unit" makes both choices at R355.5's finalization, as Challenge does, rather
  than choosing the enemy unit after the +3 has applied.
- **Dazzling Aurora's play spends no "next card" discount** (body-ogn,
  2026-10-04). The unit is played ignoring its cost (R356.1.b.1), so a waiting
  "your next card costs less" (Astral Heron) is left for the next card rather
  than consumed by a play that paid nothing.
- **Mageseeker Investigator taxes only group Standard Moves** (order-unl,
  2026-10-04). "Opponents must pay [A] for each unit beyond the first to move
  multiple units to my battlefield at the same time" is charged on R144.3's
  group Standard Move, paid from the mover's pool or the move is refused. An
  effect that moves several of an opponent's own units at once (R420) is not
  taxed; nothing in the pool currently lets a player move several of their
  units to an enemy battlefield by effect.
- **Ivern, Friend to All names his tag as his play trigger resolves**
  (order-unl, 2026-10-04). "As you play me, choose Bird, Cat, Dog, or Poro. I
  gain that tag" is R369.1's "as" wording; it is built as The List's tag is,
  a choice made by a play trigger, so he carries no chosen tag until it
  resolves. The tag is a permanent `addTag` modifier on him.
- **Undying Loyalty chooses its unit as it is played** (order-unl,
  2026-10-04). The card prices itself by the unit ("costs [2] less if you
  choose a Bird, Cat, Dog, or Poro"), so the unit is a `trashUnit` target
  chosen at R355.5 rather than on resolution. The spell therefore can't be
  played with no eligible unit in the trash, where R419.3.c would let it
  resolve and do nothing.
- **Ashe, Focused's return does not use the chain** (order-unl, 2026-10-04).
  "When they hold, return it to their hand" is a delayed triggered ability
  (R317.1.a's shape, `whenPlayerHolds`); it runs straight after that player's
  holds in their Scoring Step (R315.2.b) rather than being put on the chain,
  so nothing can respond to it. It watches holds only: a hold that scores no
  point because of a restriction (Tianna) emits no hold and returns nothing.
- **The Ruination orders contended deaths itself** (order-unl, 2026-10-04).
  Every unit dies at once (R412). If one unit's death has two replacements
  to order (R372), the first one offered is used instead of asking its
  controller.
- **Dancing Grenade's replay happens inside its own resolution** (fury-unl,
  2026-10-04). "Its controller may play this spell again for [A]" is a play
  made as the spell resolves (R419.3), offered to the damaged unit's
  controller, who names the new unit and pays [A]; the replay deals its
  damage at once rather than going on the chain as a new item, so nobody gets
  a priority window between throws. A chain item has no owner separate from
  its controller (R359.3.d is read as the controller's trash), so the card
  stays the first caster's throughout and lands in their trash. The replay
  pays [Deflect] (R809.1.c) for the unit it names, on top of the [A], and is
  not offered to a player who can't play the spell; it is offered no other
  additional cost and no cost reduction. Each replay still counts
  as playing a spell (`spellPlayed`, R812.1.c's played list). The bonus is
  kept per card for the turn: 2 plus the number of times it has dealt damage
  this turn, on replays only.
- **Blighted Battleaxe reads "conquered" off the scan** (fury-unl, 2026-10-04).
  A unit conquered this turn if it stood at the battlefield, under the
  scoring player's control, when R471's conquer event was scanned for
  triggers (R471.2.a). A unit that conquered and then moved away still counts.
- **Red Brambleback echoes every conquest-incited trigger** (fury-unl,
  2026-10-04). "Your conquer effects for conquering here" is read as each of
  your triggered abilities whose inciting event is your conquest of that
  battlefield, including "when I conquer or hold" ones, once per Brambleback
  standing there as the trigger is collected (R383.3).
- **Hextech Anomaly chooses its amount as it resolves, and can't fund a
  payment already asked for** (mind-sfd, 2026-10-04). "Pay any amount of [A]
  to [Add] that much Energy" asks the amount after the exhaust, then pays it
  the way Bullet Time does (Power in the pool, then runes recycled, R416). It
  is a [Reaction] ability that adds resources (R429), but because answering it
  is itself a decision it is not offered while another decision is pending
  (R357.1.a / R444.2.c's mid-payment funding), and it does not use the
  resource-ability shortcut in `addsResources`.
- **Bard, Mercurial reads "open battlefield" as uncontrolled, and moves his
  units one at a time** (mind-sfd, 2026-10-04). The rules never define
  "open"; it is read the way Sneaky Deckhand's play permission is (play.ts):
  a battlefield nobody controls. The battlefield is the trigger's choice
  (R355.5), the units (any number, R355.8) are chosen as it resolves, and each
  moves by R420 in turn rather than as one simultaneous group move.
- **The Zero Drive plays its banished units to your base** (mind-sfd,
  2026-10-04). "Play all units banished with this, ignoring their costs" is a
  play as the ability resolves (R419.3); with several units and no location
  named, each goes to its controller's base rather than asking for a
  location per unit (R355.2). Its granted "[Deathknell] Banish me" finds the
  Zero Drive through the gear's `detachedFrom`, noted as R719.5 detaches it
  from the dying unit.
- **Card Sharp asks you first, then each opponent** (mind-sfd, 2026-10-04).
  "You and each opponent may play a Gold" is asked in turn order starting
  with you (R303.2.a); each opponent who takes one hands you yours as they do,
  which totals the same as counting them at the end.
- **Rek'Sai, Breacher's granted [Accelerate]: two effect plays it does not
  reach** (fury-sfd, 2026-10-04; narrowed 2026-10-05). A unit an effect plays
  as it resolves is now offered its optional additional cost (R419.3.b,
  R355.1.a, R356.1.b.3: `askPlayExtra` in `abilities.ts`), and a unit token
  is offered the granted [Accelerate] as it is played (R185.2.a). What is
  left: the grant is read off the zone the card sits in, so (1) a unit played
  out of an *opponent's* trash (Viktor-style `playFromOpponentTrash`) reads
  the opponent's Rek'Sai, not yours, and (2) a unit banished and replayed
  (`banishThenPlay`) is asked while still on the board, where the off-hand
  grant does not apply; its printed [Accelerate] is offered. Also still
  true of every effect play: only an optional cost paid in resources is
  offered, not one that names something to discard, kill or exhaust, and a
  *spell* an effect plays (Promising Future) is not offered [Repeat].
- **Rumble, Hotheaded chooses the unit to recycle as his trigger finalizes**
  (fury-sfd, 2026-10-04). "You may recycle another friendly unit to play a
  Mech from your trash" is a cost after "you may" (R383.3.b); the unit is
  named as the trigger goes on the chain and recycled as it resolves (R416),
  its Might read just before it leaves. If it has left the board by then,
  nothing happens. The Mech is chosen from the trash on resolution (R355.17)
  and played by R419.3 for that much less Energy (R356.4, never below 0).
  Still so after triggers learned to ask for a choosing cost (2026-10-06):
  the recycle is a cost by R355.10.c.1, but the effect needs the recycled
  unit's Might as it left the board, and a paid cost hands its effect only
  the ids it named (`paidWith`), not last known information. A `chosen`
  "recycle" also only reaches the trash, not a permanent. So the unit is
  still named as a target and recycled on resolution; the differences from
  the rules are that it can be responded to before the unit leaves, and that
  [Deflect] or "can't be chosen" would apply to it (neither arises for a
  friendly unit).
- **Void Hatchling looks before its controller's own Main Deck reveals**
  (fury-sfd, 2026-10-04). The replacement (R369) is applied to the effects
  that reveal from a Main Deck — `reveal`, `revealTopDrawIf`,
  `revealBanishPlay` (not its "look at" form), `revealPlayUnitHere`,
  `revealUntilUnitPlay`, and `branchOnCardType`'s reveal — once per reveal
  instruction. A reveal from a rune deck (Twisted Fate, Gambler) or from every
  opponent's deck at once is not looked at first. After a pause partway
  through one resolution, a later reveal in the same resolution is not
  looked at again.
- **Bushwhack's Gold follows token-entry rules** (fury-sfd, 2026-10-04). "Play
  a Gold gear token exhausted" makes the default token (R185.2.d), so a card
  that makes your tokens enter ready (Renata Glasc) readies it too.
- **King's Edict kills each chosen unit as it is chosen** (order-ogn,
  2026-10-05). "Starting with the next player, each other player chooses a
  unit you don't control that hasn't been chosen for this spell. Kill those
  units." is run through `forEachPlayer` in turn order (R303.2.a), each
  opponent's pick dying before the next opponent is asked, where the card
  kills them all at once after the last choice. A unit already picked is gone
  from the board, so "hasn't been chosen" holds, and with one opponent the
  two readings are the same; with several, the deaths arrive as separate
  events rather than one simultaneous batch.
- **Divine Judgment is settled one player at a time** (order-ogn,
  2026-10-05). "Each player chooses 2 units, 2 gear, 2 runes, and 2 cards in
  their hands. Recycle the rest." asks each player in turn order (R303.2.a)
  and recycles that player's rest (R416) before the next player chooses, so a
  later player has seen what the earlier one kept. The card has every player
  choose first and recycles everything together. A player with two or fewer
  of a kind keeps all of them without being asked. Recycled tokens cease to
  exist (R186.1); recycled runes go to the bottom of the rune deck (R416.1.b).
- **Baited Hook's banished unit waits on the ordinary play action**
  (order-ogn, 2026-10-05). "You may banish a unit from among them ... and
  play it, ignoring its cost" banishes the chosen card and hands its
  controller the same immediate `playFromBanishment` permission Void Burrower
  uses (R419.3.b), with the base cost ignored (R356.1.b.1). A player who
  banishes it and then does something else leaves it banished. "Might up to 1
  more than the killed unit" compares the top cards' printed Might (R711)
  with the killed unit's Might as it stood just before it died (R323.4).
- **Becoming Mighty is observed, not reported** (2026-10-09; replaces the
  body-ven entry that had Renekton, Brute's threshold "watched only where
  Might changes directly"). R709: a unit becomes Mighty "at the moment its
  Might changes from being less than 5 to being 5 or greater", and R710
  evaluates a unit on the board by its current Might. `src/mighty.ts` keeps
  the Might each unit on the board was last seen with (`GameState.mightSeen`,
  plain data) and `observeMight` compares it with what the layers give now,
  around every task the queue runs (`tasks.ts`). It is the only place
  `becameMighty` and `mightReached` are made: the per-effect emissions
  (Might modifiers, buffs, `attachSelf`, `modifyMightEach`, Gangplank's
  replacement) are gone, so one crossing is one event however many effects
  took part. What now counts and did not before: an Equipment arriving or
  leaving by any route ([Weaponmaster], [Quick-Draw], an effect), [Empower]
  text switching on (R828.1.b.1), an aura's source arriving, [Assault] while
  attacking, a "this turn" bonus lapsing and being regained. Renekton,
  Brute's "when my Might becomes 10 or more" is the same crossing at 10,
  reported for a unit that carries such a trigger. Approximations left:
  - The look happens between tasks, not between the instructions of one
    effect. A unit carried to 5 and back under 5 inside a single resolution
    is not seen at 5 (R709's "at the moment").
  - A unit seen for the first time is compared with its printed Might
    (R711): a printed 5 arriving was Mighty already and does not become it; a
    printed 4 arriving under a +1 aura does. No ruling was found either way.
  - The characteristics memo in `layers.ts` is keyed by the state fields the
    pipeline reads; `triggeredThisTurn` joined that key with this change
    (Raging Soul's "if you've discarded a card this turn" and the XP-gained
    condition read it, and the observer's look between a discard and its
    tally was otherwise handed back stale).
- **Wild Claw's unit or gear is played with your next action, and is always
  Empowered** (body-ven, 2026-10-05). "Banish a unit or gear from among them
  and play it" grants a one-card permission to play it from banishment for
  [5] less (R419.3.b), used through the ordinary play action as Void
  Burrower's is. "Then you may do this: Empower it" is always taken: the card
  enters Empowered (R442). The five cards are looked at (R424.2.b), not
  revealed.
- **Gangplank, Naval's replacement reads "chooses me" as being one of the
  resolving effect's choices** (body-ven, 2026-10-05). R369: a stun, a Might
  decrease or a return to hand from a spell or ability that has him among its
  targets (and is not his own) becomes +3 Might instead, this turn (Vendetta
  errata, 2026-07-23; it had no duration, R477.3.b, until 2026-10-15). It is
  applied in `stun`, `modifyMight` and `returnToHand`; an
  effect that reaches him without choosing him ("each unit here") is not
  replaced, as printed. A unit picked on resolution by a pause rather than as
  a target is not seen as chosen.
- **Cataclysmic Duel's picks are not "choices" for other cards** (body-ven,
  2026-10-05). Each player picks the unit they keep as the spell resolves, in
  turn order from the caster (R303.2.a); a player with one unit keeps it
  unasked. The picks do not fire "when you choose a friendly unit" triggers
  and ignore "can't be chosen" restrictions and [Deflect], since nothing is
  done to the kept unit. The rest die together (R412).
- **Jagged Cutlass stops Moves, not recalls** (body-ven, 2026-10-05). "I can't
  be moved by enemy spells and abilities" forbids a Move (R446) made by an
  opponent's spell or ability, a swap included (R359.3.e.6: the move is
  ignored, the rest of the effect still happens). A recall is not a Move
  (R455), so it is not stopped, and neither is a return to hand.
- **Corrupted Dragon and Profiteer choose in the engine's usual places**
  (body-ven, 2026-10-05). Corrupted Dragon's "any number of enemy units here"
  are chosen as its attack trigger resolves (R355.8) and move one after
  another. Profiteer's two objects are chosen as its trigger goes on the
  chain; the empower happens only if the first is still Empowered and is
  disempowered (R442). A Legend offered there is filtered by controller and
  Empowered status only (R107.4.c).
- **Platewyrm Egg's [Add] is authored as two abilities** (body-ven,
  2026-10-05), one usable while it is not Empowered ([Add] [1]) and one while
  it is ([Add] [2]), so each stays a plain [Add] usable while paying
  (R444.2.c). Only one is ever legal at a time.
- **Disposal Order recycles in the order picked** (body-unl review,
  2026-10-05). R416.5 puts two or more cards recycled together on the bottom
  in a random order. The engine has no randomness after the deal (a game is
  its seed plus its actions), so here, as in every other recycle of several
  cards, they go to the bottom in the order chosen; the caster therefore
  decides the order of the cards an opponent recycles.
- ~~**Repulse can't meet an activated ability**~~ (body-unl review, 2026-10-05).
  Closed (2026-11-02): activated abilities are on the chain (R377.3), and
  "Counter an enemy spell or ability" reaches them. What stands: it can't be
  played with no such spell or ability to name, where R355 would let it be
  played and do nothing.
- **Dazzling Aurora recycles in the order revealed, and leaves an unplayable
  unit on top** (body-ogn review, 2026-10-05). R416.5 puts two or more cards
  recycled together on the bottom in a random order; the engine has no
  in-game randomness, so "the rest" go down in the order they were revealed,
  as every other multi-card recycle here does. If the revealed unit has
  nowhere it may be played (R355.2), it stays in Banishment (Origins errata,
  "reveal … a unit and banish it. Play it"; until 2026-10-15 it stayed on top
  of the Main Deck).
- **Kraken Hunter's reduction comes off the total** (body-ogn review,
  2026-10-05). "Reduce my cost by [Body] for each buff you spend" is applied
  with R356.4's discounts, after additional costs are added, so a third
  buff can pay the [Body] of [Accelerate] as well as the two printed pips. It
  never reduces Energy and never takes the cost below zero.
- ~~**Udyr, Wildman's chosen modes are remembered by card**~~ (body-ogn
  review, 2026-10-05). Closed 2026-10-09: the tally is still kept under the
  card's id, and `forgetObjects` drops every tally under that id when the
  card leaves the board (R124), so an Udyr who returns the same turn starts
  afresh.
- **Fury, Origins (`src/decks/fury-ogn.ts`)** (fury-ogn, 2026-10-05).
  - *Blind Fury* — "banish it, then play it, ignoring its cost". A unit is
    played as the spell resolves, to a place its new controller chooses
    (R355.2), and a gear to their base. A spell cannot be played inside
    another spell's resolution here, so it is banished with a one-card
    permission to play it free at any timing with the next action, as Void
    Burrower's is (R419.3.b); a player who does something else first leaves it
    banished. While it waits it sits in the caster's banishment rather than
    its owner's. It stays its owner's card: the permanent keeps `owner`, and
    the spell leaves the chain for its owner's trash (R359.3.d,
    `spellOwners`).
  - *Volibear, Furious* — "deal 5 damage split among any number of enemy
    units here" is placed a point at a time as the trigger resolves, as Alpha
    Strike's is (R355.14.e done early enough to be the choice). The recipients
    are not targets, so they pay no [Deflect] tax and are not "chosen".
  - *Unlicensed Armory* — "you may pay [Fury]" is asked of the dying unit's
    controller (R372) when it dies in a cleanup or a combat, beside "none",
    and offered only while it can be paid. A kill made in the middle of a
    resolution ("Kill a unit") cannot stop to ask, so there the [Fury] is paid
    without asking (`unaskedTakes`); The Ruination's mass kill takes the first
    option, which is to decline.
  - *Sun Disc* — "[Exhaust]: [Legion] — …" cannot be activated until another
    card has been played this turn, as Hand of Noxus's cannot. R812.1.b makes
    only the effect dependent, so the rules allow exhausting it for nothing.
  - *Immortal Phoenix* — "when you kill a unit with a spell" sees a unit that
    dies while the damage a spell of yours left on it is what made it lethal
    (`spellLethal`), or that a spell of yours kills with "kill". A spell that
    kills some other way (a Might reduction, a mass kill) is not seen, and
    neither is a kill shared with later damage from another source.
  - *Tryndamere, Barbarian* — "after an attack" is read off the excess-damage
    record, which only a combat writes, as Sivir, Ambitious's is.
  - *Get Excited!* — the discarded card's printed Energy cost (R711); with an
    empty hand nothing is discarded and no damage is dealt.

- **Ancient Henge chooses its amount as it resolves, and can't fund a payment
  already asked for** (body-sfd, 2026-10-05). "Pay any amount of Energy to
  [Add] that much [A]" exhausts the Henge, then asks the amount (0 up to the
  Energy in the pool plus one per ready rune) and pays it from the pool first,
  then by exhausting ready runes in rune-row order (R164.2); the player does
  not pick which runes. It resolves at once like any Add ability (R429.2), but
  because answering it is itself a decision it is not offered while another
  decision is pending (R357.1.a / R444.2.c's mid-payment funding), the same
  limit Hextech Anomaly has.
- **Here to Help offers only resource additional costs on the unit it plays**
  (body-sfd, 2026-10-05). The unit and, with several, the battlefield are
  chosen as the spell resolves (R419.3), and the unit's cost is priced by R356
  less [3] Energy. An optional additional cost paid in Energy or Power
  ([Accelerate], Sea Monkey, Akshan) is then offered (R356.2.b); choosing to
  pay one that turns out unaffordable plays the unit without it. An additional
  cost that names something (discard, kill, spend a buff), optional or
  mandatory, is not asked for or paid on this path. A unit whose reduced cost
  can't be paid stays in hand and the spell does nothing more.
- **Akshan, Mischievous takes nothing if he is already gone** (body-sfd,
  2026-10-05). If he has left the board before his play trigger resolves,
  "until I leave the board" has already ended, so the gear is neither moved
  nor controlled (R107.1.c would send it straight back). An Equipment taken is
  attached to him without its [Equip] cost and keeps its ready or exhausted
  state; when he leaves, control ends and the gear returns to its owner's base
  unattached.
- ~~**Yone, Blademaster reads "open" as the battlefield stood before he took
  it**~~ (body-sfd, 2026-10-05). Superseded by the Spiritforged errata
  (2026-01-14, applied 2026-10-15): "a battlefield that was uncontrolled". A
  conquest is flagged `uncontrolled` when the battlefield had no controller
  as it was taken, by a showdown or by a combat; one taken from a controller
  is not.
- **The two-domain Signature cards (`decks/multi.ts`)** (multi, 2026-10-05).
  - *Three Power pips.* Icathian Rain's three are read as one of each of its
    domains plus [A], extending "Two-domain Power" above. Wrong only if the
    printing puts two pips in one domain.
  - ~~*Icathian Rain chooses as it resolves.*~~ Closed (2026-10-31), see the end of this file. "Deal 2 to a unit" six times is
    six R355.5 choices made as the spell is played. Six target slots over every
    unit on the board is a legal-action list in the millions, so each 2 is
    aimed as its own instruction resolves instead (R355.17's form): the caster
    sees earlier damage land before aiming the next, the choices pay no
    [Deflect] tax and fire no "when you choose" trigger.
  - *Acceleration Gate chooses as it resolves*, for the same reason and
    because targeting has no rune filter: up to four exhausted units, gear
    and/or runes (any player's), asked one at a time; declining ends it.
  - *Void Rush's play is the ordinary play action.* The chosen card is
    banished with the immediate `playFromBanishment` permission Void Burrower
    uses (R419.3.b), for [2] less. If its holder does anything else, or the
    turn ends, the card stays banished: the Spiritforged errata reads "Draw
    any you didn't banish". (Until 2026-10-15 it was drawn then, under the
    printed "draw any you did not play this way".)
  - *Curtain Call's arms are offered in printed order.* `applyAction` accepts
    the chosen arms in any order; `legalActions` lists each set of arms once,
    in printed order, since every ordering of four arms times their targets
    ran to thousands of plays. The bot therefore always resolves them in
    printed order.
  - *Noxian Guillotine's mark is a triggered ability on the unit.* "Kill it
    the next time it takes damage this turn" is a delayed effect of the spell;
    it is built as a this-turn "when I take damage, kill me" trigger granted
    to the unit, so the kill goes on the chain (its controller's trigger) and
    can be responded to. Damage prevented to 0 does not set it off.
  - *Keeper's Verdict is not a Recycle.* The owner's top-or-bottom choice
    moves the unit straight to the Main Deck (`placedInDeck`), so "when you
    recycle" abilities do not see it even when the bottom is chosen (R416 is
    bottom only). A token ceases to exist (R186.1).
  - *Hostile Takeover* contests the battlefield for its new controller as an
    arriving unit would (R190.3.a), which is what the reminder text describes;
    at end of turn control is given up before the recall, so the unit goes to
    its owner's base (R454).
  - *Deck building.* All 49 Legends are now buildable (each has a champion in
    the pool), superseding the "16 of 49" note above. Last Breath and Zenith
    Blade had been authored without the Signature supertype or their champion
    tag, so any Calm/Chaos or Calm/Order deck could run three of each outside
    R103.2.d's limit; both are Signature cards now.
- **Azir, Sovereign moves his tokens one after another** (order-sfd,
  2026-10-05). "You may move any number of your token units to this
  battlefield" is chosen as the attack trigger resolves (R355.8's "any
  number") and each token moves by R420 in turn, not as one simultaneous
  group move. They arrive during the showdown and become attackers at the
  next cleanup (R323.2).
- **Guards! and Vanguard Armory place their tokens like played units; the
  tokens are still created** (order-sfd, 2026-10-05). Each token goes to its
  controller's base or a battlefield they control, chosen as the effect
  resolves (R185.2.a, R355.2), and Guards! played from Hidden puts its Sand
  Soldier at the battlefield it was hidden at with no choice (R811.1.d.5,
  2026-10-09, `hiddenAt` on the spell's chain item). ~~The token still enters by
  `tokenCreated`, not `unitPlayed`; other "when you play a unit" cards do
  not see tokens.~~ Tokens are played now ("Tokens are played" at the end of
  this file); Rally the Troops needs no special case (`tokensToo` is gone).
- **Soraka, Wanderer saves every qualifying unit of one simultaneous batch**
  (order-sfd, 2026-10-05). R373.2: a death replacement with no "once" is
  applied to any number of simultaneous deaths (`reusable`), so two weaker
  units dying beside her are both recalled, also when she dies in the same
  batch. Still not built from R373.2's worked example: a replacement that
  moves Soraka first (Guardian Angel on her) does not end her sequence for
  the deaths left behind, because each death is matched against the board as
  it stands when its turn comes.
- **The mind-ogn group's readings** (mind-ogn review, 2026-10-05).
  - *Ava Achiever's play is granted, not performed.* "You may pay [Mind] to
    play a card with [Hidden] from your hand here, ignoring its cost" pays
    [Mind] as the trigger's base cost (R383.3.b) and hands her controller a
    one-card permission (Fizz's reading, R419.3.b): a card with printed
    [Hidden] (R711), its base cost ignored (R356.1.b.1), playable at once in
    the combat she attacked into, a unit going to her battlefield. A gear goes
    to base and a spell has no "here". The permission lapses if its holder does
    anything else first, so the [Mind] can be paid and the play not made.
  - *Kai'Sa, Evolutionary uses the same grant from the trash.* "Energy cost
    less than your points" reads the printed cost (R711) against her
    controller's points as the trigger resolves, the conquest's own point
    included, and is not re-read if points change before the spell is played.
  - *Promising Future.* Each player looks and chooses in turn order from the
    caster (R303.2.a) rather than all at once, and recycles their rest before
    the next player looks. The chosen card is banished openly (R738's example
    says "choose, banish, and play"). Spells are put on the chain in play
    order and resolve last-in first-out, as R738's example has it; a unit or
    gear enters the board at once, as every permanent the engine plays does. A
    spell played this way is not offered its optional additional costs or
    [Repeat], and a mandatory non-resource additional cost is not charged. A
    modal spell's arms are offered as "Mode 1", "Mode 2". A card whose Power
    cost its player cannot pay, or a spell with no valid choice (R355.8), is
    not played and stays banished.
  - *Portal Rescue reuses Thrill of the Hunt's banish-and-play* (see Temporal
    Breach above). ~~The unit keeps its durational modifiers, buff and
    attachments across the banish.~~ Closed 2026-10-09: it comes back a new
    object (R124.1), its Equipment detached (R719.5), played by its owner
    (R56). A token ceases to exist (R186.1).
  - *Heimerdinger, Inventor* copies every activated ability whose cost
    includes exhausting its source, from friendly units and gear as the
    layers read them and from his controller's Legend as printed (a
    battlefield's grant to the Legend is not copied). Another Heimerdinger's
    copies are not copied again.
  - *Wraith of Echoes' "the first time" is the turn's first death, seen or
    not.* A friendly unit that died before the Wraith arrived has been the
    first (the reading Jayce, Man of Progress takes). The tally is by the
    dying unit's controller; units dying together are all the first, and the
    ability still happens once (R383.3.e).
  - *Pit Crew sees a gear token.* "When you play a gear" sees a Gold token
    because a token an effect plays is played (R185.2.a; "Tokens are played"
    at the end of this file). The `tokensToo` special case is gone.
- **Colourless cards (neutral group: battlefields and tokens)**
  - *Tokens and markers that are not collection cards.* Recruit (all three
    printings), Sprite, Gold, Bird and Reflection are `TokenKind`s in
    `src/tokens.ts` (R187.1, .2, .5, .6, .7), made by `createToken`; Baron Pit
    and Brush are `baronPitCard` and `brushCard` there (R187.9, R187.8). Buff
    is the `buffed` status on a permanent (R701-705) and the XP Tracker is the
    `xp` number on a player (R728-733). None of them is exported from
    `decks/neutral.ts`, so none is in the playable pool (R185: a token is not
    a card, and R187.8/.9's battlefields can't start a game).
  - *R190.6.b/d, which battlefield text needs a controller.* Text that says
    "you", "your" or "friendly" is ignored while nobody controls the
    battlefield. Text that names no player (Frozen Fortress, Obelisk of Power,
    The Arena's Greatest, the static Might and keyword grants, Mystic Vortex,
    Sandswept Tomb, Dragon Roost, Altar of Blood) or names the acting player
    (Valley of Idols, Ripper's Bay, The Dreaming Tree) applies uncontrolled
    too. The ability says which it is (`uncontrolled` on a trigger or a cost
    aura); an aura without it is silent on an uncontrolled battlefield.
  - ~~*Dusk Rose Lab and Monastery of Hirana pay their price as they resolve.*~~
    Closed (2026-10-06): both are real costs now, paid as the trigger
    finalizes. Before:
    "You may kill a unit you control here to draw 1" and "you may spend a buff
    to draw 1" are costs (R357). A trigger's cost cannot carry a choice yet, so
    the unit is chosen as the trigger goes on the chain (R383.3.a asks the
    "may" then) and killed or unbuffed on resolution, with the draw following.
    If the chosen unit has left by then the trigger does nothing.
  - *Void Gate reads "affecting units here" by the damaged unit.* Each
    instance of spell or ability damage dealt to a unit at the battlefield is
    increased by 1 (R712). A spell that affects a unit here and also damages a
    unit somewhere else does not get the bonus on the other unit.
  - *Heisho, Shell of the World* sets the [Deflect] value of units standing
    there to zero (R809.1.c's cost is the only thing Deflect does). Gear is
    not covered; no gear at a battlefield has [Deflect] in the pool.
  - *Dragon Roost charges only when it is what makes the play valid.* The
    [A][A] (R356.2) is owed when a Dragon is played to the Roost and nothing
    else lets its player play there; a battlefield already valid for that
    player (R355.2.a) is played to free, since paying would change nothing.
    Offered for plays from hand and the Champion Zone (`playUnitFromHand`),
    not for a unit an effect plays.
  - *Mystic Vortex* reads a card's printed [Reaction], plus any facedown card
    (R811.6, 2026-10-09: it "gains Reaction the turn after it is hidden"; one
    hidden this turn cannot be played at all, R811.1.b). A [Reaction] granted
    by a board effect to a card in hand is not seen (R711).
  - *Risen Altar's "[1] or [A]"* takes the Energy whenever the [Empower] cost
    has any and the [A] otherwise, as Ezreal, Prodigy's same wording is read.
  - *Altar of Blood.* "During combat" is a unit wearing an Attacker or
    Defender designation (R323.2), so a spell's kill mid-combat counts. The
    [A][A][A] is paid the way a trigger's cost is (pool first, then runes
    directly), and the replacement is offered only while its controller can
    pay. Where a kill cannot stop to ask (R372's deviation above), it is not
    paid.
  - *The Candlelit Sanctum* is authored as [Predict 2] (R436), which is the
    same instruction written out.
- **Follow-up pass over the 520 new cards** (single owner, 2026-10-05). What
  was fixed is listed with what is still approximate.
  - *Unit tokens with no location named are placed by their controller.*
    `createToken` with no `to` now asks, token by token, for the base or a
    battlefield its controller controls (R185.2.a, R355.2.a), and a Hidden
    spell's token goes to its battlefield (R811.1.d.5, 2026-10-09). Texts that say "to/in
    your base" carry `to: "base"`; gear tokens go to base (R149.2).
    `tests/token-placement.test.ts` holds every token card to its printed
    wording. Still approximate: a battlefield its controller controls but
    that is closed to them (R462.2.a) is offered and then redirected to base,
    and Arise!'s "ready up to two of them" (erratad) is asked only when the
    Sand Soldiers went to different places (together, which two is no
    choice), and always readies the most it can: the tokens are identical
    and a ready unit is never worse off than an exhausted one.
  - *"If you do" after an action paid on resolution* (R359.3.e.14.b,
    R383.3.b.1). Monastery of Hirana, Dusk Rose Lab, Adaptatron, Pickpocket,
    Jayce, Man of Progress, Bottled Constellation, Emperor's Dais (until its
    errata made the return a cost, 2026-10-15), Super Mega
    Death Rocket!, Overzealous Fan and Deathgrip now give their reward only
    when the price was paid: the chosen object was still a legal choice and
    the kill, return, buff or discard happened (`ifYouDo`, `targetsOnBoard`,
    `targetsGone`, `sourceOnBoard`, `killToGiveMight`). Approximations: a
    kill is judged by the object having left the board, so a replacement that
    removes it another way (Smite's "banish it instead") counts as the kill;
    and Bottled Constellation is all or nothing: with one of its three no
    longer a legal choice, none is killed. (2026-10-06: Monastery of Hirana,
    Dusk Rose Lab, Bottled Constellation and Super Mega Death Rocket! left
    this list; their price is a cost paid at finalization, and R357.2.a
    counts a replaced kill as paid.)
  - *Endless Riches' banish is a banish.* A card it banishes in place of a
    trip to the trash now emits `banished` (discards, deaths, a resolved
    spell, a swept facedown card), so Master of Shadows sees it. Not emitted:
    Virtuoso's four spells, which are already banished and stay there; no
    card changes zone, so nothing was banished.
  - *Altar of Blood serves every unit of a batch* (R373.2, as Soraka,
    Wanderer). Each unit's controller is asked from the board as it stood
    before any payment, so a second "pay" that can no longer be afforded
    after the first lets that unit die.
  - *Discounts are ordered for the player.* R356.4.c.1 / R356.4.d.1 let
    discounts be applied in any order and R356.4.e ties a minimum to its own
    discount; the engine applies floored discounts first, highest floor
    first, then the rest, which is the cheapest order. The player is not
    asked, so the (never better) other orders cannot be chosen.
  - *Tags are the union across a card's printings.* The data's
    alternate-art printings often drop the region tag. Excluded as a data
    error: "Vi" on one printing of Karma, Channeler. Kept as printed though
    surprising: "Demacia" on the main printing of Elder Dragon.
  - *Gauntlet reports* (2026-10-06, `tests/gauntlet-bugs.test.ts`). No new
    deviation; written down so neither is chased twice.
    *Perfect Execution and Block* granted no value at all:
    `grantKeywordFor(keyword, duration, value, targetIndex)` was called as
    `(…, 0, 3)`, a value of 0 on a fourth target that does not exist, so the
    one readied and the other gave [Tank] alone. Both now pass the 3 as the
    value (R807.1.b, R814.1.b). [Assault] itself was sound: it is summed
    from every source (R807.2) and counted only on a unit holding the
    Attacker designation, in the combat total too.
    *Sandswept Tomb* prices correctly: "[A] less" comes off Power of any
    Domain (R135.2.e.5.b, R356.4.f.1's example of "[A] less" against a [C]),
    once if any chosen unit there is friendly to the spell, however that unit
    got there. The differing payments seen in play are the sim's, not the
    engine's: `payFor` in `sim/moves.ts` caches one rune plan per card and
    reuses it across targets, so a target priced dearer (a friendly unit
    elsewhere) replaces the plan and later Tomb targets overpay a recycle.
- **A triggered ability's choosing cost is asked for** (2026-10-06).
  Deceiver (LeBlanc) prints "you may discard 1 and exhaust me to …". Its
  `discardCost()` was paid with nothing chosen, which a `chosen` cost refuses,
  so the ability was declined every time it triggered, in every game.
  - *The reading.* R383.3: a triggered ability "behaves like an Activated
    Ability", so it is played in R354's order: choices (R355: the "may" of
    R383.3.a, a mode, the targets), then costs (R357). R383.3.b makes a cost
    "immediately following the you may" the base cost and R383.3.b.1 has it
    paid to finalize. R355.10.c.1: a cost within "[do X] to [do Y]" is chosen
    but not targeted. R422.1.a: the discarding player chooses the card.
  - *What is built.* When the newest chain item's costs come due and one is a
    `chosen` cost, the controller gets a `chooseCost` decision (the verb, the
    count, the legal pool), answered with `decide`. `legalActions` offers
    every answer of exactly the count, or every subset for "any number"
    (bounded at 32 like other cost choices). The answers ride on the chain
    item (`costChoices`), and the whole cost list is paid in printed order
    once every choice is in. A pool of exactly the count is paid without a
    question. A cost that cannot be paid (too few objects, an exhausted
    source, not enough resources) declines the ability before any question.
    Works for every `chosen` verb: discard, kill, exhaust, spend a buff,
    return to hand, recycle from trash.
  - *Converted from "named as a target, paid on resolution":* Wildclaw
    Shaman, Monastery of Hirana, Dusk Rose Lab, Bottled Constellation, Super
    Mega Death Rocket!. Left as they were, with the reason in their own
    entries: Rumble, Hotheaded (needs the recycled unit's Might), Jayce, Man
    of Progress, Adaptatron and Pickpocket ("…. If you do, …"
    is not a cost within instructions, so the object is a target by R355.12;
    Emperor's Dais was one of these until the Vendetta errata rewrote it to
    "… to its owner's hand to play …", converted 2026-10-15),
    Forgotten Signpost (an activated ability whose effect reads the location
    of the unit exhausted to pay for it).
  - *Approximations.*
    - The payment is checked before asking by a dry run that pays with the
      first objects each pool offers. A cost payable only with some other
      choice (none in the pool) would be declined unasked.
    - With two choosing costs on one ability, the second pool is read from
      the board before the first is paid, less what the first named. R357.2
      lets costs be paid "in any order"; the engine pays in printed order.
    - R357.3: a cost that removes its object (kill, return, recycle) is not
      offered the ability's own chosen targets unless nothing else can pay.
      Other ways a payment could make a later choice illegal are not checked.
    - R372: a unit killed as a cost with two death replacements takes the
      first, as for a played card's kill cost; the order is not asked.
    - As before, a trigger's cost is paid when it becomes the newest chain
      item with no choice owed, so with several triggers waiting the lower
      ones pay after the upper ones resolve rather than all at finalization.
  - *A side effect that is a fix.* What paying a trigger's cost did is now
    evaluated for triggers and followed by a cleanup (R383.2.c, R319): a card
    discarded to Deceiver fires its "when I am discarded", a unit killed as a
    cost fires its Deathknell. This applies to every triggered ability's
    cost, including the ones that never chose anything (Overzealous Fan's
    "kill me", a rune recycled by `payFromRunes`); those events were dropped
    before.
  - *Why no test caught it.* The coverage soak counted an ability as fired
    when it reached the chain (`abilityTriggered`). Deceiver reached it and
    was declined. The soak now counts `triggerResolved`. That dropped Evelynn,
    Entrancing and Grim Apothecary (optional triggers random play declines);
    both work and are carried to resolution in `tests/unreached.test.ts`.
    The per-file ledgers (`tests/ledger/*`, `collection-abilities.ts`) still
    record on `abilityTriggered`; each of those files asserts outcomes beside
    its ledger, but the ledger alone does not prove resolution.

- **Tokens are played (R185.2.a, R350.2)** (2026-10-06).
  - *The reading.* R185.2.a: "Tokens can be played by their owner if their
    card type is played, following all the applicable steps for playing a
    card plus any restrictions or modifications from the effect that created
    the token." R350.2: "Tokens are not cards, but can still be Played."
    R439.2.c tells "Play a 1 [M] Recruit token" (played, by way of the
    chain) from "Create a 1 [M] Recruit token" (put on the board, not
    played), and R438.1 makes a Replace "Creating a token ... without playing
    it". Every card in the pool that makes a unit or gear token says "play";
    none says "create". The only tokens that are not played are the
    battlefield tokens (Brush by Replace, Baron Pit by a replacement effect).
    So `createToken` is always a play: it emits `tokenCreated` and then
    `unitPlayed` with `token: true`.
  - *What sees it.* The token's own Play Effects (R383.4.a), granted ones
    included: [Weaponmaster] on a Sand Soldier under Emperor of the Sands
    (R821.1.c), [Vision] (R817.1.c). Other cards' "when you/an opponent/a
    player plays a unit (gear)": Pridestalker, Vex, Apathetic, Cithria of
    Cloudfield, Reluctant Leader, Blood Rose, Fresh Beans, Valley of Idols,
    Relentless Storm (a token that is Mighty as it enters), Gentle Gemdragon
    (a Reflection of a Dragon), Lillia, Rally the Troops, Pit Crew and
    Ravenbloom Prefect (Gold). Each token is its own play, so an effect that
    plays two triggers these twice (`unitPlayed` triggers are harvested per
    event).
  - *How it enters.* As a played unit does: Magma Wurm and Wuju Master's
    "units enter ready", Nami, Headstrong and Sun Disc's "next unit you play"
    (taken by the first token), Bushwhack and Confront, Rek'Sai's
    [Accelerate] (already there). Rockfall Path's "Units can't be played
    here" binds a token: it is not offered as a place to put one, and a token
    whose effect names that battlefield ("here", "there") is not played at
    all (R184.2, R359.3.e.11) rather than sent somewhere else.
  - *What does not see it.* "Non-token" cards (Star Spring, Jayce, Swain,
    Ornn's Forge). And everything that says "card", because R185 opens
    "Tokens are not cards": "when you play a card" (Viktor, Innovator,
    Heart of the Tempest, Astral Heron, Darius, Yordle Explorer, Ember Monk,
    Katarina, Black Market Broker), "each card you've played this turn"
    (Battering Ram) and [Legion] (R812.1.b.1, "another card"). So a token is
    not added to `playedThisTurn`, which stays R812.1.c's list of cards.
    This is the literal reading; no ruling was found either way.
  - *The Reflection.* "I don't get that card's play effects": its
    `unitPlayed` carries `noPlayEffects`, which silences any trigger whose
    source is the played token itself. Other cards still see a unit played.
  - *Deviations left.*
    - R439.2.c puts a played token on the chain and R354 to R359 finalize it
      there. The engine puts it straight onto the board as its effect
      resolves: nothing can respond to the token itself (no card in the pool
      counters a token), and its triggers are harvested with the rest of the
      resolving effect's events.
    - A token gets no additional-cost step other than Rek'Sai's [Accelerate]
      (R355.1.a). No other optional or mandatory additional cost in the pool
      applies to a token.
    - Curator of the Sands reads the token's own Energy cost, which is 0
      (R185.3.a.1). A Reflection's copied cost (R185.3.a.2) is not read, so a
      Reflection of a unit costing [7] or more does not set it off.
    - ~~A token is not contested onto a battlefield its controller does not
      control the way `enterBoard` does for a card (R190.3.a).~~ Closed
      2026-10-09: a unit token applies Contested as it is played
      (R190.3.a.1), like any unit.

- **[Weaponmaster] pays the Equip cost as it resolves** (2026-10-09, found in
  matches: an Azir deck's Sand Soldiers said yes, chose an Equipment, and
  nothing attached). R821.1.c: "Pay the cost of its Equip ability, reduced by
  [A], to attach it to this unit." What `equipChosen` does now, and where it
  is a reading:
  - *"Reduced by [A]" comes off Power of any Domain.* R135.2.e.5 defines [A]
    as "Power of any Domain", and R356.4.f.1's example takes an additional
    cost of [C] to nothing with "cost [A] less". So [Equip] [Calm]
    (Brutalizer, Doran's Shield and most Equipment) costs nothing under
    [Weaponmaster], and [Equip] [1][Body] costs [1]. R821.1.c.3's cost that
    "does not contain [A]" is read as a cost with no Power in it (Energy
    only, or "Spend 1 XP"): unreduced, still payable. The engine used to read
    it as "has no any-Domain Power printed", which reduced almost nothing.
    Where a cost holds Power of two Domains the [A] comes off the first one
    listed; the player is not asked (no Equip cost in the pool has two).
  - *Paying.* The pool pays where it can, without a question. Where it can't,
    the player is asked "pay" or "skip" with R444.2.c's funding open
    (`mayFund`): runes may be exhausted or recycled, a Gold or a Seal used.
    "Pay" then takes what the pool still lacks from the runes directly, as a
    triggered ability's cost is paid (`pay-now.ts`: ready runes for Energy,
    then recycles for Power, exhausted runes first; the player does not pick
    which unless they used them first). The rules have no such question: the
    "you may" is the choice of Equipment (R821.1.c), and the pause exists
    because a resolving play effect has no step of its own to add resources
    in. "Skip", and a "pay" that can't be met, leave the Equipment where it
    was with nothing spent (R821.1.c.5).
  - *Non-resource parts* are paid after the resources: XP, and a cost that
    names something, chosen by its controller as the ability resolves
    (`chooseFromRevealed`; no question when the pool of choices is exactly
    what the cost needs). R357.3: the unit being equipped is never offered to
    a cost that would take it off the board. A kill paid this way takes the
    first of two competing death replacements, as every cost kill does.
  - *"As modulated by any abilities that alter Equip costs"* (R821.1.c.2): a
    cost's own reduction (Hextech Gauntlets reads the Might of the
    Weaponmaster unit) and Piltovan Forge's "[1] less" on a gear ability are
    applied. R821.1.c.6: the Equip ability is not activated, so Piltovan
    Forge's "first each turn" is not used up, nothing "uses an activated
    ability of a gear" (Prize of Progress), and the unit is not chosen (no
    [Deflect]).
  - *The attach is `attachSelf`'s*, so an Equipment attached this way is
    "attached this turn" (Brutalizer's +2, which `equipChosen` used to miss).

- **A destination the unit already stands at is not a Move** (2026-10-09,
  found in a match: Apprentice Smith drew cards off moves from its base to
  its base). R446.1: a Move is a permanent "changing its position from any
  space on the Board to another space"; R420.1: "between two Locations".
  `moveUnit` is the one place an effect moves a unit, and it now does nothing
  when the destination it works out is where the unit is, however the
  destination was named (the base, "here", "there", a chosen place, R447.2.c's
  recall of a unit already home): no `unitMoved`, no "when I move", no count
  toward "moves this turn". The standard move already refused it
  (`alreadyThere`) and a swap of two units in one place already did nothing.
  Where the player chooses the destination, the unit's own location is not
  offered (R355.16): Charm, Skyward Strike and Dragon's Rage gained the
  `notLocationOf` their filters lacked.
- **Shuriken Flip's friendly unit goes where its controller chooses**
  (2026-10-09). "Deal 2 to up to one enemy unit at a battlefield, then move a
  friendly unit" names no destination; it was authored as a move to base. It
  now takes a third choice as it is played (R355.5), a battlefield or the
  unit's base, as Ride the Wind does. A sweep of every card authored with a
  move to base found no other whose text names no destination.
- **Match fixes** (2026-10-09, nine reports from real matches; tests in
  `tests/match-fixes.test.ts`). What changed and what is still a reading:
  - *A unit an effect plays contests (R190.3.a.1).* `banishThenPlay` (Thrill
    of the Hunt, Temporal Breach, Portal Rescue and the other banish-and-play
    cards) rewrote the permanent in place and never applied Contested; it
    now plays the unit through `enterBoard` like every other effect play. A
    unit token applies Contested as it is played. `enterBoard` no longer
    overwrites a Contested status that is already there ("if that
    battlefield is not already Contested"), and gear never applies it. The
    showdown or combat opens in the cleanup after the resolution (R323.8,
    R323.9, R323.12), or once a showdown already running elsewhere has
    closed (R344). Every effect move already went through
    `contestOnArrival`.
    *Not built:* R323.11's removal of Contested when the player who applied
    it has no unit left there outside a showdown, and R323.11.a's
    re-application by whoever does. A showdown that opens with nobody there
    closes with no change of control, which comes to the same board.
  - *A permanent that leaves the board is a new object (R124, R124.1).*
    `forgetObjects` (`src/leave.ts`) drops what is tracked on a card by id as
    it leaves, whichever zone it goes to: every modifier applied to it
    (Might, granted keywords and abilities, control, copy effects,
    restrictions, death shields), damage replacements that watch it, the
    turn's tallies under its id (once-each-turn triggers, per-turn
    activation limits, chosen modes, once-per-turn replacements), its
    last-seen Might, and it as a target of chain items and delayed effects
    (R359.3.e.4). The permanent's own record (damage, buff, stun, Empowered,
    attached-this-turn, moves this turn) already went with the permanent,
    except through `banishThenPlay`, which now removes it and plays the card
    back as a new permanent, detaching its Equipment (R719.5).
    It runs inside `execute` for whatever an instruction removes, in
    `killOutright` for kills, and on the two costs that take a permanent off
    the board (return to hand, banish self).
    *Readings:* a modifier the departing card was only the *source* of is
    kept (R124 is about what is tracked on the object), as is anything
    applied to a player. A paused effect that already holds the card among
    its own choices keeps it for the rest of that resolution (R359.3.e.13's
    look back). A modifier put on a card after it has left the board is not
    touched.
  - *A debuff with a floor never raises Might (R477.3.b).* "-N [M], to a
    minimum of M" on a unit already under M does nothing; it used to lift a
    0 [M] unit to 1 (`modifyMight`, `modifyMightEach`). The passive form
    (Leona, Zealot) was already right. All nine cards in the pool with the
    wording use one of the three.
  - *Hwei, Brooding Painter's discard is chosen (R422.1.a).* The
    discard-and-branch op took the front card of the hand with no question.
    It now asks the discarding player whenever the hand holds more than one
    card. No other op in the pool picks a card out of a hand unasked.
  - *An optional trigger whose cost cannot be paid is not offered
    (R383.3.b.1, R383.3.a.2).* Before asking a trigger's "you may", the cost
    is tried against the pool plus everything R357.1.a lets the payer add
    while answering: a point of Energy per ready rune, a point of Power per
    rune, and each [Reaction] ability that Adds (skipped if it needs an
    exhausted source exhausted again). Unpayable, the ability comes off the
    chain as a declined one does and no question is asked.
    *Reading:* it errs toward asking. A resource ability is counted
    whatever its other costs, an "Add [Power]" is counted as Universal Power
    (and as Energy only for the [1] a Gold adds under Chem-Baroness; every
    Gold used to count as a point of Energy, which asked Emperor's Dais's
    "pay [1]" of a player who could not pay it), Deflect's tax is not counted (targets are chosen
    later), and a cost that depends on a target not chosen yet (Hextech
    Gauntlets) is taken as payable. A question that should not have been
    asked still declines in `payTriggerCosts`.
  - *Resources may be added while a payment question stands, and are now
    offered (R357.1.a, R444.2.c).* `applyAction` accepted a rune or a
    [Reaction] "Add" ability while a "you may pay" was pending;
    `legalActions` listed only the answers, so Scorn of the Moon could not
    be exhausted for Diana, Lunari's [1] as the showdown began and saying yes
    tapped a rune. The funding actions are now listed after the answers.
    *Reading:* answering yes with nothing added still pays from the runes
    automatically (`payFromRunes`), never from a Legend or a gear: using
    those is the player's own action.
  - *Ravenbloom Student* was authored to give the +1 to the trigger's
    subject, which for "when you play a spell" is the spell. It now gives it
    to herself. It triggers on the play, so a countered spell still counts,
    and it lasts the turn.
  - *Falling Star may choose the same unit twice.* "Deal 3 to a unit. Deal
    3 to a unit." is two instructions with a choice each, and nothing in
    R355.5 to R355.9 forbids the second naming what the first named. The
    engine enforces "one filter, one object" for every card, which is right
    for one choice of several objects ("two friendly units", "up to 2") and
    is how those are authored. A filter marked `again` is exempt: Falling
    Star's second, and Skyward Strike's [Stun], a separate instruction that
    may fall on the unit it moved.
    *Reading:* the Core Rules have no sentence on repeating a target, so
    this rests on the card text and R355.9's list of what makes a target
    valid. Other cards with two filters keep the uniqueness rule; each of
    them says "another", "other", "two", or names a friendly and an enemy
    unit.
  - *A copy records what it copied (R477.1.b.1.b).* A copy effect now stores
    the card at the end of its source's copy chain as it is applied
    (`copyRootOf`), and reads that card's print. A Reflection copying a
    Reflection of Master Yi stays Master Yi after the first Reflection, or
    Yi himself, leaves the board, and does not pick up what is granted to
    either afterwards.
    *Reading:* "copyable traits" are taken to be the printed traits unless
    a copy effect replaced them, which is the rule's own default; no card in
    the pool changes a copyable trait any other way.
  - *Karthus, Eternal doubles the Deathknells of units that die with him
    (R808.1.d.2).* A death trigger is "added to the chain as a Pending Item
    before the card ... is moved to the trash", so when several units die in
    one kill (the same combat cleanup, one "kill all units") every one of
    them is still on the board as those triggers are added. The number of
    "trigger an additional time" abilities is now noted on each `unitKilled`
    event off the board as it stood before the kill (`deathknellEchoes`),
    where it used to be read after the deaths, with Karthus already gone. A
    Karthus killed by an earlier action adds nothing.
    *Reading:* the rules have no sentence on a passive that changes how often
    a trigger happens when its source leaves with the event. R808.1.d.2 is
    the nearest, and R370.4 gives a replacement effect leaving with its
    events the same reach; R383.2.c.2 (Viktor does not see a unit that dies
    with him) is about a triggered ability's own source, which Karthus's
    passive is not.
  - *Curator of the Sands triggers once per play.* Its "activated ability
    with Energy cost [7] or more" half watched every `costPaid` whose card
    was on the board, and a unit or gear is on the board by the time its own
    play cost is looked at, so playing Nasus put two triggers on the chain.
    A `costPaid` now says when it is an ability's cost (`forAbility`, set in
    `payAbilityCost`), and only those count.
  - *"Ready up to N runes" readies in board order, unasked (R355.13).* By
    the rules the player names the runes (Curator of the Sands, Sona,
    Targon's Peak, Dark Child; `readyRunes`). The engine readies the first exhausted
    ones in the order they were channeled. *Why it is left:* every rune in
    the pool is a basic rune, each adds the same [1] (R164.2.a), and a Power
    cost is paid by recycling a rune whether it is ready or exhausted
    (R164.2.b names no exhaust), so
    which runes are ready changes nothing the player can pay for, and
    readying fewer than the most is never better. A rune with an ability of
    its own would make this a real choice and need the question.
- **Radiance foundation: Disarm, Show Off, exhaustion, reducing Might,
  plays from the trash and from banishment** (foundation B, 2026-10-13;
  rules cited are the Core Rules of 2026-10-09; tests in
  `tests/radiance-keywords.test.ts` and `sim/radiance-plays.test.ts`).
  - *[Show Off] shows one object, for one instance of the keyword
    (R832.1.b.1, R832.1.c.3, R832.2 (2026-10-09)).* The rules allow a set
    ("[Show Off] five units with different names", composed of cards in hand
    and objects on the board together) and several instances of the keyword
    on one card, each linked to the text of the source that granted it. Every
    Radiance card prints one [Show Off] asking for one object, and nothing
    in the pool grants the keyword, so a card's first printed [Show Off] is
    the only one read and it is answered with one object (`showOff` on the
    play action). *Why it is left:* a set needs a multi-object answer and a
    group-validity check per requirement that no card would exercise.
  - *A card an effect plays as it resolves is not offered its [Show Off]
    (R832.1.c.2, R419.3.b (2026-10-09)).* The decision belongs to the
    finalization of the play, and R419.3.b has a play made by an effect go
    through "all steps of Play as normal". Here it is asked only of plays
    made with the play action: from hand, the Champion Zone, face down, and
    through a granted permission (the trash, banishment, Jayce). A unit an
    effect puts on the board itself (The Harrowing, Thrill of the Hunt,
    Dazzling Aurora) enters without showing off. *Why:* those plays happen
    inside `execute`, at each place an effect calls `enterBoard`, and every
    one would have to stop and ask; the optional additional cost is asked
    there (`askPlayExtra`) and [Show Off] could ride the same pause when a
    card needs it.
  - *What "a friendly game object on the board" offers (R832.1.c
    (2026-10-09)).* A unit or gear its controller controls, or their
    Legend. Runes and a controlled battlefield are friendly objects on the
    board (R107) as well, but they could only answer a bare "[Show Off] a
    card" (The Empyrean), where the Legend already does and shows exactly
    what they would (no Might, no Energy or Power cost), so they are not
    listed as further answers. "A card" excludes tokens (R185: tokens are
    not cards); "a Mech", "a unit" and "a gear" take one.
  - *A card revealed by [Show Off] is announced, not kept as Revealed
    (R425.1.a.3 (2026-10-09)).* The reveal raises `cardRevealed` and
    `showedOff`, so every player's log names the card, but it is not added
    to `GameState.revealed`. *Why:* that list is read by "if you revealed a
    unit" on whatever is resolving and is cleared when it finishes; a card
    shown as a spell was played would still be on it when a reaction above
    that spell resolved, and would answer the reaction's question.
  - *"If you showed off" on a cost is not built (R832.1.c.1 (2026-10-09)).*
    The condition `showedOff` is read as a unit enters, by its triggers and
    by a resolving spell. A cost modifier or an additional cost conditioned
    on it (the rules' own example: "If you showed off, this costs [A] less")
    is priced before the snapshot exists and would read false. No Radiance
    card links a cost to Show Off.
  - *[Disarm] triggers each time the unit becomes an attacker (R831.1.d
    (2026-10-09)).* The patch notes say "the first time a unit with Disarm
    attacks each combat"; the rule says "When I attack". The engine raises
    "attack" as a unit gains the Attacker designation (R464.2.c.3), which
    happens once per combat for a unit that stays. One that left the
    battlefield and was brought back into the same combat gains it again
    and would trigger again. No card in the pool does that to an attacker.
    The -X has no floor of its own: Might under 0 is read as 0 where it is
    referenced (R143.2.c), as for every other -[M].
  - *"Reducing the Might of a unit" (Ahri, Confident; ruling in
    `radiance-rules-update.md`).* `mightReduced` is raised when a spell or
    ability gives a unit a non-zero -[M] (`modifyMight`, `modifyMightEach`,
    the lower half of a Might swap, R433.1.b), by the amount its own "to a
    minimum of" left, and when a static passive of an object a player
    controls begins to take Might off a unit (found by looking, in
    `observeMight`, as "becomes Mighty" is). Readings and limits:
    - A passive already taking something that comes to take more is "not a
      new Might reduction effect" and raises nothing, as the ruling's
      3 [M] example has it.
    - Static reductions are remembered per unit and per controlling player,
      not per passive. A second, different passive of the same player that
      starts applying to a unit the first already reduces is therefore not
      seen as new. The pool has one such passive (Leona, Zealot).
    - A passive that starts and stops within one task is not seen, for the
      same reason a Might that crosses 5 and back within one is not.
    - Setting a unit's base Might to a lower number (Lulu, Whimsical) is
      not a reduction: the ruling defines one as receiving a -[M] effect.
    - A -[M] that Gangplank, Naval's replacement turned into +3 never
      happened (R370.1.a.1) and raises nothing.
  - *Objects exhausted "at the same time" (Seraphine, Inspiring).* One
    `exhausted` event names everything a single game action exhausted: a
    Standard Move of several units (R144.3), every cost of one play, one
    activation or one triggered ability, and an "each unit" instruction.
    Two instructions of one spell that each exhaust a unit are two events.
    Runes and Legends raise the older per-object `objectExhausted` only;
    no card watches them. `exhausted` replaced `objectExhausted` for
    permanents exhausted by an effect or a chosen cost, so the log says it
    once.
  - *"You may play this from your trash for [cost]" is a permission used
    with the next action (R356.1.a, R419.3 (2026-10-09)).* Forbidden
    Technique and Meticulous Restorationist say the play is made as their
    trigger resolves. The trigger grants a one-card permission instead
    (`grantPlayFromTrash` with `forCost`), as Fizz and Death from Below do,
    so the card goes through R354's own steps with its targets, its
    location and the R356 pricing of the alternate cost. It may be used at
    any timing, and lapses once its holder does anything else with the
    chain empty, or at end of turn. The trigger itself is not optional:
    declining is not using the permission. Clocktower Guardian's "You may
    play it, ignoring its Energy cost" is the same shape out of banishment.
  - *"Until your next Ending Phase" ends as that phase begins (R317
    (2026-10-09)).* Runeblade Anvil's and Akali, Brash's permission is
    removed at the start of their controller's Ending Step, before any "at
    end of turn" effect; a card not played stays banished. Banishing from
    an empty Main Deck burns out first (R432.1.b).
- **Radiance foundation: [Deploy], gear at battlefields, the Bomb token,
  gear leaving the board** (foundation A, 2026-10-13; rules cited are the
  Core Rules of 2026-10-09; tests in `tests/radiance-deploy.test.ts` and
  `sim/deploy.test.ts`).
  - *The Bomb's Deathknell needs an enemy unit to choose (R187.12, R355.8
    (2026-10-09)).* The token's text is "Deal 2 to an enemy unit here and
    kill all other Bombs you control here", and the cards that make one say
    "deal 2 to an enemy there" in their reminder text: the rule's "an enemy
    **unit** here" is what is built. "An enemy unit here" is a target, so
    with no enemy unit where the Bomb stood the ability is not put on the
    chain at all, as for every other trigger here that chooses, and the
    other Bombs there are not killed. "Here" is where the Bomb stood as it
    died (R323.4). Its controller is the Bomb's owner, as for every death
    trigger in this engine.
  - *A Bomb enters ready; a Gold still enters exhausted unless told
    otherwise (R149.1 (2026-10-09)).* `createToken` makes a token exhausted
    by default, which for a gear token stands for the "exhausted" every text
    that makes a Gold prints. Nothing that makes a Bomb says so, and a gear
    enters ready, so a token with [Deploy] is made ready.
  - *[Deploy]'s "when an opponent holds here" follows the engine's hold
    (R830.1.b, R471.2, R383.4.d.2.c (2026-10-09)).* It is the
    `battlefieldScored` event with method "hold", which the engine raises
    when the turn player scores a battlefield by holding it. Where a card
    forbids that score (Tianna Crownguard, Forgotten Monument) no hold is
    raised, as for every "when you hold" in the pool, and a [Deploy] gear
    there is not killed. In a mode with more than two players "an opponent"
    is any player but the gear's controller; teams are not modelled.
  - *A gear that is also a unit is not built here (R152.2, R830.1.b.3
    (2026-10-09); radiance-rules-update.md, Orianna).* Every reader the
    foundation added asks `isUnit` (layers.ts), which today answers with the
    card's one printed type. The rest of the engine still reads
    `card.type === "unit"` where it stands; the group that builds Lady of
    Clockwork has those to bring over. [Ganking] on a non-unit gear (The
    Ball) does nothing: a Standard Move is a unit's (R144), and R810.1.c.3
    gives the keyword no move of its own.
  - *Gravity Field's tax reaches Standard Moves and `moveUnit` only.*
    "Opponents must pay [1][A] to move one or more units to this
    battlefield" is the ability kind `moveTax`. A Standard Move there (R144)
    pays it once, from the pool, or is refused; a unit an opponent's
    `moveUnit` effect sends there is paid for as the effect resolves
    (`payNow`: the pool, else the runes, with no question asked), and stays
    where it is if it cannot be. The other move effects in the pool
    (`moveChosenTo`, `moveUnitsToBattlefield`, `swapLocations`,
    `pullEnemyHere`, `moveToAllyLocation` and the like) are not taxed, and a
    unit *played* there is not a move at all.
  - *"When this leaves the board" misses a permanent that leaves and
    returns inside one instruction (R124 (2026-10-09)).* The `leftBoard`
    event is found by comparing the board before and after each
    instruction, so a unit banished and played again by the same effect
    (Thrill of the Hunt) is on the board at both ends and raises nothing.
    The one card that watches (Runeblade Anvil) is a gear, which those
    effects do not choose. A death is not reported as `leftBoard`: the
    trigger answers to `unitKilled` as well, once.
  - *`friendlyHere` reads a keyword as printed when it is a passive's
    condition (R830.3 (2026-10-09)).* "While there's a friendly gear with
    [Deploy] at my battlefield" is asked from inside the layer pipeline,
    where reading another permanent's layered keywords can recur; nothing
    in the pool grants [Deploy]. The same question asked by a trigger or an
    effect (the `friendlyHere` Condition) and by a target filter
    (`withKeyword`) goes through the layers.
  - *"You or an ally … may hide an additional card here" is not built
    (Bushwhack Trap; R107.3.b).* `GameState.facedown` holds one card per
    battlefield, which is the rule's "maximum occupancy of one card"; a
    second one needs the zone itself reshaped, and is left to the card's
    group. (Built since by chaos-rad: `GameState.facedownExtra`, see its
    entry below. Only "or an ally" is still not built.)
  - *A permanent with [Action] played in a showdown is not asked for Focus
    (R806.1.b (2026-10-09)).* Jarvan IV, Martial Paragon gives [Action] to
    gear with [Deploy] in hand. Like an [Action] spell, it may be played by
    either player while a showdown is open and the chain is empty, whoever
    has Focus.
- **body-rad: the Body cards of Radiance** (body-rad, 2026-10-14; tests in
  `tests/body-rad.test.ts`).
  - *Titanic Shrine's "exhaust me to draw 1" is paid whenever it can be
    (R383.3.b).* The text has no "you may", so the cost is the trigger's
    base cost and is paid as it finalizes; an exhausted Shrine cannot pay,
    and the ability comes off the chain (R383.3.b.1). Its controller is not
    asked whether to pay. This is the reading R383.3.b's own example gives
    Ekko, Recurrent's "Recycle me to ready your runes" (mind-ogn.ts).
  - *"An occupied enemy battlefield" (Cataclysm) is one an opponent
    controls with a unit on it (R170.11.a).* The rules define "occupied"
    but not "enemy battlefield"; this is the reading the play permission
    `occupiedEnemyBattlefield` (play.ts) already takes. A battlefield nobody
    controls is not offered, even with an opponent's units on it.
  - *Seraphic Wyvern's extra rune comes last (R430.3 (2026-07-16), R431.3
    (2026-10-09): "channel as many as possible"; R370.1.b).* "Channel
    that many runes plus 1 exhausted rune" channels the instruction's own
    runes first, in the state it names, then one exhausted rune per Wyvern
    its controller has (R370.2: each replacement applies once). With too
    few runes in the Rune Deck the extra ones are the ones not channelled.
    "If you couldn't channel N runes this way" counts every rune that
    arrived, the extra ones included. An instruction to channel none is no
    channel and is not replaced.
- **calm-rad: the Calm cards of Radiance** (2026-10-14; `decks/calm-rad.ts`,
  tests in `tests/calm-rad.test.ts`). Readings and approximations:
  - *Entrenched Boar's "you may" rides in the play as an optional additional
    cost of nothing (R369.3, R371.2, R355.1).* "You may have me enter ready.
    If you do, I can't move this turn" is an entry replacement its controller
    chooses to apply. The engine already carries a play-time optional choice
    in `payOptional`, and offers it on every play an effect makes
    (`askPlayExtra`), so the card prints `additionalCost([])` and an
    `entryReplacement` whose `when` is `paidAdditionalCost`. Applied, the
    unit enters ready with a "can't move" for the turn
    (`EntryReplacement.thenCantMove`, put on as it enters in enter.ts, so
    nothing can act in between). Consequences: the choice is labelled as an
    extra cost (" +extra" in `sim/moves.ts`, "pay the extra cost" in the UI,
    "pay"/"skip" when an effect plays it), and a card that asked whether an
    additional cost was paid would see it as paid; no card but the Boar
    itself asks. Entering ready for any other reason (Confront, Wuju
    Master) is not this replacement and restricts nothing. *A Boar that has
    gained [Accelerate]* (Rek'Sai, Breacher off the hand; Firelights'
    Hideout) has two optional choices under the one `payOptional` flag, so
    they come together: paying [Accelerate]'s [1][C] also applies the
    Boar's replacement (it can't move this turn), and the Boar's free
    "enter ready" then costs [1][C]. By R371.2 they are separate choices.
    Splitting them needs a second play-time choice through every play path
    (actions.ts, legal.ts, `askPlayExtra` in enter.ts, sim/moves.ts) for one
    rare pairing; not built (found in the calm-rad review, 2026-10-14).
  - *Riven, Broken Blade: "choose one that hasn't been chosen this turn" is
    held to the letter (TriggeredAbility `modesOncePerTurn`).* An arm she
    took earlier in the turn is not offered, nor is one that could not be
    put on the chain: "[Stun] an enemy unit" with no enemy unit to choose
    (R355.8). "Spend my buff to ..." is offered with no buff: the Radiance
    FAQ (2026-10-26, item 8) makes it a cost within the instructions, paid
    as the arm resolves, so without a buff then nothing happens and the arm
    still counts as chosen (`spendOwnBuffThen`). With no arm left the
    ability comes off the chain and does nothing (R355.3). The tally is kept
    per object (R124: it is forgotten when she leaves the board) and cleared
    as each turn opens. Aphelios, Exalted (`distinctModes`) keeps its
    recorded reading of offering every arm again. Whether each filter has a
    valid answer is asked filter by filter, before anything is chosen.
  - *An arm's own cost (`Mode.costs`) is read for triggered abilities only.*
    Paid with the ability's other costs as it finalizes, after its targets
    (R383.3, R354's order); an arm whose cost could not be paid is not
    offered, by the same "could the player fund it" test a "you may" uses
    (`triggerCostPayable`). No spell in the pool prints a cost inside an arm.
  - *Battle Preparations readies the first exhausted runes, in the order
    they were channeled.* "Ready up to 2 runes" is a choice, but which runes
    makes no difference: a ready rune's only use is "[E]: Add [1]" (R164.2.a
    (2026-10-09)), the same [1] whatever its Domain, and recycling one for
    its Power (R164.2.b) does not need it ready. Readying one is never worse
    than not, and no card in the pool counts ready or exhausted runes, so
    nothing is asked. The same `readyRunes` reading serves Sona, Harmonious,
    Gentle Gemdragon and Hwei, Brooding Painter.
  - *K'Sante, Dauntless doubles a [Shield] value as it stands. This is the
    rule, not an approximation:* R433.1 / R433.1.a (2026-10-09) define
    doubling as increasing the value by its current amount, a fixed amount
    for the effect's duration. "Double the [Shield] of a unit ... this turn"
    grants one more instance worth the unit's Shield value as the ability
    resolves (R814.2 sums them). A Shield the unit gains later in the turn
    is not doubled; a unit with none gains none.
  - *Hush reads the spell's Power cost trait, [A] included. The rule:*
    R131.3.a (2026-10-09) makes the Power cost the symbols in the card's
    cost element, changed only by the arithmetic layer (R479.4.a), and the
    filter reads it through the layers (`characteristicsOf(...).cost`), as
    Defy's "no more than [A]" does. "[A][A] or more" counts the pips of every
    Domain. What was paid (an alternate cost from face down or by [Flow], a
    discount) is not the trait and does not change it.
  - *Heartening Soul's "ready a friendly legend" targets the legend
    (R355.10.g (2026-10-09)).* TargetFilter type `legend`, the legends a
    `legendsFor` search finds (an ally's and a Neeko-added one included,
    radiance-rules-update.md). The granted "Exhaust: Give a unit +3 [M] this
    turn" has no [Action] or [Reaction], so R381.1 (2026-10-09) holds it to
    its controller's Main Phase in an Open State; that is the rule, as for
    Forge of the Fluft's grant.
  - *Storm Raptor dying in the same combat as the stunned enemy unit draws
    nothing. This is the rule:* R383.2.c.2 (2026-10-09), a Game Object that
    leaves the zone its trigger works from at the same time the trigger is
    satisfied cannot evaluate it (its example is Viktor, Leader dying in the
    same cleanup as the unit it watches). "Here" is where the Raptor stands
    as the unit dies.
- **order-rad: the Order cards of Radiance** (2026-10-14; `decks/order-rad.ts`,
  tests in `tests/order-rad.test.ts`). Readings and approximations:
  - *Heimerdinger, Academy Instructor's replacement is asked once per unit
    token, before the token's place is chosen (R369, R371.2.b, R185.2.a).*
    "Play two Recruits" is two plays, so two questions. Asking before the
    place rather than after it is the same choice in the other order: the
    Mech goes wherever the token would have gone. The Mech is R187.4's, and
    R375 has it inherit what the generating effect did to the replaced play
    (fixed in review, 2026-10-14; it used to drop them): "play a ready
    Sprite" plays a ready Mech, Mirror Image's Mech becomes the copy and is
    given [Temporary], and Arise!'s "then ready two of them" counts a Mech
    played in place of a Sand Soldier. What the replaced token is by
    definition (a Sprite's own [Temporary], R187.2) is not inherited. A Mech
    token is not offered a Mech: with R375's inheritance the swap would play
    the very same Mech. With Zilean, Time Mage also on the
    board, Zilean's "you may" is asked first and each resulting token is
    then asked about, which reaches every outcome R372's ordering could.
  - *"Dying in the same game action" (R383.2.c.2) is read as dying in the
    same resolution.* Battlefield Armorer and Demacian Illuminators watch
    other objects die and carry `requires: sourceOnBoard`, asked when the
    engine harvests triggers, which is once a resolution (or a combat's
    cleanup) is done. A spell whose first instruction kills a friendly gear
    and whose second kills the Armorer is therefore read as one action, and
    the Armorer does not trigger; by the letter it was on the board when the
    first instruction was processed. For the same reason Demacian
    Illuminators' "when one or more friendly units die" triggers once for
    all the friendly deaths one resolution or one cleanup causes, where two
    separate kill instructions of one spell are by the letter two game
    actions (R370.1.a.2) and two triggers. Exact would mean harvesting
    triggers between the instructions of a resolving effect, which the
    engine does nowhere; no Order card kills twice in separate instructions.
  - *Battlefield Armorer triggers for a token gear too.* A Bomb dying at a
    battlefield is "a friendly gear at a battlefield" dying, so the "you may
    pay [1]" is asked; a token is in no trash (R186.1) and nothing returns.
    Each gear that dies is its own trigger.
  - *Remember the Fallen plays its cards one at a time.* Each pick is made
    from the trash as it then stands and is finished (its optional additional
    cost asked, R419.3.b; its place chosen, R355.2) before the next is
    picked; "up to 3" is offered as "none" at each pick (R355.13), and
    declining stops. The units' play effects go on the chain once the spell
    has resolved, as for every card an effect plays. By the letter the (up
    to) three are chosen as the instruction begins; picking them one at a
    time differs only when playing one puts a new eligible card into the
    trash first (an optional additional cost that kills or discards one),
    which could then be picked. Choosing all three up front would need a
    multi-card prompt that also hands each card its own place and
    additional cost, which `chooseFromRevealed` does not.
  - *Dockside Lock-Up's hold ability is mandatory and its cost is "kill
    this" (R383.3.b, R383.3.b.1).* With nothing banished with it (it was
    played where there was no unit, or it banished a token, "Tokens aren't
    cards"), holding still kills it and plays nothing. The banished card is
    noted on the ability as it triggers (`targetsBanishedWith`,
    R383.2.c.3.b), because the cost takes the gear off the board before the
    ability resolves; R124 ends the link if the gear leaves the board any
    other way. The card is played by the Lock-Up's controller, to their base
    or a battlefield they control (R355.2), and stays its owner's (R56): an
    enemy unit banished by it comes back under your control.
  - *Trifarian Captain's "You may reveal ... and draw it" follows the
    existing `lookAtTop` reading* (Ornn, Blacksmith; Double Trouble): the
    card taken is drawn, and the reveal itself raises no event of its own
    and does not mark the card known to the opponent (`state.revealed`). No
    card watches a reveal of a card the Captain can take (Undertitan's "as
    I'm revealed" is a [6]), so only the opponent's knowledge of the drawn
    card differs. Costs are read as printed (R711); "Power cost no more than
    [A]" counts the pips of every Domain. Declining used to put a card named
    "none" into the hand, for every optional look-at-the-top effect (Ornn,
    Blacksmith, Double Trouble, Fate Weaver); fixed, with a test on Ornn.
- **fury-rad: the Fury cards of Radiance** (2026-10-14; `decks/fury-rad.ts`,
  tests in `tests/fury-rad.test.ts`). Readings and approximations:
  - *Scorched Earth places its split on resolution (R355.14).* "Deal 5
    damage split among units at a single battlefield" is built the way
    Volibear, Furious and Alpha Strike are: no units are chosen as the spell
    is played, and the 5 points are placed one at a time as it resolves. The
    first point may go to any unit at a battlefield; every later point goes
    to a unit at the battlefield where the first one went (`splitDamage`
    field `oneBattlefield`). So nothing on the chain sees its units as
    chosen. Bonus Damage is added to the 5 before it is split, once (R715.3
    (2026-10-09), whose own example is Volibear, Furious); this now holds for
    every split card. A battlefield's own Bonus Damage (Void Gate, "units
    here") is still added to each share at it, since which units are hit
    decides whether it applies.
  - *Coalesced Energy's order is asked per Domain (R417.5.a (2026-10-09)).*
    "Recycle all your runes" puts them under the Rune Deck "in the order of
    their owner's choosing": asked one rune at a time, the next to go under,
    and only while the runes left differ in Domain, with one of each Domain
    offered. Two runes of one Domain channel alike, so which of them goes
    first is not asked; they follow in board order.
  - *Mordekaiser, Twice Slain is asked by every kill that can stop (R371.2,
    R372).* "Once each turn, if I would die, you may kill a friendly unit to
    heal me, exhaust me, and recall me instead" offers his controller R372's
    prompt with one answer per other friendly unit (the unit to kill) and
    "none", whoever is killing him. It is asked for lethal damage in a
    cleanup or a combat, and by every kill an effect makes as it resolves:
    "kill" (one unit), "kill me" ([Temporary], Noxian Guillotine), and the
    mass kills ("kill all units", Cataclysmic Duel, Warwick, Hunter), which
    are then made as one kill, asking first. A unit dying in the same kill
    may be the one killed to save him (R373.1.a). Two of him dying together
    are applied one after the other (R373.1), in board order rather than
    their controller's choosing: the unit the first kills is not offered to
    the second (R203.3), who may kill the first, already saved and spent for
    the turn. Not asked, and answered "none" (he dies), as for Altar of
    Blood: a kill paid as a cost (R203.2 has the cost paid whatever replaces
    it; the cost is paid inside the play or activation action, which has no
    place for the answer, so asking would need a new action field offered
    by `legalActions` for every cost that kills), and a unit killed to pay
    for another replacement (its kill is part of that replacement's
    application). A spell that kills what it left lethally damaged so that
    "if this kills it" can be counted (Disintegrate, Alpha Strike, the split
    cards) leaves his death to the cleanup that follows, where he is asked
    once (a pause in the resolution is overtaken by that cleanup, which
    would ask first); letting him die there is not counted as its kill, and
    the units it killed are no longer there for him to pay with, though by
    R428.1.a.2 they would all have died in that one cleanup.
  - *Runeblade Anvil's kill cost is [2][Fury], not the gallery's
    [2][Chaos].* The gallery renders the card's [C] as Chaos (it also lists
    the card as Chaos, corrected in `radiance-overrides.json`); [C] is the
    card's own domain (radiance-rules-update.md), and piltoverarchive prints
    "[2] [Fury]".
  - *Firebrand Raider's "Other units enter ready" and "Units don't ready
    during the Awaken Phase" reach every player's units.* Neither says
    "your" or "friendly". The first is read off the printed text of any
    permanent on the board (a copy of the Raider does not carry it, as for
    Magma Wurm); the second stops only R315.1's readying, so a spell or
    ability may still ready a unit, and runes, gear and Legends ready as
    usual.
- **mind-rad: the Mind cards of Radiance** (2026-10-14; rules cited are the
  Core Rules of 2026-10-09; tests in `tests/mind-rad.test.ts`).
  - *Gravity Field's tax, corrected and widened (R204.4 (2026-10-09)).* The
    foundation note above lists `moveChosenTo`, `pullEnemyHere` and
    `moveToAllyLocation` as untaxed; they move each unit through `moveUnit`
    and were taxed, once per unit. "Opponents must pay [1][A] to move one or
    more units to this battlefield" is an Applied Cost on the Move, so an
    instruction that moves several units there at once now pays it once
    (`EffectContext.tollPaid`: Bard, Mercurial, Azir, Sovereign's tokens,
    Tricksy Tentacles), and a swap (`swapLocations`: Tideturner, Smoke and
    Mirrors) pays for each half that goes there, neither unit moving if a
    half can't be paid (R204.4.c).
  - *Gravity Field: R204.4.c's "chooses not to pay" is asked only of a player
    made to move by another player's effect* (mind-rad review). Call to
    Battle's and Angler Wyrm's "they move a unit they control to ..."
    (`movePickedTo`) asks the moving player "Pay to move it there" or "Don't
    pay (it stays)" (a `chooseOne` they may fund from runes, R444.2.c), and
    asks nothing when they could not pay at all. A move made by the payer's
    own effect pays whenever it can (the pool, then the runes) and is not
    asked: they chose to play that effect, and many such moves are made one
    unit at a time inside a loop (`moveChosenTo`, `moveChosenWithin`) that
    does not stop mid-way for a question. A Standard Move is the player's
    own action and is refused if unpaid.
  - *Orianna, Mechanical Marvel's "you may pay [1][A] less" is a choice on the
    play action* (mind-rad review; R355.1, R356.4). A gear played through
    `playUnitFromHand` takes it unless the action says `declineDiscount`,
    which `legalActions` offers wherever the discount reaches a gear with a
    printed cost to take something off (R206); passing it up keeps the
    once-each-turn allowance for a later gear. A gear an effect plays
    "ignoring its cost" passes it up (nothing to take off). A gear an effect
    plays paying its cost (`playOutOfHand`) takes it, unasked. A gear that
    costs nothing leaves it unspent. Two Oriannas at battlefields both go to
    the same first gear that takes them.
  - *Zero Point Inflection's "with 9 or more other cards in your hand" is
    read once a resolution's draws are done (R414).* The trigger is one per
    resolution (a task's events), however many cards it drew, and asks the
    hand as it then stands, less the cards that resolution drew. Two
    separate draw instructions in one resolution are read together (a hand
    of 8 that draws 1, then 1 more, does not trigger, though the second draw
    had 9 others beside it), and a card that left the hand later in the same
    resolution is not counted. "Discard your hand" discards as many as
    possible (R423.4) with a count no hand reaches. Its "When you play a
    card, draw 2" sees its own play: it is on the board as its play is
    harvested (R383.2.c.1), as Piltovan Guidebot does.
  - *Kai'Sa, Rebel's "your spells have [Reaction]" is read where a spell's
    timing is asked (R813).* The Ability kind `timingAura` is swept from the
    board by `playSpell` (`timingGrantsFor`, costing.ts), so a spell played
    from any zone has it while she is in a showdown at her battlefield.
    `legalActions` (and so the bot and both clients' move lists) offers the
    spell at Reaction speed then. `keywordsOf` of the spell does not list
    [Reaction]: it lives in layers.ts, which cannot ask `holds` (conditions.ts
    imports layers.ts), and the grant is conditional. No player-facing list
    shows it either, the same as for Jarvan IV's [Action] on gear in hand:
    the viewer's hand shows printed keywords, the text client none, and the
    bot's hand features (`reactionsReadyMe`) count printed [Reaction] only.
    Units and gear are not reached: no card in the pool grants them a timing
    keyword this way.
  - *Scrutinizing Scope's guess is skipped with an empty Main Deck.* With no
    top card, nothing is revealed and the rest of the instruction is negated
    (R432.1.c, R432.1.c.1 (2026-10-09): no Burn Out), so the guess would
    decide nothing and the opponent is not asked. The answers offered are
    "Guess unit", "Guess gear" and "Guess spell", read against the revealed
    card's printed type (R711).
- **chaos-rad: the Chaos cards of Radiance** (2026-10-14; `decks/chaos-rad.ts`,
  tests in `tests/chaos-rad.test.ts`; Radiance rules cited from the
  2026-10-09 Core Rules).
  - *Bushwhack Trap's "you or an ally" is "you".* The engine seats no teams,
    so the Facedown Zone holds one card more (R107.3.b.1) while the trap's
    own controller controls its battlefield (`facedownCapacity`, hidden.ts).
    In a mode with allies, an ally holding the battlefield would get nothing.
  - *R107.3.b.2's trash is settled in the next cleanup.* The rule says a
    zone over its new maximum loses the difference, and not when. It is
    checked after every cleanup (tasks.ts), as R107.3.d's loss of control is,
    and the zone's controller is asked which cards go (`chooseFromRevealed`,
    `trimFacedown`); they are revealed on the way (R422.4).
  - *A second hidden card lives in `GameState.facedownExtra`.* The zone's
    first card stays in `facedown` and the rest are listed beside it, so
    everything that asks only whether a zone is occupied reads `facedown` as
    before. When the first card leaves, the next moves up.
  - *Mechanical Bandit reveals nothing from an empty Main Deck.* Not a
    departure: R432.1.c (2026-10-09) has a player asked to reveal more cards
    than their Main Deck holds reveal as many as possible, without a Burn
    Out, and carry on. A player with no cards reveals none, so they cannot
    have revealed the lowest; the others are compared without them.
  - *Transpositionist's play may take the Chosen Champion from its zone.*
    "You may play a unit" names no zone, and R420.1.a (2026-10-09) makes the
    hand and the Champion Zone the default ones, so both are offered; the
    unit is chosen as the ability resolves (R420.3.b), then where it goes
    (R355.2). Its Might is printed (R711).
  - *Demon Shade's second arm may be chosen while a battlefield is open.*
    The arm is a choice made as the spell is played (R820.2) and its "if
    there are no open battlefields" is asked as it resolves, so taking it
    while one is open gives nothing. "Open" is R170.11.c's "unoccupied and
    uncontrolled" (the filter field `unoccupied` beside `open`).
- **neutral-rad: the Radiance battlefields and Neeko, Blending In**
  (2026-10-14; `decks/neutral-rad.ts`, tests in `tests/neutral-rad.test.ts`
  and `sim/neutral-rad.test.ts`; Radiance rules cited from the 2026-10-09
  Core Rules).
  - *"Exhaust your legend" paid by a triggered ability's cost takes the
    Champion Legend first.* R355.10.g (2026-10-09): a player who controls
    several legends chooses one. An effect's "ready / exhaust your legend"
    (`setLegend`) asks as it resolves; a play or an activation names the
    legend in its action (`exhaustLegend`, offered by `legalActions` once per
    ready legend; built in review, 2026-10-14). A triggered ability's cost
    has no such field and pays with the first ready legend, the Champion
    Legend before an added one. No card in the pool prints that cost on a
    trigger. "Exhaust me" printed on a legend (Starry-Eyed Songstress) names
    that legend (`exhaustLegend.legend`) and is no choice.
  - *Neeko's legend needs Neeko on the board as its trigger resolves.* "Add
    it to your Legend Zone while I'm on the board" (R440.3.b, 2026-10-09: a
    Game Object created for a duration exists while it lasts): with Neeko
    gone before its play effect resolves, the duration is already over and
    nothing is created. A Neeko that leaves and comes back is a new object
    (R124), but the engine knows a permanent by its card id: one that is back
    on the board before its old play trigger resolves lets that trigger add
    a legend for the new stay, which the new play's trigger then replaces
    (asked again, one legend in the zone). Not built: telling the two stays
    apart needs an identity for each stay, for a sequence no card in the pool
    produces in one chain.
  - *A Neeko another player plays offers its owner's legends (the rule;
    fixed in review, 2026-10-14).* "Those legends" are the ones chosen for
    the deck Neeko belongs to (R103.1, R440.3.c), so the effect reads its
    owner's `chosenLegends` and adds the one picked to the Legend Zone of the
    player who played it. Kharox's play of an opponent's card now records
    that card's owner (R56).
  - *An opponent sees none of the chosen legends. This is the ruling:* a
    player need not reveal them "until they are added to the Legend Zone";
    the view conceals the whole list from opponents (`viewOf`), and a legend
    once added is public through the Legend Zone and the `legendAdded`
    event, not through the list.
  - *The deck's legends travel with the main deck that asks for them.* A
    registered list with Neeko only in its sideboard keeps its choice
    (`DeckSpec.extraLegends`, sim/deck.ts) but a game started from a main
    deck without Neeko is given none (`Deck.extraLegends`, validated by
    `validateDeck` only against the main deck), since nothing in that game
    can add them.
  - *Hunters' Circle does not reach an optional additional cost paid on a
    card an effect plays ignoring its cost.* The discount needs to know a
    unit or gear is going "here": the play action passes its destination,
    and so (since the review, 2026-10-14) do the effect plays that pay a cost
    (`playOutOfHand`, `playOutOfTrash`, with `effectPlay` so no battlefield's
    paid permission is charged for a place the effect chose). A unit token
    costs nothing and still counts as the first (R185.2.a). Left out: a card
    played "ignoring its cost" whose optional additional cost its player
    chose (R356.1.b.3, `payChosenExtra`) is priced without its destination,
    so the Circle's [1] does not come off that extra cost; that play still
    counts as the first.
- **multi-rad: the nine Radiance Legends and their signature cards**
  (2026-10-14; `decks/multi-rad.ts`, tests in `tests/multi-rad.test.ts`;
  Radiance rules cited from the 2026-10-09 Core Rules, rulings from
  `radiance-rules-update.md`).
  - *A unit gear (Lady of Clockwork) is asked about through `isUnit`, not
    through its card type.* "It becomes a unit gear" is a trait-layer
    `becomeUnit` modifier (layers.ts); `isUnit` reads it, and every reader
    that asks whether a permanent on the board is a unit now asks `isUnit`
    (combat and its damage, designations, control and contesting, the
    Standard Move, "a unit" filters, passive scopes, conditions, the
    becoming-Mighty watch, deaths, "for each unit" Might counts, "each
    player kills one of their units", Divine Judgment's "2 units", Not So
    Fast's "chooses a friendly unit", Prodigal Explorer's "unit abilities").
    `characteristicsOf(...).type` stays
    "gear", so whatever asks about a card's type as printed (a card in a
    hand, a trash, a deck or banishment, a card being played or entering,
    "when you play a unit") still reads the printed type: R711 for the
    cards off the board, and a gear is never a unit as it enters.
  - *Its Might is the Energy cost it had as it became a unit.* "A unit gear
    with Might equal to its Energy cost" sets its base Might (R143.2.a, a
    trait, R479.2 (2026-10-09)); the rules say nothing of when "equal to" is
    read for a trait, so it is read once, as the effect is applied, the way
    R479.4.b (2026-10-09) snapshots what a non-passive effect sets. A later
    change to the gear's cost does not move it (on the board nothing in the
    pool changes a gear's cost). Buffs, Equipment and +/- [M] apply on top.
  - *Becoming a 5 [M] unit gear is not becoming Mighty.* R709: a unit
    "becomes Mighty" when its Might "changes from being less than 5"; a gear
    that is not a unit has no Might at all (R137.3.b), so the first Might it
    has is not a change from less than 5, the way a card arriving is first
    seen at its printed Might. The Ball (5) does not "become Mighty" by
    becoming a unit; a buff or an anthem that takes a smaller unit gear to 5
    afterwards does.
  - *Stopping being a unit clears what only a unit carries.* When another
    gear is chosen the old one keeps its Equipment and its place (the
    ruling), and loses its marked damage and any combat designation. By the
    rules the damage would stay marked and harmless (R143.2.b kills only a
    unit) until the Ending Phase heals it; the engine's lethal check reads
    every permanent, so the damage is cleared instead. Nothing can tell the
    two apart: the Legend's trigger is at the start of the Main Phase, never
    in a combat, and the gear cannot become a unit again that turn.
  - *Last Caress's "When you play it, [Buff] it" is the unit's own trigger.*
    The next unit played is given the triggered ability for the turn, so it
    goes on the chain off that very play and resolves as written; the chain
    names the unit rather than Last Caress as its source. Boy Who Shattered
    Time's "Kill me at end of turn" is granted the same way, which is what
    the card says.
  - *"The next unit you play" includes a unit token and an effect's free
    play.* A token is played like a card of its type (R185.2.a), and "the
    next unit" is one unit, the one both the reduction and "give it" name.
    So Boy Who Shattered Time's [2][A] is spent by whatever unit is played
    next: a Recruit token or a unit an effect plays ignoring its cost uses
    it up for nothing, and takes "Kill me at end of turn".
  - *Starry-Eyed Songstress's "exhaust me" is `exhaustLegend`.* With a second
    legend added by Neeko, `legendSpellCost` names the legend that prints it
    (`exhaustLegend.legend`, neutral-rad review), so Seraphine pays it herself
    whether she is the Champion Legend or the added one, and a spent
    Seraphine cannot pay it with the other. The Legend's cost is offered on every spell
    played through the play action (`payLegend`); a spell an effect casts as
    it resolves (Promising Future) is not offered it: effect plays ask only
    about optional additional costs paid in resources (`askPlayExtra`, the
    "Here to Help" entry above), and this one exhausts units. Cast ignoring
    its cost the [2] would save nothing, but exhausting three units together
    could still matter (Seraphine, Inspiring).
  - *Chronobreak offers every amount up to the units its player controls.*
    "Pay any amount of Power" is a mandatory additional cost of the player's
    chosen size (R356.2.a.1, 2026-10-09), 0 included, and any size is legal:
    `applyAction` accepts any whole amount. `legalActions` lists 0 up to the
    number of units the player controls as it is played, a pruning: more
    Power banishes nothing more unless the player gains units before it
    resolves, and only adds to "Power spent this turn". With more units than
    the amount, its controller picks exactly that many as it resolves.
  - *Hexplosive Minefield's "that many" counts the Bombs that died.* A Bomb
    whose death was replaced is not one of them.
  - *Blade of the Exile's "[Equip] [A] or exhaust a friendly unit" is two
    Equip abilities.* One per cost; [Weaponmaster] pays the first (the [A]
    one, R821.1.c.2), which its own [A] reduction makes free.
  - *Encore's target combinations are bounded like a repeated spell's.* Each
    chosen arm is enumerated as an execution, so a pair whose choices
    multiply past `REPEAT_TUPLE_MAX` is offered with the first choice only;
    `applyAction` accepts any legal pair of choices.
  - *R370.2 is kept through the once-each-turn allowance.* "A Replacement
    Effect can only be applied once to an event, or to any ... events that
    replace that event" (2026-10-09): a one-use death replacement spends its
    allowance as it applies, before its "instead" runs (combat.ts
    `applyDeathReplacement`), so Zhonya's Hourglass made a unit gear does
    not replace the "kill this" it does in place of its own death. A
    replacement with no "once" about it whose "instead" killed its own
    source would still apply to that kill again; none in the pool does.
- **Older-set errata applied (Origins, Spiritforged, Unleashed, Vendetta;
  2026-10-15).** Every card in `errata.md` now carries its erratad `text`,
  and the card data too (`CARD-DATA-SOURCE.md`). Behaviour changed for
  Dazzling Aurora (banish, then play), Nocturne, Horrifying, Unlicensed Armory
  (the heal), Kato the Arm ("another"), Rek'Sai, Swarm Queen (a unit goes
  through Banishment; "may play it here"), Void Rush (a banished card is never
  drawn), Yone, Blademaster ("uncontrolled"), Emperor's Dais (the return is a
  cost) and Gangplank, Naval (+3 "this turn"). Reinforce's "Look at" now looks
  rather than reveals. What is still approximate:
  - *Nocturne, Horrifying's "as" is a trigger.* R370.1.c.1 (2026-10-09) makes
    "As you look at or reveal me from the top of your deck, you may banish
    me" a replacement applied during the look, his own example. Here it is a
    triggered ability read from the Main Deck (`fromDeck`) once the look or
    reveal has finished (`cardsSeen` or `cardRevealed` naming him), so the
    effect that saw him finishes first: if it drew, played or banished him
    he is not offered, and recycled to the bottom he is banished from there.
    "If you do, you may play me for [A]" is a one-card `playFromBanishment`
    permission at any timing, its [A] replacing his cost (R356.1.a), used
    with his controller's next action; not played, he stays banished.
  - *"Do this:" is resolved inline* (R387-R389, 2026-10-09). A reflexive
    trigger is a new chain item, with a chance to respond before it resolves;
    the engine runs it as the next step of the same resolution. The errata
    added "do this" to Disintegrate ("If this kills it, do this: draw 1"),
    Dragon's Rage, Arise! and Rell, Magnetic ("If you do, then do this: Attach
    it to me"); each does what it says, without that window. Dragon's Rage's
    second unit is chosen after the move, as the reflexive trigger's choice is.
  - *Zhonya's Hourglass keeps its once-each-turn allowance.* Erratad from "The
    next time a friendly unit would die" to "If a friendly unit would die",
    and R373.2 lets a replacement with no "once" apply in one sequence to any
    number of simultaneous deaths. The allowance stays because it is what
    keeps R370.2 for an Hourglass made a unit gear (above), so one Hourglass
    saves one of several units dying together.
  - ~~*Pack of Wonders still can't return a facedown card*~~ Closed (2026-10-31).
  - *Rell, Magnetic plays nothing if she has left the board* by the time the
    trigger resolves; "If you do, then do this: Attach it to me" would let the
    Equipment be played with nothing to attach to.
- **R323.6's recall of runes (2026-10-09) is not built.** "Non-Unit Runes located at
  Battlefields" and "Runes in Bases other than their controller's" have nothing
  to act on: a rune is kept in its seat's list (`RuneState` has no location or
  controller) and no effect moves one or gives it away. The permanents half of
  R323.6 is in `runCleanup`.
- **A side leaving a Combat Showdown determines no combat result (R467.3,
  R468.3).** R467.3 skips the damage and proceeds to the Resolution Step, whose
  R468.3.a has the player left win. `closeShowdown` instead ends the combat and
  settles control: no `combatResolved`, so nothing that watches a combat's
  result sees one. The same for a last enemy killed, moved or (since
  `isCombatAt` reads the current controller) taken during the showdown.

- **Readings and limits from the fixes found while porting to Rust
  (port/MISMATCHES.md).**
  - *Cataclysmic Duel and "Kill me" do not ask R372's question.* Two death
    replacements contending take the first offered, as every kill made
    mid-resolution does (`killUnitsUnasked`). Only a replacement that names a
    unit to pay with is asked (`deathQuestion`).
  - *Some effects still run a step and ignore its pause, because the step has
    no way to pause:* `moveChosenHome`, `moveChosenTo`, `moveChosenWithin`
    (`moveUnit`), `pairBonus` and `burnThenPump`'s pump (`modifyMight`),
    `soldiersPerEquipment`'s ready steps (`ready`), `addXEnergy` (`addEnergy`),
    `readyChosenSpendingBuffs`, `lendKeywordsAndMight`, `opponentPlaysChosen`'s
    stun, `investigatePick`'s steps. If one of those ops learns to ask, these
    must go through `runSteps`.
  - *Units an `eachUnitHere` exhausts after a step stopped to ask* report their
    own `exhausted` event rather than one with the units before the pause. No
    card mixes the two.
  - *R432.3.b's "after the first Burn Out being processed in sequence"* is read
    as a later Burn Out of the same instruction (`again` in `drawCards` and the
    `burn` op). R432.3.a's repeating until someone wins is still not built: an
    empty deck and an empty trash stop after one.
  - *Threshold of the Gray's "the attacker and defender"* are the players whose
    units carry a designation at that battlefield as its trigger resolves
    (R323.2, R464.2.c.3). It resolves at once (R430.2), so that is the moment
    combat starts.

- **Errata and FAQ audit (2026-10-31).** `errata-audit.md`, `radiance-faq.md`,
  `older-faqs-audit.md` say what was checked. Readings and limits it left:
  - *R420.4.a is built.* "When you play a spell" reads `spellCompleted`, the last
    step of the spell's own `seq`, so it waits for every question the spell asks,
    a countered spell fires nothing, and the spell's controller as it resolved is
    who played it. `spellPlayed` stays as the finalization report. Virtuoso takes
    the spell from the trash, since it has left the chain by then.
  - *Triggers follow event order.* Within one batch they go on the chain by the
    event that fired them, then by source. The Radiance FAQ only rules on a Standard
    Move's exhaust and move triggers; the general order is my reading.
  - *Icathian Rain's offered list is bounded.* Six target slots are chosen as it is
    played, as the Spiritforged FAQ says. `legalActions` offers at most 64 splits over
    enemy units, plus each friendly unit taking all six; `applyAction` takes any.
  - *A two-typed card* (R178, Patched Porobot's `alsoType`) is read through
    `cardIsType`. Hwei's two answers run in a fixed order, not one its controller
    picks. The network's card vector sees only its first type, `unit`.
  - *Unleashed errata's "do this"* (Guards!, Death from Below, Bone Skewer, Deceiver,
    Mirror Image, Keeper of Masks) run inline, as the older ones do. Deceiver chooses
    its copy target as the trigger finalizes, not on the reflexive trigger.
  - *Astral Heron's "first card"* counts cards finalized this turn, so a reaction on
    top of your first card leaves neither as "first".
  - *Temporal Breach with Dragon Roost (Vendetta FAQ)*: not built. An effect's play is
    not offered Roost's additional cost, so "choose either location" cannot arise.
  - *Rebuttal's new choices*: still only the first choice is asked, against the Radiance
    rule that all decisions are made anew.
  - *2v2* has no deck check because it has no mode (`modes-of-play.ts`).
    `BANNED_IN_2V2_ONLY` records Master Yi, Wuju Bladesman for whoever builds it.

## Activated abilities use the chain (2026-11-02)

R377.3, R145.2.a.1, R151.2.a.1. Until now `activateAbility` resolved everything at
once. Costs and choices are still made as it is activated (R403, R405), the Deflect
tax included; the ability is then a `kind: "ability"` chain item carrying its own
data, resolved by `passPriority` like a trigger. Only an ability that is nothing but
Adds stays off (R337.2, R401.2, `addAbility`), whatever its timing: Malzahar, Fanatic
is [Action], and Ancient Henge and Hextech Anomaly pay as they resolve (R204.3).
[Equip] is on the chain (R818.1.c.2), and R818.1.b's "when the cost is paid" is read
as its cost being paid to attach, since R818.1.c.1 speaks of triggers "above this
ability". What is approximate:

- *One name per source.* A chain item has no id of its own, so "counter that
  ability" names the source and takes the newest item from it. Telling two apart
  needs a new kind of target through both engines, the move lists, the old bots'
  features and the observation, so it was not built. It can only matter with two
  abilities from one source on the chain together, and the newest is usually the one
  a player wants.
- *A source that has left* (R355.9.c, R359.3.f.2.a). The ability still resolves. A
  referent to the source reads null, so "here" and "me" do nothing: `attachSelf`,
  `moveSourceIfStronger`, `eachUnitHere` and the rest already return unchanged, and
  a target filter that reads the source fails its recheck. R359.3.e.13's look back
  for a source paid away as a cost is not built, as no ability in the pool has both
  a `killSelf` or `banishSelf` cost and a text that reads where it was. `createToken`
  with `to: "sourceLocation"` would fall back to base rather than do nothing; no
  activated ability prints that.
- *Two questions kept apart.* `addAbility` is what skips the chain; `addsResources`
  stays the narrower "may be used while paying" of R357.1.a, which asks for the
  [Reaction] tag, and does not read `seq` or pay-as-you-resolve Adds.
- *A cost's trigger goes above the ability* (R402.1, R818.1.c.1), and above a spell
  too. This entry said `playSpell` put a cost's Deathknell below its spell. It did
  not: what a play's costs raise is harvested once the play is done and appended
  above it, for a spell as for an ability. That is the rules' order (R354 step 1 puts
  the card on the chain before R357 pays, R337.1.b finalizes in order appended,
  R340.1 resolves the newest first), so nothing changed (2026-11-04,
  `chosen-costs.test.ts` pins it).

## Cleanups at phase transitions, and control in a Closed State (2026-11-04)

R319.2, R190.4.c, R323.5. Two bugs found with the chain change, fixed in both engines.
The readings they rest on:

- *R319.2's cleanup runs once the new phase's own tasks are done.* "After the game
  transitions between Phases" a Cleanup is outstanding, and so are the new phase's
  tasks (R315 to R317); the rules do not order the two. The cleanup is queued after the
  step that began a phase (`turnStep` in `runTask`), ahead of the next step. So a Burn
  Out in the Draw Phase is won there (R194.2), before R316.2 empties the pools, on
  every path that runs the turn: ending it, a pass or an answer that resumes it, the
  first turn. A skipped Draw Phase is never entered (R443.1.a) and owes none.
- *"A Combat ongoing there"* is a combat showdown at that battlefield, or its damage
  and resolution still queued (`combatInProgressAt`). A controller with no units at a
  battlefield keeps it while the chain is up or while one of those is there, until the
  cleanup after the chain closes (R319.1) or after the combat ends (R466.5, R466.7).

Found while doing this and not changed, because it is another rule:

- ~~**The turn's steps run on through a showdown.**~~ Closed (2026-11-06): see "The turn
  waits for a showdown" below. R335 proceeds to the next step only with "no ongoing
  Showdown", but `runTasks` held a `turnStep` only for the chain, so a showdown opened in
  the Beginning Phase had the Scoring, Channel, Draw and Main steps run inside it, the
  turn player scoring a hold on the battlefield being fought over.

## The turn waits for a showdown (R335, 2026-11-06)

R335 (2026-10-09): outside the Main Phase the turn goes on "to the next substep, step,
phase, or turn" only with "no ongoing Showdown"; R335.1 gives the player with Focus
priority while one is. Both engines now hold a `turnStep` at the head of the queue while
`state.showdown` is set (`runTasks`), and `closeShowdown` queues the combat's damage step
*ahead* of whatever the queue holds, so the combat it opens is fought before the step it
interrupted. In the Main Phase the queue holds nothing, so nothing there changes.

Which cards in the pool start a showdown or combat outside the Main Phase (surveyed over
`CARD_POOL`):

- *No phase trigger does it by itself.* The Beginning Phase triggers (Sprite Queen, Frozen
  Fortress, Dusk Rose Lab, Forgotten Relic and the rest) and the hold triggers of the
  Scoring Step (Trevor Snoozebottom, Deceiver, Illaoi, Rumble Scrapper, Amateur Recital)
  put units only in a base or on a battlefield their controller already holds. The Ending
  Phase's Dazzling Aurora does the same; Resource Extractor and Hexplosive Minefield's
  delayed Bombs are gear, which contest nothing. Iascylla's "at the start of your next Main
  Phase" moves an enemy unit in the Main Phase's own step.
- *A [Reaction] answering one does.* Any of those triggers holds the chain, and so does
  [Temporary] at the start of every Beginning Phase it is in play (R816.1.c). Thrill of the
  Hunt ("its owner plays it to any battlefield") opens a combat on a battlefield an enemy
  unit holds, or a showdown on an empty one; Siren's Song moves an enemy unit that moved
  this turn to any location, a combat in the Ending Phase; Demon Shade, played from
  facedown, moves a unit to an open battlefield. Resonating Strike moves only to a
  battlefield its player controls, and Hostile Takeover from facedown chooses only at its
  own battlefield, which its player controls.

`tests/turn-waits-for-showdown.test.ts` has Thrill of the Hunt answer a Beginning Phase
trigger with a combat and with a showdown, and an Ending Phase trigger with a combat.

## Hidden in the 2026-10-09 rules (2026-11-06)

R811 of `riftbound-core-rules-2026-10-09.md`, effective 16 October, against the older
file's. Four changes, each read against both engines:

- *R811.6, [Reaction] "the turn after it is hidden".* Already so: a card is playable
  from facedown only on a later turn than `hiddenOnTurn` (`playableFromFacedown`), and
  only then does its zone grant [Reaction]. Nothing else reads a facedown card's
  [Reaction]: Mystic Vortex's tax falls on the play.
- *R811.5.a, "A facedown card is not a card with Hidden".* Already so. What reads "a
  card with [Hidden]" reads it in a hand (Swift Scout's hide cost, "play a card with
  [Hidden] from your hand"), a trash (Teemo's return), a deck (the Teemo legend's
  reveal) or on the board, and `showOffChoices` never offers a facedown card (Gutter
  Guardian, the Radiance ruling). Pack of Wonders' erratum names a "facedown card", and
  Mushroom Pouch, Evelynn and the rest name facedown cards. *Noxus Saboteur*'s "Your
  opponents' [Hidden] cards can't be revealed here" is kept as protecting the cards
  facedown there: that is the only thing it could mean, and the rules' own R323.7 calls
  facedown cards at a battlefield "Hidden cards".
- *R811.1.d.2 and R811.1.d.3, split.* A spell chooses at the battlefield it was played
  from, as before. A permanent's play effect chooses at the battlefield it was played
  to, now read off the play (`hiddenAt` on the trigger, from the `unitPlayed` event)
  rather than off where the permanent stands; with Last Caress that is not where it was
  hidden, and the board gave the same answer for every card in the pool. New:
  R359.3.e.2.a judges the restriction again on resolution, so a target chosen there that
  has moved away mistargets (Temporal Breach's own example), and R811.1.d.3.a has a play
  effect mistarget once its source has left the board, and find no legal target if it
  left before the effect finalized. Choices the exception made elsewhere are noted
  (`hiddenFree`) and are not held. *Unreachable here:* nothing takes a unit off the
  board between its play and its play effect's choice, because a pending trigger's
  costs are paid only once every pending choice is made, so the finalize half is tested
  on `narrowToHiddenBattlefield` alone. A source that left and came back has the same
  card id and counts as still there (R359.3.e.4's gap, above).
- *R811.1.d.5 (the old R811.1.d.3), a unit played "at that battlefield".* Sprite Call
  and Guards! were already right. Here to Help played from facedown offered every
  battlefield its player controls; it now offers only the one it was played from. A
  hidden permanent's play effect passes its battlefield on too (`hiddenAt` in the
  effect context); Keeper of Masks, the one such effect in the pool, names "here".

`tests/hidden-2026-10-09.test.ts` holds each of them.

Found while doing this and not changed, because it is another rule:

- **Pending triggers are finalized choices first, costs after.** R337.1 has the controller
  of the oldest pending item complete *all* of playing it, its costs included, before the
  next is finalized (R337.1.b). `awaitDecisions` asks every pending item's choices first
  (`nextDecision` walks them oldest first) and pays costs only once none is owed
  (`payTriggerCosts`). With two triggers of one batch, the older one's cost is paid after
  the newer one's targets are chosen: a cost that kills a unit cannot take a newer play
  effect's source away before that effect chooses, which is why R811.1.d.3.a's first half
  is unreachable here. Reordering it changes when every trigger cost in the pool is paid,
  so it wants its own change and its own re-recording.
